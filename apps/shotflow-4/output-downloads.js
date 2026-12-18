'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {spawn} = require('node:child_process');

// Accept only server-issued task IDs. A missing or blocked file cancels the whole request.
function resolveOutputs(ids, tasks, jobs, root, allowed) {
  const byId = new Map();
  for (const job of jobs) {
    if (job.type !== 'render-batch' || job.status === 'failed') continue;
    for (const task of [...job.result?.tasks || [], ...job.result?.previews || []]) byId.set(task.id, task);
  }
  for (const task of tasks) byId.set(task.id, task);
  const unique = [...new Set(ids)];
  if (!unique.length || unique.length > 500) throw Error('请选择 1–500 条视频');
  const base = fs.realpathSync(root) + path.sep;
  return unique.map(id => {
    const task = byId.get(id);
    const file = task?.output;
    if (!file || !allowed(file) || !fs.existsSync(file) || path.extname(file).toLowerCase() !== '.mp4' ||
        !fs.realpathSync(file).startsWith(base) || !allowed(fs.realpathSync(file)) || !fs.statSync(file).isFile())
      throw Error('视频已失效或含禁用素材，请刷新后重新选择');
    return file;
  });
}

// MP4 is already compressed. Stream ZIP64 directly to the browser without a temporary copy.
function streamZip(res, files, python) {
  const script = [
    'import json,sys,zipfile,os',
    'files=json.loads(sys.stdin.buffer.read())',
    'with zipfile.ZipFile(sys.stdout.buffer,"w",allowZip64=True) as z:',
    ' for n,file in enumerate(files,1): z.write(file,"%03d-%s"%(n,os.path.basename(file)))'
  ].join('\n');
  const child = spawn(fs.existsSync(python) ? python : process.platform === 'win32' ? 'python' : 'python3',
    ['-I','-c',script], {windowsHide:true,stdio:['pipe','pipe','ignore']});
  res.on('close',()=>{if(child.exitCode===null)child.kill()});
  const fail=()=>{
    if (res.destroyed || res.writableEnded) return;
    if (res.headersSent) return res.destroy();
    res.removeHeader('Content-Disposition');
    res.writeHead(500,{'Content-Type':'text/plain; charset=utf-8'});
    res.end('打包失败，请检查本地 Python 环境或单条下载');
  };
  child.on('error',fail);
  child.stdin.on('error',fail);
  child.stdin.end(JSON.stringify(files));
  res.setHeader('Content-Type','application/zip');
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent('镜策-'+files.length+'条视频.zip'));
  child.stdout.pipe(res,{end:false});
  child.on('close',code=>code===0&&res.headersSent?res.end():fail());
}
// The client may choose IDs only. Resolve both source and destination on the desktop.
async function saveCopies({ids,rows,root,allowed,blocked,choose}){
  if(!Array.isArray(ids)||ids.some(id=>typeof id!=='string'||!id))throw Error('请选择视频');
  const selected=[...new Set(ids)];
  const resolve=()=>{
    const entries=rows().filter(t=>['合格','检查版','重复度达标','重复度超限'].includes(t.deliveryStatus));
    const files=resolveOutputs(selected,entries,[],root,allowed);
    const byId=new Map(entries.map(t=>[t.id,t]));
    return files.map((file,i)=>({file,t:byId.get(selected[i])}));
  };
  resolve();
  const parent=await choose('选择批量保存视频的文件夹');
  if(!parent)return {cancelled:true};
  const items=resolve();
  for(const {file} of items)if(await blocked(file))throw Error('含禁用素材，请重新选择');
  const fsp=fs.promises;
  const folder=await fsp.mkdtemp(path.join(parent,'镜策-'+items.length+'条视频-'));
  const written=[];
  try{
    for(const [i,{file,t}] of items.entries()){
      const no=Number.isSafeInteger(t.versionNumber)?t.versionNumber:i+1;
      const label=t.deliveryStatus==='检查版'&&t.humanConfirmedAt?'检查版-人工已确认':t.deliveryStatus;
      const name=String(i+1).padStart(2,'0')+'-视频'+no+'-'+label+'.mp4';
      const dest=path.join(folder,name);
      const s=await fsp.stat(file);
      await fsp.copyFile(file,dest,fs.constants.COPYFILE_EXCL|fs.constants.COPYFILE_FICLONE);
      written.push(dest);
      if(!s.size||(await fsp.stat(dest)).size!==s.size)throw Error('视频复制不完整，请重新保存');
    }
    return {folder,count:items.length};
  }catch(error){
    await Promise.allSettled(written.map(f=>fsp.unlink(f)));
    await fsp.rmdir(folder).catch(()=>{});
    if(error.code==='ENOSPC')throw Error('保存位置空间不足，请更换文件夹');
    throw error;
  }
}
module.exports={resolveOutputs,streamZip,saveCopies};
