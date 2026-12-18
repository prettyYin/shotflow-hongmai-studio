'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {isolatedEdit,entryCut,previousCuts,cutId}=require('../review-recut');
const {inventory,revision}=require('../output-library');
const issue={passed:false,origin:'unresolved',veto:[],targets:[],score:89,uncertain:false,start:4,end:15};
const review={passed:false,intervals:[issue]};
const shot={start:195,end:375};
test('isolated score failure suggests one recut without blaming neighboring clips',()=>{
  assert.equal(isolatedEdit(review,[{start:0,end:195},shot,{start:375,end:531}]).part,shot);
  assert.equal(isolatedEdit(review,[shot,{start:375,end:401}]),undefined);
  assert.equal(isolatedEdit(review,[{start:0,end:195}]),undefined);
  for(const override of [{deferred:true},{passed:true},{overall:{passed:false}},{intervals:[issue,issue]}])
    assert.equal(isolatedEdit({...review,...override},[shot]),undefined);
  for(const override of [{veto:['画面']},{uncertain:true},{origin:'original'},{score:90},{score:null},{at:6},{issueFrame:180},{targets:[195]}])
    assert.equal(isolatedEdit({...review,intervals:[{...issue,...override}]},[shot]),undefined);
});
test('a displaced complete action keeps its three anchors and has to be reverified',()=>{
  const g={start:195,end:375,length:180,intent:{wholeAction:true}};
  const c={asset:{id:'A'},key:'A@30',min:0,max:45,pos:30,interval:{start:1,end:7},priorStrict:true,
    prior:true,localOK:true,conflicts:['b'],evidenceTimes:[1.3,3,6],evidence:{evidenceTimes:[1,3,6]}};
  const next=entryCut(g,c);
  assert.equal(next.pos,23);assert.equal(next.key,'A@23');
  assert.equal(next.uid,'195:375@A@23');assert.equal(c.pos,30);
  assert.deepEqual(next.evidenceTimes,c.evidenceTimes);
  for(const k of ['priorStrict','prior','localOK','conflicts','evidence'])assert.equal(next[k],undefined);
  for(const change of [{min:29},{asset:{creatorAudio:true}},{evidenceTimes:[1,2,6.95]},{evidenceTimes:[1,1,6]},{evidence:null}])
    assert.equal(entryCut(g,{...c,...change}),undefined);
  assert.equal(entryCut({...g,locked:true},c),undefined);
  assert.equal(entryCut({...g,tried:new Set([next.key])},c),undefined);
});
test('prior continuity failure is scoped to storyboard, asset revision, position and exact source frames',async t=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'recut-test-'));
  t.after(()=>fs.rm(folder,{recursive:true,force:true}));
  const manifest=path.join(folder,'receipt.json');
  await fs.writeFile(manifest,JSON.stringify({timeline:[{start:0,end:6.5},{start:6.5,end:12.5,sourceStart:1,sourceId:'A'}]}));
  const ctx={workspaceId:'X',productionScenes:[{id:'1',text:'a'}],benchmark:{id:'B'},assets:[{id:'A',signature:'stamp',enabled:true}]};
  const job={type:'render-batch',workspaceId:'X',benchmarkId:'B',status:'completed',recipe:{version:require('../public/delivery').VERSION,
    revision:revision(ctx),inventory:inventory(ctx)},result:{previews:[{manifest,continuity:review}]}};
  const cuts=await previousCuts([job,job],ctx);
  assert.deepEqual(cuts,[cutId(195,375,'A',30)]);
  assert.ok(!cuts.includes(cutId(195,375,'A',31)));
  assert.ok(!cuts.includes(cutId(195,320,'A',30)));
  for(const changes of [{workspaceId:'Y'},{productionScenes:[{id:'1',text:'b'}]},{assets:[{...ctx.assets[0],signature:'changed'}]},{assets:[]}])
    assert.deepEqual(await previousCuts([job],{...ctx,...changes}),[]);
  await fs.unlink(manifest);
  assert.deepEqual(await previousCuts([job],ctx),[]);
});

test('negative edit metadata survives successful replacement without retaining the rejected video',async()=>{
  const ctx={workspaceId:'X',productionScenes:[],benchmark:{id:'B'},assets:[{id:'A',signature:'stamp',enabled:true}]};
  const r={source:'A',sourceFrame:20,start:4,end:7,cutFailure:'edit'};
  const job={type:'render-batch',workspaceId:'X',benchmarkId:'B',status:'completed',recipe:{version:require('../public/delivery').VERSION,
    revision:revision(ctx),inventory:inventory(ctx)},result:{repairs:[r,{...r,sourceFrame:40,cutFailure:null}],tasks:[{}],previews:[]}};
  assert.deepEqual(await previousCuts([job],ctx),[cutId(120,210,'A',20)]);
});
test('backup depth counts distinct takes, holds apply to overlapping frames only',()=>{
  const {sourceDepth}=require('../review-recut');
  assert.equal(sourceDepth({approved:['a','a','a','b'].map((key,pos)=>({pos,interval:{key}}))}),2);
  const {conflict}=require('../review-holds'),a={id:'A',signature:'1'};
  const held=[{...a,start:30,end:90}];
  const check=(n,asset=a)=>conflict(held,{asset,start:120,end:121,sourceStart:n/30});
  assert.equal(check(0),undefined);assert.equal(check(90),undefined);
  assert.equal(check(1),held[0]);assert.equal(check(89),held[0]);assert.equal(check(55,{...a,signature:'2'}),undefined);
});
test('a verified bad range cannot re-enter through previous action approvals or fresh review',async t=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'held-cut-'));
  t.after(()=>fs.rm(folder,{recursive:true,force:true}));
  const asset={id:'N',signature:'1'};
  const cut={asset,start:65,end:68,sourceStart:1,benchmark:{sourceFingerprint:'B'}};
  await fs.writeFile(path.join(folder,'review-holds.json'),JSON.stringify([{...asset,start:29,end:31,reason:'口型不符'}]));
  const store=require('../review-store').createStore({root:folder,readFrames:async()=>assert.fail()});
  assert.match((await store.cached(cut)).decision,/口型不符/);
  assert.match((await store.review(cut)).decision,/口型不符/);
  assert.equal(await store.cached({...cut,sourceStart:2}),undefined);
});
test('reference graphics follow verified intervals, skip original and creator shots, reject injected tags',async t=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'titles-'));
  t.after(()=>fs.rm(folder,{recursive:true,force:true}));
  const {load,layer,overlaps}=require('../reference-title');
  const b={sourceFingerprint:'d'.repeat(64),width:100,height:200,duration:10};
  const fp=path.join(folder,'reference-titles',b.sourceFingerprint+'.json');
  await fs.mkdir(path.dirname(fp));
  const p={rect:[10,10,50,10],ranges:[[10,50],[70,105]],frames:300,fingerprint:b.sourceFingerprint,width:100,height:200,paths:[[[0,0],[21,1],[10,5]]]};
  await fs.writeFile(fp,JSON.stringify(p));
  const title=await load(folder,b),r={start:25,end:85,cues:[{}],item:{asset:{}}};
  assert.deepEqual(overlaps(title,r),[[25,50],[70,85]]);
  assert.deepEqual(overlaps(title,{...r,item:null}),[]);
  assert.deepEqual(overlaps(title,{...r,item:{asset:{creatorAudio:true}}}),[]);
  assert.deepEqual(overlaps(title,{...r,start:51,end:68}),[]);
  const script=layer(title,r,100,200,x=>Math.round(x*30));
  assert.match(script,/Dialogue: 1,0,25/);assert.match(script,/Dialogue: 1,45,60/);
  assert.doesNotMatch(script,/image|filename|png/);
  await fs.writeFile(fp,JSON.stringify({...p,paths:[[[0,0],[1,1],['Dialogue',0]]]}));
  await assert.rejects(load(folder,b),/栏目标题/);
  assert.equal(await load(folder,{...b,sourceFingerprint:'a'.repeat(64)}),undefined);
});
test('displayed shot count is independent of resegmentation and split captions',()=>{
  const {visualChange}=require('../original-production');
  const original=[{start:0,end:1},{start:1,end:2},{start:2,end:3},{start:3,end:4}];
  const parts=[{start:0,end:29},{start:29,end:32,item:{}},{start:32,end:44,item:{}},{start:44,end:60,item:{}},{start:60,end:120}];
  const change=visualChange(parts,5,original);
  assert.equal(change.replacedClips,2);assert.equal(change.totalClips,4);
  assert.equal(change.replacedClipPercent,50);assert.equal(change.replacedPercent,25.8);
});
test('unmodified review points are clickable without clearing global failure',()=>{
  const {reviewPoint}=require('../public/delivery');
  const a={frames:5991,overall:{passed:false,issueFrame:4987,veto:['产品错误']},intervals:[{start:7,end:17}]};
  assert.equal(reviewPoint(a).original,true);assert.equal(reviewPoint(a).time,4987/30);
  assert.equal(a.overall.passed,false);
  a.overall.issueFrame=300;assert.equal(reviewPoint(a).original,false);
  a.overall.issueFrame=null;assert.equal(reviewPoint(a),undefined);
});

test('合并复审段仅跳过能定位的动作截断，不连带其他素材、原片问题和争议判断',async t=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'failed-target-'));
  t.after(()=>fs.rm(folder,{recursive:true,force:true}));
  const manifest=path.join(folder,'m');
  await fs.writeFile(manifest,JSON.stringify({timeline:[{start:3,end:6,sourceId:'A',sourceStart:3},{start:6.5,end:12.5,sourceStart:1,sourceId:'A'}]}));
  const ctx={workspaceId:'X',productionScenes:[],benchmark:{id:'B'},assets:[{id:'A',signature:'stamp',enabled:true}]};
  const fail={...issue,origin:'edit',targets:[195],issueFrame:196,veto:['动作截断'],reason:'刚开始点涂就切走'};
  const run=extra=>previousCuts([{type:'render-batch',workspaceId:'X',benchmarkId:'B',status:'completed',
    recipe:{version:require('../public/delivery').VERSION,revision:revision(ctx),inventory:inventory(ctx)},
    result:{previews:[{manifest,continuity:{passed:false,intervals:[{...fail,...extra}]}}]}}],ctx);
  assert.deepEqual(await run({}),[cutId(195,375,'A',30)]);
  for(const extra of [{origin:'original'},{uncertain:true},{targets:[90,195]},{dispute:'需补证'}])assert.deepEqual(await run(extra),[]);
});
