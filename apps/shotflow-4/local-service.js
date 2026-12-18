'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {execFile}=require('node:child_process');
const exec=require('node:util').promisify(execFile);
const {hash,schedule,index}=require('./local-plan');
const stock=require('./visual-stock');
const report=require('./stock-report');
const {inputs}=require('./framework-run');
const renderer=require('./local-render');
const {measure}=require('./production-metrics');
const now=()=>Date.now();
// A high-reuse first render can block several mutually distinct later ones.
// At most 10 tasks: inspect all compatible subsets, preferring earlier
// versions on ties. A continuation must preserve its delivered group.
function selectBatch(tasks,budget,retained=0){
  const pairs=tasks.map(t=>new Map(t.pairs.map(p=>[p.id,p])));
  const pair=(a,b)=>pairs[Math.max(a,b)].get(tasks[Math.min(a,b)].id);
  let best=[];
  function search(i,group){
    if(group.length+tasks.length-i<=best.length)return;
    if(i===tasks.length){best=group;return}
    if(i<retained)return search(i+1,tasks[i].overLimits.length?group:[...group,i]);
    if(tasks[i].replacementCoverage.distinctOriginalFrames>=budget.lo&&group.every(j=>pair(i,j)?.frames>=budget.pairLo))
      search(i+1,[...group,i]);
    search(i+1,group);
  }
  search(0,[]);
  for(const [i,t] of tasks.entries()){
    const c=t.replacementCoverage;
    let worst;
    for(const j of best){
      if(j===i)continue;
      const p=pair(i,j);
      if(!p)throw Error('缺少成片间比对结果');
      if(!worst||p.frames<worst.frames)worst={...p,number:tasks[j].versionNumber};
    }
    const reasons=[];
    if(c.distinctOriginalFrames<budget.lo)reasons.push('与原片重复度超限');
    if(worst&&worst.frames<budget.pairLo)reasons.push('与视频 '+worst.number+' 重复度超限');
    if(i>=retained)t.overLimits=reasons;
    t.replacementCoverage={...c,pairScope:'batch-within-limits',maxPairRepeatPercent:worst?.percent,
      minimumPairDifference:worst?.frames,pairComparisons:tasks.length-1};
  }
}
function create({contextFor,sourceBudget,probe,ffmpeg,ffprobe,outputs,save}){
  const inventory=new Map(),cache=new Map();
  const directory=path.dirname(outputs);
  const cacheRoot=path.join(directory,stock.version);
  async function metadata(a,key){
    const dest=path.join(cacheRoot,key+'.probe.json');
    const cached=await fs.readFile(dest,'utf8').then(JSON.parse).catch(()=>null);
    if(cached?.duration>0&&typeof cached.hasAudio==='boolean')return cached;
    const info=await inspect(a);
    if(info.duration)await stock.atomic(dest,JSON.stringify(info)).catch(()=>{});
    return info;
  }
  async function inspect(a){
    const m=await probe(a.path);
    if(!m.width||!m.height||!(m.videoDuration||m.duration))return {enabled:false};
    let hasAudio=m.hasAudio;
    if(hasAudio){
      // Some muted exports still carry an AAC stream of digital silence.
      const {stderr}=await exec(ffmpeg,['-nostdin','-hide_banner','-i',a.path,'-vn','-af','volumedetect','-f','null','-'],{timeout:30000});
      const peak=stderr.match(/max_volume:\s*(-?[\d.]+|-inf) dB/);
      if(peak&&(peak[1]==='-inf'||Number(peak[1])<=-88))hasAudio=false;
    }
    return {duration:m.videoDuration||m.duration,hasAudio};
  }
  async function checkFiles(ctx){
    const assets=ctx.assets.filter(a=>a.enabled&&a.path&&!a.offline&&a.path!==ctx.benchmark?.path);
    await fs.mkdir(cacheRoot,{recursive:true});
    let i=0;
    await Promise.all(Array.from({length:5},async()=>{
      while(i<assets.length){
        const a=assets[i++],st=await fs.stat(a.path).catch(()=>null);
        if(!st){a.enabled=false;continue}
        const key=hash([a.path,a.signature,st.size,st.mtimeMs,st.ctimeMs]);
        a.stockStamp=key;
        if(!inventory.has(key)){
          if(inventory.size>=2000)inventory.delete(inventory.keys().next().value);
          inventory.set(key,metadata(a,key).catch(()=>{inventory.delete(key);return {enabled:false}}));
        }
        Object.assign(a,await inventory.get(key));
        if(a.silent===true)a.hasAudio=false;
      }
    }));
    ctx.assets=assets.filter(a=>a.enabled);
  }
  function prepare(input,strict=false,prior=[]){
    return measure(async metrics=>({...await compute(input,strict,prior),aiRequests:metrics.requests}));
  }
  async function library(ctx){
    await checkFiles(ctx);
    ctx.visualStock=await stock.index(ctx,index(ctx.assets),{directory,ffmpeg});
    return report.inventory(ctx);
  }
  async function compute(input,strict,prior){
    const start=now(),plan=inputs(input);
    const {repeatPolicy,requestedOutputCount,benchmarkId,resolution,sourceSelection,edits={}}=input;
    if(!edits||Array.isArray(edits)||typeof edits!=='object')throw Error('请检查分段设置');
    const body={localMode:true,repeatPolicy,requestedOutputCount,benchmarkId,resolution,sourceSelection,edits,
      variants:[{autoMatched:true,plan}],originalCoverageRange:true};
    const ctx=await contextFor(body,{estimate:true});
    if(!ctx.benchmark||ctx.benchmark.id!==benchmarkId)throw Error('对标已变化，请重新选择');
    const budget=await sourceBudget(body,ctx,strict);
    if(!budget)throw Error('分段已变化，请重新勾选需要替换的镜头');
    const id=hash([stock.version,ctx.inventoryKey,ctx.referenceStamp,ctx.workspaceId,ctx.sourceCatalog.revision,ctx.allowedRanges.map(r=>r.id),
      repeatPolicy,requestedOutputCount,resolution,plan,edits,prior.map(t=>t.id)]);
    if(strict&&input.planId&&input.planId!==id)throw Error('素材、分段或设置有变化，请等待预排更新后生成');
    if(cache.has(id))return {...await cache.get(id),hit:true,elapsed:now()-start};
    const work=(async()=>{
      ctx.refInfo=await probe(ctx.benchmark.path);
      const inventory=await library(ctx);
      const result=schedule(ctx,body,budget,prior.map(t=>t.rows));
      const info={ctx,body,budget,id,...result};
      return {...info,inventory,diagnostics:report.diagnostics(info),elapsed:now()-start,hit:false};
    })();
    if(cache.size>=5)cache.delete(cache.keys().next().value);
    cache.set(id,work);
    try{return await work}catch(e){cache.delete(id);throw e}
  }
  async function estimate(input){
    const {ctx,id,plans,budget,editMenu,matchedFrames,maxFresh,elapsed,hit,body,aiRequests,inventory,diagnostics}=await prepare(input);
    const count=plans.length,qualified=plans.filter(p=>!p.miss).length;
    return {localMode:true,planId:id,replacementBudget:budget,source:ctx.sourceCatalog,editMenu,matchedFrames,maxFresh,
      requested:body.requestedOutputCount,count,qualified,extra:count-qualified,elapsed,hit,aiRequests,inventory,diagnostics,
      variants:plans.map(p=>({changed:p.changed,fresh:p.fresh,pair:p.pair,met:!p.miss,choices:p.rows.map(r=>({block:r.id,asset:r.assetId,start:r.pos/30,fresh:r.fresh,reason:r.reason}))}))};
  }
  async function resume(prior){
    const saved=[];
    for(const task of prior?.result?.tasks||[]){
      await fs.access(task.output);
      const {sampleLine,rows}=JSON.parse(await fs.readFile(task.manifest,'utf8'));
      saved.push({id:task.id,task,sampleLine,rows});
    }
    return saved;
  }
  function batch(data,report,existing=[],batchId){
    return measure(async metrics=>{
      const result=await renderBatch(data,report,existing,batchId);
      result.stats.aiRequests+=metrics.requests;
      return result;
    });
  }
  async function renderBatch(data,report,existing,batchId){
    const {ctx,body,budget,id,hit,elapsed}=data;
    // Rejected renders are not saved. Keep retries out of the cached preview.
    const plans=[...data.plans];
    const requested=body.requestedOutputCount,policy=body.repeatPolicy,total=budget.totalFrames;
    const start=now(),tasks=existing.map(t=>({...t.task})),prior=[...existing],issues=[];
    const stats={requestedOutputCount:requested,localMode:true,repeatPolicy:policy,planId:id,aiRequests:data.aiRequests,planCacheHit:hit,
      timing:{prepareMs:elapsed},qualified:0,skipped:issues};
    const result={localMode:true,requestedCount:requested,tasks,stats,previews:[]};
    const count=()=>{stats.qualified=tasks.filter(t=>!t.overLimits.length).length;stats.extra=tasks.length-stats.qualified;stats.missing=requested-tasks.length};
    count();
    const engine=await renderer.engine({ctx,ffmpeg,ffprobe,outputs,resolution:body.resolution});
    try{
      for(const [i,p] of plans.entries()){
        const number=tasks.length+1;
        const progress=Math.min(.99,i/data.plans.length);
        await report(5+90*progress,'本地合成第 '+number+' 条，共预排 '+(data.plans.length+existing.length)+' 条',result);
        let r;
        try{r=await engine.render(p,prior)}catch(e){issues.push('方案 '+(i+1)+' 未完成，'+e.message);continue}
        if(r.skip){
          issues.push(r.skip);
          // Identical images can be hidden behind different filenames.
          // Try a different combination locally, with a bounded retry cost.
          if(plans.length-data.plans.length<Math.min(3,requested)){
            const next=schedule(ctx,{...body,requestedOutputCount:prior.length+1},budget,
              prior.map(v=>v.rows),plans.map(v=>v.rows)).plans[0];
            if(next)plans.push(next);
          }
          continue;
        }
        const frames=p.changed,createdAt=new Date().toISOString();
        const replacementCoverage={repeatPolicy:policy,totalFrames:total,replacedFrames:frames,actualSeconds:frames/30,passedSeconds:frames/30,
          actualPercent:Number((frames*100/total).toFixed(2)),originalRepeatPercent:r.diff.repeatPercent,
          distinctOriginalFrames:r.diff.frames,segments:r.diff.segments,estimatedDistinctFrames:p.fresh};
        const task={id:r.id,localMode:true,workspaceId:ctx.workspaceId,benchmarkId:ctx.benchmark.id,benchmarkName:ctx.benchmark.name,
          createdAt,versionNumber:number,batchId,output:r.output,manifest:r.manifest,duration:r.meta.video,
          name:'视频 '+number,localCheck:{passed:true,...r.meta},aiCheck:{status:'未检查'},overLimits:[],pairs:r.pairs,replacementCoverage};
        tasks.push(task);prior.push(r);
        selectBatch(tasks,budget,existing.length);
        count();
        stats.timing.firstOutputMs??=now()-start+elapsed;
        if(stats.qualified)stats.timing.firstQualifiedMs??=now()-start+elapsed;
        if(stats.qualified===requested)stats.timing.allQualifiedMs=now()-start+elapsed;
        await save(tasks.slice(existing.length));
        await report(5+90*Math.min(.99,(i+1)/data.plans.length),'已生成 '+tasks.length+' 条，重复度达标 '+stats.qualified+' 条',result);
      }
    }finally{await engine.close()}
    stats.renderMs=now()-start;stats.encodedClips=engine.clips.size;
    if(stats.missing)stats.stopReason='还差 '+stats.missing+' 条。'+(issues[0]||'暂无更多不同组合，请调整可选段落或补充同类素材。');
    return result;
  }
  return {prepare,estimate,batch,resume,library};
}
module.exports={create,selectBatch};
