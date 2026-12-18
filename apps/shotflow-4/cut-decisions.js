'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {auditConflict}=require('./public/delivery');
const file=root=>path.join(root,'cut-decisions-v1.json');
const valid=new Set(['provisional','confirmed','revoked']);
const frame=s=>Math.round(s*30);
function identity(task,digest,p){
  return createHash('sha256').update(JSON.stringify([task.workspaceId,task.benchmarkId,task.id,digest,
    frame(p.start),frame(p.end),p.sourceId,p.sourceSignature,p.sourceStart,p.sourceSpeed,p.trace,p.evidence,p.subtitles])).digest('hex');
}
async function load(root){
  const rows=await fs.readFile(file(root),'utf8').then(JSON.parse).catch(e=>{if(e.code==='ENOENT')return [];throw e});
  if(!Array.isArray(rows)||rows.some(r=>!valid.has(r.state)||!/^[a-f0-9]{64}$/.test(r.id))||new Set(rows.map(r=>r.id)).size!==rows.length)
    throw Error('待核对库记录异常，请检查本地索引');
  return rows;
}
let tail=Promise.resolve();
function save(root,change){
  const run=tail.then(async()=>{
    const rows=await load(root);
    change(rows);
    const tmp=file(root)+'.'+randomUUID()+'.tmp';
    await fs.writeFile(tmp,JSON.stringify(rows,null,2),{mode:0o600});
    await fs.rename(tmp,file(root));
  });
  tail=run.catch(()=>{});
  return run;
}
function decide(root,workspaceId,id,state){
  if(!valid.has(state)||state==='provisional')throw Error('核对状态无效');
  return save(root,rows=>{
    const row=rows.find(r=>r.id===id&&r.workspaceId===workspaceId);
    if(!row||row.state!=='provisional')throw Error('记录已改变，请刷新待核对库');
    row.state=state;row.reviewedAt=new Date().toISOString();
  });
}
// A human can resolve the result of a specific recorded test only. The client
// cannot create passes or designate a different clip, file, edit or time range.
function resolve(ctx,task,digest,p,groups){
  if(!ctx.cutDecisions?.length||task.videoDigest!==digest||!p.trace||!auditConflict(p.evidence)||
    p.evidence?.pass!==true||p.evidence.uncertain!==false||!Array.isArray(p.evidence.veto)||p.evidence.veto.length)return;
  const start=frame(p.start),end=frame(p.end);
  const strict=groups.filter(g=>!g.replay&&g.start<end&&g.end>start&&g.intent?.checks?.length);
  if(!strict.length||!strict.every(g=>!g.locked&&g.start===start&&g.end===end&&g.intent.kind==='drops'&&
    g.intent.checks.every(x=>x==='waterProof')))return;
  const id=identity(task,digest,p);
  return ctx.cutDecisions.find(r=>r.id===id&&r.kind==='waterProof'&&r.workspaceId===ctx.workspaceId&&
    r.benchmarkId===ctx.benchmark.id&&r.taskId===task.id&&r.start===start&&r.end===end&&
    r.state!=='revoked'&&valid.has(r.state));
}
// A simultaneous source/output difference is not a transition on the
// finished timeline. Re-evaluate the affected join once with this distinction.
// No saved verdict, score or status is ever converted to an approval here.
function priorReferenceOnly(row,ctx){
  if(!['all','local-ph'].includes(ctx.materialScope)||row.manualReferenceChecked||row.correction||
    !Number.isFinite(row.at)||!(row.score>=90)||row.veto?.length!==0||
    !/唯一存疑点.{0,45}原片.{0,72}成片.{0,45}与原片背景不一致.{0,40}防水测试.{0,24}动作连贯无异常/.test(row.reason))return false;
  const cut=frame(row.at);
  return !!ctx.cutDecisions?.some(d=>d.kind==='waterProof'&&d.state!=='revoked'&&
    d.benchmarkId===ctx.benchmark.id&&d.workspaceId===ctx.workspaceId&&d.start===cut&&
    (frame(row.end)===cut||frame(row.start)===cut&&frame(row.end)===d.end));
}
module.exports={load,save,decide,identity,resolve,priorReferenceOnly};
