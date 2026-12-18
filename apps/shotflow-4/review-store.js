'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {governor,frameReader}=require('./vision-runtime');
const vision=require('./library-vision');
const application=require('./application-review');
const voiceover=require('./voiceover-policy');
const hash=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
const legacyVersions=['9827ebd3c46864ac312ba588d8c139b8985b5b5543a696028beb0ef18ae3ae00','83c7e341c85cae142178c36d44d89941d55d7d21e3ffa56f1f3c04c9a07bb712','9ae7c494dff8d4eb6aa510a6300cb0c7155345ee262d1f053b4d370f8b6c070f'];
const version='action-v5.1';
function createStore({root,model,apiKey,readTimeline,run,ffmpeg,controller=governor(),readFrames=frameReader({readTimeline,run,ffmpeg})}){
  const folder=path.join(root,'action-review-cache');
  const requests=new Map();
  let files,holds;
  const cacheKey=(cut,policy)=>hash([policy,cut.benchmark.path,cut.benchmark.sourceFingerprint,
    cut.asset.micro?cut.asset.id:cut.asset.path,cut.asset.signature,cut.start,cut.end,cut.sourceStart,cut.script,cut.evidenceTimes]);
  const standardId=cut=>cacheKey(cut,cut.localOverlay?[require('./local-overlay').RULE,cut.localOverlay,model,cut.intent]:cut.intent?[cut.intent.checks?.includes('waterProof')?'water-trajectory-v2':'adaptive-v1',model,cut.intent]:version+':'+model);
  const id=cut=>cut.lessonRule?cacheKey(cut,[cut.lessonRule,standardId(cut)]):standardId(cut);
  async function cached(cut){
    if(!cut.asset.signature||!cut.benchmark.sourceFingerprint)return;
    holds??=require('./review-holds').load(root);
    const held=require('./review-holds').conflict(await holds,cut);
    if(held)return {decision:'素材区间已退回 · '+held.reason};
    files??=fs.readdir(folder).then(list=>new Set(list)).catch(()=>new Set());
    const index=await files;
    const keys=[id(cut),...(cut.lessonRule?[standardId(cut)]:[]),...(cut.intent?[]:legacyVersions).flatMap(v=>[cacheKey(cut,v+':'+model),cacheKey(cut,v)])];
    for(const [n,key] of keys.entries()){
      if(!index.has(key+'.json'))continue;
      try{
        const record=JSON.parse(await fs.readFile(path.join(folder,key+'.json'),'utf8'));
        if(record.voiceoverRule&&!voiceover.narrated(cut))continue;
        // A superseded mouth-only rejection goes back into the review queue.
        // Never turn it into proof of a complete action.
        if(record.decision&&voiceover.narrated(cut)&&voiceover.retryOld(record))return;
        if(record.decision===null){
          const fault=require('./public/delivery').cutFault({...record.evidence,
            reason:[record.evidence?.reason,record.evidence?.result].join('。')});
          if(fault)return {decision:'候选动作未通过完整性复核 · '+fault};
        }
        if(record.decision===null&&require('./public/delivery').auditConflict({
          ...record.evidence,passed:true,reason:[record.evidence?.reason,record.evidence?.result].join('。')
        }))continue;
        if(n&&cut.lessonRule&&record.decision&&application.misread(record.decision))return;
        if((!n||cut.lessonRule)&&record.decision===null&&record.evidence?.evidenceTimes?.length===3&&
          (!cut.localOverlay||record.evidence.localOverlay===cut.localOverlay))return record;
        if((!n||cut.lessonRule)&&record.decision&&(cut.intent?.direction===require('./ph-direction').rule||Date.now()-record.time<21600000)){
          // Old decisions counted even a fixed, unobstructive program title as
          // burned-in dialogue. Require a fresh full review once under the new rule.
          if(cut.intent?.color&&!record.colorPolicy&&record.decision.includes('缺少可核验的动作证据'))return;
          if(!record.titlePolicy&&/栏目|化妆小技巧|人名标识|旧标题/.test(record.decision))return;
          return record;
        }
        if(n&&!cut.lessonRule&&record.decision===null)return {...record,legacy:true};
      }catch{}
    }
  }
  // Seek an exact historical crop close to the proposed one. The old
  // verdict is never copied to a shifted cut, even for a one-frame shift.
  async function nearby(cut,min,max,exclude){
    if(!cut.asset.signature||!cut.benchmark.sourceFingerprint||!cut.intent?.wholeAction||
       cut.asset.micro||cut.asset.replay||cut.asset.creatorAudio||cut.localOverlay)return;
    files??=fs.readdir(folder).then(list=>new Set(list)).catch(()=>new Set());
    const index=await files;
    const center=Math.round(cut.sourceStart*30),length=Math.round((cut.end-cut.start)*30);
    for(let delta=1;delta<=7;delta++)for(const pos of [center-delta,center+delta]){
      if(pos<min||pos>max||exclude(pos)||cut.evidenceTimes?.some(t=>t*30<pos-1e-5||t*30>=pos+length))continue;
      const trial={...cut,sourceStart:pos/30};
      if(!index.has(id(trial)+'.json')&&(!cut.lessonRule||!index.has(standardId(trial)+'.json')))continue;
      const record=await cached(trial);
      if(record?.decision===null&&!record.legacy&&record.evidence.evidenceTimes.every((t,i,a)=>
        Number.isFinite(t)&&t*30>=pos-1e-5&&t*30<pos+length&&(!i||t>a[i-1])))return pos;
    }
  }
  async function review(cut){
    const key=id(cut),requestKey=key+(voiceover.narrated(cut)?':'+voiceover.rule:'');
    if(requests.has(requestKey))return requests.get(requestKey);
    const task=(async()=>{
      const saved=await cached(cut);
      if(saved&&!saved.legacy){controller.stats.cacheHits++;return saved}
      if(!apiKey||controller.paused)return {deferred:controller.paused||'未授权方舟复核'};
      try{
        let evidence;
        const decision=await controller.perform(()=>vision.reviewAction(cut,{apiKey,model,readFrames,strict:true,
          dense:!!cut.lessonRule||!!cut.localOverlay||!!cut.intent&&(cut.start<3||cut.intent.checks?.length>0||cut.intent.level==='strict'&&cut.end-cut.start>=3),onEvidence:value=>{evidence=value},
          inspect:async(file,start,duration)=>{
            const result=await run(ffmpeg,['-hide_banner','-threads','1','-filter_threads','1','-ss',start.toFixed(6),'-i',file,
              '-t',duration.toFixed(6),'-vf',"scale=256:-2,select='gt(scene,0.31)',showinfo",'-an','-f','null','-']);
            if(result.code!==0)throw Error('无法检查素材切点');
            return [...result.stderr.matchAll(/pts_time:([0-9.]+)/g)].some(m=>Number(m[1])>0&&Number(m[1])<duration-1e-5);
          }}));
        const record={decision,evidence,time:Date.now(),titlePolicy:1,...(cut.intent?.color?{colorPolicy:1}:{}),
          ...(voiceover.narrated(cut)?{voiceoverRule:voiceover.rule}:{})};
        if(cut.asset.signature&&cut.benchmark.sourceFingerprint){
          await fs.mkdir(folder,{recursive:true});
          const file=path.join(folder,key+'.json'),tmp=file+'.'+randomUUID();
          await fs.writeFile(tmp,JSON.stringify(record),{mode:0o600});await fs.rename(tmp,file);
          (await files).add(key+'.json');
        }
        return record;
      }catch(error){return {deferred:error.message}}
    })();
    requests.set(requestKey,task);
    const result=await task;
    if(result.deferred)requests.delete(requestKey);
    return result;
  }
  const indexed=new Map(),emptyLocations=new Set();
  const locationKey=(asset,min,max,product,detail)=>hash([version,'locate',model,asset.path,asset.signature,min,max,product,...detail?[detail]:[]]);
  async function located(asset,min,max,product,detail){
    if(!asset.signature)return [];
    const key=locationKey(asset,min,max,product,detail);
    files??=fs.readdir(folder).then(list=>new Set(list)).catch(()=>new Set());
    if(!(await files).has('index-'+key+'.json'))return [];
    const prior=await fs.readFile(path.join(folder,'index-'+key+'.json'),'utf8').then(JSON.parse).catch(()=>null);
    if(prior?.emptyRule&&prior.emptyRule===require('./ph-direction').rule&&Array.isArray(prior.actions)&&!prior.actions.length)
      emptyLocations.add(key);
    return Array.isArray(prior?.actions)?prior.actions:[];
  }
  async function locate(asset,min,max,product,detail){
    const key=locationKey(asset,min,max,product,detail);
    if(indexed.has(key))return indexed.get(key);
    const task=(async()=>{
      const file=path.join(folder,'index-'+key+'.json');
      const prior=await located(asset,min,max,product,detail);
      const ph=require('./ph10-mode').enabled&&product==='遮瑕液';
      if(prior.length||ph&&emptyLocations.has(key))return prior;
      if(!apiKey||controller.paused)return [];
      const clips=await controller.perform(()=>vision.analyzeAsset(asset,{apiKey,model,product,readFrames,
        precise:true,detail,ranges:[{start:min/30,end:max/30}]}));
      const actions=clips.flatMap(c=>c.actions||[]);
      const emptyRule=ph&&clips.length&&!actions.length&&clips.every(c=>Array.isArray(c.actions)&&!c.error&&!c.deferred)?
        require('./ph-direction').rule:undefined;
      if(asset.signature&&(actions.length||emptyRule)){
        await fs.mkdir(folder,{recursive:true});
        const tmp=file+'.'+randomUUID();
        await fs.writeFile(tmp,JSON.stringify({actions,emptyRule}),{mode:0o600});
        await fs.rename(tmp,file);
        (await files).add(path.basename(file));
      }
      return actions;
    })();
    indexed.set(key,task);
    try{return await task}catch(e){indexed.delete(key);throw e}
  }
  const classify=(scenes,product,cacheOnly)=>require('./adaptive-intent').classify(scenes,{root,apiKey,model,product,controller,cacheOnly});
  const continuity=require('./continuity').reviewer({root,model,apiKey,controller,readFrames,run,ffmpeg});
  const retime=require('./micro-retime').converter({root,run,ffmpeg,readTimeline});
  return {retime,continuity,cached,nearby,review,locate,located,controller,readFrames,model,classify};
}
module.exports={createStore};
