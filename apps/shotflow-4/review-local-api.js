'use strict';
const path=require('node:path'), fs=require('node:fs/promises'),{spawn}=require('node:child_process');
const {promisify}=require('node:util'),execFile=promisify(require('node:child_process').execFile);
const pending=new Map();
function localReviews({python,root,taskDir,preview,json,workspace,outputs,port}) {
  const opts={windowsHide:true,timeout:120000,maxBuffer:16*1024*1024,env:{...process.env,PYTHONUTF8:'1'}};
  async function cues(folder,meta) {
    const file=path.join(folder,path.basename(meta.source));
    const stat=await fs.stat(file), fingerprint=stat.size+':'+stat.mtimeMs;
    const cache=path.join(folder,'scene-cues-v3.json');
    try{const data=JSON.parse(await fs.readFile(cache,'utf8'));if(data.fingerprint===fingerprint)return data}catch{}
    const timeline=JSON.parse(await fs.readFile(path.join(folder,'review-timeline-v1.json'),'utf8'));
    const video=await preview({path:file},false);
    const r=await execFile(python,['-B','-X','utf8',path.join(root,'review-cues.py'),video,String(timeline.interval),String(timeline.frames.length)],opts);
    const result={...JSON.parse(r.stdout),fingerprint};
    await fs.writeFile(cache,JSON.stringify(result));return result;
  }
  function query(id,body) {
    return new Promise((resolve,reject)=>{
      const child=spawn(python,['-B','-X','utf8',path.join(root,'review-feedback.py'),id],{windowsHide:true,timeout:35000});
      const chunks=[];let size=0;
      child.on('error',reject);child.stderr.resume();child.stdin.on('error',()=>{});
      child.stdout.on('data',chunk=>{size+=chunk.length;if(size>16000000)child.kill();else chunks.push(chunk)});
      child.on('close',code=>{
        try{if(code!==0)throw Error();resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))}
        catch{reject(Error('读取失败或同一编号的记录过多，请缩小表格范围。'))}
      });
      child.stdin.end(body);
    });
  }
  return async (req,res,url)=>{
    const p=url.pathname.split('/').pop();
    res.setHeader('Cache-Control','no-store');
    if(p==='feedback' && req.method==='POST'){
      if(req.headers.origin!=='http://'+req.headers.host || !['localhost:'+port,'127.0.0.1:'+port].includes(req.headers.host) || req.headers['x-shotflow-local']!=='review')return json(res,403,{error:'请在本机镜策内查询'});
      const id=url.searchParams.get('id')||'';
      if(!/^[a-zA-Z0-9_-]{1,64}$/.test(id))return json(res,400,{error:'请填写完整成片编号'});
      let data,source;
      if(url.searchParams.get('file')==='selected'){
        let bytes=0;const chunks=[];
        for await(const chunk of req){bytes+=chunk.length;if(bytes>12582912)return json(res,413,{error:'表格请控制在 12 MB 内'});chunks.push(chunk)}
        data=Buffer.concat(chunks);source='自选表格';
      }else{
        return json(res,400,{error:'请先在选择数据来源中选择需要查询的授权表格。'});
      }
      const result=await query(id,data);
      return json(res,result.error?400:200,{...result,source,id});
    }
    if(req.method!=='GET')return json(res,405,{error:'请求方式有误'});
    if(p==='recent'){
      const valid=outputs().filter(t=>t.type==='content-review-repair'&&t.partial&&t.reviewTaskId&&t.output&&t.workspaceId===workspace());
      const previews=await Promise.all(valid.map(t=>require('./review-receipt').summary(t).catch(()=>null)));
      return json(res,200,{workspaceId:workspace(),tasks:previews.filter(Boolean)});
    }
    const id=url.searchParams.get('taskId'),folder=taskDir(id);
    const meta=JSON.parse(await fs.readFile(path.join(folder,'metadata.json'),'utf8'));
    if(meta.workspaceId&&meta.workspaceId!==workspace())return json(res,409,{error:'请先切回原产品工作区'});
    if(p==='scene-cues'){
      if(!pending.has(folder))pending.set(folder,cues(folder,meta).finally(()=>pending.delete(folder)));
      return json(res,200,await pending.get(folder));
    }
    if(p==='resume'){
      const result={taskId:id,sourceName:meta.name,sourcePath:path.join(folder,path.basename(meta.source)),script:meta.transcript};
      await fs.access(result.sourcePath);
      const outputId=url.searchParams.get('output');
      if(outputId){
        const job=outputs().find(t=>t.id===outputId&&t.type==='content-review-repair'&&t.workspaceId===workspace()&&t.reviewTaskId===id);
        if(!job) return json(res,404,{error:'当前视频未关联该成片'});
        await fs.access(job.output);
        result.receipt=await require('./review-receipt').read(job);
        result.output=job.output;result.outputId=outputId;result.voiceMode=job.voiceMode;
        if(job.partial)result.edits=JSON.parse(await fs.readFile(path.join(path.dirname(job.output),'edits.json'),'utf8'));
      }
      return json(res,200,result);
    }
    return json(res,404,{error:'未找到该操作'});
  };
}
module.exports=localReviews;
