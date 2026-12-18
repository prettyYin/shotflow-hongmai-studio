'use strict';
const fs=require('node:fs');
const fsp=fs.promises;
const path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {sourceInterval}=require('./storyboard');
const {status,deliveryFault}=require('./public/delivery');
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function revision(context){
  return hash([context.workspaceId,context.materialScope,context.libraryRoot,context.benchmark?.sourceFingerprint,context.subtitleRegion,
    context.productionScenes.map(s=>[s.id,s.start,s.end,s.text,s.visualIntent,s.visualDescription,!!s.retainOriginal,s.contentJoin,s.contentJoinSource,s.captionText])]);
}
function inventory(context){
  return Object.fromEntries(context.assets.filter(a=>a.enabled).map(a=>[a.id,hash([a.signature,a.usableStart,a.usableEnd,a.segments])]));
}
// Matching cache keys include enriched segment annotations. Automatic continuation
// must instead compare the input media, so re-reading the same notes costs nothing.
function supplyInventory(context){
  return Object.fromEntries(context.assets.filter(a=>a.enabled&&!a.offline).map(a=>[
    a.id,hash([a.signature,a.usableStart??0,a.usableEnd??a.duration])
  ]));
}
function hasNewSupply(recipe,context){
  const previous=recipe.supplyInventory;
  const seen=recipe.inventory||{};
  return Object.entries(supplyInventory(context)).some(([id,key])=>previous?
    previous[id]!==key:!Object.hasOwn(seen,id));
}
function library(root,allowed){
  const index=path.join(root,process.env.SHOTFLOW_V11==='1'?'output-library-v11.json':require('./ph10-mode').enabled?'output-library-ph10.json':'output-library-v1.json');
  // Independently rendered cuts are published atomically to a local-only
  // index. Never let an import overwrite a live job or follow a symlink.
  const importedIndex=path.join(root,'output-library-reviewed-v1.json');
  function imported(){
    if(!fs.existsSync(importedIndex))return [];
    try{
      const rows=JSON.parse(fs.readFileSync(importedIndex,'utf8'));
      if(!Array.isArray(rows))return [];
      const result=new Map();
      for(const row of rows){
        if(!row?.id||records.has(row.id)||!row.workspaceId||!row.output||!row.manifest||!row.audit)continue;
        try{
          const dir=path.resolve(root,'outputs',row.workspaceId,row.id);
          if(!dir.startsWith(path.resolve(root,'outputs')+path.sep)||path.dirname(dir)!==path.resolve(root,'outputs',row.workspaceId))continue;
          if(![row.output,row.manifest,row.audit,...row.comparisonFile?[row.comparisonFile]:[]].every(file=>
            path.dirname(file)===dir&&fs.realpathSync(file)===file&&fs.statSync(file).isFile()))continue;
          if(!row.output.endsWith('.mp4')||fs.statSync(row.output).size!==row.videoBytes)continue;
          result.set(row.id,row);
        }catch{/* An unavailable file must not hide the rest of the library. */}
      }
      return [...result.values()];
    }catch{return []}
  }
  const records=new Map();
  // Preserve historical files and scores. Re-assess the actual saved cuts
  // against the matching source track without writing to the old receipts.
  const warnings=new Map();
  function project(t){
    const warning=warnings.get(t.id);
    if(!warning||warning.output!==t.output||warning.manifest!==t.manifest)return t;
    return {...t,captionIssues:warning.issues};
  }
  async function reviewOldChecks(state){
    warnings.clear();
    const b=state.benchmark,ws=state.workspaceId||'default';
    if(!b?.id)return;
    const draft=state.drafts?.['benchmark-workflow:'+ws];
    const check=require('./caption-boundaries').guard({benchmark:b,timingReport:state.recognitionReports?.[ws],
      productionScenes:draft?.benchmarkId===b.id?draft.scenes:b.scenes});
    for(const t of records.values()){
      if(!t.diagnosticPreview||t.benchmarkId!==b.id||t.workspaceId!==ws||!t.manifest||
         t.continuity?.boundaryRule||!t.continuity?.passed||!allowed(t))continue;
      if(path.dirname(t.manifest)!==path.dirname(t.output)||!path.resolve(t.manifest).startsWith(path.resolve(root,'outputs')+path.sep))continue;
      const m=await fsp.readFile(t.manifest,'utf8').then(JSON.parse).catch(()=>null);
      if(!Array.isArray(m?.timeline)||!m.originalAudio)continue;
      const issues=m.timeline.filter(p=>p?.sourceId).map(p=>check({
        start:Math.round(p.start*30),end:Math.round(p.end*30),audio:p.audioSource
      })).filter(Boolean);
      if(issues.length)warnings.set(t.id,{output:t.output,manifest:t.manifest,issues});
    }
  }
  const decisionsPath=index.replace(/\.json$/, '-confirmations.json');
  let decisions=new Map();
  function confirmedAt(t){
    const d=decisions.get(t.id);
    if(!d||d.output!==t.output||d.workspace!==(t.workspaceId||'default')||status(t)!=='检查版'||deliveryFault(t))return;
    try{
      const s=fs.statSync(t.output);
      if(s.isFile()&&s.size===d.size&&s.mtimeMs===d.mtimeMs)return d.at;
    }catch{}
  }
  // Acceptance only annotates this exact copy. Never turn a diagnostic into a QA pass.
  function confirmCheck(workspace,id,confirmed){
    const t=list(workspace).find(t=>t.id===id);
    if(confirmed&&deliveryFault(t))throw Error(deliveryFault(t)+'，请更换画面后重新审核');
    if(typeof confirmed!=='boolean'||t?.deliveryStatus!=='检查版'||(confirmed&&t.continuity?.technical!==true))
      throw Error('仅可确认当前产品已通过技术检查的检查版');
    const {size,mtimeMs}=fs.statSync(t.output);
    const next=new Map(decisions);
    if(confirmed)next.set(id,{output:t.output,workspace,size,mtimeMs,at:new Date().toISOString()});
    else next.delete(id);
    const tmp=decisionsPath+'.'+randomUUID();
    try{
      fs.writeFileSync(tmp,JSON.stringify([...next]),{mode:0o600});
      fs.renameSync(tmp,decisionsPath);
    }finally{fs.rmSync(tmp,{force:true})}
    decisions=next;
    return confirmedAt(t)||null;
  }
  let writes=Promise.resolve();
  async function init(state){
    try{decisions=new Map(JSON.parse(await fsp.readFile(decisionsPath,'utf8')))}
    catch(error){if(error.code!=='ENOENT')throw error}
    try{for(const t of JSON.parse(await fsp.readFile(index,'utf8')))records.set(t.id,t)}
    catch(error){if(error.code!=='ENOENT')throw error}
    const items=[];
    for(const j of state.jobs||[]){
      if(j.type!=='render-batch'||j.status==='failed')continue;
      for(const t of [...j.result?.tasks||[],...j.result?.previews||[]])items.push({...t,batchId:j.parentBatch||j.id});
    }
    items.push(...state.tasks||[]);
    await save(items.filter(t=>!records.has(t.id)&&allowed(t)));
    await reviewOldChecks(state);
  }
  async function save(items){
    let dirty=false;
    for(const t of items){
      if(!t?.id||!t.output||!allowed(t))continue;
      const old=records.get(t.id);
      const {checkedGaps,...summary}=t;
      const next={...old,...summary};
      // Re-ranking an in-progress batch must preserve a manual check.
      if(t.localMode&&old?.aiCheck?.note&&!t.aiCheck?.note)next.aiCheck=old.aiCheck;
      if(JSON.stringify(next)!==JSON.stringify(old)){records.set(t.id,next);dirty=true}
    }
    if(!dirty)return;
    writes=writes.catch(()=>{}).then(async()=>{
      const tmp=index+'.'+randomUUID();
      await fsp.writeFile(tmp,JSON.stringify([...records.values()]),{mode:0o600});
      await fsp.rename(tmp,index);
    });
    return writes;
  }
  function list(workspace){
    return [...records.values(),...imported()].map(project).map(t=>({...t,deliveryStatus:status(t),humanConfirmedAt:confirmedAt(t)})).filter(t=>(t.workspaceId||'default')===workspace&&allowed(t)&&fs.existsSync(t.output)&&!(t.supersededBy&&records.has(t.supersededBy)&&fs.existsSync(records.get(t.supersededBy).output)))
      .sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)));
  }
  return {init,save,list,imported,confirmedAt,confirmCheck,project};
}
async function restore(tasks,pairs,context){
  const assets=new Map(context.assets.filter(a=>a.enabled).map(a=>[a.id,a]));
  const approved=[];
  for(const task of tasks){
    const m=JSON.parse(await fsp.readFile(task.manifest,'utf8'));
    if(context.frameworkMode&&context.repeatPolicy){
      const coverage=m.replacementCoverage;
      const {original,pair}=context.repeatPolicy;
      if(coverage?.repeatPolicy?.original!==original||coverage.repeatPolicy.pair!==pair||
         status({...task,replacementCoverage:coverage,continuity:m.continuity,splice:m.splice})!=='合格')
        throw Error('上次成片的画面重复度设置或复核记录已变化，请重新预排');
      const checks=m.pairChecks??[],n=coverage.totalFrames;
      if(!Array.isArray(checks)||checks.length!==coverage.pairCount||
         checks.some(d=>!Number.isSafeInteger(d?.frames)||d.frames<1||d.frames>n||d.duplicateTake||
           (n-d.frames)*100>n*pair||d.repeatPercent!==Number(((n-d.frames)*100/n).toFixed(2)))||
         checks.length&&Math.min(...checks.map(d=>d.frames))!==coverage.minPairDifferenceFrames)
        throw Error('上次成片的两两重复度复核记录不完整，请重新预排');
    }
    if(task.pipelineVersion===9&&(m.pipelineVersion!==9||!require('./production-v9').compatible(m.materialScope,context)||m.materialScope!==task.materialScope||
        status({...task,continuity:m.continuity,splice:m.splice})!=='合格'))throw Error('原交付预审记录或素材范围已变化，请重新生成');
    if(task.matchingStrategy==='adaptive'&&(status(task)!=='合格'||status({...task,continuity:m.continuity})!=='合格'))throw Error('原交付复审已失效，请重新生成');
    if(!m.replacementCoverage?.passed||m.replacementCoverage.preview||!fs.existsSync(task.output))throw Error('原交付文件已失效，请重新生成');
    const parts=[];
    const actual=m.timeline.map(p=>{
      const pos=Math.round(p.start*30),length=Math.round(p.end*30)-pos;
      const start=p.refStart??pos,end=p.refEnd??start+length,group=p.actionGroup??start;
      let lineage,wholeTake=false;
      if(p.sourceId){
        const asset=assets.get(p.sourceId);
        if(!asset||p.sourceSignature&&p.sourceSignature!==asset.signature)throw Error('上批使用的素材已失效，请重新生成');
        wholeTake=p.audioSource==='creator'||!!asset.creatorAudio;
        const input=context.frameworkMode&&Number.isSafeInteger(p.sourceFrames)&&p.sourceFrames>0?p.sourceFrames:length;
        lineage=sourceInterval({asset,assetId:asset.id,sourceStart:p.sourceStart,
          sourceRange:context.frameworkMode?{start:0,end:input/30}:p});
        const origin=lineage.key;
        parts.push({start,end,id:group,origin,...(context.frameworkMode?{c:{asset,interval:lineage}}:{}),...(p.audioSource==='creator'?{audio:'creator'}:{})});
      }
      return {file:task.output,start,end:context.frameworkMode?end:Math.min(end,start+length),group,sourceStart:pos,replaced:Boolean(p.sourceId),
        ...(context.frameworkMode?{mediaFrames:length,wholeTake,origin:lineage?.key,originStart:lineage&&Math.round(lineage.start*30),
          originFrames:lineage&&Math.round((lineage.end-lineage.start)*30)}:{})};
    });
    approved.push({actual,line:actual,row:{parts}});
  }
  return {approved,tasks,pairs};
}
module.exports={library,revision,inventory,supplyInventory,hasNewSupply,restore};
