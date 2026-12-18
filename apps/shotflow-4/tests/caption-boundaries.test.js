'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {guard}=require('../caption-boundaries');
const {conflict,filterResume}=require('../action-boundaries');
const {windows}=require('../adaptive-windows');
const {matchScenes}=require('../storyboard');
const {reviewer}=require('../continuity');
const {layout}=require('../original-production');
const {library}=require('../output-library');
const {governor}=require('../vision-runtime');
const {deliveryFault}=require('../public/delivery');
const line=(a,b,text='就这个三资堂的遮瑕液')=>({start:a/30,end:b/30,text,confidence:.99});
const cut={start:918,end:962},full={...cut,end:977};
function fixture(){
  return {benchmark:{id:'source',duration:36,cutTimes:[30.6,977/30],path:'ref',sourceFingerprint:'sample'},
    timingReport:{benchmarkId:'source',sourceFingerprint:'sample',units:[{subtitleCues:[line(918,977)]}]},
    story:[{id:1,start:0,end:918,type:'creator'},{id:2,...full,type:'product'},{id:3,start:977,end:1080,type:'speaker'}],
    productionScenes:[],assets:[{id:'asset',name:'包装',enabled:true,path:'clip',duration:4}]};
}
async function temp(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'caption-boundary-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));return dir;
}
test('同一行字幕的切入切回均检查，不采信剪短后的时间和其他原片的报告',()=>{
  const ctx=fixture(),check=guard(ctx);
  assert.equal(check(cut).issueFrame,962);
  assert.equal(check({start:937,end:977}).issueFrame,937);
  assert.equal(check(full),undefined);
  assert.equal(check({...cut,audio:'creator'}),undefined);
  ctx.timingReport.units[0].subtitleCues=[line(918,962),line(962,977,'就这个三资堂的遮瑕液！')];
  assert.equal(guard(ctx)(cut).issueFrame,962);
  ctx.timingReport.sourceFingerprint='different';
  assert.equal(guard(ctx)(cut),undefined);
});
test('相邻原片换句可按复测修正，不能把物理切点当成自动放行证明',()=>{
  const ctx=fixture();
  const left=line(918,984),right=line(984,1020,'最近工作熬夜比较多');
  ctx.timingReport.units=[{subtitleCues:[left,right]}];
  assert.ok(guard(ctx)(full));
  ctx.phCaptionEvidence={edges:[{old:left.end,next:right.start,left:left.text,right:right.text,edge:977/30}]};
  assert.equal(guard(ctx)(full),undefined);
  assert.equal(left.end,984/30);
  ctx.timingReport.units[0].timingEstimated=true;
  ctx.phCaptionEvidence.edges[0].edge=978/30;
  assert.equal(guard(ctx)(full).issueFrame,977);
});
test('无字幕证据也须保护开盒动作，完整动作及独立静物镜头仍可选',()=>{
  const ctx=fixture();
  assert.equal(conflict(ctx.story,[cut]),undefined);
  ctx.story[1].reason='手部拆开遮瑕液包装盒';
  assert.equal(conflict(ctx.story,[cut]).issueFrame,962);
  assert.equal(conflict(ctx.story,[full]),undefined);
});
test('同一达人署名段不穿插普通画面，其他段与独立人物整段不受影响',()=>{
  const ctx=fixture();
  ctx.productionScenes=[{start:30,end:32,visualDescription:'左侧“@小美 遮瑕技巧”'},
    {start:33,end:38,visualDescription:'左下角「＠小美」'}];
  const check=guard(ctx);
  assert.match(check(full).reason,/@小美/);
  assert.equal(check({start:900,end:1140,audio:'creator'}),undefined);
  assert.equal(check({start:240,end:380}),undefined);
  for(const s of ctx.productionScenes)s.visualDescription='顶部显示「小美爱用好物分享」';
  assert.match(guard(ctx)(full).reason,/标题/);
  assert.equal(guard({...ctx,referenceTitle:{ranges:[[900,1140]]}})(full),undefined);
});
test('人工锁跨入开盒末尾，规划阶段不能把前半截标为安全替换，旧批次也不沿用',()=>{
  const ctx=fixture();
  ctx.productionScenes=[{id:'p',...line(918,973),stage:'product',timingSource:'subtitle-sampling',subtitleText:line().text},
    {id:'next',...line(973,1080,'最近工作熬夜比较多'),retainOriginal:true}];
  const matched=matchScenes(ctx.productionScenes,ctx.assets,{original:true,automatic:true,rebuildSubtitles:true,useOriginalTiming:true});
  const proposals=windows(matched,ctx);
  assert.equal(proposals.some(g=>g.start===918),false);
  const prev={tasks:[{versionNumber:1},{versionNumber:2}],pairs:[],approved:[cut,full].map(p=>({row:{parts:[p]}}))};
  assert.equal(filterResume(ctx.story,prev,ctx)[0].issueFrame,962);
  assert.deepEqual(prev.tasks,[{versionNumber:2}]);
  const plan=[{id:'p',text:'产品',sourceRange:{start:30.6,end:962/30},assetId:'asset'}];
  assert.throws(()=>layout(plan,ctx),/拆开同一句/);
  const auto=layout(plan,ctx,{automatic:true,safeEdges:[962]});
  assert.ok(auto.every(p=>!p.item)&&auto.some(p=>p.fallback?.includes('同一句')));
});
test('真实检查版的预审、终审与成片库均拦截同句切回，不产生模型请求或改写旧文件',async t=>{
  const root=await temp(t),dir=path.join(root,'outputs','w','t');
  await fs.mkdir(dir,{recursive:true});
  const ctx=fixture(),fail=()=>assert.fail('不应送审或编码');
  const r=reviewer({root,model:'mock',apiKey:'mock',request:fail,readFrames:fail});
  const task={id:'t',workspaceId:'w',benchmarkId:'source',output:path.join(dir,'o.mp4'),diagnosticPreview:true,
    manifest:path.join(dir,'m'),audit:path.join(dir,'a'),safeEdges:[962],continuity:{technical:true,passed:true,score:93}};
  const data=JSON.stringify({originalAudio:true,timeline:[{start:30.6,end:962/30,sourceId:'asset',sourceStart:0}]});
  await fs.writeFile(task.manifest,data);await fs.writeFile(task.output,'test');
  await fs.writeFile(task.audit,JSON.stringify({frames:1080,cadence_ok:true,audio_payload_unchanged:true,suspect_frames:[]}));
  for(const x of [await r.preview(ctx,[cut],fail,[962]),await r.review(ctx,task,ctx.story)]){
    assert.equal(x.passed,false);assert.equal(x.requests,0);assert.ok(!x.deferred);
    assert.equal(x.intervals[0].issueFrame,962);assert.deepEqual(x.intervals[0].targets,[918]);
  }
  const lib=library(root,()=>true);
  await lib.init({workspaceId:'w',benchmark:ctx.benchmark,recognitionReports:{w:ctx.timingReport},tasks:[task]});
  const saved=lib.list('w')[0];
  assert.ok(deliveryFault(saved));assert.throws(()=>lib.confirmCheck('w','t',true),/字幕/);
  assert.equal(require('../public/result-ui').explain(saved,'检查版').at,962/30);
  assert.equal(task.captionIssues,undefined);assert.equal(await fs.readFile(task.manifest,'utf8'),data);
});
test('模型高分但遗漏切回依据不能放行，证据完整才通过',async t=>{
  const root=await temp(t),ctx=fixture();
  const proof=frames=>({frames,ok:true,reason:'产品与下一句衔接完整'});
  const run=async checks=>{
    const r=reviewer({root,model:'test-'+checks.length,apiKey:'test',controller:governor(),
      readFrames:async(f,ts)=>ts.map(n=>Buffer.from(f+n)),
      request:async()=>({ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({
        scores:[25,25,20,15,10,5],uncertain:false,reason:'正常',veto:[],edgeChecks:checks
      })}}]})})});
    return r.preview(ctx,[full],async()=>({file:'trial'}),[]);
  };
  const entry=proof([917,918]),exit=proof([976,977]);
  const incomplete=await run([entry]);
  assert.equal(incomplete.passed,false);assert.equal(incomplete.intervals[0].issueFrame,977);
  const complete=await run([entry,exit]);assert.ok(complete.passed,complete.reason);
});
