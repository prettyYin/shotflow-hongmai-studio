'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const ranges=require('../source-ranges');
const planner=require('../local-plan');
const render=require('../local-render');
const creators=require('../creator-narration');
const policy={original:0,pair:0};
function context(segments){
  let start=0;
  const story=segments.map(([type,text,visual,seconds=3],i)=>{
    const s={type,script:text,visual,start,end:start+Math.round(seconds*30),id:i,join:false};
    start=s.end;
    return s;
  });
  const scenes=story.map(s=>({id:s.id,start:s.start/30,end:s.end/30,text:s.script,visualDescription:s.visual}));
  const units=scenes.filter(s=>s.text).map(s=>({audioStart:s.start,audioEnd:s.end,audioText:s.text,
    subtitleCues:[{start:s.start,end:s.end,text:s.text}]}));
  return {story,localMode:true,frameworkMode:true,creatorSegments:true,sourceScenes:scenes,productionScenes:scenes,
    timingReport:{benchmarkId:'b',sourceFingerprint:'s',units},assets:[],
    benchmark:{id:'b',duration:start/30,segments:scenes,sourceFingerprint:'s'}};
}
const begin=['creator','哎不得不承认哦这种低饱和的三文鱼色','达人推荐，对镜讲解'];
const demo=['demo','才是我们这种发青发乌的黑眼圈的本命遮瑕','达人正对镜头介绍、展示眼下点涂'];
const product=['product','而且它是旋转出料的设计','双手旋转出料，刷头特写'];
const end=['creator','有货的话真的赶紧冲','达人推荐，面向镜头介绍'];
const video=()=>context([begin,demo,product,end]);
const take=(id='KOC',extra={})=>({id,name:id,path:id+'.mp4',duration:15,hasAudio:true,creatorAudio:true,
  enabled:true,group:'KOC片段',transcript:'今天给大家分享我的遮瑕心得这款真的很好用',
  speech:[{start:0,end:6,text:'今天给大家分享我的遮瑕心得'},{start:6,end:14.9,text:'这款真的很好用'}],...extra});
const visual=(id='turn',extra={})=>({id,name:id,path:id+'.mp4',group:'产品',duration:2.5,enabled:true,hasAudio:false,
  description:'手指旋转出料，展示海绵刷头',...extra});
function arrange(ctx,{plan=[],edits={},count=1,prior=[],ids}={}){
  const total=ctx.story.at(-1).end;
  const src=planner.catalog(ctx,ranges.catalog(ctx,plan,total),edits);
  const budget=ranges.select(ctx,{repeatPolicy:policy,sourceSelection:{ids}},src,true);
  return planner.schedule(ctx,{requestedOutputCount:count,variants:[{plan}]},budget,prior);
}
const pin=(start,end,assetId)=>({sourceRange:{start,end},pickMode:'pin',assetId,sourceStart:0});
function underLimit(ctx,original,{plan=[],edits={},ids}={}){
  const total=ctx.story.at(-1).end,repeatPolicy={original,pair:50};
  const src=planner.catalog(ctx,ranges.catalog(ctx,plan,total),edits);
  const budget=ranges.select(ctx,{repeatPolicy,sourceSelection:{ids}},src,true);
  const body={requestedOutputCount:1,variants:[{plan}],repeatPolicy};
  const result=planner.schedule(ctx,body,budget);
  for(const p of result.plans)creators.validate(p.rows,ctx.sourceCatalog);
  return {...result,diagnostics:require('../stock-report').diagnostics({ctx,body,budget,...result})};
}
test('12.2 局部插画够用时保留口播，不够才整段换达人，修改目标后重新选择',()=>{
  const ctx=video();ctx.assets=[take(),visual()];
  const local=underLimit(ctx,75);
  assert.equal(local.plans[0].rows[0].assetId,'turn');
  assert.equal(local.diagnostics.estimate,75);
  const alternative=underLimit(ctx,50);
  assert.equal(alternative.plans[0].rows.length,1);
  assert.equal(alternative.plans[0].rows[0].assetId,'KOC');
  assert.equal(alternative.plans[0].rows[0].frames,450);
  assert.equal(alternative.plans[0].rows[0].audio,'material');
  assert.equal(alternative.maxFresh,360);
  assert.equal(alternative.diagnostics.estimate,0);
  assert.equal(alternative.diagnostics.rows[0].treatment,'whole');
  assert.equal(underLimit(ctx,90).plans[0].rows[0].assetId,'turn');
});
test('12.2 保留所有锁定、手动原声、指定插画和未勾选段落，超限单独标注',()=>{
  for(const settings of [{edits:{'0-360':{audio:'original'}}},{plan:[pin(6,9,'turn')]}]){
    const ctx=video();ctx.assets=[take(),visual()];
    const r=underLimit(ctx,50,settings);
    assert.equal(r.plans[0].miss,90);
    assert.equal(r.plans[0].rows[0].assetId,'turn');
    assert.equal(r.diagnostics.shortage,90);
  }
  const ctx=video();ctx.assets=[take(),visual()];
  const keep=underLimit(ctx,50,{plan:[{locked:true,sourceRange:{start:4,end:5}}]});
  assert.equal(keep.plans.length,0);
  assert.equal(keep.diagnostics.lockedFrames,360);
  assert.throws(()=>underLimit(ctx,50,{ids:[]}),/重新勾选/);
  const mix=context([begin,demo,product,end,['demo','','一镜到底，完整使用，背景音乐',5]]);
  mix.assets=[take(),visual()];
  assert.equal(underLimit(mix,50,{ids:['360-510']}).plans.length,0);
});
test('12.2 轻微跨界只将一帧并回锁定画面，真实内部锁不自动释放',()=>{
  const make=()=>context([['hook','第一句','产品特写',2],['demo','第二句','眼下点涂',4]]);
  function lock(end){
    const ctx=make();ctx.assets=[visual('demo',{group:'使用',duration:4,description:'眼下点涂'})];
    return underLimit(ctx,50,{plan:[{locked:true,sourceRange:{start:0,end}}]});
  }
  const r=lock(61/30);
  assert.equal(r.diagnostics.lockedFrames,61);
  assert.deepEqual(r.sourceCatalog.blocks.map(b=>b.id),['0-61','61-180']);
  assert.equal(r.plans[0].rows[0].start,61);
  assert.equal(lock(62/30).diagnostics.lockedFrames,180);
});
test('达人跨五组画面连续讲解，原声不拆段，明星和一镜到底独立',()=>{
  const ctx=context([
    ['creator','我给大家推荐今天这款遮瑕一定不要错过它','明星推荐',5],begin,demo,
    ['pain','但是呢普通的遮瑕去盖','黑眼圈特写'],
    ['creator','那你一定要试一下三资堂的这个遮瑕笔','达人推荐，正面讲解'],
    product,end,['demo','','女子涂抹产品，完整展示效果，无口播，背景音乐',5]
  ]);
  ctx.creatorMarks=[{frame:0,label:'明星推荐'}];
  ctx.assets=[take(),visual()];
  const {plans,matchedFrames}=arrange(ctx);
  const blocks=ctx.sourceCatalog.blocks;
  assert.deepEqual(blocks.map(b=>b.creatorKind),['star','kol','oneTake']);
  assert.equal(blocks[1].id,'150-690');assert.match(blocks[1].text,/三文鱼色 才是我们/);
  assert.equal(plans[0].changed,90);assert.equal(matchedFrames,90);
  assert.deepEqual(plans[0].rows.map(r=>r.id),['510-600']);
  const line=render.timeline(plans[0].rows,840);
  assert.equal(render.audioRuns(line).length,1);
  assert.equal(render.audioRuns(line)[0].frames,840);
  assert.equal(line[1].tempo,1);assert.equal(line[1].audio,'original');
  assert.deepEqual(render.captions([],line[1]),[{start:0,end:90,text:product[1]}]);
  creators.validate(plans[0].rows,ctx.sourceCatalog);
});
test('同一达人整段与插画互斥，手选、预排与生成按原片区间计算',()=>{
  const ctx=video();ctx.assets=[take(),visual()];
  const first=arrange(ctx),parent=ctx.sourceCatalog.blocks[0];
  assert.equal(parent.id,'0-360');assert.equal(parent.treatment,'inserts');
  assert.equal(first.plans[0].rows[0].id,'180-270');
  assert.equal(first.plans[0].rows[0].speed,75/90);
  assert.deepEqual(first.editMenu.filter(b=>b.parentId).map(b=>b.id),['180-270']);
  const edits={'0-360':{type:'product',audio:'material'}};
  const whole=arrange(ctx,{edits});
  assert.equal(whole.plans[0].changed,360);assert.equal(whole.matchedFrames,360);
  assert.equal(whole.plans[0].rows[0].frames,450);assert.equal(whole.plans[0].rows[0].audio,'material');
  creators.validate(whole.plans[0].rows,ctx.sourceCatalog);
  assert.equal(arrange(ctx,{plan:[pin(0,12,'KOC')]}).plans[0].changed,360);
  assert.equal(arrange(ctx,{plan:[pin(6,9,'turn')]}).plans[0].changed,90);
  assert.throws(()=>arrange(ctx,{plan:[pin(0,12,'KOC'),pin(6,9,'turn')]}),/选择一种/);
  assert.throws(()=>arrange(ctx,{plan:[pin(6,9,'turn')],edits}),/选择一种/);
});
test('缺少安全插画才用完整达人段，无素材保留，原声选项不准回退为换声',()=>{
  const ctx=video();ctx.assets=[take(),visual('short',{duration:2.3667}),
    visual('long',{duration:5}),visual('overlay',{overlay:true}),
    visual('bad',{description:'人物手持产品，展示眼下妆效和刷头'}),
    visual('speaker',{description:'面向镜头讲解如何旋转出料，刷头特写'})];
  const batch=arrange(ctx);
  assert.deepEqual(batch.plans[0].rows.map(r=>r.assetId),['KOC']);
  assert.equal(arrange(ctx,{edits:{'0-360':{audio:'original'}}}).plans.length,0);
  ctx.assets.shift();
  assert.equal(arrange(ctx).plans.length,0);
  assert.equal(ctx.sourceCatalog.blocks[0].treatment,'keep');
});
test('历史切片、截断、静音、残句、同录音与重复文字都不能冒充完整口播',()=>{
  const ctx=video(),ref=Float32Array.from({length:600},(_,i)=>8+Math.sin(i*i*.18));
  ctx.starAudio={ref,samples:new Map([['same',ref.slice()]])};
  ctx.assets=[take('same',{duration:12,speech:[{start:0,end:6,text:'推荐'},{start:6,end:12,text:'达人'}]}),
    take('old',{source:{file:'other.mp4',start:0,end:15}}),take('fragment',{duration:89/30}),
    take('missing',{speech:undefined}),take('broken',{indexError:'缺少完整音画'}),
    take('muted',{hasAudio:false}),take('cut',{usableStart:.1}),
    take('duplicate',{transcript:ctx.sourceScenes.map(s=>s.text).join('')}),
    take('unfinished',{transcript:'今天的效果分享就是这个'})];
  assert.equal(arrange(ctx).plans.length,0);
  assert.throws(()=>arrange(ctx,{plan:[pin(0,12,'old')]}),/不可用/);
  ctx.assets.push(take('archive',{source:{file:'old.mp4',start:15,end:30},wholeArchive:true}));
  assert.deepEqual(arrange(ctx).plans[0].rows.map(r=>r.assetId),['archive']);
});
test('旧达人切片仅可复用已标注的无字、无人讲话的完整插入画面，拒绝带声替换',()=>{
  const ctx=video();
  const clean={start:2,end:5,action:'手指旋转出料，展示海绵刷头',complete:true,speaking:false,overlay:false};
  ctx.assets=[take('archive',{source:{file:'old.mp4',start:1,end:16},segments:[clean]})];
  const first=arrange(ctx);
  const row=first.plans[0].rows[0];
  assert.equal(row.pos,60);assert.equal(row.audio,'original');assert.equal(row.parentId,'0-360');
  assert.equal(arrange(ctx,{edits:{'0-360':{audio:'material'}}}).plans.length,0);
  for(const issue of [{overlay:true},{speaking:true},{speaking:undefined},{complete:false},{staticOverlay:true}]){
    ctx.assets[0].segments=[{...clean,...issue}];
    assert.equal(arrange(ctx).plans.length,0);
  }
});
test('手动标记达人类型也不能用残缺口播，当选择保留原声时隐藏整段替换候选',()=>{
  const ctx=context([product]);
  ctx.assets=[take('archive',{source:{file:'old.mp4',start:1,end:16}})];
  const edits={'0-90':{type:'kol',audio:'material'}};
  assert.equal(arrange(ctx,{edits}).plans.length,0);
  ctx.assets.push(take());
  assert.equal(arrange(ctx,{edits}).plans[0].rows[0].assetId,'KOC');
  const source=video();source.assets=[take(),visual()];
  const m=arrange(source,{edits:{'0-360':{audio:'original'}}}).editMenu;
  assert.match(m[0].quote,/三文鱼色 才是我们/);
  assert.equal(m[0].choices.length,0);assert.equal(m[1].choices.length,1);
});
test('达人整段包含局部锁时保留，旧指定、续做和重试均不能引回残缺素材',()=>{
  const ctx=video();ctx.assets=[take(),visual()];
  const one=arrange(ctx).plans[0].rows;
  const old={...one[0],start:0,end:90,id:'0-90',audio:'material',frames:89,assetId:'old'};
  assert.throws(()=>creators.validate([old],ctx.sourceCatalog),/整段替换/);
  assert.throws(()=>creators.validate([{...one[0],tempo:1.05}],ctx.sourceCatalog),/插入画面/);
  assert.throws(()=>arrange(ctx,{plan:[pin(0,3,'old')]}),/分段/);
  assert.throws(()=>arrange(ctx,{ids:['0-90']}),/重新勾选/);
  const resumed=arrange(ctx,{count:3,prior:[[old]]});
  assert(resumed.plans.every(p=>p.rows.every(r=>r.assetId!=='old')));
  const keep={pickMode:'keep',sourceRange:{start:6.5,end:6.6}};
  assert.equal(arrange(ctx,{plan:[keep]}).plans.length,0);
  assert.equal(ctx.sourceCatalog.lockedFrames,360);
  assert.throws(()=>arrange(ctx,{plan:[keep,pin(6,9,'turn')]}),/锁定/);
});
test('相邻两段达人讲解、人工分界、纯音乐不跨段',()=>{
  const ctx=context([begin,product,end,['creator','大家好给大家推荐产品','博主实测'],product,end]);
  ctx.assets=[visual(),visual('other')];
  const r=arrange(ctx);
  assert.deepEqual(ctx.sourceCatalog.blocks.map(b=>b.id),['0-270','270-540']);
  assert.equal(r.plans[0].changed,180);
  ctx.sourceScenes[2].contentJoinSource='manual';ctx.sourceScenes[2].contentJoin=false;
  arrange(ctx);assert.equal(ctx.sourceCatalog.blocks[0].end,180);
});
test('真实字幕跨越插入边界时保留原画，采样差两帧时去掉下一句的短暂闪现',()=>{
  const ctx=video();ctx.assets=[visual()];
  const units=ctx.timingReport.units;
  units[3].subtitleCues[0].start=8.6;
  assert.equal(arrange(ctx).plans.length,0);
  units[3].subtitleCues[0].start=8.94;
  units[2].subtitleCues[0].end=8.94;
  for(const u of units)u.timingEstimated=true;
  const row=arrange(ctx).plans[0].rows[0];
  assert.deepEqual(render.captions([],row),[{start:0,end:90,text:product[1]}]);
});
test('同一口播更换多处插画时仅统计实际选中区间，10 个方案不混入整段换声',()=>{
  const ctx=context([begin,product,demo,product,end]);
  ctx.assets=[take(),...Array.from({length:12},(_,i)=>visual('转动'+i))];
  const batch=arrange(ctx,{count:10});
  assert.equal(batch.plans.length,10);
  assert.equal(batch.matchedFrames,180);
  for(const p of batch.plans){
    assert(p.changed<=180);assert(p.rows.every(r=>r.parentId==='0-450'&&r.tempo===1&&r.audio==='original'));
    creators.validate(p.rows,ctx.sourceCatalog);
  }
});
