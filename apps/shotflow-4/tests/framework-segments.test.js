'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const ranges=require('../source-ranges');
const {discover,reviewer}=require('../creator-segments');
const storyboard=require('../storyboard');
const {windows}=require('../adaptive-windows');
const {clock}=require('../creator-clock');
const {kind}=require('../whole-takes');
const {layout}=require('../original-production');
const repeatPolicy={original:70,pair:80};
const bgm='一位素人一镜到底，眼下点涂遮瑕并拍匀展示完整妆效，仅 BGM';
test('指定整段素材不视为锁定，指定后仍按完整素材审核',()=>{
  const ctx=sample([['speaker','试试这款遮瑕','普通主播正面口播']]);
  setup(ctx);
  const item=asset('独立口播');
  ctx.assets=[item];
  const plan=[{pickMode:'pin',assetId:item.id,sourceRange:{start:0,end:4},sourceStart:0}];
  const groups=discover(ctx,plan);
  assert.equal(groups.length,1);
  require('../edit-choices').bind(groups,plan);
  assert.equal(groups[0].choices.length,1);
  assert.equal(groups[0].choices[0].manual,true);
});
test('同一人物的两个独立效果展示可单独选，手动合并仍优先',()=>{
  const ctx=sample([['result','不移位','展示防水测试结果'],['result','妆面干净了','展示眼下效果']]);
  const second=ctx.productionScenes[1];
  Object.assign(second,{contentJoin:true,contentJoinSource:'visual',continuityCheck:{status:'same',previousId:'s0'}});
  assert.equal(catalog(ctx).blocks.length,2);
  second.contentJoinSource='manual';
  assert.equal(catalog(ctx).blocks.length,1);
});
function sample(items){
  const story=items.map(([type,script,visual,join=false],id)=>({id,start:id*120,end:id*120+120,type,script,visual,join}));
  const productionScenes=story.map(s=>({id:'s'+s.id,start:s.start/30,end:s.end/30,
    text:s.script||'[无口播]',silent:!s.script,stage:s.type==='cta'?'cta':'general',
    timingSource:'subtitle-sampling',subtitleText:s.script,visualDescription:s.visual}));
  const units=productionScenes.filter(s=>!s.silent).map(s=>({...s,audioText:s.text,audioStart:s.start,audioEnd:s.end,
    subtitleCues:[{start:s.start,end:s.end,text:s.text,confidence:.99}]}));
  return {story,productionScenes,frameworkMode:true,creatorSegments:true,repeatPolicy,assets:[],
    workspaceId:'遮瑕液',workspaceName:'遮瑕液',materialScope:'all',
    benchmark:{id:'b',path:'ref.mp4',sourceFingerprint:'test',duration:4*items.length,cutTimes:story.slice(1).map(s=>s.start/30),
      segments:units.map(({start,end,text})=>({start,end,text}))},
    timingReport:{benchmarkId:'b',sourceFingerprint:'test',units}};
}
const catalog=(ctx,plan=[])=>ranges.catalog(ctx,plan,Math.round(ctx.benchmark.duration*30));
const setup=(ctx,c=catalog(ctx),sourceSelection)=>ranges.select(ctx,{repeatPolicy,sourceSelection},c,true);
const asset=(group,duration=5)=>({id:group,path:group+'.mp4',signature:'x',duration,enabled:true,group,
  creatorAudio:true,transcript:'这款可以用来遮黑眼圈',speech:[{text:'这款可以用来遮黑眼圈',start:0,end:duration}]});
test('两个一镜到底有独立位置，首尾整段可换，完整口播与 KOC 不混用',()=>{
  const ctx=sample([['hook','我用它遮黑眼圈','明星推荐口播'],['demo','',bgm],
    ['creator','我用这个来遮眼下','博主实测完整讲解并展示效果'],['result','',bgm],['speaker','试试这款遮瑕','普通主播正面口播']]);
  const c=catalog(ctx);
  assert.deepEqual(c.blocks.map(x=>x.creatorKind),['star','oneTake','kol','oneTake','speaker']);
  assert.deepEqual(c.rows.map(x=>x.role),['opening','body','body','body','ending']);
  assert.equal(c.rows.length,5);assert.equal(new Set(c.rows.map(x=>x.id)).size,5);
  assert.equal(c.rows.every(x=>x.mode==='whole'&&x.whole),true);
  const b=setup(ctx,c);
  assert.deepEqual([b.lo,b.pairLo,b.baseFrames],[180,120,600]);
  ctx.assets=[asset('明星素材'),asset('KOC片段'),asset('独立口播'),
    {...asset('一镜到底'),musicVerified:true,transcript:'',speech:[]}];
  const groups=discover(ctx,[]);
  assert.deepEqual(groups.map(g=>g.choices.map(c=>kind(c.asset))),c.rows.map(r=>[r.creatorKind]));
  assert.equal(ranges.allowed(ctx,{start:0,end:120,creatorKind:'speaker',creator:true}),false);
  assert.equal(ranges.allowed(ctx,{start:120,end:210,creatorKind:'oneTake',creator:true}),false);
  assert.equal(ranges.allowed(ctx,{start:120,end:240,music:true}),false);
  assert.equal(ranges.allowed(ctx,{start:120,end:240,creatorKind:'oneTake',creator:true}),true);
  assert.deepEqual(catalog(ctx),c);
});
test('整段中任意一帧锁定则全段保留，手选只缩小可用段，重复率始终按全片',()=>{
  const ctx=sample([['product','手持产品','包装特写'],['creator','我来介绍','达人推荐'],['demo','看妆效','眼下涂抹',true],['demo','',bgm]]);
  const prev=catalog(ctx);
  const c=catalog(ctx,[{locked:true,sourceRange:{start:7,end:7+1/30}}]);
  assert.equal(c.lockedFrames,240);
  assert.deepEqual(c.blocks.map(r=>[r.start,r.end,r.locked]),[[0,120,false],[120,360,true],[360,480,false]]);
  assert.throws(()=>setup(ctx,c,{revision:prev.revision}),/变化/);
  assert.throws(()=>setup(ctx,c,{ids:['120-360']}),/勾选/);
  const budget=setup(ctx,c,{ids:['0-120']});
  assert.equal(budget.baseFrames,480);assert.equal(budget.lo,144);
  assert.equal(ranges.allowed(ctx,{start:0,end:120}),true);
  assert.equal(ranges.allowed(ctx,{start:360,end:480,creator:true,creatorKind:'oneTake'}),false);
  assert.equal(ranges.allowed(ctx,{start:0,end:240}),false);
  assert.equal(ranges.describe(ctx).blocks.at(-1).status,'未勾选');
});
test('原片未判定、声音跨段或语义不明的段落保留原画，已知段可独立排片',()=>{
  const ctx=sample([['product','我手上这款','外包装'],['demo','拍开','眼下点涂'],['speaker','看我这款','正面口播'],['creator','另外一款','人物介绍']]);
  ctx.story[1].deferred='未完成';
  ctx.timingReport.units[2].audioStart=7.5;
  const c=catalog(ctx);
  assert.equal(c.pending,1);assert.equal(c.pendingFrames,360);
  assert.equal(c.rows.length,1);assert.equal(c.held.every(r=>r.status==='待判断'&&!r.locked),true);
  assert.match(c.held[1].reason,/口播/);
  assert.equal(setup(ctx,c).baseFrames,480);
  assert.equal(ranges.allowed(ctx,{start:120,end:240}),false);
  assert.equal(ranges.allowed(ctx,{start:60,end:180}),false);
});
test('开场和促单画面进入真实匹配窗口，不因位置封禁，安全边界不串段',()=>{
  const ctx=sample([['hook','我手上这款遮瑕液','手持产品特写'],['cta','赶紧冲这款','产品展示']]);
  ctx.assets=[{id:'a',name:'同款笔身',path:'a',enabled:true,duration:4,
    segments:[{start:0,end:4,description:'手持同款遮瑕笔展示产品包装和笔身',overlay:false}]}];
  setup(ctx);
  const matched=storyboard.matchScenes(ctx.productionScenes,ctx.assets,{original:true,automatic:true,rebuildSubtitles:true,useOriginalTiming:true});
  const groups=windows(matched,ctx);
  assert.deepEqual(groups.map(g=>[g.start,g.end,g.choices.length]),[[0,120,1],[120,240,1]]);
  assert.equal(ranges.allowed(ctx,{start:0,end:240}),false);
  ctx.productionScenes[0].retainOriginal=true;
  setup(ctx);
  assert.deepEqual(windows(matched,ctx).map(x=>x.start),[120]);
});
test('纯音乐对标允许导入，未确认的语音不会冒充一镜到底',()=>{
  const ctx=sample([['demo','',bgm],['demo','',bgm]]);
  const scenes=storyboard.storyboard(ctx.benchmark);
  assert.equal(storyboard.validateScenes(scenes).length,2);
  assert.deepEqual(storyboard.renderSubtitleCues(scenes[0],4),[]);
  assert.deepEqual(catalog(ctx).rows.map(r=>r.creatorKind),['oneTake','oneTake']);
  ctx.benchmark.segments.push({start:1,end:2,text:'这个效果很自然'});
  assert.notEqual(catalog(ctx).blocks[0].creatorKind,'oneTake');
  ctx.benchmark.segments=[];
  ctx.benchmark.cutTimes=[1,4];
  assert.notEqual(catalog(ctx).blocks[0].creatorKind,'oneTake');
});
test('完整独立口播从首帧到末帧，实际音画按新时长，语义不符或类别不符退回',async()=>{
  const ctx=sample([['speaker','这款能遮黑眼圈','普通主播完整口播']]);
  const a=asset('独立口播',6);
  ctx.assets=[a,asset('KOC片段')];setup(ctx);
  for(const [source,semantic] of [['speaker',true],['speaker',false],['kol',true]]){
    const [g]=discover(ctx,[]);g.failed=[];
    const check=reviewer({frames:async(f,ids)=>ids.map(i=>Buffer.from(f+i)),run:async(c,args)=>({code:0,stdout:Buffer.alloc(32000*Number(args[args.indexOf('-t')+1]),10)}),
      ask:async(stage,prompt,data,validate)=>{
        assert.match(prompt,/speaker/);
        const result=stage==='creatorSource'?{kind:source,startClean:true,endClean:true,standalone:true,label:'',uncertain:false,reason:'上下文独立'}:
          {sameCategory:true,sameProduct:true,sameIntent:semantic,entry:true,exit:true,complete:true,captions:true,lipTimingOK:true,uncertain:false,score:98,reason:'完整'};
        validate(result);return result;
      }});
    await check(ctx,g,false,1,async()=>true);
    if(source!=='speaker'||!semantic){assert.equal(g.approved.length,0);continue}
    assert.equal(g.approved.length,1);
    const change=clock([{start:0,end:120,frames:180,id:a.id,kind:'speaker'}]);
    const parts=layout([{assetId:a.id,sourceStart:0,sourceEnd:6,sourceRange:{start:0,end:4},
      text:a.transcript,actionEvidence:g.approved[0].evidence}],ctx,{clock:change});
    assert.equal(change.renderParts(parts)[0].end,180);
  }
});
test('字幕采样与切点差三帧时参考两侧口播，不丢邻句、不改原记录，真实串字幕仍拦截',()=>{
  const ctx=sample([['product','前一段产品','包装特写'],['speaker','这是独立口播','普通主播正面口播'],['demo','展示效果','眼下涂抹']]);
  const [first,middle,last]=ctx.timingReport.units;
  for(const u of [first,middle,last])u.timingEstimated=true;
  first.end=first.subtitleCues[0].end=middle.start=middle.subtitleCues[0].start=3.9;
  middle.end=middle.subtitleCues[0].end=last.start=last.subtitleCues[0].start=7.9;
  const before=structuredClone(ctx);
  assert.equal(catalog(ctx).blocks[1].pending,false);
  const change=clock([{start:120,end:240,frames:180,text:'换入口播',kind:'speaker'}]);
  const result=change.reviewContext(ctx);
  assert.deepEqual(result.timingReport.units.map(u=>[u.text,u.start,u.end]),[['前一段产品',0,3.9],['展示效果',10,14]]);
  assert.equal(result.timingReport.units[1].subtitleCues[0].start,10);
  assert.deepEqual(ctx,before);
  middle.timingEstimated=false;
  assert.match(catalog(ctx).blocks[1].reason,/4\.00 秒.*字幕/);
  middle.timingEstimated=true;middle.audioEnd=8.5;
  assert.match(catalog(ctx).blocks[1].reason,/8\.00 秒.*口播/);
});
test('手动合并两场之间的接点保留，外侧采样多两帧不连带吞入第三镜，锁定一帧仍有效',()=>{
  const ctx=sample([['pain','前一个痛点','黑眼圈'],['demo','点涂遮瑕','素人演示'],['result','展示妆效','素人展示效果']]);
  ctx.productionScenes[0].end=ctx.productionScenes[1].start=3.93;
  Object.assign(ctx.productionScenes[2],{contentJoin:true,contentJoinSource:'manual'});
  assert.deepEqual(catalog(ctx).blocks.map(b=>b.id),['0-120','120-360']);
  ctx.originalLocks=[{sourceRange:{start:119/30,end:4}}];
  assert.equal(catalog(ctx).lockedFrames,120);
  ctx.timingReport.units[0].audioEnd=4.5;
  assert.equal(catalog(ctx).lockedFrames,360);
});
test('字幕里泛指明星不作为出镜标识，配乐与人物介绍有冲突时需要核实',()=>{
  const ctx=sample([['demo','一段听不清的歌词',bgm+'，字幕写为什么明星都喜欢']]);
  ctx.creatorMarks=[{frame:45,label:'为什么明星都喜欢'}];
  ctx.story=require('../creator-segments').protect(ctx);
  assert.equal(ctx.story[0].type,'demo');
  Object.assign(ctx.timingReport.units[0],{subtitleCues:[],timingEstimated:true,status:'仅声音，需核对'});
  assert.match(catalog(ctx).blocks[0].reason,/背景音乐还是人物口播/);
});
