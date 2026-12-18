'use strict';
const storyboard=require('./storyboard');
const {lockedSource}=require('./public/original-locks');
const {matchCreatorAudio}=require('./creator-audio');
const {POLICY,qualifies}=require('./picture-review');
const budget=require('./public/replacement-budget');
const fps=30, frame=s=>Math.round(s*fps);
const {cutFrames,besideCut,keepOriginalShot,sourceInterval,repeatsSource}=storyboard;
const {required}=require('./action-evidence');

function groupsFor(plan,context){
  const {assets,benchmark}=context;
  const lookup=new Map(assets.filter(a=>a.enabled).map(a=>[a.id,a]));
  const cuts=cutFrames(benchmark.cutTimes,benchmark.duration);
  const creators=process.env.SHOTFLOW_V11==='1'?[]:assets.filter(a=>a.enabled&&a.creatorAudio);
  const source=creators.length?matchCreatorAudio(plan,creators):plan;
  const groups=[];
  for(const shot of source){
    const start=frame(shot.sourceRange.start),end=frame(shot.sourceRange.end);
    let group=groups.at(-1);
    if(!group||group.end!==start||(!shot.joinsPrevious&&!besideCut(cuts,start))){
      group={start,end,shots:[],choices:[],approved:[]};groups.push(group);
    }
    group.end=end;group.shots.push(shot);
    if(shot.locked||lockedSource(shot,context.originalLocks||[]))group.locked=true;
  }
  for(const group of groups){
    const {shots,start,end}=group,first=shots[0];
    group.length=end-start;
    group.script=shots.map(s=>({text:s.text,visual:s.visualIntent||s.visualDescription||'',stage:s.stage}));
    group.needs=required(group.script);
    group.brief=group.script.map(x=>x.visual||x.text).join(' / ');
    if(group.locked||group.length<=7)continue;
    // A different speaker cannot substantiate a first-person age claim.
    const sentence=shots.map(s=>s.text||'').join('').normalize('NFKC').replace(/[\s，、]/g,'');
    if(/我(?:本人)?(?:今年|今天|现在|已经|都|快|才|刚满|马上就){0,3}[0-9一二三四五六七八九十百零两]{1,4}(?:周|多)?岁/.test(sentence)){
      group.reason='本人年龄自述，保留原出镜人、原声和字幕';
      continue;
    }
    const featured=lookup.get(first.assetId)?.creatorAudio;
    if(!featured&&shots.some(s=>!s.captionTiming?.cues?.some(c=>!c.estimated&&c.text?.trim()))){
      group.reason='缺少准确的原句字幕时间';continue;
    }
    const options=featured?[{id:first.assetId,sourceStart:0,sourceEnd:first.sourceEnd,provider:'creator-audio',automaticEligible:true,score:100}]:first.candidates||[];
    const candidates=new Map();
    for(const c of options){
      const asset=lookup.get(c.id);
      if(!asset||(!c.automaticEligible&&!c.recoveryEligible))continue;
      if(asset.path===benchmark.path||/^镜策-(原版换画面|检查预览)/.test(asset.source?.name||'')||/^镜策-(原版换画面|检查预览)/.test(asset.name))continue;
      if(shots.slice(1).some(s=>!s.candidates?.some(o=>o.id===c.id&&(o.automaticEligible||o.recoveryEligible)&&o.sourceStart===c.sourceStart&&o.sourceEnd===c.sourceEnd)))continue;
      const min=Math.ceil(30*c.sourceStart-1e-5),max=Math.floor(30*Math.min(asset.duration,c.sourceEnd,asset.usableEnd||asset.duration)+1e-5)-group.length;
      if(min>max||(!featured&&!asset.segments?.some(r=>r.overlay===false&&r.start<=min/30+.0001&&r.end>=(max+group.length)/30-.0001)))continue;
      const times=c.evidenceTimes?.filter(Number.isFinite)||[];
      let pos=min;
      if(times.length>=3){
        const low=Math.max(min,frame(Math.max(...times))-group.length+1),high=Math.min(max,frame(Math.min(...times)));
        if(low>high)continue;
        pos=Math.round((low+high)/2);
      }
      const key=asset.id+'@'+pos;
      if(candidates.has(key))continue;
      const interval=sourceInterval({assetId:asset.id,asset,sourceStart:pos/30,sourceRange:{start:start/30,end:end/30}});
      const choice={key,asset,pos,min,max,interval,provider:c.provider,evidenceTimes:c.evidenceTimes,
        recovery:!c.automaticEligible,score:c.score||0};
      candidates.set(key,choice);
    }
    const origins=new Set();
    const sorted=[...candidates.values()].sort((a,b)=>Number(a.recovery)-Number(b.recovery)||b.score-a.score);
    const later=[];
    for(const option of sorted){
      if(origins.has(option.interval.key))later.push(option);
      else{group.choices.push(option);origins.add(option.interval.key)}
    }
    group.choices.push(...later);
  }
  return groups;
}
function move(choice,pos){
  const interval=choice.interval,delta=(pos-choice.pos)/30;
  return {...choice,pos,key:choice.asset.id+'@'+pos,interval:{...interval,start:interval.start+delta,end:interval.end+delta}};
}
function materialize(groups,picks){
  return groups.flatMap((g,i)=>g.shots.map(({candidates,...shot})=>{
    const opt=picks[i];
    if(!opt)return {...keepOriginalShot(shot,Boolean(g.locked)),matchReason:g.locked?'已锁原画':g.reason||'本组保留原画',actionGroup:g.start};
    return {...shot,actionGroup:g.start,assetId:opt.asset.id,sourceStart:(opt.pos+frame(shot.sourceRange.start)-g.start)/fps,
      sourceEnd:(opt.max+g.length)/fps,keepOriginal:false,matchConfirmed:true,needsReview:false,
      score:opt.score,candidateProvider:opt.provider,evidenceTimes:opt.evidenceTimes,actionEvidence:opt.evidence,
      matchReason:opt.evidence?.result||opt.asset.description||'候选待复核'};
  }));
}
function timeline(groups,picks,benchmark,total){
  const list=[];let cursor=0;
  const keep=end=>{if(cursor<end)list.push({start:cursor,end,replaced:false,file:benchmark.path,sourceStart:cursor})};
  for(const [i,g] of groups.entries()){
    const o=picks[i];if(!o)continue;
    keep(g.start);
    list.push({start:g.start,end:g.end,group:g.action??g.start,replaced:true,file:o.asset.path,sourceStart:o.pos,
      origin:o.interval.key,originStart:frame(o.interval.start),
      ...(o.asset.creatorAudio?{wholeTake:true}:{}),
      ...(o.asset.micro&&!o.asset.path?{pendingMedia:{file:o.asset.micro.source.path,
        sourceStart:o.asset.micro.min,mediaFrames:o.asset.micro.frames}}:{}),
      ...(o.asset.creatorAudio||o.asset.micro?{originFrames:frame(o.interval.end-o.interval.start)}:{})});
    cursor=g.end;
  }
  keep(total);return list;
}
function visualScore(option,g){
  const [product,action,image,join]=option.evidence?.ratings||[option.score,option.score,option.asset.quality||75,option.score];
  const fit=g.length/(option.max-option.min+g.length);
  return product*.25+action*.30+image*.15+join*.10+10*fit+10/(1+(option.asset.used||0));
}
function limits(total,band){
  if(band.basis==='replaceable'){
    if(total!==band.totalFrames)throw Error('原片时长已变化，请重新预估');
    return {lo:band.lo,hi:band.wholeHi,goal:band.goal};
  }
  return {lo:Math.ceil(total*band.lower/100-1e-7),hi:Math.floor(total*band.upper/100+1e-7),goal:Math.round(total*band.target/100)};
}
function sameFootage(a,b){
  if(!a||!b)return a===b;
  return a.key===b.key||repeatsSource(a.interval,new Map([[b.interval.key,[b.interval]]]));
}
function estimates(groups,a,b,band){
  if(band?.repeatPolicy){
    const parts=picks=>picks.flatMap((c,i)=>c?[{c,id:groups[i].action??groups[i].start,start:groups[i].start,end:groups[i].end}]:[]);
    return require('./framework-repeat').estimateParts(parts(a),parts(b));
  }
  const diff={frames:0,actions:0,shifted:0};
  for(let i=0;i<groups.length;i++){
    if(sameFootage(a[i],b[i]))continue;
    diff.frames+=groups[i].length;diff.actions++;
    if(!a[i]||!b[i])diff.shifted++;
  }
  return diff;
}
function signature(picks){return picks.map(o=>o?.key||'-').join('|')}

// Retain competing paths of similar duration. No forced replacement or Cartesian expansion.
function search(groups,total,band,previous=[],field='approved',round=0){
  const {lo,hi,goal}=limits(total,band);
  const active=groups.map((g,i)=>({g,i,list:g[field]})).filter(x=>x.list.length&&!(band.repeatPolicy&&x.g.locked));
  const totalAvailable=active.reduce((s,{g})=>s+g.length,0);
  const width=Math.max(100,Math.min(1100,Math.floor(42000/Math.max(1,active.length))));
  let remaining=totalAvailable;
  let beam=[{picks:Array(groups.length).fill(null),frames:0,score:0,used:new Map(),end:-1000}];
  for(const {g,i,list} of active){
    remaining-=g.length;
    const options=list.slice().sort((a,b)=>visualScore(b,g)-visualScore(a,g)).slice(0,band.repeatPolicy?Math.max(10,previous.length+1):8);
    const next=[],freq=new Map();
    for(const v of previous){const c=v[i];if(c)freq.set(c.key,(freq.get(c.key)||0)+1)}
    const usedCount=[...freq.values()].reduce((n,v)=>n+v,0);
    for(const state of beam)for(const [j,opt] of [null,...options].entries()){
      let frames=state.frames,score=state.score,used=state.used,end=state.end,picks=state.picks;
      if(opt){
        if(frames+g.length>hi||g.start-end>0&&g.start-end<=7||total-g.end>0&&total-g.end<=7||g.start>0&&g.start<=7)continue;
        if(repeatsSource(opt.interval,used))continue;
        if(opt.conflicts?.some(k=>state.picks.some(p=>p?.uid===k)))continue;
        used=new Map(used);used.set(opt.interval.key,[...used.get(opt.interval.key)||[],opt.interval]);
        picks=state.picks.slice();picks[i]=opt;frames+=g.length;end=g.end;
        const divisor=Math.max(1,previous.length);
        const variation=round?Math.sin((i+1)*23.57+(round+1)*3.19+j*7.21)*16:0;
        score+=g.length*(visualScore(opt,g)-28*usedCount/divisor-22*(freq.get(opt.key)||0)/divisor+variation);
      }
      const reach=Math.min(goal,frames+remaining),target=Math.min(goal,totalAvailable);
      const rank=band.repeatPolicy&&frames>goal?score*goal/frames:
        band.basis==='replaceable'&&frames>goal?budget.rank(score,frames,goal):
        score+(reach-frames)*80-220*Math.abs(reach-target);
      next.push({frames,score,used,picks,end,rank});
    }
    next.sort((a,b)=>b.rank-a.rank);
    const diversity=new Map();beam=[];
    for(const state of next){
      const count=diversity.get(state.frames)||0;
      if(count>=Math.max(8,Math.ceil(width/35)))continue;
      diversity.set(state.frames,count+1);beam.push(state);if(beam.length>=width)break;
    }
  }
  const ranked=[];
  for(const row of beam){
    const pass=band.basis==='replaceable'?budget.accepts(band,row.frames,groups.filter((g,i)=>row.picks[i])):row.frames>=lo&&row.frames<=hi;
    if(previous.length&&!pass)continue;
    let min=Infinity,ok=true;
    for(const other of previous){
      const diff=estimates(groups,row.picks,other,band);
      if(!qualifies(diff,band)){ok=false;break}
      min=Math.min(min,diff.frames);
    }
    if(!ok)continue;
    const value=(pass?10000:0)+(pass&&band.target!==100?0:row.frames*5)+row.score/Math.max(row.frames,1)
      -(band.repeatPolicy&&pass?0:Math.abs(row.frames-goal)*.035)+(band.repeatPolicy?0:Math.min(POLICY.planningSeconds*fps,min)*.08);
    ranked.push({...row,pass,value});
  }
  return ranked.sort((a,b)=>budget.compare(band,a,b)||b.value-a.value);
}
// Project a strict edit using local metadata. Never add these choices to
// approved or pass the projected timeline to the renderer.
function reviewRoute(groups,total,band,previous,attempted,depth){
  const proposed=groups.map(g=>{
    const projected=g.approved.slice(0,8);
    if(!g.locked&&!g.deferred&&g.approved.length<depth){
      const sources=new Set(projected.map(c=>c.interval.key));
      for(const c of g.pending){
        if(projected.length>=8)break;
        if(sources.has(c.interval.key)||g.tried?.has(c.asset.id+'@'+c.pos))continue;
        sources.add(c.interval.key);
        projected.push(c);
      }
    }
    return {...g,projected};
  });
  const rows=search(proposed,total,band,previous,'projected');
  let best;
  for(const row of rows){
    if(!row.pass||attempted.has(signature(row.picks)))continue;
    const needed=[];
    row.picks.forEach((c,i)=>{
      const g=groups[i];
      if(c&&!g.approved.includes(c))needed.push({g,c});
    });
    if(!needed.length)continue;
    // Preserve the timing preference of the final planner. For equivalent
    // durations, prefer the route with fewer unverified choices.
    if(best&&budget.compare(band,best.row,row)<0)break;
    if(!best||needed.length<best.needed.length)best={needed,row};
    if(needed.length===1)break;
  }
  return best?.needed||[];
}
function draft(groups,total,band,count){
  const rows=[];
  for(let i=0;i<Math.min(count,12);i++){
    const [row]=search(groups,total,band,rows,'choices',i);
    if(!row)break;
    rows.push(row.picks);if(!row.pass)break;
  }
  return rows.map(picks=>materialize(groups,picks));
}
module.exports={groupsFor,materialize,move,search,reviewRoute,estimates,timeline,draft,signature,limits};
