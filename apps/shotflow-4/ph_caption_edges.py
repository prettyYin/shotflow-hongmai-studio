"""Locate a transition between two already established dialogue lines.
Only timestamps are returned. The source wording and style are never inferred here.
"""
import json
import sys
import numpy as np
from ph_caption_pixels import clean, cv2, RapidOCR


def same(read, target):
    # OCR commonly confuses an enclosed stroke. This can confirm the timing of
    # a verified long line, never edit its content or disambiguate two matches.
    if read == target:
        return True
    if len(read) < 7 or len(read) != len(target):
        return False
    diff = [(a, b) for a, b in zip(read, target) if a != b]
    return len(diff) == 1 and set(diff[0]) == {'目', '日'}


def locate(cap, ocr, item):
    mid, radius, guess = item['mid'], 7, item['guess']
    left, right = clean(item['left']), clean(item['right'])
    if not left or not right or same(left, right):
        return None
    start, end = mid - radius - 2, mid + radius + 1
    # The edit clock is 30 fps. Consecutive native frames of e.g. a 60 fps
    # recording are only half an edit frame apart. Match FFmpeg's fps=30
    # sample positions, reading the short interval with a single seek.
    fps = cap.get(cv2.CAP_PROP_FPS)
    if not (0 < fps <= 240):
        return None
    def native(pos):
        return max(0, int(np.ceil((pos + .5) * fps / 30 - 1e-7)) - 1)
    cursor = native(start)
    if not cap.set(cv2.CAP_PROP_POS_FRAMES, cursor):
        return None
    images, samples = {}, {}
    for pos in range(start, end + 1):
        target = native(pos)
        if target < cursor:
            images[pos] = images[pos-1]
            continue
        while cursor < target:
            if not cap.grab():
                return None
            cursor += 1
        ok, image = cap.read()
        if not ok:
            break
        cursor += 1
        h, w = image.shape[:2]
        y = item['y']
        images[pos] = image[max(0, round((y-.066)*h)):round((y+.066)*h)].copy()

    def label(pos):
        if pos not in images:
            return None
        if pos not in samples:
            rows, _ = ocr(images[pos], use_cls=False)
            hits = []
            for box, text, score in rows or []:
                if score < .91:
                    continue
                x, y, bw, bh = cv2.boundingRect(np.float32(box))
                if not (.015*h < bh < .08*h and .06*w < bw < .94*w):
                    continue
                for i, word in enumerate((left, right)):
                    val = clean(text)
                    if same(val, word):
                        hits.append((i, round(float(score), 4), round((x+bw/2)/w, 4),
                                     round((y+bh/2)/h, 4), round(bw/w, 4), val))
            samples[pos] = hits[0] if len(hits) == 1 else None
        return samples[pos][0] if samples[pos] else None

    lo, hi = mid-radius, mid+radius
    p = guess
    while lo <= hi:
        side = label(p)
        if side is None:
            return None
        if side == 0:
            lo = p+1
        elif label(p-1) == 0:
            if label(p-2) != 0 or label(p+1) != 1:
                return None
            for t in [p-2, p]:
                a, b = samples[t], samples[t+1]
                if abs(a[2]-b[2])>.012 or abs(a[3]-b[3])>.006 or abs(a[4]-b[4])>.025 or a[5] != b[5]:
                    return None
            return dict(edge=p, observations=[samples[q] for q in range(p-2,p+2)])
        else:
            hi = p-1
        p = (lo+hi)//2
    return None


if __name__ == '__main__':
    cap = cv2.VideoCapture(sys.argv[1])
    if not cap.isOpened():
        raise RuntimeError('字幕切换复检无法读取原片')
    try:
        engine = RapidOCR(intra_op_num_threads=2, inter_op_num_threads=1)
        print(json.dumps([locate(cap, engine, item) for item in json.loads(sys.argv[2])]))
    finally:
        cap.release()
