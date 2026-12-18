'use strict';
const {move}=require('./joint-planner');
const {retryIndependent}=require('./playback-policy');

// A local score without a precise problem frame cannot be blamed on remote
// edits. Only propose a different cut if this range contains exactly one
// edited interval. Never turn the earlier score into a pass.
function isolatedEdit(review,parts){
  const failed=review.intervals?.filter(r=>!r.passed)||[];
  if(failed.length!==1||review.passed!==false||review.deferred||review.overall&&!review.overall.passed)return;
  const r=failed[0];
  if(r.passed!==false||r.at!=null||r.issueFrame!=null||r.targets?.length||r.origin!=='unresolved'||r.uncertain!==false||r.veto?.length!==0||
    !Number.isFinite(r.score)||r.score>=90||!Number.isFinite(r.start)||!Number.isFinite(r.end))return;
  const left=Math.round(r.start*30),right=Math.round(r.end*30);
  const targets=parts.filter(p=>p.start>=left&&p.end<=right&&p.end>p.start);
  if(targets.length===1)return {part:targets[0],failed:r};
}

function entryCut(g,c){
  if(!c||c.asset.creatorAudio||g.locked||!g.intent?.wholeAction||g.length<90)return;
  const observed=c.evidence?.evidenceTimes,anchors=c.evidenceTimes;
  if(observed?.length!==3||anchors?.length!==3||!observed.every(Number.isFinite)||
     !anchors.every((x,i)=>Number.isFinite(x)&&(!i||x>anchors[i-1])))return;
  // If the evidence starts at the first frame, offer up to 1/4 s of lead-in.
  // Retain every indexed action anchor and a tail for the result. The model
  // must independently verify the new cut's start, middle and end.
  if(Math.abs(Math.round(observed[0]*30)-c.pos)>1)return;
  const earliest=Math.max(c.min,Math.ceil(anchors[2]*30)+6-g.length);
  const start=Math.max(earliest,c.pos-7);
  if(!Number.isInteger(start)||start>c.max||start>c.pos-3||start>Math.floor(anchors[0]*30))return;
  const next=move(c,start);
  if(g.tried?.has(next.key))return;
  next.uid=g.start+':'+g.end+'@'+next.key;
  next.extra=true;
  for(const field of ['prior','priorStrict','legacy','localOK','conflicts','evidence'])delete next[field];
  return next;
}
// Reuse only an exact unsuccessful edit from the same storyboard and asset
// revision. This is a search hint, never a quality approval or a source ban.
function cutId(start,end,id,pos){return JSON.stringify([start,end,id,pos])}
async function previousCuts(jobs,context,lessonDisputes){
  const {revision,inventory}=require('./output-library');
  const {VERSION,auditConflict,cutFault}=require('./public/delivery');
  const rev=revision(context),assets=inventory(context),cuts=new Set(),finalCuts=new Set();
  for(const j of jobs){
    if(j.type!=='render-batch'||j.status!=='completed'||j.benchmarkId!==context.benchmark.id||
       j.workspaceId!==context.workspaceId||j.recipe?.version!==VERSION||j.recipe.revision!==rev)continue;
    // A repaired render is omitted from the list of previews. Its precise
    // negative evidence must still survive the next review of this board.
    for(const r of j.result?.repairs||[]){
      // A legacy verdict solely grounded in an estimated utterance boundary
      // may be evaluated once under the new same-frame reference policy.
      if(r.dispute||auditConflict(r)||require('./review-timing').previousTimingIssue(r,context))continue;
      if(require('./cut-decisions').priorReferenceOnly(r,context))continue;
      if(require('./comparison-boundary').sourceEdge(r,context,Math.round(r.start*30),Math.round(r.end*30)))continue;
      if(require('./comparison-boundary').disputed(r,context,Math.round(r.start*30),Math.round(r.end*30)))continue;
      if(!['isolated','edit'].includes(r.cutFailure)||!Number.isInteger(r.sourceFrame)||r.sourceFrame<0||
         !Number.isFinite(r.start)||!Number.isFinite(r.end)||r.end<=r.start)continue;
      if(!/^replay-[0-9a-f]{16,64}$/.test(r.source)&&
         (!assets[r.source]||j.recipe.inventory?.[r.source]!==assets[r.source]))continue;
      const id=cutId(Math.round(r.start*30),Math.round(r.end*30),r.source,r.sourceFrame);
      if(retryIndependent(r,context,j.result.stats?.creatorSegments?.checks))continue;
      if(!j.recipe.sourceSelection?.music?.length&&context.assets.some(a=>a.id===r.source&&!a.creatorAudio)&&
        require('./voiceover-policy').retryOld(r))continue;
      const gap=require('./review-timing').motionGap(r,context);
      if(gap&&!finalCuts.has(id)){
        (context.motionRechecks??=[]).push({...gap,cut:id});
        // Leave the original rejection in place for ordinary (unsigned) clips.
      }
      if(!gap){
        finalCuts.add(id);
        if(context.motionRechecks)context.motionRechecks=context.motionRechecks.filter(m=>m.cut!==id);
      }
      if(lessonDisputes&&require('./application-review').oldComparison(r))lessonDisputes.add(id);
      else cuts.add(id);
    }
    for(const t of j.result?.previews||[]){
      if(!t.manifest||t.continuity?.passed!==false||t.continuity.deferred)continue;
      let timeline;
      try{({timeline}=JSON.parse(await require('node:fs/promises').readFile(t.manifest,'utf8')))}catch{continue}
      if(!Array.isArray(timeline))continue;
      const parts=timeline.filter(p=>p?.sourceId&&[p.start,p.end,p.sourceStart].every(Number.isFinite))
        .map(p=>({start:Math.round(p.start*30),end:Math.round(p.end*30),refStart:p.refStart,refEnd:p.refEnd,id:p.sourceId,pos:Math.round(p.sourceStart*30)}));
      const remember=p=>{
        if(p&&assets[p.id]&&j.recipe.inventory?.[p.id]===assets[p.id]){
          const id=cutId(p.refStart??p.start,p.refEnd??p.end,p.id,p.pos);
          finalCuts.add(id);cuts.add(id);
          if(context.motionRechecks)context.motionRechecks=context.motionRechecks.filter(m=>m.cut!==id);
        }
      };
      remember(isolatedEdit(t.continuity,parts)?.part);
      // A retained diagnostic may not have entered a retry round. Remember
      // only a confirmed, uniquely attributed cut, never the whole asset.
      for(const r of [...t.continuity.intervals||[],t.continuity.overall]){
        if(r?.passed!==false||r.origin!=='edit'||r.targets?.length!==1||r.dispute||r.uncertain!==false||
           !cutFault(r)||auditConflict(r)||require('./review-timing').previousTimingIssue(r,context))continue;
        const p=parts.find(p=>p.start===r.targets[0]);
        if(p&&Number.isFinite(r.at)&&p.refStart!=null&&p.refEnd!=null){
          // The saved vote is on the rendered clock. A longer complete
          // segment moves the exit without changing its source cut ID.
          const delta=Math.round(r.at*30);
          const at=Math.abs(delta-p.start)<=1?p.refStart:Math.abs(delta-p.end)<=1?p.refEnd:null;
          if(at!=null&&retryIndependent({...r,playbackRule:t.continuity.playbackRule,source:p.id,sourceFrame:p.pos,
            start:p.refStart/30,end:p.refEnd/30,at:at/30},context,j.result.stats?.creatorSegments?.checks))continue;
        }
        remember(p);
      }
    }
  }
  return [...cuts].sort();
}
// Different crops from the same take do not fill independent backup slots.
function sourceDepth(g){
  return new Set(g.approved.map(c=>c.interval?.key??c.asset?.id??c)).size;
}
module.exports={isolatedEdit,entryCut,previousCuts,cutId,sourceDepth};
