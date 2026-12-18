"""Offline hints for the shot classifier. A label never authorizes an edit."""
import json
import re
import sys
import cv2
from rapidocr_onnxruntime import RapidOCR


def scan(file, positions):
    cv2.setNumThreads(1)
    ocr = RapidOCR(intra_op_num_threads=2, inter_op_num_threads=1)
    capture = cv2.VideoCapture(file)
    if not capture.isOpened():
        raise RuntimeError("原片不可读")
    hits = []
    try:
        for at in positions:
            capture.set(cv2.CAP_PROP_POS_MSEC, at * 1000 / 30)
            ok, img = capture.read()
            if not ok:
                continue
            if img.shape[1] > 480:
                img = cv2.resize(img, (480, round(480 * img.shape[0] / img.shape[1])))
            rows, _ = ocr(img, use_cls=False)
            for box, text, confidence in rows or []:
                title = re.sub(r"\s+", "", text)
                if confidence < .75 or not re.search(r"明星|艺人|爱用好物推荐|达人推荐|博主实测|KO[LC]", title, re.I):
                    continue
                # Keep dialogue separate from persistent visual labels.
                if min(y for _, y in box) >= .70 * img.shape[0]:
                    continue
                hits.append(dict(frame=at, label=title[:64]))
    finally:
        capture.release()
    return hits


if __name__ == '__main__':
    print(json.dumps(scan(sys.argv[1], json.loads(sys.argv[2]))))
