'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const declined=new Set(['质检拦截','处理后排重','入库排重']);
const known=new Set([...declined,'新处理通过','历史回收']);

// Read only local metadata. A different box, a replacement output or an in-flight
// task must be eligible for fresh checks. Never turn an old positive into an
// approval for a different video or bypass the explicit re-review workflow.
async function read(file){
  try{return JSON.parse(await fs.readFile(file,'utf8'));}
  catch(error){return error.code==='ENOENT'?null:undefined;}
}
async function folders(base,pattern){
  return (await fs.readdir(base,{withFileTypes:true}).catch(()=>[]))
    .filter(e=>e.isDirectory()&&pattern.test(e.name)).map(e=>e.name);
}

async function loadHistory(workspaceDir){
  const ledger=new Map();
  for(const dir of await folders(workspaceDir,/^候选预览-[0-9a-f-]+$/i)){
    const report=path.join(workspaceDir,dir,'本批核算.json');
    const info=await fs.stat(report).catch(()=>null);
    if(!info?.isFile())continue;
    const data=await read(report);
    if(data?.status!=='完成入库'||!Array.isArray(data.rows))continue;
    for(const row of data.rows){
      if(typeof row?.task!=='string'||!row.task||!known.has(row.status))continue;
      if(!ledger.has(row.task)||ledger.get(row.task).time<info.mtimeMs)
        ledger.set(row.task,{row,time:info.mtimeMs});
    }
  }

  async function previousFailure(clip){
    if(!ledger.size||!clip||!/^[a-f0-9]{24}$/i.test(clip.id))return;
    const base=path.join(workspaceDir,'成片批量拆解',clip.id);
    let held;
    for(const dir of [base,...(await folders(base,/^[a-f0-9]{16}$/i)).map(v=>path.join(base,v))]){
      const [record,receipt]=await Promise.all([read(path.join(dir,'火山结果.json')),read(path.join(dir,'火山任务.json'))]);
      if(record===null&&receipt===null)continue;
      if(!record?.cloudTaskId||receipt===undefined||receipt&&receipt.id!==record.cloudTaskId)return;
      const item=ledger.get(record.cloudTaskId);
      if(!item||!declined.has(item.row.status))return;
      const {row,time}=item;
      if(clip.name!==row.name||![clip.start,clip.end,row.start,row.end].every(Number.isFinite)||
         Math.abs(clip.start-row.start)>.001||Math.abs(clip.end-row.end)>.001)return;
      if(typeof record.output!=='string'||path.dirname(record.output)!==dir)return;
      const output=await fs.lstat(record.output).catch(()=>null);
      if(!output?.isFile()||!output.size||output.mtimeMs>time)return;
      held={id:clip.id,name:clip.name,start:clip.start,end:clip.end,action:clip.action,
        cloudTaskId:record.cloudTaskId,fromHistory:true,error:row.reason||row.status};
    }
    return held;
  }
  previousFailure.declinedTask=id=>{
    const item=ledger.get(id);
    return item&&declined.has(item.row.status)?item.row.reason||item.row.status:null;
  };
  return previousFailure;
}

module.exports={loadHistory};
