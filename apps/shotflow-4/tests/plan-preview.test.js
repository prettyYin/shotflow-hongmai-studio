'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {compact,eligible,limit}=require('../public/plan-preview');

function candidate(i){
  return {id:'clip-'+i,sourceStart:1,sourceEnd:4,reasons:['保留完整的点涂、推开和收手动作'.repeat(5)],
    fit:{kind:i%2?'trim':'slow'},indexed:true,eligible:i%3!==0,automaticEligible:i%3!==0,score:80};
}

test('97 个分镜和 5 万条候选仍能保存，选择、时间和 18 处锁定保持不变',()=>{
  const candidates=Array.from({length:516},(_,i)=>candidate(i));
  const plan=Array.from({length:97},(_,i)=>({sceneId:'s'+i,sourceRange:{start:i,end:i+1},locked:i<18,
    ...(i===19?{pickMode:'pin',assetId:'clip-515',sourceStart:2,sourceEnd:3}:{}),keepOriginal:i!==19}));
  const draft={benchmarkId:'same',plan,scenes:plan.map(s=>({id:s.sceneId,retainOriginal:s.locked})),
    candidatesByScene:Object.fromEntries(plan.map(s=>[s.sceneId,candidates])),
    variants:[{plan,productionMode:'original',replacementTargetPercent:48,requestedOutputCount:5}]};
  assert.ok(JSON.stringify({draft}).length>10*1024*1024);
  const small=compact(draft);
  assert.ok(JSON.stringify({draft:small}).length<512*1024);
  assert.deepEqual(small.plan,plan);
  assert.deepEqual(small.variants,draft.variants);
  assert.deepEqual(small.scenes,draft.scenes);
  const oldOrder=candidates.filter(c=>eligible(c,true));
  assert.deepEqual(small.candidatesByScene.s19,oldOrder.slice(0,limit));
  assert.equal(small.candidateTotals.s19,oldOrder.length);
  assert.equal(draft.candidatesByScene.s19.length,516);
  assert.deepEqual(compact(small),small);
});

test('旧稿、切换模式和每个方案内的候选仅保留一份预览，改稿允许慢放',()=>{
  const candidates=Array.from({length:30},(_,i)=>candidate(i));
  const plan=[{sceneId:'one',pickMode:'keep',candidates,locked:true}];
  const rewrite={variants:[{plan,productionMode:'rewrite'},{plan,productionMode:'rewrite'}]};
  const old={benchmarkId:'x',candidatesByScene:{one:candidates},plan};
  const got=compact({...old,modePlans:{benchmarkId:'x',rewrite},legacyDraft:old});
  for(const part of [got,got.legacyDraft,got.modePlans.rewrite]){
    const original=part!==got.modePlans.rewrite;
    const shown=candidates.filter(c=>eligible(c,original));
    assert.deepEqual(part.candidatesByScene.one,shown.slice(0,6));
    assert.equal(part.candidateTotals.one,shown.length);
    for(const shot of part.plan||part.variants.flatMap(v=>v.plan)){
      assert.deepEqual(shot,{sceneId:'one',pickMode:'keep',locked:true});
    }
  }
  assert.equal(got.modePlans.benchmarkId,'x');
  assert.equal(plan[0].candidates.length,30);
  assert.deepEqual(compact(got),got);
});

test('优先展示可选项，保留预览顺序，丢弃无时间的选项，空候选不报错',()=>{
  const list=[candidate(0),{...candidate(1),sourceEnd:null},candidate(2),candidate(5)];
  const small=compact({candidatesByScene:{s:list,missing:undefined,empty:[]}});
  assert.deepEqual(small.candidatesByScene.s,[list[3],list[0],list[2]]);
  assert.equal(small.candidateTotals.s,1);
  assert.deepEqual(small.candidatesByScene.empty,[]);
  assert.equal(compact(null),null);
});
