'use strict';
process.env.SHOTFLOW_V11='1';
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),os=require('node:os'),fs=require('node:fs');
const editor=require('../edit-choices'),planner=require('../adaptive-planner');
const {qualifies}=require('../picture-review');
const {indexAssets}=require('../adaptive-windows');
const {scopeFor}=require('../production-v9');
const {bootstrap}=require('../studio-v11');
const {searchProgress}=require('../search-progress');
const {limits}=require('../joint-planner');
const {route}=require('../review-priority');
const band={lower:22,upper:28,target:25};
const candidate=(id,frames=150)=>({asset:{id},key:id+'@15',pos:15,min:0,max:30,interval:{key:id,start:.5,end:.5+frames/30},score:93,uid:id});
const group=(id,start=60,length=150)=>({action:start,start,end:start+length,length,variant:'full',brief:'动作',approved:[],choices:[candidate(id,length)],pending:[],shots:[{id,text:'素材'}]});
const pin={assetId:'A',sourceRange:{start:2,end:7},pickMode:'pin',sourceStart:20/30};
test('合并两套记录只做一次，保留不同对标的手动锁定，不放回已停用或缺失素材',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'jingce11-'));
  t.after(()=>fs.rmSync(root,{force:true,recursive:true}));
  const write=(name,x)=>fs.writeFileSync(path.join(root,name),JSON.stringify(x));
  const base=(id)=>({workspaceId:'遮瑕液',libraryRoot:root,assetsByWorkspace:{},assets:[],jobs:[{id,type:'render-batch'}],
    benchmark:{id,sourceFingerprint:id},drafts:{'benchmark-workflow:遮瑕液':{benchmarkId:id,scenes:[{retainOriginal:true}]}}});
  const old=base('first');old.assets=[{enabled:true,id:'missing',path:path.join(root,'none')},{enabled:false,id:'off',path:path.join(root,'state.json')}];
  write('state.json',old);fs.utimesSync(path.join(root,'state.json'),10,10);write('state-ph-v10.json',base('second'));
  bootstrap(root);
  const read=()=>JSON.parse(fs.readFileSync(path.join(root,'state-v11.json')));
  const s=read();
  assert.equal(s.benchmark.id,'second');assert(s.savedBenchmarks['遮瑕液'].first.draft.scenes[0].retainOriginal);
  assert.equal(s.assets.length,0);assert.equal(s.jobs.length,2);assert(s.jobs.every(j=>j.legacy&&j.resumeDisabled));
  write('state.json',base('third'));bootstrap(root);assert.deepEqual(read(),s);
  for(const materialScope of ['ph','all','local-ph'])assert.equal(scopeFor({materialScope}),'all');
});
test('手选精确起点，排除重叠窗口，不能拿未审核的指定画面交付',()=>{
  const g=group('A'),overlap=group('B',80);
  const [s]=editor.bind([g,overlap],[pin]);assert.deepEqual(s,pin);
  assert(overlap.locked);assert.equal(g.choices[0].pos,20);assert(g.choices[0].manual);
  const rows=planner.schedules([g],600,band,'approved');
  assert(rows.every(r=>!r.pass));
  assert.equal(editor.missing([g],rows[0].picks).length,1);
  g.approved=g.choices;
  const approved=planner.schedules([g],600,band)[0];assert(approved.pass);
  assert.deepEqual(editor.missing([g],approved.picks),[]);
  const plan=planner.buildPlan([g],approved.picks,[],600);
  assert.deepEqual(editor.choices(plan),[pin]);
  assert.throws(()=>editor.bind([group('B')],[pin]),/指定素材/);
  assert.throws(()=>editor.bind([group('A')],[{...pin,sourceStart:2}]),/指定素材/);
  assert.throws(()=>editor.bind([{...group('A'),locked:true}],[pin]),/保护/);
});
test('混合素材只检索无叠字的独立完整子动作，口型标签保留给配乐筛选',()=>{
  const valid={start:3,end:6,speaking:false,overlay:false,complete:true,action:'打开笔盖'};
  const actions=[valid,...[{speaking:true,start:1},{overlay:true},{complete:false},{speaking:undefined,start:2},{end:11}].map(r=>({...valid,...r}))];
  const a={id:'a',path:'library',enabled:true,duration:10,segments:[{start:0,end:10,overlay:true,speaking:true,actions}]};
  assert.deepEqual(indexAssets({benchmark:{path:'original'},assets:[a]}).map(r=>[r.min,r.end,r.speaking]),
    [[90,180,false],[30,180,true],[60,180,true]]);
});
test('只差九帧时优先复核可补足的完整动作，不改原片时钟或验收下限',()=>{
  const lo=limits(5991,band).lo;assert.equal(lo,1319);
  const g=group('existing',50,lo-9),extra=group('new',1800,78);
  g.approved=g.choices;
  const added={g:extra,c:extra.choices[0]},spare={g,c:candidate('alternate',lo-9)};
  assert.deepEqual(route([g,extra],[spare,added],5991,band,[],10),[added]);
  assert.equal(extra.approved.length,0);
});
test('并集上限扣除重叠和锁定，未达标时同位置备选不能重置停滞计数',()=>{
  const report={},p=searchProgress(report,1200,300,10),a=group('a'),b=group('b',70),c=group('c',500);
  c.locked=true;p.measure([a,b,c],g=>g.choices,0);
  assert.equal(report.ceilingFrames,150);assert(report.insufficient);
  for(let i=0;i<6;i++)p.advance(0,false,true);
  assert.equal(p.phase(),'refill');
  p.advance(300,false);p.advance(300,false,true);assert.equal(report.idleRounds,0);
  assert.match(editor.failureSummary(['重复 · a','字幕 · b','字幕 · c']),/^字幕（2）/);
});
for(const count of [5,10])test('同位置换素材，'+count+' 条模拟编排全量两两比较，不放宽动作和时长',()=>{
  const gs=[group('x',60),group('y',480),group('z',890)];
  for(const [i,g] of gs.entries())g.approved=Array.from({length:count},(_,j)=>candidate(i+'-'+j));
  const rows=Array.from({length:count},(_,n)=>planner.schedules(gs.map(g=>({...g,approved:[g.approved[n]]})),1800,band)[0]);
  const selected=planner.jointSelection(gs,rows,[],count);assert.equal(selected.length,count);
  for(const [i,r] of selected.entries())for(const other of selected.slice(0,i)){
    const d=planner.estimate(r.parts,other.parts);assert.equal(d.shifted,0);assert(qualifies(d));
  }
});
test('切点首字须逐帧一致，新时间只作用在渲染轨，不能覆盖人工锁定或前句',async t=>{
  const {checkLeads,alignTrack}=require('../ph-caption-recheck');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'jingce11-edge-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const cue={start:36.625,end:37.125,text:'第一',confidence:.998};
  let missing=false;
  const ctx={benchmark:{sourceFingerprint:'one',cutTimes:[1096/30]},productionScenes:[],
    timingReport:{units:[{subtitleCues:[cue]}]},phPixels:{root,run:async()=>({code:0,stdout:JSON.stringify([
      [1096,1097,1098,1099].filter(n=>!missing||n!==1097).map(frame=>({frame,x:.5,y:.78,width:.14,size:.05,confidence:.99,highlightColor:'#FFE34E'}))
    ])})}};
  await checkLeads(ctx);
  const proof=ctx.phCaptionEvidence.leads;
  assert.equal(alignTrack([cue],[],proof)[0].start,1096/30);
  assert.equal(alignTrack([{start:35,end:36.59,text:'上句'},cue],[],proof)[1].start,cue.start);
  assert.equal(cue.start,36.625);
  delete ctx.phCaptionEvidence;ctx.productionScenes=[{start:36,end:38,retainOriginal:true}];
  await checkLeads(ctx);assert(!ctx.phCaptionEvidence);
  ctx.productionScenes=[];ctx.benchmark.sourceFingerprint='two';missing=true;
  await checkLeads(ctx);assert(!ctx.phCaptionEvidence);
});
test('否决项与说明不一致必须补证，真实人物错接不得误认为矛盾',()=>{
  const {auditConflict}=require('../public/delivery');
  const row={veto:['人物错接'],passed:false,reason:'属于跨场景、跨人物的独立卖点切换，未强行接续同一动作。'};
  assert(auditConflict(row));assert.equal(auditConflict({...row,reason:row.reason+'但下一处中途插入另一位人物'}),'');
});
test('移位脱妆要求显式的持妆实验，普通眼下上妆不得混入',()=>{
  const {direct}=require('../ph-direction'),{rankRanges}=require('../adaptive-windows');
  const intent=direct({},'也不会出现移位脱妆的问题','demo');
  assert(intent.wearTest);
  const g={start:10,end:88,length:78,intent};
  const a={enabled:true,path:'co',id:'one',duration:3,segments:[{start:0,end:3,overlay:false,description:'指腹在眼下涂抹遮瑕液，均匀推开'}]};
  assert.equal(rankRanges(g,indexAssets({benchmark:{path:'reference'},assets:[a]})).length,0);
});
test('保留原画跨过三句只标一段，切回自动不改变区间外的人工锁定',()=>{
  const keeps=(start,end)=>({pickMode:'keep',locked:true,keepOriginal:true,sourceRange:{start,end}});
  const original=(start,end,locked=false)=>({keepOriginal:true,locked,sourceRange:{start,end},duration:end-start});
  const plan=[original(0,4,true),original(4,6),original(6,9),original(9,12),original(12,14,true)];
  editor.applyKeeps(plan,[keeps(5,10)]);
  assert.deepEqual(editor.choices(plan),[keeps(5,10)]);
  assert.deepEqual(plan.map(s=>s.duration),[4,1,5,2,2]);
  assert.deepEqual(plan.filter(s=>s.locked&&!s.pickMode).map(s=>s.sourceRange),[{start:0,end:4},{start:12,end:14}]);
  assert.throws(()=>editor.applyKeeps([original(0,6),{...original(6,10),keepOriginal:false}],[keeps(5,8)]),/冲突/);
});
