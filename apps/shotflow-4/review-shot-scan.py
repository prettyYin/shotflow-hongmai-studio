"""Read only the selected ranges. No frames, audio or recognition files are persisted."""
import cv2
import json
import math
import os
import sys
import time
from rapidocr_onnxruntime import RapidOCR

def scan(video, options):
    begin = time.monotonic()
    cv2.setNumThreads(1)
    capture = cv2.VideoCapture(video)
    if not capture.isOpened():
        raise ValueError('视频无法读取')
    engine = RapidOCR(intra_op_num_threads=2, inter_op_num_threads=1)
    calls = 0
    previous_dir = os.getcwd()
    try:
        os.chdir(cv2.data.haarcascades)
        frontal = cv2.CascadeClassifier('haarcascade_frontalface_default.xml')
    finally:
        os.chdir(previous_dir)
    fps = float(capture.get(cv2.CAP_PROP_FPS)) or 25
    if not math.isfinite(fps) or fps <= 0:
        fps = 25

    def read_range(start, length, check_scene=False):
        nonlocal calls
        count = min(120, max(1, math.ceil(length * min(8, fps))))
        step = length / count
        results = []
        last = None
        last_grid = None
        last_face = -1.
        prev = None
        for i in range(count):
            ts = start + step * i
            # The middle of each bin is a sample. Boundaries are only estimates.
            middle = ts + step / 2
            want = max(0,int(middle*fps))
            if prev is None or want <= prev or want-prev > 24:
                capture.set(cv2.CAP_PROP_POS_MSEC, middle*1000)
            else:
                for _ in range(want-prev-1):
                    capture.grab()
            ok, image = capture.read()
            prev = int(round(capture.get(cv2.CAP_PROP_POS_FRAMES)))-1 if ok else None
            item = dict(time=round(ts,4), end=round(ts+step,4), decoded=bool(ok), lines=[])
            results.append(item)
            if not ok:
                continue
            h,w = image.shape[:2]
            if check_scene:
                gray = cv2.cvtColor(cv2.resize(image,(max(1,round(360*w/max(w,h))),max(1,round(360*h/max(w,h))))),cv2.COLOR_BGR2GRAY)
                small = cv2.resize(gray,(28,40),interpolation=cv2.INTER_AREA)
                if last_grid is not None:
                    item['change'] = round(float(cv2.absdiff(small,last_grid).mean()),1)
                last_grid = small
                if middle-last_face >= .235 and not frontal.empty():
                    item['faces'] = len(frontal.detectMultiScale(cv2.equalizeHist(gray),1.12,5,minSize=(30,30)))
                    last_face = middle
            ratio = min(1., 900/w, 1550/h)
            if ratio<1:
                image=cv2.resize(image,(round(w*ratio),round(h*ratio)),interpolation=cv2.INTER_AREA)
            h,w = image.shape[:2]
            top = round(.415*h)
            crop = image[top:,:]
            thumb = cv2.resize(cv2.cvtColor(crop,cv2.COLOR_BGR2GRAY),(200,160),interpolation=cv2.INTER_AREA)
            if last is not None:
                diff = cv2.absdiff(thumb,last)
                if diff.mean() < .6 and int((diff>16).sum()) < 6:
                    item['lines'] = last_lines
                    continue
            calls += 1
            hits,_ = engine(crop)
            for pts, text, conf in hits or []:
                if not text.strip():
                    continue
                xs = [max(0.,min(1.,float(p[0])/w)) for p in pts]
                ys = [max(0.,min(1.,(float(p[1])+top)/h)) for p in pts]
                box = dict(x=min(xs),y=min(ys),width=max(xs)-min(xs),height=max(ys)-min(ys))
                item['lines'].append(dict(text=text.strip(),confidence=round(float(conf),3),box=box))
            last,last_lines = thumb,item['lines']
        return results
    try:
        target = read_range(options['start'],options['duration'])
        donor = read_range(options['from'],options['duration'],True) if 'from' in options else []
    finally:
        capture.release()
    return dict(target=target,donor=donor,calls=calls,ms=round(1000*(time.monotonic()-begin)))

if __name__=='__main__':
    print(json.dumps(scan(sys.argv[1],json.loads(sys.argv[2])),ensure_ascii=True))
