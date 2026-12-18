const test=require('node:test'),assert=require('node:assert/strict');
const {syncScenes,applyToExistingScenes}=require('../public/recognition-sync');
const {groupScenes}=require('../public/story-groups');
const {matchScenes}=require('../storyboard');

test('相似字交叉修正只采用口播能证实的词，并保留其他画面字幕',()=>{
  const {crossCheckSubtitle}=require('../public/recognition-sync');
  assert.deepEqual(crossCheckSubtitle('在眼下均句的涂开','在眼下均匀的图开'),{
    text:'在眼下均匀的涂开',changes:[{from:'均句',to:'均匀'}]
  });
  assert.equal(crossCheckSubtitle('在眼下均句的涂开','先在眼下均匀的涂开').text,'在眼下均句的涂开');
  assert.equal(crossCheckSubtitle('看看这个质第','看看这个质地',[{text:'看看这个质地',count:2}]).text,'看看这个质地');
});

const scene={id:'scene-4',start:4.76,end:7.72,text:'美容院没有六位数都换不来我的以太阳夫。',stage:'general'};
const units=[
  {start:4.875,end:6.125,audioText:'美容院没有六位数',text:'美容院没有6位数',confirmed:true},
  {start:6.125,end:7.625,audioText:'都换不来我的以太阳夫',text:'都换不来我的以肽养肤',confirmed:false}
];
test('应用字幕整理稿保留原画分组、锁定镜头及逐句时间',()=>{
  const source=[
    {id:'red-a',start:17.16,end:19.56,text:'旧稿。',contentJoin:false,contentLabel:'红衣 · 上脸展示'},
    {id:'red-b',start:19.56,end:20.8,text:'四合一。',contentJoin:true,contentJoinSource:'visual',retainOriginal:true},
    {id:'product',start:20.8,end:22.52,text:'人工调整。',contentJoin:false,contentJoinSource:'manual',manualScriptEdit:true}
  ];
  const captions=[
    {start:17.2,end:18.4,text:'第一句',audioText:'第一句',confirmed:true},
    {start:18.4,end:19.54,text:'第二句',audioText:'第二句',confirmed:true},
    {start:19.54,end:20.68,text:'4合一的胶原软膜',audioText:'四合一',confirmed:true},
    {start:20.6,end:21,text:'跨切点候选',audioText:'跨切点候选',confirmed:true},
    {start:21,end:22.5,text:'机器候选',audioText:'机器候选',confirmed:true}
  ];
  const result=applyToExistingScenes(source,captions);
  assert.equal(result.changed,2);
  assert.equal(result.unmatched.length,2);
  assert.deepEqual(groupScenes(result.scenes).map(g=>g.indices),[[0,1],[2]]);
  assert.deepEqual(result.scenes.map(s=>[s.id,s.start,s.end,s.retainOriginal]),source.map(s=>[s.id,s.start,s.end,s.retainOriginal]));
  assert.deepEqual(result.scenes[0].recognitionSync.cues.map(c=>c.text),['第一句','第二句']);
  assert.equal(result.scenes[1].recognitionSync.cues[0].start,19.56);
  assert.equal(result.scenes[2].text,'人工调整。');
});
test('字幕整理纠错同步到原镜口播和分行字幕，并随镜传入成片方案',()=>{
  const result=syncScenes([scene],units);
  const updated=result.scenes[0];
  assert.equal(result.changed,1);
  assert.equal(updated.id,scene.id);
  assert.equal(updated.start,scene.start);
  assert.equal(updated.end,scene.end);
  assert.equal(updated.text,'美容院没有6位数都换不来我的以肽养肤。');
  assert.equal(updated.needsReview,true);
  assert.equal(matchScenes([updated],[])[0].captionText,'美容院没有6位数\n都换不来我的以肽养肤');
  assert.equal(syncScenes([updated],units).changed,0);
});
test('保留人工口播、独立字幕，且不把跨镜或重叠条目写入',()=>{
  assert.equal(syncScenes([{...scene,manualScriptEdit:true}],units).changed,0);
  assert.equal(syncScenes([{...scene,text:'这是我的人工改稿'}],units).changed,0);
  assert.equal(syncScenes([{...scene,captionText:'手写字幕'}],units).scenes[0].captionText,'手写字幕');
  assert.equal(syncScenes([scene,{...scene,id:'overlap'}],units).changed,0);
  assert.equal(syncScenes([scene],[{...units[0],start:3},units[1]]).changed,0);
});

test('导入时按音频归属匹配字幕，同时保留字幕显示的起止时间',()=>{
  const source=[
    {id:'a',start:0,end:2,text:'先看质第',contentJoin:false},
    {id:'b',start:2,end:4,text:'再展示上脸',contentJoin:true}
  ];
  const captions=[
    {start:.2,end:2.4,audioStart:0,audioEnd:2,audioText:'先看质第',text:'先看质地'},
    {start:2.4,end:3.9,audioStart:2,audioEnd:4,audioText:'再展示上脸',text:'再展示上脸'}
  ];
  const result=syncScenes(source,captions,{useAudioAnchors:true});
  assert.equal(result.matched,2);
  assert.deepEqual(result.scenes.map(item=>item.text),['先看质地','再展示上脸']);
  assert.deepEqual(result.scenes[0].recognitionSync.cues,[{start:.2,end:2.4,text:'先看质地'}]);
  assert.deepEqual(groupScenes(result.scenes).map(group=>group.indices),[[0,1]]);
  assert.equal(syncScenes(source,captions.slice(1),{useAudioAnchors:true}).scenes[0].text,source[0].text);
});
