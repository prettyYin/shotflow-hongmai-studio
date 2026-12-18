'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {validatePlan,sourceInterval,repeatsSource,cutFrames,besideCut}=require('./storyboard');
const {lockedSource}=require('./public/original-locks');
const {creatorFits}=require('./creator-audio');
const {segment,MINIMUM_DIFFERENCE}=require('./picture-review');

const titles=require('./reference-title');
const v9=require('./production-v9');
const FPS=30;
const TARGET_TOLERANCE=3;
const FLASH_FRAMES=7;
const frameTime=n=>String(n/FPS);
const toFrame=seconds=>Math.round(seconds*FPS);
const styleKey=cue=>JSON.stringify([cue.sampleStart.toFixed(3),cue.sampleEnd.toFixed(3),cue.text]);
const filterPath=file=>file.replace(/\\/g,'/').replace(/:/g,'\\:').replace(/'/g,"'\\\\''");

function assTime(seconds){
  // libass evaluates a cue at the frame PTS. Rounding 2/30 to .07 would
  // delay that boundary by one frame. Use the preceding centisecond.
  const ticks=Math.max(0,Math.floor(toFrame(seconds)*100/FPS));
  return `${Math.floor(ticks/360000)}:${String(Math.floor(ticks/6000)%60).padStart(2,'0')}:${String(Math.floor(ticks/100)%60).padStart(2,'0')}.${String(ticks%100).padStart(2,'0')}`;
}

// Short strings are ambiguous to font detection. Keep a single verified face
// through a passage while retaining each line's actual placement and highlights.
function harmonizeCaptions(parts){
  const passages=[];
  const done=new Set();
  for(const part of parts)for(const cue of part.cues||[]){
    const key=styleKey(cue);
    if(done.has(key))continue;
    done.add(key);
    if(!cue.style?.verified||!cue.style.fontFamily)continue;
    const prev=passages.at(-1)?.at(-1);
    if(!prev||cue.sampleStart-prev.sampleEnd>6||Math.abs(cue.style.size/prev.style.size-1)>.22||
      Math.abs(cue.style.x-prev.style.x)>.04||Math.abs(cue.style.y-prev.style.y)>.08)passages.push([]);
    passages.at(-1).push(cue);
  }
  const chosen=new Map();
  for(const passage of passages){
    const fonts=new Map();
    for(const {style} of passage){
      const id=style.fontFamily+'|'+style.fontWeight;
      if(!fonts.has(id))fonts.set(id,[]);
      fonts.get(id).push(style);
    }
    const main=[...fonts.values()].sort((a,b)=>b.length-a.length)[0];
    if(main.length<=passage.length/2||main.length<2)continue;
    const face=main.slice().sort((a,b)=>a.outline-b.outline)[Math.floor(main.length/2)];
    for(const cue of passage)chosen.set(styleKey(cue),face);
  }
  for(const part of parts)for(const cue of part.cues||[]){
    const face=chosen.get(styleKey(cue));
    if(!face)continue;
    for(const key of ['fontFile','fontFace','fontFamily','fontWeight','outline'])cue.style[key]=face[key];
  }
}

function styledAss(cues,width,height){
  const header=`[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
ScaledBorderAndShadow: yes
WrapStyle: 2

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,PingFang SC,24,&H00F5F7F7,&H00000000,&H4D202020,&HB8000000,0,0,0,0,100,100,0,0,1,1,0,5,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
  let lastFrame=0;
  return header+cues.map(cue=>{
    const {style}=cue;
    if(toFrame(cue.end)<=toFrame(cue.start))return '';
    if(toFrame(cue.start)<lastFrame||!cue.text?.trim()||cue.text.includes('�'))
      throw Error('替换字幕存在同帧重叠、空行或损坏字符');
    lastFrame=toFrame(cue.end);
    if(![style.x,style.y,style.size,style.outline].every(Number.isFinite)||style.size<=0||
      style.x<=0||style.x>=1||style.y<=0||style.y>=1||style.outline<0)
      throw Error('替换字幕样式或位置无效');
    const highlights=new Set(style.highlights);
    const highlightColor=/^#[0-9a-f]{6}$/i.test(style.highlightColor||'')
      ? '&H'+style.highlightColor.slice(1).match(/../g).reverse().join('')+'&' : '&H7BD7F3&';
    const glyphs=Array.from(cue.text.replace(/[\\{}]/g,char=>({'\\':'＼','{':'｛','}':'｝'}[char])));
    const emphasis=Number.isFinite(style.emphasis)&&style.emphasis>0?style.emphasis:1;
    let line=0,units=0;
    for(const [idx,glyph] of glyphs.entries()){
      if(glyph==='\n')line=0;
      else line+=(glyph.codePointAt(0)>127?1:.56)*(highlights.has(idx)?emphasis:1);
      units=Math.max(units,line);
    }
    const room=width*Math.min(.87,2*Math.min(style.x,1-style.x)-.04);
    const size=Math.max(12,Math.round(Math.min(style.size*height,room/Math.max(1,units))));
    if(size*units>room+units||size*(cue.text.split('\n').length+.1)>height*2*Math.min(style.y,1-style.y))
      throw Error('替换字幕超出可显示区域');
    const outline=(size*style.outline).toFixed(1),shadow=(size*.027).toFixed(1);
    let previous=false;
    const text=glyphs.map((glyph,index)=>{
      const highlighted=highlights.has(index);
      const tint=style.highlightMode==='outline'
        ? (highlighted?'\\3c'+highlightColor+'\\3a&H00&':'\\3c&H202020&\\3a&H4D&')
        : '\\1c'+(highlighted?highlightColor:'&HF5F7F7&');
      const marker=highlighted===previous?'':'{'+tint+'\\fs'+(highlighted?Math.round(size*emphasis):size)+'}';
      previous=highlighted;
      return marker+(glyph==='\n'?'\\N':glyph);
    }).join('');
    const weight=Number.isInteger(style.fontWeight)&&style.fontWeight>=100&&style.fontWeight<=900?style.fontWeight:0;
    const position=`\\an5\\pos(${Math.round(style.x*width)},${Math.round(style.y*height)})\\fn${style.fontFamily||style.fontFace}\\b${weight}\\fs${size}\\bord${outline}\\shad${shadow}`;
    const timing=`,${assTime(cue.start)},${assTime(cue.end)},Default,,0,0,0,,`;
    return `Dialogue: 0${timing}{${position}}${text}`;
  }).join('\n')+'\n';
}

function replacementCues(item,start,end){
  return (item.captionTiming?.cues||[]).flatMap(cue=>{
    const from=Math.max(start/FPS,Number(cue.start)),to=Math.min(end/FPS,Number(cue.end));
    const wholeLine=Number.isFinite(cue.sampleStart)&&cue.sampleStart>=0&&cue.sampleStart<=cue.start&&
      Number.isFinite(cue.sampleEnd)&&(cue.sampleEnd>=cue.end||
        // A locally verified tail extends the display, not the style sample.
        cue.sampleEnd>cue.start&&Array.isArray(cue.tailFrames)&&cue.tailFrames.length>=3&&cue.tailFrames.length<=8&&
        cue.tailFrames.length===toFrame(cue.end)-toFrame(cue.sampleEnd)+2&&
        cue.tailFrames.every((n,i)=>n===toFrame(cue.sampleEnd)-2+i));
    return to>from&&cue.text?.trim()&&!cue.estimated?[{start:from-start/FPS,end:to-start/FPS,text:cue.text,
      sampleStart:wholeLine?cue.sampleStart:Number(cue.start),sampleEnd:wholeLine?cue.sampleEnd:Number(cue.end)}]:[];
  });
}

function clipTime(frame){
  return String(Math.floor(frame/1800)).padStart(2,'0')+':'+((frame%1800)/FPS).toFixed(2).padStart(5,'0');
}
function layout(plan,context,{automatic=false,rebuildSubtitles=false,recover=false,safeEdges=[],reviewedOverlays,pendingText,clock}={}) {
  const total=toFrame(context.benchmark.videoDuration||context.benchmark.duration);
  const mediaEnd=toFrame(context.benchmark.duration);
  if(!total || !Array.isArray(plan) || !plan.length)throw Error('请先生成原版换画面方案');
  const scenes=[...plan].sort((a,b)=>a.sourceRange?.start-b.sourceRange?.start);
  const locks=context.originalLocks??context.benchmark.scenes??[];
  const parts=[],used=new Map();
  const cuts=cutFrames(context.benchmark.cutTimes,total/FPS);
  let cursor=0;
  for(const [index,shot] of scenes.entries()) {
    const start=toFrame(Number(shot.sourceRange?.start)),requestedEnd=toFrame(Number(shot.sourceRange?.end));
    const end=requestedEnd<=mediaEnd?Math.min(requestedEnd,total):requestedEnd;
    if(!Number.isFinite(start)||!Number.isFinite(end)||start<cursor||end<=start||end>total)throw Error('原片分镜时间重叠或越界，请检查分段');
    if(cursor<start)parts.push({start:cursor,end:start});
    const locked=shot.locked||lockedSource(shot,locks);
    const brief=shot.visualIntent||shot.visualDescription||shot.text;
    const recovery=recover&&!locked&&end-start>FLASH_FRAMES&&!besideCut(cuts,start)&&!besideCut(cuts,end)&&
      !shot.joinsPrevious&&!scenes[index+1]?.joinsPrevious&&shot.recoveryRanges?.length
      ?{shot,choices:shot.recoveryRanges,cues:replacementCues(shot,start,end)}:undefined;
    if(shot.keepOriginal||locked)parts.push({start,end,brief,locked,joinsPrevious:shot.joinsPrevious,recovery});
    else try {
      if(shot.needsReview&&!shot.matchConfirmed)throw Error(`第 ${index+1} 镜（${(start/FPS).toFixed(1)} 秒）有替换画面待确认，可确认后继续或保留原画`);
      let item;
      try{[item]=validatePlan([{...shot,strictTiming:false,needsReview:false,text:shot.text||'原片口播'}],context.assets)}
      catch(error){throw Error(`第 ${index+1} 镜（${(start/FPS).toFixed(1)} 秒）的替换素材不可用，请更换素材或保留原画`,{cause:error})}
      const music=context.allowedRanges?.some(r=>r.kind==='music'&&r.start===start&&r.end===end);
      if(context.allowedRanges&&!require('./source-ranges').allowed(context,{start,end,music,creator:item.asset.creatorAudio,creatorKind:require('./whole-takes').kind(item.asset)}))
        throw Error('替换位置与当前原片可选范围不一致，请重新匹配');
      if(music)item.text='';
      const swap=item.asset.creatorAudio&&clock?.spans.find(x=>x.start===start&&x.end===end&&x.id===item.assetId);
      if(!swap&&item.available+.0001<(end-start)/FPS)throw Error(`原片 ${frameTime(start)} 秒处的替换素材不足 ${((end-start)/FPS).toFixed(2)} 秒，请换长片或保留原画`);
      const interval=item.asset.replay?.interval||item.asset.micro?.interval||sourceInterval(item);
      let cues;
      if(item.asset.creatorAudio){
        if(swap&&item.actionEvidence?.creator?.kind!==require('./whole-takes').kind(item.asset))throw Error('整段素材类别与审核不符');
        if(item.sourceStart!==0||Math.abs(Number(item.sourceEnd)-item.asset.duration)>.001||
          (swap?swap.frames!==toFrame(item.asset.duration)||!item.actionEvidence?.creator||!item.actionEvidence?.lipTimingOK:
          !creatorFits({...item,sourceRange:{start:start/FPS,end:end/FPS}},item.asset))){
          throw Error('出镜片段须整段匹配口播和时长，保留原画');
        }
      }else if(item.asset.replay){
        // This server-only slice contains the approved subtitle and title pixels.
        if(toFrame(item.sourceStart)!==start||toFrame(item.asset.usableStart)!==start||toFrame(item.asset.usableEnd)!==end)
          throw Error('不可移动已认可的完整区间');
        cues=[];
      }else if(rebuildSubtitles){
        const overlays=require('./local-overlay');
        const clean=overlays.cleanWindow(item.asset,item.sourceStart,(end-start)/FPS);
        const unknown=!clean&&!reviewedOverlays?.has(overlays.key(item.asset,toFrame(item.sourceStart),start,end));
        const location=clipTime(start)+'–'+clipTime(end)+'「'+(item.asset.name||item.asset.id)+'」';
        if(unknown&&(!pendingText||!overlays.canReview(context,item,start,end)))
          throw Error('替换素材未确认去字幕 · '+location+' 可能带有原字幕。请在「更换画面」中换素材或保留原画。');
        cues=music?[]:replacementCues(item,start,end);
        if(!music&&!cues.length)throw Error('分镜缺少可靠的逐句字幕时间');
        if(unknown){
          // Only preflight collects these. Keep the original in its estimate.
          // Rendering still requires an exact server-side review receipt.
          pendingText.push(location);
          parts.push({start,end,brief,joinsPrevious:shot.joinsPrevious,fallback:'画面文字待复核'});
          cursor=end;
          continue;
        }
      }
      if(repeatsSource(interval,used))throw Error('素材区间在成片内重复');
      used.set(interval.key,[...used.get(interval.key)||[],interval]);
      parts.push({start,end,item,cues,brief,joinsPrevious:shot.joinsPrevious,recovery,voiceover:!music&&!item.asset.creatorAudio});
    }catch(error){
      if(!automatic)throw error;
      parts.push({start,end,brief,fallback:error.message,joinsPrevious:shot.joinsPrevious,recovery});
    }
    cursor=end;
  }
  if(cursor<total)parts.push({start:cursor,end:total});
  if(automatic){
    const groups=[];
    // Only the server-side planner can approve an extra edit point. A nearby
    // source cut is harmless on the side covered by a replacement, but a
    // surviving 1–7 frame tail on the retained side would flash.
    const approved=new Set(safeEdges);
    for(const part of parts){
      const prev=groups.at(-1)?.at(-1);
      const t=part.start;
      const risky=besideCut(cuts,t)&&(!approved.has(t)||[...cuts].some(c=>
        Math.abs(c-t)<=FLASH_FRAMES&&(c<t?!prev?.item:!part.item)));
      if(groups.length&&(part.joinsPrevious||risky))groups.at(-1).push(part);
      else groups.push([part]);
    }
    for(const group of groups){
      const first=group[0];
      const continuous=first.item&&group.every(part=>part.item?.assetId===first.item.assetId&&
        Math.abs(part.item.sourceStart-first.item.sourceStart-(part.start-first.start)/FPS)<.001);
      if(continuous)continue;
      for(const part of group)if(part.item){
        delete part.item;
        delete part.cues;
        part.fallback='替换会切断原片镜头，保留完整原画';
      }
    }
  }
  protectSourceLines(parts,context,automatic);
  return parts.reduce((all,part)=>{
    if(!part.item&&!part.recovery && all.length && !all.at(-1).item&&!all.at(-1).recovery &&
      part.fallback===all.at(-1).fallback&&part.locked===all.at(-1).locked&&part.brief===all.at(-1).brief)all.at(-1).end=part.end;
    else all.push(part);
    return all;
  },[]);
}

function visualChange(parts,totalClips,scenes) {
  const replacements=parts.filter(part=>part.item);
  const frames=replacements.reduce((sum,part)=>sum+part.end-part.start,0);
  const replacedPercent=Number((100*frames/parts.at(-1).end).toFixed(1));
  if(scenes?.length)totalClips=scenes.length;
  const replacedClips=scenes?.length?scenes.filter(s=>replacements.some(p=>
    p.start<toFrame(s.end)&&p.end>toFrame(s.start))).length:replacements.length;
  return {replacedClips,totalClips,replacedClipPercent:Number((100*replacedClips/totalClips).toFixed(1)),
    replacedPercent,retainedPercent:Number((100-replacedPercent).toFixed(1))};
}

function checkReplacementTarget(parts,minimum,allowBelow=false){
  const frames=parts.reduce((total,part)=>total+(part.item?part.end-part.start:0),0);
  const actual=100*frames/parts.at(-1).end;
  if(minimum>0&&actual+1e-7<minimum-TARGET_TOLERANCE){
    if(allowBelow)return `实际替换 ${actual.toFixed(1)}%，低于本次目标 ${minimum}% 的允许下限，已按实际比例生成。`;
    throw Error(`通过检查的替换时长为 ${actual.toFixed(1)}%，低于设定的 ${minimum}%（允许相差 ${TARGET_TOLERANCE} 个百分点）`);
  }
  if(minimum>0&&actual<minimum)return `实际替换 ${actual.toFixed(1)}%，目标 ${minimum}%，在允许的 ${TARGET_TOLERANCE} 个百分点内，已继续生成。`;
}

function keepRunOriginal(run,reason){
  for(const part of run.members){
    if(!part.item)continue;
    delete part.item;
    delete part.cues;
    part.fallback=reason;
  }
}

function canTryAnotherSource(reason){
  return /候选动作未通过|候选素材区间内部|无法确认替换动作完整|同源画面|画面差异待确认/.test(reason);
}

function offsetStarts(start,end,duration){
  const spare=end-start-duration;
  if(spare<.6)return [];
  return [...new Set([spare/8,spare/2].map(offset=>Math.floor((start+offset)*FPS+1e-7)/FPS))];
}

function encodingRuns(parts){
  const runs=[];
  for(const part of parts){
    const previous=runs.at(-1);
    const continuous=previous?.end===part.start&&previous.item?.assetId===part.item?.assetId&&(!part.item||
      Math.abs(part.item.sourceStart-previous.item.sourceStart-(part.start-previous.start)/FPS)<.001);
    if(!continuous){runs.push({...part,members:[part],cues:[...part.cues||[]]});continue;}
    const offset=(part.start-previous.start)/FPS;
    previous.end=part.end;
    previous.members.push(part);
    previous.cues.push(...(part.cues||[]).map(cue=>({...cue,start:cue.start+offset,end:cue.end+offset})));
  }
  return runs;
}

function protectSourceLines(parts,context,automatic){
  const check=require('./caption-boundaries').guard(context);
  for(const run of encodingRuns(parts)){
    if(!run.item||run.item.asset?.creatorAudio)continue;
    const display=run.cues.map(c=>({...c,start:run.start+toFrame(c.start),end:run.start+toFrame(c.end)}));
    const problem=check(run,run.members.flatMap(p=>p.item.captionTiming?.cues||[]),display);
    if(!problem)continue;
    if(!automatic)throw Error(problem.reason);
    keepRunOriginal(run,problem.reason);
    for(const p of run.members)delete p.recovery;
  }
}

function protectShortSplices(parts){
  let changed=false;
  for(;;){
    const runs=encodingRuns(parts),remove=new Set();
    for(const [index,run] of runs.entries()){
      if(run.end-run.start>FLASH_FRAMES)continue;
      if(run.item)remove.add(run);
      else for(const neighbor of [runs[index-1],runs[index+1]])if(neighbor?.item)remove.add(neighbor);
    }
    if(!remove.size)return changed;
    for(const run of remove)keepRunOriginal(run,'切换会出现瞬间闪画，已保留完整原画');
    changed=true;
  }
}

function retrySources(run,parts,assets,{diverse=false,offsetSearch=false}={}){
  const duration=(run.end-run.start)/FPS;
  const original=run.item;
  const ranges=original.alternateRanges||[];
  const used=new Map();
  for(const part of parts){
    if(!part.item||run.members.includes(part))continue;
    const interval=sourceInterval(part.item);
    used.set(interval.key,[...used.get(interval.key)||[],interval]);
  }
  const choices=[];
  const add=(asset,start,end,provider,evidenceTimes)=>{
    if(!asset?.enabled||!Number.isFinite(start)||!Number.isFinite(end)||start+duration>end+.0001||start<(Number(asset.usableStart)||0)||
      start+duration>Math.min(asset.duration,Number(asset.usableEnd)||asset.duration)+.0001||
      !asset.segments?.some(range=>range.overlay===false&&range.start<=start+.0001&&range.end>=start+duration-.0001)||
      repeatsSource(sourceInterval({assetId:asset.id,asset,sourceStart:start,
        sourceRange:{start:run.start/FPS,end:run.end/FPS}}),used)||
      choices.some(choice=>choice.asset.id===asset.id&&Math.abs(choice.start-start)<.001)||
      (asset.id===original.assetId&&Math.abs(start-original.sourceStart)<.001))return;
    choices.push({asset,start,end,provider,evidenceTimes});
  };
  if(offsetSearch){
    const windows=[{assetId:original.assetId,start:original.sourceStart,end:original.sourceEnd,
      provider:original.candidateProvider,evidenceTimes:original.evidenceTimes},...ranges];
    for(const candidate of windows){
      const spare=candidate.end-candidate.start-duration;
      if(spare<.6)continue;
      if(candidate!==windows[0]&&!run.members.every(({item})=>item.alternateRanges?.some(r=>
        r.assetId===candidate.assetId&&r.start===candidate.start&&r.end===candidate.end)))continue;
      for(const start of offsetStarts(candidate.start,candidate.end,duration)){
        add(assets.find(asset=>asset.id===candidate.assetId),start,candidate.end,candidate.provider,candidate.evidenceTimes);
        if(choices.length>=2)break;
      }
      if(choices.length>=2)break;
    }
    return choices;
  }
  for(const candidate of ranges){
    if(choices.length>=(diverse?5:4))break;
    if(diverse&&(candidate.assetId===original.assetId||choices.some(choice=>choice.asset.id===candidate.assetId)))continue;
    if(candidate.assetId===original.assetId&&candidate.start<=original.sourceStart+.001&&
      candidate.end>=original.sourceStart+duration-.0001)continue;
    if(!run.members.every(({item})=>item.alternateRanges?.some(r=>
      r.assetId===candidate.assetId&&r.start===candidate.start&&r.end===candidate.end)))continue;
    add(assets.find(asset=>asset.id===candidate.assetId),candidate.start,candidate.end,candidate.provider,candidate.evidenceTimes);
  }
  const range=original.asset.segments?.find(range=>range.overlay===false&&
    range.start<=original.sourceStart+.0001&&range.end>=original.sourceStart+duration-.0001);
  if(range&&!diverse&&choices.length<4){
    const end=Math.min(range.end,original.sourceEnd??range.end);
    const tail=Math.floor((end-duration)*FPS+1e-7)/FPS;
    if(tail-original.sourceStart>=.30)add(original.asset,tail,end,original.candidateProvider,original.evidenceTimes);
  }
  return choices;
}

const budget=require('./public/replacement-budget');
function replacementTarget(body){
  if(body.repeatPolicy){
    const {version,sourceRevision,totalFrames,selection}=body.replacementBudget||{};
    return {...budget.framework(body.repeatPolicy,totalFrames),version,sourceRevision,...(selection?{manual:true,selection}:{})};
  }
  if(body.replacementTargetPercent==null&&body.originalCoverageRange!==true)return null;
  const target=body.replacementTargetPercent??(Number(body.minimumReplacementPercent)||30);
  if(typeof target!=='number'||!Number.isFinite(target)||target<20||target>(body.replacementBasis==='replaceable'?100:50)){
    throw Error(body.replacementBasis==='replaceable'?'可替换画面目标须为 20%–100%':'整片目标须为 20%–50%');
  }
  if(body.replacementBasis==='replaceable'){
    const {baseFrames,totalFrames}=body.replacementBudget||{};
    const b=budget.source(target,baseFrames,totalFrames,body.replacementBudget?.manual?body.replacementBudget.goal:undefined);
    const {version,sourceRevision}=body.replacementBudget;
    return version?{...b,version,sourceRevision}:b;
  }
  return {target, lower:Math.max(20,target-TARGET_TOLERANCE), upper:Math.min(50,target+TARGET_TOLERANCE)};
}

function limitCoverage(parts,band){
  if(band.repeatPolicy)return; // A lower bound only. Do not discard a complete action.
  const total=parts.at(-1).end;
  const runs=encodingRuns(parts).filter(run=>run.item);
  const available=runs.reduce((sum,run)=>sum+run.end-run.start,0);
  const relative=band.basis==='replaceable';
  const desired=relative?band.goal:total*band.target/100, lower=relative?band.lo:total*band.lower/100, upper=relative?band.wholeHi:total*band.upper/100;
  if(available<=desired)return;
  const cap=Math.min(available,Math.floor(upper+1e-7));
  const choices=new Array(cap+1);
  choices[0]={score:0};
  // Keep only whole continuous runs and prefer higher-quality footage at equal duration.
  for(const run of runs){
    const frames=run.end-run.start;
    const preferred=run.members.some(part=>part.item.preferReplacement);
    const score=frames*((run.item.score||0)+(preferred?100:0));
    for(let count=cap;count>=frames;count--){
      const prior=choices[count-frames];
      if(prior&&(!choices[count]||prior.score+score>choices[count].score)){
        choices[count]={score:prior.score+score,prior,run};
      }
    }
  }
  let best=-1;
  for(let count=Math.ceil(lower-1e-7);count<=cap;count++){
    if(!choices[count])continue;
    if(relative&&count>band.hi){
      if(best>=0&&best<=band.hi)break;
      const selected=[];
      for(let c=choices[count];c?.run;c=c.prior)selected.push(c.run);
      if(!budget.accepts(band,count,selected))continue;
    }
    if(best<0||Math.abs(count-desired)<Math.abs(best-desired)||
      (Math.abs(count-desired)===Math.abs(best-desired)&&choices[count].score>choices[best].score))best=count;
  }
  if(best<0){
    for(best=relative?Math.min(cap,band.hi):cap;best>0&&!choices[best];best--){}
    if(!best&&runs.length&&!relative)return;
  }
  const retained=new Set();
  for(let choice=choices[best];choice?.run;choice=choice.prior)retained.add(choice.run);
  for(const run of runs)if(!retained.has(run))keepRunOriginal(run,'为贴近本次替换目标，保留完整原画');
}

function replacementGaps(parts){
  return parts.filter(part=>!part.item&&!part.locked&&(part.brief||part.fallback)&&!part.fallback?.startsWith('为贴近本次替换目标'))
    .map(part=>({start:part.start/FPS,end:part.end/FPS,brief:part.brief,
      reason:part.fallback||'暂无通过复核的替换素材'}));
}

function checkCoverage(parts,body){
  const band=replacementTarget(body);
  if(!band)return checkReplacementTarget(parts,body.minimumReplacementPercent,body.allowBelowReplacementTarget===true);
  const frames=parts.reduce((sum,part)=>sum+(part.item?part.end-part.start:0),0);
  const total=parts.at(-1).end;
  const actual=100*frames/total;
  const relative=band.basis==='replaceable';
  if(relative&&total!==band.totalFrames)throw Error('原片时长已变化，请重新预估');
  const share=relative?(band.baseFrames?frames*100/band.baseFrames:0):actual;
  const difference=share-band.target;
  const passed=relative?budget.accepts(band,frames,encodingRuns(parts).filter(r=>r.item)):
    actual+1e-7>=band.lower&&actual-1e-7<=band.upper;
  const detail={...(band.repeatPolicy?{repeatPolicy:band.repeatPolicy}:{}),targetPercent:Number(band.target.toFixed(2)),lowerPercent:Number(band.lower.toFixed(2)),upperPercent:Number(band.upper.toFixed(2)),...(band.manual?{manual:true}:{}),
    actualPercent:Number(actual.toFixed(1)),differencePoints:Number(difference.toFixed(1)),passed,
    ...(relative?{basis:band.basis,baseFrames:band.baseFrames,replaceableSeconds:band.baseFrames/FPS,
      targetSeconds:band.goal/FPS,actualOfReplaceablePercent:Number(share.toFixed(2)),
      wholeAction:passed&&frames>band.hi,wholeUpperPercent:band.wholeUpper}:{}),
    passedSeconds:frames/FPS,missingSeconds:Math.max(0,(relative?(band.baseFrames?band.lo:0):Math.ceil(total*band.lower/100-1e-7))-frames)/FPS};
  if(!passed&&body.replacementPreview!==true){
    const error=new Error(relative?(!band.baseFrames?'当前无可替换画面，请补充素材或检查锁定区间':
      '可替换共 '+(band.baseFrames/FPS).toFixed(2)+' 秒，实际替换 '+(frames/FPS).toFixed(2)+' 秒，未达到本批目标范围'):`整片实际替换 ${actual.toFixed(1)}%，目标 ${band.target}%，须达到 ${band.lower}%–${band.upper}% 才能交付`);
    const counts=new Map();
    for(const part of parts){
      if(!part.fallback||part.fallback.startsWith('为贴近本次替换目标'))continue;
      const reason=part.fallback.split(' · ')[0];
      counts.set(reason,(counts.get(reason)||0)+(part.end-part.start)/FPS);
    }
    const picture=encodingRuns(parts).map(run=>[run.start,run.end,run.item?.asset?.path,run.item?.sourceStart]);
    const pictureSignature=createHash('sha256').update(JSON.stringify(picture)).digest('hex');
    error.coverage={...detail,pictureSignature,reasons:[...counts].sort((a,b)=>b[1]-a[1]).slice(0,3),gaps:replacementGaps(parts)};
    throw error;
  }
  return detail;
}

function finalSignature(parts,distinctMaterials=false){
  return JSON.stringify(encodingRuns(parts).map(run=>distinctMaterials
    ? [run.start,run.end,run.item?.asset.path]
    : [run.start,run.end,run.item?.asset.path,run.item?.sourceStart,run.cues]));
}

async function renderOriginal(body,context,deps) {
  const benchmark=context.benchmark;
  const band=replacementTarget(body);
  const original=await deps.probe(benchmark.path);
  if(!original.hasAudio || !original.width || !original.height)throw Error('原片音轨或画面不可用');
  const adaptive=deps.verified?.adaptive===true;
  const parts=layout(body.plan,{...context,benchmark:{...benchmark,videoDuration:original.videoDuration}},
    {automatic:body.autoMatched===true&&(!adaptive||!!context.story),rebuildSubtitles:true,
      clock:adaptive?deps.verified.clock:undefined,
      reviewedOverlays:adaptive?deps.verified.reviewedOverlays:undefined,
      safeEdges:adaptive?deps.verified.safeEdges:[],recover:Boolean(band)&&body.autoMatched===true&&Boolean(deps.reviewAction)});
  if(!body.autoMatched&&!parts.some(p=>p.item))throw Error('没有已选替换片段，请至少选一个镜头');
  const target=body.resolution==='1080'?1080:720;
  const scale=Math.min(1,target/Math.min(original.width,original.height));
  const even=n=>Math.max(2,Math.floor(n/2)*2);
  const width=even(original.width*scale),height=even(original.height*scale);
  const fit=`scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1`;
  const id=`${Date.now()}-${randomUUID().slice(0,8)}`;
  const dir=path.join(deps.outputs,context.workspaceId,id);
  await fs.mkdir(dir,{recursive:true});
  const clips=[],cache=deps.clipCache;
  const encoded=cache?.files||new Map();
  const styles=cache?(cache.subtitleStyles??=new Map()):new Map();
  const samples=new Map();
  const recoveryParts=parts.filter(part=>part.recovery?.cues.length)
    .sort((a,b)=>(b.end-b.start)-(a.end-a.start)).slice(0,10);
  const recoverySet=new Set(recoveryParts);
  for(const part of parts)for(const cue of [...part.cues||[],...(recoverySet.has(part)?part.recovery.cues:[])]){
    const key=styleKey(cue);
    if(!styles.has(key))samples.set(key,{key,start:cue.sampleStart,end:cue.sampleEnd,text:cue.text});
  }
  if(samples.size&&deps.readSubtitleStyles){
    await deps.report?.(0,'从原片采样字幕样式');
    const learned=await deps.readSubtitleStyles(benchmark,context.subtitleRegion,[...samples.values()],dir);
    for(const key of samples.keys())styles.set(key,learned[key]||null);
  }
  const groups=[];
  const sourceCuts=cutFrames(benchmark.cutTimes,original.videoDuration);
  for(const part of parts){
    const previous=groups.at(-1)?.at(-1);
    const independent=sourceCuts?.has(part.start)&&!part.joinsPrevious;
    if(!independent&&part.item&&previous?.item?.assetId===part.item.assetId&&previous.end===part.start&&
      Math.abs(part.item.sourceStart-previous.item.sourceStart-(previous.end-previous.start)/FPS)<.001){
      groups.at(-1).push(part);
    }else groups.push([part]);
  }
  for(const group of groups){
    if(!group[0].item)continue;
    const matches=group.flatMap(part=>(part.cues||[]).map(cue=>[cue,styles.get(styleKey(cue))]));
    if(matches.some(([,measured])=>!measured?.verified||!measured.renderFont)){
      for(const part of group){
        delete part.item;
        delete part.cues;
        part.fallback='原片字幕样式未通过复核，保留原画';
      }
    }else for(const [cue,measured] of matches)applyStyle(cue,measured);
  }
  function applyStyle(cue,measured){
    cue.style={...measured.renderFont,x:measured.x,y:measured.y,size:measured.size,outline:measured.outline,
      highlights:measured.highlights,highlightColor:measured.highlightColor,highlightMode:measured.highlightMode,
      emphasis:measured.emphasis||1,verified:true,sampled:!measured.recovered,recovered:measured.recovered};
  }
  if(context.story)harmonizeCaptions(parts);
  protectShortSplices(parts);
  if(!band)checkCoverage(parts,body);
  // Only the server can supply a verified batch. Never accept approvals from a request body.
  const pictureReview=deps.pictureReview;
  if(deps.verified){
    await deps.verified.validate(parts);
    for(const part of parts)if(!part.item&&!part.locked){
      const shot=body.plan.find(s=>toFrame(s.sourceRange.start)===part.start);
      if(shot)part.fallback=shot.matchReason;
    }
    try{return await finish(body,deps.report)}
    catch(error){await fs.rm(dir,{recursive:true,force:true});throw error}
  }
  const reviewCache=cache?(cache.actionReviews??=new Map()):new Map();
  const sourceWindow=(run,asset,start)=>segment(asset.path,toFrame(start),run.end-run.start);
  async function checkReference(run,asset,sourceStart){
    if(!pictureReview)return null;
    const original=segment(benchmark.path,run.start,run.end-run.start);
    const reference=await pictureReview.compare(original,sourceWindow(run,asset,sourceStart));
    if(reference==='duplicate')return '替换片段与原片为同源画面，已保留原画';
    if(reference==='uncertain')return '与原片的画面差异待确认，已保留原画';
    return null;
  }
  const replacements=encodingRuns(parts).filter(run=>run.item);
  async function review(run,asset,sourceStart,evidenceTimes){
    if(asset.creatorAudio)return checkReference(run,asset,sourceStart);
    const script=run.members.map(({item})=>({text:item.text,visual:item.visualIntent||item.visualDescription||'',stage:item.stage}));
    const key=JSON.stringify([run.start,run.end,asset.path,sourceStart,script,evidenceTimes]);
    if(!reviewCache.has(key)){
      const reason=deps.reviewAction?await deps.reviewAction({benchmark,asset,start:run.start/FPS,end:run.end/FPS,
        sourceStart,script,evidenceTimes,voiceover:run.members.every(p=>p.voiceover)}):'当前未授权运行画面动作复核';
      reviewCache.set(key,reason||await checkReference(run,asset,sourceStart));
    }
    return reviewCache.get(key);
  }
  const initialReviews=[];
  for(let offset=0;offset<replacements.length;offset+=3){
    await deps.report?.(.25*offset/replacements.length,`复核动作与接缝 ${offset+1}–${Math.min(offset+3,replacements.length)}/${replacements.length}`);
    initialReviews.push(...await Promise.all(replacements.slice(offset,offset+3).map(run=>
      review(run,run.item.asset,run.item.sourceStart,run.item.evidenceTimes))));
  }
  function applySource(run,choice,attempt){
    const {asset,start,end,provider,evidenceTimes}=choice;
    for(const part of run.members){
      part.item={...part.item,asset,assetId:asset.id,sourceStart:start+(part.start-run.start)/FPS,sourceEnd:end,
        candidateProvider:provider,evidenceTimes};
      part.reviewAttempt=attempt;
    }
  }
  const retries=[];
  for(const [index,run] of replacements.entries()){
    const reason=initialReviews[index];
    if(!reason)continue;
    if(body.autoMatched&&canTryAnotherSource(reason))retries.push({run,reason});
    else keepRunOriginal(run,reason);
  }
  retries.sort((a,b)=>(b.run.end-b.run.start)-(a.run.end-a.run.start));
  const unconfirmed=new Set(retries.flatMap(entry=>entry.run.members));
  const reserved=()=>parts.filter(part=>!unconfirmed.has(part));
  const searchAgain=[];
  for(let offset=0;offset<retries.length;offset+=3){
    const batch=retries.slice(offset,offset+3).map(entry=>({...entry,options:retrySources(entry.run,reserved(),context.assets)}));
    for(let attempt=0;attempt<4;attempt++){
      const pending=batch.filter(entry=>entry.reason&&entry.options[attempt]&&canTryAnotherSource(entry.reason));
      if(!pending.length)continue;
      await deps.report?.(.25+.10*offset/retries.length,`复核备用裁切 ${offset+1}–${offset+batch.length}/${retries.length}`);
      const decisions=await Promise.all(pending.map(({run,options})=>{
        const {asset,start,evidenceTimes}=options[attempt];
        return review(run,asset,start,evidenceTimes);
      }));
      for(const [index,entry] of pending.entries()){
        const decision=decisions[index];
        if(decision){entry.reason=decision;continue;}
        const {run,options}=entry,choice=options[attempt];
        const applicable=retrySources(run,reserved(),context.assets).some(item=>
          item.asset.id===choice.asset.id&&item.start===choice.start&&item.end===choice.end);
        if(applicable){
          applySource(run,choice,attempt+2);entry.reason=null;
          for(const member of run.members)unconfirmed.delete(member);
        }
      }
    }
    for(const entry of batch)if(entry.reason){
      if(band&&canTryAnotherSource(entry.reason))searchAgain.push(entry);
      else keepRunOriginal(entry.run,entry.reason);
    }
  }
  const confirmedFrames=()=>reserved().reduce((sum,part)=>sum+(part.item?part.end-part.start:0),0);
  // Check later windows only when confirmed material falls short of the delivery floor.
  for(let offset=0;offset<searchAgain.length&&100*confirmedFrames()<(band.baseFrames??parts.at(-1).end)*band.lower;offset+=3){
    const batch=searchAgain.slice(offset,offset+3);
    if(!batch.some(({run})=>retrySources(run,reserved(),context.assets,{offsetSearch:true}).length))continue;
    await deps.report?.(.35,`重新定位完整动作 ${offset+1}–${offset+batch.length}/${searchAgain.length}`);
    const options=batch.map(({run})=>retrySources(run,reserved(),context.assets,{offsetSearch:true}));
    for(let attempt=0;attempt<2;attempt++){
      const pending=batch.flatMap((entry,i)=>entry.reason&&options[i][attempt]?[{entry,choice:options[i][attempt]}]:[]);
      const decisions=await Promise.all(pending.map(({entry:{run},choice})=>review(run,choice.asset,choice.start,choice.evidenceTimes)));
      for(const [i,{entry,choice}] of pending.entries()){
        if(decisions[i]){entry.reason=decisions[i];continue;}
        const {run}=entry;
        if(!retrySources(run,reserved(),context.assets,{offsetSearch:true}).some(item=>
          item.asset.id===choice.asset.id&&item.start===choice.start))continue;
        applySource(run,choice,attempt+6);
        entry.reason=null;
        for(const part of run.members)unconfirmed.delete(part);
      }
      if(100*confirmedFrames()>=(band.baseFrames??parts.at(-1).end)*band.lower)break;
    }
  }
  for(const {run,reason} of searchAgain)if(reason)keepRunOriginal(run,reason);
  if(band&&100*confirmedFrames()<(band.baseFrames??parts.at(-1).end)*band.lower){
    const ready=recoveryParts.filter(part=>!part.item&&part.recovery.cues.every(cue=>{
      const style=styles.get(styleKey(cue));
      return style?.verified&&style.renderFont;
    }));
    let attempts=0;
    function candidateFor(part,range){
      const asset=context.assets.find(entry=>entry.id===range.assetId&&entry.enabled&&!entry.creatorAudio);
      if(!asset)return;
      const {start,end}=range,duration=(part.end-part.start)/FPS;
      if(!Number.isFinite(start)||!Number.isFinite(end)||start<(Number(asset.usableStart)||0)||
        end>Math.min(asset.duration,Number(asset.usableEnd)||asset.duration)+.0001||start+duration>end+.0001||
        !asset.segments?.some(segment=>segment.overlay===false&&segment.start<=start+.0001&&segment.end>=start+duration-.0001))return;
      const item={...part.recovery.shot,asset,assetId:asset.id,keepOriginal:false,sourceStart:start,sourceEnd:end,
        candidateProvider:range.provider,evidenceTimes:range.evidenceTimes};
      const interval=sourceInterval(item);
      const used=new Map();
      for(const other of reserved()){
        if(!other.item)continue;
        const window=sourceInterval(other.item);
        if(window)used.set(window.key,[...used.get(window.key)||[],window]);
      }
      if(repeatsSource(interval,used))return;
      return item;
    }
    for(let index=0;index<3&&attempts<12&&100*confirmedFrames()<(band.baseFrames??parts.at(-1).end)*band.lower;index++){
      const proposals=ready.flatMap(part=>{
        if(part.item)return [];
        const range=part.recovery.choices[index],item=range&&candidateFor(part,range);
        return item?[{part,item,range}]:[];
      }).slice(0,12-attempts);
      for(let offset=0;offset<proposals.length&&100*confirmedFrames()<(band.baseFrames??parts.at(-1).end)*band.lower;offset+=3){
        const batch=proposals.slice(offset,offset+3);
        attempts+=batch.length;
        await deps.report?.(.35,`回查备用素材 · 已提交 ${attempts} 次动作复核`);
        const decisions=await Promise.all(batch.map(({part,item})=>review({...part,members:[{item}]},item.asset,item.sourceStart,item.evidenceTimes)));
        for(const [i,{part,range}] of batch.entries()){
          if(decisions[i]){part.fallback=decisions[i];continue;}
          const item=candidateFor(part,range);
          if(!item)continue;
          part.item=item;
          part.cues=part.recovery.cues;
          part.reviewAttempt=8+index;
          delete part.fallback;
          unconfirmed.delete(part);
          for(const cue of part.cues)applyStyle(cue,styles.get(styleKey(cue)));
        }
      }
    }
  }
  function pictureTimeline(){
    return encodingRuns(parts).map(run=>({start:run.start,end:run.end,replaced:Boolean(run.item),
      file:run.item?.asset.path||benchmark.path,sourceStart:run.item?toFrame(run.item.sourceStart):run.start}));
  }
  async function withinPicture(run,asset,sourceStart,otherRuns){
    if(!pictureReview)return null;
    const window=sourceWindow(run,asset,sourceStart);
    for(const other of otherRuns){
      const status=await (pictureReview.withinFilm||pictureReview.compare)(window,sourceWindow(other,other.item.asset,other.item.sourceStart));
      if(status==='duplicate')return '同一成片内已使用同源画面，已保留原画';
      if(status==='uncertain')return '与成片已用镜头的画面差异待确认，已保留原画';
    }
    return null;
  }
  if(pictureReview){
    const used=[];
    for(const run of encodingRuns(parts).filter(run=>run.item)){
      let reason=await withinPicture(run,run.item.asset,run.item.sourceStart,used);
      if(reason&&body.autoMatched){
        for(const [index,choice] of retrySources(run,parts,context.assets,{diverse:true}).entries()){
          if(await review(run,choice.asset,choice.start,choice.evidenceTimes)||await withinPicture(run,choice.asset,choice.start,used))continue;
          applySource(run,choice,index+2);
          run.item=run.members[0].item;
          reason=null;
          break;
        }
      }
      if(reason)keepRunOriginal(run,reason);
      else used.push(run);
    }
  }
  if(band)limitCoverage(parts,band);
  protectSourceLines(parts,context,body.autoMatched===true);
  protectShortSplices(parts);
  try{checkCoverage(parts,body);}
  catch(error){
    if(error.coverage){
      error.pictureTimeline=pictureTimeline();
      error.createPreview=report=>finish({...body,replacementPreview:true,diagnosticPreview:true,finalSignatures:undefined},report);
    }
    throw error;
  }
  async function minimumDifference(approved){
    if(!pictureReview||!approved?.length)return Infinity;
    const candidate=pictureTimeline();
    let minimum=Infinity;
    for(const other of approved){
      minimum=Math.min(minimum,await pictureReview.difference(candidate,other));
      if(!minimum)break;
    }
    return minimum;
  }
  if(body.originalCoverageRange===true&&pictureReview&&body.approvedPictures?.length){
    let difference=await minimumDifference(body.approvedPictures);
    if(difference<MINIMUM_DIFFERENCE){
      const runs=encodingRuns(parts).filter(run=>run.item).sort((a,b)=>(b.end-b.start)-(a.end-a.start));
      for(const run of runs){
        const otherRuns=encodingRuns(parts).filter(other=>other.item&&(other.end<=run.start||other.start>=run.end));
        const originalItems=run.members.map(part=>[part.item,part.reviewAttempt]);
        for(const [index,choice] of retrySources(run,parts,context.assets,{diverse:true}).entries()){
          if(await review(run,choice.asset,choice.start,choice.evidenceTimes)||await withinPicture(run,choice.asset,choice.start,otherRuns))continue;
          applySource(run,choice,index+2);
          const updated=await minimumDifference(body.approvedPictures);
          if(updated>difference){difference=updated;break;}
          run.members.forEach((part,i)=>{[part.item,part.reviewAttempt]=originalItems[i];});
        }
        if(difference>=MINIMUM_DIFFERENCE)break;
      }
    }
    if(difference<MINIMUM_DIFFERENCE)throw Error(`与已通过版本仅有 ${(difference/FPS).toFixed(1)} 秒不同画面，未达到 12 秒`);
  }else if(body.originalCoverageRange===true&&body.finalSignatures?.has(finalSignature(parts,body.originalCoverageRange===true))){
    let found=false;
    const runs=encodingRuns(parts).filter(run=>run.item);
    for(const run of runs){
      const originalItems=run.members.map(part=>[part.item,part.reviewAttempt]);
      for(const [index,choice] of retrySources(run,parts,context.assets,{diverse:true}).entries()){
        applySource(run,choice,index+2);
        const signature=finalSignature(parts,body.originalCoverageRange===true);
        const reason=body.finalSignatures.has(signature)?'已有该组合':await review(run,choice.asset,choice.start,choice.evidenceTimes);
        if(!reason){found=true;break;}
        run.members.forEach((part,i)=>{[part.item,part.reviewAttempt]=originalItems[i];});
      }
      if(found)break;
    }
  }
  if(body.finalSignatures?.has(finalSignature(parts,body.originalCoverageRange===true)))throw Error(body.originalCoverageRange===true?'当前可用素材无法组成更多通过复核的不同成片':'复核后的画面与已生成版本相同，已跳过重复成片');
  try{return await finish(body,deps.report);}
  catch(error){
    if(error.coverage){
      error.pictureTimeline=pictureTimeline();
      error.createPreview=report=>finish({...body,replacementPreview:true,diagnosticPreview:true,finalSignatures:undefined},report);
    }
    throw error;
  }

  async function finish(renderBody,report){
    for(const p of parts)if(p.item&&context.reviewHolds?.length){
      const hold=require('./review-holds').conflict(context.reviewHolds,{asset:p.item.asset,voiceover:p.voiceover,sourceStart:p.item.sourceStart,start:p.start/FPS,end:p.end/FPS});
      if(hold)throw Error('素材区间已退回 · '+hold.reason);
    }
    const fontFiles=[...new Set(parts.flatMap(part=>(part.cues||[]).map(cue=>cue.style.fontFile)))];
    const fontsDir=path.join(cache?.dir||dir,'subtitle-fonts');
    if(fontFiles.length){
      await fs.mkdir(fontsDir,{recursive:true});
      for(const fontFile of fontFiles){
        const target=path.join(fontsDir,path.basename(fontFile));
        if(process.platform==='win32')await fs.copyFile(fontFile,target);
        else await fs.symlink(fontFile,target).catch(error=>{if(error.code!=='EEXIST')throw error;});
      }
    }
    async function encode(args,label){
      const result=await deps.run(deps.ffmpeg,['-y','-hide_banner','-v','error','-threads','2','-filter_complex_threads','1',...args]);
      if(result.code!==0)throw Error(`${label}：${result.stderr.slice(-420)}`);
    }
    const scriptFor=part=>styledAss(part.cues,width,height)+titles.layer(context.referenceTitle,
      part.refStart==null?part:{...part,start:part.refStart,end:part.refStart+part.end-part.start},width,height,assTime);
    const fontKey=await Promise.all(fontFiles.map(f=>v9.fingerprint(f)));
    const v=deps.verified;
    const shifted=!!v?.clock?.spans.length;
    const edited=shifted?v.clock.renderParts(parts):parts;
    if(shifted){
      for(const s of v.clock.spans){
        const p=edited.find(p=>p.start===s.from&&p.end===s.to&&p.item?.assetId===s.id);
        if(!p||!p.item.asset.creatorAudio||p.item.sourceStart!==0||toFrame(p.item.asset.duration)!==s.frames)
          throw Error('整段人物素材与已审方案不符');
        const st=await fs.stat(p.item.asset.path);
        if(p.item.asset.signature!==st.size+':'+st.mtimeMs)throw Error('已审人物素材发生变更');
      }
    }
    const creatorSwaps=shifted?v.clock.spans.map(s=>{
      const e=edited.find(p=>p.start===s.from).item.actionEvidence;
      return {...s,...e.creator,reason:e.result};
    }):undefined;
    let splice=v?.priorTrial;
    if(v?.preview){
      const renderWindow=require('./splice-preview').renderer({runs:encodingRuns(edited),benchmark,script:scriptFor,fontsDir,
        width,height,cache,encode,escape:filterPath,readVideoTimeline:deps.readVideoTimeline,fontKey});
      const edits=edited.filter(p=>p.item).map(p=>({start:p.start,end:p.end,id:p.item.assetId,offset:toFrame(p.item.sourceStart),
        audio:p.item.asset.creatorAudio?'creator':'benchmark',voiceover:p.voiceover,cues:p.cues?.map(c=>[c.text,c.start,c.end])}));
      splice=await v.preview(edits,renderWindow);
      if(!splice.passed){
        await fs.rm(dir,{recursive:true,force:true});
        return {trialOnly:true,splice};
      }
    }
    await v?.beforeFull?.();
    async function encodePart(part,i){
      const file=part.item?.asset.path||benchmark.path;
      const identity=cache?.persistent?await v9.fingerprint(file):[file,part.item?.asset.signature];
      const signature=[identity,context.referenceTitle?.key,width,height,part.start,part.end,part.item?.sourceStart,
        part.cues?.length?[scriptFor(part),fontKey]:null,fit,FPS,deps.ffmpeg];
      if(shifted)signature.push('creator-clock-v1',part.refStart);
      const key=v9.hash(signature);
      const cached=encoded.get(key);
      if(cached){v?.usedClip?.(true);return cached}
      const write=async clip=>{
        const frames=part.end-part.start;
        const videoInput=(file,start)=>['-ss',String(start),'-i',file];
        const inputs=videoInput(part.item?.asset.path || benchmark.path,part.item?.sourceStart ?? (part.refStart??part.start)/FPS);
        let filters=`${fit},fps=${FPS}`;
        const subtitle=part.item&&part.cues?.length?clip+'.ass':null;
        try {
          if(subtitle){
            await fs.writeFile(subtitle,scriptFor(part));
            filters+=`,ass=filename='${filterPath(subtitle)}':fontsdir='${filterPath(fontsDir)}'`;
          }
          await encode([...inputs,'-vf',filters,'-an','-frames:v',String(frames),'-c:v','libx264',
            '-threads:v','2','-preset','veryfast','-pix_fmt','yuv420p',clip],`区间 ${i+1} 剪辑失败`);
          if(Math.abs((await deps.probe(clip)).duration-frames/FPS)>.04)throw Error(`区间 ${i+1} 解码后时长不足`);
        }catch(error){await fs.rm(clip,{force:true});throw error;}
        finally{if(subtitle)await fs.rm(subtitle,{force:true});}
      };
      let clip,hit=false;
      if(cache?.persistent){
        const saved=await cache.persistent.obtain(signature,write);clip=saved.file;hit=saved.hit;
      }else{clip=path.join(cache?.dir||dir,'片段-'+randomUUID()+'.mp4');await write(clip)}
      v?.usedClip?.(hit);
      encoded.set(key,clip);
      return clip;
    }
    let runs;
    for(;;){
      runs=encodingRuns(edited);
      if(cache?.persistent&&!runs.some(r=>r.item?.asset.creatorAudio))runs=v9.blocks(runs);
      clips.length=0;
      let fallback=false;
      // Verified plans are immutable. Two independent encodes can run at
      // once, but wait for both before cleaning up or assembling in order.
      const stride=deps.verified?2:1;
      for(let i=0;i<runs.length;i+=stride){
        await report?.(.35+.59*i/runs.length,`原片时间线 · 处理区间 ${i+1}/${runs.length}`);
        const pending=runs.slice(i,i+stride).map((part,k)=>encodePart(part,i+k));
        for(const [k,result] of (await Promise.allSettled(pending)).entries()){
          if(result.status==='fulfilled'){clips.push(result.value);continue}
          const part=runs[i+k];
          if(deps.verified||!renderBody.autoMatched||!part.item)throw result.reason;
          keepRunOriginal(part,'替换素材解码失败，已保留完整原画');
          fallback=true;
        }
      }
      if(!fallback)break;
      protectSourceLines(parts,context,renderBody.autoMatched===true);
      protectShortSplices(parts);
    }
    const finalUsed=new Map();
    for(const part of parts){
      if(!part.item)continue;
      const interval=sourceInterval(part.item);
      if(repeatsSource(interval,finalUsed))throw Error('成片复核发现同一素材区间重复使用');
      finalUsed.set(interval.key,[...finalUsed.get(interval.key)||[],interval]);
    }
    const list=path.join(dir,'原片时间线.txt');
    if(deps.verified)await deps.verified.validate(parts);
    const coverage=checkCoverage(parts,renderBody);
    const diagnosticPreview=renderBody.diagnosticPreview===true||(band&&renderBody.replacementPreview===true&&!coverage.passed);
    const difference=diagnosticPreview?Infinity:await minimumDifference(renderBody.approvedPictures);
    if(difference<MINIMUM_DIFFERENCE)throw Error(`成片与已通过版本的画面差异不足 12 秒`);
    const signature=renderBody.finalSignatures?finalSignature(parts,renderBody.originalCoverageRange===true):undefined;
    if(renderBody.finalSignatures?.has(signature))throw Error('复核后的画面与已生成版本相同，已跳过重复成片');
    await fs.writeFile(list,clips.map((clip,i)=>`file '${clip.replace(/'/g,"'\\''")}'\nduration ${((runs[i].end-runs[i].start)/FPS).toFixed(8)}`).join('\n'));
    const change=visualChange(parts,renderBody.plan.length,adaptive?(context.originalScenes||context.productionScenes):null);
    const output=path.join(dir,`镜策-${diagnosticPreview?'检查预览':'原版换画面'}-替换${change.replacedPercent}%-原画${change.retainedPercent}%.mp4`);
    const creatorSound=runs.some(run=>run.item?.asset.creatorAudio);
    let switchedAudio, switchedAudioHash;
    if(creatorSound){
      await report?.(.96,'按完整区间切换出镜原声');
      const audioList=path.join(dir,'分段音轨.txt'), audioFiles=[];
      switchedAudio=path.join(dir,'分段原声.m4a');
      try{
        const audioRuns=[];
        for(const r of runs){
          const prev=audioRuns.at(-1);
          if(prev&&!prev.item?.asset.creatorAudio&&!r.item?.asset.creatorAudio)prev.end=r.end;
          else audioRuns.push({...r});
        }
        for(const [index,part] of audioRuns.entries()){
          const asset=part.item?.asset;
          const audioFile=path.join(dir,`原声-${index}.wav`);
          audioFiles.push(audioFile);
          const samples=(part.end-part.start)*(48000/FPS);
          const gain=asset?.creatorAudio?part.item.actionEvidence?.creator?.gainDb||0:0;
          const fade=shifted?(gain?',volume='+gain+'dB':'')+
            (index?',afade=t=in:ss=0:ns=240':'')+
            (index<audioRuns.length-1?',afade=t=out:ss='+(samples-240)+':ns=240':''):'';
          await encode(['-ss',String(asset?.creatorAudio?part.item.sourceStart:(part.refStart??part.start)/FPS),
            '-i',asset?.creatorAudio?asset.path:benchmark.path,'-map','0:a:0',
            '-af',`aresample=48000:async=1:first_pts=0,apad=whole_len=${samples},atrim=end_sample=${samples}${fade}`,
            '-ar','48000','-ac','2','-c:a','pcm_s16le',audioFile],'出镜原声区间对齐失败');
        }
        await fs.writeFile(audioList,audioFiles.map(file=>`file '${file.replace(/'/g,"'\\''")}'`).join('\n'));
        await encode(['-f','concat','-safe','0','-i',audioList,'-map','0:a:0','-c:a','aac','-b:a','192k',switchedAudio],
          '分段原声拼接失败');
        const fingerprint=await deps.run(deps.ffmpeg,['-v','error','-i',switchedAudio,
          '-map','0:a:0','-c:a','copy','-f','hash','-hash','sha256','-']);
        if(fingerprint.code!==0||!/^SHA256=[a-f0-9]{64}$/.test(fingerprint.stdout.trim()))throw Error('无法核对分段原声音轨');
        switchedAudioHash=fingerprint.stdout.trim();
      }finally{await Promise.all([audioList,...audioFiles].map(file=>fs.rm(file,{force:true})));}
    }
    const inputs=['-f','concat','-safe','0','-i',list,'-i',switchedAudio||benchmark.path,'-map','0:v:0','-map','1:a:0','-c:v','copy',
      ...(creatorSound?[]:['-map','1:s?','-c:s','mov_text'])];
    try {await encode([...inputs,'-c:a','copy','-movflags','+faststart',output],'封装成片音轨失败');}
    catch(error) {
      if(creatorSound)throw error;
      await encode([...inputs,'-c:a','aac','-b:a','192k','-movflags','+faststart',output],'原音轨封装失败');
    }
    await fs.rm(list);
    if(!cache)await Promise.all([...encoded.values()].map(clip=>fs.rm(clip)));
    const meta=await deps.probe(output);
    if(!meta.hasAudio||Math.abs(meta.duration-(shifted?edited.at(-1).end/FPS:benchmark.duration))>.12)throw Error('成片未通过原片时长与原声检查');
    if(deps.readVideoTimeline){
      const actual=await deps.readVideoTimeline(output);
      if(actual.length!==edited.at(-1).end||actual.some((pts,index)=>!Number.isFinite(pts)||Math.abs(pts-index/FPS)>.002)){
        throw Error('成片帧数或时间戳与原片时间线不一致，已拦截该成片');
      }
    }
    const manifest=path.join(dir,'换画面记录.json');
    const qualityWarnings=typeof coverage==='string'?[coverage]:[];
    const replacementCoverage=band?{...coverage,...(deps.verified?{evidenceReview:parts.filter(p=>p.item).every(p=>p.item.actionEvidence?.evidenceTimes?.length===3),
        ...(deps.verified.details.length?{minimumDifferenceSeconds:Math.min(...deps.verified.details.map(d=>d.seconds))}:{})}:{}),preview:renderBody.replacementPreview===true,
      ...(pictureReview?{pictureReviewVersion:1}:{}),
      ...(Number.isFinite(difference)?{minimumDifferenceSeconds:difference/FPS}:{})}:undefined;
    await fs.writeFile(manifest,JSON.stringify({mode:'original',splice,materialScope:context.materialScope,matchingStrategy:adaptive?'adaptive':'strict',duration:meta.duration,originalAudio:!creatorSound,
      audioMode:creatorSound?'exclusive-creator-source':'original',creatorSwaps,switchedAudioHash,qualityWarnings,replacementCoverage,
      referenceTitle:context.referenceTitle&&{key:context.referenceTitle.key,ranges:encodingRuns(parts).flatMap(r=>titles.overlaps(context.referenceTitle,r))},
      subtitlePicture:false,subtitleMode:'script-timed-natural-style',visualChange:change,timeline:edited.map(({start,end,refStart,refEnd,item,cues,fallback,reviewAttempt,voiceover})=>({
        refStart,refEnd,voiceover,
        start:Number(frameTime(start)),end:Number(frameTime(end)),source:item?.asset.name || '原片',sourceId:item?.assetId,sourceGroup:item?.asset.group,sourceLabel:item?.asset.source?.name||item?.asset.name,sourceSignature:item?.asset.signature,sourceException:item?.asset.source?.exception,candidateProvider:item?.candidateProvider,
        sourceStart:item?.sourceStart ?? (refStart??start)/FPS,actionGroup:item?.actionGroup,matchingLevel:item?.matchingLevel,evidence:item?.actionEvidence,audioSource:item?.asset.creatorAudio?'creator':'benchmark',reviewAttempt:item?reviewAttempt:undefined,
        subtitles:cues?.map(({style:{fontFile,...style},sampleStart,sampleEnd,...cue})=>({...cue,style,start:cue.start+start/FPS,end:cue.end+start/FPS})),fallback
      }))},null,2));
    await report?.(.99,'核对导出画面与实际素材逐帧一致');
    let audit;
    try {
      // Replay the expected subtitle overlay on the source during the pixel
      // audit. The scripts and batch cache path never enter a saved manifest.
      const subtitleScripts=Object.fromEntries(runs.filter(r=>r.item&&r.cues.length)
        .map(r=>[r.start,scriptFor(r)]));
      audit=await deps.verifyRenderedSplices?.({output,manifest,subtitleScripts,fontsDir,
        auditCache:cache?.dir&&path.join(cache.dir,'audit-frames')},benchmark,context.assets,switchedAudio);
    }finally{
      if(switchedAudio)await fs.rm(switchedAudio,{force:true});
      if(!cache&&fontFiles.length)await fs.rm(fontsDir,{recursive:true,force:true});
    }
    if(context.assets.some(a=>a.replay||a.micro)){
      // Pixel audit uses the actual encoded source. Restore PH lineage for later checks.
      const record=JSON.parse(await fs.readFile(manifest,'utf8'));
      require('./accepted-recut').canonicalize(record,context.assets);
      await require('./micro-retime').canonicalize(record,context.assets);
      await fs.writeFile(manifest,JSON.stringify(record,null,2));
    }
    if(deps.verified&&!diagnosticPreview){
      const comparisons=await deps.verified.after(output,replacementCoverage);
      if(comparisons?.length||replacementCoverage?.repeatPolicy){
        const record=JSON.parse(await fs.readFile(manifest,'utf8'));
        if(comparisons?.length)replacementCoverage.minimumDifferenceSeconds=Math.min(...comparisons.map(d=>d.seconds));
        record.replacementCoverage=replacementCoverage;
        record.pairChecks=comparisons;
        await fs.writeFile(manifest,JSON.stringify(record,null,2));
      }
    }
    renderBody.finalSignatures?.add(signature);
    if(!diagnosticPreview)renderBody.approvedPictures?.push(pictureTimeline());
    const checkedGaps=replacementGaps(parts);
    return {id,splice,creatorSwaps,materialScope:context.materialScope,matchingStrategy:adaptive?'adaptive':'strict',workspaceId:context.workspaceId,benchmarkId:benchmark.id,createdAt:new Date().toISOString(),output,manifest,audit,clipCount:change.replacedClips,visualChange:change,qualityWarnings,replacementCoverage,checkedGaps,diagnosticPreview:Boolean(diagnosticPreview),duration:meta.duration,type:'storyboard-production',productionMode:'original'};
  }
}

module.exports={harmonizeCaptions,styleKey,styledAss,replacementCues,layout,renderOriginal,visualChange,encodingRuns,checkReplacementTarget,protectShortSplices,replacementTarget,limitCoverage,checkCoverage,offsetStarts};
