'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {disputed,verify}=require('../comparison-boundary');
const {grade}=require('../continuity');
const ctx={materialScope:'local-ph',benchmark:{cutTimes:[91.8333333,100.4],path:'video',
  segments:[{start:90.6,end:91.92},{start:99.76,end:100.48}]}};
const data={at:91.833333,veto:['对比失真'],scores:[23,21,17,13,9,4],uncertain:false,reason:'切点跳切，承接上一段旁白'};
const g={start:2700,end:3120,edits:[{start:2755,end:3012,compareProof:true}],indices:[2755,2800,3009,3011]};
const review=async fields=>verify({ctx,data,g,grade,material:[],read:async()=>[[],[]],ask:async()=>({
 scores:[24,25,20,15,10,5],veto:[],reason:'对比在换句前已结束',uncertain:false,comparisonFrames:[2800,3009],
 comparisonEvidence:'同面部左右眼差异',edges:[2754,2755,3011,3012].map((frame,i)=>({frame,sourceText:'字'+i,outputText:'字'+i})),...fields})});
test('仅限两端均有原片真切点、语音尾差不超过四帧且无其他否决项的对比争议',()=>{
 assert.ok(disputed(data,ctx,2755,3012));
 for(const change of [{veto:['对比失真','人物错接']},{uncertain:true},{correction:{}},{at:94}])
  assert.equal(disputed({...data,...change},ctx,2755,3012),false);
 assert.equal(disputed(data,{...ctx,benchmark:{...ctx.benchmark,cutTimes:[91.83333,96,100.4]}},2755,3012),false);
});
test('复核必须有四帧字幕与同镜头内的对比依据，不能用下一位模特补证',async()=>{
 assert.equal(grade(await review({})).passed,true);
 for(const fields of [{comparisonFrames:[2800,3012]},{comparisonFrames:[2756,3009]},{edges:[]},{comparisonEvidence:''},{veto:['对比失真']}])
  assert.equal(grade(await review(fields)).passed,false);
});
test('同帧字幕复核排除估时导致的误判，实际成片漏字仍拒绝',async()=>{
 const {sourceEdge,verifyEdge}=require('../comparison-boundary');
 const d={...data,at:100.36666,veto:['字幕冲突'],reason:'口播有语气词，字幕仍为原片内容，未同步添加语气词'};
 const v={...d,veto:['人物错接'],reason:'无张嘴说话，旁白配音适配，切到说话人'};
 assert.equal(sourceEdge(v,ctx,2755,3012).kind,'originalHost');
 assert.equal(sourceEdge({...v,at:100},ctx,2755,3012),undefined);
 const result=async mismatch=>verifyEdge({ctx,data:d,g,grade,material:[],read:async()=>[[],[]],ask:async()=>({
  ...d,scores:[25,25,20,15,10,4],reason:'换句正确',veto:[],edges:[3011,3012].map((frame,i)=>({frame,
  observation:'原片和成片相同',sourceText:'话'+i,outputText:mismatch?'漏':'话'+i,consistent:true}))})});
 assert.equal(grade(await result(true)).passed,false);assert.equal(grade(await result(false)).passed,true);
});
