const test=require('node:test');
const assert=require('node:assert/strict');
const engine=require('../storyboard');
const scenes=[{id:'a',start:0,end:3,text:'这款软魔怎么用',stage:'product',originalText:'这款软魔怎么用'},{id:'b',start:3,end:6,text:'先搅拌再敷上',stage:'usage'}];
const assets=[{id:'p',name:'包装.mp4',group:'产品',tags:['product'],duration:10,enabled:true},{id:'u',name:'搅拌.mp4',group:'使用',tags:['usage'],duration:10,enabled:true}];
test('不同镜头独立选片，生成实际不重复的组合',()=>{
  const footage=assets.flatMap((a,i)=>Array.from({length:3},(_,n)=>({...a,id:i+'-'+n,segments:[{start:1,end:7,description:a.name}]})));
  const plan=engine.matchScenes(scenes,footage,{useOriginalTiming:true});
  const result=engine.buildVariants(plan,100);
  assert.equal(result.variants.length,9);
  assert.equal(new Set(result.variants.map(engine.planSignature)).size,9);
});
test('目标五秒可裁长片，轻微减速并拦截明显缺口',()=>{
  assert.equal(engine.durationFit(7,5).kind,'trim');
  assert.equal(engine.durationFit(4.8,5).kind,'slow');
  assert.equal(engine.durationFit(4,5).shortfall,1);
  const plan=engine.matchScenes([{...scenes[0],end:5}], [{...assets[0],segments:[{start:0,end:4,description:'包装'}]}],{useOriginalTiming:true});
  assert.equal(plan[0].assetId,'');
  assert.equal(plan[0].candidates[0].fit.kind,'missing');
  assert.equal(engine.buildVariants(plan,100).complete,false);
});
test('原版三个独立镜头各有三种选片，锁定和时长不足都沿用原画',()=>{
  const shots=Array.from({length:5},(_,i)=>({...scenes[0],id:String(i),
    start:5*i,end:5*(i+1),retainOriginal:i===0,stage:i===4?'usage':'product'}));
  const footage=Array.from({length:3},(_,i)=>({...assets[0],id:'clip-'+i,
    segments:[{start:1,end:7,description:''},{start:1,end:8,description:''}]}));
  footage.push({...assets[1],duration:4.8});
  const plan=engine.matchScenes(shots,footage,{original:true,useOriginalTiming:true});
  const result=engine.buildVariants(plan,20,{original:true});
  assert.deepEqual(result.choiceCounts,[1,3,3,3,1]);
  assert.equal(result.possible,'27');
  assert.equal(result.variants.length,20);
  assert.equal(new Set(result.variants.map(variant=>engine.planSignature(variant,true))).size,20);
  assert.ok(result.variants.every(variant=>variant[0].locked&&variant[0].keepOriginal&&variant[4].keepOriginal));
});
test('纠错保持分段、原文和来源时间，不随意添加卖点',()=>{const r=engine.optimize(scenes,'软魔=软膜');assert.equal(r.scenes.length,2);assert.equal(r.scenes[0].text,'这款软膜怎么用。');assert.equal(r.scenes[0].originalText,scenes[0].text);assert.equal(r.scenes[1].start,3);assert.equal(r.changes.length,2)});
test('镜头切点和口播不是强制一一对应',()=>{const r=engine.storyboard({duration:6,cutTimes:[1,2,4],segments:[{start:0,end:3,text:'完整的一句话'},{start:3,end:6,text:'另一句话'}]});assert.equal(r.length,2);assert.equal(r[0].sourceShots.length,3)});
test('长句保持完整，不按固定字数截断',()=>{const text='这是一句需要保留原有完整语义并且不能随便按字数拆开的产品介绍';const r=engine.optimize([{...scenes[0],text}]);assert.equal(r.scenes[0].text,text+'。')});
test('匹配有分类依据，缺失素材不能用高画质分数冒充',()=>{const p=engine.matchScenes(scenes,assets);assert.equal(p[0].assetId,'p');assert.equal(p[1].assetId,'u');const missing=engine.matchScenes(scenes,[{...assets[0],id:'other',tags:['general'],group:'其他',name:'风景',quality:100}]);assert.equal(missing[0].assetId,'');assert.throws(()=>engine.validatePlan(missing,assets),/缺少/)});
test('锁定保留人工起点，文案改变后不保留旧锁定结果',()=>{const p=engine.matchScenes(scenes,assets);p[0].locked=true;p[0].sourceStart=2;const r=engine.matchScenes(scenes,assets,{keepLocks:true,previousPlan:p});assert.equal(r[0].sourceStart,2);const edited=engine.matchScenes([{...scenes[0],text:'新文字'},scenes[1]],assets,{keepLocks:true,previousPlan:p});assert.equal(edited[0].locked,false)});
test('无效时间、跨产品素材和未确认片段阻止渲染',()=>{assert.throws(()=>engine.validateScenes([{...scenes[0],end:0}]),/时间/);const p=engine.matchScenes(scenes,assets);assert.throws(()=>engine.validatePlan(p,[assets[1]]),/缺少/);p[0].needsReview=true;assert.throws(()=>engine.validatePlan(p,assets),/需要确认/);p[0].matchConfirmed=true;assert.equal(engine.validatePlan(p,assets).length,2);p[0].sourceStart=11;assert.throws(()=>engine.validatePlan(p,assets),/起点/)});
test('每条字幕都在对应实际配音区间内，文字不丢失',()=>{const text='先搅拌均匀，再敷到脸上。';const c=engine.subtitleCues(text,3,8,6);assert.equal(c.map(x=>x.text).join(''),text);assert.equal(c[0].start,3);assert.equal(c.at(-1).end,8);assert.ok(c.every(x=>x.start>=3&&x.end<=8&&x.end>x.start))});
test('自动匹配区分刷头柔软度和法令纹点涂',()=>{
  const targetedScenes=[
    {id:'brush',start:0,end:2.5,text:'柔软亲肤的海绵头',stage:'product',visualDescription:'手指按压可弯曲的白色刷头展示回弹'},
    {id:'line',start:2.5,end:5,text:'在法令纹处点涂后拍开',stage:'usage',visualDescription:'遮瑕笔在法令纹处点涂浅米色产品'},
  ];
  const targetedAssets=[
    {id:'soft-tip',name:'刷头.mp4',duration:4,enabled:true,tags:['product'],segments:[{start:0,end:4,stage:'product',action:'刷头展示',description:'手指按压白色海绵刷头，展示柔软亲肤和弯曲回弹',overlay:false}]},
    {id:'mouth-line',name:'法令纹.mp4',duration:4,enabled:true,tags:['usage'],segments:[{start:0,end:4,stage:'usage',action:'眼下推开',description:'手持遮瑕液在嘴角附近点涂，随后用手指拍开晕染',overlay:false}]},
  ];
  const plan=engine.matchScenes(targetedScenes,targetedAssets,{original:true,automatic:true,useOriginalTiming:true,rebuildSubtitles:false});
  assert.equal(plan[0].assetId,'soft-tip');
  assert.equal(plan[1].assetId,'mouth-line');
  assert.match(plan[0].matchReason,/刷头柔软度/);
  assert.match(plan[1].matchReason,/法令纹点涂/);
});

test('眼下指腹涂抹与推开可补位复核，粉扑、手背和其它部位不走指腹补位',()=>{
  const shot={id:'a',start:0,end:2,stage:'usage',text:'遮黑眼圈',visualDescription:'用食指在眼下涂抹遮瑕液'};
  const list=['用手指将眼下遮瑕液推开','用粉扑将眼下遮瑕液推开','用手指在脸颊推开遮瑕液','在手背用指腹推开遮瑕液']
    .map((description,i)=>({id:String(i),name:'产品',enabled:true,duration:3,segments:[{start:0,end:3,description,stage:'usage',overlay:false}]}));
  const [m]=engine.matchScenes([shot],list,{original:true,automatic:true,useOriginalTiming:true});
  assert.deepEqual(m.candidates.filter(c=>c.recoveryEligible).map(c=>c.id),['0']);
  assert.equal(m.candidates.find(c=>c.id==='0').automaticEligible,false);
});
