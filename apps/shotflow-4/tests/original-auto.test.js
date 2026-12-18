'use strict';

const assert=require('node:assert/strict');
const test=require('node:test');
const {matchScenes,buildVariants}=require('../storyboard');
const {layout,visualChange,encodingRuns,checkReplacementTarget,protectShortSplices,replacementTarget,limitCoverage,checkCoverage,offsetStarts}=require('../original-production');

const options={original:true,automatic:true,useOriginalTiming:true};
const shot=(id,start,end,extras={})=>({id,start,end,text:'在眼下涂开遮瑕液',stage:'usage',...extras});
const asset=(id,duration,description,overlay=false)=>({id,duration,enabled:true,name:id,description:'',tags:['usage'],
  segments:description?[{start:0,end:duration,stage:'usage',description,overlay}]:[]});
const match=(scenes,assets,count=3)=>buildVariants(matchScenes(scenes,assets,options),count,options);

test('长素材重定位先检查靠前动作，再检查中段',()=>{
  assert.deepEqual(offsetStarts(0,11.933333,2.566667),[1.1666666666666667,4.666666666666667]);
  assert.deepEqual(offsetStarts(0,3,2.5),[]);
});

test('锁定、只有分类、时长不足、有叠字和动作不符均保留原画',()=>{
  const scenes=[shot('locked',0,1,{retainOriginal:true}),shot('replace',1,3),shot('too-long',3,7)];
  const assets=[asset('tag-only',9),asset('short',1.9,'眼下涂开遮瑕液'),
    asset('overlay',9,'眼下涂开遮瑕液',true),asset('different',9,'手背试色'),asset('right',3,'眼下涂开遮瑕液')];
  const result=match(scenes,assets);
  assert.equal(result.variants.length,1);
  const [locked,replaced,fallback]=result.variants[0];
  assert.ok(locked.keepOriginal&&locked.locked);
  assert.equal(replaced.assetId,'right');
  assert.ok(replaced.matchConfirmed&&!replaced.needsReview);
  assert.ok(fallback.keepOriginal);
});

test('自动匹配区分演示部位和防水实拍',()=>{
  const scenes=[
    shot('nose',0,1,{text:'在鼻翼推开遮瑕液',visualIntent:'在鼻翼推开遮瑕液'}),
    shot('water',1,2,{text:'喷水展示防水',visualIntent:'给脸颊喷水，展示水珠'}),
  ];
  const assets=[
    asset('eye',3,'在眼下推开遮瑕液'),
    asset('nose',3,'在鼻翼推开遮瑕液'),
    asset('swatch',3,'手背试色，展示遮瑕液妆效'),
    asset('water',3,'在脸颊喷水，展示水珠'),
  ];
  assert.deepEqual(match(scenes,assets).variants[0].map(item=>item.assetId),['nose','water']);
  assert.ok(match(scenes,[assets[0],assets[2]]).variants[0].every(item=>item.keepOriginal));
});

test('连续动作使用一段连贯素材，无法覆盖整段则都保留原画',()=>{
  const scenes=[shot('a',0,2.01),shot('b',2.01,4,{contentJoin:true})];
  const short=asset('short',3,'眼下涂开遮瑕液');
  const long=asset('long',5,'眼下涂开遮瑕液');
  assert.ok(match(scenes,[short]).variants[0].every(item=>item.keepOriginal));
  const [first,second]=match(scenes,[short,long]).variants[0];
  assert.equal(first.assetId,'long');
  assert.equal(second.assetId,'long');
  assert.equal(second.sourceStart,2);
});

test('统计已渲染的实际区间，素材不可用自动按原画计算',()=>{
  const assets=[asset('right',5,'眼下涂开遮瑕液')];
  const scenes=[shot('a',0,4),shot('b',4,5,{retainOriginal:true})];
  const [plan]=match(scenes,assets).variants;
  const benchmark={duration:10,scenes};
  const parts=layout(plan,{benchmark,assets},options);
  assert.deepEqual(visualChange(parts,plan.length),{replacedClips:1,totalClips:2,replacedClipPercent:50,replacedPercent:40,retainedPercent:60});
  const originalParts=layout(plan,{benchmark,assets:[]},options);
  assert.deepEqual(visualChange(originalParts,plan.length),{replacedClips:0,totalClips:2,replacedClipPercent:0,replacedPercent:0,retainedPercent:100});
});

test('同一成片禁止复用重叠画面，点涂和推开是不同动作',()=>{
  const scenes=[shot('a',0,1,{text:'在眼下点涂遮瑕液'}),shot('b',1,2),shot('c',2,3)];
  const assets=[asset('dot',4,'在眼下点涂遮瑕液'),asset('blend',4,'在眼下涂开遮瑕液')];
  const [plan]=match(scenes,assets).variants;
  assert.deepEqual(plan.map(s=>s.keepOriginal?'原画':s.assetId),['dot','blend','原画']);
});

test('只在确认干净且有原始字幕时间的替换画面中重铺字幕',()=>{
  const scenes=[shot('a',0,2,{recognitionSync:{text:'在眼下涂开遮瑕液',cues:[{start:0,end:1,text:'在眼下'},{start:1,end:2,text:'涂开遮瑕液'}]}})];
  const clean=asset('right',3,'眼下涂开遮瑕液');
  const [plan]=match(scenes,[clean]).variants;
  const context={benchmark:{duration:2,scenes},assets:[clean]};
  assert.equal(layout(plan,context,{...options,rebuildSubtitles:true})[0].cues.length,2);
  assert.match(layout([{...plan[0],captionTiming:null}],context,{...options,rebuildSubtitles:true})[0].fallback,/字幕时间/);
  clean.segments[0].overlay=null;
  assert.match(layout(plan,context,{...options,rebuildSubtitles:true})[0].fallback,/未确认去字幕/);
});

test('裁出的小片段按自身时间检查字幕，按原片时间识别重复',()=>{
  const clean=asset('cut',3,'眼下涂开遮瑕液');
  clean.source={file:'/source.mp4',start:80,end:83};
  const duplicate={...clean,id:'renamed'};
  const plan=['cut','renamed'].map((assetId,i)=>({
    id:assetId,assetId,text:'在眼下涂开遮瑕液',sourceStart:0,sourceEnd:2,
    sourceRange:{start:i*2,end:i*2+2},
    captionTiming:{cues:[{start:i*2,end:i*2+2,text:'在眼下涂开遮瑕液'}]},
  }));
  const parts=layout(plan,{benchmark:{duration:4},assets:[clean,duplicate]},{...options,rebuildSubtitles:true});
  assert.equal(parts[0].item.assetId,'cut');
  assert.equal(parts[0].cues.length,1);
  assert.match(parts[1].fallback,/重复/);
});

test('字幕切点晚于实际镜头两帧时，锁定原画的衔接完整保留',()=>{
  const scenes=[shot('locked',0,1.067,{retainOriginal:true}),shot('later',1.067,3)];
  const assets=[asset('right',4,'眼下涂开遮瑕液')];
  const benchmark={duration:3,cutTimes:[1],scenes};
  const raw=matchScenes(scenes,assets,options);
  assert.ok(raw[1].assetId);
  assert.ok(buildVariants(raw,1,{...options,benchmark}).variants[0].every(s=>s.keepOriginal));
  const guarded=layout(raw,{benchmark,assets},options);
  assert.equal(visualChange(guarded,2).replacedClips,0);
  assert.match(guarded[1].fallback,/切断原片镜头/);
  assert.equal(encodingRuns(guarded).length,1);
});

test('连续素材只编码一次，字幕仍按各自时间出现',()=>{
  const first={start:30,end:60,item:{assetId:'clip',sourceStart:2},cues:[{start:.2,end:.8,text:'第一句'}]};
  const second={start:60,end:90,item:{assetId:'clip',sourceStart:3},cues:[{start:.1,end:.9,text:'第二句'}]};
  const runs=encodingRuns([first,second]);
  assert.equal(runs.length,1);
  assert.deepEqual(runs[0].cues.map(cue=>cue.start),[.2,1.1]);
  assert.equal(second.cues[0].start,.1);
});

test('视频轨比原声音轨短时，画面只覆盖原视频帧数',()=>{
  const plan=[{id:'a',keepOriginal:true,sourceRange:{start:0,end:2.04}}];
  const parts=layout(plan,{benchmark:{duration:2.04,videoDuration:2,scenes:[]},assets:[]},options);
  assert.deepEqual(parts.map(({start,end})=>[start,end]),[[0,60]]);
});

test('优先段先选稀缺素材，输出仍沿用原片顺序',()=>{
  const scenes=[shot('ordinary',0,1),shot('priority',1,2,{preferReplacement:true})];
  const [plan]=match(scenes,[asset('only',3,'眼下涂开遮瑕液')]).variants;
  assert.deepEqual(plan.map(s=>[s.sceneId,s.keepOriginal]),[['ordinary',true],['priority',false]]);
});

test('最低替换比例依实际区间判断，低于目标拦截',()=>{
  const parts=[{start:0,end:30,item:{}},{start:30,end:100}];
  assert.doesNotThrow(()=>checkReplacementTarget(parts,30));
  assert.throws(()=>checkReplacementTarget(parts,40),/30.0%.*40%/);
});

test('低于目标三个点以内提示并允许，超过才拦截',()=>{
  const parts=[{start:0,end:289,item:{}},{start:289,end:1000}];
  assert.match(checkReplacementTarget(parts,30),/28\.9%.*继续生成/);
  assert.doesNotThrow(()=>checkReplacementTarget(parts,31.9));
  assert.throws(()=>checkReplacementTarget(parts,32),/低于设定/);
});

test('替换段之间几帧原画会触发整段回退，原画内部自然切点不受影响',()=>{
  const parts=[{start:0,end:49,item:{assetId:'left',sourceStart:0}},{start:49,end:53},
    {start:53,end:100,item:{assetId:'right',sourceStart:2}},{start:100,end:200}];
  assert.equal(protectShortSplices(parts),true);
  assert.equal(encodingRuns(parts).length,1);
  assert.match(parts[0].fallback,/闪画/);
  assert.equal(protectShortSplices(parts),false);
});

test('整片目标允许正负三个点，并受 20%–50% 交付边界约束',()=>{
  const parts=frames=>[{start:0,end:frames,item:{}},{start:frames,end:1000}];
  assert.deepEqual(replacementTarget({replacementTargetPercent:20}),{target:20,lower:20,upper:23});
  assert.deepEqual(replacementTarget({replacementTargetPercent:50}),{target:50,lower:47,upper:50});
  assert.throws(()=>replacementTarget({replacementTargetPercent:19}),/20%–50%/);
  assert.throws(()=>checkCoverage(parts(199),{replacementTargetPercent:20}),/19.9%.*20%–23%/);
  assert.throws(()=>checkCoverage(parts(501),{replacementTargetPercent:50}),/50.1%.*47%–50%/);
  const settings={replacementTargetPercent:30};
  assert.ok(checkCoverage(parts(270),settings).passed);
  assert.equal(checkCoverage(parts(330),settings).differencePoints,3);
  assert.throws(()=>checkCoverage(parts(120),settings),error=>error.coverage.actualPercent===12);
  assert.equal(checkCoverage(parts(120),{...settings,replacementPreview:true}).passed,false);
});

test('用较接近目标的完整区间组合，锁定时长仍计入分母',()=>{
  const source=(assetId,score,sourceStart=0)=>({assetId,score,sourceStart});
  const parts=[
    {start:0,end:80,item:source('continuous',95)},
    {start:80,end:160,item:source('continuous',95,80/30)},
    {start:160,end:290,item:source('close',90)},
    {start:290,end:500,item:source('long',98)},
    {start:500,end:1000,locked:true},
  ];
  const settings={replacementTargetPercent:30};
  limitCoverage(parts,replacementTarget(settings));
  assert.deepEqual(parts.filter(part=>part.item).map(part=>part.item.assetId),['continuous','continuous','close']);
  assert.equal(checkCoverage(parts,settings).actualPercent,29);
  assert.equal(visualChange(parts,5).replacedPercent,29);
  assert.ok(parts.at(-1).locked);
});

test('补找候选保留给独立镜头，锁定镜头和紧靠切点的区间跳过',()=>{
  const choice={assetId:'other',start:0,end:4};
  const retained=(id,start,end,extras={})=>({id,keepOriginal:true,sourceRange:{start,end},recoveryRanges:[choice],
    captionTiming:{cues:[{start,end,text:'同一句字幕'}]},...extras});
  const plan=[retained('first',0,2),retained('close',2,4),retained('locked',4,6,{locked:true})];
  const parts=layout(plan,{benchmark:{duration:6,cutTimes:[0,3.9,6]},assets:[]},
    {automatic:true,rebuildSubtitles:true,recover:true});
  assert.equal(parts[0].recovery.shot.id,'first');
  assert.deepEqual(parts[0].recovery.choices,[choice]);
  assert.equal(parts[0].recovery.cues[0].sampleStart,0);
  assert.equal(parts.filter(part=>part.recovery).length,1);
});

test('替换率相同的未达标组合按实际素材和裁切位置区分',()=>{
  const coverage=(assetPath,sourceStart)=> {
    const parts=[
      {start:0,end:159,item:{assetId:assetPath,asset:{path:assetPath},sourceStart}},
      {start:159,end:1000},
    ];
    try{
      checkCoverage(parts,{replacementTargetPercent:30});
      assert.fail('比例未达标时应返回质检缺口');
    }catch(error){
      assert.equal(error.coverage?.actualPercent,15.9);
      return error.coverage.pictureSignature;
    }
  };
  assert.equal(coverage('/a.mp4',0),coverage('/a.mp4',0));
  assert.notEqual(coverage('/a.mp4',0),coverage('/b.mp4',0));
  assert.notEqual(coverage('/a.mp4',0),coverage('/a.mp4',1));
});
