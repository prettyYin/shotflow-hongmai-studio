'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const {tmpdir}=require('node:os');
const api=require('../framework-run');
const {framework}=require('../public/replacement-budget');
const {replacementTarget}=require('../original-production');
const policy={original:70,pair:80};

test('试剪与导出证据一致时只复用局部审核，实际像素或口播变化须重审',async t=>{
  const root=await fs.mkdtemp(path.join(tmpdir(),'j12-context-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const manifest=path.join(root,'m'),audit=path.join(root,'a');
  const scenes=[{start:2,end:5,text:'产品展示'}];
  const story=[{start:0,end:60},{start:60,end:150,type:'product'},{start:150,end:210}];
  const ctx={frameworkMode:true,productionScenes:scenes,story,benchmark:{sourceFingerprint:'ref'},assets:[{id:'a',signature:'sig'}]};
  const edit={start:60,end:150,id:'a',offset:0,audio:'benchmark'};
  await fs.writeFile(manifest,JSON.stringify({originalAudio:true,timeline:[{start:2,end:5,sourceId:'a',sourceStart:0,audioSource:'benchmark'}]}));
  await fs.writeFile(audit,JSON.stringify({frames:210,cadence_ok:true,audio_payload_unchanged:true,suspect_frames:[]}));
  const vote={scores:[25,25,20,15,10,5],uncertain:false,veto:[],reason:'动作完整自然'};
  let calls=0,changed=false;
  const reviewer=require('../continuity').reviewer({root,model:'test',apiKey:'test',controller:require('../vision-runtime').governor(),
    readFrames:async(file,ns)=>ns.map((_,i)=>Buffer.from((file==='export'&&changed?'new':'same')+'-'+i)),
    request:async()=>{calls++;return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(vote)}}]})}}});
  const preview=await reviewer.preview(ctx,[edit],async()=>({file:'trial',key:'x'}),[]);
  assert.ok(preview.passed,preview.reason);
  assert.equal(calls,1);
  const review=()=>reviewer.review(ctx,{manifest,audit,output:'export'},story);
  const final=await review();
  assert.ok(final.passed,final.reason);
  assert.equal(final.hits,1);
  assert.equal(calls,2);
  changed=true;
  assert.equal((await review()).hits,0);
  assert.equal(calls,4);
  scenes[0].text='使用方法';
  assert.ok((await review()).requests>=1);
});

test('整段供给上限按来源去重，重叠普通镜头不重复计时',()=>{
  const kol=(start,end)=>({creator:true,creatorKind:'kol',start,end,
    awaitingChoices:['a','b','b'].map(key=>({interval:{key}}))});
  const groups=[kol(77,427),kol(1485,1941),kol(3453,3796),kol(3956,4250),
    {start:3796,end:3956,approved:[{}]},{start:3800,end:3900,pending:[{}]},
    {start:0,end:4866,approved:[{}],locked:true}];
  const supply=api.supplyBound(groups,4866);
  assert.equal(supply.frames,966);
  assert.match(api.gapMessage(supply,1460),/4 个位置，共用 2 份素材.*16.47 秒/);
  assert.equal(api.gapMessage(supply,966),undefined);
});

test('服务器按全片重建门槛，保留手选，拒绝变更或超出范围的参数',()=>{
  const body={repeatPolicy:policy,requestedOutputCount:5,resolution:'1080',materialScope:'ph',
    locks:[{locked:true,sourceRange:{start:1,end:3}}],replacementBudget:{totalFrames:3000,lo:2,selection:['0-300']}};
  const plan=api.inputs(body);
  const band=replacementTarget(body);
  assert.equal(band.lo,900);
  assert.deepEqual(band.selection,['0-300']);
  assert.equal(body.materialScope,'all');
  const ctx={inventoryKey:'v1',sourceCatalog:{revision:'f1'},allowedRanges:[{id:'0-300'}]};
  const id=api.bind(body,ctx);
  api.remember(id,[{key:'a'}]);
  const retry={repeatPolicy:policy,requestedOutputCount:5,resolution:'1080',variants:[{plan}],planId:id};
  assert.equal(api.bind(retry,ctx,true),id);
  assert.deepEqual(ctx.preferredPlans,['a']);
  for(const delta of [{inventoryKey:'v2'},{sourceCatalog:{revision:'f2'}},{allowedRanges:[]}]){
    assert.throws(()=>api.bind({...retry},{...ctx,...delta},true),/变化/);
  }
  for(const delta of [{repeatPolicy:{...policy,pair:79}},{requestedOutputCount:1},{locks:[]}]){
    assert.throws(()=>api.bind({...retry,...delta},ctx,true),/变化/);
  }
  assert.throws(()=>api.normalize({repeatPolicy:policy,requestedOutputCount:11}),/1–10/);
  assert.throws(()=>api.inputs({...body,locks:[{locked:true}]}),/锁定/);
});

test('锁定画面计入重复度，成片互差不够仍可先交付第一条',()=>{
  const band=framework({original:90,pair:80},3000);
  const ctx={sourceCatalog:{lockedFrames:2550},allowedRanges:[{start:0,end:450}]};
  assert.equal(api.shortage(ctx,band,1),undefined);
  assert.match(api.shortage(ctx,band,10),/成片之间.*5.00/);
  ctx.sourceCatalog.lockedFrames=3000;
  assert.match(api.shortage(ctx,band,1),/原片.*10.00/);
});

test('已识别片段按视觉动作索引，源文件更新后失效，匹配缓存不共享可变对象',async t=>{
  const dir=await fs.mkdtemp(path.join(tmpdir(),'j12-stock-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,'source');
  await fs.writeFile(file,'one');
  const stat=await fs.stat(file);
  const a={id:'a',path:file,enabled:true,group:'手部',signature:stat.size+':'+stat.mtimeMs,
    segments:[{action:'点涂',area:'眼下',start:0,end:1,overlay:false,complete:true}]};
  const index=api.indexAsset(a);
  assert.ok(index.labels.includes('usage'));
  assert.equal(index,api.indexAsset(a));
  const ctx={frameworkMode:true,benchmark:{path:file,id:'b'},productionScenes:[],assets:[a]};
  ctx.inventoryKey=await api.inventoryKey(ctx);
  const rows=api.matching(ctx,()=>[{id:'x'}]);
  rows[0].id='y';
  assert.equal(api.matching(ctx,()=>assert.fail('重复匹配'))[0].id,'x');
  await fs.writeFile(file,'changed');
  assert.notEqual(await api.inventoryKey(ctx),ctx.inventoryKey);
  assert.equal(a.enabled,false);
});
