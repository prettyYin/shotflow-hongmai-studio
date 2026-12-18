"""Refine a model-proposed subtitle rectangle from original video frames."""
import argparse
import json
import re
import subprocess

import cv2
import numpy as np
from rapidocr_onnxruntime import RapidOCR

FOOTER = re.compile(r'备案|批准文号|仅物理遮盖|仅作参考|使用效果因人而异|药监|浙G|粤G|广告|许可证')
ON_SCREEN_LABEL = re.compile(r'^\s*[@＠#＃]|^[☆★✦✧✨·•].{2,}[☆★✦✧✨·•]$|再看亿遍|化妆师的秘[诀决]|快来学|化妆小技巧')


def overlap(a, b):
    return min(a[2], b[2]) > max(a[0], b[0]) and min(a[3], b[3]) > max(a[1], b[1])


def locate(frames, proposed):
    x, y = proposed['x'], proposed['y']
    right, bottom = x + proposed['width'], y + proposed['height']
    middle = (y + bottom) / 2
    top_px = max(0, int((y - .075) * 960))
    bottom_px = min(960, int((bottom + .09) * 960))
    engine = RapidOCR(intra_op_num_threads=2, inter_op_num_threads=1)
    subtitles, protected = [], []
    samples = 0
    for frame in frames:
        rows, _ = engine(frame[top_px:bottom_px], use_cls=False)
        found = []
        for box, words, score in rows or []:
            if score < .69 or len(words.strip()) < 2:
                continue
            xs, ys = zip(*box)
            a, b, c, d = min(xs)/540, (top_px+min(ys))/960, max(xs)/540, (top_px+max(ys))/960
            if FOOTER.search(words) or ON_SCREEN_LABEL.search(words) or b >= .91:
                protected.append((a,b,c,d))
                continue
            cy = (b+d)/2
            if abs(cy-middle) > .043 or (c+a)/2 < .20 or (c+a)/2 > .80:
                continue
            if c < x-.10 or a > right+.10:
                continue
            found.append((a,b,c,d))
        if found:
            samples += 1
            subtitles.extend(found)
    if samples < 2:
        raise ValueError('原片字幕边界证据不足')
    left=max(0, min(a for a,_,_,_ in subtitles)-.013)
    top=max(0, min(b for _,b,_,_ in subtitles)-.012)
    end=min(1, max(c for _,_,c,_ in subtitles)+.013)
    lower=max(d for _,_,_,d in subtitles)+.012
    if lower > .94 or lower-top > .24 or any(overlap((left,top,end,lower), box) for box in protected):
        raise ValueError('字幕与需保留的说明文字重叠')
    return {'x':left,'y':top,'width':end-left,'height':lower-top}


def check_clean(frames):
    engine = RapidOCR(intra_op_num_threads=2, inter_op_num_threads=1)
    for frame in frames:
        rows, _ = engine(frame[:874], use_cls=False)
        for box, words, score in rows or []:
            if score < .84 or FOOTER.search(words) or ON_SCREEN_LABEL.search(words) or len(re.findall(r'[\u3400-\u9fff]', words)) < 2:
                continue
            xs = [point[0] for point in box]
            left, right = min(xs), max(xs)
            if right-left >= 28 and .20 <= (left+right)/1080 <= .80:
                raise ValueError('原画仍可读到口播字幕，需重新定位字幕后入库')
    return {}


def moving_parts(tracks, times, duration):
    """Use observed PTS boundaries, never assume a constant capture frame rate."""
    if not times or len(tracks) < 2:
        return None
    lanes = {}
    for lane, track in enumerate(tracks):
        for index, _, _, _ in track['rows']:
            if index in lanes and lanes[index] != lane:
                raise ValueError('多个字幕区同时出现，需区分口播与固定文字')
            lanes[index] = lane
    changes = [0.0]
    current = None
    for index, lane in sorted(lanes.items()):
        if current is not None and current != lane:
            changes.append(times[index])
        current = lane
    changes.append(duration)
    return [{'start':a,'end':b} for a,b in zip(changes, changes[1:]) if b>a]


def locate_auto(frames, hint, times=None, duration=None):
    engine = RapidOCR(intra_op_num_threads=2, inter_op_num_threads=1)
    protected, tracks = [], []
    for index, frame in enumerate(frames):
        rows, _ = engine(frame, use_cls=False)
        for box, words, score in rows or []:
            text = ''.join(re.findall(r'[\u3400-\u9fffA-Za-z0-9]', words)).lower()
            if score < .74 or len(text) < 2:
                continue
            xs, ys = zip(*box)
            rect = min(xs)/540, min(ys)/960, max(xs)/540, max(ys)/960
            left, top, right, bottom = rect
            cy = (top+bottom)/2
            if FOOTER.search(words) or ON_SCREEN_LABEL.search(words) or top >= .91:
                protected.append(rect)
                continue
            if not .16 <= (left+right)/2 <= .84 or right-left < .052 or not .009 <= bottom-top <= .085:
                continue
            matching = [track for track in tracks if abs(cy-track['y']) <= .035]
            if matching:
                track = min(matching, key=lambda item: abs(cy-item['y']))
            else:
                track = {'y': cy, 'rows': []}
                tracks.append(track)
            track['rows'].append((index, rect, text, score))

    def evidence(track):
        rows = track['rows']
        distinct = {row[2] for row in rows}
        samples = len({row[0] for row in rows})
        near_hint = hint and abs(track['y']-hint['y']-hint['height']/2) <= .065
        return samples, len(distinct), near_hint

    candidates = []
    for track in tracks:
        samples, distinct, near = evidence(track)
        if samples >= 2 and (distinct >= 2 or near):
            candidates.append(track)
        else:
            protected.extend(row[1] for row in track['rows'])
    if not candidates:
        raise ValueError('全画面未找到可安全擦除的连续字幕')
    parts = moving_parts(candidates,times,duration)
    if parts:
        return {'parts':parts}
    best = max(candidates, key=lambda track: (min(evidence(track)[1], 4)*3
               + min(evidence(track)[0], 8) + (12 if evidence(track)[2] else 0)))
    rects = [row[1] for row in best['rows']]
    left, top = max(0,min(r[0] for r in rects)-.013), max(0,min(r[1] for r in rects)-.012)
    right, bottom = min(1,max(r[2] for r in rects)+.013), max(r[3] for r in rects)+.012
    if bottom > .94 or bottom-top > .18 or any(overlap((left,top,right,bottom), box) for box in protected):
        raise ValueError('自动识别的字幕与需保留文字重叠，需重新裁段')
    return {'x':left,'y':top,'width':right-left,'height':bottom-top}


def main():
    p=argparse.ArgumentParser()
    p.add_argument('ffmpeg')
    p.add_argument('source')
    p.add_argument('start',type=float)
    p.add_argument('duration',type=float)
    p.add_argument('region')
    a=p.parse_args()
    cv2.setNumThreads(1)
    region=json.loads(a.region)
    rate=3 if region is None else min(4,max(1.5,8/a.duration))
    automatic=isinstance(region, dict) and 'hint' in region
    # Regular fps sampling can drop a caption that only appears at the cut.
    # Keep the decoded opening frames and all frames in the last tenth of a second.
    if automatic or region is None:
        sample=(f"select='lt(t,{a.duration:.6f})*(lt(n,3)+gte(t,{max(0,a.duration-.1):.6f})"
                f"+gte(t-prev_selected_t,{1/rate:.6f}))',scale=540:960,showinfo")
    else:
        sample=f'fps={rate},scale=540:960'
    # Trim on the source time base before logging PTS. A rounded end frame
    # can otherwise reach showinfo and get discarded by the output -t.
    if automatic:
        sample=f'trim=end={a.duration:.6f},'+sample
    output_limit=[] if automatic else ['-t',str(a.duration)]
    run=subprocess.run([a.ffmpeg,'-hide_banner','-nostats','-v','info','-threads','2','-ss',str(a.start),'-i',a.source,
                                 *output_limit,'-vf',sample,'-fps_mode','passthrough',
                                 '-an','-pix_fmt','bgr24','-f','rawvideo','pipe:1'],capture_output=True,check=True)
    frames=np.frombuffer(run.stdout,np.uint8).reshape(-1,960,540,3)
    if not len(frames):
        raise ValueError('无法抽取字幕检查帧')
    if automatic:
        times=[float(v) for v in re.findall(rb'pts_time:\s*([0-9.e+\-]+)',run.stderr)]
        if len(times)!=len(frames):
            raise ValueError('字幕采样时间戳与画面不一致')
        result = locate_auto(frames,region['hint'],times,a.duration)
    else:
        result = check_clean(frames) if region is None else locate(frames,region)
    print(json.dumps(result))


if __name__=='__main__':
    main()
