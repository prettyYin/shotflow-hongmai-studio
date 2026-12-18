// Read the existing reference, but keep reports, caches and verified-script
// test entries isolated in a temporary directory. No source video is changed.
const fs=require('fs/promises'),path=require('path'),os=require('os'),assert=require('assert/strict');
(async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shotflow-recognition-test-'));
 const current=JSON.parse(await fs.readFile(path.resolve(__dirname,'../data-shotflow/state.json'),'utf8'));
 const benchmark=current.benchmark;
 let state={};const service=require('../recognition-service')({dataRoot:root,python:path.resolve(__dirname,'../../v3-voice-clone/.subtitle-removal-venv/bin/python'),workerPath:path.resolve(__dirname,'../recognition_ocr.py'),getState:()=>state,saveState:async()=>{}});
 const options={region:{x:.04,y:.70,width:.92,height:.24},glossary:'',useConfirmed:true};
 await service.saveSettings('test',options);
 const first=await service.review(benchmark,'test',options,async(n,message)=>console.log(n,message));
 assert.ok(first.units.length>0);assert.equal(first.cacheHit,false);assert.ok(first.units.some(u=>u.subtitleText.includes('同龄人')));
 assert.ok(first.units.some(u=>u.subtitleText.includes('贵价肽')));
 assert.equal(first.units.map(u=>u.audioText).join(''),require('../recognition').normalize(benchmark.segments.map(s=>s.text).join('')));
 const started=Date.now(),second=await service.review(benchmark,'test',options,async()=>{});assert.equal(second.cacheHit,true);
 const cachedMs=Date.now()-started;
 await assert.rejects(service.saveConfirmed('other',{reportId:second.id,reviewed:true,units:second.units}),/变化/);
 await assert.rejects(service.saveConfirmed('test',{reportId:second.id,reviewed:false,units:second.units}),/核对/);
 await assert.rejects(service.saveConfirmed('test',{reportId:second.id,reviewed:true,units:second.units}),/确认/);
 await service.saveConfirmed('test',{reportId:second.id,reviewed:true,units:second.units.map(u=>({...u,confirmed:true}))});
 assert.equal(service.settings('test').scripts.length,1);assert.equal(service.settings('other').scripts.length,0);
 const third=await service.review({...benchmark,id:'same-file-new-analysis'},'test',options,async()=>{});assert.equal(third.fromLibrary,true);assert.equal(third.benchmarkId,'same-file-new-analysis');
 await fs.writeFile(path.join(root,'real-video-review.json'),JSON.stringify(first,null,2));
 console.log(JSON.stringify({passed:true,root,units:first.units.length,conflicts:first.summary.conflicts,ocrSeconds:first.stats.elapsedSeconds,cachedMs,unmatched:first.unmatchedSubtitles.length},null,2));
})().catch(e=>{console.error(e);process.exitCode=1});
