"""Tighten a short burned-in subtitle at the timestamp that OCR sampled.
Read only the selected ROI around each sample. Return times, never images."""
import cv2, sys, json, math, numpy as np
cv2.setNumThreads(2)
def measure(cap, fps, item):
    start,end,anchor = item["start"],item["end"],item["anchor"]
    b=item["box"]
    if not 1<=fps<=120 or end-start>4.1 or end-start<.12 or not start<=anchor<end:
        return None
    index=round(anchor*fps)
    first=max(0,math.floor((start-1.15)*fps))
    last=math.ceil((end+1.15)*fps)
    cap.set(cv2.CAP_PROP_POS_FRAMES,first)
    frames=[]
    for frame in range(first,last+1):
        ok,img=cap.read()
        if not ok: break
        h,w=img.shape[:2]
        x1,x2=int(b['x']*w),int((b['x']+b['width'])*w)
        y1,y2=int(b['y']*h),int((b['y']+b['height'])*h)
        if x2-x1<12 or y2-y1<8 or abs(cap.get(cv2.CAP_PROP_POS_FRAMES)-frame-1)>1: return None
        gray=cv2.cvtColor(img[y1:y2,x1:x2],cv2.COLOR_BGR2GRAY)
        if gray.shape[1]>600:gray=cv2.resize(gray,(600,max(8,int(gray.shape[0]*600/gray.shape[1]))))
        frames.append(cv2.Laplacian(cv2.GaussianBlur(gray,(3,3),0),cv2.CV_32F))
    pos=index-first
    if not 0<=pos<len(frames):return None
    ref=frames[pos]
    if ref.std()<7: return None
    scores=[float(cv2.matchTemplate(f,ref,cv2.TM_CCOEFF_NORMED)[0,0]) for f in frames]
    a=pos
    z=pos
    while a>0 and scores[a-1]>.50: a-=1
    while z+1<len(scores) and scores[z+1]>.50: z+=1
    if (a==0 and first>0) or z+1==len(scores) or z-a<max(2,.10*fps):return None
    if min(scores[a:z+1])<.63 or (a>0 and scores[a-1]>.33) or scores[z+1]>.33: return None
    left=(first+a)/fps
    right=(first+z+1)/fps
    if abs(left-start)>1.01 or abs(right-end)>1.01:return None
    return dict(start=round(left,6),end=round(right,6),fps=round(fps,4))
cap=cv2.VideoCapture(sys.argv[1])
try:
    fps=cap.get(cv2.CAP_PROP_FPS)
    print(json.dumps([measure(cap,fps,v) for v in json.loads(sys.argv[2])]))
finally:
    cap.release()
