'use strict';

// Source times are seconds. All edits and issues use half-open 30 fps frames.
// Always use the source track, before replacementCues trims it to fit the edit.
const frame=t=>Math.round(t*30);
const key=text=>text.normalize('NFKC').replace(/[\p{P}\s]/gu,'');
const {tolerance}=require('./playback-policy');
const rule='source-lines-and-credits-3';
function lines(ctx){
  const r=ctx.timingReport,b=ctx.benchmark;
  if(r?.benchmarkId&&b?.id&&r.benchmarkId!==b.id||
     r?.sourceFingerprint&&b?.sourceFingerprint&&r.sourceFingerprint!==b.sourceFingerprint)return [];
  const raw=(r?.units||[]).flatMap(u=>(u.subtitleCues||[]).map(c=>({...c,
    sampled:!!u.timingEstimated&&!u.manualScriptEdit&&!r.confirmedAt})));
  if(!raw.length)for(const s of ctx.productionScenes||[]){
    raw.push(...(s.subtitleCues||s.recognitionSync?.cues||[]));
  }
  const cues=raw.filter(c=>!c.staticOverlay&&!c.estimated&&c.text?.trim()&&
    !c.text.includes('�')&&(c.confidence==null||c.confidence>=.9)).sort((a,b)=>a.start-b.start);
  const proof=ctx.phCaptionEvidence;
  const aligned=proof?require('./ph-caption-recheck').alignTrack(cues,proof.edges,proof.leads,proof.tails):cues;
  const result=[];
  for(const c of aligned){
    const start=frame(c.start),end=frame(c.end),last=result.at(-1);
    if(!(end>start))continue;
    if(last&&start<=last.end+1&&key(c.text)===key(last.text)){
      last.end=Math.max(last.end,end);
      last.approxEnd=c.sampled&&c.sampleEnd==null;
    }else result.push({start,end,text:c.text,approxStart:c.sampled&&c.sampleStart==null,approxEnd:c.sampled&&c.sampleEnd==null});
  }
  return result;
}

// A persistent attribution belongs to the surrounding creator segment.
// Do not put someone else's footage under that attribution or flash it off/on.
function credits(ctx){
  const runs=new Map(),protectedRuns=[];
  for(const s of ctx.productionScenes||[]){
    const text=String(s.visualDescription||'').normalize('NFKC');
    const names=[...text.matchAll(/@\s*([\p{L}\p{N}_-]{2,24})/gu)].map(m=>'@'+m[1]);
    for(const m of text.matchAll(/["“「『]([^"”」』\n]{2,22}(?:好物分享|好物推荐|爱用分享))["”」』]/gu))names.push(m[1]);
    for(const name of new Set(names)){
      const start=frame(s.start),end=frame(s.end),prev=runs.get(name);
      if(!(end>start))continue;
      if(prev&&start>=prev.start&&start-prev.end<=180){
        if(!prev.repeated){prev.repeated=true;protectedRuns.push(prev)}
        prev.end=Math.max(prev.end,end);
      }else runs.set(name,{name,start,end});
    }
  }
  return protectedRuns;
}

// Only a readable sentence ending 1–4 frames past the cut can be
// shortened. Unknown boundaries, overlapping lines and A/B/A stay blocked.
function overhang(track,at){
  const i=track.findIndex(c=>c.start<at&&at<c.end);
  if(i<0)return;
  const a=track[i],b=track[i+1];
  if(a.approxEnd||a.end-at>tolerance||at-a.start<10||!key(a.text)||
     track.some(c=>c!==a&&c.start<a.end&&c.end>at-1))return;
  if(b&&b.start<=a.end+tolerance&&(b.start!==a.end||b.approxStart||b.end-b.start<10||
     !key(b.text)||key(a.text)===key(b.text)))return;
  return {a,b};
}
// A tiny standalone product cut can be entirely covered when its last
// visible frame is also the last frame of the old line. Never join people.
function productTail(track,left,right,next){
  return left?.type==='product'&&right?.type==='product'&&left.end===right.start&&
    right.end>right.start&&right.end-right.start<=tolerance&&!right.join&&!next?.join&&
    !right.locked&&!right.retainOriginal&&!right.deferred&&overhang(track,right.start)?.a.end===right.end;
}
// On a clean replacement starting at a real cut, discard the entire
// contaminated head of the old picture. Only the new sentence is composited.
// The preview and final render must independently show its actual timing.
function cleanHead(track,start,end,display){
  const pair=overhang(track,start);
  if(!pair?.b||pair.b.start!==pair.a.end)return false;
  const {a,b}=pair;
  const first=display.filter(c=>!c.staticOverlay&&c.end>start&&c.start<b.start+tolerance+1);
  return first.length===1&&first[0].start===b.start&&first[0].end>=Math.min(b.end,end)&&
    end-b.start>=10&&key(first[0].text||'')===key(b.text)&&
    !display.some(c=>c.start<=a.end+tolerance&&c.end>start&&key(c.text||'')===key(a.text));
}
function guard(ctx={}){
  const cues=lines(ctx),labels=credits(ctx);
  const physical=new Set(ctx.referenceFrame?[]:(ctx.benchmark?.cutTimes||[]).map(frame));
  for(const s of ctx.story||[]){physical.add(s.start);physical.add(s.end)}
  return function check({start,end,audio},extra=[],display=[]){
    if(audio==='creator')return;
    function issue(at,reason){
      return {start:start/30,end:end/30,targets:[start],issueFrame:at,at:at/30,
        passed:false,uncertain:false,origin:'splice',veto:['字幕冲突'],reason,local:true,rule};
    }
    for(const at of [start,end]){
      const cue=cues.find(c=>c.start<at&&at<c.end&&
        // A sampled timestamp alone is not exact near a real camera cut.
        // The adjacent frames are still checked in both rendered reviews.
        !(physical.has(at)&&(c.approxStart&&at-c.start<=4||c.approxEnd&&c.end-at<=4)));
      // Provisional scene text may cover several real lines. Only a timed
      // observation may impose a new lock on top of the source track.
      const crossing=cue||(!physical.has(at)&&extra.find(c=>(c.confidence>=.9||c.samples>0)&&!c.estimated&&!c.staticOverlay&&
        c.text?.trim()&&frame(c.start)<at&&at<frame(c.end)));
      if(cue&&at===start&&display.length&&physical.has(start)&&cleanHead(cues,start,end,display))continue;
      if(crossing)return issue(at,(at/30).toFixed(2)+' 秒'+(at===start?'切入':'切回')+
        '会拆开同一句字幕「'+crossing.text+'」，请整句替换或保留原画');
    }
    const tag=labels.find(c=>start<c.end&&end>c.start&&(c.name.startsWith('@')||
      !ctx.referenceTitle?.ranges?.some(([a,b])=>a<=start&&b>=end)));
    if(tag)return issue(Math.max(tag.start,start),'画面带有连续的'+(tag.name.startsWith('@')?'署名':'标题')+
      '「'+tag.name+'」，请保留原画或整段更换达人口播');
  };
}
// Preview cues are relative to the edit. Final manifest cues use the output
// clock. Detect the same visible line on both sides even when the original
// track alone would have passed. A creator segment brings its own captions.
function editLines(e){
  return (e.cues||[]).map(c=>Array.isArray(c)?
    {text:c[0],start:e.start+frame(c[1]),end:e.start+frame(c[2])}:
    {...c,start:frame(c.start),end:frame(c.end)});
}
function renderedConflict(ctx,edits){
  const original=lines(ctx);
  const prepared=edits.map(e=>({...e,lines:editLines(e)}));
  function visible(edit,n){
    if(edit?.audio==='creator')return [];
    return (edit?edit.lines:original).filter(c=>!c.staticOverlay&&typeof c.text==='string'&&
      c.start<=n&&n<c.end&&!(c.approxEnd&&c.end-n<=4||c.approxStart&&n-c.start<4));
  }
  for(const b of new Set(edits.flatMap(e=>[e.start,e.end]))){
    if(!b)continue;
    const left=prepared.find(e=>e.end===b),right=prepared.find(e=>e.start===b);
    if(left&&right&&left.id&&left.id===right.id&&left.offset+left.end-left.start===right.offset)continue;
    const titles=visible(right,b);
    const before=visible(left,b-1);
    const same=(c,list)=>key(c.text)&&list.some(t=>key(t.text)===key(c.text));
    const overlap=before.find(c=>same(c,titles));
    const flash=(from,to,side,n,step)=>from.some(c=>key(c.text)&&to.some(t=>key(t.text)&&key(t.text)!==key(c.text))&&
      [1,2,3,4].some(d=>same(c,visible(side,n+step*d))));
    const bounced=!overlap&&(flash(before,titles,right,b,1)||flash(titles,before,left,b-1,-1));
    if(!overlap&&!bounced)continue;
    const targets=[left,right].filter(Boolean);
    return {start:targets[0].start/30,end:targets.at(-1).end/30,targets:targets.map(t=>t.start),
      issueFrame:b,at:b/30,passed:false,uncertain:false,origin:'splice',veto:['字幕冲突'],local:true,rule,
      reason:(b-1)+' → '+b+' 帧'+(overlap?'换画后仍显示同一句口播字幕「'+overlap.text+'」':'附近字幕闪回，短暂换句后又回到上一句')};
  }
}
function conflict(ctx={},edits){
  const check=guard(ctx);
  for(const e of edits){
    const problem=check(e,[],editLines(e));
    if(problem)return problem;
  }
  if(edits.some(e=>e.cues?.length))return renderedConflict(ctx,edits);
}
// A manually confirmed line may still end a couple of frames later on
// screen. Read the retained side only at unresolved dialogue joins. Never
// change user text or move a confirmed boundary. The existing OCR cache is
// shared between preview, final and variants of the same source.
async function retainedOverlap(ctx,edits){
  if(!ctx.phPixels?.run||!ctx.benchmark?.sourceFingerprint)return;
  const track=lines(ctx),probes=[];
  const ref=ctx.referenceFrame||((n)=>n);
  for(const e of edits){
    if(e.audio==='creator'||!e.cues?.length)continue;
    const captions=editLines(e).filter(c=>!c.staticOverlay&&c.text?.trim());
    for(const b of [e.start,e.end]){
      const entry=b===e.start,n=entry?b:b-1;
      if(edits.some(x=>x!==e&&(x.start===b||x.end===b)))continue;
      const shown=captions.find(c=>c.start<=n&&n<c.end);
      if(!shown||ref(b-9)!==ref(b)-9||ref(b+8)!==ref(b)+8)continue;
      const i=track.findIndex((line,j)=>j>0&&Math.abs(line.start-b)<=4&&Math.abs(track[j-1].end-line.start)<=1);
      if(i<1)continue;
      const left=track[i-1],right=track[i];
      if(left.end-left.start<10||right.end-right.start<10||key(shown.text)!==key(entry?right.text:left.text))continue;
      const mid=ref(right.start);
      if(mid<9||ctx.phCaptionEvidence?.edges?.some(o=>Math.abs(frame(o.edge)-b)<=4))continue;
      probes.push({e,b,entry,shown,item:{mid,guess:ref(b),left:left.text,right:right.text,
        y:Number(((ctx.subtitleRegion?.y??.7)+.08).toFixed(3))}});
    }
  }
  if(!probes.length)return;
  const observations=await require('./ph-caption-recheck').observeEdges(ctx,probes.map(p=>p.item));
  for(const {e,b,entry,shown,item} of probes){
    const found=observations.find(o=>o.left===item.left&&o.right===item.right&&Math.abs(frame(o.edge)-item.mid)<=7);
    if(!found)continue;
    const spill=(frame(found.edge)-ref(b))*(entry?-1:1);
    if(spill<=0)continue;
    return {start:e.start/30,end:e.end/30,targets:[e.start],issueFrame:b,at:b/30,passed:false,uncertain:false,
      origin:'splice',veto:['字幕冲突'],local:true,rule,proofFrames:found.frames,
      reason:(b/30).toFixed(2)+' 秒切点两侧显示同一句字幕「'+shown.text+'」，原画一侧多出 '+spill+' 帧'};
  }
}
module.exports={guard,conflict,rule,lines,retainedOverlap,overhang,productTail};
