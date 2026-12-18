'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {capacity,hasLocalGain,windowFrames,supply}=require('../production-capacity');
const {styledAss}=require('../original-production');
const choice=id=>({uid:id,key:id,asset:{id},score:92,pos:0,interval:{key:id,start:0,end:3}});
function group(start,end,id,stage){
  const c=choice(id);
  return {start,end,length:end-start,action:start,variant:'full',script:[{text:'试色'}],choices:[c],
    approved:stage==='approved'?[c]:[],pending:stage==='pending'?[c]:[]};
}
test('按整片逐帧区分候选、可复核、已通过和实际缺口，重叠备选不叠加',()=>{
  const gs=[group(30,90,'a','approved'),group(90,150,'b','pending'),group(150,210,'c','blocked')];
  gs[2].reason='原片字幕样式未通过复核';
  const bounds=capacity(gs,5991,{target:20,lower:20,upper:23},5);
  assert.equal(bounds.minimumFrames,1199);
  assert.equal(bounds.potentialFrames,180);
  assert.equal(bounds.usableFrames,120);
  assert.equal(bounds.verifiedFrames,60);
  assert.equal(bounds.projectedCount,0);
  assert.equal(windowFrames([...gs,group(50,95,'d'),{start:200,end:500,locked:true}],5991),180);
  const rows=supply(gs,[],5991,5);
  assert.equal(rows.find(r=>r.start===3).count,0);
  assert.equal(rows.find(r=>r.start===5).type,'校准字幕');
  assert.equal(rows.find(r=>r.start===3).type,'复核库内备选');
});
test('优先查可补足时间线的本地候选，已试、已覆盖和封禁的素材不阻塞补料',()=>{
  const g=group(30,90,'a','pending');
  assert.equal(hasLocalGain([g],[]),true);
  assert.equal(hasLocalGain([g],[{start:15,end:95}]),false);
  for(const skip of [{locked:true},{deferred:'限流'},{tried:new Set(['a@0'])},{blockedSources:new Set(['a'])}])
    assert.equal(hasLocalGain([{...g,...skip}],[]),false);
});
test('白字粉描边只切换轮廓色，后文恢复原描边，常规高亮只切换字色',()=>{
  const style={x:.5,y:.76,size:.035,outline:.09,highlights:[1,2],highlightColor:'#FA8A81'};
  const draw=mode=>styledAss([{text:'看黑眼圈',start:0,end:1,style:{...style,highlightMode:mode}}],1080,1920).split('Dialogue:')[1];
  assert.match(draw('outline'),/看\{\\3c&H818AFA&\\3a&H00&.*?\}黑眼\{\\3c&H202020&\\3a&H4D&.*?\}圈/);
  assert.doesNotMatch(draw('outline'),/\\1c/);
  assert.match(draw(),/\\1c&H818AFA&/);
});
test('整段缺口包含可复核的子区间时先查库，4.4秒不能向上误算到4.41秒',()=>{
  const main=group(30,162,'a','none');
  const part={...group(45,162,'b','pending'),action:main.action,variant:'split'};
  const rows=supply([main,part],[],5991,5);
  assert.equal(rows[0].minSeconds,4.4);
  assert.equal(rows[0].pending,1);
  assert.equal(rows[0].count,0);
  assert.equal(rows[0].type,'复核库内备选');
});
test('展示遮瑕效果不冒充展示实物，优先查点涂、轻拍、展示效果完整的片段',()=>{
  const {rankRanges,indexAssets}=require('../adaptive-windows');
  const rank=(kind,texts)=>{
    const assets=texts.map((name,i)=>({id:String(i),name,path:name,enabled:true,duration:6,segments:[{start:0,end:6,overlay:false,action:name}]}));
    const intent={kind,areas:[],tools:[],checks:[],preferred:[],wholeAction:true};
    return rankRanges({intent,length:120,start:60,end:180},indexAssets({assets,benchmark:{path:'ref'}})).map(c=>c.asset.id);
  };
  assert.deepEqual(rank('product',['展示遮瑕服帖的妆效','手持遮瑕笔展示笔身和外包装盒']),['1']);
  assert.equal(rank('apply',['手指点涂眼下','手持遮瑕笔点涂眼下并轻拍推开，展示妆效'])[0],'1');
});
