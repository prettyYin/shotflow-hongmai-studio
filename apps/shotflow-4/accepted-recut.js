'use strict';
// A replay is a server-created, frame-exact piece of a human-approved cut.
// Its pixels (including the captions and any retiming) come from the approved
// file. Its identity, holds and occupied source clock come from the PH asset.
const fs=require('node:fs/promises');
const {createReadStream}=require('node:fs');
const {createHash}=require('node:crypto');
const {status,auditConflict}=require('./public/delivery');
const {sourceInterval}=require('./storyboard');
const {conflict}=require('./review-holds');
const {cutId}=require('./review-recut');
const {inScope,compatible,hash}=require('./production-v9');
const frame=n=>Math.round(n*30);
const stat=async file=>fs.stat(file).then(s=>s.size+':'+s.mtimeMs).catch(()=>null);
async function digest(file){
  const h=createHash('sha256');
  for await(const chunk of createReadStream(file))h.update(chunk);
  return h.digest('hex');
}
function lockKey(locks){
  return JSON.stringify(locks.map(x=>x.sourceRange||x).map(x=>[frame(x.start??x[0]),frame(x.end??x[1])])
    .sort((a,b)=>a[0]-b[0]||a[1]-b[1]));
}
function conflictRange(p,asset,start,end){
  const offset=frame(p.sourceStart),speed=p.sourceSpeed??1;
  const frames=Math.round((end-start)*speed);
  if(!Number.isSafeInteger(offset)||offset<0||!Number.isFinite(speed)||speed<=0||frames<=0||
     offset<frame(asset.usableStart||0)||offset+frames>frame(asset.usableEnd||asset.duration))return;
  return sourceInterval({asset,assetId:asset.id,sourceStart:p.sourceStart,sourceRange:{start:0,end:frames/30}});
}
async function approvedGroups(ctx,task,groups,total,locks){
  if(!task?.acceptedAt||status(task)!=='合格'||task.workspaceId!==ctx.workspaceId||task.benchmarkId!==ctx.benchmark.id||
     !compatible(task.materialScope,ctx)||task.continuity.frames!==total||!task.continuity.originalAudio||
     !ctx.story?.length||ctx.story.some(s=>s.deferred))return [];
  const m=JSON.parse(await fs.readFile(task.manifest,'utf8'));
  if(m.materialScope!==task.materialScope||!m.originalAudio||!Array.isArray(m.timeline)||frame(m.timeline.at(-1)?.end)!==total||
     status({...task,continuity:m.continuity,splice:m.splice})!=='合格'||m.benchmarkId&&m.benchmarkId!==ctx.benchmark.id||
     !Array.isArray(locks))return [];
  // A different lock elsewhere invalidates the layout, not the evidence for
  // an unchanged, separately editable, signed clip. Recheck it in this cut.
  const changed=m.locks&&lockKey(m.locks)!==lockKey(locks);
  if(changed&&(!task.importedReview||!ctx.sourceCatalog||!ctx.timingReport?.units))return [];
  const captions=changed&&require('./caption-boundaries').lines(ctx);
  const fingerprint=await stat(task.output);
  if(!fingerprint)return [];
  const fileHash=await digest(task.output);
  if(task.importedReview&&(!m.review?.videoDigest||m.review.videoDigest!==fileHash||m.review.frames!==total||
      m.review.acceptedAt!==task.acceptedAt)||task.videoDigest&&task.videoDigest!==fileHash||
      task.outputDigest&&task.outputDigest!==fileHash)return [];
  const assets=new Map(ctx.assets.map(a=>[a.id,a]));
  const blocked=new Set([...(ctx.previousCuts||[]),...(ctx.lessonDisputes||[])]);
  const keep=[...locks.map(x=>x.sourceRange),...(ctx.originalLocks||[]).filter(x=>x.retainOriginal||x.locked).map(x=>x.sourceRange||x),
    ...ctx.productionScenes.filter(s=>s.retainOriginal||s.locked)];
  const spans=m.timeline.filter(p=>p.sourceId);
  // Only split runs where there is BOTH a natural story boundary and two
  // independently editable windows. Adjacent cuts inside an action stay linked.
  const independent=(left,right)=>{
    const edge=frame(right.start);
    const next=ctx.story.find(s=>s.start===edge);
    if(!next||next.join&&!next.independentTake||!ctx.story.some(s=>s.end===edge))return false;
    if(ctx.productionScenes.some((s,k,list)=>k&&s.contentJoinSource==='manual'&&s.contentJoin&&
       frame(list[k-1].start)<edge&&frame(s.end)>edge))return false;
    // A full window may itself consist of several approved, inseparable shots.
    const full=groups.filter(g=>!g.locked&&g.variant==='full');
    // Standalone speakers are protected from ordinary cuts and their
    // whole-take groups are built later. A separate following demo still
    // has its own natural boundary. Never reuse the speaker as B-roll.
    const separateSpeaker=changed&&ctx.allowedRanges?.some(g=>g.kind==='creator'&&g.start===frame(left.start)&&g.end===edge);
    return (separateSpeaker||full.some(g=>g.end===edge&&g.start<=frame(left.start)))&&
      full.some(g=>g.start===edge&&g.end>=frame(right.end));
  };
  const inManualJoin=edge=>ctx.productionScenes.some((s,i,list)=>i>0&&s.contentJoinSource==='manual'&&
    s.contentJoin&&frame(list[i-1].start)<edge&&edge<frame(s.end));
  const consecutive=[];
  for(const p of spans){
    const prev=consecutive.at(-1);
    if(prev&&frame(prev.at(-1).end)===frame(p.start)&&!independent(prev.at(-1),p))prev.push(p);
    else consecutive.push([p]);
  }
  const result=[];
  for(const run of consecutive){
    const edits=run.map(p=>({start:frame(p.start),end:frame(p.end)}));
    if(require('./action-boundaries').conflict(ctx.story,edits)||
       require('./caption-boundaries').conflict(ctx,edits))continue;
    // A previous pilot can predate manual marks. Replaying linked parts
    // protects their internal order, but cannot authorize a cut inside a join.
    if(run.some(p=>inManualJoin(frame(p.start))||inManualJoin(frame(p.end))))continue;
    // Never salvage one half of a previously failed continuous presentation.
    if(run.some(p=>{
      const cut=cutId(frame(p.start),frame(p.end),p.sourceId,frame(p.sourceStart));
      if(!blocked.has(cut))return false;
      const decision=require('./cut-decisions').resolve(ctx,task,fileHash,p,groups);
      return !decision||!ctx.motionRechecks?.some(r=>r.id===decision.id&&r.cut===cut);
    }))continue;
    const rows=[];
    for(const p of run){
      const start=frame(p.start),end=frame(p.end),length=end-start;
      const decision=require('./cut-decisions').resolve(ctx,task,fileHash,p,groups);
      if(!decision&&auditConflict(p.evidence))break;
      const a=assets.get(p.sourceId);
      if(!a?.enabled||a.offline||a.reviewHold||a.creatorAudio||!inScope(a,ctx.materialScope)||
         !a.signature||p.sourceSignature!==a.signature||a.signature!==await stat(a.path)||p.audioSource!=='benchmark'||
         !Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end>total||length<15||
         keep.some(x=>frame(x.start)<end&&frame(x.end)>start))break;
      const interval=conflictRange(p,a,start,end);
      if(!interval||conflict(ctx.reviewHolds||[],{asset:a,voiceover:p.voiceover,sourceStart:p.sourceStart,start:0,end:interval.end-interval.start}))break;
      const check=m.sourceChecks?.find(c=>c.output?.[0]===start&&c.output?.[1]===end&&c.sourceId===p.reviewedSourceId);
      if(task.importedReview&&(!check||!p.trace||p.evidence?.pass!==true||p.evidence.uncertain!==false||p.evidence.veto?.length))break;
      if(p.sourceSpeed&&p.sourceSpeed!==1&&(!check||check.derivedFrom!==a.path||check.speed!==p.sourceSpeed||
        check.sourcePH!==a.source?.name||frame(check.sourceTimesSec?.[0])!==frame(interval.start)||
        frame(check.sourceTimesSec?.[1])!==frame(interval.end)))break;
      const story=ctx.story.filter(s=>s.start<end&&s.end>start);
      if(!story.length||story.some(s=>['speaker','creator','cta','hook'].includes(s.type))||
         story.some(s=>s.type==='compare'&&(start>s.start||end<s.end)))break;
      // Exact evidence is required for strict claims. Route any overlap
      // through today's signed candidate review, including split replays.
      if(!decision&&groups.some(g=>!g.replay&&g.start<end&&g.end>start&&g.intent?.checks?.length))break;
      const match=groups.find(g=>g.start===start&&g.end===end&&!g.locked);
      if(changed){
        const current=captions.filter(c=>Math.min(end,c.end)-Math.max(start,c.start)>3);
        if(match?.variant!=='full'||match.creator||!require('./source-ranges').allowed(ctx,match)||
           !current.length||p.subtitles?.length!==current.length||current.some((c,k)=>c.text!==p.subtitles[k].text))break;
      }
      const scenes=ctx.productionScenes.filter(s=>frame(s.start)<end&&frame(s.end)>start);
      if(!scenes.length||scenes.some(s=>s.stage==='cta')||length<60&&!story.every(s=>s.type==='product'))break;
      const text=scenes.map(s=>s.text).join(' ');
      const key=hash([task.id,fileHash,start,end,p.sourceId,p.sourceSignature,p.sourceStart,p.sourceSpeed]);
      // Earlier V9.1 receipts recorded the exact replay key instead of its PH id.
      if(blocked.has(cutId(start,end,'replay-'+key,start)))break;
      const asset={id:'replay-'+key,enabled:true,signature:fingerprint,path:task.output,name:a.name,group:a.group,
        duration:total/30,usableStart:start/30,usableEnd:end/30,
        replay:{id:task.id,key,source:p,check,interval,fileHash,...(decision?{decisionId:decision.id}:{})}};
      const evidence=p.evidence;
      const c={asset,interval,pos:start,min:start,max:start,key:asset.id+'@'+start,uid:start+':'+end+'@'+asset.id,
        evidence,prior:true,provider:'accepted',score:Math.min(...task.continuity.intervals.map(x=>x.score))};
      const intent=match?.intent||{kind:story[0].type,goal:text,level:'strict',checks:[]};
      rows.push({start,end,length,action:match?.action??story[0].start,variant:'accepted',priority:1,adaptive:true,
        script:[{text,visual:intent.goal}],intent,brief:text,needs:intent.checks||[],shots:[{text,sourceRange:{start:start/30,end:end/30},duration:length/30}],
        approved:[],choices:[c],safeEdges:[start,end],replay:true});
    }
    if(rows.length!==run.length)continue;
    // Keep existing internal cuts inside a compound shot as one indivisible chain.
    for(let i=1;i<rows.length;i++){
      const prev=rows[i-1],curr=rows[i],edge=curr.start;
      if(!groups.some(g=>g.start===edge&&g.end===curr.end)||!groups.some(g=>g.start===prev.start&&g.end===edge)){
        prev.linkNext=curr.choices[0].key;curr.linkPrev=prev.choices[0].key;
      }
    }
    result.push(...rows);
  }
  return result;
}
function canonicalize(record,assets){
  const replays=new Map(assets.filter(a=>a.replay).map(a=>[a.id,a.replay]));
  for(const [i,p] of record.timeline.entries()){
    const source=replays.get(p.sourceId);
    if(!source)continue;
    if(frame(p.start)!==frame(source.source.start)||frame(p.end)!==frame(source.source.end)||
       frame(p.sourceStart)!==frame(p.start))throw Error('认可版画面时间发生变化');
    record.timeline[i]={...source.source,voiceover:p.voiceover,actionGroup:p.actionGroup,candidateProvider:'accepted',
      reusedFrom:source.id,replayKey:source.key,...(source.decisionId?{decisionId:source.decisionId}:{})};
    if(source.check)(record.sourceChecks??=[]).push(source.check);
  }
  return record;
}
module.exports={approvedGroups,canonicalize,lockKey,conflictRange,digest};
