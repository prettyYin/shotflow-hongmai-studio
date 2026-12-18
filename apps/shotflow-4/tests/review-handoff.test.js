'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {spawn,execFileSync}=require('node:child_process');
const fs=require('node:fs/promises');
const {once}=require('node:events');
const path=require('node:path');
const net=require('node:net');
const os=require('node:os');

test('历史库成片送预审时保留同版字幕和原片，限制来源与商品工作区',
  {skip:process.env.SHOTFLOW_MEDIA_TESTS!=='1',timeout:60000},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'sf-handoff-'));
  const data=path.join(root,'data'),spaces=path.join(root,'spaces');
  const dir=path.join(data,'outputs','default','demo');
  const output=path.join(dir,'source.mp4'),subtitle=path.join(dir,'source.srt');
  let server;
  t.after(async()=>{
    if(server&&server.exitCode===null&&server.signalCode===null){
      const exit=once(server,'exit');
      server.kill();await exit;
    }
    await fs.rm(root,{recursive:true,force:true});
  });
  await fs.mkdir(dir,{recursive:true});
  await fs.mkdir(path.join(spaces,'other'),{recursive:true});
  execFileSync(process.env.FFMPEG_BIN||'ffmpeg',['-v','error','-f','lavfi','-i',
    'color=c=blue:s=144x256:d=1:r=30','-c:v','libx264','-pix_fmt','yuv420p',output]);
  const original=await fs.readFile(output);
  await fs.writeFile(subtitle,'1\n00:00:00,000 --> 00:00:01,000\n测试字幕\n');
  const task={id:'demo',workspaceId:'default',output,subtitle,duration:1};
  await fs.writeFile(path.join(data,'output-library-v11.json'),JSON.stringify([task]));
  const socket=net.createServer().listen(0,'127.0.0.1');await once(socket,'listening');
  const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));
  const base='http://127.0.0.1:'+port;
  server=spawn(process.execPath,['studio-v11.js'],{cwd:path.resolve(__dirname,'..'),
    env:{...process.env,JINGCE_PORT:String(port),SHOTFLOW_DATA_ROOT:data,SHOTFLOW_WORKSPACES_ROOT:spaces},
    stdio:['ignore','pipe','inherit']});
  await once(server.stdout,'data');
  const post=(route,body,workspace='default',origin=base)=>fetch(base+'/api/'+route,{
    method:'POST',headers:{Origin:origin,'Content-Type':'application/json',
      'X-ShotFlow-Workspace':workspace},body:JSON.stringify(body)});
  const send=(...args)=>post('content-review/handoff',{id:'demo'},...args);
  assert.equal((await post('workspace/use',{id:'default'})).status,200);
  assert.equal((await send('default','https://example.org')).status,403);
  assert.equal((await send('other')).status,409);
  assert.equal((await post('content-review/handoff',{id:'unknown',output})).status,404);
  const sent=await send(),result=await sent.json();
  assert.equal(sent.status,200,result.error);
  const dirReview=path.join(data,'content-review-uploads',result.taskId);
  const meta=JSON.parse(await fs.readFile(path.join(dirReview,'metadata.json'),'utf8'));
  assert.equal(meta.sourceTaskId,'demo');
  assert.equal(meta.workspaceId,'default');
  assert.deepEqual(meta.originalCues,[{start:0,end:1,text:'测试字幕'}]);
  assert.deepEqual(await fs.readFile(result.sourcePath),original);
  assert.notEqual(result.sourcePath,output);
  const get=route=>fetch(base+'/api/content-review/'+route+'?taskId='+result.taskId);
  const preview=await get('preview');
  assert.equal(preview.status,200);
  assert.ok((await preview.arrayBuffer()).byteLength);
  const draft='draft?key=content-review-demo&workspace=default';
  assert.equal((await post(draft,{draft:{taskId:result.taskId}})).status,200);
  assert.equal((await (await fetch(base+'/api/'+draft)).json()).draft.taskId,result.taskId);
  if(process.env.SHOTFLOW_REVIEW_OCR_TEST==='1'){
    const timeline=await get('timeline'),body=await timeline.json();
    assert.equal(timeline.status,200,body.error);
    assert.deepEqual(body.originalCues,meta.originalCues);
    assert.ok(body.frames.length);
  }
  assert.equal((await post('workspace/use',{id:'other'})).status,200);
  assert.equal((await send('other')).status,404);
  for(const route of ['preview','timeline','resume'])assert.equal((await get(route)).status,409,route);
  assert.deepEqual(await fs.readFile(output),original);
});
