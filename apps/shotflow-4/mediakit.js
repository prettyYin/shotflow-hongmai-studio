'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const {randomUUID}=require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { setTimeout: sleep } = require('node:timers/promises');

const endpoint = 'https://mediakit.cn-beijing.volces.com/api/v1';

function signedUrl(value) {
  if (typeof value !== 'string') throw Error('火山未返回有效的视频地址');
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password) throw Error('火山返回的视频地址不可用');
  return value;
}

async function erase({ apiKey, dir, source, start, end, region, model, token, report, run, probe, ffmpeg,
  request = fetch, pause = sleep, allowSubmit=true, onAccepted, onCompleted, checkCurrent, maxPolls=600 }) {
  const original = path.join(dir, '原片段.mp4');
  const output = path.join(dir, '去字幕.mp4');
  const receipt=path.join(dir,'火山任务.json');
  async function api(route, body) {
    let response;
    try {
      response = await request(endpoint + route, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30000), redirect: 'error'
      });
    } catch { throw Error('连接火山 MediaKit 失败，请检查网络后重试'); }
    if (!response.ok) {
      if ([401,403].includes(response.status)) throw Error('火山认证失败，请检查 MediaKit API Key 及服务权限');
      throw Error('火山 MediaKit 请求失败（HTTP ' + response.status + '）');
    }
    const data = await response.json();
    if (data.success === false) throw Error('火山 MediaKit 未接受请求，请检查控制台的服务状态和任务记录');
    return data;
  }

  await fsp.mkdir(dir, { recursive: true });
  const saved=await fsp.readFile(receipt,'utf8').then(JSON.parse)
    .catch(error=>{if(error.code!=='ENOENT')throw error;});
  const resumable=saved?.token===token&&typeof saved?.id==='string'&&saved.id.length>0;
  if(saved&&(!resumable||saved.terminal))throw Error('原火山回执无法续查，已停止重发，请核对原任务');
  if(!resumable&&!allowSubmit)throw Error('需确认新去字幕任务');
  const saveReceipt=async value=>{
    const temp=receipt+'.'+randomUUID();
    try{await fsp.writeFile(temp,JSON.stringify(value),{mode:0o600});await fsp.rename(temp,receipt);}
    finally{await fsp.rm(temp,{force:true});}
  };
  if(resumable)await report(48,'继续检查已提交的火山任务 · '+saved.id);
  const prepare=async()=>{
    await report(8, '截取选中的原片段');
    const cut = await run(ffmpeg, ['-y', '-v', 'error', '-ss', String(start), '-i', source, '-t', String(end-start),
      '-map', '0:v:0', '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-threads', '2',
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart', original]);
    if (cut.code) throw Error('截取原片段失败');
    const sourceMeta = await probe(original);
    if (!sourceMeta.width || Math.abs(sourceMeta.duration - (end-start)) > .2) throw Error('截取片段的时长异常');

  };
  const submit=async()=>{
    await checkCurrent?.();
    await report(22, '上传选中的片段到火山');
    const ticket = (await api('/tools-sync/request-media-upload-url', {})).result;
    if (!ticket?.file_id?.startsWith('mediakit://') || ticket.method !== 'PUT') throw Error('火山未提供有效的直传凭证');
    const headers = new Headers({'Content-Type':'video/mp4'});
    for (const entry of ticket.upload_headers || []) {
      if (entry.key && entry.value != null) headers.set(entry.key, entry.value);
    }
    headers.set('Content-Length', String((await fsp.stat(original)).size));
    const stream = fs.createReadStream(original);
    try {
      const upload = await request(signedUrl(ticket.upload_url), {
        method:'PUT', headers, body:stream, duplex:'half', signal:AbortSignal.timeout(180000), redirect:'error'
      });
      if (!upload.ok) throw Error('上传片段失败（HTTP ' + upload.status + '）');
      await upload.body?.cancel();
    } catch (error) {
      if (error.message.startsWith('上传片段失败')) throw error;
      throw Error('上传片段失败，请检查网络后重试');
    } finally { stream.destroy(); }

    // Subtitle mode in MediaKit only considers the lower half of the frame.
    const location = { top_left_x:region.x, top_left_y:region.y,
      bottom_right_x:Math.min(1,region.x+region.width), bottom_right_y:Math.min(1,region.y+region.height) };
    // Only this process may issue the paid POST. If the response is lost, leave
    // the intent on disk for reconciliation rather than retrying a possible charge.
    await checkCurrent?.();
    await fsp.writeFile(receipt,JSON.stringify({token,model,status:'submitting',submittedAt:new Date()}),{flag:'wx',mode:0o600});
    const { task_id: id } = await api('/tools/erase-video-subtitle-pro', {
      video_url:ticket.file_id, model_version:model, mode:region.y>=.5?'Subtitle':'Text',
      erase_ratio_location:[location], client_token:token
    });
    if (typeof id !== 'string' || !id) throw Error('火山未返回去字幕任务编号');
    await saveReceipt({id,token,model,acceptedAt:new Date()});
    return id;
  };
  await checkCurrent?.();
  if(!resumable||!fs.existsSync(original))await prepare();
  const id=resumable?saved.id:await submit();
  const localResult=(duration,billedSeconds)=>({original,output,cloudTaskId:id,duration,model,
    ...(Number.isFinite(billedSeconds)?{billedSeconds}:{})});
  await onAccepted?.({id,token,resumed:!!resumable});
  const sourceMeta=await probe(original);
  if(resumable&&fs.existsSync(output)){
    const meta=await probe(output);
    if(meta.width&&Math.abs(meta.duration-sourceMeta.duration)<=.2)
      return localResult(meta.duration,saved.billedSeconds);
  }
  await report(48, '火山正在识别并修复字幕区 · ' + id);
  let consecutiveErrors=0;
  for (let i=0; i<maxPolls; i++) {
    await pause(i<12?5000:i<40?15000:45000);
    let task;
    try{
      task=await api('/tasks/' + encodeURIComponent(id));
      consecutiveErrors=0;
    }catch(error){
      if(!/连接火山|HTTP (408|429|5\d\d)/.test(error.message)||++consecutiveErrors>8)throw error;
      await report(48,'火山查询暂时中断，稍后继续查询 · '+id);
      await pause(consecutiveErrors*3000);
      continue;
    }
    if(task.task_id&&task.task_id!==id)throw Error('火山回执编号不一致，已停止处理');
    if (['failed','canceled','cancelled','expired'].includes(task.status)){
      await saveReceipt({id,token,model,terminal:task.status});
      throw Error('火山处理未完成，请在 MediaKit 任务管理查看 ' + id);
    }
    if (task.status !== 'completed') continue;
    const billedSeconds=Number(task.result?.duration)>0?Number(task.result.duration):undefined;
    await saveReceipt({id,token,model,status:'completed',billedSeconds,receivedAt:new Date()});
    await onCompleted?.({id,billedSeconds});
    await checkCurrent?.();
    await report(86, '下载处理片段并检查时长');
    const temporary=path.join(dir,randomUUID()+'.download.mp4');
    try {
      const response = await request(signedUrl(task.result?.video_url), {
        signal:AbortSignal.timeout(180000), redirect:'error'
      });
      if (!response.ok || !response.body) throw Error('download');
      await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(temporary, {flags:'wx'}));
      const meta = await probe(temporary);
      if (!meta.width || Math.abs(meta.duration-sourceMeta.duration)>.2) throw Error('duration');
      await fsp.rename(temporary,output);
      return localResult(meta.duration,billedSeconds);
    } catch {
      throw Error('火山结果下载或视频校验失败，任务编号 ' + id);
    } finally {
      await fsp.rm(temporary,{force:true});
    }
  }
  throw Error('火山处理超时，已保留原任务编号，可继续查询 ' + id);
}

module.exports = { erase };
