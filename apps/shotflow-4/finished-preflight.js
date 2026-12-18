'use strict';
const {createHash}=require('node:crypto');
const {localActions}=require('./finished-materials');

const MODEL='v5.6';
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const regionHash=region=>digest(region).slice(0,16);
function offer(clip,region,workspaceId,analysisId,parentId,expanded=false){
  const {x,y,width,height}=region||{};
  if(![x,y,width,height,clip.start,clip.end].every(Number.isFinite)||clip.start<0||
     clip.end<=clip.start||x<0||y<0||width<=0||height<=0||x+width>1.000001||y+height>.940001||
     !clip.signature||clip.protectedOverlap)throw Error('字幕区域或来源未通过预检');
  const box={x,y,width,height};
  const key=digest([workspaceId,analysisId,clip.id,clip.file,clip.signature,clip.start,clip.end,box,MODEL,expanded]);
  return {key,model:MODEL,clip,region:box,parentId,expanded,seconds:clip.end-clip.start};
}

// Never trust a caller-supplied path, interval or erase rectangle. Resolve IDs only
// against a completed, same-workspace preflight and the recorded source analysis.
function authorizedOffers(job,keys,{workspaceId,plan,clips}){
  if(!job||job.type!=='finished-materials-import'||job.status!=='completed'||
     job.workspaceId!==workspaceId||job.analysisId!==plan.id||!Array.isArray(keys)||!keys.length||
     new Set(keys).size!==keys.length)throw Error('请先预检，并确认实际收费明细');
  const result=new Map();
  for(const key of keys){
    const item=job.result?.pending?.find(x=>x.key===key);
    const clip=item?.clip;
    const source=clip&&clips.find(c=>c.id===(item.parentId||clip.id));
    if(!source||item.model!==MODEL||source.file!==clip.file||source.signature!==clip.signature||
       source.start>clip.start||source.end<clip.end||result.has(clip.id)||
       offer(clip,item.region,workspaceId,plan.id,item.parentId,item.expanded).key!==key)
      throw Error('候选区间或字幕框已变化，请重新预检');
    result.set(clip.id,item);
  }
  return result;
}

function validatePrecise(clip,observed){
  if(!observed||observed.start!==clip.start||observed.end!==clip.end||observed.protectedOverlap||observed.overlay===false||
     !observed.action||observed.action==='unknown')throw Error('收费前未确认动作完整或字幕与保留文字重叠');
  const result={...clip,...observed,actions:observed.actions||[]};
  const still=/展示|对比|妆效|特写|外观/.test(observed.action)&&!/点涂|按压|捏|出料|推开|涂抹|晕染|喷水|打开|取出|转动|旋转|擦拭/.test(observed.action);
  if(!localActions(result).length&&!still)
    throw Error('收费前缺少可核验的起手、过程和结果');
  return result;
}
function subranges(clip,parts){
  const rows=[];
  let last=clip.start;
  for(const item of parts){
    const start=clip.start+item.start,end=Math.min(clip.end,clip.start+item.end);
    if(!Number.isFinite(start+end)||start<last-.00001||end<=start||end>clip.end)throw Error('字幕时间区间异常');
    last=end;
    if(end-start>=.65)rows.push({start,end});
  }
  if(!rows.length)throw Error('字幕移动过快，没有可完整复核的区间');
  return rows;
}
module.exports={MODEL,regionHash,offer,authorizedOffers,validatePrecise,subranges};

// Reconcile before considering any new box. A lost POST response can never be
// treated as evidence that a paid request was not accepted.
async function openReceipt(dir,clipId){
  const fs=require('node:fs/promises'),path=require('node:path');
  const entries=await fs.readdir(dir,{withFileTypes:true}).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
  const read=async file=>fs.readFile(file,'utf8').then(JSON.parse).catch(e=>{if(e.code!=='ENOENT')throw e;});
  for(const version of entries){
    if(!version.isDirectory()||!(/^[0-9a-f]{16}$/.test(version.name)))continue;
    const base=path.join(dir,version.name);
    const receipt=await read(path.join(base,'火山任务.json'));
    if(!receipt||await read(path.join(base,'火山结果.json')))continue;
    const region=await read(path.join(base,'字幕框.json'));
    if(receipt.terminal||!receipt.id||!region||regionHash(region)!==version.name||
      receipt.token!==clipId+version.name)throw Error('已发现原火山回执，需人工核对，未重新提交');
    return {region,id:receipt.id};
  }
}
module.exports.openReceipt=openReceipt;
