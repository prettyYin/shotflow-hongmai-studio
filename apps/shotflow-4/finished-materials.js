'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const libraryVision=require('./library-vision');
const {matchScenes,cutFrames,besideCut}=require('./storyboard');
const {lockedSource}=require('./public/original-locks');
const MAX_PARALLEL_IMPORTS=6;

const sameFile=(item,file)=>item.file?item.file===file:item.name===path.basename(file);
const windowKey=item=>JSON.stringify([item.file||item.name,item.start]);
const priorityAction=brief=>/刷头.{0,20}(软|回弹|按压)|海绵.{0,12}(软|回弹)|法令纹|鼻唇沟|喷水|水珠|防水防汗/.test(brief);

function retryInputs(files,previous,{autoRefill=false,archivedScenes=[]}={}){
  return files.flatMap(file=>{
    if(previous.failures.some(item=>sameFile(item,file)))return [{file}];
    // Old skipped-region records may have only a start. If the start itself
    // falls inside an archived appearance, rescanning the whole file can
    // never return this region. Keep it in history, out of ordinary intake.
    const archived=item=>autoRefill&&Number.isFinite(item.start)&&archivedScenes.some(r=>
      r.source===file&&item.start>=r.start&&item.start<r.end-.009);
    const starts=previous.skipped.filter(item=>sameFile(item,file)&&item.kind!=='protected'&&
      !['incomplete','whole','partial'].includes(item.kind)&&!archived(item)&&!(autoRefill&&isLocatable(item))).map(item=>item.start);
    if(starts.some(start=>!Number.isFinite(start)))return [{file}];
    if(starts.length)return [{file,starts}];
    const known=previous.sourceFiles?.includes(file)||[...previous.candidates,...previous.skipped].some(item=>sameFile(item,file));
    return known?[]:[{file}];
  });
}

const isLocatable=clip=>clip.kind==='region'&&clip.id&&clip.file&&clip.signature&&
  !clip.protectedOverlap&&Number.isFinite(clip.start)&&Number.isFinite(clip.end)&&clip.end>clip.start;

function intakeClips(result){
  return [...result.candidates,...(result.skipped||[]).filter(isLocatable).map(clip=>({...clip,kind:undefined,overlay:null}))];
}

// Source analysis uses the timeline of the long film. Convert exactly once at intake.
function localActions(clip,duration=clip.end-clip.start){
  const end=Math.min(clip.end-clip.start,duration);
  if(!Number.isFinite(end)||end<=0)return [];
  return (Array.isArray(clip.actions)?clip.actions:[]).flatMap(item=>{
    if(!item?.action||!Array.isArray(item.evidenceTimes)||item.evidenceTimes.length!==3||
       !item.evidenceTimes.every(Number.isFinite))return [];
    const times=item.evidenceTimes.map(t=>Number((t-clip.start).toFixed(6)));
    if(!times.every((t,i)=>t>=0&&t<end&&(!i||times[i-1]<t)))return [];
    const {start, end:stop, ...action}=item;
    // Keep actual child bounds when present. Never treat the evidence instants as cuts.
    const result={...action,evidenceTimes:times};
    if(Number.isFinite(start)&&Number.isFinite(stop)){
      result.start=Math.max(0,start-clip.start);
      result.end=Math.min(end,stop-clip.start);
      if(result.start>times[0]||result.end<=times[2])return [];
    }
    return [result];
  });
}

function reviewedSegment(clip,label=clip,duration=clip.end-clip.start){
  const actions=localActions(clip,duration);
  return {start:0,end:duration,description:label.description||clip.description,
    action:label.action||clip.action,stage:label.stage||clip.stage,overlay:false,
    ...Object.fromEntries(['complete','speaking','subject','visibleProduct','setting'].filter(k=>clip[k]!=null).map(k=>[k,clip[k]])),
    ...(label.matchIndex||clip.matchIndex?{matchIndex:label.matchIndex||clip.matchIndex}:{}),
    ...(actions.length?{actions}:{})};
}

function prioritizeClips(clips,{scenes=[],plan=[],gaps,requestedCount=1,benchmark,focusActions=false,readyIds}={}){
  const missing=new Set(plan.filter(shot=>!shot.locked&&(!shot.assetId||shot.keepOriginal)).map(shot=>shot.sceneId||shot.id));
  const locks=scenes.filter(scene=>scene.retainOriginal);
  const valid=scenes.filter(scene=>scene.id&&typeof scene.text==='string'&&scene.text.trim()&&scene.text.length<=1000&&
    Number.isFinite(scene.start)&&scene.start>=0&&Number.isFinite(scene.end)&&scene.end>scene.start)
    .sort((a,b)=>a.start-b.start);
  const cuts=cutFrames(benchmark?.cutTimes,benchmark?.duration);
  const groups=[];
  for(const scene of valid){
    const previous=groups.at(-1)?.at(-1);
    const start=Math.round(scene.start*30);
    if(previous&&Math.round(previous.end*30)===start&&(scene.contentJoin||besideCut(cuts,start)))groups.at(-1).push(scene);
    else groups.push([scene]);
  }
  const targets=groups.flatMap(group=>{
    const start=group[0].start,end=group.at(-1).end;
    if(lockedSource({sourceRange:{start,end}},locks))return [];
    const overlaps=(gaps||[]).filter(gap=>Math.min(gap.end,end)-Math.max(gap.start,start)>.05);
    const need=overlaps.find(gap=>!/(字幕样式|逐句字幕|切断原片|贴近本次替换目标)/.test(gap.reason));
    if(!need&&(gaps||!group.some(scene=>missing.has(scene.id))))return [];
    return [{group,start,end,reason:need?.reason||'规划缺少替换素材',reviewed:Boolean(need)}];
  });
  const assets=clips.map(clip=>({id:clip.id,name:clip.action,description:clip.description,
    enabled:true,duration:clip.end-clip.start,
    segments:[reviewedSegment(clip)]}));
  const candidates=targets.length&&assets.length?matchScenes(targets.flatMap(({group})=>group),assets,
    {original:true,automatic:true,useOriginalTiming:true,rebuildSubtitles:true}):[];
  const sceneOptions=new Map(candidates.map(shot=>[shot.sceneId,new Map(shot.candidates
    .filter(c=>c.eligible&&c.automaticEligible).map(c=>[c.id,c]))]));
  const byId=new Map(clips.map(clip=>[clip.id,clip]));
  const queues=targets.map(({group,start,end,reason,reviewed})=>({start,end,
    brief:[...new Set(group.map(scene=>scene.visualIntent||scene.visualDescription||scene.text))].join(' / '),reason,reviewed,
    clips:[...sceneOptions.get(group[0].id)?.values()||[]].filter(c=>
      c.sourceEnd-c.sourceStart>=(Math.round(end*30)-Math.round(start*30))/30-.0001&&
      group.every(scene=>sceneOptions.get(scene.id)?.has(c.id)))
      .map(c=>({clip:byId.get(c.id),score:c.score}))
      .sort((a,b)=>(readyIds?Number(readyIds.has(b.clip.id))-Number(readyIds.has(a.clip.id)):0)||
        b.score-a.score||Number(a.clip.overlay!==false)-Number(b.clip.overlay!==false))
      .map(({clip})=>clip)}))
    .sort((a,b)=>Number(b.reviewed)-Number(a.reviewed)||(focusActions?Number(priorityAction(b.brief))-Number(priorityAction(a.brief)):0)||
      (b.end-b.start)-(a.end-a.start));
  const selected=new Map(), sources=new Set();
  const ranked=queues.map(queue=>({...queue,remaining:[...queue.clips]}));
  const perGap=Math.max(1,Math.min(require('./ph10-mode').enabled?10:5,Number(requestedCount)||1));
  for(let round=0;round<perGap;round++){
    for(const queue of ranked){
      const index=queue.remaining.findIndex(clip=>!selected.has(clip.id)&&!sources.has(clip.file||clip.name));
      const available=index<0?queue.remaining.findIndex(clip=>!selected.has(clip.id)):index;
      if(available<0)continue;
      const [clip]=queue.remaining.splice(available,1);
      sources.add(clip.file||clip.name);
      selected.set(clip.id,clip);
    }
  }
  const matched=[...selected.values()];
  const remaining=clips.filter(clip=>!selected.has(clip.id))
    .sort((a,b)=>Number(a.overlay!==false)-Number(b.overlay!==false));
  return {ordered:[...matched,...remaining],matched,gaps:queues.map(({clips,...gap})=>({...gap,
    candidateCount:clips.length,sourceCount:new Set(clips.map(clip=>clip.file||clip.name)).size}))};
}

async function analyze(files,context,deps){
  // An automatic recovery may only read matching, versioned source records.
  // Manual library analysis can still index new or changed long videos.
  if(deps.autoRefill&&process.env.SHOTFLOW_V11==='1')deps={...deps,sourceHitsOnly:true,apiKey:undefined};
  const previous=deps.previous;
  const inputs=previous?retryInputs(files,previous,deps):files.map(file=>({file}));
  const candidates=new Map((previous?.candidates||[]).map(c=>[c.id,c]));
  const skipped=new Map((previous?.skipped||[]).map(c=>[windowKey(c),c]));
  const failures=[...(previous?.failures||[])];
  const sourceFiles=new Set(previous?.sourceFiles||files.filter(file=>previous&&
    [...previous.candidates,...previous.skipped].some(item=>sameFile(item,file))));
  let completedFiles=previous?.completedFiles??0;
  let attempted=0;
  let unavailable=0;
  for(const [index,{file,starts}] of inputs.entries()){
    attempted++;
    const name=path.basename(file);
    const title=deps.sourceHitsOnly?'查找已拆解成片缓存':`${previous?'补跑成片':'拆解成片'} ${index+1}/${inputs.length}`;
    await deps.report(index/inputs.length*97,`${title} · ${name}`);
    const oldFailure=failures.findIndex(item=>sameFile(item,file));
    try{
      const [meta,stat]=await Promise.all([deps.sourceHitsOnly?null:deps.probe(file),fs.stat(file)]);
      if(!deps.sourceHitsOnly&&(!meta.width||!meta.duration))throw Error('无法读取成片');
      const signature=`${stat.size}:${stat.mtimeMs}`;
      const record=await require('./ph-source-cache').cachedSource(file,signature,
        {...deps,workspaceId:context.workspaceId,starts},async()=>{
      const missing=[],rejected=[];
      const clips=await libraryVision.analyzeAsset({path:file,duration:meta.duration},{
        ...deps,product:context.workspaceName,finished:true,starts,
        groupController:deps.controller,
        onGroup:(done,total)=>deps.report((index+done/total)/inputs.length*97,`${title} · 已核对 ${done}/${total} 个区间 · ${name}`),
        onMissing:ranges=>missing.push(...ranges),onRejected:range=>rejected.push(range),
      });
      return {clips,missing,rejected};
      });
      if(!record){attempted--;continue}
      const {clips,missing,rejected}=record;
      unavailable=0;
      if(oldFailure!==-1)failures.splice(oldFailure,1);
      if(!sourceFiles.has(file)||oldFailure!==-1)completedFiles++;
      sourceFiles.add(file);
      for(const range of missing){
        const item={file,name,...range,kind:'missing',reason:'方舟分组补跑后仍缺少本段识别结果'};
        skipped.delete(windowKey({name,start:range.start}));
        skipped.set(windowKey(item),item);
      }
      for(const range of rejected){
        skipped.delete(windowKey({name,start:range.start}));
        const item={file,name,...range,kind:'incomplete',reason:'未识别到完整可见动作'};
        skipped.set(windowKey(item),item);
      }
      const grouped=require('./whole-takes').archiveGroups(clips.map(clip=>({...clip,file,signature,name})));
      for(const clip of [...grouped.finished,...grouped.partial]){
        const id=createHash('sha256').update(JSON.stringify([file,signature,clip.start,clip.end])).digest('hex').slice(0,24);
        for(const [k,x] of candidates)if(x.file===file&&x.start<clip.end&&x.end>clip.start)candidates.delete(k);
        for(const [k,x] of skipped)if(x.file===file&&x.start>=clip.start&&x.start<clip.end)skipped.delete(k);
        skipped.set(windowKey(clip),{...clip,id,reason:clip.reason||'完整段落，保留原声、字幕与 BGM'});
      }
      for(const clip of grouped.ordinary){
        const key=windowKey({file,start:clip.start}),legacy=windowKey({name,start:clip.start});
        const id=createHash('sha256').update(JSON.stringify([file,signature,clip.start,clip.end])).digest('hex').slice(0,24);
        skipped.delete(legacy);
        if(clip.protectedOverlap||clip.overlay===null){
          const item={...clip,id,file,name,signature,kind:clip.protectedOverlap?'protected':'region',
            reason:clip.protectedOverlap?'口播字幕与需保留的文字重叠':'字幕框不明确，暂未提交擦除'};
          skipped.set(key,item);
          continue;
        }
        skipped.delete(key);
        candidates.set(id,{...clip,id,name,file,signature});
      }
    }catch(error){
      const item={file,name,error:error.message};
      if(oldFailure===-1){
        if(starts)for(const start of starts){
          const key=windowKey({file,start});
          skipped.set(key,{kind:'region',...skipped.get(key),...item,start});
        }
        else failures.push(item);
      }else failures[oldFailure]=item;
      if(/HTTP 5\d{2}/.test(error.message))unavailable++;
      if(deps.controller?.paused||/HTTP (401|403|404|429)/.test(error.message)||unavailable>=3)break;
    }
  }
  return {candidates:[...candidates.values()],failures,skipped:[...skipped.values()],fileCount:files.length,completedFiles,
    sourceFiles:[...sourceFiles],unprocessedFiles:inputs.length-attempted,libraryRoot:context.libraryRoot};
}

function limitLocalChecks(maxActive){
  let active=0;
  const queued=[];
  return async run=>{
    if(active>=maxActive)await new Promise(resolve=>queued.push(resolve));
    else active++;
    try{return await run();}
    finally{
      const next=queued.shift();
      if(next)next();
      else active--;
    }
  };
}

function clipError(clip,error){
  const details={id:clip.id,name:clip.name,action:clip.action,start:clip.start,end:clip.end,error:error.message};
  return error.duplicateOf?{duplicates:[{...details,duplicateOf:error.duplicateOf}],failures:[]}:{failures:[details],duplicates:[]};
}

async function recoverChildren(children,processChild){
  const result={saved:[],failures:[],duplicates:[],pending:[]};
  let firstError;
  for(const [index,clip] of children.entries()){
    try{
      const child=await processChild(clip,index);
      if(child.saved){
        for(const k of ['saved','failures','duplicates','pending'])result[k].push(...(child[k]||[]));
      }else result.saved.push(child);
    }
    catch(error){
      if(!firstError||firstError.duplicateOf)firstError=error;
      const {failures,duplicates}=clipError(clip,error);
      result.failures.push(...failures);
      result.duplicates.push(...duplicates);
    }
  }
  if(!result.saved.length&&!result.pending.length&&firstError)result.parentError=firstError;
  return result;
}

async function reserveFingerprint(owners,key,duplicateError,run){
  while(owners.has(key)){
    const owner=await owners.get(key);
    if(owner)throw duplicateError(owner);
  }
  let settle;
  owners.set(key,new Promise(resolve=>{settle=resolve;}));
  try{
    const result=await run();
    if(!result.id)owners.delete(key);
    settle(result.id);
    return result;
  }catch(error){
    owners.delete(key);
    settle(null);
    throw error;
  }
}

async function importBatch(clips,processClip,report,{maxInFlight=MAX_PARALLEL_IMPORTS}={}){
  const results=Array(clips.length).fill(null);
  const active=new Map();
  let next=0,finished=0,imported=0,lastReport=0;
  const summary=()=>({saved:results.flatMap(row=>row?.saved||[]),
    pending:results.flatMap(row=>row?.pending||[]),
    failures:results.flatMap(row=>row?.failures||[]),
    duplicates:results.flatMap(row=>row?.duplicates||[]),selected:clips.length,
    settledIds:clips.filter((_,index)=>results[index]).map(clip=>clip.id)});
  const publish=async(force=false)=>{
    if(!force&&Date.now()-lastReport<1000)return;
    lastReport=Date.now();
    const progress=(finished+[...active.values()].reduce((total,clip)=>total+clip.progress/100,0))/clips.length*98;
    const detail=[...active.values()].map(clip=>clip.message).join(' ／ ');
    await report(progress,`已完成 ${finished}/${clips.length} · 已入库 ${imported} 段${detail?' · '+detail:''}`,
      force?summary():undefined);
  };
  const waiters=[];
  let local=0;
  const worker=async()=>{
    while(next<clips.length){
      const index=next++;
      if(local>=MAX_PARALLEL_IMPORTS)await new Promise(resolve=>waiters.push(resolve));
      else local++;
      let released=false;
      const release=()=>{
        if(released)return;
        released=true;
        const wake=waiters.shift();
        if(wake)wake();else local--;
      };
      const clip=clips[index];
      const step=async(progress,message)=>{
        active.set(index,{progress,message:`${index+1}/${clips.length} ${clip.action} · ${message}`});
        await publish();
      };
      // Cloud polling is asynchronous. Allow the next local preparation to
      // start while this worker awaits the already accepted task.
      step.release=()=>{release();return publish(true);};
      try{
        const result=await processClip(clip,step);
        results[index]=result.saved?result:{saved:[result]};
        if(result.parentError){
          const {failures,duplicates}=clipError(clip,result.parentError);
          results[index]={...result,parentError:undefined,failures:[...result.failures,...failures],
            duplicates:[...result.duplicates,...duplicates]};
        }
        imported+=results[index].saved.length;
      }catch(error){
        results[index]=clipError(clip,error);
      }
      release();
      active.delete(index);
      finished++;
      await publish(true);
    }
  };
  await Promise.all(Array.from({length:Math.min(maxInFlight,clips.length)},worker));
  return summary();
}

module.exports={analyze,retryInputs,intakeClips,prioritizeClips,recoverChildren,reserveFingerprint,importBatch,limitLocalChecks,MAX_PARALLEL_IMPORTS,localActions,reviewedSegment};
