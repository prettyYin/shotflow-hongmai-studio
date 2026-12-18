"""Only aggregate presence and scene changes. No crops, embeddings or identity."""
import cv2, json, sys, os

def product_shape(gray):
    # A visual hint only. Look for a prominent upright container/box in the central area.
    h,w = gray.shape
    roi = gray[int(.08*h):int(.79*h),:]
    edges = cv2.Canny(cv2.GaussianBlur(roi,(5,5),0),42,110)
    contours = cv2.findContours(cv2.morphologyEx(edges,cv2.MORPH_CLOSE,cv2.getStructuringElement(cv2.MORPH_RECT,(5,7))),cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)[-2]
    for c in contours:
        x,y,b,d = cv2.boundingRect(c)
        if .075*w<b<.72*w and d>.16*h and 1.15<d/b<9 and abs(x+b/2-w/2)<.29*w and cv2.contourArea(c)>.56*b*d:
            return True
    return False

def describe(video, interval, count):
    cv2.setNumThreads(2)
    # Win32 OpenCV FileStorage may not accept non-ASCII absolute names.
    before = os.getcwd()
    try:
        os.chdir(cv2.data.haarcascades)
        detector = cv2.CascadeClassifier('haarcascade_frontalface_default.xml')
    finally:
        os.chdir(before)
    cap = cv2.VideoCapture(video)
    if not cap.isOpened():
        raise ValueError('无法解码预览视频')
    last, result = None, []
    try:
        for index in range(count):
            t = round(index * interval, 3)
            cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000)
            ok, frame = cap.read()
            if not ok:
                continue
            h, w = frame.shape[:2]
            scale = min(1., 480 / max(w,h))
            gray = cv2.cvtColor(cv2.resize(frame,(round(w*scale),round(h*scale))),cv2.COLOR_BGR2GRAY)
            thumb = cv2.resize(gray,(32,48),interpolation=cv2.INTER_AREA)
            change = round(float(cv2.absdiff(last,thumb).mean()),1) if last is not None else None
            last = thumb
            faces = [] if detector.empty() else detector.detectMultiScale(cv2.equalizeHist(gray),1.12,5,minSize=(38,38))
            result.append(dict(time=t, packageShape=product_shape(gray), sharp=round(float(cv2.Laplacian(gray,cv2.CV_32F).var()),1), change=change, grid=cv2.resize(thumb,(6,8),interpolation=cv2.INTER_AREA).flatten().tolist(), spread=round(float(thumb.std()),1), faces=None if detector.empty() else len(faces)))
    finally:
        cap.release()
    print(json.dumps(dict(samples=result, faceDetector=not detector.empty(), interval=interval)))
if __name__ == '__main__':
    describe(sys.argv[1],float(sys.argv[2]),min(240,int(sys.argv[3])))
