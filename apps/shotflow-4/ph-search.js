'use strict';
const {schedules,estimate}=require('./adaptive-planner');
const {qualifies}=require('./picture-review');
const {options}=require('./review-priority');
const {sourceDepth}=require('./review-recut');
const {slotLimit}=require('./ph10-mode');
const {rule}=require('./ph-direction');
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const key=(g,c)=>[g.start,g.end,c.asset.id,c.pos].join(':');
function reject(reason=''){
  // Remove only explicit negative statements, never a clause that reports
  // actual obstruction or conflicting subtitles. Appeals still need new proof.
  reason=reason.replace(/(?:无|没有|未见|未出现|不存在)(?:其他|明显|任何)?(?:遮挡或冲突文字|冲突文字|口型错位|说话口型|口型冲突|字幕冲突|残字|动作截断|嘴含异物|水印|遮挡|跳切)(?:问题|风险)?(?=$|[，。、,；; ])/g,'')
    .replace(/未(?:进行|出现)说话口型动作|不遮挡(?:主体|画面|演示|操作)(?:区域)?/g,'');
  if(/产品(?:不一|错误|错|不符)|不同(?:商品|产品)|非同款|错接|换人|换脸|说话|嘴|身份|连续人物|对比失真|冲突|跳切|硬切|变形|残字|水印|遮挡|素材区间已退回|重复|口型|切断|部位错误|色号|穿插|出现人名|贴纸/.test(reason))return 'reject';
  if(/字幕样式|原句字幕|原片字幕/.test(reason))return 'caption';
  if(/出镜口播|正在口播|对镜口播|讲解|不同人物|换了人|口播人物|突然切换|连续动作出现断点|人名字样|栏目标题中出现/.test(reason))return 'reject';
  if(/起手|起始|开头|结尾|结束|收尾|一半|截断|缺失|不完整|未完成|动作起止|过程缺/.test(reason))return 'locate';
  if(/手势|工具|手法|演员|造型|衣服|服装|发型|构图|机位|背景|场景|角度|景别|表达方式|模特|人数|没有使用|粉扑|化妆刷|指腹|必须同框|无法同框|未同框|无法.{0,4}同框|手指拍开/.test(reason))return 'semantic';
  return 'reject';
}
function appeal(cut,record){
  const p=cut.intent;
  if(!p?.direction||p.independent||p.level==='strict'||p.checks?.length||p.color||p.tools?.length||
     p.kind==='compare'||cut.asset.creatorAudio||!record?.decision||reject(record.decision)!=='semantic')return;
  return {...cut,intent:{...p,independent:true}};
}
function resolveCached(cut,record){
  const second=appeal(cut,record);
  return second?{second,first:record.decision}:null;
}
function optionsFor(g){
  const pool=options(g).filter(c=>!g.phConsumed?.has(c.key));
  const rank=c=>(c.score||0)+(c.evidenceTimes?.length===3?9:0)-(g.assessedOrigins?.has(c.interval.key)?26:0)-
    (g.relocate?.has(c.key)?33:0)-(g.approved.some(a=>a.interval.key===c.interval.key)?48:0);
  pool.sort((a,b)=>rank(b)-rank(a));
  const seen=new Set(),first=[],extra=[];
  for(const c of pool){
    if(seen.has(c.interval.key))extra.push(c);
    else{first.push(c);seen.add(c.interval.key)}
  }
  return first.concat(extra);
}
// Solve whole-film combinations before slicing them into network waves. The
// projected field never shares approval arrays with the renderer.
function plan(groups,total,band,prior,goal,limit,{fresh=false,shortage=false,focusBatch=false,story,skip}={}){
  const queued=new Map(),others=[];
  const depth=Math.min(12,Math.max(5,goal+2));
  const fillFirst=process.env.SHOTFLOW_V11==='1'&&band.basis==='replaceable'&&!prior.length&&!shortage&&
    groups.some(g=>g.approved.length);
  const projected=groups.map(g=>{
    const opts=optionsFor(g);
    if(fresh){
      const used=c=>Number(g.assessedOrigins?.has(c.interval.key)||g.relocate?.has(c.key)||g.approved.some(a=>a.interval.key===c.interval.key));
      opts.sort((a,b)=>used(a)-used(b));
    }
    const ranked=opts.map((c,i)=>{
      const t={g,c,gain:g.length,rank:(c.score||0)+Math.min(32,g.length/6)+(g.priority||0)*5-
        (g.approved.length?32:0)-(g.assessedOrigins?.has(c.interval.key)?16:0)-i*.1};
      if(i===0)others.push(t);
      queued.set(c,t);return c;
    });
    return {...g,projected:g.approved.concat(ranked.slice(0,depth)),preferVerified:focusBatch||fillFirst};
  });
  if(!others.length||limit<1)return {queue:[],frames:0,route:0,possible:0};
  // No whole-film search can reach the band until new windows are found.
  if(shortage)return {queue:others.sort((a,b)=>Number(!!b.g.pin)-Number(!!a.g.pin)||b.gain-a.gain||b.rank-a.rank).slice(0,limit),frames:0,route:0,possible:queued.size};
  const rows=schedules(projected,total,band,'projected',0,prior,band.repeatPolicy?Infinity:slotLimit(goal));
  const reachable=r=>r.pass&&!skip?.(r)&&prior.every(x=>qualifies(estimate(x.parts,r.parts,band),band))&&
    (!story||!require('./action-boundaries').conflict(story,r.parts));
  const targetRows=rows.filter(reachable);
  // Existing approved cuts can dominate the beam. Try an unbiased layout
  // before buying reviews for alternatives at already covered positions.
  if(focusBatch&&prior.length&&!targetRows.some(row=>row.parts.some(p=>queued.has(p.c)))){
    const alternatives=projected.map(g=>({...g,preferVerified:false}));
    for(const seed of [1,2,3]){
      targetRows.push(...schedules(alternatives,total,band,'projected',seed,prior,band.repeatPolicy?Infinity:slotLimit(goal)).filter(reachable));
      if(targetRows.some(row=>row.parts.some(p=>queued.has(p.c))))break;
    }
  }
  const rankRow=r=>{
    const needed=r.parts.map(p=>queued.get(p.c)).filter(Boolean);
    return {r,needed,rank:(r.pass?10000:0)+r.value+needed.reduce((n,x)=>n+x.rank,0)/Math.max(1,needed.length)-needed.length*8};
  };
  const best=(targetRows.length?targetRows:rows.slice(0,48)).map(rankRow).filter(x=>x.needed.length)
    .sort((a,b)=>process.env.SHOTFLOW_V11==='1'&&targetRows.length?
      a.needed.length-b.needed.length||b.rank-a.rank:b.rank-a.rank)[0];
  const queue=[],seen=new Set(),pathItems=new Set(best?.needed);
  // A marginally useful review must participate in a compatible next cut.
  // Only queue the missing parts of that cut, then recompute with real results.
  if((focusBatch||fillFirst&&!targetRows.some(r=>r.parts.every(p=>!queued.has(p.c))))&&best&&targetRows.length){
    const route=best.needed.slice().sort((a,b)=>Number(!!b.g.pin)-Number(!!a.g.pin)||
      Number(!b.g.approved.length)-Number(!a.g.approved.length)||b.rank-a.rank);
    // A long shot can keep winning the ranking after repeated failures.
    // If another position alone completes this edit, try the least-tested
    // route next. Verify it with exactly the same planner and hard gates.
    const visits=t=>t.g.assessedOrigins?.size||0;
    if(fillFirst&&goal>1&&route.length===1&&visits(route[0])&&!route[0].g.pin){
      const backups=others.filter(t=>t.g!==route[0].g&&visits(t)<visits(route[0])&&!t.g.approved.length)
        .sort((a,b)=>visits(a)-visits(b)||b.rank-a.rank);
      for(const t of backups.slice(0,8)){
        const trial=groups.map(g=>({...g,projected:g===t.g?[t.c]:g.approved}));
        const next=schedules(trial,total,band,'projected',0,prior,band.repeatPolicy?Infinity:slotLimit(goal))
          .find(r=>r.parts.some(p=>p.c===t.c)&&reachable(r));
        if(next)return {queue:[{...t,onPath:true}],route:1,frames:next.frames,possible:queued.size,focused:true};
      }
    }
    return {queue:route.slice(0,limit).map(x=>({...x,onPath:true})),route:route.length,
      frames:best.r.frames,possible:queued.size,focused:true};
  }
  for(const item of [...best?.needed||[],...others.sort((a,b)=>b.rank-a.rank)]){
    if(seen.has(item.g))continue;
    seen.add(item.g);queue.push({...item,onPath:pathItems.has(item)});
    if(queue.length>=limit)break;
  }
  return {queue,frames:best?.r.frames||0,route:best?.r.pass&&targetRows.length?best.needed.length:0,possible:queued.size};
}
// A shortage of alternative *positions* is different from a shortage
// of videos. Only assert a forced layout for disjoint eligible intervals.
function fixedLayout(windows,minimum){
  const spans=windows.filter(w=>w.alternatives>0).sort((a,b)=>a.start-b.start);
  if(!(minimum>0)||!spans.length||spans.some((w,i)=>w.end<=w.start||i&&w.start<spans[i-1].end))return;
  const durations=spans.map(w=>w.end-w.start);
  const available=durations.reduce((n,d)=>n+d,0),slack=available-minimum;
  const shortest=Math.min(...durations);
  if(slack>=0&&shortest>slack)return {count:spans.length,available,minimum,shortest,slack};
}
function tracker(context,model,total,band,requested,chunk){
  const ledger=new Map(),seen=new Set(),success=new Set();
  const report={rule,requested,chunk,page:1,reviewed:0,reused:0,restoredCuts:0,relocated:0,semantic:0,caption:[],reasons:{reject:0,locate:0,caption:0,semantic:0},
    protectedEdges:[...context.phSpokenEdges||[]],retimed:context.phCaptionEvidence?.retimed||[],edges:context.phCaptionEvidence?.edges||[]};
  const fingerprint=crypto.createHash('sha256').update(JSON.stringify([rule,context.benchmark.sourceFingerprint,model,total,band,
    context.originalLocks,context.productionScenes?.map(s=>[s.start,s.end,s.text,s.locked]),context.assets?.map(a=>[a.id,a.signature,a.enabled])])).digest('hex');
  function receipt(g,c,record,source){
    const id=key(g,c);
    seen.add(id);
    if(record.deferred)return;
    const decision=record.decision||(!record.evidence?'缺少动作证据':null);
    const item={start:g.start,end:g.end,asset:c.asset.id,offset:c.pos,source,first:record.first,decision,action:decision?reject(decision):'approved',evidence:record.evidence};
    if(!ledger.has(id)&&source==='cache')report.reused++;
    ledger.set(id,item);
    if(!decision)success.add(id);
  }
  function refresh(groups){
    for(const g of groups)for(const c of g.choices)seen.add(key(g,c));
    const tally={reject:0,locate:0,caption:0,semantic:0};
    const repairable=new Set();
    const windowStats=[];
    for(const g of groups){
      const pending=optionsFor(g);
      if(reject(g.reason)==='caption'){tally.caption++;repairable.add(g.start+'-'+g.end)}
      windowStats.push({start:g.start,end:g.end,origins:new Set(g.choices.map(c=>c.interval.key)).size,
        alternatives:sourceDepth(g),pending:pending.length,reason:g.reason,kind:g.intent?.kind});
    }
    for(const v of ledger.values()){
      if(v.action!=='approved')tally[v.action]++;
      if(['semantic','locate'].includes(v.action))repairable.add(v.start+'-'+v.end);
    }
    report.reasons=tally;report.reviewed=ledger.size;report.actionPassed=success.size;
    report.candidates=seen.size;report.repairableWindows=repairable.size;
    report.remaining=windowStats.reduce((n,g)=>n+g.pending,0);
    report.windows=windowStats;
    report.fixedLayout=requested>1?fixedLayout(windowStats,require('./joint-planner').limits(total,band).lo):undefined;
  }
  async function checkpoint(){
    if(!context.phPixels?.root||!context.benchmark.sourceFingerprint)return;
    const folder=path.join(context.phPixels.root,'ph-search-103');
    const file=path.join(folder,fingerprint+'.json'),tmp=file+'.'+crypto.randomUUID();
    await fs.mkdir(folder,{recursive:true});
    await fs.writeFile(tmp,JSON.stringify({fingerprint,report,decisions:[...ledger.values()]}),{mode:0o600});
    await fs.rename(tmp,file);
  }
  return {report,receipt,refresh,checkpoint};
}
function depleted(stats,minimum){
  const gap=(Math.max(0,minimum-stats.verifiedFrames)/30).toFixed(2);
  return stats.previewFrames>=minimum?
    '检查版换画已达下限，未通过复核。其余可组合区间仍缺 '+gap+' 秒，当前可审核选区已用完':
    '可审核选区已用完，距替换下限还差 '+gap+' 秒';
}
function summary(report){
  const {rule,candidates,reviewed,reused,page,relocated,semantic,repairableWindows,remaining,stop}=report;
  const {minimumFrames,ceilingFrames,insufficient,idleRounds,searchPhase}=report;
  return {rule,minimumFrames,ceilingFrames,insufficient,idleRounds,searchPhase,fixedLayout:report.fixedLayout,candidates,reviewed,reused,page,relocated,semantic,repairableWindows,remaining,stop,restored:report.caption.length,aligned:report.edges?.length||0,
    restoredCuts:report.restoredCuts,collapsedCuts:report.collapsedCuts,focusedWaves:report.focusedWaves,actionPassed:report.actionPassed};
}
module.exports={depleted,fixedLayout,plan,tracker,optionsFor,reject,appeal,resolveCached,summary};
