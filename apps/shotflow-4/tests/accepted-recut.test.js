'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {approvedGroups,canonicalize,digest,lockKey}=require('../accepted-recut');
const {schedules}=require('../adaptive-planner');
const {windows,rankRanges,indexAssets}=require('../adaptive-windows');
const {validate}=require('../action-evidence');
const {matchScenes}=require('../storyboard');
const {VERSION}=require('../public/delivery');
const {cutId}=require('../review-recut');
const ok={passed:true,score:95,veto:[],uncertain:false};
const continuity={version:VERSION,technical:true,frames:600,originalAudio:true,duplicateCheck:true,...ok,overall:ok,intervals:[ok]};
async function setup(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'accepted-test-'));
  t.after(()=>fs.rm(dir,{force:true,recursive:true}));
  const output=path.join(dir,'accepted.mp4'),manifest=path.join(dir,'manifest.json');
  await fs.writeFile(output,'authenticated example file');
  const assets=[],timeline=[{start:0,end:3}];
  for(const [i,start] of [3,5].entries()){
    const file=path.join(dir,'【PH】'+i+'.mp4');
    await fs.writeFile(file,'source');
    const stat=await fs.stat(file);
    const signature=stat.size+':'+stat.mtimeMs;
    assets.push({path:file,enabled:true,name:path.basename(file),id:'clip'+i,duration:2,signature});
    timeline.push({start,end:start+2,sourceId:'clip'+i,sourceStart:0,sourceSignature:signature,audioSource:'benchmark',subtitles:[{text:'原字幕'}]});
  }
  timeline.push({start:7,end:20});
  const m={originalAudio:true,benchmarkId:'b',materialScope:'ph',timeline,continuity};
  await fs.writeFile(manifest,JSON.stringify(m));
  const task={id:'accepted',acceptedAt:'2026',manifest,output,videoDigest:await digest(output),benchmarkId:'b',workspaceId:'w',
    replacementCoverage:{passed:true},materialScope:'ph',continuity};
  const ctx={workspaceId:'w',benchmark:{id:'b'},materialScope:'ph',assets,productionScenes:[{start:3,end:7,text:'测试'}],
    story:[{type:'product',start:90,end:210}],reviewHolds:[]};
  const load=(locks=[])=>approvedGroups(ctx,task,[],600,locks);
  return {ctx,task,load,assets};
}
test('认可版内部剪点整体沿用，不能靠半截动作补比例',async t=>{
  const {load,assets}=await setup(t);
  const rows=await load();
  assert.equal(rows.length,2);
  const band={lower:19,upper:22,target:20};
  const plan=schedules(rows,600,band,'choices');
  assert.equal(plan[0].frames,120);
  assert.ok(plan.every(x=>x.frames===120||x.frames===0));
  rows[0].choices=[];
  assert.equal(schedules(rows,600,band,'choices')[0].frames,0);
  assert.equal(assets.length,2);
});
test('只沿用同一产品、原片、人工认可、未被锁定或退回的 PH 素材',async t=>{
  const {ctx,task,load,assets}=await setup(t);
  assert.equal((await load([{sourceRange:{start:4,end:4.1}}])).length,0);
  task.acceptedAt=null;assert.equal((await load()).length,0);task.acceptedAt='2026';
  ctx.benchmark.id='other';assert.equal((await load()).length,0);ctx.benchmark.id='b';
  ctx.story[0].type='creator';assert.equal((await load()).length,0);ctx.story[0].type='product';
  assets[1].name='其他素材';assert.equal((await load()).length,0);assets[1].name=path.basename(assets[1].path);
  ctx.previousCuts=[cutId(150,210,'clip1',0)];assert.equal((await load()).length,0);ctx.previousCuts=[];
  ctx.reviewHolds=[{id:'clip0',signature:assets[0].signature,start:2,end:5}];assert.equal((await load()).length,0);
  ctx.reviewHolds=[];
  await fs.appendFile(task.output,'replaced');assert.equal((await load()).length,0);
});
test('认可画面保留原始来源、字幕和源时间，拒绝移动的时间段',async t=>{
  const {load}=await setup(t);
  const [g]=await load(),asset=g.choices[0].asset;
  const part={start:3,end:5,sourceId:asset.id,sourceStart:3};
  const found=canonicalize({timeline:[part]},[asset]).timeline[0];
  assert.equal(found.sourceId,'clip0');assert.equal(found.sourceStart,0);
  assert.equal(found.subtitles[0].text,'原字幕');assert.equal(found.reusedFrom,'accepted');
  assert.throws(()=>canonicalize({timeline:[{...part,end:5.1}]},[asset]));
  assert.equal(lockKey([[2,3],[0,1]]),lockKey([{sourceRange:{start:0,end:1}},{sourceRange:{start:2,end:3}}]));
});
function water(text){
  const ctx={productionScenes:[{id:'a',start:2,end:6,text,subtitleText:text,timingSource:'subtitle-sampling',visualDescription:'手背喷水后有水珠'}],
    assets:[],benchmark:{id:'b',duration:6,cutTimes:[2],path:'orig'},story:[{id:1,start:60,end:180,type:'product'}]};
  const matched=matchScenes(ctx.productionScenes,[],{original:true,automatic:true,rebuildSubtitles:true,useOriginalTiming:true});
  return windows(matched,ctx)[0];
}
test('防水口播允许前臂，指名手背时不能用前臂，干湿擦三个证据必须同一色块且有序',()=>{
  const g=water('它防水防汗');
  const index=indexAssets({benchmark:{path:'ref'},assets:['手背','前臂','脸颊'].map(area=>({enabled:true,id:area,path:area,duration:4,
    segments:[{start:0,end:4,overlay:false,action:area+'试色后喷水擦拭'}]}))});
  assert.deepEqual(rankRanges(g,index).map(x=>x.asset.id).sort(),['前臂','手背']);
  const explicit=water('在手背试试防水防汗');
  assert.deepEqual(rankRanges(explicit,index).map(x=>x.asset.id),['手背']);
  const d={area:'前臂',tool:'喷雾',action:'喷后擦拭',result:'试色仍在',evidence:[1,2,3],areaOK:true,productOK:true,toolOK:true,resultOK:true,adjacentOK:true,
    checks:{waterProof:3},waterProof:{samePatch:true,area:'手臂',frames:[1,2,3]}};
  assert.ok(validate(d,g,[0,1,2]));
  assert.equal(validate(d,explicit,[0,1,2]),null);
  for(const bad of [{frames:[2,1,3]},{samePatch:false},{area:'脸颊'},{frames:[1,1,3]}])
    assert.equal(validate({...d,waterProof:{...d.waterProof,...bad}},g,[0,1,2]),null);
});

test('独立完整镜头的退回不波及相邻成段镜头，人工连段仍整体保护',async t=>{
  const {ctx,task}=await setup(t);
  ctx.story=[{start:90,end:150,type:'product'},{start:150,end:210,type:'product'}];
  ctx.productionScenes=[{start:3,end:5,text:'开盖'},{start:5,end:7,text:'质地'}];
  const groups=ctx.story.map(s=>({...s,variant:'full'}));
  const run=()=>approvedGroups(ctx,task,groups,600,[]);
  ctx.previousCuts=[cutId(150,210,'clip1',0)];
  assert.deepEqual((await run()).map(g=>g.start),[90]);
  ctx.story[1].join=true;
  assert.equal((await run()).length,0);
  ctx.story[1].join=false;
  Object.assign(ctx.productionScenes[1],{contentJoinSource:'manual',contentJoin:true});
  assert.equal((await run()).length,0);
  ctx.previousCuts=[];
  assert.equal((await run()).length,0);
  ctx.productionScenes[1].contentJoin=false;
  assert.equal((await run()).length,2);
  groups[1].intent={checks:['waterProof']};
  assert.deepEqual((await run()).map(g=>g.start),[90]);
  groups[1].intent={checks:[]};
  task.outputDigest='bad';
  assert.equal((await run()).length,0);
});

test('静音审片按当帧原声和字幕采样对齐，换句及出镜原声不混用',()=>{
  const {frameTiming}=require('../continuity');
  const units=[{audioStart:38.92,audioEnd:40.16,audioText:'宁可不化妆',timingEstimated:true,
    subtitleCues:[{start:38.875,end:40.125,text:'宁可不化妆'}]},
    {audioStart:40.16,audioEnd:42.16,audioText:'我劝你要坚持无粉遮瑕',subtitleCues:[{start:40.125,end:42.125,text:'我劝你也要坚持无粉遮瑕'}]}];
  const ctx={timingReport:{units}};
  assert.deepEqual(frameTiming(ctx,1171),{speech:[38.92,40.16,'宁可不化妆'],estimated:true,originalCaption:[38.875,40.125,'宁可不化妆']});
  assert.equal(frameTiming(ctx,1204).originalCaption[2],units[1].subtitleCues[0].text);
  assert.equal(frameTiming(ctx,1204).speech[2],units[0].audioText);
  assert.equal(frameTiming(ctx,1205).speech[2],units[1].audioText);
  assert.deepEqual(frameTiming(ctx,1171,'creator'),{});
  assert.deepEqual(frameTiming({},1171),{});
});
test('退回的诊断片不影响认可版续剪，禁用成片及未确认版不可绕过',()=>{
  const {withoutHeldDiagnostic}=require('../production-service');
  const visible=t=>!t.hidden;
  const ready={id:'good',acceptedAt:'yes'};
  const held={hidden:true,id:'hidden',diagnosticPreview:true};
  const job={type:'render-batch',status:'completed',recipe:{engine:9},result:{tasks:[ready],previews:[held],reportFile:'sensitive'}};
  const view=()=>withoutHeldDiagnostic(job,visible,()=>true);
  assert.deepEqual(view().result.tasks,[ready]);assert.equal(view().result.previews.length,0);
  assert.equal(view().result.reportFile,undefined);assert.equal(job.result.previews.length,1);
  assert.equal(withoutHeldDiagnostic(job,visible,()=>false),job);
  held.awaitingApproval=true;assert.equal(view(),job);
  held.awaitingApproval=false;ready.hidden=true;assert.equal(view(),job);
});

test('新旧来源同用连贯性硬规则，安全边界无法覆盖人工连段',()=>{
  const {allowedEdges,regions}=require('../continuity');
  const story=[{start:0,end:90},{start:90,end:240}];
  const ctx={productionScenes:[{start:1,end:3},{start:3,end:4,contentJoin:true,contentJoinSource:'manual'}]};
  const check=(start,end)=>allowedEdges(story,{safeEdges:[30,90,120]},ctx,[{start,end}]);
  assert.equal(check(90,120),false);
  assert.equal(check(30,90),false);
  assert.equal(check(30,120),true);
  for(const flag of ['waterProof','compareProof']){
    const [region]=regions([{end:600}],[{start:100,end:227,[flag]:true}]);
    for(let t=100;t<227;t+=6)assert.ok(region.indices.some(n=>n>=t&&n<t+6&&n<227));
  }
});

test('人工连段越过三帧时不能留半秒人物动作再换人',()=>{
  const {ranges}=require('../story-windows');
  const story=[{id:1,type:'product',start:0,end:90},{id:2,type:'demo',start:90,end:240}];
  const units=[[0,78],[78,93],[93,240]].map(([start,end],i)=>({start,end,
    shot:{text:'遮瑕推开'},manual:i===1,scene:{contentJoin:i===1},
    p:{kind:'blend',level:'benefit',areas:[],checks:[],tools:[]}}));
  const run=()=>[...ranges(story,units,[],[])];
  assert.equal(run().length,0);
  units[1].manual=false;
  assert.ok(run().some(g=>g.start===90&&g.end===240));
});

test('相邻同类妆效可整段候选，锁定、人工分隔、不同卖点不能合并',()=>{
  const {ranges}=require('../story-windows');
  const story=[{id:1,type:'result',start:60,end:150},{id:2,type:'result',start:150,end:240}];
  const units=story.map(s=>({...s,shot:{text:'展示干净妆面'},scene:{},p:{kind:'result',level:'benefit',areas:[],checks:[],tools:[]}}));
  const run=()=>[...ranges(story,units,[],[])].filter(r=>r.variant==='continuous');
  const rows=run();
  assert.equal(rows.length,1);
  assert.deepEqual([rows[0].start,rows[0].end,rows[0].action],[60,240,60]);
  units[1].manual=true;assert.equal(run().length,0);units[1].manual=false;
  units[0].lock=true;assert.equal(run().length,0);units[0].lock=false;
  units[1].shot.text='可以防水防汗';assert.equal(run().length,0);
});
test('防水暂用绑定认可文件、镜头和原证据，不能跨镜、跨属性、跨文件放行，撤回后停用',async t=>{
  const {ctx,task,assets}=await setup(t);
  const decisions=require('../cut-decisions');
  const m=JSON.parse(await fs.readFile(task.manifest));
  const p=m.timeline[1],dir=path.dirname(task.output);
  p.trace='trace';p.evidence={pass:true,veto:[],uncertain:false,reason:'无法确认防水表现'};
  const groups=[{start:90,end:150,intent:{kind:'drops',checks:['waterProof']}}];
  const load=async()=>{
    await fs.writeFile(task.manifest,JSON.stringify(m));
    ctx.cutDecisions=await decisions.load(dir);
    return approvedGroups(ctx,task,groups,600,[]);
  };
  assert.equal((await load()).length,0);
  const id=decisions.identity(task,task.videoDigest,p);
  const row={id,state:'provisional',kind:'waterProof',workspaceId:'w',benchmarkId:'b',taskId:task.id,start:90,end:150};
  await decisions.save(dir,rows=>rows.push(row));
  const result=await load();
  assert.equal(result.length,2);
  const replay=result[0].choices[0].asset;
  assert.equal(replay.replay.decisionId,id);
  const saved=canonicalize({timeline:[{sourceId:replay.id,start:3,end:5,sourceStart:3}]},[replay]).timeline[0];
  assert.equal(saved.decisionId,id);assert.deepEqual(saved.evidence,p.evidence);
  ctx.reviewHolds=[{id:p.sourceId,signature:assets[0].signature,start:0,end:6}];assert.equal((await load()).length,0);ctx.reviewHolds=[];
  groups[0].intent.checks.push('color');assert.equal((await load()).length,0);groups[0].intent.checks.pop();
  p.sourceStart=.1;assert.equal((await load()).length,0);p.sourceStart=0;
  p.trace='new';assert.equal((await load()).length,0);p.trace='trace';
  p.evidence.veto.push('动作截断');assert.equal((await load()).length,0);p.evidence.veto=[];
  await assert.rejects(decisions.decide(dir,'other',id,'confirmed'));
  await decisions.decide(dir,'w',id,'revoked');assert.equal((await load()).length,0);
  await assert.rejects(decisions.decide(dir,'w',id,'confirmed'));
});

test('锁定变化后仅恢复同字幕、同边界的完整签名片段，更改字幕或锁定本段时停用',async t=>{
  const {ctx,task}=await setup(t);
  task.importedReview=true;
  const m=JSON.parse(await fs.readFile(task.manifest));
  m.locks=[[0,1]];m.review={videoDigest:task.videoDigest,acceptedAt:task.acceptedAt,frames:600};
  m.sourceChecks=m.timeline.filter(p=>p.sourceId).map((p,i)=>{
    Object.assign(p,{trace:true,reviewedSourceId:'s'+i,evidence:{pass:true,veto:[],uncertain:false},subtitles:[{text:'产品'+i}]});
    return {sourceId:p.reviewedSourceId,output:[p.start*30,p.end*30]};
  });
  await fs.writeFile(task.manifest,JSON.stringify(m));
  const groups=[90,150].map(start=>({start,end:start+60,variant:'full'}));
  ctx.story=groups.map(g=>({...g,type:'product'}));
  ctx.sourceCatalog={};ctx.allowedRanges=groups;
  ctx.timingReport={units:groups.map(({start,end},i)=>({subtitleCues:[{start:start/30,end:end/30,text:'产品'+i}]}))};
  const run=locks=>approvedGroups(ctx,task,groups,600,locks||[]);
  assert.equal((await run()).length,2);
  ctx.timingReport.units[0].subtitleCues[0].text='另一句';
  assert.deepEqual((await run()).map(g=>g.start),[150]);
  assert.equal((await run([{sourceRange:{start:6,end:7}}])).length,0);
});
