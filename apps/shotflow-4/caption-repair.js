'use strict';

// Keep the 30 fps reference clock. Move the *visual cut* to the first frame
// without the old sentence, before scoring, cropping or signing any asset.
const {tolerance}=require('./playback-policy');
const {lines,overhang,productTail}=require('./caption-boundaries');
const {conflict}=require('./action-boundaries');
const {allowed}=require('./source-ranges');
const F=t=>Math.round(t*30);
const overlaps=(a,b,x,y)=>a<y&&b>x;

function repairer(ctx,units,locks){
  const track=lines(ctx),story=ctx.story||[];
  const cuts=new Set([...(ctx.benchmark?.cutTimes||[]).map(F),...story.flatMap(s=>[s.start,s.end])]);
  const protectedIntervals=locks.map(l=>l.sourceRange||l).map(l=>[F(l.start),F(l.end)]);
  for(const [i,u] of units.entries()){
    if(u.lock||u.scene?.locked||u.scene?.retainOriginal||u.scene?.manualScriptEdit||
       u.scene?.captionText?.trim()||u.shot?.stage==='cta')protectedIntervals.push([u.start,u.end]);
    if(u.manual)protectedIntervals.push([u.scene.contentJoin&&i?units[i-1].start:u.start-1,u.end]);
  }
  function shift(at,entry){
    const to=overhang(track,at)?.a.end;
    if(!to)return;
    // The trimmed head must be replaceable in its own right. Never borrow
    // the start of a locked take or discard a gesture, even for one frame.
    const i=story.findIndex(s=>s.start<=at&&at<s.end),right=story[i];
    const cover=!entry&&productTail(track,story[i-1],right,story[i+1]);
    if(!right||right.join||right.deferred||right.locked||right.retainOriginal||
       !['product','result','pain'].includes(right.type)||!cover&&right.end-to<(right.type==='product'?24:60)||
       /涂抹|点涂|拍开|上妆|推开|推匀|擦拭|揉搓|喷[水雾]|冲水|取出|抽出|打开|拆开|出料|拔出|旋转|[开拧]盖|对比|口播|讲解/.test([right.visual,right.reason].join(' '))||
       protectedIntervals.some(([x,y])=>overlaps(at,to,x,y))||ctx.phSpokenEdges?.has(at)||ctx.phSpokenEdges?.has(to))return;
    // Don't move across a second physical cut, or leave a tiny tail.
    if([...cuts].some(n=>n>at&&n<=to+7&&!(cover&&n===to)))return;
    return {side:entry?'start':'end',from:at,to,frames:to-at};
  }
  return w=>{
    if(!track.length||w.pairNext||w.pairPrev||ctx.manualRanges||w.body.some(u=>u.manual||u.lock))return w;
    const repairs=[shift(w.start,true),shift(w.end,false)].filter(Boolean);
    if(!repairs.length)return w;
    const fixed={...w,captionRepairs:repairs};
    for(const r of repairs)fixed[r.side]=r.to;
    // If the camera has already changed, a delayed insert alone would leave
    // a 1–4 frame glimpse of the old footage. It needs a covering edit.
    if(fixed.start!==w.start&&[...cuts].some(n=>n<fixed.start&&fixed.start-n<=7))fixed.coverBefore=true;
    if(fixed.end-fixed.start<(w.product?24:60)||!allowed(ctx,fixed)||conflict(story,[fixed]))return w;
    return fixed;
  };
}

// A confirmed transcript is immutable. Sometimes its sampled timestamp is
// right on the proposed cut but the retained image still has the preceding
// line. For those joins, verify the display clock once for the whole batch.
// Rebuild only when an actual overhang was found. No asset is approved here.
async function measure(ctx,groups){
  const r=ctx.timingReport,b=ctx.benchmark;
  if(!ctx.phPixels?.run||!b?.sourceFingerprint||!r?.units||r.sourceFingerprint!==b.sourceFingerprint||
     r.benchmarkId!==b.id||!ctx.story?.length||ctx.manualRanges)return false;
  const cuts=new Set(groups.filter(g=>!g.locked&&!g.music&&!g.creator&&g.choices?.length&&
    !g.choices[0].asset.creatorAudio).flatMap(g=>[g.start,g.end]));
  if(!cuts.size)return false;
  const {edgeRequests,observeEdges}=require('./ph-caption-recheck');
  const items=edgeRequests(ctx,[...cuts]);
  if(!items.length)return false;
  const observed=await observeEdges(ctx,items);
  const proof=observed.filter(o=>items.some(x=>x.old===o.old&&x.next===o.next&&
    F(o.edge)>x.guess&&F(o.edge)-x.guess<=tolerance));
  if(!proof.length)return false;
  const evidence=ctx.phCaptionEvidence??={windows:[]};
  evidence.edges=[...evidence.edges||[],...proof];
  return true;
}
function applied(parts,groups,clock){
  const unique=new Map();
  for(const p of parts)for(const r of groups[p.i].captionRepairs||[]){
    const from=clock.out(r.from),to=clock.out(r.to);
    if(to-from!==r.frames)continue;
    const kind=r.side==='head'?'head':'cut';
    unique.set(kind+':'+from,{kind,from,to,frames:r.frames});
  }
  return [...unique.values()].sort((a,b)=>a.from-b.from);
}
module.exports={repairer,measure,applied};
