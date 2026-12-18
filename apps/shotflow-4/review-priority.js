'use strict';

// Only rank pending cuts. Neither a descriptive label nor a scheduling
// simulation can approve a cut. Verified material always uses the normal gates.
const {features}=require('./adaptive-intent');
const {schedules,estimate,slotCounts}=require('./adaptive-planner');
const {qualifies}=require('./picture-review');
const {sourceDepth}=require('./review-recut');
const {slotLimit}=require('./ph10-mode');

// A ceiling for exploration, not a quota. A batch may finish entirely from
// cached evidence, with no need to fill every window to this depth.
const searchDepth=goal=>Math.min(12,Math.max(1,goal));

function evidence(g,c){
  const start=c.pos/30,end=(c.pos+g.length)/30;
  const segments=(c.asset.segments||[]).filter(s=>s.start<end&&s.end>start);
  const detail=segments.map(s=>s.description).filter(Boolean).join(' ');
  // Exclude filenames, tags and inferred action names. They can contradict
  // the observed action. Absence of a keyword is never a rejection.
  const description=detail||c.asset.description||'';
  const intent=g.intent||{}, f=features(description);
  const eye=intent.areas?.length===1&&intent.areas[0]==='眼下';
  const otherSite=description.match(/嘴角|唇周|嘴周|口周|鼻翼|额头|下巴/);
  if(eye&&otherSite&&/点涂|涂抹|拍开|遮盖|晕染/.test(description)&&
     !/眼下|眼周|眼圈|眼袋|眼角|眼部|眼底|眼睑|眼窝|泪沟|卧蚕/.test(description)&&
     ['apply','compare','blend','pain','result'].includes(intent.kind)){
    return {conflict:'要求眼下，片段描述为'+otherSite[0]+'动作'};
  }
  let score=Math.min(125,Number(c.score)||0);
  if(f.tags.includes(intent.kind))score+=16;
  if(intent.areas?.some(a=>f.areas.includes(a)))score+=12;
  if(c.evidenceTimes?.length===3)score+=10;
  if(intent.kind==='compare'){
    if(/静态展示|无(?:前后|左右|同框)对比|没有(?:左右|前后)对比/.test(description))score-=32;
    if(!f.tags.includes('compare'))score-=20;
    if(/左右.{0,7}(?:差异|不同|对比|比较)|(?:前后|两侧|左右脸).{0,4}(?:妆效|对比)|未遮.{0,10}遮/.test(description))score+=36;
  }
  if(intent.checks?.includes('waterProof')){
    if(/干燥|喷水前|干色|无水/.test(description)&&/水珠|水滴|喷水/.test(description))score+=12;
    if(/擦拭|抹过|擦过|划过/.test(description))score+=6;
  }
  if(intent.kind==='result'){
    if(/手背|前臂/.test(description)&&!/脸|眼|妆效/.test(description))score-=28;
    if(/面部对镜|对镜展示|整体妆效|展示.{0,6}(?:妆面|妆后|完妆)/.test(description))score+=18;
  }
  if(g.assessedOrigins?.has(c.interval.key))score-=36;
  return {score};
}

function screen(g,list){
  const keep=[];
  for(const c of list){
    const {conflict}=evidence(g,c);
    if(!conflict){keep.push(c);continue}
    g.labelConflicts??=[];
    g.labelConflicts.push({id:c.asset.id,pos:c.pos,reason:conflict});
  }
  return keep;
}
function options(g){
  if(g.locked||g.replay||g.deferred||g.revisions>=3)return [];
  return (g.pending||[]).filter(c=>!g.blockedSources?.has(c.interval.key)&&
    !g.tried?.has(c.asset.id+'@'+c.pos)&&!g.approved.some(a=>a.key===c.key));
}

// What would this *one* approval add after replacing overlapping windows,
// respecting linked shots, minimum gaps and existing source conflicts?
// Keep all trial fields separate from approved to avoid contaminating a render.
function focus(groups,total,verified,minimum,depth,limit=8,freshOnly=false){
  if(verified>=minimum||limit<=0)return [];
  const pool=[];
  for(const [i,g] of groups.entries()){
    if(sourceDepth(g)>=depth)continue;
    const candidates=options(g).filter(c=>!g.relocate?.has(c.key)&&
      !(freshOnly&&g.assessedOrigins?.has(c.interval.key))).map(c=>({g,i,c,...evidence(g,c)}))
      .filter(x=>!x.conflict).sort((a,b)=>b.score-a.score);
    const seen=new Set();
    for(const item of candidates){
      const source=item.c.interval.key;
      if(seen.has(source))continue;
      pool.push({...item,order:seen.size});
      seen.add(source);
      if(seen.size===2)break;
    }
  }
  pool.sort((a,b)=>a.order-b.order||Number(!!a.g.approved.length)-Number(!!b.g.approved.length)||
    b.score-a.score||b.g.length-a.g.length);
  const trial=groups.map(g=>({...g,projected:g.approved}));
  const best=new Map(),band={target:100,lower:0,upper:100};
  for(const {g,i,c,score} of pool.slice(0,32)){
    if(best.has(i))continue;
    trial[i].projected=[...g.approved,c];
    const row=schedules(trial,total,band,'projected')[0];
    trial[i].projected=g.approved;
    if(!row||row.frames<=verified||row.picks[i]!==c)continue;
    const gain=row.frames-verified;
    const rank=score+Math.min(1,gain/(minimum-verified))*36+Math.min(1,gain/90)*35+
      (g.variant==='full'?9:0)+(g.priority||0)*2;
    best.set(i,{g,c,gain,rank});
  }
  const queue=[],sources=new Set();
  const rows=[...best.values()].sort((a,b)=>b.rank-a.rank||b.gain-a.gain||a.g.start-b.g.start);
  for(const row of rows){
    if(sources.has(row.c.interval.key)||queue.some(x=>x.g.start<row.g.end&&row.g.start<x.g.end))continue;
    queue.push(row);sources.add(row.c.interval.key);
    if(queue.length>=limit)break;
  }
  return queue;
}

// Select the smallest set of new verifications that could close the gap in
// ONE schedule. The trial cannot escape this function or be used for output.
function route(groups,queue,total,band,prior,goal=prior.length+1){
  if(!queue.length)return [];
  const pending=new Map(queue.map(item=>[item.c,item]));
  const pool=groups.map(g=>({...g,projected:g.approved.concat(queue.filter(x=>x.g===g).map(x=>x.c))}));
  const paths=schedules(pool,total,band,'projected',0,prior,band.repeatPolicy?Infinity:slotLimit(goal));
  let best;
  for(const row of paths){
    if(!row.pass||!prior.every(p=>qualifies(estimate(p.parts,row.parts,band),band)))continue;
    const needed=row.parts.map(p=>pending.get(p.c)).filter(Boolean);
    if(needed.length&&(!best||needed.length<best.length))best=needed;
  }
  return best||[];
}

// A single new source may gain no seconds (it can free another source for
// a different window). Test complete chains before abandoning a continuation.
function continuationPlan(groups,total,band,prior,goal,limit,parallel=1){
  if(!prior.length||limit<=0||goal<=prior.length)return [];
  const depth=searchDepth(goal),cap=band.repeatPolicy?Infinity:slotLimit(goal),used=slotCounts(prior);
  const pending=new Map();
  const pool=groups.map(g=>{
    const projected=g.approved.slice(),seen=new Set(projected.map(c=>c.interval.key));
    const tried=g.assessedOrigins||new Set();
    if(seen.size<depth&&tried.size<depth){
      const fresh=options(g).filter(c=>!tried.has(c.interval.key)&&!g.relocate?.has(c.key)&&
        !(used.get(g.start+':'+g.end+'|'+c.interval.key)>=cap))
        .map(c=>({c,...evidence(g,c)})).filter(x=>!x.conflict).sort((a,b)=>b.score-a.score);
      for(const {c,score} of fresh){
        if(seen.has(c.interval.key))continue;
        seen.add(c.interval.key);projected.push(c);
        pending.set(c,{g,c,rank:score,gain:g.approved.length?0:g.length});
        if(seen.size>=depth)break;
      }
    }
    return {...g,projected};
  });
  if(!pending.size)return [];
  // A beam full of new options can crowd out a valid path that needs
  // just one new decision. First keep all verified cuts and open one
  // timeline window at a time, longest high-value gaps first.
  const ready=pool.map(g=>({...g,projected:g.approved}));
  const slots=pool.map((g,i)=>({i,items:g.projected.filter(c=>pending.has(c))}))
    .filter(s=>s.items.length).sort((a,b)=>pending.get(b.items[0]).gain-pending.get(a.items[0]).gain);
  const singles=[],origins=new Set(),backups=[];
  for(const {i,items} of slots.slice(0,16)){
    ready[i].projected=pool[i].approved.concat(items);
    const rows=schedules(ready,total,band,'projected',0,prior,cap);
    ready[i].projected=pool[i].approved;
    // Prefer independent timeline windows. If there is only one viable
    // slot, two other, independently sufficient takes can share the wave.
    const alternatives=new Set();
    for(const row of rows){
      const c=row.picks[i];
      if(!row.pass||!pending.has(c)||origins.has(c.interval.key)||alternatives.has(c.interval.key)||
        !prior.every(other=>qualifies(estimate(other.parts,row.parts,band),band)))continue;
      if(!alternatives.size){
        singles.push(pending.get(c));origins.add(c.interval.key);
        if(singles.length>=parallel)return singles;
      }else backups.push(pending.get(c));
      alternatives.add(c.interval.key);
      if(alternatives.size>=parallel)break;
    }
  }
  for(const item of backups){
    if(singles.length>=parallel)break;
    if(origins.has(item.c.interval.key))continue;
    singles.push(item);origins.add(item.c.interval.key);
  }
  if(singles.length||limit===1)return singles;
  let best,score=-Infinity;
  for(const row of schedules(pool,total,band,'projected',0,prior,cap)){
    if(!row.pass||!prior.every(other=>qualifies(estimate(other.parts,row.parts,band),band)))continue;
    const need=row.parts.map(p=>pending.get(p.c)).filter(Boolean);
    if(!need.length||need.length>limit)continue;
    const rank=need.reduce((sum,x)=>sum+x.rank,0)/need.length-need.length*20;
    if(!best||need.length<best.length||need.length===best.length&&rank>score){score=rank;best=need}
  }
  return best||[];
}

// Once the duration floor is achievable, allocate reviews to gaps in the
// batch. Respect source use across deliveries and try an actual joint path
// before requesting vision. Projected actions NEVER enter g.approved.
function batchFocus(groups,total,band,prior,goal,limit=6){
  if(goal<=1||goal<=prior.length||limit<=0)return [];
  const depth=searchDepth(goal),cap=band.repeatPolicy?Infinity:slotLimit(goal),uses=slotCounts(prior);
  const candidates=[],remaining=goal-prior.length;
  const covered=schedules(groups,total,{target:100,lower:0,upper:100},'approved',0,prior,cap)[0]?.parts||[];
  for(const [i,g] of groups.entries()){
    if(sourceDepth(g)>=depth)continue;
    const count=key=>uses.get(g.start+':'+g.end+'|'+key)||0;
    const origins=new Set(g.approved.map(c=>c.interval.key));
    const capacity=[...origins].reduce((n,key)=>n+Math.max(0,cap-count(key)),0);
    const gain=Math.max(0,g.length-covered.reduce((n,p)=>n+Math.max(0,Math.min(g.end,p.end)-Math.max(g.start,p.start)),0));
    const priority=(gain>0?30*gain/g.length:0)+Math.max(0,1-capacity/remaining)*38+
      Math.min(20,g.length/9)+(g.variant==='full'?6:0);
    let best;
    for(const c of options(g)){
      if(count(c.interval.key)>=cap)continue;
      const e=evidence(g,c);
      if(e.conflict)continue;
      const rank=priority+e.score*.55-(origins.has(c.interval.key)?42:0)-count(c.interval.key)*12-
        (g.relocate?.has(c.key)?25:0)-Math.min(25,(g.failed?.length||0)*2);
      if(!best||rank>best.rank)best={g,i,c,gain,rank};
    }
    if(best)candidates.push(best);
  }
  candidates.sort((a,b)=>b.rank-a.rank||a.g.start-b.g.start);
  const byCut=new Map(candidates.map(x=>[x.c,x]));
  const trial=groups.map(g=>({...g,projected:g.approved.slice()}));
  for(const {i,c} of candidates)trial[i].projected.push(c);
  let best,score=-Infinity;
  if(candidates.length)for(const row of schedules(trial,total,band,'projected',0,prior,cap)){
    if(!row.pass||!prior.every(p=>qualifies(estimate(p.parts,row.parts,band),band)))continue;
    const needs=row.parts.map(p=>byCut.get(p.c)).filter(Boolean);
    if(!needs.length)continue;
    const merit=row.value+Math.max(...needs.map(x=>x.rank))*.15-needs.length*12;
    if(merit>score){best=needs;score=merit}
  }
  const queue=[],sources=new Set();
  for(const x of [...(best||[]),...candidates]){
    if(queue.length>=limit)break;
    if(sources.has(x.c.interval.key)||queue.some(y=>y.g.start<x.g.end&&x.g.start<y.g.end))continue;
    queue.push(x);sources.add(x.c.interval.key);
  }
  return queue;
}
function summary(groups,queue,route=[]){
  const conflicts=groups.flatMap(g=>(g.labelConflicts||[]).map(x=>({
    start:g.start/30,end:g.end/30,...x
  })));
  const pending=groups.reduce((n,g)=>n+options(g).filter(c=>!g.relocate?.has(c.key)).length,0);
  return {pending,conflicts:conflicts.length,examples:conflicts.slice(0,5),routeCount:route.length,
    targets:queue.map(({g,c,gain})=>({start:g.start/30,end:g.end/30,goal:g.intent?.goal||g.brief,
      id:c.asset.id,pos:c.pos,speed:c.asset.micro?.speed,gainFrames:gain,first:route.some(x=>x.c===c)}))};
}
module.exports={screen,focus,summary,options,route,batchFocus,searchDepth,continuationPlan};
