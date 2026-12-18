'use strict';
const {repeatsSource}=require('./storyboard');
const {limits,signature}=require('./joint-planner');
const {qualifies,POLICY}=require('./picture-review');
const {slotLimit}=require('./ph10-mode');
const {styleKey}=require('./original-production');

function recoverStyles(cues,styles){
  const samples=[...new Map(cues.map(c=>[styleKey(c),c])).values()].sort((a,b)=>a.sampleStart-b.sampleStart);
  const good=samples.filter(c=>{const s=styles.get(styleKey(c));return s?.verified&&s.renderFont&&!s.recovered});
  let n=0;
  for(const cue of samples){
    const key=styleKey(cue);
    if(styles.get(key)?.verified)continue;
    const exact=good.find(c=>c.text===cue.text&&c.sampleStart<cue.sampleEnd&&c.sampleEnd>cue.sampleStart);
    if(exact){styles.set(key,{...styles.get(styleKey(exact)),recovered:'same-line'});n++;continue}
    const l=good.findLast(x=>x.sampleEnd<=cue.sampleStart+.001);
    const r=good.find(x=>x.sampleStart>=cue.sampleEnd-.001);
    if(!l||!r||cue.sampleStart-l.sampleEnd>4||r.sampleStart-cue.sampleEnd>4)continue;
    const a=styles.get(styleKey(l)),b=styles.get(styleKey(r));
    if(a.fontFamily!==b.fontFamily||a.fontWeight!==b.fontWeight||Math.abs(a.y-b.y)>.009||Math.abs(a.x-b.x)>.02||
       Math.abs(a.size-b.size)>.004||Math.abs(a.outline-b.outline)>.04||a.highlights?.length||b.highlights?.length)continue;
    // Never carry word indices or a highlight from another sentence.
    styles.set(key,{...a,highlights:[],emphasis:1,recovered:'adjacent'});n++;
  }
  return n;
}
function buildPlan(groups,picks,matched,total){
  const selected=groups.flatMap((g,i)=>picks[i]?[{g,c:picks[i]}]:[]);
  const parts=[];
  let cursor=0;
  const keep=end=>{
    if(end<=cursor)return;
    for(const shot of matched){
      const a=Math.round(shot.sourceRange.start*30),b=Math.round(shot.sourceRange.end*30);
      if(a>=end||b<=cursor)continue;
      const start=Math.max(cursor,a),stop=Math.min(end,b);
      const gap=groups.find(g=>g.start<=start&&g.end>=stop&&g.variant==='full');
      parts.push({id:'keep-'+start,sceneId:shot.id,keepOriginal:true,locked:shot.locked,sourceRange:{start:start/30,end:stop/30},
        text:shot.text,stage:shot.stage,duration:(stop-start)/30,sourceStart:0,assetId:'',visualDescription:shot.visualDescription,matchReason:gap?.reason||'保留原画'});
      cursor=stop;
    }
    cursor=end;
  };
  for(const {g,c} of selected){
    if(g.start<cursor)throw Error('编排区间冲突');
    keep(g.start);
    const {candidates,...shot}=g.shots[0];
    parts.push({...shot,id:'cut-'+g.start,sourceRange:{start:g.start/30,end:g.end/30},joinsPrevious:false,keepOriginal:false,
      ...(g.pin?{pickMode:'pin'}:{}),assetId:c.asset.id,sourceStart:c.pos/30,sourceEnd:c.asset.creatorAudio?c.asset.duration:(c.pos+g.length)/30,matchConfirmed:true,needsReview:false,actionGroup:g.action,actionVariant:g.variant,
      candidateProvider:c.provider,actionEvidence:c.evidence,matchingLevel:c.priorStrict?'strict':g.intent?.level||'strict',
      matchReason:c.evidence?.result||g.brief,score:c.score});
    cursor=g.end;
  }
  keep(total);
  return parts;
}
const originFrame=c=>Number.isFinite(c?.interval?.start)?Math.round(c.interval.start*30):c?.pos;
function estimate(a,b,band){
  if(band?.repeatPolicy)return require('./framework-repeat').estimateParts(a,b);
  let frames=0;
  const actions=new Set(),shifted=new Set();
  const aIds=new Set(a.map(x=>x.id)),bIds=new Set(b.map(x=>x.id));
  for(const x of a){
    let delta=x.end-x.start;
    for(const y of b){
      if(y.start>=x.end)break;
      if(y.end<=x.start)continue;
      const shared=Math.min(y.end,x.end)-Math.max(y.start,x.start);
      if(x.origin===y.origin){
        // Imported sub-clips can have independent takes in the same source.
        // Use absolute source time and the same overlap guard as picture-review.
        // Restored manifests without source positions stay conservative.
        const left=originFrame(x.c),right=originFrame(y.c);
        if(!Number.isFinite(left)||!Number.isFinite(right)||
          Math.abs((left-x.start)-(right-y.start))<Math.max(shared,30))delta-=shared;
      }
    }
    if(delta>0){frames+=delta;actions.add(x.id);if(!bIds.has(x.id))shifted.add(x.id)}
  }
  for(const y of b){
    let delta=y.end-y.start;
    for(const x of a){
      if(x.start>=y.end)break;
      if(x.end<=y.start)continue;
      delta-=Math.min(y.end,x.end)-Math.max(y.start,x.start);
    }
    if(delta>0){frames+=delta;actions.add(y.id);if(!aIds.has(y.id))shifted.add(y.id)}
  }
  return {frames,actions:actions.size,shifted:shifted.size};
}
// A whole take carries its own sound and captions. Moving it to a different
// position cannot make the same source interval a new take.
const slot=p=>p.c?.asset?.creatorAudio?
  'take|'+JSON.stringify([p.origin,p.c.interval?.start,p.c.interval?.end]):
  p.start+':'+p.end+'|'+p.origin;
const capFor=(key,limit,band)=>key.startsWith('take|')?1:band?.repeatPolicy?Infinity:limit;
function slotCounts(rows){
  const result=new Map();
  for(const row of rows)for(const p of row.parts){
    const k=slot(p);result.set(k,(result.get(k)||0)+1);
  }
  return result;
}
function canUse(groups,row,counts,limit,band){
  return !row.parts.some(p=>(band?.repeatPolicy||!groups[p.i]?.replay&&!groups[p.i]?.pin)&&
    (counts.get(slot(p))||0)>=capFor(slot(p),limit,band));
}
// Prefer moving a cut when two edits have similar visual distance. Changing
// timing alone is never worth any frames in the delivery check.
function preference(d){
  return Math.min(POLICY.planningSeconds*30,d.frames)+
    12*Math.min(POLICY.preferredShifted,d.shifted)+Math.min(6,d.actions);
}
function conflictsWithPrevious(c,old,range,field){
  const forecast=(field==='projected'||field==='usable')&&
    (c.forecastConflicts?.includes(old.uid)||old.forecastConflicts?.includes(c.uid));
  return forecast||old.conflicts?.includes(c.uid)||repeatsSource(c.interval,range);
}
// Equal durations are not interchangeable: a top-ranked opening may consume
// the only non-duplicate source for a later window. Track exactly which later
// candidates are unavailable, along with the original bounded ranking.
function downstream(active,field){
  if(!active.some(({g})=>g.intent?.direction))return;
  const prior=new Map(),ban=new Map(),prefix=[],states=new WeakMap();
  let bit=1n;
  for(const {g} of active){
    for(const c of g[field]){
      for(const [old,range] of prior){
        if(conflictsWithPrevious(c,old,range,field))ban.set(old,(ban.get(old)||0n)|bit);
      }
      bit<<=1n;
    }
    prefix.push(bit-1n);
    for(const c of g[field])prior.set(c,new Map([[c.interval.key,[c.interval]]]));
  }
  return {
    add(next,prev,c){states.set(next,(states.get(prev)||0n)|(ban.get(c)||0n))},
    key(r,idx){return (states.get(r)||0n)&~prefix[idx]}
  };
}
// Interval scheduling. A whole window competes with its short alternatives.
// Collapse candidates by time, but keep distinct sources for subsequent cuts.
const budget=require('./public/replacement-budget');
function schedules(groups,total,band,field='approved',seed=0,usedRows=[],slotLimit=2){
  const {lo,hi,goal}=limits(total,band),target=Math.max(lo,goal);
  const active=groups.map((g,i)=>({g,i})).filter(({g})=>g[field]?.length&&!(band.repeatPolicy&&g.locked));
  const future=downstream(active,field);
  const counts=new Map(),sources=new Map(),slots=slotCounts(usedRows);
  for(const r of usedRows)for(const p of r.parts){
    counts.set(p.id,(counts.get(p.id)||0)+1);
    const key=p.id+'|'+p.origin;
    sources.set(key,(sources.get(key)||0)+1);
  }
  let paths=[{frames:0,score:0,parts:[],end:-30}];
  const intervals=new Map();
  const capacity=Array(active.length+1).fill(0);
  for(let i=active.length-1;i>=0;i--){
    const {g}=active[i];
    let j=i+1;while(j<active.length&&active[j].g.start<g.end)j++;
    capacity[i]=Math.max(capacity[i+1],g.length+capacity[j]);
  }
  for(const [idx,{g,i}] of active.entries()){
    const batch=[],remain=capacity[idx+1];
    const norm=Math.max(1,usedRows.length);
    const repeat=(counts.get(g.action)||0)/norm;
    // Candidate score, usage and source conflicts are invariant across all
    // partial paths at this step. Evaluate them once, outside the beam.
    const options=[];
    for(const [j,c] of g[field].entries()){
      const origin=c.interval.key;
      const position=slot({start:g.start,end:g.end,origin,c});
      if((band.repeatPolicy||!g.replay&&!g.pin)&&slots.get(position)>=capFor(position,slotLimit,band))continue;
      intervals.set(c,new Map([[origin,[c.interval]]]));
      const q=c.evidence?.ratings;
      const quality=q?q[0]*.25+q[1]*.30+q[2]*.2+q[3]*.25:c.score;
      const same=(sources.get(g.action+'|'+origin)||0)/norm;
      // Seed zero always uses the unperturbed quality order. Later seeds
      // must also explore prioritized story windows, including tied scores.
      const repeats=same*24+repeat*23;
      // Reuse penalties diversify the search beam. For the framework pass
      // they are not a quality score once both repeat limits have been met.
      const variety=(seed?Math.sin((i+1)*(47.13+seed*2.09)+(seed+2)*5.37+j*2.18)*14:0)-(band.repeatPolicy?repeats:0);
      // Only the speculative review queue gets this bias. Actual film
      // selection always uses the unmodified quality score.
      const reuse=field==='projected'&&g.preferVerified&&g.approved.includes(c)?75:0;
      const value=quality+reuse+(g.replay?9:0)+(g.preferred===c.key?50:0)+(g.priority||0)*3-
        (band.repeatPolicy?0:repeats)-(g.variant==='split'?6:0)-(g.length<25?5:0)+(c.priorStrict?2:0);
      options.push({c,origin,value,variety,blocked:new Set()});
    }
    for(const option of options){
      const {c,blocked}=option;
      for(const [old,range] of intervals){
        if(conflictsWithPrevious(c,old,range,field))blocked.add(old);
      }
    }
    for(const prev of paths){
      // Preserve every internal cut of a linked sequence or omit the entire sequence.
      const tail=prev.parts.at(-1);
      const pair=tail&&groups[tail.i].pairNext;
      const needed=tail&&groups[tail.i].linkNext;
      if((!needed&&!pair||g.start<=prev.end)&&!g.pin)batch.push(prev);
      if(g.coverBefore&&(!tail||prev.end!==g.start))continue;
      if((pair||g.pairPrev)&&(pair!==g.pairPrev||g.start!==prev.end))continue;
      if(needed&&g.choices[0]?.key!==needed||g.linkPrev&&tail?.c.key!==g.linkPrev)continue;
      if(prev.end>g.start||prev.end<g.start&&g.start-prev.end<15||prev.frames+g.length>hi)continue;
      if(g.start>0&&g.start<15||g.end<total&&total-g.end<15)continue;
      for(const {c,origin,value,variety,blocked} of options){
        if(prev.parts.some(p=>blocked.has(p.c)))continue;
        const last=prev.parts.at(-1);
        if(last&&last.end===g.start&&last.origin===origin&&Math.round(last.c.interval.end*30)!==originFrame(c))continue;
        if(last&&last.end===g.start&&last.origin!==origin&&g.intent?.kind==='result'&&groups[last.i].intent?.kind==='result')continue;
        batch.push({end:g.end,frames:prev.frames+g.length,score:prev.score+value*g.length,
          bonus:(prev.bonus||0)+variety*g.length,parts:prev.parts.concat({i,c,id:g.action,start:g.start,end:g.end,origin})});
        future?.add(batch.at(-1),prev,c);
      }
    }
    for(const r of batch){
      const reach=Math.min(target,r.frames+remain);
      const score=r.score+(r.bonus||0);
      r.rank=band.repeatPolicy&&r.frames>target?score*target/r.frames:
        band.basis==='replaceable'&&r.frames>target?budget.rank(score,r.frames,target):
        score+(reach-r.frames)*88-180*Math.abs(target-reach);
    }
    batch.sort((a,b)=>b.rank-a.rank);
    const seen=new Map(),alternates=[];paths=[];
    for(const r of batch){
      const key=(future?r.frames:Math.floor(r.frames/3))+'/'+r.end+'/'+(groups[r.parts.at(-1)?.i]?.pairNext||'');
      let bucket=seen.get(key);
      if(!bucket){bucket={n:0,keys:new Set()};seen.set(key,bucket)}
      if(future){
        const signature=future.key(r,idx);
        // Reserve a representative of each different set of future constraints
        // before filling spare capacity with variants of that same set.
        if(bucket.keys.has(signature)){
          if(bucket.n++<5)alternates.push(r);
          continue;
        }
        bucket.keys.add(signature);
      }else if(bucket.n>=5)continue;
      bucket.n++;paths.push(r);
      if(paths.length>=380)break;
    }
    if(alternates.length&&paths.length<380)paths.push(...alternates.slice(0,380-paths.length));
  }
  return paths.filter(r=>!r.parts.length||!groups[r.parts.at(-1).i].linkNext&&!groups[r.parts.at(-1).i].pairNext).map(r=>{
    const picks=Array(groups.length).fill(null);for(const p of r.parts)picks[p.i]=p.c;
    const fits=band.basis==='replaceable'?budget.accepts(band,r.frames,r.parts.map(p=>groups[p.i])):r.frames>=lo&&r.frames<=hi;
    const pass=fits&&groups.every((g,i)=>!g.pin||picks[i]?.manual);
    return {...r,picks,pass,key:signature(picks),value:(pass?10000:0)+r.score/Math.max(1,r.frames)-
      (band.repeatPolicy&&pass?0:Math.abs(target-r.frames)*(pass?.045:5))};
  }).sort((a,b)=>band.target===100&&band.lower===0
    ?b.frames-a.frames||b.value-a.value:budget.compare(band,a,b)||b.value-a.value+
      (b.bonus||0)/Math.max(1,b.frames)-(a.bonus||0)/Math.max(1,a.frames));
}
// Preflight must withhold footage whose captions still need checking.
// Prefer an edit that fits now when those withheld seconds would miss the
// minimum. Keep all pending sources in the real review queue.
function draftRows(groups,total,band){
  const rows=schedules(groups,total,band,'choices');
  if(band.basis!=='replaceable'||!rows.length)return rows;
  const {cleanWindow}=require('./local-overlay');
  const clean=(c,g)=>c.asset.creatorAudio||cleanWindow(c.asset,c.pos/30,g.length/30);
  const retained=rows[0].parts.filter(p=>clean(p.c,groups[p.i])).reduce((n,p)=>n+p.end-p.start,0);
  if(retained>=band.lo||retained===rows[0].frames)return rows;
  const ready=groups.map(g=>({...g,ready:g.choices.filter(c=>clean(c,g))}));
  const alternatives=schedules(ready,total,band,'ready');
  return alternatives[0]?.pass&&alternatives[0].frames<=band.hi?alternatives:rows;
}
// The tail of shortlist contains alternatives. Only count rows that could
// coexist with both the earlier deliveries and one another.
function jointSelection(groups,rows,prior,goal,band){
  const chosen=prior.slice(),counts=slotCounts(chosen),cap=slotLimit(goal);
  for(const row of rows){
    if(chosen.length>=goal)break;
    if(!row.pass||!canUse(groups,row,counts,cap,band)||
      !chosen.every(other=>qualifies(estimate(other.parts,row.parts,band),band)))continue;
    chosen.push(row);
    for(const p of row.parts)counts.set(slot(p),(counts.get(slot(p))||0)+1);
  }
  return chosen;
}
function shortlist(groups,total,band,requested,already,excluded=new Set()){
  // Compare several complete sets before committing the first render.
  const pool=new Map(),prior=already.slice(),max=Math.min(12,requested);
  const limit=slotLimit(already.length+requested);
  const distinct=r=>!excluded.has(r.key)&&already.every(x=>qualifies(estimate(r.parts,x.parts,band),band));
  let anchor;
  for(let seed=0;seed<Math.min(12,Math.max(already.length?10:0,max*2+2));seed++){
    const top=schedules(groups,total,band,'approved',seed,prior,limit).filter(r=>r.pass);
    if(!top.length){if(prior.length>already.length||seed>=2)break;continue}
    anchor??=top.find(distinct);
    // Keep variant exploration tied to already accepted edits, including restored deliveries.
    // A distinct continuation can sit well below the first 14 cosmetic variants.
    // Keep the strongest first cut. Score subsequent rows against the least
    // different member of this provisional batch, including prior deliveries.
    let novel,merit=-Infinity;
    for(const r of top){
      if(excluded.has(r.key))continue;
      if(!prior.length){novel=r;break}
      const deltas=prior.map(p=>estimate(p.parts,r.parts,band));
      if(!deltas.every(d=>qualifies(d,band)))continue;
      const score=r.value+(band.repeatPolicy?0:Math.min(...deltas.map(preference))*.15);
      const order=novel?budget.compare(band,r,novel):0;
      if(order<0||order===0&&score>merit){novel=r;merit=score}
    }
    if(novel){prior.push(novel);if(!pool.has(novel.key))pool.set(novel.key,novel)}
    for(const r of top.slice(0,14))if(!pool.has(r.key))pool.set(r.key,r);
    if(prior.length-already.length>=max)break;
  }
  // Hypothetical selections can exhaust the beam even when a different edit
  // still fits every delivered file. Restart against only the delivered rows.
  if(prior.length>already.length&&prior.length-already.length<max){
    for(let seed=1;seed<=8;seed++){
      const extra=schedules(groups,total,band,'approved',seed,already,limit).filter(r=>r.pass&&distinct(r));
      for(const r of extra.slice(0,14))if(!pool.has(r.key))pool.set(r.key,r);
    }
  }
  const rows=[...pool.values()].filter(distinct);
  const planned=prior.slice(already.length);
  if(planned.length>=max)return [...planned,...rows.filter(r=>!planned.some(p=>p.key===r.key))];
  const compatible=new Map(rows.map(r=>[r,new Map()]));
  for(const [i,a] of rows.entries()){
    for(const b of rows.slice(i+1)){
      const d=estimate(a.parts,b.parts,band);
      if(!qualifies(d,band))continue;
      const distance=band.repeatPolicy?0:preference(d);
      compatible.get(a).set(b,distance);compatible.get(b).set(a,distance);
    }
  }
  const rank=(a,b)=>compatible.get(b).size-compatible.get(a).size||b.value-a.value;
  rows.sort(rank);
  // Respect the same source/slot cap as final delivery when choosing the set.
  // Retain the unperturbed first choice on ties and always keep it as a fallback.
  const slots=new Map(rows.map(r=>[r,r.parts.filter(p=>band.repeatPolicy||!groups[p.i].replay).map(slot)]));
  const accepted=slotCounts(already);
  let best=planned;
  for(const first of new Set([anchor,...rows.slice(0,24)].filter(Boolean))){
    const set=[first];
    const used=new Map(accepted);
    const include=row=>{for(const key of slots.get(row))used.set(key,(used.get(key)||0)+1)};
    include(first);
    while(set.length<max){
      const possible=rows.filter(r=>set.every(s=>compatible.get(s).has(r))&&slots.get(r).every(key=>!(used.get(key)>=capFor(key,limit,band))));
      if(!possible.length)break;
      possible.sort((a,b)=>Math.min(...set.map(s=>compatible.get(s).get(b)))-Math.min(...set.map(s=>compatible.get(s).get(a)))||rank(a,b));
      set.push(possible[0]);include(possible[0]);
    }
    if(set.length>best.length)best=set;
    if(best.length===max)break;
  }
  const ranked=[...best,...rows.filter(r=>!best.some(p=>p.key===r.key))];
  // For equally productive sets, prefer leaving fewer original half-shots.
  if(best.length===1&&groups.some(g=>g.replay)){
    const partial=r=>r.parts.filter(p=>groups.some(g=>g.variant==='full'&&g.start<=p.start&&p.end<=g.end&&
      (g.start<p.start&&!r.parts.some(q=>q.end===p.start)||g.end>p.end&&!r.parts.some(q=>q.start===p.end)))).length;
    ranked.sort((a,b)=>budget.compare(band,a,b)||partial(a)-partial(b));
  }
  return ranked;
}
module.exports={draftRows,buildPlan,estimate,schedules,shortlist,recoverStyles,jointSelection,slotCounts,canUse,slot};
