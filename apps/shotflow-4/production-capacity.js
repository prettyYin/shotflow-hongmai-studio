'use strict';
const {schedules,shortlist,jointSelection}=require('./adaptive-planner');
const {limits}=require('./joint-planner');
const {sourceDepth}=require('./review-recut');
const round=n=>Math.round(n*100)/100;
// A longer take may be searchable again at a different position, but its
// known duplicate cut is not currently available to fill the gap.
const available=g=>(g.pending||[]).filter(c=>!g.relocate?.has(c.key)&&
  !g.blockedSources?.has(c.interval?.key)&&!g.tried?.has(c.asset?.id+'@'+c.pos));
function intervalGain(interval,covered){
  let n=interval.end-interval.start;
  for(const p of covered)n-=Math.max(0,Math.min(p.end,interval.end)-Math.max(p.start,interval.start));
  return Math.max(0,n);
}
// Union of original frames, so split alternatives and overlapping choices never
// inflate the space available to an edit. This bound is not a delivery forecast.
function windowFrames(groups,total){
  let cursor=0,frames=0;
  for(const g of groups.filter(g=>!g.locked).sort((a,b)=>a.start-b.start)){
    const end=Math.min(total,g.end);
    frames+=Math.max(0,end-Math.max(cursor,g.start));
    cursor=Math.max(cursor,end);
  }
  return frames;
}
function hasLocalGain(groups,covered){
  return groups.some(g=>!g.locked&&!g.deferred&&!g.approved.length&&intervalGain(g,covered)>0&&
    g.pending?.some(c=>!g.blockedSources?.has(c.interval.key)&&!g.tried?.has(c.asset.id+'@'+c.pos)));
}
function priority(g,covered){
  const gain=intervalGain(g,covered);
  const confidence=Math.max(0,...g.pending.map(c=>Math.min(110,(c.score||0)+(c.evidenceTimes?.length===3?10:0))));
  return (g.priority||1)*(gain+.12*g.length)*(45+confidence)/(1+sourceDepth(g))/(1+g.failed.length*.15);
}
function supply(groups,covered,total,requested,band){
  const required=band?.repeatPolicy?scarceWindows(groups,total,band,requested):[];
  const demand=g=>g.creator?require('./ph10-mode').target(requested||1):band?.repeatPolicy?
    required.find(p=>p.start===g.start&&p.end===g.end)?.minimumSources||1:require('./ph10-mode').depth(requested);
  const claims=covered.slice();
  // Include exact replays once, never count a partial sub-shot as a full take.
  const key=c=>band?.repeatPolicy&&c.interval?JSON.stringify([c.interval.key,c.interval.start,c.interval.end]):c.interval?.key??c.asset?.id??c;
  const exact=g=>groups.filter(h=>!h.locked&&h.start===g.start&&h.end===g.end);
  const origins=g=>new Set(exact(g).flatMap(h=>h.approved.map(key)));
  const candidates=groups.filter(g=>!g.locked&&['full','continuous'].includes(g.variant));
  const gaps=candidates.filter((g,i)=>candidates.findIndex(h=>h.start===g.start&&h.end===g.end)===i&&origins(g).size<demand(g))
    .sort((a,b)=>intervalGain(b,covered)-intervalGain(a,covered)||b.length-a.length);
  const result=[];
  for(const g of gaps){
    const depth=demand(g);
    const gain=intervalGain(g,claims);
    if(gain) {
      claims.push({start:g.start,end:g.end});claims.sort((a,b)=>a.start-b.start);
      for(let i=claims.length-1;i>0;i--)if(claims[i].start<=claims[i-1].end){
        claims[i-1]={start:claims[i-1].start,end:Math.max(claims[i].end,claims[i-1].end)};claims.splice(i,1);
      }
    }
    const verified=origins(g);
    const fix=!verified.size&&/^(?:原片字幕样式未通过复核|缺少准确的原句字幕时间|字幕样式)/.test(g.reason||'');
    // Estimate-only creator checks read the review cache. Missing evidence is
    // work for the reviewer, not a new sourcing request or approved duration.
    const toReview=other=>other.creator&&!other.approved.length&&
      (other.reason==='人物段待复核'||other.failed?.includes('人物段待复核'))?
      available({...other,pending:other.awaitingChoices||other.choices||other.pending}):available(other);
    const queue=groups.filter(other=>!other.locked&&other.start>=g.start&&other.end<=g.end&&
      (other.start===g.start&&other.end===g.end||other.variant==='split'&&other.action===g.action&&intervalGain(other,covered)>0))
      .flatMap(toReview);
    const pending=queue.length;
    const pendingSources=new Set(exact(g).flatMap(toReview).map(key).filter(k=>!verified.has(k))).size;
    const waiting=g.deferred||pending;
    const type=g.sourceRejected?'核对原片边界':g.creator&&!waiting?'补'+g.brief+'整段':fix?'校准字幕':g.deferred?'等待接口恢复':waiting?'复核库内备选':gain?'补完整动作':'补不同来源';
    result.push({start:round(g.start/30),end:round(g.end/30),...(g.creator?{creator:true,creatorKind:g.creatorKind,originalSeconds:round(g.length/30)}:{minSeconds:Math.ceil(g.length*100/30)/100}),
      text:g.script.map(s=>s.text).join(' '),goal:g.intent?.goal||g.brief,alternatives:verified.size,
      pending,pendingSources,sourceTarget:depth,sourceShortage:Math.max(0,depth-verified.size),
      count:fix||waiting||g.sourceRejected?0:depth-verified.size,gainSeconds:round(gain/30),gainPoints:round(gain*100/total),
      type,reason:verified.size&&!g.approved.length?'首条已审画面可复用，需补不同来源':g.reason||(waiting?'有库内备选待复核':'缺少不同来源的备选')});
  }
  return result.sort((a,b)=>b.gainSeconds-a.gainSeconds||a.start-b.start);
}
// Count the best compatible set of whole windows once, before target-driven
// review. Different sources for the same time range cannot add seconds.
function withCandidates(groups){
  return groups.map(g=>({...g,usable:g.locked?[]:[...g.approved,...available(g)]}));
}
function replaceableFrames(groups,total,smart=true){
  const ready=withCandidates(groups);
  const maximum={target:100,lower:0,upper:100};
  const rows=smart?schedules(ready,total,maximum,'usable'):
    require('./joint-planner').search(ready,total,maximum,[],'usable');
  return rows[0]?.frames||0;
}
// A minimum is not a stopping target. Only recheck pending cuts when
// an entire feasible edit would move closer (at most one small wave).
function closerCuts(groups,total,band,limit){
  if(band.repeatPolicy)return [];
  const current=schedules(groups,total,band,'approved').find(r=>r.pass);
  if(current?.frames===band.goal)return [];
  const choice=schedules(withCandidates(groups),total,band,'usable').find(r=>r.pass);
  if(!choice||current&&require('./public/replacement-budget').compare(band,choice,current)>=0)return [];
  const cuts=choice.parts.filter(({i,c})=>groups[i].pending?.includes(c))
    .map(({i,c})=>({g:groups[i],c}));
  return cuts.length<=limit?cuts:[];
}
// If even the union of every other position cannot reach a threshold,
// each version at that threshold must consume a slot here. Count each
// source once, even if it has several possible trims at this position.
function scarceWindows(groups,total,band,requested){
  if(requested<2||band.basis!=='replaceable')return [];
  const {slot}=require('./adaptive-planner'),{slotLimit}=require('./ph10-mode');
  const positions=new Map();
  for(const g of groups){
    if(g.locked)continue;
    const picks=[...g.approved,...available(g)];
    if(!picks.length)continue;
    const {start,end}=g,id=start+':'+end;
    if(!positions.has(id))positions.set(id,{start,end,keys:new Set(),capacity:0});
    const p=positions.get(id);
    for(const c of picks){
      const origin=c.interval?.key;
      if(origin==null||!band.repeatPolicy&&(g.pin||g.replay)){p.capacity=requested;break}
      const key=band.repeatPolicy?JSON.stringify([origin,c.interval.start,c.interval.end]):slot({start,end,origin,c});
      if(!p.keys.has(key)){
        p.keys.add(key);
        p.capacity+=c.asset?.creatorAudio?1:band.repeatPolicy?requested:slotLimit(requested);
      }
    }
  }
  const all=Array.from(positions.values()),ceiling=windowFrames(all,total);
  if(ceiling<band.lo)return [];
  return all.flatMap(p=>{
    if(!band.repeatPolicy&&p.capacity>=requested)return [];
    const other=windowFrames(all.filter(q=>q!==p),total);
    if(band.repeatPolicy){
      // If other positions alone cannot distinguish two versions, at most one
      // may retain this shot and every other version needs a different take.
      const mustReplace=other<band.lo;
      const minimumSources=other<band.pairLo?requested-(mustReplace?0:1):mustReplace&&p.capacity<requested?requested:0;
      if(p.keys.size>=minimumSources)return [];
      return [{start:p.start,end:p.end,required:mustReplace?'minimum':'pair',minimumSources,
        otherFrames:other,origins:p.keys.size,capacity:p.keys.size+(mustReplace?0:1)}];
    }
    const required=other<band.lo?'minimum':ceiling>=band.goal&&other<band.goal?'target':null;
    return required?[{start:p.start,end:p.end,required,otherFrames:other,origins:p.keys.size,capacity:p.capacity}]:[];
  }).sort((a,b)=>Number(a.required!=='minimum')-Number(b.required!=='minimum')||a.capacity-b.capacity||a.otherFrames-b.otherFrames);
}
// Whole takes are single-use, except pinned choices and approved replays.
function batchSupply(groups,total,minimum,requested,band){
  if(requested<2||!minimum)return;
  const slots=new Set(),ordinary=[];
  const {slot}=require('./adaptive-planner');
  for(const g of groups){
    if(g.locked)continue;
    for(const c of g.approved||[]){
      if(!c.asset?.creatorAudio||!band?.repeatPolicy&&(g.replay||g.pin)){ordinary.push(g);break}
      slots.add(slot({origin:c.interval.key,c}));
    }
  }
  const ordinaryFrames=windowFrames(ordinary,total);
  if(ordinaryFrames>=minimum)return;
  return {ordinaryFrames,additionalFrames:minimum-ordinaryFrames,uniqueTakes:slots.size,
    shortTakes:Math.max(0,requested-slots.size)};
}
function capacity(groups,total,band,requested,prior=[],planned){
  const best=field=>schedules(groups,total,{target:100,lower:0,upper:100},field)[0];
  const safe=best('approved'),potential=best('choices');
  const combos=prior.concat(planned||[]);
  if(!planned&&safe.frames>=limits(total,band).lo){
    // Repeat the same shortlist refresh used by the renderer on partial batches.
    for(let attempt=0;attempt<Math.min(requested,10)&&combos.length<requested;attempt++){
      const count=combos.length;
      const options=shortlist(groups,total,band,requested-count,combos);
      const checked=jointSelection(groups,options,combos,requested,band);
      combos.push(...checked.slice(count));
      if(combos.length===count)break;
    }
  }
  const next=combos[prior.length];
  const verified=safe.frames;
  const approvedFrames=(next||safe).parts.reduce((n,p)=>n+(p.c.asset?.replay?p.end-p.start:0),0);
  const projectedFrames=next?.frames??safe.frames;
  const ready=withCandidates(groups);
  const usable=schedules(ready,total,{target:100,lower:0,upper:100},'usable')[0];
  const usableFrames=Math.max(verified,usable.frames);
  return {total,windowFrames:windowFrames(groups,total),minimumFrames:limits(total,band).lo,usableFrames,verifiedFrames:verified,potentialFrames:Math.max(usableFrames,potential.frames),
    ...(process.env.SHOTFLOW_V11==='1'&&!prior.length&&requested>1?
      {scarceWindows:scarceWindows(groups,total,band,requested),
       batchSupply:groups.some(g=>g.creator)?batchSupply(groups,total,limits(total,band).lo,requested,band):undefined}:{}),
    resumedCount:prior.length,approvedFrames,newFrames:projectedFrames-approvedFrames,projectedFrames,
    projectedCount:combos.length,missingSeconds:round(Math.max(0,limits(total,band).lo-verified)/30),
    gaps:supply(groups,safe.parts,total,requested,band)};
}
module.exports={closerCuts,replaceableFrames,intervalGain,priority,supply,capacity,batchSupply,scarceWindows,windowFrames,hasLocalGain};
