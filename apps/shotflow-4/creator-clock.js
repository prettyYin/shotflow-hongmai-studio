'use strict';
const frame=t=>Math.round(t*30);
// Spans on the reference and output clocks are both half-open. Interpolation
// inside a swap is only for locating the original in a side-by-side preview.
function clock(changes){
  const spans=[];
  let delta=0,previous=0;
  for(const x of changes){
    if(![x.start,x.end,x.frames].every(Number.isSafeInteger)||x.start<previous||x.end<=x.start||x.frames<=0)
      throw Error('人物整段时间线重叠或时长无效');
    const from=x.start+delta,to=from+x.frames;
    spans.push({...x,from,to});
    previous=x.end;delta=to-x.end;
  }
  function map(n,inverse){
    let shift=0;
    for(const x of spans){
      const [a,b,c,d]=inverse?[x.from,x.to,x.start,x.end]:[x.start,x.end,x.from,x.to];
      if(n<a)break;
      if(n<b)return c+Math.floor((n-a)*(d-c)/(b-a));
      shift=d-b;
    }
    return n+shift;
  }
  const out=n=>map(n,false),ref=n=>map(n,true);
  function renderParts(parts){
    if(!spans.length)return parts;
    return parts.map(p=>({...p,refStart:p.start,refEnd:p.end,start:out(p.start),end:out(p.end)}));
  }
  function reviewContext(ctx){
    if(!spans.length)return ctx;
    const at=t=>out(frame(t))/30;
    const shift=s=>({...s,...(Number.isFinite(s.start)&&Number.isFinite(s.end)?{start:at(s.start),end:at(s.end)}:{}),
      ...(s.sourceRange?{sourceRange:{...s.sourceRange,start:at(s.sourceRange.start),end:at(s.sourceRange.end)}}:{})});
    const keep=s=>!spans.some(x=>x.start<frame(s.end)&&x.end>frame(s.start));
    // A whole swap discards the covered source pixels. A small sampling
    // overshoot must not discard the complete line in the retained picture.
    const tolerance=require('./playback-policy').tolerance;
    function retainedLine(s){
      if(keep(s))return s;
      if(!ctx.frameworkMode)return;
      let start=frame(s.start),end=frame(s.end);
      for(const x of spans){
        if(start>=x.end||end<=x.start)continue;
        if(start<x.start&&end-x.start<=tolerance)end=x.start;
        else if(end>x.end&&x.end-start<=tolerance)start=x.end;
        else return;
      }
      if(end-start>=10)return {...s,start:start/30,end:end/30};
    }
    const shiftedLines=rows=>rows.map(retainedLine).filter(Boolean).map(shift);
    const sort=(a,b)=>a.start-b.start;
    const story=ctx.story.filter(s=>!spans.some(x=>x.start<s.end&&x.end>s.start))
      .map(s=>({...s,start:out(s.start),end:out(s.end)}));
    const productionScenes=shiftedLines(ctx.productionScenes);
    for(const x of spans){
      story.push({start:x.from,end:x.to,script:x.text,type:'creator',creatorKind:x.kind,join:false,originalSound:true});
      productionScenes.push({start:x.from/30,end:x.to/30,text:x.text});
    }
    const units=(ctx.timingReport?.units||[]).map(retainedLine).filter(Boolean).map(u=>{
      const row={...shift(u),subtitleCues:shiftedLines(u.subtitleCues||[])};
      if(Number.isFinite(u.audioStart)&&Number.isFinite(u.audioEnd)){
        const timing=retainedLine({start:u.audioStart,end:u.audioEnd});
        if(timing||!ctx.frameworkMode){
          row.audioStart=at(timing?.start??u.audioStart);
          row.audioEnd=at(timing?.end??u.audioEnd);
        }else{delete row.audioStart;delete row.audioEnd}
      }
      return row;
    });
    // Keep exact OCR observations for untouched footage on the edited clock.
    // Evidence that even partly refers to the replaced source is not portable.
    const retained=n=>!spans.some(x=>x.start<=n&&n<x.end);
    const remap=rows=>rows?.filter(s=>Array.isArray(s.frames)&&s.frames.length&&
      s.frames.every(retained)&&keep({start:Math.min(...s.frames)/30,end:(Math.max(...s.frames)+1)/30}))
      .map(s=>({...s,frames:s.frames.map(out),...Object.fromEntries(['old','next','start','end','edge']
        .filter(k=>Number.isFinite(s[k])).map(k=>[k,at(s[k])]))}));
    const proof=ctx.phCaptionEvidence;
    const phCaptionEvidence=proof&&{edges:remap(proof.edges),leads:remap(proof.leads),tails:remap(proof.tails)};
    const phVerifiedStyles=remap(ctx.phVerifiedStyles?.filter(keep));
    return {...ctx,story:story.sort(sort),productionScenes:productionScenes.sort(sort),
      originalLocks:(ctx.originalLocks||[]).map(shift),timingReport:{...ctx.timingReport,units},
      cutDecisions:ctx.cutDecisions?.map(d=>({...d,start:out(d.start),end:out(d.end)})),
      phCaptionEvidence,phVerifiedStyles,referenceFrame:ref};
  }
  function repair(review){
    if(!spans.length)return review;
    const shift=x=>x&&({...x,targets:x.targets?.map(ref),
      ...(Number.isInteger(x.issueFrame)&&x.issueFrame>=0?{issueFrame:ref(x.issueFrame)}:{}),
      ...Object.fromEntries(['start','end','at'].filter(k=>Number.isFinite(x[k])&&x[k]>=0).map(k=>[k,ref(frame(x[k]))/30]))});
    return {...review,intervals:(review.intervals||[]).map(shift),overall:shift(review.overall)};
  }
  return {spans,delta,out,ref,renderParts,reviewContext,repair};
}
function fromRow(parts=[]){
  return clock(parts.filter(p=>p.c.evidence?.creator).map(p=>({start:p.start,end:p.end,
    frames:p.c.evidence.creator.frames,id:p.c.asset.id,text:p.c.asset.transcript||'',kind:p.c.evidence.creator.kind})));
}
// Batch diversity is measured at corresponding original positions. Ignore
// any extra seconds and never sample past the end of a shorter insert.
function comparisonLine(line,time,output,band){
  if(band?.repeatPolicy)return line.map(({pendingMedia,...p})=>({...p,
    mediaFrames:time.out(p.end)-time.out(p.start),
    ...(output?{file:output,sourceStart:time.out(p.start)}:pendingMedia)}));
  return line.map(p=>({...p,...(output?{file:output,sourceStart:time.out(p.start)}:{}),
    end:Math.min(p.end,p.start+time.out(p.end)-time.out(p.start))}));
}
module.exports={clock,fromRow,comparisonLine};
