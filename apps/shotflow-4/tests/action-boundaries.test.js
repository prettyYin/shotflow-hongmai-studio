'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {conflict,filterResume}=require('../action-boundaries');
const {reviewer}=require('../continuity');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const shot={start:267,end:474,type:'demo'},face={...shot,visual:'手指点涂眼下，轻拍晕开'};
const full={start:267,end:474},insert={start:284,end:474};

test('检查保留侧首尾及两次替换之间的短闪，允许完整替换和独立产品特写',()=>{
  const err=conflict([face],[insert]);
  assert.equal(err.issueFrame,284);assert.deepEqual(err.targets,[284]);assert.match(err.reason,/0\.57/);
  assert.equal(conflict([face],[full]),undefined);
  assert.equal(conflict([face],[]),undefined);
  assert.ok(conflict([face],[{start:404,end:474}]));
  assert.ok(conflict([face],[{start:267,end:368}]));
  assert.ok(conflict([shot],[{start:267,end:415}]));
  assert.equal(conflict([shot],[{start:267,end:414}]),undefined);
  assert.equal(conflict([{...face,type:'product'}],[insert]),undefined);
  assert.equal(conflict([{...face,type:'creator'}],[insert]),undefined);
  assert.deepEqual(conflict([shot],[{start:368,end:474},{start:267,end:351}]).targets,[267,368]);
  assert.equal(conflict([face],[{start:270,end:474},{start:220,end:270}]),undefined);
  assert.equal(conflict([face],[{start:230,end:267},{start:474,end:505}]),undefined);
});
test('旧版审核通过也不能自动带入截断动作，保留独立合格行和源记录',()=>{
  const tasks=[2,4,5].map(versionNumber=>({versionNumber})),pairs=[{left:2,right:4},{left:4,right:5}];
  const approved=[insert,full,full].map(p=>({row:{parts:[p]}})),continuation={tasks,pairs,approved};
  assert.deepEqual(filterResume([face],continuation).map(x=>x.version),[2]);
  assert.deepEqual(continuation.tasks,tasks.slice(1));assert.deepEqual(continuation.approved,approved.slice(1));
  assert.deepEqual(continuation.pairs,[pairs[1]]);
  assert.equal(tasks.length,3);assert.equal(pairs.length,2);
  assert.deepEqual(filterResume([face],{tasks,pairs,approved,preserved:[]}),[]);
});
test('切点即使曾被标记安全，预审与成片审核仍在抽帧和外部请求前拦下',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'action-check-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const manifest=path.join(root,'m'),audit=path.join(root,'a');
  await fs.writeFile(manifest,JSON.stringify({originalAudio:true,timeline:[{start:284/30,end:474/30,sourceId:'A',sourceStart:0}]}));
  await fs.writeFile(audit,JSON.stringify({frames:474,cadence_ok:true,audio_payload_unchanged:true,suspect_frames:[]}));
  const never=()=>assert.fail('不得重复处理已知错误');
  const r=reviewer({root,model:'test',apiKey:'test',request:never,readFrames:never});
  const story=[{type:'hook',start:0,end:267},face];
  const before=await r.preview({story},[insert],never,[284]);
  const after=await r.review({},{manifest,audit,safeEdges:[284]},story);
  for(const a of [before,after]){
    assert.equal(a.passed,false);assert.ok(!a.deferred);assert.equal(a.requests,0);
    assert.deepEqual(a.intervals[0].veto,['动作截断']);assert.deepEqual(a.intervals[0].targets,[284]);
  }
});

test('只有指向同镜唯一切点的动作截断才追溯到提前报错的保留画面',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'action-target-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const story=[{type:'demo',start:0,end:300}];
  const run=async (origin,at,ctxStory=story)=>{
    const r=reviewer({root,model:origin+at,apiKey:'test',controller:require('../vision-runtime').governor(),
      readFrames:async (file,ns)=>ns.map(n=>Buffer.from('frame'+n)),
      request:async()=>({ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({
        scores:[25,24,15,15,10,5],reason:'抬手点涂时被切掉',veto:['动作截断'],uncertain:false,origin,at
      })}}]})})});
    const res=await r.preview({story:ctxStory,productionScenes:[]},[{start:120,end:210}],async()=>({file:'trial'}),[120,210]);
    assert.equal(res.passed,false);assert.ok(!res.deferred,res.reason);
    return res.intervals[0].targets;
  };
  assert.deepEqual(await run('splice',106/30),[120]);
  assert.deepEqual(await run('original',106/30),[]);
  assert.deepEqual(await run('edit',104/30),[]);
  assert.deepEqual(await run('splice',106/30,[{type:'demo',start:0,end:120},{type:'demo',start:120,end:300}]),[]);
});
