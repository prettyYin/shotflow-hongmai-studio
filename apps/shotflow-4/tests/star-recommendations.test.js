'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const ranges=require('../source-ranges');
const planner=require('../local-plan');
const {timeline}=require('../local-render');
const {sameRecording,complete}=require('../star-recommendations');
const policy={original:70,pair:80};
const clip=(id,script,seconds=12,overrides={})=>({
  id,name:id,enabled:true,path:id+'.mp4',group:'明星素材',creatorAudio:true,signature:'v1',
  duration:seconds,hasAudio:true,transcript:script.join(''),
  speech:script.map((text,i)=>({text,start:seconds*i/script.length,end:seconds*(i+1)/script.length})),...overrides
});
const other=()=>clip('other',['今天给大家分享遮瑕液','轻薄贴肤，有需要的姐妹试一试吧'],13);
function context(parts){
  const story=parts.map(([type,script],i)=>({type,script,start:90*i,end:90*(i+1),id:i,visual:'',join:false}));
  const scenes=story.map(s=>({id:s.id,start:s.start/30,end:s.end/30,text:s.script}));
  const creatorMarks=parts.flatMap(([,,labels=[]],i)=>labels.map(label=>({frame:i*90+15,label})));
  const units=scenes.filter(s=>s.text).map(s=>({...s,audioStart:s.start,audioEnd:s.end,audioText:s.text}));
  return {localMode:true,frameworkMode:true,creatorSegments:true,story,creatorMarks,assets:[],
    benchmark:{id:'b',sourceFingerprint:'b',duration:scenes.at(-1).end,segments:scenes},
    timingReport:{benchmarkId:'b',sourceFingerprint:'b',units},sourceScenes:scenes,productionScenes:scenes};
}
const credit=['@明星小林','小林爱用好物推荐'];
function example(){
  const ctx=context([
    ['pain','前面的独立开场'],
    ['creator','今天分享我的日常遮瑕',credit],
    ['product','更重要的是它防水防汗',['小林爱用好物推荐']],
    ['demo','即使夏天出油出汗',['小琳爱用好物推荐']],
    ['creator','也不会出现移位脱妆的问题',['小林爱用好物推荐']],
    ['result','妆面干净了',['小林爱用好物推荐']],
    ['creator','被黑眼圈困扰的姐妹一定不要错过它',credit],
    ['creator','哎不得不承认哦',['博主实测']]
  ]);
  ctx.story[4].visual='达人推荐，演示完整使用过程';
  return ctx;
}
const catalog=(ctx,plan=[],edits={})=>planner.catalog(ctx,ranges.catalog(ctx,plan,ctx.story.at(-1).end),edits);
function arrange(ctx,plan=[],edits={}){
  const source=catalog(ctx,plan,edits);
  const budget=ranges.select(ctx,{repeatPolicy:policy},source,true);
  return planner.schedule(ctx,{requestedOutputCount:1,variants:[{plan}]},budget);
}
test('推荐中穿插产品、手部和达人示范，局部锁定保护整段，独立达人另起',()=>{
  const ctx=example();
  ctx.assets=[other(),clip('demo',['即使夏天出油出汗'],3,{group:'使用演示',creatorAudio:false})];
  const initial=catalog(ctx);
  assert.deepEqual(initial.blocks.map(b=>b.id),['0-90','90-630','630-720']);
  const lock={locked:true,sourceRange:{start:11,end:11+1/30}};
  const {plans,editMenu}=arrange(ctx,[lock]);
  const src=ctx.sourceCatalog;
  assert.equal(src.lockedFrames,540);
  assert.equal(src.baseFrames,180);
  assert.equal(src.held[0].label,'明星推荐');
  assert.equal(src.held[0].reason,'含已锁定画面');
  assert.equal(src.blocks.at(-1).creatorKind,'kol');
  assert.equal(plans.length,0);
  assert.ok(!editMenu.some(b=>b.start<21&&b.end>3));
  assert.notEqual(initial.revision,src.revision);
  assert.throws(()=>ranges.select(ctx,{repeatPolicy:policy,sourceSelection:{revision:initial.revision}},src,true),/变化/);
  assert.throws(()=>arrange(ctx,[{pickMode:'pin',assetId:'demo',sourceRange:{start:9,end:12},sourceStart:0}]),/分段/);
});
test('局部保留原画、片头和片尾锁定均覆盖推荐，紧贴边界的外部锁不越界',()=>{
  const ctx=example();
  for(const start of [3,12,21-1/30])assert.equal(catalog(ctx,[{pickMode:'keep',sourceRange:{start,end:start+1/30}}]).held[0].id,'90-630');
  assert.ok(catalog(ctx,[{locked:true,sourceRange:{start:0,end:3}}]).rows.some(b=>b.id==='90-630'));
});
test('整段只可换完整且不同的明星口播，旧类型和声音设置不能拆段，音画和后段时间对齐',()=>{
  const ctx=example();
  const script=ctx.story.slice(1,-1).map(s=>s.script);
  ctx.assets=[clip('duplicate',script,18),clip('renamed',script,18.04),
    {...other(),id:'partial',source:{file:'long.mp4',start:42,end:55}},
    {...other(),id:'muted',hasAudio:false},{...other(),id:'cut',usableEnd:10},
    clip('unfinished',['想给大家推荐这个','因为像黑眼圈这种']),
    {...other(),id:'creator',group:'KOC片段',enabled:false}];
  const unavailable=arrange(ctx);
  assert.equal(unavailable.plans.length,0);
  assert.match(unavailable.editMenu.find(r=>r.kind==='star').reason,/保留原段/);
  ctx.assets.push(other());
  const {plans,editMenu}=arrange(ctx,[],{'90-630':{audio:'original',type:'kol'}});
  const b=editMenu.find(r=>r.kind==='star');
  assert.deepEqual(b.choices.map(x=>x.id),['other']);
  assert.equal(b.audioSource,'material');
  assert.equal(plans[0].changed,540);
  const line=timeline(plans[0].rows,720);
  assert.deepEqual(line.map(p=>[p.out,p.frames,p.audio]),[[0,90,'original'],[90,390,'material'],[480,90,'original']]);
  assert.equal(line[1].used,390);assert.equal(line[1].pos,0);assert.equal(line[1].speed,1);
  assert.throws(()=>arrange(ctx,[{pickMode:'pin',assetId:'partial',sourceRange:{start:3,end:21},sourceStart:0}]),/不可用/);
  assert.ok(complete({...other(),wholeArchive:true,source:{file:'archive.mp4'}}));
});
test('字幕标识缺失也能用库中完整口播定位，改名转码后相同录音不回填',()=>{
  const ctx=example();
  ctx.creatorMarks=[];
  const source=clip('known',ctx.story.slice(1,-1).map(s=>s.script),18);
  ctx.assets=[source,other()];
  const b=catalog(ctx).blocks[1];
  assert.equal(b.id,'90-630');
  assert.deepEqual(b.duplicateAssets,['known']);
  const ref=Float32Array.from({length:1200},(_,i)=>3+Math.sin(i*i*.231));
  const audio=ref.slice(152,1052).map(x=>x*1.25+.5);
  assert.equal(sameRecording(ref,audio,90),true);
  assert.equal(sameRecording(ref,new Float32Array(900),90),false);
  ctx.starAudio={ref,samples:new Map([['known',audio]])};
  source.transcript='今天分享一段识别内容完全不同的产品推荐';
  assert.deepEqual(arrange(ctx).editMenu.find(b=>b.kind==='star').choices.map(c=>c.id),['other']);
});
test('同一署名首尾呼应，中间连续几镜没有贴字，仍是一条推荐',()=>{
  const ctx=example();
  ctx.creatorMarks=ctx.creatorMarks.filter(m=>m.frame<180||m.frame>=540);
  assert.deepEqual(catalog(ctx).blocks.map(b=>b.id),['0-90','90-630','630-720']);
});
test('同一类型可重复出现，不把同名独立推荐、不同署名或纯配乐连起来',()=>{
  const ctx=context([['creator','今天来介绍',credit],['product','这款真的推荐给你们',credit],
    ['creator','我来讲另一款',credit],['creator','大家好',['@明星小周','小周爱用好物推荐']],
    ['demo',''],['creator','最后我想推荐这款',credit]]);
  assert.deepEqual(catalog(ctx).blocks.map(b=>b.id),['0-180','180-270','270-360','360-450','450-540']);
  ctx.sourceScenes[1].contentJoinSource='manual';ctx.sourceScenes[1].contentJoin=false;
  assert.equal(catalog(ctx).blocks[0].id,'0-90');
});
test('只显示栏目名、明星同款不能触发，起止没说完时保留原段',()=>{
  const ctx=context([['product','明星同款',['明星同款','爱用好物推荐']],['creator','因为这个',credit]]);
  ctx.assets=[other()];
  const src=catalog(ctx);
  assert.equal(src.blocks[0].kind,'product');
  assert.equal(src.held[0].recommendation,'uncertain');
  assert.equal(src.pendingFrames,90);
  assert.equal(arrange(ctx).plans.length,0);
});
test('无模板时保留同一句中途换画的推荐，尊重后续独立讲述',()=>{
  const ctx=context([['creator','即使夏天出汗',credit],['demo','也不会脱妆'],['creator','接下来我来讲另一支',['达人推荐']]]);
  assert.deepEqual(catalog(ctx).blocks.map(b=>b.id),['0-180','180-270']);
});
test('只有开场署名，连续无署名插画无法确定结尾时先保护，清楚收尾后可以整段替换',()=>{
  const ctx=context([['creator','今天分享我的遮瑕',credit],['product','这款不易脱妆'],['creator','再看看上脸效果'],
    ['creator','大家好，我来讲我的心得',['博主实测']]]);
  ctx.assets=[other()];
  const held=catalog(ctx);
  assert.equal(held.held[0].id,'0-270');
  assert.equal(held.held[0].recommendation,'uncertain');
  assert.equal(arrange(ctx).plans.length,0);
  ctx.timingReport.units[2].audioText='这款推荐给你们';
  assert.equal(catalog(ctx).rows[0].recommendation,'complete');
  assert.equal(arrange(ctx).plans[0].rows[0].id,'0-270');
});
test('框架升级后旧的子镜头选区仍能打开重选，不能提交或自动扩大到整段',()=>{
  const ctx=example(),src=catalog(ctx);
  const body={repeatPolicy:policy,sourceSelection:{ids:['270-360']}};
  assert.ok(ranges.select(ctx,body,src,false));
  assert.deepEqual(ctx.allowedRanges,[]);
  assert.throws(()=>ranges.select(ctx,body,src,true),/重新勾选/);
});
test('明显停顿和口播重新开头能划出独立段落，泛指明星不算署名',()=>{
  const ctx=context([['creator','我的推荐',credit],['creator','我来介绍另一款',credit],['unknown','明星都喜欢用遮瑕液']]);
  const ref=new Float32Array(450).fill(15);
  ref.fill(1,135,165);ctx.starAudio={ref,samples:new Map()};
  ctx.creatorMarks.push({frame:215,label:'明星都喜欢用遮瑕液'});
  ctx.timingReport.units[2].audioText='大家好，明星都喜欢用遮瑕液';
  const rows=catalog(ctx).blocks;
  assert.deepEqual(rows.map(b=>b.id),['0-90','90-180','180-270']);
  assert.notEqual(rows[2].kind,'star');
});
