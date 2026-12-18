'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),os=require('node:os'),fs=require('node:fs/promises');
const {windows}=require('../adaptive-windows');
const {matchScenes}=require('../storyboard');
const {layout}=require('../original-production');
const {draftRows,buildPlan}=require('../adaptive-planner');
const {conflict,guard}=require('../caption-boundaries');
const {repairer,measure}=require('../caption-repair');
const line=(start,end,text)=>({start:start/30,end:end/30,text,confidence:.99});
const scene=(c,i)=>({...c,id:'s'+i,stage:'product',visualDescription:'手持遮瑕液展示包装外观',timingSource:'subtitle-sampling',subtitleText:c.text,subtitleCues:[c]});
const asset=id=>({id,path:id,name:id,enabled:true,duration:5,segments:[{start:0,end:5,action:'手持遮瑕液展示外观',description:'包装特写，展示产品外观',complete:true,speaking:false,overlay:false}]});
function setup(d=2){
 const cues=[line(60,150+d,'就用我手上这款遮瑕液'),line(150+d,240,'就用这款精致遮瑕液')];
 const story=[{id:0,start:0,end:60,type:'hook'},{id:1,start:60,end:150,type:'product'},{id:2,start:150,end:240,type:'product'}];
 return {story,assets:[asset('a'),asset('b')],benchmark:{id:'b',path:'ref',sourceFingerprint:'s',duration:8,cutTimes:[2,5]},productionScenes:cues.map(scene),timingReport:{benchmarkId:'b',sourceFingerprint:'s',units:[{subtitleCues:cues}]}};
}
function build(ctx){
  const matched=matchScenes(ctx.productionScenes,ctx.assets,{original:true,automatic:true,rebuildSubtitles:true,useOriginalTiming:true});
  return {groups:windows(matched,ctx),matched};
}
function render(ctx,selected){
  const {matched,groups}=build(ctx);
  const picks=groups.map(g=>selected.includes(g.start)?g.choices[selected.indexOf(g.start)]:null);
  const plan=buildPlan(groups,picks,matched,240);
  return layout(plan,ctx,{automatic:true,rebuildSubtitles:true,safeEdges:groups.flatMap(g=>g.safeEdges)});
}
function edits(parts,preview){
  return parts.filter(p=>p.item).map(p=>({id:p.item.assetId,start:p.start,end:p.end,
    cues:p.cues.map(c=>preview?[c.text,c.start,c.end]:{text:c.text,start:p.start/30+c.start,end:p.start/30+c.end})}));
}
test('跨画 1–4 帧，先按新切点选材，前后均可替换，预审与终审字幕一致',()=>{
  for(const n of [1,2,3,4]){
    const ctx=setup(n),save=structuredClone(ctx.timingReport),at=150+n;
    const {groups}=build(ctx),a=groups.find(g=>g.start===60),b=groups.find(g=>g.start===at);
    assert.equal(a.end,at);assert.equal(a.length,90+n);
    assert.deepEqual(a.captionRepairs,[{side:'end',from:150,to:at,frames:n}]);
    assert.deepEqual(a.safeEdges,[at]);assert.equal(b.coverBefore,true);
    const rows=draftRows(groups,240,{target:75,lower:60,upper:80});
    assert.deepEqual(rows[0].parts.map(p=>[p.start,p.end]),[[60,at],[at,240]]);
    assert(!rows.some(r=>r.parts[0]?.start===at));
    for(const selected of [[60],[60,at]]){
      const parts=render(ctx,selected);
      assert.equal(parts.at(-1).end,240);
      assert(parts.every((p,i)=>p.start===(i?parts[i-1].end:0)));
      for(const preview of [true,false]){
        const e=edits(parts,preview);
        assert.equal(e.length,selected.length);assert.equal(e[0].end,at);
        assert.equal(conflict(ctx,e),undefined);
      }
    }
    assert.deepEqual(ctx.timingReport,save);assert.equal(ctx.story[1].end,150);
    assert(guard(ctx)({start:60,end:150}));
    assert(!render(ctx,[at]).some(p=>p.item),'不能先闪过原画再接上第二段');
  }
});
test('只换后段时覆盖原画头部，旧字幕随原画舍弃，下一句按实际帧起播',()=>{
  for(const n of [1,2,3,4]){
    const ctx=setup(n);ctx.story[1].type='speaker';
    const parts=render(ctx,[150]);
    const g=build(ctx).groups.find(g=>g.start===150);
    assert.deepEqual(g.captionRepairs,[{side:'head',from:150,to:150+n,frames:n}]);
    for(const preview of [true,false]){
      const e=edits(parts,preview);
      assert.equal(e[0].start,150);
      const cue=e[0].cues[0];
      assert.equal(e[0].cues.length,1);
      assert.equal(Math.round((preview?cue[1]:cue.start)*30),preview?n:150+n);
      assert.equal(conflict(ctx,e),undefined);
      const old=ctx.productionScenes[0].text;
      e[0].cues.unshift(preview?[old,0,1/30]:line(150,151,old));
      assert(conflict(ctx,e));
    }
    assert(conflict(ctx,[{start:150,end:240,cues:[]}]));
    assert(conflict(ctx,[{start:150,end:240,cues:[line(150+n,240,'乱改的下一句')]}]));
  }
});
test('已确认的字稿保持原样，实测晚两帧只触发一次本地识别和重新规划',async t=>{
  const ctx=setup(0),root=await fs.mkdtemp(path.join(os.tmpdir(),'seam-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  ctx.timingReport.units[0].confirmed=true;
  const saved=structuredClone(ctx.timingReport);let reads=0;
  ctx.phPixels={root,run:async(_,args)=>{
    reads++;
    assert.equal(JSON.parse(args.at(-1))[0].guess,150);
    return {code:0,stdout:JSON.stringify([{edge:152,observations:[[0,.96],[0,.96],[1,.98],[1,.98]]}])};
  }};
  const old=build(ctx).groups;
  assert.equal(old[0].end,150);
  assert(await measure(ctx,old));
  assert.equal(build(ctx).groups[0].end,152);
  assert.equal(await measure(ctx,old),false);
  assert.equal(reads,1);assert.deepEqual(ctx.timingReport,saved);
  assert.equal(conflict(ctx,edits(render(ctx,[60]),true)),undefined);
  assert(conflict(ctx,[{start:60,end:150}]));
});
test('禁止裁掉动作、口播、整段或锁定画面，超范围及无可信字幕边界不移动',()=>{
  const w={start:60,end:150,product:true,body:[]};
  for(const change of [
    c=>c.story[2].type='creator',c=>c.story[2].type='compare',c=>c.story[2].type='demo',
    c=>c.story[2].type='speaker',c=>c.story[2].reason='旋转出料',c=>c.story[2].join=true,
    c=>c.story[2].end=173,c=>c.story[2].deferred=true,c=>c.manualRanges=true,
    c=>c.allowedRanges=[{start:60,end:150}],c=>c.allowedRanges=[{start:60,end:240,whole:true}],
    c=>c.timingReport.units[0].timingEstimated=true,c=>c.timingReport.sourceFingerprint='other',
    c=>c.timingReport.units[0].subtitleCues[1].end=154/30
  ]){
    const c=setup();change(c);
    assert.equal(repairer(c,[],[])(w),w,String(change));
  }
  assert.equal(repairer(setup(),[],[{start:5,end:151/30}])(w),w);
  assert.equal(repairer(setup(),[{manual:true,scene:{},start:150,end:240}],[])(w),w);
  assert.equal(build(setup(5)).groups.length,0);
  assert(!build(setup(0)).groups.some(g=>g.captionRepairs));
});
test('非物理切入丢弃旧句尾部，不提前换句，不改变原有锁和素材',()=>{
  const ctx=setup(3);
  ctx.story=[{start:60,end:240,type:'product'}];ctx.benchmark.cutTimes=[2];
  const fixed=repairer(ctx,[],[])({start:150,end:240,product:true,body:[]});
  assert.equal(fixed.start,153);assert(!fixed.coverBefore);
  assert(!guard(ctx)(fixed));
});
test('新段内第 4 帧字幕闪回仍否决',()=>{
  const e={start:60,end:150,cues:[['甲',0,3]]};
  assert.match(conflict({},[e,{start:150,end:240,cues:[['乙',0,4/30],['甲',4/30,3]]}]).reason,/闪回/);
});
test('第二个静物画面本身只剩两帧，前镜整段覆盖到下一句，锁定时不得合入',()=>{
  const ctx=setup(2);
  ctx.story.splice(2,0,{id:3,type:'product',start:150,end:152});
  ctx.story[3].start=152;ctx.benchmark.cutTimes.push(152/30);
  const {catalog}=require('../source-ranges');
  ctx.allowedRanges=catalog(ctx,[],240).rows;
  assert.deepEqual(ctx.allowedRanges.map(r=>[r.start,r.end]),[[60,152],[152,240]]);
  const parts=render(ctx,[60]);
  assert.equal(parts.find(p=>p.item)?.end,152);
  assert(!conflict(ctx,edits(parts,false)));
  ctx.originalLocks=[{start:5,end:152/30,retainOriginal:true}];
  ctx.allowedRanges=catalog(ctx,[],240).rows;
  assert(!build(ctx).groups.some(g=>g.start===60));
});
test('只凭粗采样不移切点，画面复测与时间戳一致也能证明串画，低置信度不采信',async t=>{
  const ctx=setup(2),root=await fs.mkdtemp(path.join(os.tmpdir(),'seam-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  ctx.timingReport.units[0].timingEstimated=true;
  assert(!build(ctx).groups.some(g=>g.captionRepairs));
  ctx.phPixels={root,run:async()=>({code:0,stdout:JSON.stringify([{edge:152,observations:[[0,.95],[0,.95],[1,.99],[1,.99]]}])})};
  const {preciseEdges}=require('../ph-caption-recheck');
  await preciseEdges(ctx);
  assert.equal(build(ctx).groups[0].end,152);
  ctx.phCaptionEvidence=null;ctx.benchmark.sourceFingerprint=ctx.timingReport.sourceFingerprint='weak';
  ctx.phPixels.run=async()=>({code:0,stdout:JSON.stringify([{edge:152,observations:[[0,.85],[0,.95],[1,.99],[1,.99]]}])});
  await preciseEdges(ctx);
  assert(!build(ctx).groups.some(g=>g.captionRepairs));
});
test('同个接点只记一次，整段时长变化后回看按成片位置定位',()=>{
  const {applied}=require('../caption-repair');
  const {clock}=require('../creator-clock');
  const {groups}=build(setup(2));
  const t=clock([{start:0,end:60,frames:75}]);
  const parts=groups.flatMap((g,i)=>g.start===150?[]:[{i}]);
  assert.deepEqual(applied(parts,groups,t),[{kind:'cut',from:165,to:167,frames:2}]);
  assert.deepEqual(applied([{i:groups.findIndex(g=>g.start===150)}],groups,t),
    [{kind:'head',from:165,to:167,frames:2}]);
});
test('高分或遗漏否决项不能放行四种明确故障，不把否定说明变成误报',()=>{
  const {grade}=require('../continuity'),{deliveryFault}=require('../public/delivery');
  const row={scores:[25,25,20,15,10,5],veto:[],uncertain:false};
  for(const problem of ['动作截断','字幕闪回','跨画面串字幕','人物错接','同一句字幕串到下一个画面']){
    const x={...row,reason:'切点发生'+problem};
    assert.equal(grade(x).passed,false);
    assert(deliveryFault({splice:{intervals:[x]}}));
    assert.equal(grade({...row,reason:'未发现'+problem}).passed,true);
  }
  assert.equal(deliveryFault({continuity:{overall:{passed:false,veto:['人物错接']}}}),'人物错接');
});
