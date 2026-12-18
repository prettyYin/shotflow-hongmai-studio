'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {layout,styledAss}=require('../original-production');
const {reviewer}=require('../continuity');
const {governor}=require('../vision-runtime');

test('已验证的新切点只允许覆盖掉短尾，不能留下一帧原画或缩短锁镜',()=>{
  const asset={id:'x',path:'a',enabled:true,duration:4};
  const ctx={assets:[asset],benchmark:{duration:4,cutTimes:[2]}};
  const cut=(f,locked=false)=>[
    {id:'left',sourceRange:{start:0,end:f/30},keepOriginal:true},
    {id:'right',sourceRange:{start:f/30,end:4},assetId:'x',text:'展示',locked}
  ];
  assert.ok(!layout(cut(59),ctx,{automatic:true})[1].item);
  assert.ok(layout(cut(59),ctx,{automatic:true,safeEdges:[59]})[1].item);
  assert.ok(!layout(cut(61),ctx,{automatic:true,safeEdges:[61]})[1].item);
  assert.ok(!layout(cut(59,true),ctx,{automatic:true,safeEdges:[59]})[1].item);
});

test('字幕切换按帧对齐，同帧重叠及损坏文字拦截',()=>{
  const cue={text:'遮瑕',start:0,end:2/30,style:{x:.5,y:.8,size:.04,outline:.06,highlights:[0],emphasis:1.2,fontWeight:600}};
  const second={...cue,start:2/30,end:1,text:'柔软'};
  const text=styledAss([cue,second],720,1280);
  assert.equal(text.match(/0:00:00\.06/g).length,2);
  assert.throws(()=>styledAss([cue,{...second,start:0}],720,1280),/重叠/);
  assert.throws(()=>styledAss([{...cue,text:'���'}],720,1280),/损坏/);
});

test('复审按证据帧定位，允许安全切点且不能误退远处原片旁的素材',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'review-edge-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const task={manifest:path.join(dir,'m'),audit:path.join(dir,'a'),output:'out'};
  const timeline=[{sourceId:'one',start:1,end:3,sourceStart:0},{sourceId:'two',start:4,end:6,sourceStart:1}];
  const audit={cadence_ok:true,audio_payload_unchanged:true,frames:210,suspect_frames:[]};
  await fs.writeFile(task.audit,JSON.stringify(audit));
  await fs.writeFile(task.manifest,JSON.stringify({originalAudio:true,timeline}));
  const story=[{start:0,end:105},{start:105,end:210}],calls=[];
  const run=(decision,ctx={})=>{
    const r=reviewer({root:dir,controller:governor(),apiKey:'test',model:JSON.stringify(decision),
      readFrames:async(f,ns,w)=>{calls.push([w,ns.length]);return ns.map(n=>Buffer.from(String(n)))},
      request:async()=>({ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({
        scores:[25,25,20,15,10,5],veto:[],reason:'实拍画面',uncertain:false,...decision})}}]})})});
    return r.review(ctx,task,story);
  };
  assert.ok((await run({})).deferred);
  task.safeEdges=[30,90,120,180];
  assert.ok((await run({},{originalLocks:[{retainOriginal:true,start:2,end:2.1}]})).deferred);
  assert.equal(calls.length,0);
  assert.ok((await run({})).passed);
  assert.deepEqual(calls.filter(([w])=>w===224),[[224,4]]);
  const fault=await run({veto:['字幕冲突'],issueFrame:120,origin:'splice',at:1});
  assert.deepEqual(fault.intervals[0].targets,[120]);
  const old=await run({veto:['对比失真'],issueFrame:120,origin:'original'});
  assert.ok(!old.passed);
  assert.deepEqual(old.intervals[0].targets,[]);
  await fs.writeFile(task.manifest,JSON.stringify({audioMode:'exclusive-creator-source',originalAudio:false,
    timeline:[{...timeline[0],audioSource:'creator',evidence:{lipTimingOK:true}}]}));
  await assert.rejects(run({}),/原声/);
  await fs.writeFile(task.audit,JSON.stringify({...audit,creator_intervals:1,exclusive_audio_verified:true}));
  const creator=await run({});
  assert.ok(creator.passed&&creator.audioVerified&&!creator.originalAudio);
});

test('重复窗口共用画面 PTS 读取，时间顺序和重复帧均保留',async()=>{
  let calls=0;
  const {frameReader}=require('../vision-runtime');
  const read=frameReader({readTimeline:async()=>Array.from({length:8},(_,n)=>n/30),
    run:async(_,args)=>{
      calls++;
      const n=Number(args[args.indexOf('-frames:v')+1]);
      return {code:0,stdout:Buffer.concat(Array.from({length:n},(_,i)=>Buffer.from([255,216,10*calls+i,255,217])))};
    }});
  assert.deepEqual((await read('video',[0,.1,0])).map(x=>x[2]),[10,11,10]);
  assert.deepEqual((await read('video',[.1,0])).map(x=>x[2]),[11,10]);
  assert.equal(calls,1);
  assert.deepEqual((await read('video',[.1,.2,0])).map(x=>x[2]),[11,20,10]);
  assert.equal(calls,2);
});

test('修复一条原片脚本只重审受影响组，离线不把缺失证据当成通过',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'source-test-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const file=path.join(root,'source');
  await fs.writeFile(file,'placeholder');
  const scenes=Array.from({length:14},(_,i)=>({id:i,start:i,end:i+1,text:'手持产品展示'}));
  const ctx={workspaceName:'样品',benchmark:{path:file,cutTimes:scenes.map(s=>s.start)},productionScenes:scenes};
  let reads=0,calls=0;
  const service=reviewer({root,model:'test',apiKey:'test',controller:governor(),
    readFrames:async(_,ns)=>{reads++;return ns.map(n=>Buffer.from(String(n)))},
    request:async(_,args)=>{
      calls++;
      const rows=JSON.parse(args.body).messages[1].content.filter(i=>i.type==='text').map(i=>JSON.parse(i.text))
        .filter(s=>s.id!=null).map(s=>({id:s.id,type:'product',join:false}));
      return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({rows})}}]})};
    }});
  assert.ok((await service.source(ctx,420)).every(s=>s.type==='product'));
  assert.equal(calls,2);assert.equal(reads,2);
  scenes[12].text='修改第二个组';
  const cached=await service.source(ctx,420,true);
  assert.ok(cached[0].type==='product'&&cached[12].deferred);
  assert.equal(calls,2);assert.equal(reads,3);
  assert.ok((await service.source(ctx,420)).every(s=>s.type==='product'));
  assert.equal(calls,3);assert.equal(reads,4);
});
