"""Local second pass for the PH editor. Read only the actual dialogue band.
Return observations, never a replacement caption or an approval."""
import os
os.environ.setdefault('OMP_NUM_THREADS', '1')
import json
import sys
import re
import cv2
import numpy as np
from rapidocr_onnxruntime import RapidOCR

cv2.setNumThreads(1)
clean = lambda s: re.sub(r'[^0-9a-z\u3400-\u9fff]', '', s.lower())


def sample(image, text, y, ocr):
    h, w = image.shape[:2]
    top = max(0, round((y - .065)*h))
    rows, _ = ocr(image[top:round((y + .065)*h)], use_cls=False)
    matches = [(box, val) for box, line, val in rows or []
               if clean(line) == clean(text) and val >= .91]
    if len(matches) != 1:
        return
    box, confidence = matches[0]
    x0, y0, width, height = cv2.boundingRect(np.float32(box))
    y0 += top
    if not (.015*h < height < .08*h and .06*w < width < .94*w):
        return
    patch = image[y0:y0+height, x0:x0+width]
    if not patch.size:
        return
    hue, sat, val = cv2.split(cv2.cvtColor(patch, cv2.COLOR_BGR2HSV))
    # Count only strokes touching the dark or coloured glyph boundary.
    pink = ((hue >= 148) | (hue <= 4)) & (sat > 110) & (val > 160)
    dark = val < 85
    gold = (hue >= 16) & (hue <= 39) & (sat >= 106) & (val > 165)
    white = (sat < 50) & (val > 216)
    radius = max(3, int(height*.09))
    kernel = np.ones((2*radius+1,)*2, 'uint8')
    close = lambda mask: cv2.dilate(mask.astype('uint8'), kernel) > 0
    outline = pink & close(white)
    rose = outline.mean() > .10 and dark.mean() < .10
    boundary = close(outline if rose else dark)
    light = white & boundary
    colour = outline if rose else gold & boundary
    if (not rose and dark.mean() < .07) or (light | colour).mean() < .08:
        return
    sizes = np.array([1 if ord(c) > 127 else .56 for c in text])
    edges = np.rint(np.cumsum(np.r_[0, sizes])*width/sizes.sum()).astype(int)
    marks = []
    for i, c in enumerate(text):
        if not clean(c):
            continue
        # Avoid measuring neighbouring words at the edge of a glyph.
        l, r = edges[i:i+2]
        margin = round(.18*(r-l))
        area = np.s_[:, l+margin:r-margin]
        a, b = colour[area].sum(), light[area].sum()
        if a+b < .028*height*(r-l):
            return
        if rose or a > b*2 or a > .11*height*(r-l) and a > b*.8:
            marks.append(i)
        elif a > b*.30:
            return
    if rose and len(marks) != len(text):
        return
    rgb = np.median(patch[colour], axis=0)[::-1] if marks else [255, 227, 78]
    return dict(confidence=round(float(confidence), 4), x=(x0+width/2)/w,
                y=(y0+height/2)/h, width=width/w, size=width/sizes.sum()*1.19/h,
                highlights=marks, highlightColor='#%02X%02X%02X' % tuple(map(int, rgb)),
                highlightMode='outline' if rose else 'fill')


def main():
    items = json.loads(sys.argv[2])
    cap = cv2.VideoCapture(sys.argv[1])
    if not cap.isOpened():
        raise RuntimeError('字幕复检无法读取原片')
    ocr = RapidOCR(intra_op_num_threads=2, inter_op_num_threads=1)
    result = []
    try:
        for cue in items:
            observations = []
            for frame in cue['frames']:
                cap.set(cv2.CAP_PROP_POS_MSEC, frame*1000/30)
                ok, image = cap.read()
                row = sample(image, cue['text'], cue['y'], ocr) if ok else None
                if row:
                    observations.append(dict(frame=frame, **row))
            result.append(observations)
    finally:
        cap.release()
    print(json.dumps(result))


if __name__ == '__main__':
    main()
