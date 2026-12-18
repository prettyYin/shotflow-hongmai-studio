'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:wait}=require('node:timers/promises');

// Serve only a temporary library. Both the probe and the paid model are replaced.
async function fixture(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'jc-library-scan-'));
  const data=path.join(dir,'data'), root=path.join(dir,'clips'),products=path.join(dir,'products');
  await Promise.all([data,root,products].map(folder=>fs.mkdir(folder)));
  await fs.writeFile(path.join(data,'state-v11.json'),JSON.stringify({
    workspaceId:'default',libraryRoot:root,assets:[],jobs:[],tasks:[]
  }));
  const bootstrap=`
    const cp=require('node:child_process'),spawn=cp.spawn;
    const fs=require('node:fs'),path=require('node:path');
    const data=process.env.SHOTFLOW_DATA_ROOT;
    global.fetch=async()=>{throw Error('禁止外部请求')};
    cp.spawn=(command,args,options)=>command==='test-ffprobe'
      ?spawn(process.execPath,['-e','console.log(JSON.stringify({format:{duration:3},streams:[{width:720,height:1280}]}))'],options)
      :spawn(command,args,options);
    const vision=require(path.join(path.dirname(process.argv[1]),'library-vision'));
    vision.analyzeAsset=async asset=>{
      fs.appendFileSync(path.join(data,'calls'),asset.name+'\\n');
      await new Promise(resolve=>setTimeout(resolve,100));
      if(asset.name==='失败.mp4'&&!fs.existsSync(path.join(data,'retry')))throw Error('识别失败');
      if(asset.name==='空.mp4')return [];
      return [{start:0,end:2,description:'镜头'+asset.signature,stage:'product'}];
    };
    const http=require('node:http'),listen=http.Server.prototype.listen;
    http.Server.prototype.listen=function(port,host){
      return listen.call(this,0,host,()=>process.send(this.address().port));
    };
    require(process.argv[1]);
  `;
  const server=spawn(process.execPath,['-e',bootstrap,path.join(__dirname,'../server.js')],{
    env:{...process.env,SHOTFLOW_DATA_ROOT:data,SHOTFLOW_WORKSPACES_ROOT:products,
      PORT:'3263',SHOTFLOW_V11:'1',SHOTFLOW_PH_STUDIO:'1',ARK_API_KEY:'',FFPROBE_BIN:'test-ffprobe'},
    stdio:['ignore','ignore','inherit','ipc']
  });
  t.after(async()=>{
    if(server.exitCode===null&&server.signalCode===null){server.kill();await once(server,'exit')}
    await fs.rm(dir,{recursive:true,force:true});
  });
  const port=await new Promise((resolve,reject)=>{
    server.once('message',resolve);
    server.once('exit',code=>reject(Error('测试服务退出 '+code)));
  });
  function request(route,body,local=true){
    return new Promise((resolve,reject)=>{
      const req=require('node:http').request({hostname:'127.0.0.1',port,path:'/api/'+route,method:body?'POST':'GET',
        headers:{Host:'127.0.0.1:3263',Origin:local?'http://127.0.0.1:3263':'https://example.org',
          'Content-Type':'application/json','X-Shotflow-Workspace':'default'}},res=>{
        let raw='';res.setEncoding('utf8');
        res.on('data',chunk=>{raw+=chunk});
        res.on('end',()=>res.statusCode>=400?reject(Error(res.statusCode+' '+raw)):resolve(JSON.parse(raw)));
      });
      req.on('error',reject);req.end(body?JSON.stringify(body):undefined);
    });
  }
  const scan=()=>request('library/rescan',{identifyNew:true});
  const finish=async job=>{
    for(let i=0;i<200&&['queued','running'].includes(job.status);i++){
      await wait(20);job=(await request('job?id='+job.id)).job;
    }
    assert.equal(job.status,'completed',job.error);
    return job.result;
  };
  const calls=async()=>(await fs.readFile(path.join(data,'calls'),'utf8')).trim().split('\n').sort();
  return {request,scan,finish,calls,data,root};
}

test('扫描与模型识别分离，有密钥也不会自动提交，手动识别复用结果',async t=>{
  const {root,data,scan,request,finish,calls}=await fixture(t);
  const clip=path.join(root,'产品.mp4');
  await fs.writeFile(clip,'sample');
  await assert.rejects(request('library/rescan',{identifyNew:true},false),/403/);
  assert.equal((await request('library/rescan',{})).vision,undefined);
  const noKey=await scan();
  assert.equal(noKey.assets.length,1);
  assert.equal(noKey.vision.job,undefined);
  assert.match(noKey.vision.message,/本地扫描/);
  await assert.rejects(request('library/analyze',{all:true}),/API Key/);
  await fs.writeFile(path.join(data,'.ark-key'),'fixture');
  await fs.writeFile(path.join(root,'空.mp4'),'empty');
  await fs.writeFile(path.join(root,'失败.mp4'),'fail');
  const [a,b]=await Promise.all([scan(),scan()]);
  assert.equal(a.vision.job,undefined);assert.equal(b.vision.job,undefined);
  await assert.rejects(fs.access(path.join(data,'calls')),e=>e.code==='ENOENT');
  const first=await request('library/analyze',{all:true});
  assert.equal(first.job.assetCount,3);
  assert.equal((await request('library/analyze',{all:true})).job.id,first.job.id);
  const result=await finish(first.job);
  assert.equal(result.saved.length,2);
  assert.equal(result.failures.length,1);
  const after=await scan();
  assert.equal(after.vision.job,undefined);
  const original=after.assets.find(x=>x.path===clip);
  assert.equal(original.description,'镜头'+original.signature);
  assert.ok(after.assets.find(x=>x.name==='空.mp4').vision);
  assert.ok(after.assets.find(x=>x.name==='失败.mp4').visionFailure);
  assert.deepEqual(await calls(),['产品.mp4','失败.mp4','空.mp4']);
  await fs.writeFile(path.join(data,'retry'),'1');
  const retry=await request('library/analyze',{all:true});
  assert.equal(retry.job.assetCount,1);
  await finish(retry.job);
  await fs.writeFile(clip,'updated-sample');
  const changed=await scan();
  assert.equal(changed.vision.job,undefined);
  const action=await request('library/analyze',{all:true});
  assert.equal(action.job.assetCount,1);
  await finish(action.job);
  const latest=(await request('status')).assets;
  const next=latest.find(x=>x.path===clip);
  assert.notEqual(next.description,original.description);
  assert.equal(next.description,'镜头'+next.signature);
  assert.ok(latest.every(a=>a.vision&&!a.visionFailure));
  assert.equal((await scan()).vision.job,undefined);
  assert.deepEqual(await calls(),['产品.mp4','产品.mp4','失败.mp4','失败.mp4','空.mp4']);
});
