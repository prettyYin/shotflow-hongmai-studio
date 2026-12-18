"""Trace a recurring light-on-dark title in a verified video region as text contours.
Input times and rectangle must be confirmed on the reference. No RGB background or
speech band is exported. Output is local, scoped by the reference fingerprint.
"""
import argparse, json, subprocess, os, tempfile
from pathlib import Path
import cv2
import numpy as np

def crop(file, rect, offset=None):
    x,y,w,h=rect
    cmd=['ffmpeg','-v','error','-nostdin','-threads','2','-filter_threads','1']
    if offset is not None: cmd+=['-ss',str(offset)]
    cmd+=['-i',file,'-vf',f'fps=30,crop={w}:{h}:{x}:{y}','-an']
    if offset is not None:cmd+=['-frames:v','1']
    return subprocess.Popen(cmd+['-pix_fmt','gray','-f','rawvideo','-'], stdout=subprocess.PIPE)

def trace(file,rect,times):
    x,y,w,h=rect
    images=[]
    for t in times:
        p=crop(file,rect,t)
        buf=p.communicate()[0]
        if p.returncode:raise RuntimeError('cannot decode reference')
        images.append(np.frombuffer(buf,np.uint8).reshape(h,w))
    field=np.percentile(images,12,axis=0)
    ink=(field>188).astype('uint8')
    n,labels,stats,_=cv2.connectedComponentsWithStats(ink)
    ink=np.isin(labels,np.where(stats[:,4]>=13)[0][1:]).astype('uint8')
    if not .12<ink.mean()<.67 or np.any(ink[[0,-1]]) or np.any(ink[:,[0,-1]]):
        raise ValueError('unreliable or clipped foreground')
    contours,_=cv2.findContours(ink,cv2.RETR_TREE,cv2.CHAIN_APPROX_SIMPLE)
    paths=[cv2.approxPolyDP(c,.72,True).reshape(-1,2).tolist() for c in contours if cv2.contourArea(c)>2]
    rim=(cv2.dilate(ink,np.ones((5,5),np.uint8))-ink).astype(bool)
    p=crop(file,rect)
    ranges=[]
    index=0
    while True:
        raw=p.stdout.read(w*h)
        if not raw:break
        pixels=np.frombuffer(raw,np.uint8).reshape(h,w)
        strokes=pixels[ink>0]
        match=strokes.mean()>205 and strokes.mean()-pixels[rim].mean()>26 and np.mean(strokes>171)>.91
        if match:
            if ranges and ranges[-1][1]==index:ranges[-1][1]+=1
            else:ranges.append([index,index+1])
        index+=1
    if p.wait():raise RuntimeError('frame analysis failed')
    return dict(rect=rect,paths=paths,ranges=[r for r in ranges if r[1]-r[0]>=30],frames=index)

if __name__=='__main__':
    a=argparse.ArgumentParser()
    a.add_argument('--source',required=True)
    a.add_argument('--rect',nargs=4,type=int,required=True)
    a.add_argument('--samples',nargs='+',type=float,required=True)
    a.add_argument('--out',type=Path,required=True)
    a.add_argument('--fingerprint',required=True,help='Verified ShotFlow source fingerprint')
    a.add_argument('--stars',action='store_true',help='Restore symmetric star decorations outside the title')
    opt=a.parse_args()
    if len(opt.fingerprint)!=64 or any(c not in '0123456789abcdef' for c in opt.fingerprint):
        raise ValueError('invalid fingerprint')
    info=json.loads(subprocess.check_output(['ffprobe','-v','error','-select_streams','v:0','-show_entries','stream=width,height','-of','json',opt.source]))['streams'][0]
    result=trace(opt.source,opt.rect,opt.samples)
    result.update(width=info['width'],height=info['height'],fingerprint=opt.fingerprint,stars=opt.stars)
    if not result['ranges']:raise ValueError('no verified title')
    print(len(result['paths']),result['frames'],result['ranges'][:18])
    with tempfile.NamedTemporaryFile(mode='w',dir=opt.out.parent,delete=False) as f:
        json.dump(result,f,separators=(',',':'))
    os.replace(f.name,opt.out)
