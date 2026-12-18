'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {discover,reviewer,complete}=require('../creator-segments');
const {clock,comparisonLine}=require('../creator-clock');
const {layout}=require('../original-production');
function asset(duration=13,group='明星素材'){
  const transcript='我平常就是用它来遮眼下黑眼圈的，妆效很自然。';
  return {enabled:true,creatorAudio:true,id:group,name:'出镜素材',group,path:'guest.mp4',signature:'1:1',
    duration,speech:[{start:.05,end:duration-.1,text:transcript}],transcript};
}
function sample(){
  const story=[{start:0,end:150,type:'hook'},{start:150,end:300,type:'creator',visual:'明星推荐'},
    {start:300,end:450,type:'creator',join:true},{start:450,end:900,type:'cta'}];
  const productionScenes=story.map((x,i)=>({id:String(i),start:x.start/30,end:x.end/30,
    stage:'usage',text:['开头','遮住眼下','黑眼圈','结尾'][i]}));
  return {story,creatorSegments:true,productionScenes,workspaceId:'遮瑕液',workspaceName:'遮瑕液',materialScope:'all',
    benchmark:{path:'reference.mp4',id:'sample',cutTimes:[5,10,15],duration:30},
    timingReport:{units:productionScenes.map(s=>({...s,audioText:s.text,audioStart:s.start,audioEnd:s.end,subtitleCues:[s]}))},
    assets:[asset(),asset(7,'KOL片段')]};
}
const vote={kind:'star',startClean:true,endClean:true,standalone:true,uncertain:false,label:'明星推荐',reason:'两边均已结束'};
const ok={sameCategory:true,sameProduct:true,sameIntent:true,entry:true,exit:true,complete:true,
  captions:true,lipTimingOK:true,uncertain:false,score:95,reason:'上下文连贯'};
function fakeReview(source=vote,match=ok){
  return reviewer({frames:async(f,idx)=>idx.map(n=>Buffer.from(f+n)),
    ask:async(stage,prompt,input,validate)=>{const r=stage==='creatorSource'?source:match;validate(r);return r},
    run:async(cmd,args)=>{
      const buf=Buffer.alloc(Number(args[args.indexOf('-t')+1])*32000);
      buf.fill(12,3200,buf.length-3200);
      return {code:0,stdout:buf};
    }});
}
test('整组保留跨镜口播，标识不能越过人工锁、字幕、口播、手动指定与开场结尾',()=>{
  const ctx=sample();
  const [g]=discover(ctx,[]);
  assert.deepEqual([g.start,g.end,g.marker],[150,450,true]);
  for(const edit of [{locked:true},{pickMode:'pin'}])assert.equal(discover(ctx,[{...edit,sourceRange:{start:12,end:13}}]).length,0);
  for(const change of [c=>c.productionScenes[2].retainOriginal=true,c=>c.story[3].join=true,
    c=>c.timingReport.units[1].audioStart=4.5,c=>c.timingReport.units[2].subtitleCues[0].end=15.5,
    c=>c.story[1].type='hook',c=>c.timingReport.units=[]]){
    const c=sample();change(c);assert.equal(discover(c,[]).length,0);
  }
  assert(!complete(asset(2)));assert(!complete(asset(10,'普通素材')));
});
test('同类整段替换需前后文、口型及商品全部通过，不凭明星字样放行',async()=>{
  const ctx=sample();
  for(const [src,out,kind] of [[vote,ok,'明星素材'],[{...vote,kind:'kol'},ok,'KOL片段'],
    [{...vote,kind:'none'},ok],[{...vote,startClean:false},ok],...[{score:89},{exit:false},{entry:false},{sameIntent:false},
      {sameCategory:false},{lipTimingOK:false},{sameProduct:false},{complete:false},{uncertain:true},{captions:false}].map(x=>[vote,{...ok,...x}])]){
    const scene=structuredClone(ctx);
    if(kind==='KOL片段')scene.story[1].visual='达人推荐';
    const [g]=discover(scene,[]);g.failed=[];
    await fakeReview(src,out)(ctx,g,false,3,async()=>true);
    assert.deepEqual(g.approved.map(c=>c.asset.group),kind?[kind]:[]);
  }
});
test('先换长再换短，后续原声和审核问题可回查，差异按对应段落计算',()=>{
  const time=clock([{start:60,end:360,frames:390},{start:450,end:750,frames:210}]);
  assert.deepEqual([60,360,450,750,800].map(time.out),[60,450,540,750,800]);
  assert.equal(time.ref(530),440);
  assert.equal(time.repair({intervals:[{targets:[540]}]}).intervals[0].targets[0],450);
  assert.equal(time.repair({intervals:[],overall:{issueFrame:540}}).overall.issueFrame,450);
  const shifted=time.reviewContext({story:[],productionScenes:[],originalLocks:[{locked:true,sourceRange:{start:12,end:14}}]});
  assert.deepEqual(shifted.originalLocks[0].sourceRange,{start:15,end:17});
  const pair=comparisonLine([{start:450,end:750}],time,'actual');
  assert.deepEqual(pair,[{start:450,end:660,sourceStart:540,file:'actual'}]);
  const ctx=sample();
  const shot={id:'s',text:'旧口播',assetId:'明星素材',sourceStart:0,sourceEnd:13,sourceRange:{start:5,end:15},
    candidateProvider:'creator-segment',actionEvidence:{lipTimingOK:true,creator:{}}};
  assert.throws(()=>layout([shot],ctx),/整段匹配/);
});

for(const kind of ['star','kol','oneTake'])for(const mode of ['常规','快速预审','本地命中','缺口补审'])test(kind+mode+'批次只向排片器提交已审人物段，前后镜保留，比例始终计原片 10 秒',async t=>{
  const fast=mode!=='常规',local=['本地命中','缺口补审'].includes(mode);
  const old=process.env.SHOTFLOW_V11;
  if(local)process.env.SHOTFLOW_V11='1';
  t.after(()=>{if(old==null)delete process.env.SHOTFLOW_V11;else process.env.SHOTFLOW_V11=old});
  const ctx=sample();
  if(kind==='kol'){
    ctx.story[1].visual='素人博主实测';
    ctx.assets=[asset(8,'KOC片段')];
  }
  if(kind==='oneTake'){
    ctx.story.splice(1,2,{start:150,end:450,type:'demo',visual:'素人完整上脸并展示结果，无口播'});
    ctx.benchmark.cutTimes=[5,15];
    ctx.timingReport.units.splice(1,2);
    ctx.assets=[{...asset(12,'一镜到底'),musicVerified:true,transcript:'',speech:[]}];
  }
  const outputEnd=150+30*ctx.assets[0].duration;
  const ranges=require('../source-ranges');
  ctx.sourceCatalog=ranges.catalog(ctx,[],900);
  ctx.allowedRanges=ctx.sourceCatalog.rows;
  const {batch}=require('../batch-engine');
  const {matchScenes}=require('../storyboard');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'creator-batch-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const matched=matchScenes(ctx.productionScenes,[],{original:true,automatic:true,rebuildSubtitles:true,useOriginalTiming:true});
  const stat=await fs.stat(__filename);
  ctx.assets[0].path=__filename;ctx.assets[0].signature=stat.size+':'+stat.mtimeMs;
  const calls=[],check=fakeReview({...vote,kind});
  const creator=async(c,g,only,limit,eligible)=>{
    calls.push(only);
    if(mode==='缺口补审'&&only){g.awaitingChoices=g.choices;g.failed.push('人物段待复核');return}
    if(local&&!only)assert.equal(g.choices.length,1);
    return check(c,g,only,limit,eligible);
  };
  const result=await batch({total:900,context:ctx,matched,report:async()=>{},
    replenish:async()=>assert.fail('不应启动额外补料'),
    body:{matchingStrategy:'adaptive',replacementTargetPercent:50,replacementBudget:{baseFrames:490,totalFrames:900},replacementBasis:'replaceable',requestedOutputCount:1,variants:[{plan:[]}]},
    store:{classify:async(s,p,only)=>{if(local)assert.equal(only,true);return new Map()},controller:{stats:{},limit:3},continuity:{
      source:async()=>ctx.story,creator,preview:async(c,edits)=>{
        assert.equal(c.story.at(-1).end,outputEnd+450);assert.equal(edits[0].currentClaim.text,ctx.assets[0].transcript);
        return {passed:true,intervals:[]};
      },review:async(c,task,s)=>{
        assert.equal(s.at(-1).end,outputEnd+450);assert.equal(s[1].script,ctx.assets[0].transcript);
        return {passed:true,intervals:[],repairs:[]};
      }}},pictures:{compare:async()=>'different',duplicatesOriginal:async()=>false},
    cache:{dir:root,persistent:fast,subtitleStyles:new Map()},
    render:async(plan,verified)=>{
      const parts=layout(plan,ctx,{automatic:true,clock:verified.clock});
      await verified.validate(parts);
      if(fast){
        const trial=await verified.preview([{start:150,end:outputEnd,audio:'creator'}]);
        assert.equal(trial.passed,true);await verified.beforeFull();
      }
      const changed=verified.clock.renderParts(parts).filter(p=>p.item);
      assert.deepEqual(changed.map(p=>[p.start,p.end]),[[150,outputEnd]]);
      const manifest=path.join(root,'test.json');
      await fs.writeFile(manifest,'{"timeline":[]}');
      return {manifest,output:'x',replacementCoverage:{passed:true,passedSeconds:10}};
    }});
  assert.equal(result.stats.creatorSegments.approved,1);
  if(local){
    assert.deepEqual(calls,mode==='缺口补审'?[true,false]:[true]);
    assert.equal(result.stats.localMatch.frames,mode==='缺口补审'?0:300);
  }
  assert.equal(result.tasks.length,1);
  assert.equal(result.stats.actualFrames,300);
});
test('栏目标题和明星同款不触发换人，独立标识配合跨镜口播识别整段，尊重人工切分',()=>{
  const ctx=sample();
  const {protect}=require('../creator-segments');
  for(const s of ctx.story.slice(1,3))Object.assign(s,{type:'demo',visual:'',join:false});
  ctx.creatorMarks=[{frame:200,label:'爱用好物推荐'},{frame:380,label:'明星同款'}];
  assert.equal(discover(ctx,[]).length,0);
  assert.equal(protect(ctx)[1].type,'demo');
  ctx.creatorMarks=ctx.creatorMarks.map(m=>({...m,label:'@明星推荐'}));
  ctx.story=protect(ctx);
  assert.equal(ctx.story[1].type,'creator');
  ctx.timingReport.units[1].audioEnd=10.8;
  const groups=discover(ctx,[]);
  assert.deepEqual(groups.map(g=>[g.start,g.end,g.labels.length]),[[150,450,2]]);
  ctx.productionScenes[2].contentJoinSource='manual';
  assert.equal(discover(ctx,[]).length,0);
});
test('本地画面标识按原片与切点缓存，预估不触发扫描',async t=>{
  const {scan}=require('../creator-marks');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'creator-marks-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const benchmark={path:__filename,duration:24,cutTimes:[6,12]};
  const data=[{frame:90,label:'明星'}];
  let count=0;
  const options={root,run:async()=>{count++;return {code:0,stdout:JSON.stringify(data)}}};
  assert.deepEqual(await scan(benchmark,{...options,cachedOnly:true}),[]);
  await Promise.all([scan(benchmark,options),scan(benchmark,options)]);
  assert.deepEqual(await scan(benchmark,{...options,cachedOnly:true}),data);
  assert.equal(count,1);
  assert.deepEqual(await scan({...benchmark,cutTimes:[10]},{...options,cachedOnly:true}),[]);
});

test('单人完整介绍与试用即使横跨对比，也只整组选 KOC，保留手动合并、锁定和原片预算',async()=>{
  const ctx=sample();
  ctx.story[1]={start:150,end:300,type:'demo',visual:'一位素人出镜，讲解并点涂遮瑕'};
  ctx.story[2]={start:300,end:450,type:'compare',visual:'同一人眼下左右对比'};
  ctx.productionScenes[2].contentJoinSource='manual';
  ctx.productionScenes[2].contentJoin=true;
  ctx.timingReport.units[1].audioText='我用这个遮黑眼圈';
  ctx.timingReport.units[2].audioText='现在看两边的效果';
  ctx.assets=[asset(13),asset(8,'KOC片段'),asset(13,'KOC片段')];
  const catalog=()=>require('../source-ranges').catalog(ctx,[],900);
  const cat=catalog();
  assert.equal(cat.baseFrames,300);
  assert.deepEqual(cat.rows.map(r=>[r.kind,r.creatorKind,r.whole]),[['creator','kol',true]]);
  const [g]=discover(ctx,[]);g.failed=[];
  assert.deepEqual(g.choices.map(c=>c.asset.duration),[8,13]);
  await fakeReview()(ctx,g,false,3,async()=>true);
  assert.equal(g.approved.length,0);assert.match(g.failed[0],/类别/);
  await fakeReview({...vote,kind:'kol',label:''})(ctx,g,false,3,async()=>true);
  assert.equal(g.approved.length,2);
  ctx.assets=[asset(13)];
  ctx.sourceCatalog=cat;
  const [gap]=discover(ctx,[]);
  assert.equal(gap.choices.length,0);assert.match(gap.reason,/KOC/);
  ctx.productionScenes[2].retainOriginal=true;
  assert.equal(discover(ctx,[]).length,0);
  assert.equal(catalog().baseFrames,0);
});

test('一镜到底必须单镜、无讲话、保留音乐，拒绝有口播、没有声音依据或有内部切镜的素材',async()=>{
  const ctx=sample();
  ctx.story.splice(1,2,{start:150,end:450,type:'demo',visual:'一位素人连续点涂、拍匀并展示妆效，仅 BGM，无口型'});
  ctx.timingReport.units.splice(1,2);
  ctx.benchmark.cutTimes=[5,15];
  const take={...asset(8,'一镜到底'),musicVerified:true,speech:[],transcript:''};
  ctx.assets.push(take);
  assert(complete(take));
  assert(!complete({...take,musicVerified:false}));
  assert(!complete({...take,transcript:'（有讲话）'}));
  assert(!complete({...take,speech:[{start:1,end:2,text:'试一下'}]}));
  const [g]=discover(ctx,[]);g.failed=[];
  assert.equal(g.creatorKind,'oneTake');assert.equal(g.choices.length,1);
  await fakeReview({...vote,kind:'oneTake',label:''})(ctx,g,false,2,async()=>true);
  assert.equal(g.approved.length,1);
  assert.equal(require('../source-ranges').catalog(ctx,[],900).rows[0].creatorKind,'oneTake');
  ctx.benchmark.segments=[{start:6,end:10,text:'轻轻拍开'}];
  assert.equal(discover(ctx,[]).length,0);
  ctx.benchmark.segments[0].text='[音乐]';
  assert.equal(discover(ctx,[]).length,1);
  ctx.benchmark.cutTimes.push(10);assert.equal(discover(ctx,[]).length,0);
});

test('拆解同一成片只归档完整连续段，半段不去字幕，普通特写如常处理',()=>{
  const {archiveGroups,combine}=require('../whole-takes');
  const [a,b,c]=['start','middle','end'].map((takePart,i)=>({
    file:'a.mp4',signature:'sig',start:5+i*2,end:7+i*2,takeCategory:'koc',takePart}));
  const short={...a,start:11,end:12,takeCategory:undefined};
  const g=archiveGroups([short,c,a,b]);
  assert.deepEqual(g.finished.map(x=>[x.start,x.end,x.category,x.parts]),[[5,11,'koc',3]]);
  assert.deepEqual(g.ordinary,[short]);assert.equal(g.partial.length,0);
  assert.equal(archiveGroups([a,c]).partial.length,2);
  assert.equal(archiveGroups([a,{...b,takeCategory:'celebrity'},c]).finished.length,0);
  assert.throws(()=>combine([a,b].map(x=>({...x,takeCategory:'oneTake'})),'oneTake'),/连续镜头/);
  assert.throws(()=>combine([a,{...b,signature:'new'}],'koc'),/同一条/);
  assert.throws(()=>combine([a,c],'koc'),/相接/);
});

test('同批同一原声整段不能换位置重复用，同源的其他独立段仍可用',()=>{
  const {canUse,slotCounts}=require('../adaptive-planner');
  const take=(start,offset)=>({parts:[{i:0,start,end:start+300,origin:'source:a',
    c:{asset:asset(12,'KOC片段'),interval:{key:'source:a',start:offset,end:offset+12}}}]});
  const used=slotCounts([take(150,2)]);
  assert.equal(canUse([{}],take(550,2),used,4),false);
  assert.equal(canUse([{}],take(150,20),used,4),true);
});

test('促单后独立一镜到底可检索，字幕署名不当作口播，真实讲话、跨镜和人工改动仍受保护',()=>{
  const {musicOutro}=require('../whole-takes');
  const shot={start:150,end:450,type:'result',visual:'女生展示眼下妆效',script:'（字幕：J Chong）'};
  const ctx={story:[shot],benchmark:{id:'b',sourceFingerprint:'h',cutTimes:[5],segments:[{start:5,end:15,text:shot.script}]},
    productionScenes:[{end:5,stage:'cta'},{start:5,end:15,text:shot.script}],
    timingReport:{benchmarkId:'b',sourceFingerprint:'h',units:[],unmatchedSubtitles:[{text:'遮瑕妆效',start:5,end:15,samples:9,confidence:.99}]}};
  const can=c=>musicOutro(c,c.story,c.productionScenes.slice(1),[]);
  assert(can(ctx));
  for(const change of [c=>c.story[0].join=true,c=>c.productionScenes[1].manualScriptEdit=true,
      c=>c.productionScenes[0].stage='usage',c=>c.benchmark.cutTimes.push(7),c=>c.benchmark.segments[0].text='真的赶紧冲',
      c=>c.timingReport.sourceFingerprint='bad',c=>c.timingReport.units.push({start:6,end:10,audioText:'我用它遮黑眼圈'})]){
    const c=structuredClone(ctx);change(c);assert(!can(c));
  }
});
test('原片审核单列前后上下文，缓存缺失可待审，原片否决后不给出补充素材建议',async()=>{
  const ctx=sample(),[g]=discover(ctx,[]);g.failed=[];
  const checker=reviewer({frames:async(f,idx)=>idx.map(n=>Buffer.from(String(n))),
    ask:async(stage,prompt,items,check,cacheOnly)=>{
      const sections=items.filter(i=>i.section).map(s=>s.frames);
      assert.equal(sections[0].at(-1),149);assert.equal(sections[1][0],150);
      assert.equal(sections[1].at(-1),449);assert.equal(sections[2][0],450);
      if(cacheOnly)throw Error('未找到对应的连贯性复审记录');
      return {...vote,startClean:false,reason:'前句尚未结束'};
    }});
  await checker(ctx,g,true,3,async()=>true);
  assert.equal(g.awaitingChoices.length,g.choices.length);
  const [h]=discover(ctx,[]);h.failed=[];
  await checker(ctx,h,false,3,async()=>true);
  const ranges=require('../source-ranges');
  ctx.sourceCatalog={rows:[{kind:'creator',start:h.start,end:h.end}]};
  assert.equal(ranges.describe(ctx,[h]).rows[0].status,'保留原段');
  assert.equal(require('../production-capacity').supply([h],[],900,10)[0].count,0);
});
