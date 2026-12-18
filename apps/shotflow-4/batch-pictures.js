'use strict';

const planner=require('./adaptive-planner');
const {timeline}=require('./joint-planner');
const {comparisonLine,fromRow}=require('./creator-clock');
const {conflict}=require('./action-boundaries');
const {qualifies}=require('./picture-review');
const {slotLimit}=require('./ph10-mode');

// Schedules use origin IDs to prune impossible pairs. Different IDs may
// still show the same picture. Use the same decoded samples as production
// to choose a mutually compatible starting set before the first render.
async function pack({groups,rows,approved,goal,total,benchmark,story,pictures,band,attempted}){
  const prior=approved.map(a=>a.row),cap=slotLimit(goal);
  const left=Math.min(goal-prior.length,10);
  const pool=rows.filter(row=>row.pass&&!conflict(story,row.parts));
  if(left>1&&band&&pool.length<60){
    const keys=new Set(pool.map(r=>r.key));
    // Lower ranked time layouts are often more useful than a different
    // file at a popular product shot. Pull them back into the picture test.
    for(const row of planner.schedules(groups,total,band,'approved',0,prior,cap)){
      if(!row.pass||keys.has(row.key)||attempted?.has(row.key)||conflict(story,row.parts))continue;
      keys.add(row.key);pool.push(row);
      if(pool.length>=60)break;
    }
  }
  const stats={compared:0,tooSimilar:0,unreadable:0};
  if(left<1||!pool.length)return {picks:[],stats};
  const lines=new Map(approved.map(a=>[a.row,a.line]));
  const line=r=>{
    if(!lines.has(r))lines.set(r,comparisonLine(timeline(groups,r.picks,benchmark,total),fromRow(r.parts),undefined,band));
    return lines.get(r);
  };
  const pairs=new Map(),originals=new Map();
  const reference=[{start:0,end:total,file:benchmark.path,sourceStart:0,replaced:false}];
  async function passesOriginal(row){
    if(!band?.repeatPolicy)return true;
    if(originals.has(row))return originals.get(row);
    stats.originalCompared=(stats.originalCompared||0)+1;
    let ok=false;
    try{
      const d=await pictures.detail(reference,line(row),band);
      ok=qualifies(d,band,'original');
      if(!ok)stats.originalRejected=(stats.originalRejected||0)+1;
    }catch{stats.unreadable++}
    originals.set(row,ok);
    return ok;
  }
  const plausible=(a,b)=>qualifies(planner.estimate(a.parts,b.parts,band),band);
  async function compatible(a,b){
    if(!plausible(a,b))return false;
    if(pairs.get(a)?.has(b))return pairs.get(a).get(b);
    if(stats.compared>=180)return false;
    stats.compared++;
    let ok=false;
    try{
      ok=qualifies(await pictures.detail(line(a),line(b),band),band);
      if(!ok)stats.tooSimilar++;
    }catch{stats.unreadable++}
    if(!pairs.has(a))pairs.set(a,new Map());
    if(!pairs.has(b))pairs.set(b,new Map());
    pairs.get(a).set(b,ok);pairs.get(b).set(a,ok);
    return ok;
  }
  // Test alternative first choices when a strong first film crowds out
  // the rest. Bound the work even if the batch contains hundreds of slots.
  let picks=[];
  for(let i=0;i<Math.min(2,pool.length)&&picks.length<left;i++){
    const trial=[];
    for(const row of [pool[i],...pool.slice(0,60)]){
      if(trial.includes(row))continue;
      const used=prior.concat(trial);
      if(!planner.canUse(groups,row,planner.slotCounts(used),cap,band)||!await passesOriginal(row))continue;
      let ok=true;
      for(const a of used)if(!await compatible(a,row)){ok=false;break}
      if(ok)trial.push(row);
      if(trial.length>=left)break;
    }
    if(trial.length>picks.length)picks=trial;
  }
  // A greedy prefix can miss a larger compatible set. Branch on the most
  // connected edits first. Exclude known failures before decoding more frames.
  if(picks.length<left&&pool.length>picks.length){
    const viable=pool.slice(0,60).filter(row=>originals.get(row)!==false&&prior.every(p=>plausible(p,row)&&pairs.get(p)?.get(row)!==false));
    const edges=new Map(viable.map(r=>[r,new Set()]));
    for(const [i,a] of viable.entries())for(const b of viable.slice(i+1)){
      if(pairs.get(a)?.get(b)!==false&&plausible(a,b)){
        edges.get(a).add(b);edges.get(b).add(a);
      }
    }
    let budget=2400;
    async function extend(trial,options){
      const used=prior.concat(trial),counts=planner.slotCounts(used);
      for(const [i,r] of options.entries()){
        if(--budget<0||picks.length>=left||trial.length+options.length-i<=picks.length)return;
        if(!planner.canUse(groups,r,counts,cap,band)||!await passesOriginal(r))continue;
        const next=options.slice(i+1).filter(x=>edges.get(r).has(x));
        if(trial.length+1+next.length<=picks.length)continue;
        let ok=true;
        for(const a of used)if(!await compatible(a,r)){
          edges.get(a)?.delete(r);edges.get(r).delete(a);ok=false;break;
        }
        if(!ok)continue;
        const set=trial.concat(r);
        if(set.length>picks.length)picks=set;
        if(picks.length<left)await extend(set,next);
      }
    }
    await extend([],viable.sort((a,b)=>edges.get(b).size-edges.get(a).size));
  }
  return {picks,stats};
}
module.exports={pack};
