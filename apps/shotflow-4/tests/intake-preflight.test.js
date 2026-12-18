const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs/promises'),os=require('node:os');
const review=require('../finished-preflight');
const intake=require('../finished-materials');
const dup=require('../finished-duplicates');
const {erase}=require('../mediakit');

const clip={file:'/input.mp4',name:'input.mp4',signature:'abc',id:'source',action:'眼下点涂',
  start:12,end:16,stage:'usage',actions:[{action:'眼下点涂',area:'眼下',tool:'刷头',result:'覆盖',
  evidenceTimes:[12.1,13,15.8],matchIndex:{version:1}}]};
const box={x:.1,y:.7,width:.8,height:.1};
const fixture=async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'intake-test-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));return dir;
};
test('补跑和正式入库保留实际动作的三个片段内时间点，不使用越界或逆序的证据',()=>{
  const raw={...clip,actions:[...clip.actions,{action:'错误',evidenceTimes:[0,1,2]},
    {action:'倒序',evidenceTimes:[13,12,15]},{action:'跨界',evidenceTimes:[13,14,16]}]};
  const seg=intake.reviewedSegment(raw,{action:'眼周点涂展示',description:'眼下遮瑕',stage:'usage'},4);
  assert.equal(seg.action,'眼周点涂展示');
  assert.deepEqual(seg.actions,[{...clip.actions[0],evidenceTimes:[.1,1,3.8]}]);
  assert.deepEqual(intake.localActions(raw,3.5),[]);
  assert.equal(raw.actions[0].evidenceTimes[0],12.1);
});

test('精确预审不得省略动作证据、跨段或误擦保护区',()=>{
  assert.equal(review.validatePrecise(clip,clip).actions[0].tool,'刷头');
  for(const changes of [{actions:[]},{protectedOverlap:true},{start:11}]){
    assert.throws(()=>review.validatePrecise(clip,{...clip,...changes}));
  }
  assert.equal(review.validatePrecise(clip,{...clip,action:'包装展示',actions:[]}).action,'包装展示');
});

test('确认范围只含预审过的具体子段和框，一旦替换来源、区间或模型必须重新确认',()=>{
  const child={...clip,id:'sub',end:15};
  const item=review.offer(child,box,'遮瑕液','plan',clip.id);
  const job={workspaceId:'遮瑕液',analysisId:'plan',status:'completed',type:'finished-materials-import',result:{pending:[item]}};
  const env={workspaceId:'遮瑕液',plan:{id:'plan'},clips:[clip]};
  const resolve=keys=>review.authorizedOffers(job,keys,env);
  assert.deepEqual([...resolve([item.key]).keys()],['sub']);
  for(const keys of [[],undefined,[item.key,item.key],['fake']])assert.throws(()=>resolve(keys));
  assert.throws(()=>review.authorizedOffers(job,[item.key],{...env,workspaceId:'其他'}));
  for(const changes of [{region:{...box,y:.6}},{model:'x'},{clip:{...child,start:10}},{expanded:true}]){
    job.result.pending=[{...item,...changes}];assert.throws(()=>resolve([item.key]));
  }
  assert.throws(()=>review.offer(child,{...box,height:.3},'a','b'));
});

test('字幕移动分段按来源时间轴还原，子段可独立进入预审，不能当作已入库',async()=>{
  assert.deepEqual(review.subranges(clip,[{start:0,end:2},{start:2,end:4}]),[{start:12,end:14},{start:14,end:16}]);
  assert.throws(()=>review.subranges(clip,[{start:0,end:2},{start:1.8,end:3}]));
  const result=await intake.importBatch([clip],()=>intake.recoverChildren([clip,{...clip,id:'b'}],async c=>
    c.id==='b'?{id:c.id}:{id:c.id,saved:[],pending:[review.offer(c,box,'w','p')]}),async()=>{});
  assert.equal(result.saved.length,1);assert.equal(result.pending.length,1);assert.equal(result.pending[0].seconds,4);
});

test('本地任务达到并发上限时，已受理任务的云端轮询不占用本地预处理槽位',async()=>{
  const items=Array.from({length:12},(_,i)=>({...clip,id:i}));
  let active=0,peak=0,waiting=0;
  const result=await intake.importBatch(items,async(c,step)=>{
    peak=Math.max(peak,++active);
    await new Promise(r=>setImmediate(r));
    active--;step.release();waiting++;
    await new Promise(r=>setImmediate(r));return {id:c.id};
  },async()=>{},{maxInFlight:12});
  assert.equal(peak,6);assert.equal(waiting,12);assert.equal(result.saved.length,12);
});

test('跨文件识别缩放、时间偏移和不同剪辑长度，保留相同背景的不同动作',()=>{
  const video=(n,scale,offset,other=false)=>{
    const raw=Buffer.alloc(n*40*72);
    for(let t=0;t<n;t++)for(let y=0;y<72;y++)for(let x=0;x<40;x++){
      const u=(x-19.5)/scale, v=(y-35.5)/scale;
      const phase=(t-offset)*(other?-.45:.45);
      raw[(t*72+y)*40+x]=Math.round(123+55*Math.sin(.43*u+phase)+37*Math.sin(.48*v-.7*phase));
    }
    return dup.sampleSequence(raw);
  };
  const base=video(13,1,0);
  assert(dup.nearTake(base,video(17,1.08,2)));
  assert(dup.nearTake(video(13,1.08,0),video(13,1,0)));
  assert(!dup.nearTake(base,video(16,1,1,true)));
  assert(!dup.nearTake(base,dup.sampleSequence(Buffer.alloc(13*40*72,120))));
});

test('跨框续查只取原回执，丢失的收费响应不能触发上传',async t=>{
  const dir=await fixture(t),version=review.regionHash(box),root=path.join(dir,version);
  await fs.mkdir(root);await fs.writeFile(path.join(root,'字幕框.json'),JSON.stringify(box));
  const receipt=path.join(root,'火山任务.json'),token=clip.id+version;
  await fs.writeFile(receipt,JSON.stringify({token,status:'submitting'}));
  await assert.rejects(review.openReceipt(dir,clip.id),/未重新提交/);
  const args={apiKey:'fake',dir:root,source:clip.file,start:12,end:16,region:box,token,model:review.MODEL,report:async()=>{},pause:async()=>{},
    run:async()=>assert.fail('不能重切'),request:async()=>assert.fail('不能重发'),probe:async()=>({width:1080,duration:4})};
  await assert.rejects(erase(args),/停止重发/);
  await fs.writeFile(receipt,JSON.stringify({token,id:'old'}));
  assert.deepEqual(await review.openReceipt(dir,clip.id),{region:box,id:'old'});
  let polls=0,upload=false;
  const restored=await erase({...args,allowSubmit:false,run:async(_,argv)=>{await fs.writeFile(argv.at(-1),'local');return {code:0}},
    request:async(url,opts)=>{
      if(opts.method==='POST'||opts.method==='PUT')upload=true;
      if(url.endsWith('/tasks/old')){
        if(++polls<245)return Response.json({task_id:'old',status:'running'});
        return Response.json({task_id:'old',status:'completed',result:{video_url:'https://fixture.test/ok',duration:4.01}});
      }
      return new Response('fake output');
    }});
  assert.equal(upload,false);assert.equal(restored.billedSeconds,4.01);
  const saved=JSON.parse(await fs.readFile(receipt,'utf8'));assert.equal(saved.billedSeconds,4.01);assert(!JSON.stringify(saved).includes('https:'));
  assert.deepEqual(await erase({...args,allowSubmit:false}),restored);
});

test('只查回执模式没有回执时禁止截取上传',async t=>{
  const dir=await fixture(t);
  await assert.rejects(erase({dir,token:'other',allowSubmit:false,request:async()=>assert.fail('不能上传')}),/需确认/);
});
