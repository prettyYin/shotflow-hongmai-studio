'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const planner=require('../joint-planner');
const {batch}=require('../batch-engine');
const {createPictureReview,qualifies}=require('../picture-review');
const {governor,frameReader}=require('../vision-runtime');
const {reviewAction}=require('../library-vision');
const {replacementTarget,layout}=require('../original-production');

function data(n=20){
  const assets=[],matched=[];
  for(let i=0;i<n;i++){
    const id='s'+i,start=i*4,end=start+4;
    assets.push({id,path:__filename,enabled:true,duration:4,segments:[{start:0,end:4,overlay:false}]});
    matched.push({id,text:'展示产品',stage:'product',sourceRange:{start,end},locked:i>=16,
      candidates:[{id,sourceStart:0,sourceEnd:4,score:90,automaticEligible:true}],
      captionTiming:{cues:[{start,end,text:'产品'}]}});
  }
  const context={assets,benchmark:{path:'original',duration:n*4}};
  return {context,matched,groups:planner.groupsFor(matched,context)};
}
const band=replacementTarget({replacementTargetPercent:20});
test('5991 帧按整片计，20% 要 1199 帧，50% 不得越界',()=>{
  assert.deepEqual(planner.limits(5991,band),{lo:1199,hi:1377,goal:1198});
  assert.equal(planner.limits(5991,replacementTarget({replacementTargetPercent:50})).hi,2995);
});
test('同位置换素材按实际画面差异验收，错开位置仅为偏好',()=>{
  const {groups}=data(),a=groups.map(g=>g.choices[0]);
  const b=a.map(c=>c&&({...c,key:c.key+'2',interval:{...c.interval,key:c.interval.key+'other'}}));
  assert.equal(qualifies(planner.estimates(groups,a,b)),true);
  assert.equal(qualifies({frames:360,actions:3,shifted:0}),true);
  assert.equal(qualifies({frames:359,actions:5,shifted:0}),false);
  assert.equal(qualifies({frames:460,actions:2,shifted:0}),false);
  assert.equal(qualifies({frames:359,actions:3,shifted:2}),false);
  assert.equal(qualifies({frames:360,actions:2,shifted:2}),false);
  assert.equal(qualifies({frames:360,actions:3,shifted:2}),true);
});
test('连贯镜头整组保护，任何一个锁定则全部保留',()=>{
  const {matched,context}=data();
  matched[1].joinsPrevious=true;matched[1].locked=true;
  const [group]=planner.groupsFor(matched,context);
  assert.equal(group.shots.length,2);assert.equal(group.choices.length,0);
});
test('候选集足够时实际联合排出十套，每对都验证三个条件',()=>{
  const {groups}=data(),rows=[];
  for(let i=0;i<10;i++){
    const row=planner.search(groups,2400,band,rows,'choices',i)[0];
    assert.ok(row?.pass);assert.equal(row.frames,480);
    assert.equal(row.picks.slice(16).some(Boolean),false);
    for(const previous of rows)assert.ok(qualifies(planner.estimates(groups,previous,row.picks)));
    rows.push(row.picks);
  }
});
test('同一个原始来源的相交区间只使用一次',()=>{
  const {groups}=data(4);
  for(const g of groups)g.choices[0].interval.key='same';
  assert.equal(planner.search(groups,480,{target:50,lower:47,upper:50},[],'choices')[0].frames,120);
});
test('真实帧差计入动作和选区，连续动作不能拆开凑数',async()=>{
  const pics=createPictureReview({ffmpeg:'mock',run:async(_,args)=>{
    const name=args[args.indexOf('-i')+1],len=+args[args.indexOf('-frames:v')+1];
    return {code:0,stdout:Buffer.from(Array.from({length:576*len},(_,i)=>((i%24<12)===(name==='A'))?25:220))};
  }});
  const a=[{start:0,end:360,sourceStart:0,file:'A',replaced:false}];
  const b=[0,120,240].map(start=>({start,end:start+120,sourceStart:0,file:'B',replaced:true,group:start}));
  let d=await pics.detail(a,b);assert.ok(qualifies(d));assert.equal(d.seconds,12);
  b[1].group=0;d=await pics.detail(a,b);assert.equal(d.actions,2);assert.ok(!qualifies(d));
  assert.ok(await pics.duplicatesOriginal({file:'A',start:60,frames:120},{file:'A',start:0,frames:360}));
});
test('有喷水描述却没有脸颊水珠证据，补帧后仍防止误收',async()=>{
  const decision={matches:true,clean:true,complete:true,continuous:true,reason:'喷水',productOK:true,areaOK:true,toolOK:true,
    resultOK:true,adjacentOK:true,area:'脸颊',tool:'喷瓶',action:'喷雾',result:'有水',evidence:[1,3,7],checks:{}};
  let n=0;
  const run=()=>reviewAction({start:0,end:2,sourceStart:0,asset:{path:'B'},benchmark:{path:'A',duration:2},
    script:[{visual:'脸颊喷水后有水珠'}]}, {strict:true,readFrame:async()=>Buffer.alloc(1),inspect:async()=>false,
    request:async()=>{n++;return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(decision)}}]})}}});
  assert.match(await run(),/证据/);assert.equal(n,2);
  decision.checks.drops=7;assert.equal(await run(),null);
});
test('HTTP 500 退避三次后暂停，后续请求不再打到服务',async()=>{
  const waits=[],q=governor({sleep:async n=>waits.push(n)});
  await assert.rejects(q.perform(async()=>{throw Error('HTTP 500')}),/500/);
  await assert.rejects(q.perform(async()=>assert.fail()),/500/);
  assert.deepEqual(waits,[2000,5000,15000]);assert.equal(q.stats.calls,4);
});
test('抽帧按源 PTS 确定索引，60fps 时不会读取错误帧',async()=>{
  const batch=frameReader({readTimeline:async()=>Array.from({length:60},(_,n)=>n/60),run:async(cmd,args)=>{
    assert.match(args.join(' '),/eq\(n,30\)/);return {code:0,stdout:Buffer.from([255,216,0,255,217,255,216,1,255,217])};
  }});
  assert.equal((await batch('test',[0,.5]))[1][2],1);
});
function fixture(){
  const {matched,context}=data();let calls=0;
  const store={controller:governor(),cached:async()=>null,review:async()=>{calls++;return {evidence:{result:'完整动作'}}}};
  const pictures={compare:async()=>'different',duplicatesOriginal:async()=>false,detail:async()=>({frames:360,actions:3,shifted:2,seconds:12})};
  const dep={body:{replacementTargetPercent:20,requestedOutputCount:5},context,matched,report:async()=>{},store,pictures,
    cache:{subtitleStyles:new Map()},readStyles:async(b,r,items)=>Object.fromEntries(items.map(i=>[i.key,{verified:true,renderFont:{}}])),
    total:2400,render:async(plan,verified)=>{
      await verified.validate(layout(plan,context,{automatic:true,rebuildSubtitles:true}));
      if(!verified.diagnostic)await verified.after('export');
      return {diagnosticPreview:verified.diagnostic,output:'export'};
    }};
  return {dep,calls:()=>calls};
}
test('一批五条，候选只复核一次，最终逐对确认 10 次',async()=>{
  const {dep,calls}=fixture(),result=await batch(dep);
  assert.equal(result.tasks.length,5);assert.equal(result.pairs.length,10);assert.equal(calls(),16);
});
function localStrict(t,count=1){
  const old=process.env.SHOTFLOW_V11;
  process.env.SHOTFLOW_V11='1';
  if(old!=='1')t.after(()=>{if(old==null)delete process.env.SHOTFLOW_V11;else process.env.SHOTFLOW_V11=old});
  const f=fixture();
  Object.assign(f.dep.body,{replacementBasis:'replaceable',replacementBudget:{baseFrames:2400,totalFrames:2400},requestedOutputCount:count});
  return f;
}
test('严格逐镜先预排，已有四镜可交付就不再请求，缺镜才补审，保留验收规则',async t=>{
  for(const n of [4,1,0]){
    const {dep,calls}=localStrict(t);
    dep.store.cached=async c=>c.start<4*n?{decision:null,evidence:{result:'完整动作'}}:undefined;
    dep.replenish=()=>assert.fail('不应启动补料');
    const result=await batch(dep);
    assert.equal(result.stats.localMatch.frames,n*120);
    assert.equal(result.tasks.length,1);
    assert.equal(calls(),4-n);
  }
});
test('严格逐镜无可行组合时不盲审，显示缺口且有新入库素材后可接着排',async t=>{
  for(const recovered of [false,true]){
    const {dep,calls}=localStrict(t);
    const original=dep.matched;
    dep.matched=original.map((s,i)=>i?{...s,candidates:[]}:s);
    dep.context.sourceCatalog={};
    let lookups=0;
    dep.replenish=async(gaps,paused,search)=>{
      lookups++;assert.equal(calls(),0);assert.equal(search.focused,true);
      return {summary:{},matched:recovered?original:undefined};
    };
    const result=await batch(dep);
    assert.equal(lookups,1);
    assert.equal(calls(),recovered?4:0);
    assert.equal(result.tasks.length,recovered?1:0);
    if(!recovered)assert.match(result.stats.stopReason,/距下限还差 8.00 秒/);
  }
});
test('严格逐镜多条按可行组合补审，已达数量不复核全库，仍逐对验收',async t=>{
  const {dep,calls}=localStrict(t,5),result=await batch(dep);
  assert.equal(result.tasks.length,5);
  assert.equal(result.pairs.length,10);
  assert.ok(calls()>4&&calls()<16);
});
test('旧证据遇到服务故障仅供检查版，不能冒充正式通过',async()=>{
  const {dep}=fixture();
  dep.store.cached=async()=>({decision:null,legacy:true});
  dep.store.review=async()=>({deferred:'HTTP 500'});
  const result=await batch(dep);assert.equal(result.tasks.length,0);assert.equal(result.previews.length,1);
  assert.equal(result.stats.verifiedFrames,0);assert.equal(result.stats.newCoverageSeconds,0);
});
test('仅预览时严格遵守用户选中的位置，未选范围不能被替换',async()=>{
  const {dep,calls}=fixture();
  const plan=dep.matched.map((s,i)=>({...s,keepOriginal:i>0,assetId:i===0?'s0':'',sourceStart:0}));
  dep.body.variants=[{plan}];dep.body.replacementPreview=true;
  const result=await batch(dep);
  assert.equal(result.tasks.length,0);assert.equal(result.previews.length,1);assert.equal(calls(),1);
});
test('技术异常只进待重试，保留被退回的精确区间',async()=>{
  const {dep}=fixture();
  dep.store.review=async()=>({deferred:'HTTP 500'});
  const result=await batch(dep);
  assert.ok(result.retryQueue.some(r=>r.start===0&&r.end===4&&r.sourceStart===0&&r.reason==='HTTP 500'));
  assert.equal(result.stats.rejected,0);
});
test('额外可替换位置按区间时长结算，一个位置多条素材不重复加秒',async()=>{
  const {dep}=fixture();
  for(const s of dep.matched)s.candidates.push({...s.candidates[0]});
  const result=await batch(dep);
  assert.equal(result.stats.verifiedFrames,16*120);
  assert.equal(result.stats.newCoverageSeconds,64);
});
test('模型返回多个动作时保存每个动作在来源时间线上的证据',async()=>{
  const {analyzeAsset}=require('../library-vision');
  const actions=[{action:'点涂',result:'留下膏体',startFrame:1,processFrame:2,endFrame:4},
    {action:'推开',result:'覆盖',startFrame:5,processFrame:7,endFrame:9}];
  const [clip]=await analyzeAsset({path:'sample',duration:10},{product:'遮瑕液',ranges:[{start:1,end:8}],
    readFrames:async(_,t)=>t.map(()=>Buffer.from('jpeg')),request:async()=>({ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({clips:[
      {number:1,action:'点涂与推开',stage:'usage',overlay:false,description:'产品演示',actions}
    ]})}}]})})});
  assert.equal(clip.actions.length,2);
  assert.ok(clip.actions[0].evidenceTimes[2]<clip.actions[1].evidenceTimes[0]);
});
test('最终导出画面收敛时拦截重复版本',async()=>{
  const {dep}=fixture();
  dep.pictures.detail=async(a,b)=>a[0].file==='export'?{frames:0,actions:0,shifted:0,seconds:0}:{frames:360,actions:3,shifted:2,seconds:12};
  const r=await batch(dep);
  assert.equal(r.tasks.length,1);assert.ok(r.failures.length>0);assert.equal(r.pairs.length,0);
});

test('只合并已复核画面时恢复精确定位过的裁切点，旧版和未复核候选均不计入',async()=>{
  const {dep,calls}=fixture();
  dep.body.verifiedOnly=true;
  dep.body.requestedOutputCount=1;
  dep.context.assets.forEach(a=>{a.duration=6;a.segments[0].end=6;});
  dep.matched.forEach(s=>s.candidates[0].sourceEnd=6);
  dep.store.located=async()=>[{evidenceTimes:[.55,2.2,4.34]}];
  dep.store.cached=async cut=>cut.evidenceTimes&&cut.start<16?
    {decision:null,evidence:{evidenceTimes:cut.evidenceTimes}}:{decision:null,legacy:true};
  dep.store.locate=async()=>assert.fail('缓存汇总无需模型定位');
  dep.replenish=async()=>assert.fail('缓存汇总无需新增素材');
  const r=await batch(dep);
  assert.equal(r.tasks.length,1);assert.equal(r.stats.verifiedFrames,480);
  assert.equal(calls(),0);
});

test('本人年龄自述保留原出镜人，年龄段说明仍可复核',()=>{
  const {matched,context}=data(3);
  matched[0].text='我今年40岁了';matched[1].text='我今天四十岁了';matched[2].text='适合四十岁以上的姐妹';
  const g=planner.groupsFor(matched,context);
  assert.deepEqual(g.map(x=>x.choices.length),[0,0,1]);
  assert.match(g[1].reason,/本人年龄/);
});
test('ASS 字幕使用核实过的实际字重',()=>{
  const {styledAss}=require('../original-production');
  const captions=styledAss([{start:0,end:1,text:'遮瑕',style:{size:.04,x:.5,y:.7,outline:.07,highlights:[],
    fontFamily:'PingFang SC',fontFace:'PingFang SC Semibold',fontWeight:600}}],720,1280);
  assert.ok(captions.includes('\\fnPingFang SC\\b600\\fs'));
});

test('严格逐镜先分散复核，低收益时不会在每个位置并发三条备用',async()=>{
  const {dep}=fixture(),visits=[];
  for(const s of dep.matched.slice(0,16))for(const suffix of ['-a','-b','-c','-d']){
    const c=s.candidates[0],id=c.id+suffix;
    dep.context.assets.push({...dep.context.assets.find(a=>a.id===c.id),id});
    s.candidates.push({...c,id});
  }
  dep.store.review=async c=>{visits.push(c.start);return {decision:'不匹配'}};
  const result=await batch(dep);
  assert.equal(new Set(visits.slice(0,16)).size,16);
  assert.ok(visits.length<=32&&visits.length>=16);
  assert.equal(result.tasks.length,0);
});
