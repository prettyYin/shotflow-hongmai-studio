'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {recoverTiming}=require('../recover-timing');
const {timedLines}=require('../public/story-groups');
const {replacementCues}=require('../original-production');

function sample(){
  const scenes=[
    {id:'s1',start:0,end:1.9,text:'动作开始'},
    {id:'s2',start:1.9,end:4,text:'动作结果'}
  ];
  const groups=[{shots:scenes.map(({id})=>({id})),choices:[]}];
  const context={benchmark:{sourceFingerprint:'abc',id:'top',cutTimes:[2]}};
  const report={sourceFingerprint:'abc',benchmarkId:'top',units:[{id:'cue1',subtitleCues:[
    {text:'动作开始',start:0,end:1.8,confidence:.99},{text:'动作结果',start:1.8,end:4,confidence:.98}
  ]}]};
  return {scenes,groups,context,report,get:()=>recoverTiming(scenes,groups,context,report)};
}

test('字幕分段错开三帧时只对齐未匹配的镜头，不改变草稿及整句样式取样范围',()=>{
  const {scenes,get}=sample();const original=structuredClone(scenes);
  const [a,b]=get();assert.equal(a.end,2);assert.equal(b.start,2);
  assert.deepEqual(scenes,original);
  const [cue]=replacementCues({captionTiming:{cues:timedLines(b,b.text)}},60,120);
  assert.deepEqual(cue,{start:0,end:2,text:'动作结果',sampleStart:1.8,sampleEnd:4});
});
test('锁定内容没有被缩短，人工归组、文字和已有候选的区间保持原有时间',()=>{
  for(const flag of ['contentJoin','retainOriginal','manualScriptEdit']){
    const {scenes,get}=sample();scenes[1][flag]=true;assert.equal(get()[1].start,1.9);
  }
  const {groups,get}=sample();groups[0].choices=[{}];assert.equal(get()[0].end,1.9);
});
test('跳过其他原片的字幕、低置信度识别结果和手动修订',()=>{
  let t=sample();t.report.sourceFingerprint='other';assert.deepEqual(t.get(),t.scenes);
  t=sample();t.report.units[0].subtitleCues[1].confidence=.75;assert.equal(t.get()[1].recognitionSync,undefined);
  t=sample();t.scenes[1].captionText='手改字幕';assert.equal(t.get()[1].recognitionSync,undefined);
});
test('修复损坏的中文须匹配同一原片的字幕、时间和有效同步记录',()=>{
  const t=sample(),c=t.report.units[0].subtitleCues[1];
  t.scenes[1].text='动��结果';t.scenes[1].recognitionSync={text:c.text,caption:c.text,cues:[{...c}]};
  assert.equal(t.get()[1].text,'动作结果');assert.equal(t.scenes[1].text,'动��结果');
  t.report.units[0].subtitleCues[1].end=3.7;assert.equal(t.get()[1].text,'动��结果');
});
