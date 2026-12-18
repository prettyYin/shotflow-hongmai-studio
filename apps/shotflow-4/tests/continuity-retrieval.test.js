'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {swatchPairs,alternatives}=require('../ph-direction');
const {rankRanges}=require('../adaptive-windows');
const {schedules}=require('../adaptive-planner');
function fixture(){
  const story=[{id:'s',type:'product',start:0,end:112},{id:'a',type:'demo',start:112,end:255}];
  const units=[[0,60,'柔软亲肤的海绵头'],[60,80,'海绵头'],[80,116,'低饱和三文鱼色'],[116,255,'自然融合']].map(([start,end,text],i)=>({
    start,end,manual:i===1||i===2,shot:{text},p:{},scene:{contentJoin:i===2,manualScriptEdit:i===1}
  }));
  const track=(a,b)=>[{start:a/30,end:b/30,text:units.find(u=>u.start===a)?.shot.text+(a===60?'低饱和三文鱼色':'')}];
  return {story,units,track};
}
test('色号跨物理切点四帧，按原句绑定两个区间，不能越过锁定、手改或口播',()=>{
  const {story,units,track}=fixture();
  const pair=swatchPairs(story,units,[],track);
  assert.deepEqual(pair.map(x=>[x.start,x.end]),[[60,116],[116,255]]);
  assert.equal(pair[0].pairNext,pair[1].pairPrev);
  assert.equal(pair[0].intent.applicator,true);
  assert.equal(swatchPairs(story,units,[{start:4,end:5}],track).length,0);
  assert.equal(swatchPairs(story,units.slice(0,3),[],track).length,0);
  assert.equal(swatchPairs([story[0],{...story[1],type:'speaker'}],units,[],track).length,0);
  units[1].shot.text='人工指定色号';
  assert.equal(swatchPairs(story,units,[],track).length,0);
});
test('只有真实试色动作可因原目录与新识别标签冲突送审，不能把笔身或多色板送成同色',()=>{
  const {story,units,track}=fixture(),g=swatchPairs(story,units,[],track)[0];g.length=g.end-g.start;
  const rank=(text,hint)=>rankRanges(g,[{asset:{id:'e',duration:2.4},min:0,end:72,times:[],text,tags:['shade'],tools:[],areas:[],swatchHint:hint}]);
  const text='用白色刷头在前臂反复涂抹浅米色试色条';
  assert.equal(rank(text).length,0);
  const c=rank(text,'三文鱼色');assert.equal(c.length,1);assert.equal(c[0].evidence,undefined);
  assert.equal(rank('手持展示三文鱼色遮瑕笔刷头和笔身','三文鱼色').length,0);
  assert.equal(rank('刷头在手臂涂抹多种浅黄色试色条','三文鱼色').length,0);
});
test('跨切点试色和上脸必须一起被采用或一起退回',()=>{
  const {story,units,track}=fixture(),pair=swatchPairs(story,units,[],track);
  const groups=pair.map((p,i)=>({...p,length:p.end-p.start,approved:[{asset:{id:'x'+i},key:'x'+i,score:90,pos:0,interval:{key:'k'+i,start:0,end:3}}]}));
  const run=()=>schedules(groups,650,{lower:27,upper:33,target:30});
  assert(run().some(x=>x.pass&&x.frames===195));
  assert(run().every(x=>x.frames===0||x.frames===195));
  groups[0].approved=[];assert(run().every(x=>!x.frames));
  groups[0].approved=groups[1].approved;groups[1].approved=[];assert(run().every(x=>!x.frames));
});
test('完整防水实验可以覆盖紧邻的移位脱妆结论，锁定时不能合并',()=>{
  const story=[{id:'a',type:'demo',start:0,end:120},{id:'b',type:'result',start:120,end:210}];
  const input=[{start:0,end:120,body:[],variant:'full',storyIds:['a'],intent:{}}];
  const track=(a,b)=>[{start:a/30,end:b/30,text:(a?'':'防水防汗')+(b===210?'不会移位脱妆':'')}];
  const rows=lock=>alternatives(input,{story},[{start:0,end:210,lock,scene:{},shot:{}}],[],track);
  assert(rows(false).some(w=>w.end===210&&w.intent.checks.includes('waterProof')));
  assert(!rows(true).some(w=>w.end===210));
});
