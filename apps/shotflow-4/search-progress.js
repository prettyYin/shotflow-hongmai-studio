'use strict';
const {intervalGain}=require('./production-capacity');
const {depth}=require('./ph10-mode');
const {sourceDepth}=require('./review-recut');

// A cut must fit as a whole. Sum a maximum set of disjoint intervals;
// ignore semantic, reuse and pair constraints here so this stays an upper
// bound, never an approval or a promise that the target can be delivered.
function ceiling(groups,total,optionsFor){
  const windows=groups.filter(g=>!g.locked&&g.start>=0&&g.end<=total&&g.end>g.start&&
    (g.approved.length||optionsFor(g).length)).sort((a,b)=>a.end-b.end);
  const best=[0];
  for(const [i,w] of windows.entries()){
    let l=0,r=i;
    while(l<r){
      const mid=(l+r)>>>1;
      if(windows[mid].end<=w.start)l=mid+1;
      else r=mid;
    }
    best.push(Math.max(best[i],best[l]+w.end-w.start));
  }
  return best.at(-1);
}

function searchProgress(report,total,minimum,goal){
  const depthTarget=process.env.SHOTFLOW_V11==='1'?Math.min(10,Math.max(1,goal)):depth(goal);
  let high=0,idle=0;
  const phase=()=>idle<3?'ranked':idle<6?'fresh':'refill';
  function update(){
    report.idleRounds=idle;
    report.searchPhase=phase();
  }
  function measure(groups,optionsFor,verified){
    report.minimumFrames=minimum;
    report.ceilingFrames=ceiling(groups,total,optionsFor);
    report.insufficient=report.ceilingFrames<minimum;
    if(report.searchPhase==null)high=verified;
    update();
  }
  function advance(verified,delivered,newBackups=false){
    // Only new *usable* time or a delivered version resets the budget.
    // Re-approving a revoked cut cannot start an infinite loop.
    idle=delivered||verified>high||verified>=minimum&&newBackups?0:idle+1;
    high=Math.max(high,verified);
    update();
  }
  function reset(){idle=0;update()}
  function select(projection,covered,verified,limit){
    if(phase()==='refill'||limit<=0)return [];
    const batch=verified>=minimum&&goal>1;
    const route=projection.route>0&&!report.insufficient;
    const choices=[];
    for(const t of projection.queue){
      const {g,c}=t;
      const gain=intervalGain(g,covered);
      const newTime=gain>0&&!g.approved.length;
      const unlock=t.onPath&&(route||!report.insufficient&&projection.frames>verified);
      const alternate=batch&&sourceDepth(g)<depthTarget&&!g.approved.some(a=>a.interval.key===c.interval.key);
      if(!newTime&&!unlock&&!alternate)continue;
      if(idle>=3&&!unlock&&(g.assessedOrigins?.has(c.interval.key)||g.relocate?.has(c.key)))continue;
      choices.push({...t,gain,unlock});
    }
    choices.sort((a,b)=>Number(!!b.g.pin)-Number(!!a.g.pin)||Number(b.unlock)-Number(a.unlock)||b.gain-a.gain||b.rank-a.rank);
    return choices.slice(0,limit);
  }
  return {measure,advance,reset,select,phase};
}

function refillGaps(gaps,covered,failedCuts){
  // Caption timing/style failures need source-side repair, not more footage.
  return gaps.filter(g=>!failedCuts||failedCuts.some(r=>r.start<g.end&&r.end>g.start))
    .map(g=>({...g,gain:intervalGain({start:Math.round(g.start*30),end:Math.round(g.end*30)},covered)}))
    .filter(g=>g.gain>0&&!/^(原片字幕样式未通过复核|缺少准确的原句字幕时间|字幕样式)/.test(g.reason||''))
    .sort((a,b)=>b.gain-a.gain).map(({gain,...gap})=>gap);
}
module.exports={ceiling,searchProgress,refillGaps};
