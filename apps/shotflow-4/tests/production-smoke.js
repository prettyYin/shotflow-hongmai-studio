// Isolated integration test: real ASR, system speech, frame rendering, queue,
// saved drafts and missing-material rejection. Does not touch product data.
const fs=require('fs/promises'),path=require('path'),os=require('os'),assert=require('assert/strict');
const {spawn}=require('child_process');
const ff='/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg';
async function run(cmd,args){return new Promise((resolve,reject)=>{const p=spawn(cmd,args);let out='';p.stdout.on('data',d=>out+=d);p.stderr.on('data',d=>out+=d);p.on('error',reject);p.on('close',code=>code?reject(Error(out.slice(-1200))):resolve(out))})}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shotflow-storyboard-test-'));
 const workspaces=path.join(root,'workspaces'),lib=path.join(workspaces,'default','素材库');await fs.mkdir(lib,{recursive:true});await fs.mkdir(path.join(lib,'03_产品'));await fs.mkdir(path.join(lib,'04_使用'));
 const product=path.join(lib,'03_产品','产品展示.mp4'),usage=path.join(lib,'04_使用','搅拌使用.mp4');
 await run(ff,['-y','-loglevel','error','-f','lavfi','-i','color=c=0x9a647b:s=320x568:r=30:d=8','-c:v','libx264','-threads','2',product]);
 await run(ff,['-y','-loglevel','error','-f','lavfi','-i','testsrc2=s=320x568:r=30:d=8','-c:v','libx264','-threads','2',usage]);
 const aiff=path.join(root,'reference.aiff'),benchmark=path.join(root,'benchmark.mp4');
 const referenceCaptions=path.join(root,'reference.srt');
 // Leave a three-frame margin inside the 1–2 s replacement. OCR sampling
 // can otherwise report these lines as crossing both sides of the cut.
 await fs.writeFile(referenceCaptions,'1\n00:00:01,100 --> 00:00:01,420\n先搅拌\n\n2\n00:00:01,420 --> 00:00:01,900\n再敷上\n');
 await run('say',['-v','Tingting','-o',aiff,'这是一款面膜。先搅拌，再敷上。']);
 await run(ff,['-y','-loglevel','error','-i',product,'-i',aiff,'-map','0:v','-map','1:a','-vf',
   `subtitles=filename='${referenceCaptions}':force_style='FontName=PingFang SC,FontSize=20,Bold=1,Outline=2,MarginV=60'`,'-c:v','libx264','-c:a','aac','-shortest',benchmark]);
 const bootstrap=`require('./adaptive-intent').classify=async scenes=>new Map(scenes.map(s=>[s.id,{kind:'mix',goal:'搅拌',level:'strict'}]));
   global.fetch=()=>{throw Error('离线渲染测试不得发起云端请求')};
   const vision=require('./library-vision');vision.analyzeAsset=async asset=>asset.name.includes('搅拌')?
   [{start:0,end:3,description:'搅拌',stage:'usage',overlay:false},{start:4,end:7,description:'搅拌',stage:'usage',overlay:false}]:
   [{start:0,end:7,description:'产品展示',stage:'product',overlay:false}];
   vision.reviewAction=async ({sourceStart},options)=>{
     if(sourceStart===2)return '候选动作未通过完整性复核 · 动作未完成，已保留原画';
     options.onEvidence?.({evidenceTimes:[sourceStart,sourceStart+.4,sourceStart+.8],result:'测试夹具搅拌动作'});
     return null;
   };require('./server');`;
 const server=spawn(process.execPath,['-e',bootstrap],{cwd:path.resolve(__dirname,'..'),env:{...process.env,PORT:'3271',SHOTFLOW_DATA_ROOT:path.join(root,'state'),SHOTFLOW_WORKSPACES_ROOT:workspaces,ARK_API_KEY:'fixture'},stdio:['ignore','pipe','pipe']});
 let serverLog='';server.stderr.on('data',d=>serverLog+=d);server.stdout.on('data',d=>serverLog+=d);
 const call=async(route,body)=>{const base='http://127.0.0.1:3271';const r=await fetch(base+route,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json',Origin:base,'X-Shotflow-Workspace':'default'},body:JSON.stringify(body)});const d=await r.json();if(!r.ok)throw Error(d.error);return d};
 try{
  for(let i=0;i<50;i++){try{await call('/api/status');break}catch{await sleep(100)}}
  await call('/api/workspace/use',{id:'default'});
  const analysis=(await call('/api/benchmark/analyze',{path:benchmark})).analysis;assert.ok(analysis.scenes.length>0);
  const library=await call('/api/library/set',{path:lib});assert.equal(library.assets.length,2);
  const asset=library.assets[0];await call('/api/library/update',{...asset,tags:asset.tags.join(','),description:'持久化测试',usableStart:0,usableEnd:asset.duration});
  assert.equal((await call('/api/workspace/use',{id:'default'})).assets.find(a=>a.id===asset.id).description,'持久化测试');
  const scenes=[{id:'s2',start:2,end:4,text:'先搅拌，再敷上',captionText:'第一屏\n第二屏',stage:'usage',needsReview:false},{id:'s1',start:0,end:2,text:'这是一款面膜',captionText:'产品展示字幕',stage:'product',needsReview:false}];
  for(const entry of library.assets)await call('/api/library/update',{id:entry.id,segmentText:'0-7 '+entry.name});
  const result=await call('/api/storyboard/plan',{benchmarkId:analysis.id,scenes,count:3,optimize:true,trial:true});
  assert.equal(result.variants.length,1,'相同素材组合不得重复渲染');
  assert.equal(result.variants[0].plan.length,2);assert.ok(result.variants[0].plan.every(s=>s.assetId));
  await call('/api/draft?key=benchmark-workflow&workspace=default',{draft:{benchmarkId:analysis.id,scenes:result.scenes,variants:result.variants,plan:result.variants[0].plan,voiceMode:'system',variantCount:1}});
  assert.equal((await call('/api/draft?key=benchmark-workflow&workspace=default')).draft.scenes.length,2);
  const gate=await call('/api/preflight',{voiceMode:'system',plan:result.variants[0].plan});assert.ok(gate.passed,JSON.stringify(gate));
  const bad=structuredClone(result.variants);bad[0].plan[1].assetId='missing';
  await assert.rejects(()=>call('/api/jobs/render-batch',{variants:bad,voiceMode:'system'}),/缺少/);
  const {job}=await call('/api/jobs/render-batch',{variants:result.variants,voiceMode:'system',resolution:'720',coverOriginalSubtitles:false});
  let final;
  for(let i=0;i<180;i++){final=(await call('/api/job?id='+job.id)).job;if(['completed','failed'].includes(final.status))break;await sleep(500)}
  assert.equal(final.status,'completed',final.error||serverLog);
  const task=final.result.tasks[0],record=JSON.parse(await fs.readFile(task.manifest,'utf8'));
  assert.equal(record.timeline.length,2);assert.ok(record.checks.audioPresent);assert.ok(record.checks.subtitleBurned);
  assert.deepEqual(record.timeline.map(shot=>shot.sceneId),['s2','s1']);
  assert.deepEqual(record.timeline.map(shot=>shot.subtitles.map(c=>c.text)),[['第一屏','第二屏'],['产品展示字幕']]);
  assert.ok(record.timeline.every(shot=>shot.subtitles.every(c=>c.start>=shot.start && c.end<=shot.end+.001)));
  assert.match(await fs.readFile(task.subtitle,'utf8'),/第一屏[\s\S]*第二屏[\s\S]*产品展示字幕/);
  assert.ok(Math.abs(record.timeline[0].end-record.timeline[1].start)<.001);
  await run(ff,['-v','error','-i',task.output,'-f','null','-']);
  const stat=await fs.stat(task.output);assert.ok(stat.size>10000);
  const originalScenes=[
    {...scenes[1],start:0,end:1,retainOriginal:true},
    {...scenes[0],start:1,end:2,captionText:'',recognitionSync:{text:scenes[0].text,cues:[
      {start:1.1,end:1.42,text:'先搅拌'},{start:1.42,end:1.9,text:'再敷上'}]}}
  ];
  const original={productionMode:'original',benchmarkId:analysis.id,actionReviewAuthorized:true};
  await call('/api/draft?key=benchmark-workflow&workspace=default',{draft:{benchmarkId:analysis.id,scenes:originalScenes}});
  for(const entry of library.assets)await call('/api/library/update',{id:entry.id,segmentText:''});
  const visionJob=(await call('/api/library/analyze',{all:true})).job;
  for(let i=0;i<40;i++){final=(await call('/api/job?id='+visionJob.id)).job;if(['completed','failed'].includes(final.status))break;await sleep(100)}
  assert.equal(final.result?.saved.length,2,final.error);
  const originalPlan=await call('/api/storyboard/plan',{...original,scenes:originalScenes,count:3,optimize:true});
  assert.equal(originalPlan.variants.length,2);
  assert.equal(originalPlan.variants[0].plan[0].keepOriginal,true);
  assert.equal(originalPlan.variants[0].plan[0].locked,true);
  assert.ok(originalPlan.variants[0].plan[1].assetId);
  const originalGate=await call('/api/preflight',{...original,autoMatched:true,plan:originalPlan.variants[0].plan});
  assert.ok(originalGate.passed,JSON.stringify(originalGate));
  const tampered=structuredClone(originalPlan.variants);
  Object.assign(tampered[0].plan[0],{keepOriginal:false,assetId:tampered[0].plan[1].assetId});
  const unavailable=structuredClone(originalPlan.variants[0]);
  unavailable.id='unavailable';
  unavailable.plan[1].assetId='素材已移除';
  tampered.push(unavailable);
  const unknownStyle=structuredClone(originalPlan.variants[0]);
  unknownStyle.id='unknown-style';
  unknownStyle.plan[1].sourceStart=1;
  unknownStyle.plan[1].captionTiming.cues=[{start:1,end:2,text:'源视频里没有显示的字幕'}];
  tampered.push(unknownStyle);
  const originalJob=(await call('/api/jobs/render-batch',{...original,variants:tampered})).job;
  for(let i=0;i<120;i++){final=(await call('/api/job?id='+originalJob.id)).job;if(['completed','failed'].includes(final.status))break;await sleep(300)}
  assert.equal(final.status,'completed',final.error||serverLog);
  assert.equal(final.result.tasks.length,3);
  assert.match(final.result.failures[0].message,/跳过重复成片/);
  const originalTask=final.result.tasks[0], originalRecord=JSON.parse(await fs.readFile(originalTask.manifest,'utf8'));
  assert.deepEqual(originalRecord.timeline.slice(0,2).map(s=>[s.start,s.end,s.source]),[[0,1,'原片'],[1,2,'搅拌使用.mp4']]);
  assert.equal(originalRecord.subtitlePicture,false);
  assert.deepEqual(originalRecord.timeline[1].subtitles.map(({style,...cue})=>cue),[{start:1.1,end:1.42,text:'先搅拌'},{start:1.42,end:1.9,text:'再敷上'}]);
  assert.ok(originalRecord.timeline[1].subtitles.every(cue=>cue.style.verified));
  const audit=JSON.parse(await fs.readFile(originalTask.audit,'utf8'));
  assert.ok(audit.cadence_ok && audit.audio_payload_unchanged);
  assert.equal(audit.suspect_frames.length,0);
  assert.equal(originalTask.visualChange.replacedClips,1);
  assert.equal(originalTask.visualChange.replacedClipPercent,50);
  assert.equal(originalTask.visualChange.retainedPercent+originalTask.visualChange.replacedPercent,100);
  assert.deepEqual(originalTask.visualChange,originalRecord.visualChange);
  assert.match(path.basename(originalTask.output),/替换[\d.]+%-原画[\d.]+%/);
  const audioHash=file=>run(ff,['-v','error','-i',file,'-map','0:a:0','-c:a','copy','-f','hash','-hash','sha256','-']);
  assert.equal(await audioHash(originalTask.output),await audioHash(benchmark));
  const fallbackTask=final.result.tasks[2];
  assert.equal(fallbackTask.visualChange.replacedPercent,0);
  assert.equal(fallbackTask.visualChange.retainedPercent,100);
  assert.equal(await audioHash(fallbackTask.output),await audioHash(benchmark));
  const styleJob=(await call('/api/jobs/render-batch',{...original,variants:[unknownStyle]})).job;
  for(let i=0;i<120;i++){final=(await call('/api/job?id='+styleJob.id)).job;if(['completed','failed'].includes(final.status))break;await sleep(100)}
  const styleFallback=JSON.parse(await fs.readFile(final.result.tasks[0].manifest,'utf8'));
  assert.equal(styleFallback.visualChange.replacedClips,0);
  assert.match(styleFallback.timeline[1].fallback,/原片字幕样式未通过复核/);
  const targetJob=(await call('/api/jobs/render-batch',{...original,variants:[unknownStyle],minimumReplacementPercent:30})).job;
  for(let i=0;i<120;i++){final=(await call('/api/job?id='+targetJob.id)).job;if(['completed','failed'].includes(final.status))break;await sleep(100)}
  assert.equal(final.status,'failed');
  assert.match(final.error,/低于设定的 30%/);
  const overridden=(await call('/api/jobs/render-batch',{...original,variants:[unknownStyle],minimumReplacementPercent:30,allowBelowReplacementTarget:true})).job;
  for(let i=0;i<120;i++){final=(await call('/api/job?id='+overridden.id)).job;if(['completed','failed'].includes(final.status))break;await sleep(100)}
  assert.equal(final.status,'completed',final.error);
  assert.match(final.result.tasks[0].qualityWarnings[0],/已按实际比例生成/);
  assert.equal(final.result.tasks[0].visualChange.replacedClips,0);
  assert.ok(JSON.parse(await fs.readFile(final.result.tasks[0].audit,'utf8')).cadence_ok);
  const tolerated=(await call('/api/jobs/render-batch',{...original,variants:[originalPlan.variants[0]],minimumReplacementPercent:30})).job;
  for(let i=0;i<120;i++){final=(await call('/api/job?id='+tolerated.id)).job;if(['completed','failed'].includes(final.status))break;await sleep(100)}
  assert.equal(final.status,'completed',final.error);
  assert.match(final.result.tasks[0].qualityWarnings[0],/已继续生成/);
  const interrupted=structuredClone(originalPlan.variants[0]);
  interrupted.plan[1].sourceStart=2;
  const checked=(await call('/api/jobs/render-batch',{...original,variants:[interrupted]})).job;
  for(let i=0;i<120;i++){final=(await call('/api/job?id='+checked.id)).job;if(['completed','failed'].includes(final.status))break;await sleep(100)}
  assert.equal(final.status,'completed',final.error);
  const actionFallback=JSON.parse(await fs.readFile(final.result.tasks[0].manifest,'utf8'));
  assert.equal(actionFallback.visualChange.replacedClips,1);
  assert.equal(actionFallback.timeline[1].sourceStart,4);
  assert.equal(actionFallback.timeline[1].reviewAttempt,2);
  interrupted.plan[1].alternateRanges=[];
  const noAlternate=(await call('/api/jobs/render-batch',{...original,variants:[interrupted]})).job;
  for(let i=0;i<120;i++){final=(await call('/api/job?id='+noAlternate.id)).job;if(['completed','failed'].includes(final.status))break;await sleep(100)}
  assert.equal(final.status,'completed',final.error);
  const unchanged=JSON.parse(await fs.readFile(final.result.tasks[0].manifest,'utf8'));
  assert.equal(unchanged.visualChange.replacedClips,0);
  assert.ok(unchanged.timeline.some(part=>part.fallback?.includes('动作未完成')));
  const {task:externalTask}=await call('/api/storyboard/chatcut',{action:'export'});
  assert.equal(externalTask.shots.length,1);
  assert.equal(externalTask.shots[0].sceneId,'s2');
  assert.ok(externalTask.assets.some(a=>a.assetId===originalPlan.variants[0].plan[1].assetId));
  const proposed={sceneId:'s2',assetId:originalPlan.variants[0].plan[1].assetId,start:4,end:7,evidence:'测试夹具：完整动作'};
  await assert.rejects(()=>call('/api/storyboard/chatcut',{action:'import',result:{
    format:externalTask.format,token:'other-product',candidates:[proposed]}}),/不一致/);
  const imported=await call('/api/storyboard/chatcut',{action:'import',result:{
    format:externalTask.format,token:externalTask.token,candidates:[proposed,{...proposed,start:3.5}] }});
  assert.equal(imported.accepted,1);
  assert.match(imported.rejected[0].reason,/超出/);
  const externalPlan=await call('/api/storyboard/plan',{...original,scenes:originalScenes,count:1});
  const externalShot=externalPlan.variants[0].plan[1];
  assert.equal(externalShot.sourceStart,0,'外部候选不可挤掉先前的首选');
  assert.ok(externalPlan.candidatesByScene.s2.some(c=>c.provider==='chatcut'&&c.sourceStart===4));
  // Explicitly select the imported alternative and exercise its full rendering path.
  Object.assign(externalShot,{sourceStart:4,sourceEnd:7,candidateProvider:'chatcut'});
  const externalJob=(await call('/api/jobs/render-batch',{...original,variants:externalPlan.variants})).job;
  for(let i=0;i<120;i++){final=(await call('/api/job?id='+externalJob.id)).job;if(['completed','failed'].includes(final.status))break;await sleep(100)}
  assert.equal(final.status,'completed',final.error);
  const externalManifest=JSON.parse(await fs.readFile(final.result.tasks[0].manifest,'utf8'));
  assert.equal(externalManifest.timeline[1].candidateProvider,'chatcut');
  assert.equal(externalManifest.timeline[1].sourceStart,4);
  await call('/api/storyboard/chatcut',{action:'clear'});
  const cleanPlan=await call('/api/storyboard/plan',{...original,scenes:originalScenes,count:1});
  assert.equal(cleanPlan.variants[0].plan[1].sourceStart,0);
  assert.equal(cleanPlan.variants[0].plan[1].candidateProvider,undefined);
  const luminance=async (file,time,y)=>{
    const result=await run(ff,['-v','error','-ss',String(time),'-i',file,'-frames:v','1','-vf',
      `crop=20:20:148:${y},signalstats,metadata=print:file=-`,'-f','null','-']);
    return Number(result.match(/lavfi.signalstats.YAVG=([\d.]+)/)?.[1]);
  };
  assert.ok(Math.abs(await luminance(originalTask.output,.5,30)-await luminance(benchmark,.5,30))<4);
  assert.ok(Math.abs(await luminance(originalTask.output,1.5,440)-await luminance(benchmark,1.5,440))>10);
  assert.ok(Math.abs(await luminance(originalTask.output,1.5,30)-await luminance(benchmark,1.5,30))>10);
  for(const [index,color] of ['teal','maroon','navy','gold'].entries()){
    await run(ff,['-y','-loglevel','error','-f','lavfi','-i',`color=c=${color}:s=320x568:r=30:d=8`,
      '-c:v','libx264','-preset','ultrafast','-threads','2',path.join(lib,'04_使用',`搅拌补位${index+1}.mp4`)]);
  }
  await call('/api/library/rescan',{});
  const extraIndex=(await call('/api/library/analyze',{all:true})).job;
  for(let i=0;i<120;i++){final=(await call('/api/job?id='+extraIndex.id)).job;if(['completed','failed'].includes(final.status))break;await sleep(100)}
  assert.equal(final.status,'completed',final.error);
  const replacementTargetPercent=Math.min(50,Math.max(20,Math.round(100/originalTask.duration)));
  const sameBase=await call('/api/storyboard/plan',{...original,scenes:originalScenes,count:1,replacementTargetPercent});
  assert.equal(sameBase.variants.length,1);
  const offline=(await call('/api/jobs/render-batch',{...original,matchingStrategy:'adaptive',variants:sameBase.variants,originalCoverageRange:true,requestedOutputCount:5,replacementTargetPercent})).job;
  for(let i=0;i<180;i++){final=(await call('/api/job?id='+offline.id)).job;if(['completed','failed'].includes(final.status))break;await sleep(100)}
  assert.equal(final.status,'completed',final.error);
  assert.equal(final.result.tasks.length,0);
  assert.equal(final.result.previews.length,1);
  assert.equal(final.result.previews[0].continuity.deferred,true);
  assert.ok((await fs.stat(final.result.previews[0].output)).size>0);
  const batch=(await call('/api/jobs/render-batch',{...original,matchingStrategy:'strict',variants:sameBase.variants,originalCoverageRange:true,requestedOutputCount:5,replacementTargetPercent})).job;
  for(let i=0;i<180;i++){final=(await call('/api/job?id='+batch.id)).job;if(['completed','failed'].includes(final.status))break;await sleep(100)}
  assert.equal(final.status,'completed',final.error);
  assert.equal(final.result.requestedCount,5);
  // The only unlocked interval lasts 1s. Five source files still permit just one deliverable.
  assert.equal(final.result.tasks.length,1,JSON.stringify([final.result.stats,final.result.failures]));
  assert.equal(final.result.pairs.length,0);
  const archived=(await call('/api/outputs')).items.find(t=>t.id===final.result.tasks[0].id);
  assert.ok(archived?.replacementCoverage?.passed);
  assert.equal(archived.batchId,batch.id);
  const url='http://127.0.0.1:3271/api/download?path='+encodeURIComponent(archived.output);
  const download=await fetch(url);
  assert.match(download.headers.get('content-disposition'),/attachment/);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()),await fs.readFile(archived.output));
  const zip=await fetch('http://127.0.0.1:3271/api/outputs.zip?id='+encodeURIComponent(archived.id));
  assert.equal(archived.deliveryStatus,'待复核');
  assert.equal(zip.status,409); // Legacy output stays downloadable individually only.
  const versions=await Promise.all(final.result.tasks.map(async item=>{
    assert.ok(item.visualChange.replacedPercent>=10&&item.visualChange.replacedPercent<=40);
    const m=JSON.parse(await fs.readFile(item.manifest,'utf8'));
    assert.equal(m.timeline[0].source,'原片');
    assert.ok(JSON.parse(await fs.readFile(item.audit,'utf8')).cadence_ok);
    return m.timeline[1].sourceId;
  }));
  assert.equal(new Set(versions).size,1);
  console.log(JSON.stringify({passed:true,root,output:task.output,originalOutput:originalTask.output,duration:originalTask.duration,originalAudioUnchanged:true,uniqueRangeOutputs:versions.length},null,2));
 }finally{server.kill('SIGTERM')}
})().catch(e=>{console.error(e);process.exitCode=1});
