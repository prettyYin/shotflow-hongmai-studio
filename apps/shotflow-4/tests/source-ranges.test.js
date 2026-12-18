'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {catalog,select,describe,allowed}=require('../source-ranges');
const {replacementTarget,checkCoverage,layout}=require('../original-production');
const {governor}=require('../vision-runtime');
const {reviewer}=require('../continuity');
const {windowFrames}=require('../production-capacity');
function reference(){
  const story=[['hook',0,2],['product',2,7],['demo',7,11],['compare',11,16,true],['result',16,52],['cta',52,56]]
    .map(([type,start,end,join=false],id)=>({id,type,start:start*30,end:end*30,join,script:type,visual:'展示同款遮瑕液'}));
  const scenes=story.map(s=>({id:s.id,start:s.start/30,end:s.end/30,text:s.script,visualDescription:s.visual}));
  return {story,benchmark:{duration:56,sourceFingerprint:'one',id:'one',cutTimes:scenes.map(s=>s.end)},
    productionScenes:scenes,originalLocks:[],assets:[]};
}
const req=sourceSelection=>({replacementBasis:'replaceable',replacementTargetPercent:50,sourceSelection});
test('原片 50 秒可选，不随空库、5 秒候选、重复候选及复核状态变化',()=>{
  const ctx=reference(),a=catalog(ctx,[],1680);
  assert.equal(a.baseFrames,1500);
  assert.deepEqual(a.rows.map(r=>r.id),['60-210','210-480','480-1560']);
  const body=req();body.replacementBudget=select(ctx,body,a,true);
  assert.equal(replacementTarget(body).goal,750);
  assert.equal(describe(ctx).rows[0].status,'待匹配');
  ctx.assets.push({id:'added',enabled:true});
  const g={start:60,end:210,choices:[{asset:ctx.assets[0]}]};
  assert.equal(describe(ctx,[g,g]).rows[0].count,1);
  g.approved=g.choices;
  assert.equal(describe(ctx,[g]).rows[0].status,'已复核');
  assert.deepEqual(catalog(ctx,[],1680),a);
  assert.equal(windowFrames([g,g],1680),150);
  assert.equal(allowed(ctx,{start:210,end:330}),false);
  const max=select(ctx,{replacementTargetPercent:100},a,true);
  assert.deepEqual([max.goal,max.hi,max.wholeHi],[1500,1500,1500]);
});
test('手选以勾选帧数为准，10% 也可指定，不对选择二次乘比例',()=>{
  const ctx=reference(),a=catalog(ctx,[],1680),g=a.rows[0];
  const body=req({ids:[g.id,g.id],revision:a.revision});
  body.replacementBudget=select(ctx,body,a,true);
  const band=replacementTarget(body);
  assert.deepEqual([band.lo,band.goal,band.wholeHi,band.target],[150,150,150,10]);
  assert.equal(allowed(ctx,g),true);
  assert.equal(allowed(ctx,a.rows[1]),false);
  assert.equal(allowed(ctx,{start:60,end:208}),false);
  const part={...g,item:{assetId:'one',asset:{path:'one'},sourceStart:0}};
  const coverage=checkCoverage([{start:0,end:60},part,{start:210,end:1680}],body);
  assert.equal(coverage.passed,true);
  assert.equal(coverage.targetSeconds,5);
  assert.equal(select(ctx,req({ids:a.rows.map(x=>x.id)}),a,true).goal,1500);
  assert.throws(()=>select(ctx,req({ids:[]}),a,true),/勾选/);
  assert.throws(()=>select(ctx,req({ids:['60-61']}),a,true),/勾选/);
});
test('字幕待校准仍列出，人工锁定整组生效，旧版或未分析完不能沿用',()=>{
  const ctx=reference();
  ctx.timingReport={units:[{subtitleCues:[{start:6.5,end:7.5,text:'完整的一句'}]}]};
  const a=catalog(ctx,[],1680);
  assert.equal(a.baseFrames,1500);select(ctx,req(),a,true);
  assert.equal(describe(ctx).rows[0].status,'待校准字幕');
  const b=catalog(ctx,[{locked:true,sourceRange:{start:12,end:13}}],1680);
  assert.equal(b.baseFrames,1230);
  assert.throws(()=>select(ctx,req({revision:a.revision}),b,true),/变化/);
  ctx.story[1].deferred='分析中';
  const pending=catalog(ctx,[],1680);
  assert.equal(select(ctx,req(),pending,false),undefined);
  assert.throws(()=>select(ctx,req(),pending,true),/分析/);
  const all=catalog(reference(),[{locked:true,sourceRange:{start:0,end:56}}],1680);
  assert.equal(select(ctx,req(),all,false),undefined);
  assert.throws(()=>select(ctx,req(),all,true),/暂无/);
});
test('纯音乐完整展示保留原声，不生成伪字幕，不放行任何其他无字幕片段',()=>{
  const ctx=reference();
  ctx.productionScenes[1].visualDescription='纯音乐，旋转展示产品';
  ctx.timingReport={benchmarkId:'one',sourceFingerprint:'one',units:[]};
  const src=catalog(ctx,[],1680);
  const r=src.rows[0];assert.equal(r.kind,'music');assert.equal(r.text,'');
  select(ctx,req({ids:[r.id]}),src,true);
  assert.equal(allowed(ctx,r),false);
  assert.equal(allowed(ctx,{...r,music:true}),true);
  ctx.assets=[{id:'a',duration:10,enabled:true,path:'a.mp4',segments:[{start:0,end:10,overlay:false}]}];
  const plan=[{sourceRange:{start:2,end:7},text:'',assetId:'a',duration:5,sourceStart:0}];
  const p=layout(plan,ctx,{rebuildSubtitles:true}).find(p=>p.item);
  assert.deepEqual(p.cues,[]);assert.equal(p.item.text,'');
  ctx.allowedRanges=[{...r,kind:'product'}];
  assert.throws(()=>layout(plan,ctx,{rebuildSubtitles:true}),/字幕时间/);
  ctx.benchmark.segments=[{start:3,end:5}];
  const unconfirmed=catalog(ctx,[],1680);
  assert.ok(unconfirmed.held.some(x=>x.id===r.id&&x.note==='confirm'));
  assert.ok(catalog(ctx,[],1680,{music:[r.id]}).rows.some(x=>x.id===r.id));
  ctx.productionScenes[1].retainOriginal=true;
  assert.ok(!catalog(ctx,[],1680,{music:[r.id]}).rows.some(x=>x.id===r.id));
});
test('原片缓存命中无需抽帧，改单句只使本镜及直接相邻镜头待分析',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'source-selection-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const ctx=reference();ctx.sourceFirst=true;
  ctx.benchmark.path=path.join(root,'test.mp4');
  await fs.writeFile(ctx.benchmark.path,'video');
  let reads=0;
  const service=reviewer({root,model:'test',apiKey:'fixture',controller:governor(),
    readFrames:async(_,ns)=>{reads++;return ns.map(n=>Buffer.from(String(n)))},
    request:async(_,args)=>{
      const rows=JSON.parse(args.body).messages[1].content.filter(i=>i.type==='text').map(i=>JSON.parse(i.text))
        .filter(s=>s.id!=null).map(s=>({id:s.id,type:'product',join:false}));
      return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({rows})}}]})};
    }});
  const run=cacheOnly=>service.source(ctx,1680,cacheOnly);
  assert.ok((await run(true)).every(s=>s.deferred));assert.equal(reads,0);
  assert.ok((await run(false)).every(s=>s.type==='product'));
  ctx.assets.push({id:'added'});ctx.productionScenes[1].retainOriginal=true;
  assert.ok((await run(true)).every(s=>!s.deferred));assert.equal(reads,1);
  ctx.productionScenes[3].text='修改对比';
  assert.deepEqual((await run(true)).filter(s=>s.deferred).map(x=>x.id),[2,3,4]);
  assert.equal(reads,1);
  assert.ok((await run(false)).every(s=>!s.deferred));assert.equal(reads,2);
  assert.ok((await run(true)).every(s=>!s.deferred));assert.equal(reads,2);
});
test('独立人物段按原片整段计时，空库仍可勾选，普通素材不可替代人物口播',()=>{
  const ctx=reference();
  ctx.creatorSegments=true;
  ctx.story[2].type=ctx.story[3].type='creator';ctx.story[2].visual='明星推荐';
  ctx.timingReport={units:ctx.productionScenes.map(s=>({...s,audioText:s.text,audioStart:s.start,audioEnd:s.end,subtitleCues:[s]}))};
  const src=catalog(ctx,[],1680),creator=src.rows.find(x=>x.kind==='creator');
  assert.equal(creator.id,'210-480');
  const b=select(ctx,req({ids:[creator.id]}),src,true);
  assert.equal(b.goal,270);
  assert.equal(allowed(ctx,creator),false);
  assert.equal(allowed(ctx,{...creator,creator:true}),true);
  assert.equal(allowed(ctx,{...creator,creator:true,end:350}),false);
  ctx.productionScenes[3].retainOriginal=true;
  assert.equal(catalog(ctx,[],1680).rows.some(r=>r.kind==='creator'),false);
});
