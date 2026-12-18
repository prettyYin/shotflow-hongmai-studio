'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {compute,accepts}=require('../public/replacement-budget');
const {replacementTarget,limitCoverage,checkCoverage}=require('../original-production');
const {replaceableFrames}=require('../production-capacity');
const {schedules}=require('../adaptive-planner');
const {search,limits}=require('../joint-planner');

const total=3000,band=compute(30,300,total);
const body={replacementBasis:'replaceable',replacementTargetPercent:30,replacementBudget:band};
function parts(...durations){
  const timeline=[];
  let t=0;
  for(const [i,n] of durations.entries()){
    timeline.push({start:t,end:t+30});
    t+=30;
    timeline.push({start:t,end:t+n,item:{assetId:'a'+i,sourceStart:0,score:95,asset:{path:'a'+i}}});
    t+=n;
  }
  timeline.push({start:t,end:total});
  return timeline;
}
function group(start,length,score=92,id='s'+start){
  const c={asset:{quality:95,id},key:id,uid:id,min:0,max:0,pos:0,score,interval:{key:id,start:0,end:length/30}};
  return {start,end:start+length,length,action:start,variant:'full',approved:[c],choices:[c],pending:[]};
}

test('10 秒可换画面选 30% 优先 3 秒，常规 2–4 秒，完整动作最多 5 秒',()=>{
  assert.deepEqual(limits(total,band),{lo:60,hi:150,goal:90});
  assert.equal(band.hi,120);
  for(const [n,pass,extension] of [[0,false,false],[59,false,false],[60,true,false],[90,true,false],[120,true,false],[121,true,true],[150,true,true],[151,false,false]]){
    const r=checkCoverage(parts(...n?[n]:[]),{...body,replacementPreview:true});
    assert.equal(r.passed,pass,String(n));assert.equal(r.wholeAction,extension);
  }
  const actual=checkCoverage(parts(90),body);
  assert.equal(actual.actualPercent,3);assert.equal(actual.actualOfReplaceablePercent,30);
  assert.equal(actual.differencePoints,0);assert.equal(actual.targetSeconds,3);assert.equal(actual.replaceableSeconds,10);
  assert.throws(()=>checkCoverage(parts(60,90),body),/未达到/);
  assert.equal(accepts(band,150,[{start:0,end:150,variant:'split'}]),false);
  const selection=parts(150,120,60,90);
  limitCoverage(selection,band);
  assert.equal(checkCoverage(selection,body).passedSeconds,3);
});
test('锁定、重复来源、同一位置和交叠候选不重复计时，待审候选扣除已知重复',()=>{
  const pending=group(540,60);
  pending.pending=pending.approved;pending.approved=[];
  const groups=[group(30,90),group(30,90,98,'other'),group(60,70),group(180,150),
    {...group(360,90),locked:true},group(450,60,95,'s180'),pending];
  assert.equal(replaceableFrames(groups,total),300);
  pending.relocate=new Set(['s540']);
  assert.equal(replaceableFrames(groups,total),240);
  assert.equal(replaceableFrames([{...group(30,120),locked:true}],total),0);
});
test('智能编排与严格逐镜都优先贴近目标，不能用额外镜头触发动作宽限',()=>{
  for(const solve of [g=>schedules(g,total,band),g=>search(g,total,band)]){
    const options=solve([group(30,90,85),group(180,120,99),group(360,150,99),group(540,60,94)]);
    assert.ok(options[0].pass);assert.equal(options[0].frames,90);
    assert.ok(!options.find(r=>r.pass&&r.frames>120&&r.picks.filter(Boolean).length>1));
    const only=solve([group(30,150)])[0];
    assert.equal(only.pass,true);assert.equal(only.frames,150);
    const dense=solve(Array.from({length:25},(_,i)=>group(30+75*i,30,99)));
    assert.equal(dense[0].frames,90);
  }
});
test('不足一帧按帧取整，零可换画面不误判通过，旧批次仍按全片验收',()=>{
  const b=compute(30,301,total);
  assert.deepEqual([b.goal,b.lo,b.hi,b.wholeHi],[90,61,120,150]);
  assert.equal(compute(20,300,total).lo,30);assert.equal(compute(50,300,total).wholeHi,210);
  assert.throws(()=>checkCoverage(parts(),{...body,replacementBudget:compute(30,0,total)}),/无可替换/);
  assert.throws(()=>checkCoverage(parts(90),{...body,replacementBudget:compute(30,300,600)}),/时长已变化/);
  assert.throws(()=>replacementTarget({...body,replacementBudget:null}),/时长/);
  assert.throws(()=>compute(30,3100,total),/时长/);
  assert.deepEqual(replacementTarget({replacementTargetPercent:30}),{target:30,lower:27,upper:33});
  assert.equal(checkCoverage(parts(900),{replacementTargetPercent:30}).passed,true);
});

test('初选扣掉待查文字后会低于下限时，先找已确认干净且合规的完整镜头',()=>{
  const {draftRows}=require('../adaptive-planner');
  const waiting=group(30,90,99),clean=group(180,95,95);
  clean.choices[0].asset.segments=[{start:0,end:4,overlay:false}];
  const [row]=draftRows([waiting,clean],total,band);
  assert.equal(row.frames,95);
  assert.equal(waiting.choices.length,1);
  clean.choices[0].asset.segments[0].end=1;
  assert.equal(draftRows([waiting,clean],total,band)[0].frames,90);
});
