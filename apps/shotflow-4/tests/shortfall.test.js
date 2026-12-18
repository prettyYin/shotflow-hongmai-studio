'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const budget=require('../public/replacement-budget');
const explain=require('../public/shortfall');

function estimate(target=50){
  const rows=[
    {id:'a',start:459,end:527,kind:'compare',whole:true,status:'待匹配'},
    {id:'b',start:620,end:802,kind:'demo',count:16,status:'待校准字幕'},
    {id:'c',start:802,end:861,kind:'product',brief:'化妆包展示',status:'待校准字幕'},
    {id:'d',start:2355,end:3092,kind:'compare',whole:true,status:'待校准字幕'},
    {id:'e',start:3796,end:3956,kind:'demo',status:'已复核'}
  ];
  return {source:{rows},verifiedFrames:160,replacementBudget:budget.compute(target,1206,4866)};
}
test('50% 目标与验收下限分别计差额，整段按完整时长提示，不累加候选数',()=>{
  const data=estimate(),copy=structuredClone(data);
  const result=explain(data,[
    {start:77.5,end:78.6,visualIntent:'化妆包手部特写'},
    {start:78.6,end:90.48,visualIntent:'眼下点涂，用手指晕开'},
    {start:90.48,end:103.1,contentJoin:true,contentJoinSource:'manual',visualIntent:'展示两侧妆效',text:'自然光'}
  ]);
  assert.equal(result.need,443);
  assert.equal(result.minimum,323);
  const [group,review]=result.pending;
  assert.equal(group.id,'d');
  assert.equal(group.frames,737);
  assert.equal(group.other,469);
  assert.ok(group.essential&&group.alone&&group.joined);
  assert.equal(group.action,'点涂 → 指腹拍匀 → 自然光下左右对比');
  assert.equal(review.count,16);
  assert.equal(result.pending.length,4);
  assert.deepEqual(data,copy);
});
test('较低目标可跳过长段，较高目标需额外画面，非完整组不强制整换',()=>{
  assert.ok(explain(estimate(40)).pending.every(r=>!r.essential));
  const data=estimate(100);
  assert.equal(explain(data).pending[0].alone,false);
  data.source.rows[3].whole=false;
  assert.equal(explain(data).pending.find(r=>r.id==='d').essential,false);
});
test('按勾选时只提示所选范围，不给未完成分析或旧估算编造差额',()=>{
  const data=estimate();
  data.replacementBudget={...budget.source(50,1206,4866,342),selection:['b','e']};
  const info=explain(data);
  assert.deepEqual(info.pending.map(r=>r.id),['b']);
  assert.equal(info.need,182);
  assert.equal(info.need,info.minimum);
  data.source.pending=1;
  assert.equal(explain(data),undefined);
  assert.equal(explain({}),undefined);
});
