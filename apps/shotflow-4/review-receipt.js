'use strict';
const fs=require('node:fs/promises'), path=require('node:path'), {randomUUID}=require('node:crypto');
const file=task=>path.join(path.dirname(task.output),'review-receipt.json');
async function identity(task){
  const stat=await fs.stat(task.output);
  return {id:task.id,bytes:stat.size,mtime:stat.mtimeMs};
}
async function write(task,report,elapsedMs){
  const key=await identity(task);
  const previous=await read(task);
  const value={...key,measuredSpeed:report.measuredSpeed||previous?.measuredSpeed,checkedAt:report.checkedAt,elapsedMs,status:report.status,issues:report.issues||[],
    channels:report.findings.map(f=>({channel:f.channel,matched:f.matched})),scope:report.scope,
    sampleCount:report.screen.sampleCount,segments:report.speech.segments.length};
  const out=file(task),tmp=out+'.'+randomUUID()+'.tmp';
  await fs.writeFile(tmp,JSON.stringify(value),'utf8');
  await fs.rename(tmp,out);
}
async function read(task){
  try{
    const key=await identity(task),record=JSON.parse(await fs.readFile(file(task),'utf8'));
    if(Object.keys(key).every(k=>key[k]===record[k]))return record;
  }catch{}
  return null;
}
async function summary(task){
  const edits=JSON.parse(await fs.readFile(path.join(path.dirname(task.output),'edits.json'),'utf8'));
  const first=edits.find(e=>e.source==='voice')||edits[0];
  const receipt=await read(task);
  return {id:task.id,reviewTaskId:task.reviewTaskId,sourceName:task.sourceName,voiceMode:task.voiceMode,createdAt:task.createdAt,
    excerpt:first?.text?.slice(0,48),rate:Math.max(1,receipt?.measuredSpeed||1,...edits.map(e=>Number(e.speed)||1)),start:first?.start,end:first?.end};
}
module.exports={read,write,summary};
