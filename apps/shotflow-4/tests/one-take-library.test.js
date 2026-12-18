'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {classifyCard,musicCheck}=require('../whole-library');
const {complete,discover}=require('../creator-segments');
const {spoken}=require('../whole-takes');
const bgm={audioReview:'bgm',description:'眼下点涂 · 轻拍晕匀 · 展示妆效'};
function sample(extra={}){
  return {path:'/clips/demo.mp4',signature:'11:22',id:'demo',group:'一镜到底',
    creatorAudio:true,enabled:true,duration:18,transcript:'la la la',speech:[{start:0,end:6,text:'la la la'}],
    musicCheck:{singleShot:true,audible:true},...extra};
}
test('一镜到底读取简繁体音乐标注，保留有意义的口播文本',()=>{
  for(const text of ['(音樂)','（背景音乐）','[純音樂]','【音乐】','(music)']){
    assert.equal(spoken(text),false);
    const card=classifyCard(sample({transcript:text,speech:[{text}]}));
    assert(card.wholeReady&&complete(card));assert.equal(card.role,'一镜到底');
    assert.deepEqual(card.speech,[]);
  }
  for(const text of ['（遮黑眼圈）','[音乐] 看这边','我特别喜欢这支','i love this'])assert(spoken(text));
});
test('疑似歌词先留库试听，不用歌词当标签。核对配乐后只进入整段候选，保持原始转写',()=>{
  const a=sample(),before=JSON.stringify(a),hold=classifyCard(a);
  assert(!hold.wholeReady&&!complete(hold));assert.match(hold.wholeReason,/试听/);
  assert.equal(hold.description,'');
  const accepted=classifyCard(a,null,bgm);
  assert(accepted.wholeReady&&complete(accepted));assert.deepEqual(accepted.speech,[]);
  assert.equal(accepted.transcript,'');assert.equal(accepted.duration,18);
  assert.deepEqual(accepted.tags,['一镜到底','配乐无口播','眼下点涂','轻拍晕匀','展示妆效']);
  assert.equal(JSON.stringify(a),before);
  assert(!classifyCard(a,null,{audioReview:'speech'}).wholeReady);
  assert(!classifyCard(a,null,{...bgm,enabled:false}).wholeReady);
  assert(!classifyCard(sample({duplicate:{referenceStart:4}}),null,bgm).wholeReady);
  assert(!classifyCard(sample({speech:undefined}),null,bgm).wholeReady);
  assert(!classifyCard(sample({speech:[],transcript:'这是遮瑕液'})).wholeReady);
});
test('确认配乐不能覆盖静音、切镜、技术失败或人工裁剪',()=>{
  for(const check of [{code:0,stderr:'max_volume: -80.1 dB'},{code:0,stderr:'pts_time:5.2 max_volume: -1 dB'},
    {code:1,stderr:'max_volume: 0.0 dB'},{code:0,stderr:''}]){
    const card=classifyCard(sample({musicCheck:musicCheck(check)}),null,bgm);
    assert(!card.wholeReady&&!complete(card));
  }
  const a=sample({musicCheck:musicCheck({code:0,stderr:'max_volume: -2.3 dB'})});
  for(const old of [{usableStart:.2},{usableEnd:15},{reviewHold:true}])assert(!classifyCard(a,old,bgm).wholeReady);
});
test('带配乐的整段只匹配同类原片，不混进达人口播，也不拆短配平',()=>{
  const story=[{start:0,end:120,type:'hook'},{start:120,end:600,type:'demo',visual:'素人眼下点涂，拍开后展示效果，一镜到底无口播'},{start:600,end:720,type:'cta'}];
  const ctx={story,productionScenes:story.map(s=>({start:s.start/30,end:s.end/30,text:'',visualDescription:s.visual})),
    assets:[classifyCard(sample(),null,bgm),classifyCard(sample({id:'koc',group:'KOC片段',speech:[{start:0,end:18,text:'我来展示遮瑕效果'}]}))],
    benchmark:{path:'original.mp4',cutTimes:[4,20]},timingReport:{units:[]},originalLocks:[]};
  const [g]=discover(ctx,[]);
  assert.equal(g.creatorKind,'oneTake');assert.equal(g.choices.length,1);assert.equal(g.choices[0].asset.duration,18);
  assert.equal(g.length,480);
  ctx.timingReport.units.push({start:4,end:20,audioStart:4,audioEnd:20,audioText:'我来给你介绍这支遮瑕液的用法'});
  ctx.story[1].visual='KOC出镜口播，介绍产品点涂并展示效果';
  ctx.productionScenes[1].visualDescription=ctx.story[1].visual;
  const [guest]=discover(ctx,[]);
  assert.equal(guest.creatorKind,'kol');assert.deepEqual(guest.choices.map(c=>c.asset.id),['koc']);
});
