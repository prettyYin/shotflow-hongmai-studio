"""Compare scene boundaries using local video frames and color layout."""

import json
import sys
from bisect import bisect_left, bisect_right

import cv2
import numpy as np


def sample(video, time):
    video.set(cv2.CAP_PROP_POS_MSEC, time * 1000)
    ok, frame = video.read()
    if not ok:
        return None
    return cv2.cvtColor(cv2.resize(frame, (120, 200)), cv2.COLOR_BGR2HSV)


def colors(hsv):
    center = hsv[108:170, 24:96]
    mask = (center[:, :, 1] > 100) & (center[:, :, 2] > 60)
    hue = ((center[:, :, 0].astype(int) + 7) % 180 // 15)[mask]
    palette = np.bincount(hue, minlength=12).astype(float) / mask.size
    hist = cv2.calcHist([hsv[15:140]], [0, 1, 2], None, [12, 4, 4], [0, 180, 0, 256, 0, 256])
    return hist / hist.sum(), palette


def evidence(before, after):
    samples = []
    for left_frame, right_frame in zip(before, after):
        left_hist, left = colors(left_frame)
        right_hist, right = colors(right_frame)
        scene = 1 - cv2.compareHist(left_hist, right_hist, cv2.HISTCMP_BHATTACHARYYA)
        common = np.minimum(left, right).sum()
        dominant = max(left.sum(), right.sum())
        agreement = common / dominant if dominant else 0
        left_bgr = cv2.cvtColor(left_frame, cv2.COLOR_HSV2BGR)
        right_bgr = cv2.cvtColor(right_frame, cv2.COLOR_HSV2BGR)
        diff = cv2.absdiff(left_bgr, right_bgr).mean(axis=2)
        top = np.median(diff[6:43])
        sides = min(np.median(diff[14:135, :15]), np.median(diff[14:135, -15:]))
        stable_background = ((scene >= .55 and top <= 16 and sides <= 24)
                             or (scene >= .75 and top <= 29 and sides <= 16))
        far_side = max(np.median(diff[14:135, :15]), np.median(diff[14:135, -15:]))
        changed_setting = scene < .60 and top >= 46 and far_side >= 48
        samples.append((scene, common, dominant, agreement, stable_background, changed_setting))
    if all((scene >= .60 and common >= .12 and agreement >= .67) or stable
           for scene, common, _, agreement, stable, _ in samples):
        return 'same'
    if all(scene < .64 and dominant >= .22 and agreement < .36 for scene, _, dominant, agreement, _, _ in samples):
        return 'separate'
    if all(scene < .46 or changed for scene, _, _, _, _, changed in samples):
        return 'separate'
    return 'uncertain'


def same_view(left, right):
    if left is None or right is None:
        return False
    left_hist, _ = colors(left)
    right_hist, _ = colors(right)
    similarity = 1 - cv2.compareHist(left_hist, right_hist, cv2.HISTCMP_BHATTACHARYYA)
    left_bgr = cv2.cvtColor(left, cv2.COLOR_HSV2BGR)
    right_bgr = cv2.cvtColor(right, cv2.COLOR_HSV2BGR)
    center = cv2.absdiff(left_bgr, right_bgr)[45:120, 28:92].mean(axis=2)
    return similarity >= .86 and np.median(center) <= 18


def returns_to_view(before, after):
    for left, right in zip(before, after):
        if left is None or right is None:
            return False
        left_hist, _ = colors(left)
        right_hist, _ = colors(right)
        similarity = 1 - cv2.compareHist(left_hist, right_hist, cv2.HISTCMP_BHATTACHARYYA)
        diff = cv2.absdiff(cv2.cvtColor(left, cv2.COLOR_HSV2BGR),
                           cv2.cvtColor(right, cv2.COLOR_HSV2BGR)).mean(axis=2)
        side = min(np.median(diff[12:135, :20]), np.median(diff[12:135, -20:]))
        if similarity < .58 or np.median(diff[:36]) > 32 or side > 28:
            return False
    return True


def inspect(video, scenes, cuts):
    notes = []
    cuts = sorted(set(cuts))
    frames = {}
    cut_links = {}

    def at(time):
        key = round(time, 3)
        if key not in frames:
            frames[key] = sample(video, key)
        return frames[key]

    def link_at_cut(index, end):
        if index not in cut_links:
            cut = cuts[index]
            previous_cut = cuts[index - 1] if index else 0
            next_cut = cuts[index + 1] if index + 1 < len(cuts) else end
            radius = min(.36, (cut - previous_cut) * .45, (next_cut - cut) * .45)
            result = 'uncertain'
            if radius >= .1:
                before = [at(cut - radius * factor) for factor in (1, .6)]
                after = [at(cut + radius * factor) for factor in (1, .6)]
                if all(frame is not None for frame in before + after):
                    result = evidence(before, after)
            cut_links[index] = result
        return cut_links[index]

    for left, right in zip(scenes, scenes[1:]):
        gap = right['start'] - left['end']
        if abs(gap) > 1.25 or gap < -.3 or right['end'] <= left['end']:
            continue
        if gap > .3:
            if (bisect_right(cuts, left['end'] - .16) == bisect_left(cuts, right['start'] + .16)
                    and all(same_view(at(left['end'] - offset), at(right['start'] + offset))
                            for offset in (.06, .14))):
                notes.append({'previousId': left['id'], 'id': right['id'], 'link': 'same', 'bridgeGap': True})
            continue
        boundary = (left['end'] + right['start']) / 2
        position = bisect_left(cuts, boundary)
        nearby = [index for index in (position - 1, position)
                  if 0 <= index < len(cuts) and abs(cuts[index] - boundary) <= .3]
        left_middle = (left['start'] + left['end']) / 2
        right_middle = (right['start'] + right['end']) / 2
        intervening = bisect_right(cuts, left_middle) < bisect_right(cuts, right_middle)
        if not nearby and not intervening:
            continue
        link = 'uncertain'
        short_insert = False
        if nearby:
            index = min(nearby, key=lambda index: abs(cuts[index] - boundary))
            link = link_at_cut(index, right['end'])
            if link == 'separate' and index + 1 < len(cuts) and .7 <= cuts[index + 1] - cuts[index] <= 3.2:
                start, end = cuts[index:index + 2]
                outer_before = start - (cuts[index - 1] if index else 0)
                outer_after = (cuts[index + 2] if index + 2 < len(cuts) else right['end']) - end
                if min(outer_before, outer_after) >= .55:
                    short_insert = returns_to_view([at(start - offset) for offset in (.14, .30)],
                                                   [at(end + offset) for offset in (.14, .30)])
        else:
            before = [at(boundary - offset) for offset in (.13, .22)]
            after = [at(boundary + offset) for offset in (.13, .22)]
            if all(frame is not None for frame in before + after):
                if all(same_view(a, b) for a, b in zip(before, after)) or evidence(before, after) == 'same':
                    link = 'same'
        note = {'previousId': left['id'], 'id': right['id'], 'link': link}
        if short_insert:
            note['shortInsert'] = True
        notes.append(note)
    for scene in scenes:
        for index in range(bisect_left(cuts, scene['start'] + .45), bisect_right(cuts, scene['end'] - .45)):
            if link_at_cut(index, scene['end']) == 'separate':
                notes.append({'id': scene['id'], 'cut': cuts[index], 'link': 'separate'})
    return notes


if __name__ == '__main__':
    with open(sys.argv[1], encoding='utf-8') as stream:
        payload = json.load(stream)
    video = cv2.VideoCapture(payload['path'])
    try:
        print(json.dumps(inspect(video, payload['scenes'], payload['cuts'])))
    finally:
        video.release()
