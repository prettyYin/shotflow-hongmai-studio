"""Offline subtitle-region OCR. CPU bounded, no model download or video edits."""
import argparse
import json
import os
import re
import subprocess
import time
from difflib import SequenceMatcher
from functools import lru_cache

os.environ.setdefault('OMP_NUM_THREADS', '2')
os.environ.setdefault('OPENBLAS_NUM_THREADS', '1')
try:
    os.nice(10)
except (AttributeError, OSError):
    pass


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--input', required=True)
    p.add_argument('--output', required=True)
    p.add_argument('--region', required=True)
    p.add_argument('--duration', type=float, required=True)
    p.add_argument('--style-samples')
    args = p.parse_args()
    import cv2
    from rapidocr_onnxruntime import RapidOCR
    cv2.setNumThreads(1)
    engine = RapidOCR(intra_op_num_threads=2, inter_op_num_threads=1)
    cap = cv2.VideoCapture(args.input)
    if not cap.isOpened():
        raise RuntimeError('无法读取视频')
    region = json.loads(args.region)
    if args.style_samples:
        import numpy as np
        with open(args.style_samples, encoding='utf-8') as f:
            cues = json.load(f)
        try:
            styles = {cue['key']: subtitle_style(cap, engine, cv2, np, cue, region) for cue in cues}
            for style in styles.values():
                if style:
                    style['renderFont'] = {key:style[key] for key in ('fontFamily','fontFace','fontFile','fontWeight')}
            with open(args.output, 'w', encoding='utf-8') as f:
                json.dump(styles, f, ensure_ascii=False)
        finally:
            cap.release()
        return
    started = time.monotonic()
    frames = []
    errors = 0

    def sample(t):
        nonlocal errors
        cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000)
        ok, frame = cap.read()
        if not ok:
            errors += 1
            return {'time': round(t, 3), 'text': '', 'confidence': 0, 'error': 'decode'}
        h, w = frame.shape[:2]
        x, y = int(w*region['x']), int(h*region['y'])
        right = min(w, int(w*(region['x']+region['width'])))
        bottom = min(h, int(h*(region['y']+region['height'])))
        crop = frame[y:bottom, x:right]
        if crop.shape[1] > 960:
            crop = cv2.resize(crop, (960, max(16, round(crop.shape[0]*960/crop.shape[1]))))
        result, _ = engine(crop, use_cls=False)
        rows = []
        for box, text, score in result or []:
            if score < .65 or not text.strip():
                continue
            xs, ys = [v[0] for v in box], [v[1] for v in box]
            rows.append({'text': text.strip(), 'confidence': float(score), 'x': min(xs), 'y': min(ys), 'height': max(ys)-min(ys)})
        # Read selected region in line order. ROI selection, not a guessed
        # semantic classifier, is what excludes headers and legal footers.
        # Subtitle letters are normally larger than packaging/legal copy.
        # Keep the dominant text line plus a same-size adjacent second line.
        # The user can tighten the region if product lettering is larger.
        candidates = [r for r in rows if len(r['text']) >= 4]
        if candidates:
            anchor = max(candidates, key=lambda r:r['height'])
            rows = [r for r in rows if r['height'] >= anchor['height']*.80 and abs(r['y']-anchor['y']) <= anchor['height']*1.6]
        rows.sort(key=lambda r: (round(r['y']/max(10,r['height']*.8)), r['x']))
        text = ''.join(r['text'] for r in rows)
        weight = sum(len(r['text']) for r in rows) or 1
        confidence = sum(len(r['text'])*r['confidence'] for r in rows)/weight
        return {'time': round(t, 3), 'text': text, 'confidence': round(confidence, 4)}

    try:
        count = int(args.duration*2)+1
        for i in range(count):
            t = min(max(0,args.duration-.03), i*.5)
            frames.append(sample(t))
        # One extra observation near detected changes: improves boundaries
        # without running OCR on every frame. Resolution remains approximate.
        extra = []
        for a,b in zip(frames, frames[1:]):
            if a['text'] != b['text'] and b['time']-a['time'] > .15:
                if SequenceMatcher(None,a['text'],b['text']).ratio() < .92:
                    extra.append(sample((a['time']+b['time'])/2))
        frames.extend(extra)
        frames.sort(key=lambda x:x['time'])
        if errors > max(3,len(frames)*.1):
            raise RuntimeError('视频抽帧失败过多，请检查视频解码')
        with open(args.output, 'w', encoding='utf-8') as f:
            json.dump({'frames':frames,'stats':{'ocrFrames':len(frames),'refinedFrames':len(extra),'decodeErrors':errors,'elapsedSeconds':round(time.monotonic()-started,2),'engine':'RapidOCR PP-OCRv4 · CPU','boundaryPrecision':'约0.25–0.5秒采样，非字级对齐'}},f,ensure_ascii=False)
    finally:
        cap.release()


def subtitle_style(cap, engine, cv2, np, cue, region):
    observations = []
    for fraction in (.36, .64, .5, .16, .84, .25, .75, .08, .92):
        style = sample_subtitle_style(cap, engine, cv2, np, cue, region, fraction)
        if not style:
            continue
        for previous in observations:
            if (previous.get('highlightMode') == style.get('highlightMode') and
                    previous['highlights'] == style['highlights'] and
                    abs(previous['x']-style['x']) <= .018 and abs(previous['y']-style['y']) <= .014 and
                    abs(previous['size']-style['size']) <= max(previous['size'], style['size'])*.14 and
                    abs(previous['width']-style['width']) <= max(previous['width'],style['width'])*.10 and
                    abs(previous['outline']-style['outline']) <= .045 and
                    abs(previous['emphasis']-style['emphasis']) <= .16):
                color_error = max(abs(int(previous['highlightColor'][i:i+2], 16)-int(style['highlightColor'][i:i+2], 16)) for i in (1, 3, 5))
                if not style['highlights'] or color_error <= 26:
                    prior = {item[1:]: item[0] for item in previous['fontFits']}
                    shared = [(score+prior[profile],profile) for score, *fields in style['fontFits']
                              if (profile:=tuple(fields)) in prior]
                    if shared:
                        _, (family, face, file, weight, expansion) = max(shared)
                        return {**{key:value for key,value in style.items() if key!='fontFits'},
                                'fontFamily':family,'fontFace':face,'fontFile':file,'fontWeight':weight,'inkExpansion':expansion,'verified': True}
        observations.append(style)
    return None


@lru_cache(maxsize=1)
def subtitle_fonts():
    from PIL import ImageFont
    if os.name == 'nt':
        directory = os.path.join(os.environ.get('WINDIR', r'C:\Windows'), 'Fonts')
        fonts = []
        for name, weight in [('msyh.ttc', 400), ('msyhbd.ttc', 700), ('simhei.ttf', 400), ('Deng.ttf', 400), ('Dengb.ttf', 700)]:
            file = os.path.join(directory, name)
            try:
                font = ImageFont.truetype(file, 64)
            except OSError:
                continue
            family, style = font.getname()
            face = f'{family} {style}' if style not in ('Regular', 'Normal') else family
            fonts.append((family, face, file, weight, 0, font))
        return fonts
    profiles = [('PingFang SC','Regular',400,0), ('PingFang SC','Medium',500,0), ('PingFang SC','Semibold',600,0),
                ('PingFang SC','Semibold',600,.014), ('PingFang SC','Semibold',600,.025),
                ('Heiti SC','Medium',500,0), ('Baoli SC','Regular',400,0),
                ('Yuanti SC','Bold',700,0)]
    found = []
    for family, face, weight, expansion in profiles:
        try:
            result = subprocess.check_output(['fc-match','-f','%{family}\n%{file}\n%{index}\n%{fullname}',
                                              f'{family}:style={face}'], text=True, timeout=3)
            names, file, index, full_name = result.splitlines()
            if family in names.split(',') and full_name:
                found.append((family, full_name.split(',')[0], file, weight, expansion, ImageFont.truetype(file, 64, index=int(index))))
        except (OSError, ValueError, subprocess.SubprocessError):
            continue
    return found


def identify_font(cv2, np, ink, text, edges, letters):
    def normalize(mask):
        y, x = np.where(mask)
        if len(x)<8 or x.max()-x.min()<3 or y.max()-y.min()<5:
            return None
        tight = mask[y.min():y.max()+1,x.min():x.max()+1].astype('uint8')
        return cv2.resize(tight, (32,32), interpolation=cv2.INTER_NEAREST).astype(bool)

    observed = []
    for letter in letters:
        start,end = round(edges[letter]),round(edges[letter+1])
        tile = ink[:,start:end]
        if not tile.size or not .05 < tile.mean() < .69:
            continue
        mask=normalize(tile)
        if mask is not None:
            observed.append((text[letter],mask))
    if not observed:
        return None
    rankings=[]
    for family, face, file, weight, expansion, font in subtitle_fonts():
        scores=[]
        for ch, actual in observed:
            raster=font.getmask(ch,mode='L',stroke_width=round(64*expansion))
            mask=normalize(np.asarray(raster).reshape(raster.size[1],raster.size[0])>=128)
            if mask is None:
                continue
            overlap=np.count_nonzero(actual & mask)/max(1,np.count_nonzero(actual | mask))
            density=abs(actual.mean()-mask.mean())
            scores.append(overlap-density*.75)
        if scores:
            rankings.append((float(np.median(scores)),family,face,file,weight,expansion))
    if not rankings:
        return None
    rankings.sort(reverse=True)
    score,family,face,file,weight,expansion=rankings[0]
    if score < .27:
        return None
    return {'fontFamily':family,'fontFace':face,'fontFile':file,'fontWeight':weight,'inkExpansion':expansion,
            'fontFits':[item for item in rankings if item[0]>=max(.27,score-.035)]}


_AGE_DIGITS = '零一二三四五六七八九'
_AGE_EXPRESSION = re.compile(r'([一二三四五六七八九]?十[一二三四五六七八九]?)(?=岁)')

def normalize_age(text):
    def replace(match):
        tens, units = match[1].split('十')
        return str(10 * (_AGE_DIGITS.index(tens) if tens else 1)
                   + (_AGE_DIGITS.index(units) if units else 0))
    return _AGE_EXPRESSION.sub(replace, text)


def outlined_run(cv2, np, patch, red, text):
    """Recognize a contiguous white-on-pink stroke, never a banner or a partial word."""
    if len(text) < 3 or not all('一' <= ch <= '鿿' for ch in text):
        return None
    h, w = red.shape
    if not .48 <= w / len(text) / h <= 1.35:
        return None
    near_white = (patch.min(axis=2) >= 210) & (np.ptp(patch, axis=2) < 38)
    # A stroke follows the white ink throughout each glyph, including its middle.
    kernel = np.ones((max(3, round(h * .17)) | 1,) * 2, 'uint8')
    border = cv2.dilate(near_white.astype('uint8'), kernel) > 0
    hits = []
    for i in range(len(text)):
        region = slice(round(i*w/len(text)), round((i+1)*w/len(text)))
        ink = red[:, region] > 0
        if ink.mean() <= .055:
            continue
        core = ink[h//4:h-h//4]
        if (not .14 <= ink.mean() <= .48 or (core.mean(axis=1) > .07).mean() < .68 or
                near_white[:, region].mean() < .10 or border[:, region][ink].mean() < .52):
            return None
        hits.append(i)
    if not hits or len(hits) == len(text) or len(hits) != hits[-1]-hits[0]+1:
        return None
    b, g, r = np.median(patch[red > 0], axis=0).astype(int)
    if min(g, b) < 65 or abs(g-b) > 35:
        return None
    return hits, f'#{r:02X}{g:02X}{b:02X}'


def sample_subtitle_style(cap, engine, cv2, np, cue, region, fraction):
    def characters(value):
        return [(i, ch.lower()) for i, ch in enumerate(value) if ch.isalnum()]

    target = characters(cue['text'])
    detected = None
    cap.set(cv2.CAP_PROP_POS_MSEC, 1000*(cue['start']+(cue['end']-cue['start'])*fraction))
    ok, frame = cap.read()
    if not ok or not target:
        return None
    height, width = frame.shape[:2]
    top = max(0, int(height*min(region['y']-.10, .59)))
    bottom = min(height, int(height*max(region['y']+region['height']+.02, .94)))
    crop = frame[top:bottom]
    scale = min(1, 960/width)
    sample = cv2.resize(crop, None, fx=scale, fy=scale) if scale < 1 else crop
    rows, _ = engine(sample, use_cls=False)
    for quad, text, confidence in rows or []:
        indexed = characters(text)
        match = SequenceMatcher(None, [ch for _, ch in indexed], [ch for _, ch in target], autojunk=False)
        score = match.ratio()
        # OCR may capture a longer or shorter line around the cue boundary.
        # The original OCR text stays the measurement source, while rendering
        # still uses the calibrated script.
        target_text = ''.join(ch for _, ch in target)
        indexed_text = ''.join(ch for _, ch in indexed)
        close_text = len(target) >= 7 and abs(len(indexed)-len(target)) <= 1 and score >= .85
        embedded = (min(len(target),len(indexed)) >= 7 and abs(len(indexed)-len(target)) <= 3
                    and (target_text in indexed_text or indexed_text in target_text))
        comparable_target, comparable_ocr = normalize_age(target_text), normalize_age(indexed_text)
        age_match = (comparable_target != target_text or comparable_ocr != indexed_text) and (
            len(comparable_target) == len(comparable_ocr) >= 6
            and sum(a != b for a,b in zip(comparable_target,comparable_ocr)) <= 1)
        if age_match:
            score = max(score,.86)
        if confidence >= .80 and (score >= .91 or close_text or embedded or age_match) and (not detected or score > detected[0]):
            detected = (score, quad, frame, top, scale, text, indexed, match.get_matching_blocks())
    if not detected:
        return None

    _, quad, frame, top, scale, text, indexed, matches = detected
    height, width = frame.shape[:2]
    left = max(0, round(min(point[0] for point in quad)/scale))
    right = min(width, round(max(point[0] for point in quad)/scale))
    y1 = max(0, top+round(min(point[1] for point in quad)/scale))
    y2 = min(height, top+round(max(point[1] for point in quad)/scale))
    if right-left < 8 or y2-y1 < 8 or (y2-y1)/height > .095:
        return None

    patch = frame[y1:y2, left:right]
    blue, green, red = cv2.split(patch.astype('int16'))
    red_backing = ((red > 195)&(green < 174)&(red-green > 63)&(green-blue < 38)).astype('uint8')
    span = np.count_nonzero(red_backing,axis=0) >= patch.shape[0]*.20
    stroke = None
    if np.count_nonzero(span) >= patch.shape[1]*.17 and red_backing.mean() >= .07:
        if not cue.get('allowOutline') or text != cue['text']:
            return None
        stroke = outlined_run(cv2, np, patch, red_backing, text)
        if not stroke:
            return None
    hsv = cv2.cvtColor(patch, cv2.COLOR_BGR2HSV)
    hue, saturation, value = cv2.split(hsv)
    dark = (value < 85).astype('uint8')
    edge = cv2.dilate(dark, np.ones((5, 5), dtype='uint8')) > 0
    yellow = (hue >= 16) & (hue <= 39) & (saturation >= 110) & (value >= 155) & edge
    white = (saturation < 60) & (value > 185) & edge
    glyph_widths = np.array([1.0 if ord(ch)>127 else .56 for ch in text])
    unit_width = (right-left)/max(1, sum(glyph_widths))
    boundaries = np.cumsum(np.r_[0, glyph_widths])*unit_width
    matched_letters = [(indexed[block.a+delta][0], target[block.b+delta][0])
                       for block in matches for delta in range(block.size)]

    def classify(edges):
        highlighted = []
        white_heights, yellow_heights = [], []
        for letter, script_letter in matched_letters:
            start, end = round(edges[letter]), round(edges[letter+1])
            colored, plain = yellow[:, start:end], white[:, start:end]
            gold, light = np.count_nonzero(colored), np.count_nonzero(plain)
            if gold > 8 and gold >= plain.size*.045 and gold > light*.82:
                highlighted.append((letter, script_letter))
                yellow_heights.append(np.count_nonzero(colored.any(axis=1)))
            elif light > 8:
                white_heights.append(np.count_nonzero(plain.any(axis=1)))
        emphasis = float(np.clip(np.median(yellow_heights)/max(1,np.median(white_heights)), 1, 1.28)) if white_heights and yellow_heights else 1
        return highlighted, emphasis

    highlighted, emphasis = classify(boundaries)
    if highlighted and emphasis > 1.06:
        adjusted = glyph_widths.copy()
        for letter, _ in highlighted:
            adjusted[letter] *= emphasis
        unit_width = (right-left)/max(1, sum(adjusted))
        highlighted, emphasis = classify(np.cumsum(np.r_[0, adjusted])*unit_width)
    highlights = [script_letter for _, script_letter in highlighted]
    gold_count, light_count = np.count_nonzero(yellow), np.count_nonzero(white)
    if not np.count_nonzero(dark) or gold_count+light_count < max(16, patch.shape[0]*patch.shape[1]*.024):
        return None
    if highlighted:
        letters = [letter for letter, _ in highlighted]
        if len(letters) != letters[-1]-letters[0]+1:
            return None
        ratings = []
        for start_letter in range(max(0, letters[0]-2), min(len(text), letters[0]+3)):
            for end_letter in range(max(start_letter+1, letters[-1]), min(len(text), letters[-1]+3)+1):
                adjusted = glyph_widths.copy()
                adjusted[start_letter:end_letter] *= emphasis
                edges = np.cumsum(np.r_[0, adjusted])*(right-left)/sum(adjusted)
                start, end = round(edges[start_letter]), round(edges[end_letter])
                if end <= start:
                    continue
                contained = np.count_nonzero(yellow[:, start:end])/gold_count
                spill = np.count_nonzero(white[:, start:end])/max(1, light_count)
                ratings.append((contained-spill, start_letter, end_letter, sum(adjusted)))
        ratings.sort(reverse=True)
        if not ratings or ratings[0][0] < .64 or (len(ratings)>1 and ratings[0][0]-ratings[1][0] < .055):
            return None
        _, start_letter, end_letter, span = ratings[0]
        highlights = [script_letter for letter, script_letter in matched_letters if start_letter <= letter < end_letter]
        if len(highlights)!=(end_letter-start_letter):
            return None
        unit_width = (right-left)/span
        adjusted = glyph_widths.copy()
        adjusted[start_letter:end_letter] *= emphasis
        boundaries = np.cumsum(np.r_[0, adjusted])*unit_width
    elif gold_count > max(40, light_count*.13):
        return None
    color = '#FFE34E'
    if highlights and yellow.any():
        b, g, r = np.median(patch[yellow & (value >= np.percentile(value[yellow], 72))], axis=0).astype(int)
        color = f'#{r:02X}{g:02X}{b:02X}'
    size = min((y2-y1)*1.30, unit_width*1.19)
    outline = min(.14, max(.045, np.mean(dark)*.31))
    expanded_edge = cv2.dilate(dark,np.ones((max(5,round(size*.15))|1,)*2,dtype='uint8'))>0
    ink = (((saturation < 60) & (value > 200)) | ((hue >= 16) & (hue <= 39) & (saturation >= 110) & (value >= 170))) & expanded_edge
    if stroke:
        if highlights:
            return None
        highlights, color = stroke
        dark = dark | red_backing
        outline = min(.14, max(.045, np.mean(dark)*.31))
    letters = [letter for letter,_ in matched_letters]
    profile = None if stroke else identify_font(cv2,np,ink,text,boundaries,letters)
    if not profile and not highlighted:
        # Restrict white foreground to enclosed outlines on light clothing/backgrounds.
        closed = cv2.morphologyEx(dark, cv2.MORPH_CLOSE, np.ones((3, 3),'uint8'))
        contours, _ = cv2.findContours(closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        enclosed = cv2.drawContours(np.zeros_like(dark), contours, -1, 1, -1)
        ink = (saturation < 60) & (value > 200) & (enclosed > 0)
        profile = identify_font(cv2,np,ink,text,boundaries,letters)
    if stroke and profile:
        profile['highlightMode'] = 'outline'
    if not profile:
        return None
    return {**profile,'x': (left+right)/2/width, 'y': (y1+y2)/2/height, 'size': size/height, 'width': (right-left)/width,
            'outline': outline, 'emphasis': emphasis, 'highlights': highlights, 'highlightColor': color}


if __name__ == '__main__':
    main()
