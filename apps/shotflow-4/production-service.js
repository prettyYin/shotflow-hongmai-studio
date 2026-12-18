'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {pipeline}=require('node:stream/promises');
const {inventory,supplyInventory,hasNewSupply,revision,restore}=require('./output-library');
const {status,VERSION}=require('./public/delivery');
// Compare the original settings against their original revision. A wider
// catalogue cannot waive a single lock, changed source or reference revision.
function currentRecipe(r,ctx){
  return require('./production-v9').compatible(r.materialScope,ctx)&&
    r.revision===revision({...ctx,materialScope:r.materialScope});
}
const edits=require('./edit-choices');
const running=j=>['queued','running'].includes(j.status);
const valid=j=>j.type==='render-batch'&&j.recipe&&j.status==='completed';
// Do not let a retired diagnostic hide unrelated accepted deliveries in
// the same batch. A blocked delivery or pending approval is never skipped.
function withoutHeldDiagnostic(job,visible,retired){
  if(!job||!valid(job)||job.recipe.engine!==9||!job.result?.tasks?.some(t=>t.acceptedAt)||
     !job.result.tasks.every(visible)||!job.result.previews?.some(t=>!visible(t)))return job;
  const {tasks,previews,pairs,requestedCount,repairs,stats}=job.result;
  if(previews.some(t=>!visible(t)&&(!t.diagnosticPreview||t.awaitingApproval||!retired(t))))return job;
  const shown=previews.filter(visible);
  return {...job,message:'检查版含已退回的画面，已保留通过审核的成片',result:{
    engine:9,tasks,previews:shown,pairs,requestedCount,repairs,retiredChecks:previews.length-shown,
    stats:{pipeline:{paused:stats?.pipeline?.paused}}}};
}
function production({state,contextFor,submit,localEstimate,localResume,allowed,project=j=>j,estimate,library,analyze,extensions,benchmarks,local,reply,readBody}){
  let submitting=false;
  const current=()=>state().workspaceId||'default';
  function latest(adaptiveOnly=false){
    const job=state().jobs.find(j=>j.type==='render-batch'&&!j.previewOnly&&j.workspaceId===current()&&j.benchmarkId===state().benchmark?.id&&(!adaptiveOnly||j.recipe?.engine===9));
    return job&&valid(job)?job:undefined;
  }
  function recipe(body,ctx){
    if(body.matchingStrategy!=='adaptive'||!body.originalCoverageRange||body.replacementPreview||body.verifiedOnly||
      !body.actionReviewAuthorized||!body.variants?.every(v=>v.autoMatched)||body.productionMode!=='original')return;
    return {engine:9,...(body.repeatPolicy?{repeatPolicy:body.repeatPolicy,planId:body.planId,actionReviewAuthorized:body.actionReviewAuthorized===true}:{}),sourceSelection:body.sourceSelection,creatorSegments:!!ctx.creatorSegments,replacementBasis:body.replacementBasis,replacementBudget:body.replacementBudget,phAutoIntake:body.phAutoIntake===true,materialScope:ctx.materialScope,version:VERSION,referenceTitle:ctx.referenceTitle?.key,previewPolicy:body.previewPolicy==='joint'?'joint':'first',revision:revision(ctx),inventory:inventory(ctx),supplyInventory:supplyInventory(ctx),target:body.replacementTargetPercent,count:Math.max(1,Math.min(500,Math.trunc(Number(body.requestedOutputCount)||1))),
      resolution:body.resolution,manual:edits.choices(body.variants[0]?.plan),locks:body.variants[0]?.plan.filter(s=>s.locked).map(s=>({locked:true,sourceRange:s.sourceRange}))||[]};
  }
  async function matchingBatch(body,context){
    const prior=project(latest(true)),r=prior?.recipe;
    const continuous=require('./ph10-mode').isStudio(context)&&(r?.previewPolicy==='joint'||prior?.result?.tasks?.some(t=>t.acceptedAt))&&r?.count<=body.requestedOutputCount;
    const expandAccepted=['all','local-ph'].includes(context.materialScope)&&r?.count<body.requestedOutputCount&&
      prior.result?.tasks?.some(t=>t.acceptedAt);
    if(!r||JSON.stringify(r.repeatPolicy)!==JSON.stringify(body.repeatPolicy)||r.replacementBudget?.version!==body.replacementBudget?.version||
       r.replacementBudget?.sourceRevision!==body.replacementBudget?.sourceRevision||
       JSON.stringify(r.sourceSelection||{})!==JSON.stringify(body.sourceSelection||{})||prior.resumeDisabled||r.version!==VERSION||!allowed(prior)||!(continuous&&prior.result?.tasks?.length||prior.result?.tasks?.some(t=>t.acceptedAt))||
       !!r.creatorSegments!==!!context.creatorSegments||r.replacementBasis!==body.replacementBasis||r.replacementBudget?.baseFrames!==body.replacementBudget?.baseFrames||
       r.target!==body.replacementTargetPercent||(!continuous&&!expandAccepted&&r.count!==body.requestedOutputCount)||r.resolution!==body.resolution||
       prior.benchmarkId!==body.benchmarkId||
       !currentRecipe(r,context)||r.referenceTitle!==context.referenceTitle?.key||
       prior.result.tasks.length>=body.requestedOutputCount||prior.result.tasks.some(t=>status(t)!=='合格'))return;
    const {lockKey}=require('./accepted-recut');
    if(JSON.stringify(r.manual||[])!==JSON.stringify(edits.choices(body.variants[0].plan)))return;
    if(lockKey(r.locks)!==lockKey(body.variants[0].plan.filter(x=>x.locked)))return;
    const continuation=await restore(prior.result.tasks,prior.result.pairs||[],context);
    continuation.checks=prior.result.previews||[];
    return {prior,continuation};
  }
  async function resume(id,auto=false,approvalId,missingOnly=false){
    if(submitting)return;
    submitting=true;
    try{
      const s=state(),original=latest(Boolean(id)&&!auto),prior=project(original);
      if(!prior||id&&prior.id!==id||!allowed(prior)||s.jobs.some(j=>j.workspaceId===current()&&j.type==='render-batch'&&running(j)))return;
      const r=prior.recipe,done=[...prior.result?.tasks||[]];
      if(r.engine!==9||auto&&prior.result?.stats?.pipeline?.paused||r.version!==VERSION||done.some(t=>status(t)!=='合格'))return;
      const pending=prior.result?.previews?.find(t=>status(t)==='待确认');
      if(pending){
        if(auto||approvalId!==pending.id||pending.approvalJobId!==id||!library.list(current()).some(t=>t.id===pending.id&&status(t)==='待确认'))return;
        done.push({...pending,awaitingApproval:false,acceptedAt:new Date().toISOString()});
      }else if(approvalId)return;
      if(done.length>=r.count||prior.resumeDisabled)return;
      if(r.repeatPolicy&&(!r.actionReviewAuthorized||missingOnly&&done.length>=r.count))return;
      if(r.repeatPolicy)missingOnly=false;
      const body={benchmarkId:prior.benchmarkId,repeatPolicy:r.repeatPolicy,creatorSegments:!!r.creatorSegments,matchingStrategy:'adaptive',productionMode:'original',originalCoverageRange:true,actionReviewAuthorized:true,
        materialScope:r.materialScope,requestedOutputCount:r.count,resolution:r.resolution,previewPolicy:r.previewPolicy,phAutoIntake:false,replacementTargetPercent:r.target,autoRefill:true,variants:[{autoMatched:true,plan:[...r.locks,...(r.manual||[]).filter(x=>x.pickMode==='pin')]}]};
      if(process.env.SHOTFLOW_V11==='1'&&r.replacementBasis==='replaceable'){
        if(r.replacementBudget?.version!==(r.repeatPolicy?'framework-v1':require('./source-ranges').version))return;
        body.sourceSelection=r.sourceSelection;
        body.replacementBasis='replaceable';
      }
      // A previously empty pool needs its first real measurement after intake.
      if(r.replacementBasis==='replaceable'&&!r.replacementBudget?.baseFrames){
        if(done.length)return;
        body.replacementBasis='replaceable';
      }
      let preserved=[];
      if(missingOnly){
        if(auto||pending||approvalId||!id||r.previewPolicy!=='joint'||r.count!==prior.result?.requestedCount)return;
        preserved=prior.result?.previews||[];
        const saved=[...done,...preserved];
        if(saved.length>=r.count||!saved.length||preserved.some(t=>status(t)!=='检查版')||
           saved.some(t=>!Number.isSafeInteger(t.versionNumber)||t.versionNumber<1||t.versionNumber>r.count)||
           new Set(saved.map(t=>t.versionNumber)).size!==saved.length)return;
        const available=new Set(library.list(current()).map(t=>t.id));
        if(saved.some(t=>!available.has(t.id)))return;
        body.autoRefill=false;
      }
      const context=await contextFor(body);
      if(r.replacementBudget?.version&&r.replacementBudget.sourceRevision!==body.replacementBudget?.sourceRevision)return;
      if(context.benchmark?.id!==prior.benchmarkId||!currentRecipe(r,context)||r.referenceTitle!==context.referenceTitle?.key)return;
      // Expanding the range alone must never start a paid job on an old order.
      if(context.materialScope!==r.materialScope){
        if(auto)return;
        body.phAutoIntake=false;
      }
      if(auto&&!hasNewSupply(r,context))return;
      // Resume the original contract even when new materials add more options.
      if(r.replacementBasis==='replaceable'){
        body.replacementBasis=r.replacementBasis;
        if(r.replacementBudget?.baseFrames)body.replacementBudget=r.replacementBudget;
        if(!body.replacementBudget?.baseFrames)return;
      }
      body._context=context;
      const continuation=await restore(done,prior.result?.pairs||[],context);
      continuation.checks=missingOnly?[]:prior.result?.previews||[];
      if(missingOnly){
        continuation.preserved=preserved;
        continuation.preservedLines=await Promise.all(preserved.map(async t=>{
          const record=JSON.parse(await fs.promises.readFile(t.manifest,'utf8'));
          return record.timeline.map(p=>{
            const sourceStart=Math.round(p.start*30),length=Math.round(p.end*30)-sourceStart;
            const start=p.refStart??sourceStart;
            return {file:t.output,start,end:Math.min(p.refEnd??start+length,start+length),
              sourceStart,group:p.actionGroup??start,replaced:Boolean(p.sourceId)};
          });
        }));
      }
      if(original!==latest(Boolean(id)&&!auto)||s.jobs.some(j=>j.type==='render-batch'&&running(j)))return;
      const next=await submit(body,{...(missingOnly?{missingOnly:true}:{}),recipe:recipe(body,context),parentBatch:prior.parentBatch||prior.id,continuedFrom:prior.id},continuation);
      if(pending)await library.save([done.at(-1)]);
      return next;
    }finally{submitting=false}
  }
  async function upload(req){
    const name=decodeURIComponent(req.headers['x-file-name']||'');
    const ext=path.extname(name).toLowerCase(),size=Number(req.headers['content-length']);
    if(!extensions.has(ext)||!Number.isSafeInteger(size)||size<1)throw Error('请选择有效的视频文件');
    const space=await fs.promises.statfs(benchmarks);
    if(size+512*1024*1024>space.bavail*space.bsize)throw Error('本机磁盘空间不足，请使用选择文件导入');
    const workspace=current(),dir=path.join(benchmarks,randomUUID());
    await fs.promises.mkdir(dir);
    const target=path.join(dir,path.basename(name).replace(/[<>:"/\\|?*\x00-\x1f]/g,'_'));
    try{
      await pipeline(req,fs.createWriteStream(target,{flags:'wx',mode:0o600}));
      if(workspace!==current())throw Error('当前产品已变化，请重新导入');
      return await analyze(target);
    }catch(err){await fs.promises.rm(dir,{recursive:true,force:true});throw err}
  }
  async function handle(p,req,res){
    if(p==='/api/outputs'&&req.method==='GET'){
      const items=library.list(current());
      reply(res,200,{items});return true;
    }
    if(!['/api/benchmark/upload','/api/production/resume','/api/production/estimate'].includes(p))return false;
    if(!local(req)||req.method!=='POST'){reply(res,403,{error:'请从本机镜策工作台操作'});return true}
    if(p==='/api/benchmark/upload'){reply(res,200,await upload(req));return true}
    const input=await readBody(req);
    if(localEstimate&&input.repeatPolicy&&p==='/api/production/estimate'){
      reply(res,200,await localEstimate(input));return true;
    }
    if(localResume&&p==='/api/production/resume'){
      const job=state().jobs.find(j=>j.id===input.jobId&&j.localMode&&j.workspaceId===(state().workspaceId||'default'));
      if(job){await localResume(req,res,job.recipe.input,job);return true}
    }
    if(p==='/api/production/resume'){
      const job=await resume(input.jobId,false,input.approveTaskId,input.missingOnly===true);
      reply(res,job?202:409,job?{job}:{error:'批次已完成、正在运行或设置已变化，请用当前设置生成'});return true;
    }
    const {benchmarkId,replacementTargetPercent,requestedOutputCount,locks}=input;
    if(!benchmarkId||benchmarkId!==state().benchmark?.id)throw Error('请先选择当前对标视频');
    const body={benchmarkId,repeatPolicy:input.repeatPolicy,sourceSelection:input.sourceSelection,creatorSegments:input.creatorSegments===true,replacementTargetPercent,replacementBasis:input.replacementBasis,requestedOutputCount,materialScope:input.materialScope,resolution:input.resolution==='1080'?'1080':'720',productionMode:'original',matchingStrategy:input.matchingStrategy==='strict'?'strict':'adaptive',verifiedOnly:true,
      originalCoverageRange:true,variants:[{plan:[...Array.isArray(locks)?locks.filter(l=>l.locked&&l.sourceRange):[],...edits.choices(input.manual).filter(x=>x.pickMode==='pin')]}]};
    if(input.repeatPolicy)body.variants[0].plan=require('./framework-run').inputs({...body,manual:input.manual});
    reply(res,200,await estimate(body,await contextFor(body,{estimate:true}),input.fast===true));return true;
  }
  return {recipe,resume,handle,matchingBatch};
}
module.exports={production,withoutHeldDiagnostic};
