'use strict';
// Opt in with SHOTFLOW_MEDIA_TESTS=1. Only synthetic video and tones are
// used. Both the encoder and independent pixel and PCM audits are real.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const exec=require('node:util').promisify(require('node:child_process').execFile);
const {renderOriginal}=require('../original-production');
const {clock}=require('../creator-clock');
const python=process.env.SHOTFLOW_OCR_PYTHON||path.resolve(__dirname,'../../v3-voice-clone/.subtitle-removal-venv/bin/python');
const run=async(cmd,args)=>{try{return {...await exec(cmd,args),code:0}}catch(e){return e}};
async function probe(file){
  const {streams}=JSON.parse((await exec('ffprobe',['-v','error','-show_streams','-of','json',file])).stdout);
  const v=streams.find(s=>s.codec_type==='video');
  return {width:v.width,height:v.height,duration:+v.duration,videoDuration:+v.duration,hasAudio:streams.some(x=>x.codec_type==='audio')};
}
const readVideoTimeline=async f=>(await exec('ffprobe',['-v','error','-select_streams','v:0','-show_entries','packet=pts_time','-of','csv=p=0',f])).stdout.trim().split('\n').map(Number).sort((a,b)=>a-b);
async function verifyRenderedSplices(task,benchmark,assets,audio_reference){
  const input=task.manifest+'.input',out=task.manifest+'.audit';
  await fs.writeFile(input,JSON.stringify({task,benchmark:benchmark.path,assets,audio_reference}));
  const {stdout}=await exec(python,[path.resolve(__dirname,'../rendered-splice-audit.py'),'--input',input]);
  const a=JSON.parse(stdout);
  assert(a.exclusive_audio_verified&&a.audio_payload_unchanged&&a.cadence_ok);
  assert.equal(a.creator_intervals,assets.length);assert.deepEqual(a.suspect_frames,[]);
  await fs.writeFile(out,stdout);return out;
}
for(const [kind,group,sourceSeconds,seconds] of [
  ['star','明星素材',10,13],['star','明星素材',10,7],['star','明星素材',10,8],
  ['kol','KOC片段',15,12],['kol','KOC片段',15,18],
  ['oneTake','一镜到底',19,16],['oneTake','一镜到底',19,22]
])test(group+'完整原声'+sourceSeconds+'秒换'+seconds+'秒，后续画面、音轨逐帧核验且预览对齐',{skip:process.env.SHOTFLOW_MEDIA_TESTS!=='1'},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'jc-media-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const file=path.join(root,'ref.mp4'),take=path.join(root,'guest.mp4');
  for(const [src,duration,freq,offset] of [[file,sourceSeconds+14,340,0],[take,seconds,830,55]]){
    await exec('ffmpeg',['-loglevel','error','-f','lavfi','-i','testsrc2=s=144x256:d='+duration+':r=30,hue=h='+offset,
      '-f','lavfi','-i','aevalsrc=0.2*sin(2*PI*('+freq+'+t)*t):s=48000:d='+duration,'-c:v','libx264','-c:a','aac',src]);
  }
  const st=await fs.stat(take);
  const asset={id:'guest',name:'出镜示例',enabled:true,creatorAudio:true,group,...(kind==='oneTake'?{musicVerified:true,speech:[],transcript:''}:{}),duration:seconds,path:take,signature:st.size+':'+st.mtimeMs};
  const benchmark={...await probe(file),path:file,id:'ref',cutTimes:[5,5+sourceSeconds]};
  const ctx={benchmark,workspaceId:'sample',assets:[asset],story:[],productionScenes:[]};
  const timeline=clock([{start:150,end:(5+sourceSeconds)*30,id:asset.id,text:kind==='oneTake'?'':'新的整段口播',frames:seconds*30}]);
  const plan=[{id:'s1',text:kind==='oneTake'?'':'旧口播',sourceRange:{start:5,end:5+sourceSeconds},assetId:asset.id,sourceStart:0,sourceEnd:seconds,
    candidateProvider:'creator-segment',actionEvidence:{evidenceTimes:[0,2,5],lipTimingOK:true,creator:{kind,frames:seconds*30,gainDb:-2}}}];
  const verified={adaptive:true,clock:timeline,validate:()=>{},after:()=>[],details:[],
    preview:async(edits,renderWindow)=>{
      assert.equal(edits[0].end,150+seconds*30);
      await renderWindow({start:75,end:edits[0].end+75});
      return {passed:true};
    }};
  const task=await renderOriginal({plan,autoMatched:true,replacementTargetPercent:100,originalCoverageRange:true,
    replacementBasis:'replaceable',replacementBudget:{baseFrames:sourceSeconds*30,totalFrames:(sourceSeconds+14)*30}},ctx,
    {ffmpeg:'ffmpeg',run,probe,readVideoTimeline,verifyRenderedSplices,outputs:root,verified,clipCache:{dir:root,files:new Map()}});
  assert.equal(task.duration,14+seconds);
  assert.equal(task.replacementCoverage.passedSeconds,sourceSeconds);
  assert.equal(task.visualChange.replacedPercent,Math.round(1000*sourceSeconds/(sourceSeconds+14))/10);
  const m=JSON.parse(await fs.readFile(task.manifest,'utf8'));
  assert.deepEqual(m.timeline.map(p=>[p.start,p.end,p.sourceStart]),[[0,5,0],[5,5+seconds,0],[5+seconds,14+seconds,5+sourceSeconds]]);
  task.continuity={};
  const comparison=await require('../adaptive-report').comparison({task,benchmark,ffmpeg:'ffmpeg',run,readVideoTimeline});
  assert.equal((await readVideoTimeline(comparison)).length,30*(seconds+5));
});
test('同一成片先换长再换短，两段中间和结尾按原时间取画取声',{skip:process.env.SHOTFLOW_MEDIA_TESTS!=='1'},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'jc-two-guests-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  async function make(id,duration,freq,group){
    const file=path.join(root,id+'.mp4');
    await exec('ffmpeg',['-loglevel','error','-f','lavfi','-i','testsrc2=s=144x256:d='+duration+':r=30,hue=h='+freq,
      '-f','lavfi','-i','aevalsrc=0.2*sin(2*PI*('+freq+'+t)*t):s=48000:d='+duration,'-c:v','libx264','-c:a','aac',file]);
    const stat=await fs.stat(file);
    return {id,duration,name:id,group,path:file,enabled:true,creatorAudio:true,signature:stat.size+':'+stat.mtimeMs};
  }
  const ref=await make('reference',24,330);
  const benchmark={...await probe(ref.path),id:ref.id,path:ref.path,cutTimes:[5,10,15,20]};
  const assets=[await make('star',8,545,'明星素材'),await make('kol',3,835,'KOL片段')];
  const clockData=assets.map(({id,duration},i)=>({start:150+i*300,end:300+i*300,frames:duration*30,id}));
  const plan=clockData.map(({id,start,end,frames})=>({id,text:'对标介绍',sourceRange:{start:start/30,end:end/30},
    assetId:id,sourceStart:0,sourceEnd:frames/30,candidateProvider:'creator-segment',
    actionEvidence:{evidenceTimes:[0,1,2],lipTimingOK:true,creator:{kind:id,frames,gainDb:-1}}}));
  const verified={adaptive:true,clock:clock(clockData),validate:()=>{},after:()=>[],details:[]};
  const task=await renderOriginal({plan,autoMatched:true,replacementTargetPercent:42,originalCoverageRange:true},
    {benchmark,assets,workspaceId:'sample',story:[],productionScenes:[]},
    {ffmpeg:'ffmpeg',run,probe,readVideoTimeline,verifyRenderedSplices,outputs:root,verified,clipCache:{dir:root,files:new Map()}});
  assert.equal(task.duration,25);
  const m=JSON.parse(await fs.readFile(task.manifest,'utf8'));
  assert.equal(m.replacementCoverage.passedSeconds,10);
  assert.deepEqual(m.timeline.map(x=>[x.start,x.end,x.sourceStart]),[[0,5,0],[5,13,0],[13,18,10],[18,21,0],[21,25,20]]);
});
