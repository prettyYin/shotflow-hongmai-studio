"""Local subtitle hints for whole-take library cards. No media is modified."""
import json
import sys

import cv2
from rapidocr_onnxruntime import RapidOCR


def collect(path, whole_demo=False):
    cv2.setNumThreads(1)
    reader = RapidOCR(intra_op_num_threads=2, inter_op_num_threads=1)
    video = cv2.VideoCapture(path)
    try:
        if not video.isOpened():
            raise RuntimeError("素材无法解码")
        count = int(video.get(cv2.CAP_PROP_FRAME_COUNT))
        fps = video.get(cv2.CAP_PROP_FPS)
        if count < 1 or fps <= 0:
            return []
        samples = min(22, max(4, round(count / fps / 3)))
        positions = {int((count - 1) * (i + .5) / samples) for i in range(samples)}
        positions.update((min(count-1, round(.25*fps)), max(0, count-1-round(.2*fps))))
        hints = []
        for index in sorted(positions):
            video.set(cv2.CAP_PROP_POS_FRAMES, index)
            ok, im = video.read()
            if not ok:
                continue
            h, w = im.shape[:2]
            # Leave out the persistent footer. Include mid-frame captions.
            im = im[0 if whole_demo else int(h*.44):int(h*.9)]
            if w > 640:
                im = cv2.resize(im, (640, round(im.shape[0]*640/w)), interpolation=cv2.INTER_AREA)
            result, _ = reader(im, use_cls=False)
            text = ''.join(t for box, t, score in result or [] if score >= .76 and len(t) >= 2)
            if text and (not hints or text != hints[-1]['text']):
                hints.append({'at': round(index / fps, 2), 'text': text[:80]})
        return hints
    finally:
        video.release()


if __name__ == '__main__':
    print(json.dumps(collect(sys.argv[1], '--one-take' in sys.argv[2:]), ensure_ascii=False))
