"""Compare two local OCR paths on synthetic bands. No user footage or remote calls.

From shotflow-4:
../v3-voice-clone/.subtitle-removal-venv/bin/python -B tests/intake_ocr_bench.py
"""
import json
import sys
import time
from pathlib import Path

import cv2
import numpy as np
from PIL import Image,ImageDraw,ImageFont
from rapidocr_onnxruntime import RapidOCR

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import finished_material_audit as audit

font_paths=['/System/Library/Fonts/STHeiti Medium.ttc','/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc']
font_path=next((p for p in font_paths if Path(p).is_file()),None)
caption='眼下遮瑕不卡纹' if font_path else 'Conceal 123'
width,height=360,108
region=(58,30,302,80)


def picture(text='',size=22,left=90,contrast=120,texture=False):
    base=Image.new('RGB',(width,height),(169,138,116))
    if texture:
        base=Image.fromarray(np.clip(np.asarray(base).astype(float)+np.random.default_rng(76).normal(0,8,(height,width,1)),0,255).astype(np.uint8))
    if text:
        font=ImageFont.truetype(font_path,size) if font_path else ImageFont.load_default(size)
        ImageDraw.Draw(base).text((left,52),text,font=font,anchor='lm',fill=(128+contrast,)*3,
                                  stroke_width=2 if size>14 else 1,stroke_fill=(128-contrast,)*3)
    return np.asarray(base).copy()


def run():
    cv2.setNumThreads(1)
    full=RapidOCR(intra_op_num_threads=2,inter_op_num_threads=1)
    quick=RapidOCR(intra_op_num_threads=2,inter_op_num_threads=1,det_limit_side_len=192)
    normal=picture(caption)
    cases=[(normal,picture()) for _ in range(22)]
    for i in (4,6,7,8):
        cases[i]=(normal,picture(texture=True))
    cases[3]=(normal,picture(caption,size=13))
    cases[9]=(normal,picture(caption,contrast=12))
    cases[11]=(picture(caption,left=58),picture(caption,left=58))
    cases[15]=(normal,picture(caption))
    cases[18]=(picture('再看亿遍' if font_path else '#name'),picture())
    cases[-1]=(normal,picture(caption,size=12,contrast=60))
    def evaluate(opt):
        start=time.perf_counter();decisions=[]
        for i,(before,after) in enumerate(cases):
            enabled=opt and audit.can_use_quick(i,len(cases),height)
            output,source=audit.read_pair(full,quick if enabled else None,before,after,0,height,region)
            decisions.append((bool(source),any(r[2] for r in source),
                              any(not safe and audit.same_caption_line(rect,region) for rect,_,safe in output)))
        return time.perf_counter()-start,decisions

    old,baseline=evaluate(False)
    new,actual=evaluate(True)
    changed=[i for i,(a,b) in enumerate(zip(baseline,actual)) if a!=b]
    print(json.dumps(dict(samples=len(cases),fullSeconds=round(old,3),mixedSeconds=round(new,3),
                          oldResiduals=sum(int(r[2]) for r in baseline),speedup=round(old/new,2),changes=changed)))
    assert sum(int(r[2])for r in baseline)>=3,'not enough positive OCR examples for this machine'
    assert not changed,'OCR decision differs on synthetic checks'

if __name__=='__main__':run()
