'use strict';
const fs=require('node:fs/promises');
const {createHash}=require('node:crypto');
const {framework}=require('./public/replacement-budget');
const {choices}=require('./edit-choices');
const {inventory,revision}=require('./output-library');
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

// The browser supplies constraints, never scores, inferred durations or approvals.
function normalize(body){
  const {repeatPolicy,target}=framework(body.repeatPolicy,30);
  const count=Number(body.requestedOutputCount??body.count??10);
  if(!Number.isInteger(count)||count<1||count>10)throw Error('框架编排支持每批 1–10 条');
  Object.assign(body,{repeatPolicy,productionMode:'original',materialScope:'all',creatorSegments:true,
    requestedOutputCount:count,matchingStrategy:'adaptive',replacementBasis:'replaceable',
    replacementTargetPercent:target,previewPolicy:'joint',resolution:body.resolution==='1080'?'1080':'720'});
}
function inputs(body){
  normalize(body);
  const plan=body.variants?.[0]?.plan||body.plan||[];
  const selected=choices(body.manual||plan);
  const lockRows=[...(body.locks||plan).filter(x=>x.locked&&!x.pickMode),...selected.filter(x=>x.pickMode==='keep')];
  const locks=lockRows.map(({sourceRange:r})=>{
    if(!r||!Number.isFinite(r.start)||!Number.isFinite(r.end)||r.start<0||r.end<=r.start)throw Error('请检查锁定范围');
    return {locked:true,sourceRange:{start:r.start,end:r.end}};
  });
  const pins=selected.filter(x=>x.pickMode==='pin');
  return [...new Map(locks.map(x=>[JSON.stringify(x.sourceRange),x])).values(),...pins];
}
const categories=[
  ['hook',/开场|开头|反差|钩子/],['pain',/痛点|泪沟|黑眼圈|痘印|卡粉/],
  ['product',/包装|刷头|旋转出料|产品展示|取出|开箱|特写/],
  ['usage',/使用|点涂|涂抹|推开|上妆|拍匀|收手|拍开/],
  ['proof',/防水|防汗|持妆|测试|实验/],['result',/妆效|效果|前后|对比/],
  ['cta',/下单|转化|促单|购买|抢购/]
];
function indexAsset(a){
  const whole=a.creatorAudio?require('./whole-takes').kind(a):undefined;
  const signature=hash(['stock12',a.signature,a.group,a.tags,a.manualTags,a.description,a.segments,whole,a.usableStart,a.usableEnd,a.transcript,a.musicVerified,a.captions,a.silent]);
  if(a.frameworkIndex?.signature===signature)return a.frameworkIndex;
  const actions=(a.segments||[]).flatMap(seg=>[seg,...(seg.actions||[])].map(r=>actionText(r,seg)));
  const evidence=[a.group,a.description,...(a.tags||[]),...(a.manualTags||[]),...actions].join(' ');
  const labels=whole?[whole]:categories.filter(([,rule])=>rule.test(evidence)).map(([name])=>name);
  const segments=(a.segments||[]).map(s=>({start:s.start,end:s.end,complete:s.complete,
    speaking:s.speaking,overlay:s.overlay,action:s.action||s.stage}));
  const features=require('./adaptive-intent').features;
  return a.frameworkIndex={signature,labels,segments,whole,visual:Object.fromEntries([...new Set(actions)].map(t=>[t,features(t)]))};
}
function actionText(r,seg){
  return [r.action,r.area,r.tool,r.result,r.description||seg.description,seg.visibleProduct].filter(Boolean).join(' ');
}
const checkedSources=new Map();
async function inventoryKey(ctx){
  const info=await fs.stat(ctx.benchmark.path);
  if(ctx.localMode)ctx.referenceStamp=[info.size,info.mtimeMs,info.ctimeMs];
  if(ctx.benchmark.fileStamp&&ctx.benchmark.fileStamp!==info.size+':'+info.mtimeMs)
    throw Error('原片文件已变更，请重新导入以更新框架');
  if(!ctx.benchmark.fileStamp&&ctx.benchmark.sourceFingerprint){
    const sourceKey=hash([ctx.benchmark.path,info.dev,info.ino,info.size,info.mtimeMs,info.ctimeMs]);
    if(!checkedSources.has(sourceKey))put(checkedSources,sourceKey,await require('./recognition-service').fingerprint(ctx.benchmark.path));
    if(checkedSources.get(sourceKey)!==ctx.benchmark.sourceFingerprint)
      throw Error('原片内容已变更，请重新导入以更新框架');
  }
  await Promise.all(ctx.assets.filter(a=>a.enabled&&a.path).map(async a=>{
    const stat=await fs.stat(a.path).catch(()=>null);
    if(!stat||a.signature&&/^\d+:\d/.test(a.signature)&&stat.size+':'+stat.mtimeMs!==a.signature){
      a.enabled=false;a.offline=true;
    }else if(ctx.localMode)a.mediaStamp=[stat.size,stat.mtimeMs,stat.ctimeMs];
  }));
  const labels=ctx.assets.filter(a=>a.enabled).map(a=>{
    const idx=indexAsset(a);
    a.frameworkTags=idx.labels;
    const key=[a.id,idx.signature,a.source,a.path,a.manualTags,a.quality,a.wholeArchive,a.speech,a.indexError];
    if(ctx.localMode)key.push(a.mediaStamp,a.hasSubtitles,a.overlay,a.reviewHold);
    return key;
  });
  return hash([revision(ctx),ctx.benchmark.id,info.size,info.mtimeMs,ctx.benchmark.cutTimes,ctx.creatorMarks,
    ctx.timingReport,ctx.phCaptionEvidence,ctx.reviewHolds,ctx.cutDecisions,ctx.previousCuts,
    ctx.lessonDisputes,ctx.acceptedPilot?.id,ctx.chatCutByScene,inventory(ctx),labels]);
}
// Reuse inputs for scheduling, never bypass the actual footage checks.
const matches=new Map(),plans=new Map();
function put(map,key,value){
  if(map.size>=6&&!map.has(key))map.delete(map.keys().next().value);
  map.set(key,value);
}
function matching(ctx,fn){
  if(!ctx.frameworkMode||!ctx.inventoryKey)return fn(ctx);
  const key=hash([ctx.inventoryKey,ctx.productionScenes,ctx.sourceCatalog?.revision]);
  if(!matches.has(key)){
    const matched=fn(ctx);
    put(matches,key,structuredClone({matched,productionScenes:ctx.productionScenes,originalScenes:ctx.originalScenes}));
    return matched;
  }
  const {matched,...alignment}=structuredClone(matches.get(key));
  Object.assign(ctx,alignment);
  return matched;
}
function bind(body,ctx,validate=false){
  const ref=ctx.sourceCatalog;
  const id=hash(['framework-v1',ctx.inventoryKey,ref.revision,body.repeatPolicy,
    body.requestedOutputCount,body.resolution,ctx.allowedRanges.map(r=>r.id),inputs(body)]);
  if(validate&&body.planId&&body.planId!==id)throw Error('原片、选择、素材或设置已变化，请等待最新预估后再生成');
  body.planId=id;ctx.planId=id;
  ctx.preferredPlans=plans.get(id)||[];
  return id;
}
function remember(id,rows){
  if(id&&rows?.length)put(plans,id,rows.map(r=>r.key));
}
function shortage(ctx,band,count){
  const locked=ctx.sourceCatalog.lockedFrames||0;
  const missing=Math.max(band.lo,count>1?band.pairLo:0)+locked-band.totalFrames;
  if(missing>0)return (locked+band.lo>band.totalFrames?'锁定画面已超过原片重复度上限':'锁定画面已超过成片之间的重复度上限，最多先交付一条')+'，至少再解锁 '+(Math.ceil(missing*100/30)/100).toFixed(2)+' 秒';
  if(!ctx.sourceCatalog.pending){
    const possible=ctx.allowedRanges.reduce((n,r)=>n+r.end-r.start,0);
    if(possible>=band.lo&&count>1&&possible<band.pairLo)return '可选范围距离成片之间的差异要求还差 '+((band.pairLo-possible)/30).toFixed(2)+' 秒，先交付符合要求的一条';
    if(possible<band.lo)return '当前可选范围距离与原片的差异要求还差 '+((band.lo-possible)/30).toFixed(2)+' 秒，请查看框架中的锁定或待核对段落';
  }
}
// A take can fit several positions but it can fill only one. Count each
// source once, even if it has multiple filenames or multiple possible cuts.
// This upper bound may overestimate availability, never impose a lower cap.
function supplyBound(groups,total){
  const ordinary=[],kinds=new Map(),available=[];
  for(const g of groups){
    if(g.locked||g.sourceRejected)continue;
    const candidates=[...g.approved||[],...g.pending||[],...g.awaitingChoices||[],...g.history||[]];
    if(!candidates.length)continue;
    available.push(g);
    if(!g.creator){ordinary.push(g);continue}
    const key=g.creatorKind||'creator';
    if(!kinds.has(key))kinds.set(key,{sources:new Set(),ranges:new Map()});
    const {sources,ranges}=kinds.get(key);
    for(const c of candidates)sources.add(c.interval?.key||c.asset?.id||c);
    ranges.set(g.start+'-'+g.end,g.end-g.start);
  }
  const {windowFrames}=require('./production-capacity');
  const ordinaryFrames=windowFrames(ordinary,total);
  let upper=ordinaryFrames;
  const takes=[];
  for(const [kind,{sources,ranges}] of kinds){
    const lengths=[...ranges.values()].sort((a,b)=>b-a);
    upper+=lengths.slice(0,sources.size).reduce((n,len)=>n+len,0);
    takes.push({kind,sources:sources.size,positions:lengths.length});
  }
  return {frames:Math.min(upper,windowFrames(available,total)),ordinaryFrames,takes};
}
function gapMessage(supply,lo){
  if(supply.frames>=lo)return;
  const scarce=supply.takes.find(t=>t.sources<t.positions);
  const label=scarce&&(require('./whole-takes').labels[scarce.kind]||'整段');
  return (scarce?label+'有 '+scarce.positions+' 个位置，共用 '+scarce.sources+' 份素材。':'')+
    '现有可复核画面最多 '+(supply.frames/30).toFixed(2)+' 秒，距离原片差异要求至少还差 '+
    ((lo-supply.frames)/30).toFixed(2)+' 秒，请查看框架中的缺口';
}
module.exports={normalize,inputs,indexAsset,actionText,inventoryKey,matching,bind,remember,shortage,supplyBound,gapMessage};
