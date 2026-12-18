const fs=require('fs/promises'),path=require('path'),crypto=require('crypto');
module.exports=async function read(root,workspace,query,tid){
 const folder=path.join(root,'qc-readonly',crypto.createHash('sha256').update(workspace).digest('hex'));
 const files=await fs.readdir(folder).catch(e=>{if(e.code==='ENOENT')return [];throw e});
 const items=[];
 for(const file of files){
   if(!/^\d+-\d+-(ad|all)\.json$/.test(file))continue;
   const d=JSON.parse(await fs.readFile(path.join(folder,file),'utf8'));
   if(d.workspace!==workspace)continue;
   for(const r of d.items){
     if(tid?r.taskId!==tid&&r.candidateTask!==tid:![r.account,r.plan,r.id,r.material].includes(query))continue;
     items.push({...r,official:true,category:r.title||'视频素材',source:'千川 API · '+(d.mode==='all'?'全域素材':'指定素材建议'),readDate:d.readDate,warnings:d.warnings});
   }
 }
 return items.sort((a,b)=>b.readDate.localeCompare(a.readDate));
};