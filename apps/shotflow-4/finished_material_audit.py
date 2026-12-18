"""Check a finished-video extract against its source outside the removal region."""
import argparse
import json
import os
import re
import subprocess

import cv2
import numpy as np
from rapidocr_onnxruntime import RapidOCR
from finished_subtitle_region import FOOTER, ON_SCREEN_LABEL, overlap


def caption_rows(engine, frame, top, bottom):
    rows, _ = engine(frame[top:bottom], use_cls=False)
    return recognized_rows(rows, top)


def recognized_rows(rows, top):
    for box, words, score in rows or []:
        xs, ys = zip(*box)
        rect = min(xs), top + min(ys), max(xs), top + max(ys)
        text = ''.join(re.findall(r'[\u3400-\u9fffA-Za-z0-9]', words)).lower()
        protected = bool(FOOTER.search(words) or ON_SCREEN_LABEL.search(words))
        if text and score >= .72:
            yield rect, text, protected


def can_use_quick(index, count, height):
    # Fixed full-resolution anchors at both ends and every fifth sample.
    return 3 <= index < count-3 and index % 5 != 0 and 32 <= height <= 192


def low_detail(band):
    # A quick OCR miss alone is never accepted. Even faint stroke-like local
    # variation or a textured background triggers the original detector.
    window=np.ones((3,3),np.uint8)
    contrast=cv2.dilate(band,window)-cv2.erode(band,window)
    return contrast.max()<=18 and np.count_nonzero(contrast>10)<12


def read_pair(engine, quick, before, after, top, bottom, region):
    def original():
        return list(caption_rows(engine,after,top,bottom)),list(caption_rows(engine,before,top,bottom))

    if quick is None:
        return original()
    try:
        raw,_=quick(before[top:bottom],use_cls=False)
        if not raw or len(raw)!=1 or not raw[0][2]>=.92:
            return original()
        reference=list(recognized_rows(raw,top))
        if not reference:
            return original()
        (l,t,r,b),text,protected=reference[0]
        x,y,right,lower=region
        if protected or len(text)<3 or b-t<12 or min(l-x,t-y,right-r,lower-b)<2:
            return original()
        # Textured output must always pass the regular OCR. The original
        # detection can only be reused if the output has no recognized row.
        if low_detail(after[top:bottom]):
            words,_=quick(after[top:bottom],use_cls=False)
            if not words:
                return [],reference
        words=list(caption_rows(engine,after,top,bottom))
        if words:
            reference=list(caption_rows(engine,before,top,bottom))
        return words,reference
    except (ValueError,TypeError,RuntimeError,IndexError):
        return original()


def same_caption_line(box, region):
    l, t, r, b = box
    x, y, right, bottom = region
    return (min(r, right) - max(l, x) >= (r-l)*.50
            and y <= (t+b)/2 <= bottom and min(b, bottom) > max(t, y))


def retained_at_edge(original, result, region):
    rect, text, _ = original
    residue, fragment, protected = result
    if protected or not overlap(rect, residue) or abs((rect[1]+rect[3]-residue[1]-residue[3])/2) > 8:
        return False
    left_edge = rect[0] < region[0]-2 and residue[0] < region[0]-2
    right_edge = rect[2] > region[2]+2 and residue[2] > region[2]+2
    return (left_edge and text.startswith(fragment)) or (right_edge and text.endswith(fragment))


def damaged_label(delta, box):
    left,top,right,bottom = box
    crop=delta[max(0,int(top)):int(np.ceil(bottom)),max(0,int(left)):int(np.ceil(right))]
    # A clipped upper or lower stroke can be almost invisible in the mean
    # difference over the entire frame, especially on a static lower third.
    return bool(crop.size and np.mean(crop>38)>.055 and crop.mean()>7)


def residual_edge(rect, text, residue, fragment, region):
    if not overlap(rect,residue) or not fragment or fragment not in text:
        return False
    return ((rect[1]<region[1]-2 and residue[1]<region[1]-2) or
            (rect[3]>region[3]+2 and residue[3]>region[3]+2))


def frames(ffmpeg, file, filters):
    data = subprocess.check_output([ffmpeg, '-v', 'error', '-threads', '2', '-i', file,
                                    '-vf', filters, '-an', '-fps_mode', 'passthrough',
                                    '-f', 'rawvideo', '-pix_fmt', 'bgr24', 'pipe:1'])
    return np.frombuffer(data, np.uint8).reshape(-1, 640, 360, 3)


def check_all_frames(ffmpeg, source, output, region):
    width, height = 180, 320

    def read(file):
        data = subprocess.check_output([ffmpeg, '-v', 'error', '-threads', '1', '-i', file,
                                        '-vf', f'scale={width}:{height}', '-an', '-fps_mode', 'passthrough',
                                        '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1'])
        return np.frombuffer(data, np.uint8).reshape(-1, height, width)

    before, after = read(source), read(output)
    if not len(after) or len(before) != len(after):
        raise ValueError('逐帧复核的解码帧数不一致')
    left, top = round(region['x'] * width), round(region['y'] * height)
    right = round((region['x'] + region['width']) * width)
    bottom = round((region['y'] + region['height']) * height)
    outside = np.ones((height, width), dtype=bool)
    outside[max(0, top-4):min(height, bottom+4), max(0, left-4):min(width, right+4)] = False
    for index, (old, new) in enumerate(zip(before, after)):
        delta = np.abs(old.astype(np.int16) - new)
        if delta[outside].mean() > 9 or delta[301:].mean() > 11:
            raise ValueError(f'第 {index+1} 帧在擦除范围外有异常画面变化')
    return len(after)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('ffmpeg')
    parser.add_argument('source')
    parser.add_argument('output')
    parser.add_argument('region')
    args = parser.parse_args()
    cv2.setNumThreads(1)
    region = json.loads(args.region)
    count = check_all_frames(args.ffmpeg, args.source, args.output, region)
    filters = f"select='lt(n,3)+gte(n,{count-3})+not(mod(n,5))',scale=360:640"
    source = frames(args.ffmpeg, args.source, filters)
    result = frames(args.ffmpeg, args.output, filters)
    if not len(result) or len(source) != len(result):
        raise ValueError('抽检帧数不一致')
    x = round(region['x'] * 360)
    y = round(region['y'] * 640)
    right = round((region['x'] + region['width']) * 360)
    bottom = round((region['y'] + region['height']) * 640)
    outside = np.ones((640, 360), dtype=bool)
    outside[max(0, y-8):min(640, bottom+8), max(0, x-8):min(360, right+8)] = False
    engine = RapidOCR(intra_op_num_threads=2, inter_op_num_threads=1)
    saw_source_text = False
    residual_inside = False
    extend_left, extend_right, extend_top, extend_bottom = x, right, y, bottom
    distinct_overlays = []
    region_pixels = (x,y,right,bottom)
    band_top, band_bottom = max(0, y-30), min(640, bottom+30)
    quick=None
    if len(result)>6 and band_bottom-band_top<=192 and os.environ.get('SHOTFLOW_FULL_CAPTION_OCR')!='1':
        quick=RapidOCR(intra_op_num_threads=2,inter_op_num_threads=1,det_limit_side_len=192)
    quick_samples=0
    for index,(before, after) in enumerate(zip(source, result)):
        delta = np.abs(before.astype(np.int16) - after.astype(np.int16)).mean(axis=2)
        if delta[outside].mean() > 7 or delta[602:].mean() > 9:
            raise ValueError('擦除范围外的画面变化过大')
        narrow=quick if can_use_quick(index,len(result),band_bottom-band_top) else None
        quick_samples+=int(narrow is not None)
        words,reference=read_pair(engine,narrow,before,after,band_top,band_bottom,region_pixels)
        for row in reference:
            rect, text, protected = row
            if protected and damaged_label(delta,rect):
                raise ValueError('固定标题、标识或合规说明发生误擦')
            if protected or len(text) < 2 or not same_caption_line(rect, region_pixels):
                distinct_overlays.append(rect)
                continue
            saw_source_text = True
            if any(retained_at_edge(row, word, region_pixels) for word in words):
                extend_left = min(extend_left, max(0, int(rect[0])-5))
                extend_right = max(extend_right, min(360, int(np.ceil(rect[2]))+5))
            if any(not safe and residual_edge(rect,text,box,fragment,region_pixels)
                   for box,fragment,safe in words):
                extend_top=min(extend_top,max(0,int(rect[1])-5))
                extend_bottom=max(extend_bottom,min(640,int(np.ceil(rect[3]))+5))
        residual_inside |= any(not protected and same_caption_line(box, region_pixels)
                               for box, text, protected in words)
    if (extend_left,extend_top,extend_right,extend_bottom)!=region_pixels:
        if extend_bottom>640*.94 or extend_bottom-extend_top>640*.18:
            raise ValueError('框外口播残字接近说明区，不能安全扩框')
        added = [(extend_left,extend_top,extend_right,extend_bottom)]
        if any(overlap(strip, box) for strip in added for box in distinct_overlays):
            raise ValueError('框外口播残字与其他文字重叠，无法安全扩框')
        enlarged = dict(region, x=extend_left/360, width=(extend_right-extend_left)/360,
                        y=extend_top/640, height=(extend_bottom-extend_top)/640)
        print(json.dumps({'expandedRegion': enlarged}))
        return
    if residual_inside:
        raise ValueError('擦除区仍检测到文字')
    if not saw_source_text:
        raise ValueError('未能确认擦除框覆盖原字幕')
    print(json.dumps({'checkedFrames':len(result),'quickScreened':quick_samples}))


if __name__ == '__main__':
    main()
