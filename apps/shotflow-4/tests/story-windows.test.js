'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {windows,indexAssets,rankRanges,captionTrack}=require('../adaptive-windows');
const {intent}=require('../adaptive-intent');
const {matchScenes}=require('../storyboard');
const {validate}=require('../action-evidence');
const {schedules,shortlist,estimate}=require('../adaptive-planner');
const {qualifies}=require('../picture-review');
function scene(id,start,end,text,other={}){
  return {id,start:start/30,end:end/30,text,timingSource:'subtitle-sampling',subtitleText:text,...other};
}
const shot=(id,start,end,type,join=false)=>({id,start,end,type,join});
function asset(id,text,frames){
  return {id,name:id,path:id,enabled:true,duration:frames/30,
    segments:[{start:0,end:frames/30,action:text,description:text,overlay:false}]};
}
function build(scenes,story,assets=[],predictions=new Map()){
  const duration=story.at(-1).end/30;
  const ctx={productionScenes:scenes,assets,benchmark:{id:'ref',duration,cutTimes:story.slice(1).map(s=>s.start/30),path:'original'},story,originalLocks:scenes.filter(s=>s.retainOriginal)};
  const matched=matchScenes(scenes,assets,{original:true,automatic:true,rebuildSubtitles:true,useOriginalTiming:true});
  return windows(matched,ctx,predictions);
}
test('锁定尾部多出1帧或5帧，保留完整锁且切点距原切点至少15帧，长锁不拆',()=>{
  const story=[shot(0,0,90,'speaker'),shot(1,90,225,'product')];
  for(const delta of [1,5,24]){
    const scenes=[scene('first',0,90+delta,'仍要保留',{retainOriginal:true}),scene('second',90+delta,225,'这是旋转出料的设计')];
    const gs=build(scenes,story,[asset('twist','两指拧动笔尾旋转出料',118)]);
    if(delta===24){assert.equal(gs.length,0);continue}
    assert.ok(gs.every(x=>x.start>=105&&x.end===225&&x.safeEdges.length===1&&x.safeEdges[0]===x.start));
    assert.ok(gs.some(x=>x.length===118&&x.choices[0]?.asset.id==='twist'));
  }
});
test('口播过渡句的错误预测不覆盖质地、推开和结果；拆分共享同一动作编号',()=>{
  const scenes=[scene('lead',60,90,'而且它是那种'),scene('texture',90,160,'丝滑水润的乳霜质地'),
    scene('blend',160,210,'超级好推开'),scene('result',210,300,'后续上妆不卡纹',{contentJoinSource:'manual',contentJoin:true})];
  const gs=build(scenes,[shot(0,0,60,'hook'),shot(1,60,300,'demo')],[asset('texture','在手背推开乳霜质地',110),asset('blend','轻拍推开，肤色均匀自然',140)],
    new Map([['lead',{kind:'soft',level:'strict',goal:'刷头特写'}]]));
  assert.equal(gs[0].intent.kind,'blend');
  assert.deepEqual(gs.map(g=>[g.start,g.end,g.action]),[[60,300,60],[60,160,60],[160,300,60]]);
  assert.equal(schedules(gs,300,{lower:0,upper:100,target:100},'choices')[0].frames,240);
});
test('原片对比不因口播只提显老降级为普通痛点',()=>{
  const gs=build([scene('eye',60,176,'如果你这两年断崖式显老')],
    [shot(0,0,60,'hook'),shot(1,60,176,'compare')]);
  assert.equal(gs[0].intent.kind,'compare');assert.equal(gs[0].intent.level,'strict');
});
test('产品推荐镜头可在独立物理切点结束，后续锁及手动连组不可动',()=>{
  const story=[shot(0,0,60,'hook'),shot(1,60,133,'product'),shot(2,133,220,'product',true)];
  const scenes=[scene('first',0,62,'保留',{retainOriginal:true}),scene('show',62,133,'那你一定要试一下三资堂的'),
    scene('lock',133,220,'这个遮瑕笔',{retainOriginal:true})];
  const gs=build(scenes,story);
  assert.ok(gs.some(g=>g.start===75&&g.end===133&&g.intent.productOnly));
  scenes[2].contentJoinSource='manual';scenes[2].contentJoin=true;
  assert.equal(build(scenes,story).length,0);
});
test('同人对比不得拆分，用户手动断组不允许跨过',()=>{
  const story=[shot(0,0,60,'hook'),shot(1,60,180,'demo'),shot(2,180,300,'compare',true)];
  const scenes=[scene('a',60,180,'先遮住黑眼圈'),scene('b',180,300,'看看这个对比')];
  const [g,...rest]=build(scenes,story);
  assert.equal(g.intent.kind,'compare');assert.deepEqual(rest,[]);
  scenes[1].contentJoin=false;scenes[1].contentJoinSource='manual';
  assert.ok(build(scenes,story).every(x=>!(x.start<180&&x.end>180)));
});
test('捏压变窄的海绵头能进入复核，柔软质感或静态展示不能证明形变',()=>{
  const p=intent({text:'刷头非常柔软',visualDescription:'捏压白色海绵头'});
  const index=indexAssets({benchmark:{path:'ref'},assets:[asset('a','捏压白色海绵刷头，受压时变窄，松开复原',80),
    asset('b','橙色海绵刷头的蓬松柔软质感',93),asset('c','白色刷头展示',93)]});
  const choices=rankRanges({start:60,end:140,length:80,intent:p},index);
  assert.deepEqual(choices.map(x=>x.asset.id),['a']);assert.deepEqual(p.checks,['soft']);
});
test('脸部喷水口播优先于旧手背说明；小臂水珠不能替代，棉头颜色也不能作试色证据',()=>{
  const index=indexAssets({benchmark:{path:'ref'},assets:[asset('a','手背喷水后有可见水珠',120),
    asset('b','前臂水珠清晰',120),asset('c','面部喷水后脸颊上有清晰水珠',120),
    asset('d','橘色棉头在眼下点涂，底部保留三文鱼色备案小字',120)]});
  const p=intent({text:'脸颊上喷水后还有水珠',visualDescription:'手背喷水有水珠'});
  assert.deepEqual(p.checks,['drops']);assert.deepEqual(p.areas,['脸颊']);
  const match=intent=>rankRanges({start:60,end:150,length:90,intent},index).map(x=>x.asset.id);
  assert.deepEqual(match(p),['c']);assert.deepEqual(match(intent({text:'橘色试色'})),[]);
});
test('明确口播法令纹点涂与颜色时，旧喷水描述不串入，静态纹路和无水珠均排除',()=>{
  const index=indexAssets({benchmark:{path:'ref'},assets:[asset('fold','刷头在鼻唇沟处点涂三文鱼色遮瑕液',120),
    asset('still','展示法令纹和三文鱼色包装',120),asset('spray','面部喷水但脸颊看不到水珠',120)]});
  const p=intent({text:'三文鱼色在法令纹点涂',visualDescription:'脸颊喷水后有水珠'});
  assert.deepEqual(p.checks,['fold','color']);assert.equal(p.kind,'fold');
  const choices=intent=>rankRanges({start:60,end:150,length:90,intent},index).map(x=>x.asset.id);
  assert.deepEqual(choices(p),['fold']);
  assert.deepEqual(choices(intent({text:'脸颊喷水后出现水珠'})),[]);
});
function captions(edits,source,overrides=[]){
  const scenes=edits.map(([start,end,text,manual])=>({start,end,text,manualScriptEdit:manual}));
  const matched=scenes.map((s,index)=>({index,text:s.text,sourceRange:{start:s.start,end:s.end},captionTiming:{cues:overrides[index]||[]}}));
  return captionTrack(matched,{benchmark:{id:'b',sourceFingerprint:'v'},productionScenes:scenes,timingReport:{benchmarkId:'b',sourceFingerprint:'v',
    units:[{subtitleCues:source.map(([start,end,text])=>({start,end,text,confidence:.99}))}]}});
}
test('手动拆句可借用确认过的原句时间，改字或不相邻时禁止覆盖',()=>{
  const edits=[[0,1,'柔软亲肤',true],[1,1.08,'的',true],[1.08,1.9,'海绵头',true]];
  const source=[[0,1.06,'柔软亲肤的海绵头']];
  assert.deepEqual(captions(edits,source)(0,32).map(x=>x.text),['柔软亲肤的海绵头']);
  edits[2][2]='替换文字';assert.deepEqual(captions(edits,source)(0,32),[]);
  edits[2][2]='海绵头';edits[2][0]=1.35;assert.deepEqual(captions(edits,source)(0,32),[]);
});
test('对比句尾语气词与识别时间错开，保留分镜文案并丢弃邻句的单帧闪字',()=>{
  const track=captions([[0,3,'看看这个对比哇']],[[0,3,'看看这个对比'],[3,5,'而且它是那种']],
    [[{start:0,end:2.4,text:'看看这个对比哇'}]]);
  assert.deepEqual(track(0,91).map(c=>[c.text,c.end]),[['看看这个对比哇',3]]);
});
test('出镜原声只接受完整整句、同帧长和有口型复核的证据',()=>{
  const text='这款产品是我的日常最爱';
  const story=[shot(0,0,60,'hook'),shot(1,60,150,'creator')],scenes=[scene('a',60,150,text)];
  const a={...asset('k',text,90),creatorAudio:true,transcript:text,speech:[{start:0,end:3}]};
  assert.equal(build(scenes,story,[a])[0].choices[0].asset.id,'k');
  assert.equal(build(scenes,story,[{...a,transcript:'这款产品是我的日常首选'}]).length,0);
  assert.equal(build(scenes,story,[{...a,duration:3.2}]).length,0);
  const ok={area:'脸',tool:'遮瑕液',action:'展示',result:'完妆',evidence:[1,2,3],areaOK:true,productOK:true,toolOK:true,resultOK:true,adjacentOK:true};
  const cut={asset:a,script:[{text}]};
  assert.equal(validate(ok,cut,[0,1,2]),null);
  assert.equal(validate({...ok,lipTimingOK:true},cut,[0,1,2]).lipTimingOK,true);
});
test('模型把错误演示、达人、产品和对比全段连接时只保护达人及同人对比，不吞并独立产品',()=>{
  const story=[shot(0,0,60,'hook'),shot(1,60,150,'demo'),shot(2,150,240,'creator',true),
    shot(3,240,330,'product',true),shot(4,330,420,'demo',true),shot(5,420,510,'compare',true)];
  const scenes=[scene('a',60,150,'涂上这样的橘色'),scene('c',150,245,'我保留的口播',{retainOriginal:true}),
    scene('b',245,330,'用这个产品'),scene('d',330,420,'眼下均匀涂开'),scene('e',420,510,'看前后对比')];
  const gs=build(scenes,story);
  assert.deepEqual(gs.map(g=>[g.start,g.end]),[[60,150],[255,330],[330,510]]);
  assert.equal(gs.at(-1).intent.kind,'compare');
  assert.ok(!gs.some(g=>g.start<245&&g.end>150));
});
test('连续眼下上妆不按重复口播拆开，禁止中途切换人物或另一侧脸',()=>{
  const scenes=[scene('a',60,140,'第一'),scene('b',140,220,'化妆一定要学会遮黑眼圈'),
    scene('c',220,300,'我劝你也要坚持无粉遮瑕')];
  const gs=build(scenes,[shot(0,0,60,'hook'),shot(1,60,300,'demo')]);
  assert.deepEqual(gs.map(g=>[g.start,g.end]),[[60,300]]);
  const answer={area:'眼下',tool:'刷头',action:'点涂',result:'遮住',evidence:[1,2,3],areaOK:true,
    productOK:true,toolOK:true,resultOK:true,adjacentOK:false};
  assert.equal(validate(answer,gs[0],[0,3,7]),null);
  assert.ok(validate({...answer,adjacentOK:true},gs[0],[0,3,7]));
});
test('上一个用户手动连接的动作被锁，不能借物理切点改动另一半',()=>{
  const scenes=[scene('a',60,150,'眼下轻轻涂开',{retainOriginal:true}),scene('b',150,240,'非常服帖',
    {contentJoinSource:'manual',contentJoin:true}),scene('c',240,330,'这是旋转出料设计')];
  const gs=build(scenes,[shot(0,0,60,'hook'),shot(1,60,150,'demo'),shot(2,150,240,'result'),shot(3,240,330,'product')]);
  assert.deepEqual(gs.map(g=>[g.start,g.end]),[[240,330]]);
});
test('只推荐手上这款也不能切剩17帧演示，纯产品镜头仍可微调并排除悬浮特效',()=>{
  const scenes=[scene('a',0,61,'开头',{retainOriginal:true}),scene('b',61,267,'就用我手上这款三资堂遮瑕液')];
  const run=type=>build(scenes,[shot(0,0,60,'speaker'),shot(1,60,267,type)],[asset('hand','右手拿着银色笔身的遮瑕液展示',190),
    asset('render','三维悬浮遮瑕笔，展示笔身和瓶盖',210)]);
  assert.deepEqual(run('demo'),[]);
  const gs=run('product');
  assert.ok(gs.some(g=>g.start===77&&g.end===267&&g.choices.length===1&&g.choices[0].asset.id==='hand'));
  assert.ok(!gs.some(g=>g.choices.some(c=>c.asset.id==='render')));
});
test('锁定比原切点多五帧，避闪区不能截掉手工合并动作的开头',()=>{
  const scenes=[scene('a',0,65,'不动',{retainOriginal:true}),scene('b',65,120,'它的海绵刷头'),
    scene('c',120,195,'柔软亲肤',{contentJoinSource:'manual',contentJoin:true})];
  const gs=build(scenes,[shot(0,0,60,'creator'),shot(1,60,195,'product')],
    [asset('brush','按压刷头有形变，松开回弹',120)]);
  assert.deepEqual(gs,[]);
});
test('优先级窗口保留首条质量最优选项，续跑与已通过的版本两两错位，单位置同来源至多两次',()=>{
  const gs=Array.from({length:10},(_,i)=>({start:60+i*165,end:180+i*165,length:120,priority:1,action:i,
    approved:['a','b','c'].map((s,j)=>({uid:s+i,key:s+i,score:90-j*2,interval:{key:s+i,start:0,end:4}}))}));
  gs[0].preferred='a0';
  const band={target:20,lower:20,upper:23},total=2400;
  const first=schedules(gs,total,band)[0];
  assert.notEqual(first.key,schedules(gs,total,band,'approved',2)[0].key);
  const planned=shortlist(gs,total,band,5,[]).slice(0,5);
  assert.equal(planned[0].key,first.key);
  const accepted=structuredClone(planned.slice(0,2));
  const resumed=shortlist(gs,total,band,3,accepted);
  assert.deepEqual(accepted,planned.slice(0,2));
  for(const rows of [planned,[...accepted,...resumed.slice(0,3)]]){
    assert.equal(rows.length,5);
    const uses=new Map();
    for(const [i,row] of rows.entries()){
      assert.equal(row.frames,480);
      for(const prior of rows.slice(0,i))assert.ok(qualifies(estimate(prior.parts,row.parts)));
      for(const part of row.parts){
        const key=part.start+'|'+part.end+'|'+part.origin;
        uses.set(key,(uses.get(key)||0)+1);assert.ok(uses.get(key)<=2);
      }
    }
  }
});
test('同源子片用原片绝对时间判断连续性与差异，轻微平移和历史缺时标不算差异',()=>{
  const clip=(key,start)=>({key,uid:key,pos:0,score:90,interval:{key:'同一原片',start,end:start+2}});
  const row=c=>[{id:1,start:60,end:120,origin:'同一原片',c}];
  const a=clip('a',7),b=clip('b',9),c=clip('c',15);
  assert.equal(estimate(row(a),row(clip('overlap',8.9))).frames,0);
  assert.equal(estimate(row(a),row()).frames,0);
  assert.deepEqual(estimate(row(a),row(c)),{frames:60,actions:1,shifted:0});
  const duration=next=>schedules([a,next].map((choice,i)=>({start:60+i*60,end:120+i*60,length:60,
    action:i,approved:[choice]})),240,{lower:0,upper:100,target:100})[0].frames;
  assert.equal(duration(b),120);
  assert.equal(duration(c),60);
});
test('两侧有明确完整证据，才可以把独立的新对比镜头与前段示范分开',()=>{
  const {independentComparison}=require('../continuity');
  const decision={newTake:true,leftComplete:true,rightSelfContained:true,linked:false,uncertain:false,
    leftFinish:6,rightBefore:2,rightAfter:7,reason:'第二机位重新演示上妆并完成对比'};
  assert.equal(independentComparison(decision),true);
  for(const item of [{newTake:false},{linked:true},{leftComplete:false},{rightSelfContained:false},
    {uncertain:true},{rightBefore:5},{rightAfter:2},{leftFinish:null},{reason:''}])
    assert.equal(independentComparison({...decision,...item}),false);
  const story=[shot(0,0,60,'hook'),shot(1,60,180,'demo'),{...shot(2,180,300,'compare',true),independentTake:true}];
  const scenes=[scene('a',60,180,'上妆很自然'),scene('b',180,300,'看看这个对比')];
  assert.deepEqual(build(scenes,story).map(g=>[g.start,g.end]),[[60,180],[180,300]]);
  scenes[1].contentJoin=true;scenes[1].contentJoinSource='manual';
  assert.ok(build(scenes,story).every(g=>g.start!==180&&g.end!==180));
});

test('产品口播覆盖眼下点涂时，锁超出一帧也不能只留17帧人物再插入包装',()=>{
  const story=[shot(0,0,267,'speaker'),{...shot(1,267,474,'demo'),reason:'出镜者在眼下点涂'}];
  const scenes=n=>[scene('locked',0,n,'在欧美已经不流行用遮瑕膏了',{retainOriginal:true}),
    scene('a',n,344,'都在用这种遮瑕加校色'),scene('b',344,404,'加丰盈加精华'),scene('c',404,474,'四效合一的三资堂遮瑕液')];
  const assets=[asset('tube','展示遮瑕液产品外观包装',190)];
  assert.deepEqual(build(scenes(268),story,assets),[]);
  assert.deepEqual(build(scenes(267),story,assets).map(g=>[g.start,g.end]),[[267,474]]);
});
