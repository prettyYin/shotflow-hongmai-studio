'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs/promises'),os=require('node:os');
const {searchProgress,refillGaps,ceiling}=require('../search-progress');
const {inventory,supplyInventory,hasNewSupply}=require('../output-library');
const {cachedSource}=require('../ph-source-cache');
const {analyze}=require('../finished-materials');
const item=id=>({interval:{key:id},asset:{id}});
const group=(start,end,n=0)=>({start,end,approved:Array.from({length:n},(_,i)=>item('a'+i)),pending:[item('pending')]});
const options=g=>g.pending;
const target=g=>({g,c:g.pending[0],rank:50});

test('单条时长已够时只查实际被退回的剪点，跳过其他位置及字幕问题',()=>{
  const gaps=[{start:0,end:3},{start:3,end:5},{start:5,end:6,reason:'原片字幕样式未通过复核'}];
  assert.deepEqual(refillGaps(gaps,[],[{start:3,end:6}]),[gaps[1]]);
  assert.deepEqual(refillGaps(gaps,[],[]),[]);
});

test('上限只统计可选完整镜头，重叠、同一位置多来源、空选区与锁定均不虚增',()=>{
  const groups=[group(10,70,9),group(10,70),group(50,110),group(70,98),{...group(0,10),locked:true},
    {...group(110,200),pending:[]},group(205,220)];
  assert.equal(ceiling(groups,200,options),88);
  const r={},p=searchProgress(r,200,90,5);
  p.measure(groups,options,60);
  assert.equal(r.insufficient,true);
  groups.push(group(98,100));
  p.measure(groups,options,60);
  assert.equal(r.insufficient,false);
});
test('覆盖不足时跳过已有备选，真实解锁可达标的组合仍可换源',()=>{
  const full=group(0,100,9),gap=group(100,120),report={};
  const p=searchProgress(report,600,132,5);
  p.measure([full,gap],options,100);
  const queue=[{...target(full),onPath:true},target(gap)];
  assert.deepEqual(p.select({queue,frames:120},[full],100,5).map(t=>t.g),[gap]);
  p.measure([full,gap,group(120,140)],options,100);
  assert.equal(p.select({queue,frames:140,route:1},[full],100,5).length,2);
  assert.equal(p.select({queue,frames:140,route:1},[full],100,0).length,0);
});
test('连续三轮停滞转向新来源，保留第七轮增量，未增加时长则停，旧位置重新过审不重置',()=>{
  const g=group(0,160),r={},p=searchProgress(r,4866,1071,5);
  p.measure([g],options,0);
  for(const frames of [0,151,151,151,151])p.advance(frames,false);
  assert.equal(p.phase(),'fresh');
  g.assessedOrigins=new Set(['pending']);
  const projection={queue:[target(g)]};
  assert.equal(p.select(projection,[],151,1).length,0);
  g.assessedOrigins.clear();
  assert.equal(p.select(projection,[],151,1).length,1);
  p.advance(151,false);p.advance(311,false);
  assert.equal(p.phase(),'ranked');
  for(const frames of [151,311,311,311,311,311])p.advance(frames,false);
  assert.equal(p.phase(),'refill');
  assert.equal(p.select(projection,[],311,5).length,0);
  p.reset();
  assert.equal(p.select(projection,[],311,5).length,1);
});
test('达到下限后仍允许同位置不同来源，满足深度则让位给新位置',()=>{
  const r={},p=searchProgress(r,600,120,5),a=group(0,120,1),b=group(120,240,3);
  p.measure([a,b],options,240);
  assert.deepEqual(p.select({queue:[target(b),target(a)]},[a,b],240,5).map(t=>t.g),[a]);
  for(let i=0;i<3;i++)p.advance(240,false);
  p.advance(240,true);
  assert.equal(p.phase(),'ranked');
});
test('补料只查真正缺失的画面，字幕问题不再发起找片',()=>{
  const gaps=[{start:0,end:1},{start:1,end:3,reason:'缺少准确的原句字幕时间'},
    {start:3,end:5},{start:5,end:10},{start:10,end:15,reason:'原片字幕样式未通过复核'}];
  assert.deepEqual(refillGaps(gaps,[{start:0,end:30}]),[gaps[3],gaps[2]]);
});
test('镜头描述刷新和历史记录字段变化不会误触自动续剪，实际新入库或文件替换会触发',()=>{
  const a={id:'a',signature:'v1',enabled:true,segments:[{description:'原版'}]},ctx={assets:[a]};
  const old={inventory:inventory(ctx)},recipe={...old,supplyInventory:supplyInventory(ctx)};
  a.segments[0].description='复核更新';
  assert.notDeepEqual(inventory(ctx),old.inventory);
  assert(!hasNewSupply(old,ctx));assert(!hasNewSupply(recipe,ctx));
  ctx.assets.push({id:'b',enabled:false},{id:'c',offline:true,enabled:true});
  assert(!hasNewSupply(recipe,ctx));
  a.signature='v2';assert(hasNewSupply(recipe,ctx));a.signature='v1';
  ctx.assets[1].enabled=true;
  assert(hasNewSupply(recipe,ctx));assert(hasNewSupply(old,ctx));
});
test('缺料快查只复用相同文件版本的拆解缓存，未命中仍待拆解，无模型调用',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'sf-search-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const files=['one','two'].map(f=>path.join(dir,f));
  for(const file of files)await fs.writeFile(file,'abc');
  const ctx={workspaceId:'遮瑕液',libraryRoot:dir},deps={...ctx,model:'test',sourceCache:dir};
  const st=await fs.stat(files[0]);
  await cachedSource(files[0],st.size+':'+st.mtimeMs,deps,async()=>({clips:[],missing:[],rejected:[]}));
  const run=()=>analyze(files,ctx,{...deps,sourceHitsOnly:true,report:async()=>{},probe:async()=>assert.fail()});
  const r=await run();
  assert.equal(r.completedFiles,1);assert.equal(r.unprocessedFiles,1);assert.deepEqual(r.sourceFiles,[files[0]]);
  assert.deepEqual(r.failures,[]);
  await fs.appendFile(files[0],'d');
  assert.equal((await run()).unprocessedFiles,2);
});
test('自动补缺时 25 条未拆长片不启动识别，已拆片可复用，手动拆解仍可用',async t=>{
  const old=process.env.SHOTFLOW_V11;
  process.env.SHOTFLOW_V11='1';
  t.after(()=>{if(old==null)delete process.env.SHOTFLOW_V11;else process.env.SHOTFLOW_V11=old});
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'sf-local-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const files=Array.from({length:26},(_,i)=>path.join(dir,i+'.mp4'));
  for(const file of files)await fs.writeFile(file,'local');
  let probes=0,vision=0;
  const ctx={workspaceId:'遮瑕液',libraryRoot:dir};
  const deps={...ctx,sourceCache:dir,model:'test',report:async()=>{},apiKey:'mock',
    probe:async()=>{probes++;return {width:720,duration:10}}};
  t.mock.method(require('../library-vision'),'analyzeAsset',async()=>{vision++;return []});
  const manual=await analyze(files.slice(0,1),ctx,deps);
  assert.equal(manual.completedFiles,1);
  const auto=await analyze(files,ctx,{...deps,autoRefill:true,sourceHitsOnly:false});
  assert.deepEqual([probes,vision],[1,1]);
  assert.deepEqual([auto.completedFiles,auto.unprocessedFiles],[1,25]);
  assert.deepEqual(auto.sourceFiles,[files[0]]);
  assert.deepEqual(auto.failures,[]);
});
