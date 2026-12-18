'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {syncedScenes,recoverEvidence}=require('../production-evidence');

test('只修复同一原片、有同步高置信字幕的乱码，保留手工文本、锁定与草稿',()=>{
  const cue={start:2,end:4,text:'点涂',confidence:.98};
  const s={start:2,end:4,text:'点�',recognitionSync:{text:'点涂',caption:'点涂',cues:[cue]},retainOriginal:true};
  const scenes=[s,{...s,manualScriptEdit:true},{...s,captionText:'修改'},{...s,text:'新文案'},{...s,start:5,end:6}];
  const benchmark={sourceFingerprint:'abc',id:'id'};
  const report={sourceFingerprint:'abc',benchmarkId:'id',units:[{subtitleCues:[cue]}]};
  const out=syncedScenes(scenes,benchmark,report);
  assert.equal(out[0].text,cue.text);
  assert.equal(out[0].retainOriginal,true);
  assert.equal(scenes[0].text,'点�');
  assert.deepEqual(out.slice(1),scenes.slice(1));
  assert.equal(syncedScenes(scenes,benchmark,{...report,sourceFingerprint:'xyz'}),scenes);
  for(const override of [{text:'另一句'},{confidence:.89},{estimated:true},{staticOverlay:true}]){
    assert.equal(syncedScenes(scenes,benchmark,{...report,units:[{subtitleCues:[{...cue,...override}]}]})[0],s);
  }
});
test('回填仅取同库同源同裁切回执，核实时戳；违规来源不读帧，失败回执隔离',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'sf-evidence-'));
  t.after(()=>fs.rm(root,{force:true,recursive:true}));
  const dir=path.join(root,'proj','候选预览-234');
  await fs.mkdir(dir,{recursive:true});
  const file=path.join(root,'clip');
  await fs.writeFile(file,'clip');
  const st=await fs.stat(file);
  const candidate={file:'source',name:'示范',id:'seg',start:8,end:9,actions:[{}]};
  const a={id:'mediakit-finished-seg',enabled:true,silent:true,path:file,signature:st.size+':'+st.mtimeMs,duration:1,
    source:{...candidate,cloudTaskId:'job'},segments:[{start:0,end:1,overlay:false}]};
  const row={path:file,start:8,end:9,task:'job',sec:1,frames:3};
  const state={workspaceId:'proj',libraryRoot:root,assets:[a],jobs:[{workspaceId:'proj',type:'finished-materials-analysis',result:{libraryRoot:root,candidates:[candidate]}}]};
  const write=r=>fs.writeFile(path.join(dir,'本批核算.json'),JSON.stringify({status:'完成入库',rows:[r]}));
  const opts={outputs:root,exclusions:{blocked:()=>false,blockedFile:async()=>false},localActions:()=>[{evidenceTimes:[0,.25,.8]},{evidenceTimes:[0,.25,1]}],readTimeline:async()=>[0,.25,.8]};
  await write(row);
  for(const change of [{signature:'stale'},{enabled:false},{source:{...a.source,file:'other'}},{duration:2}]){
    const asset={...a,...change};
    assert.equal(await recoverEvidence({...state,assets:[asset]},opts),0);
  }
  assert.equal(await recoverEvidence(state,{...opts,readTimeline:async()=>[0,.25,.25]}),0);
  assert.equal(await recoverEvidence(state,{...opts,exclusions:{blocked:()=>true},readTimeline:()=>assert.fail()}),0);
  assert.equal(await recoverEvidence(state,opts),1);
  assert.equal(a.segments[0].actions.length,1);
  assert.equal(a.evidenceIndex.task,'job');
  assert.equal(await recoverEvidence(state,opts),0);
  await write({...row,status:'质检拦截',sec:0,reason:'残字'});
  const hold={...a,evidenceIndex:undefined};
  assert.equal(await recoverEvidence({...state,assets:[hold]},opts),1);
  assert.equal(hold.reviewHold.reason,'残字');
  assert.equal(hold.enabled,false);
});
test('扫描素材目录保留回填和质检拦截，换文件后必须重审',()=>{
  const {scanReview}=require('../production-evidence');
  const a={signature:'sig',source:{cloudTaskId:'q'},evidenceIndex:{number:68},intakeReview:{jobId:'j'},duplicateOf:'b'};
  assert.deepEqual(scanReview(a,'sig').evidenceIndex,a.evidenceIndex);
  assert.equal(scanReview(a,'sig').intakeReview.jobId,'j');
  assert.equal(scanReview(a,'sig').duplicateOf,'b');
  assert.equal(scanReview({...a,reviewHold:{reason:'残字'}},'sig').enabled,false);
  assert.equal(scanReview(a,'changed').enabled,false);
  assert.equal(scanReview(a,'changed').evidenceIndex,undefined);
});
test('已退回的旧素材不能通过历史视频和对照文件重新流出',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'sf-held-'));
  t.after(()=>fs.rm(root,{force:true,recursive:true}));
  const items=[];
  for(const id of ['good','bad']){
    const dir=path.join(root,id),manifest=path.join(dir,'log.json');
    await fs.mkdir(dir);
    await fs.writeFile(manifest,JSON.stringify({timeline:[{sourceId:id}]}));
    items.push({manifest,output:path.join(dir,'clip.mp4')});
  }
  const blocked=await require('../production-evidence').heldExports({assets:[{id:'bad',reviewHold:{reason:'残字'}}]},root,items);
  assert.deepEqual([...blocked],[path.join(root,'bad')]);
});
test('续剪慢放按核实的素材时间检查禁用区，缺失证据或快放跨入禁区均拦截',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'sf-retime-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const root=path.join(dir,'outputs'),manifest=path.join(root,'m.json');
  await fs.mkdir(root);
  const a={id:'a',signature:'sig',source:{name:'原片',start:58.9},path:'素材',duration:12};
  const p={sourceId:a.id,sourceSignature:a.signature,reviewedSourceId:'cut',sourceStart:0,start:0,end:257/30,sourceSpeed:189/257};
  const c={sourceId:'cut',sourcePH:'原片',derivedFrom:'素材',sourceTimesSec:[58.9,65.2],output:[0,257],speed:p.sourceSpeed};
  const review={manifest,output:path.join(root,'out.mp4'),importedReview:true};
  const blocked=async()=>{
    await fs.writeFile(manifest,JSON.stringify({timeline:[p],sourceChecks:[c]}));
    return (await require('../production-evidence').heldExports({assets:[a]},root,[review])).has(root);
  };
  await fs.writeFile(path.join(dir,'review-holds.json'),JSON.stringify([{id:'a',signature:'sig',start:200,end:205,reason:'过渡'}]));
  assert.equal(await blocked(),false);
  c.sourceTimesSec[1]=65.3;assert.equal(await blocked(),true);
  c.sourceTimesSec[1]=65.2;p.sourceSignature='other';assert.equal(await blocked(),true);
  p.sourceSignature='sig';p.end=100/30;c.output[1]=100;p.sourceSpeed=c.speed=2.1;c.sourceTimesSec[1]=65.9;
  assert.equal(await blocked(),true);
});
