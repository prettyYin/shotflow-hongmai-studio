'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const local=require('../local-overlay');
const {indexAssets,rankRanges}=require('../adaptive-windows');
const {reviewAction}=require('../library-vision');
test('本地抽帧仅作检索，文件变更、禁用、错误目录或抽样不足均不可继承',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'local-notes-'));
  t.after(()=>fs.rm(dir,{force:true,recursive:true}));
  const asset={signature:'1:2',name:'a.mp4',path:path.join(dir,'a.mp4'),enabled:true,id:'a',duration:3,
    segments:[{start:0,end:3,action:'同一人眼下妆效前后对比',overlay:true}]};
  const ctx={workspaceId:'遮瑕液',materialScope:'local-ph',benchmark:{path:'other'},libraryRoot:dir};
  const row={...asset,type:'comparison',samples:10,lastBefore:36,firstAfter:46};
  async function index(changes={},notes={},config={}){
    const c={...ctx,...config,assets:[{...asset,...changes}]};
    await fs.writeFile(path.join(dir,'local-annotations-v1.json'),JSON.stringify({workspace:ctx.workspaceId,root:dir,items:[{...row,...notes}]}));
    await local.attach(c,dir);
    assert.equal(indexAssets(c).length,0);
    return indexAssets(c,true);
  }
  for(const changes of [{signature:'NEW'},{enabled:false},{source:{name:'x'}},{reviewHold:true},{offline:true},
    {segments:[{...asset.segments[0],visualConflict:true}]},{segments:[{...asset.segments[0],complete:false}]}])
    assert.equal((await index(changes)).length,0);
  assert.equal((await index({segments:[{...asset.segments[0],speaking:true}]}))[0].localOverlay,'comparison');
  for(const notes of [{samples:7},{samples:undefined},{path:'elsewhere'},{lastBefore:48}])
    assert.equal((await index({},notes)).length,0);
  assert.equal((await index({},{},{materialScope:'ph'})).length,0);
  const idx=await index();
  assert.equal(idx.length,1);
  assert.equal(idx[0].localOverlay,'comparison');
  const intent={kind:'compare',areas:[],tools:[],preferred:[],checks:[]};
  const choices=rankRanges({intent,length:60,start:5,end:65},idx);
  assert.equal(choices.length,1);
  assert.equal(choices[0].max,22);
  assert.equal(choices[0].min,1);
  assert.equal(local.comparisonBounds(row,'result',60,0,30),undefined);
  assert.equal(local.comparisonBounds(row,'compare',59,0,31),undefined);
  const observed=[{from:0,to:90,action:'眼下点涂拍开',overlay:false}];
  assert.equal((await index({segments:[]},{type:'no-dialogue',observed}))[0].localOverlay,'no-dialogue');
  assert.equal((await index({segments:[]},{type:'no-dialogue',observed:[{...observed[0],to:100}]})).length,0);
});
test('精确窗口的文字检查和动作审核必须同时通过，改切点后不得沿用',async()=>{
  const cut={start:0,end:3,sourceStart:0,asset:{id:'A',path:'B',signature:'123'},benchmark:{path:'A',duration:3},
    script:[{visual:'展示眼下对比'}],localOverlay:'comparison'};
  const decision={matches:true,clean:true,complete:true,continuous:true,reason:'前后对比',productOK:true,areaOK:true,
    toolOK:true,resultOK:true,adjacentOK:true,area:'眼下',tool:'手指',action:'展示',result:'对比',evidence:[1,3,7],checks:{}};
  let evidence;
  const run=()=>reviewAction(cut,{strict:true,dense:true,inspect:async()=>false,readFrame:async()=>Buffer.alloc(1),
    onEvidence:value=>{evidence=value},request:async(_,opts)=>{
      assert.ok(opts.body.includes('annotationOK'));
      return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(decision)}}]})};
    }});
  assert.match(await run(),/文字/);
  decision.annotationOK=true;decision.clean=false;
  assert.match(await run(),/未通过/);
  decision.clean=true;
  assert.equal(await run(),null);
  const part={start:2,end:92,c:{asset:cut.asset,pos:0,localOverlay:'comparison'}};
  assert.equal(local.approved([part]).size,0);
  part.c.evidence=evidence;
  const ok=local.approved([part]);
  assert.ok(ok.has(local.key(cut.asset,0,2,92)));
  assert.ok(!ok.has(local.key(cut.asset,1,2,92))&&!ok.has(local.key(cut.asset,0,2,91)));
});

test('同一目录的新增成片片段保留 PH 来源，缺证据、旧签名、停用与重复项跳过',async t=>{
  const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'verified-local-')));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const sub=path.join(dir,'各镜头合集','成片处理后素材');
  await fs.mkdir(sub,{recursive:true});
  const base='finished-'+'1'.repeat(24);
  const file=path.join(sub,'产品-'+base+'.mp4');
  await fs.writeFile(file,'A');
  const stat=await fs.stat(file);
  const row={id:'mediakit-'+base,enabled:true,source:{name:'【PH】a.mp4',file:'/redcube-sources/【PH】a.mp4'},
    path:file,silent:true,segments:[{overlay:false}],signature:stat.size+':'+stat.mtimeMs};
  const find=async(changes={},existing=[],blocked=false)=>{
    const state={workspaceId:'遮瑕液',libraryRoot:path.dirname(sub),assets:[{...row,...changes},{...row,...changes}]};
    await fs.writeFile(path.join(dir,'state-ph-v10.json'),JSON.stringify(state));
    return require('../shared-local-clips').discover(dir,state.workspaceId,state.libraryRoot,existing,
      {blocked:()=>false,blockedFile:async()=>blocked});
  };
  const [a,...others]=await find();assert.deepEqual(a.source,row.source);assert.equal(others.length,0);
  assert.equal((await find({},[row])).length,0);
  assert.equal((await find({},[],true)).length,0);
  for(const c of [{enabled:false},{offline:true},{reviewHold:true},{signature:'changed'},{silent:false},
    {source:{...row.source,file:'/redcube-sources/【他组】b.mp4'}},{source:undefined}])assert.equal((await find(c)).length,0);
});
test('预检把本地文字候选单列待审，渲染仍要求精确证据，不能按文字备注放行',()=>{
  const {layout,visualChange}=require('../original-production');
  const asset={name:'包装.mp4',path:'package',id:'a',signature:'s',duration:3,enabled:true,
    segments:[{start:0,end:3,action:'包装特写',overlay:true}],localNote:{rule:local.RULE,type:'printed'}};
  const context={benchmark:{path:'origin',duration:4},materialScope:'all',assets:[asset]};
  const shot={assetId:asset.id,candidateProvider:'adaptive',sourceStart:0,sourceEnd:2,sourceRange:{start:1,end:3},
    text:'展示包装',captionTiming:{cues:[{start:1,end:3,text:'展示包装'}]}};
  const pendingText=[],options={rebuildSubtitles:true},screen=()=>layout([shot],context,{...options,pendingText});
  assert.equal(visualChange(screen(),1).replacedClips,0);
  assert.deepEqual(pendingText,['00:01.00–00:03.00「包装.mp4」']);
  assert.throws(()=>layout([shot],context,options),/未确认去字幕.*00:01.00.*更换画面/);
  const approved=pos=>layout([shot],context,{...options,reviewedOverlays:new Set([local.key(asset,pos,30,90)])});
  assert.throws(()=>approved(1),/未确认去字幕/);
  assert.equal(visualChange(approved(0),1).replacedClips,1);
  asset.segments[0].end=1.95;
  assert.throws(screen,/未确认去字幕/);
  asset.segments[0].end=3;asset.segments[0].speaking=true;
  const pendingSpeech=[];
  assert.equal(visualChange(layout([shot],context,{...options,pendingText:pendingSpeech}),1).replacedClips,0);
  assert.deepEqual(pendingSpeech,pendingText);
  assert.throws(()=>layout([shot],context,options),/未确认去字幕/);
  assert.equal(visualChange(approved(0),1).replacedClips,1);
  delete asset.segments[0].speaking;
  delete asset.localNote;shot.localNote={rule:local.RULE,type:'printed'};
  assert.throws(screen,/未确认去字幕/);
  asset.segments[0].overlay=false;
  assert.equal(visualChange(screen(),1).replacedClips,1);
  assert.equal(pendingText.length,1);
});
