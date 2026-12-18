'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os'),path=require('node:path');
const {promisify}=require('node:util');
const exec=promisify(require('node:child_process').execFile);
const {framework}=require('../public/replacement-budget');
const planner=require('../local-plan');
const renderer=require('../local-render');
const {check,checkpoints}=require('../local-check');
const {status}=require('../public/delivery');
const clip=(name,duration,opts={})=>({id:name,name,path:name,duration,group:'产品展示',enabled:true,hasAudio:true,...opts});
const block=(start,end,opts={})=>({id:start+'-'+end,start,end,kind:'product',brief:'产品包装',audioSource:'original',...opts});
const build=(rows,assets,n=1,policy={original:70,pair:80},plan=[],prior=[])=>{
  const total=rows.at(-1).end;
  const sourceCatalog={total,rows:rows.filter(r=>!r.locked)};
  return planner.schedule({assets,sourceCatalog,allowedRanges:sourceCatalog.rows},{requestedOutputCount:n,variants:[{plan}]},framework(policy,total),prior);
};
test('12.1 本地可选列表按同类或动作排序，历史复审不拦截，禁用文件不出现',()=>{
  const inputs=[clip('a',5,{description:'眼下拍开',group:'使用'}),clip('b',6,{reviewHold:true}),clip('c',5,{offline:true}),clip('d',6,{enabled:false}),clip('e',1,{group:'使用',description:'手臂试色'})];
  const choices=planner.match(block(0,150,{brief:'眼下拍开'}),planner.index(inputs));
  assert.deepEqual(choices.map(c=>c.x.a.id),['a','b']);
});
test('12.1 首次导入无历史类型也能按画面、口播和本地标签匹配',()=>{
  const sourceScenes=[{start:0,end:5,text:'先取出刷头'},{start:5,end:10,stage:'usage'},{start:10,end:15,silent:true}];
  const blocks=sourceScenes.map(s=>block(s.start*30,s.end*30,{kind:undefined,brief:''}));
  planner.catalog({sourceScenes},{blocks,total:450,lockedFrames:0});
  assert.deepEqual(blocks.map(b=>b.kind),['product','demo','music']);
  assert.equal(build(blocks,[clip('a',5)]).plans.length,1);
});
test('12.1 同类整段可出现多次，局部锁定、手改类型和声音独立',()=>{
  const blocks=[block(0,180,{locked:true,creatorKind:'oneTake'}),block(180,310,{creatorKind:'oneTake'}),block(310,450)];
  const src=planner.catalog({sourceScenes:[]},{blocks,total:450,lockedFrames:180},{'310-450':{type:'kol',audio:'original'}});
  assert.equal(src.held.length,1);assert.equal(src.rows[0].audioSource,'material');
  assert.equal(src.rows[1].kind,'kol');assert.equal(src.rows[1].audioSource,'original');
  assert.equal(src.baseFrames,270);
});
test('12.1 普通换画先选完整覆盖，变速至上限后仅允许小缺口，超长裁尾',()=>{
  const {frames,used,tempo,speed}=planner.fit(150,114,'original',false);
  assert.ok(Math.abs(frames/30-4.75)<=1/60+1e-6);
  assert.equal(used,114);assert.equal(tempo,150/frames);
  assert.ok(speed>=.8&&speed<=1.25);
  assert.ok(planner.fit(150,90,'original',true).reason);
  assert.equal(planner.fit(150,240,'original',false).used,187);
  assert.ok(planner.fit(300,222,'original',false).reason);
  const {plans,editMenu}=build([block(0,150)],[clip('short',3.8),clip('cover',4.1)]);
  const batch=build([block(0,150)],[clip('short',3.8),clip('cover',4.1)],2);
  assert.deepEqual(batch.plans.map(p=>p.rows[0].assetId),['cover','short']);
  assert.equal(plans[0].rows[0].assetId,'cover');assert.equal(editMenu[0].choices.length,2);
});
test('12.1 完整段保留新素材时长和声音，静音仅可改用对标声音，自动回退原画',()=>{
  for(const [kind,group,n,m] of [['star','明星素材',10,13],['kol','KOC片段',15,12],['oneTake','一镜到底',19,22],['speaker','独立口播',8,9]]){
    const segment=block(0,n*30,{kind,audioSource:'material'});
    const silent=clip('silent',n,{creatorAudio:true,group,hasAudio:false});
    const sound=clip('sound',m,{creatorAudio:true,group});
    const {plans,editMenu}=build([segment],[silent,sound]);
    assert.equal(editMenu[0].choices.length,2);
    assert.equal(plans[0].rows[0].frames,m*30);
    assert.equal(plans[0].rows[0].audio,'material');
    assert.equal(build([segment],[silent]).plans.length,0);
    assert.equal(build([{...segment,audioSource:'original'}],[silent]).plans.length,1);
  }
});
test('12.1 超限仍可出片，10 个独立候选可排 10 条，原片和同方案不凑数',()=>{
  const assets=Array.from({length:10},(_,i)=>clip('item'+i,5));
  const rows=[block(0,150),block(150,300,{locked:true})];
  const policy={original:40,pair:30};
  const r=build(rows,assets,10,policy);
  assert.equal(r.plans.length,10);
  assert.ok(r.plans.every(p=>p.miss>0));
  assert.equal(new Set(r.plans.map(p=>p.rows[0].assetId)).size,10);
  assert.equal(build(rows,[assets[0]],10,policy).plans.length,1);
  assert.equal(build(rows,[],1).plans.length,0);
  assert.equal(build(rows,assets,10,policy,[],r.plans.map(p=>p.rows)).plans.length,0);
  assert.equal(status({localMode:true,localCheck:{passed:true},overLimits:['超限']}),'重复度超限');
  assert.equal(status({localMode:true,localCheck:{passed:true},overLimits:[]}),'重复度达标');
});
test('12.1 已渲染为重复的组合不再进入本地候补',()=>{
  const rows=[block(0,150)],assets=[clip('a',5),clip('b',5)];
  const ctx={sourceCatalog:{total:150,rows},assets,allowedRanges:rows};
  const opts={requestedOutputCount:1,variants:[{plan:[]}]},budget=framework({original:70,pair:80},150);
  const first=planner.schedule(ctx,opts,budget).plans[0];
  const next=planner.schedule(ctx,opts,budget,[],[first.rows]).plans[0];
  assert.notEqual(next.rows[0].assetId,first.rows[0].assetId);
  assert.equal(planner.schedule(ctx,opts,budget,[],[first.rows,next.rows]).plans.length,0);
});
test('12.1 手选素材绑定具体区间，已锁定的段落不受人工指定影响',()=>{
  const pin={sourceRange:{start:0,end:5},pickMode:'pin',assetId:'pin',sourceStart:0};
  const assets=[clip('a',5),clip('pin',3.8)];
  const p=build([block(0,150)],assets,1,undefined,[pin]).plans[0];
  assert.equal(p.rows[0].assetId,'pin');
  assert.throws(()=>build([block(0,150,{locked:true})],assets,1,undefined,[pin]),/锁定/);
  assert.throws(()=>build([block(0,150)],assets.slice(0,1),1,undefined,[pin]),/指定素材/);
});
test('12.1 口播、字幕和后续时间线同步，素材原声保留整段',()=>{
  const rows=build([block(0,150)],[clip('a',3.8)]).plans[0].rows;
  const line=renderer.timeline(rows,300),p=line[0];
  assert.equal(line[1].out,p.frames);assert.equal(line[1].pos,150);
  const cues=[{start:0,end:75,text:'首句'},{start:75,end:150,text:'尾句'}];
  assert.equal(renderer.captions(cues,p)[1].end,p.frames);
  assert.equal(renderer.captions(cues,{...p,audio:'material'}).length,0);
  const {filter}=renderer.audioFilter(line,true);
  assert.match(filter,/end=5\.00000000.*atempo=1\.0/);
  assert.match(filter,/start=5\.00000000:end=10/);
});
test('12.1 可选 AI 检查只抽所选成片，单次请求且不修改达标状态',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'jc-121-'));
  t.after(()=>fs.rm(dir,{force:true,recursive:true}));
  const timeline=Array.from({length:18},(_,i)=>({outputStart:i,outputEnd:i+1}));
  const manifest=path.join(dir,'m.json');await fs.writeFile(manifest,JSON.stringify({timeline}));
  const task={duration:18,manifest,overLimits:['超限']};let calls=0;
  const send=async (url,options)=>{
    calls++;const r=JSON.parse(options.body);assert.equal(r.messages[0].content.filter(c=>c.type==='image_url').length,12);
    return {ok:true,json:async()=>({choices:[{message:{content:'抽查意见'}}]})};
  };
  assert.equal(checkpoints(timeline).length,6);
  const result=await check({task,key:'test',model:'test',send,sample:async()=>Buffer.from('image')});
  assert.equal(calls,1);assert.equal(result.note,'抽查意见');assert.deepEqual(task.overLimits,['超限']);
  await assert.rejects(check({task,key:'',send}),/密钥/);assert.equal(calls,1);
});
test('12.1 实际编码验证 3.8 秒静音画面加完整 5 秒原声、整段原声和后续原画', {skip:process.env.SHOTFLOW_MEDIA_TESTS!=='1'},async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'jc-121-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  async function make(name,duration,pattern,hz){
    const file=path.join(dir,name+'.mp4');
    await exec('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i',pattern+':size=180x320:rate=30',...(hz?['-f','lavfi','-i','sine=frequency='+hz+':sample_rate=48000']:[]),'-t',String(duration),'-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',file]);
    return file;
  }
  const ref=await make('ref',9,'color=black',440),short=await make('short',3.8,'testsrc2=size=180x320',0),whole=await make('whole',3,'color=green',880);
  const ctx={sourceCatalog:{total:270},benchmark:{path:ref},refInfo:{width:180,height:320,hasAudio:true},timingReport:{units:[{subtitleCues:[{start:3.9,end:5,text:'完整口播'}]}]}};
  const grp={kind:'oneTake',audioSource:'material'};
  const plan=build([block(0,150),block(150,210,grp),block(210,270,{locked:true})],
    [clip(short,3.8,{hasAudio:false}),clip(whole,3,{creatorAudio:true,group:'一镜到底'})],1,{original:0,pair:0}).plans[0];
  const engine=await renderer.engine({ctx,ffmpeg:'ffmpeg',ffprobe:'ffprobe',outputs:dir,resolution:'720'});
  t.after(()=>engine.close());
  const task=await engine.render(plan,[]);
  assert.equal(task.meta.frames,plan.rows[0].frames+150);assert.ok(Math.abs(task.meta.audio-task.meta.video)<.04);
  async function frequency(at){
    const {stdout}=await exec('ffmpeg',['-nostdin','-v','error','-ss',String(at),'-i',task.output,'-t','0.4','-ar','48000','-ac','1','-f','s16le','pipe:1'],{encoding:'buffer'});
    let n=0;for(let i=2;i<stdout.length;i+=2)if(stdout.readInt16LE(i-2)<=0&&stdout.readInt16LE(i)>0)n++;
    return n/.4;
  }
  assert.ok(Math.abs(await frequency(4.28)-440)<15);
  assert.ok(Math.abs(await frequency(5)-880)<15);
  assert.ok(Math.abs(await frequency(8.2)-440)<15);
  const copy=await engine.render(plan,[task]);assert.match(copy.skip,/相同/);
});

test('整批选择最多可兼容的成片，不把第一条固定为优先，续做保留已交付组合',()=>{
  const {selectBatch}=require('../local-service');
  const tasks=Array.from({length:5},(_,i)=>({id:i,versionNumber:i+1,
    replacementCoverage:{distinctOriginalFrames:i===4?20:40},
    pairs:Array.from({length:i},(_,j)=>({id:j,frames:j===0?19:20,percent:j===0?81:80})),overLimits:[]}));
  const budget=framework({original:70,pair:80},100);
  selectBatch(tasks,budget);
  assert.deepEqual(tasks.map(t=>t.overLimits),[['与视频 2 重复度超限'],[],[],[],['与原片重复度超限']]);
  assert.equal(tasks[0].replacementCoverage.maxPairRepeatPercent,81);
  assert.equal(tasks[1].replacementCoverage.maxPairRepeatPercent,80);
  selectBatch(tasks.slice(0,2),budget);
  assert.deepEqual(tasks[0].overLimits,[]);
  selectBatch(tasks,budget,2);
  assert.deepEqual(tasks.map(t=>t.overLimits.length),[0,1,1,1,2]);
});
