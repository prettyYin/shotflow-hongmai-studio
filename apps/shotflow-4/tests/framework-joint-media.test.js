'use strict';
// Local media integration. Only semantic judgements are fixtures. No account,
// app state, original user footage or external service is used.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const exec=require('node:util').promisify(require('node:child_process').execFile);
const {batch}=require('../batch-engine');
const {matchScenes}=require('../storyboard');
const {renderOriginal}=require('../original-production');
const {createPictureReview}=require('../picture-review');
const {status}=require('../public/delivery');
const {restore}=require('../output-library');
const ranges=require('../source-ranges');
const python=process.env.SHOTFLOW_OCR_PYTHON||path.resolve(__dirname,'../../v3-voice-clone/.subtitle-removal-venv/bin/python');
async function run(cmd,args,opts){
  return {code:0,...await exec(cmd,args,{encoding:opts?.binary?'buffer':'utf8',maxBuffer:16*1024*1024})};
}
async function probe(file){
  const {streams}=JSON.parse((await exec('ffprobe',['-v','error','-show_streams','-of','json',file])).stdout);
  const v=streams.find(s=>s.codec_type==='video');
  return {width:v.width,height:v.height,duration:+v.duration,videoDuration:+v.duration,hasAudio:streams.some(s=>s.codec_type==='audio')};
}
async function readVideoTimeline(file){
  const r=await exec('ffprobe',['-v','error','-select_streams','v:0','-show_entries','packet=pts_time','-of','csv=p=0',file]);
  return r.stdout.trim().split('\n').map(Number).sort((a,b)=>a-b);
}
async function audit(task,benchmark,assets){
  const input=task.manifest+'.input',output=task.manifest+'.audit';
  await fs.writeFile(input,JSON.stringify({task,benchmark:benchmark.path,assets}));
  const {stdout}=await exec(python,[path.resolve(__dirname,'../rendered-splice-audit.py'),'--input',input]);
  const report=JSON.parse(stdout);
  assert.equal(report.frames,180);
  assert.ok(report.audio_payload_unchanged&&report.cadence_ok);
  assert.equal(report.subtitle_overlay_checks,1);
  assert.deepEqual(report.suspect_frames,[]);
  await fs.writeFile(output,stdout);
  return output;
}
async function sample(root,index){
  const file=path.join(root,'clip-'+index+'.mp4'),duration=index?2:6;
  // Each clip is a moving grating with a different spatial frequency.
  const video='nullsrc=s=144x256:r=30:d='+duration+',geq=lum=128+92*sin((X+N)*0.085+Y*'+
    ((index-6)*.04).toFixed(3)+'):cb=128:cr=128';
  const audio=index?[]:['-f','lavfi','-i','sine=f=420:r=48000:d=6','-c:a','aac'];
  await exec('ffmpeg',['-loglevel','error','-f','lavfi','-i',video,...audio,
    '-c:v','libx264','-threads','1','-pix_fmt','yuv420p',file]);
  const st=await fs.stat(file);
  return {path:file,id:'asset'+index,name:'同款'+index,enabled:true,duration,signature:st.size+':'+st.mtimeMs,
    segments:[{start:0,end:duration,action:'产品展示',description:'手持同款遮瑕液展示笔身',overlay:false}]};
}
test('真实编码 10 条后重新打开 MP4，独立检查 10 次原片差异、45 对成片差异、逐帧画面与原声',
  {skip:process.env.SHOTFLOW_MEDIA_TESTS!=='1'},async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'framework-batch-media-'));
  const old=process.env.SHOTFLOW_V11;
  process.env.SHOTFLOW_V11='1';
  t.after(async()=>{
    if(old==null)delete process.env.SHOTFLOW_V11;else process.env.SHOTFLOW_V11=old;
    await fs.rm(dir,{recursive:true,force:true});
  });
  t.mock.method(require('../ph10-mode'),'isStudio',ctx=>ctx.workspaceId==='遮瑕液');
  const assets=[],ref=await sample(dir,0);
  for(let i=1;i<=12;i++)assets.push(await sample(dir,i));
  const benchmark={...await probe(ref.path),id:'ref',path:ref.path,cutTimes:[2,4]};
  const scenes=[0,2,4].map((start,i)=>({id:'s'+i,start,end:start+2,text:'这款产品',visualDescription:'手持产品展示',
    timingSource:'subtitle-sampling',subtitleText:'这款产品',contentJoin:false,contentJoinSource:'manual',retainOriginal:i!==1}));
  const repeatPolicy={original:70,pair:80},total=180;
  const context={productionScenes:scenes,benchmark,assets,originalLocks:scenes.filter(s=>s.retainOriginal),
    workspaceId:'遮瑕液',workspaceName:'遮瑕液',materialScope:'all',frameworkMode:true,creatorSegments:true,repeatPolicy,
    story:scenes.map(s=>({...s,type:'product',script:s.text,visual:s.visualDescription,start:s.start*30,end:s.end*30,join:false}))};
  const matched=matchScenes(scenes,assets,{original:true,automatic:true,rebuildSubtitles:true,useOriginalTiming:true});
  const band=ranges.select(context,{repeatPolicy},ranges.catalog(context,[],total),true);
  const body={matchingStrategy:'adaptive',replacementBudget:band,repeatPolicy,replacementBasis:'replaceable',
    replacementTargetPercent:30,requestedOutputCount:10,previewPolicy:'joint',resolution:'720',_jobId:'synthetic'};
  const vote={passed:true,score:95,uncertain:false,veto:[]};
  const store={classify:async()=>new Map(),cached:async()=>({evidence:{result:'产品展示',evidenceTimes:[0,.9,1.9]}}),
    controller:require('../vision-runtime').governor(),review:async()=>assert.fail('不能重复请求现有复审'),
    continuity:{source:async()=>context.story,
      preview:async()=>({stage:'splice',version:'splice-v9.0',passed:true,intervals:[vote]}),
      review:async()=>({version:'continuity-8.0',passed:true,score:95,technical:true,duplicateCheck:true,originalAudio:true,
        overall:vote,intervals:[vote]})}};
  const fontFile=process.platform==='darwin'?'/System/Library/Fonts/STHeiti Light.ttc':'/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf';
  const fontFamily=process.platform==='darwin'?'Heiti SC':'DejaVu Sans';
  const readStyles=async(b,r,items)=>Object.fromEntries(items.map(i=>[i.key,
    {verified:true,renderFont:{fontFile,fontFamily},x:.5,y:.8,size:.06,outline:.08}]));
  const cache={dir,files:new Map(),subtitleStyles:new Map(),persistent:await require('../production-v9').segments(path.join(dir,'encoded'))};
  const pictures=createPictureReview({ffmpeg:'ffmpeg',run});
  const render=(plan,verified)=>renderOriginal({...body,plan,autoMatched:true,productionMode:'original',originalCoverageRange:true},context,
    {ffmpeg:'ffmpeg',run,probe,readVideoTimeline,verifyRenderedSplices:audit,outputs:dir,verified,clipCache:cache,
      pictureReview:pictures,readSubtitleStyles:readStyles});
  const started=Date.now();
  const result=await batch({body,context,matched,report:async()=>{},store,total,pictures,cache,readStyles,render});
  t.diagnostic(JSON.stringify({firstQualifiedMs:result.stats.timing.firstQualifiedMs,batchMs:Date.now()-started,qualified:result.tasks.length,pairs:result.pairs.length}));
  assert.deepEqual(result.failures,[]);
  assert.equal(result.tasks.length,10,result.stats.stopReason);
  assert.equal(result.previews.length,0);
  assert.equal(result.pairs.length,45);
  assert.ok(result.tasks.every(task=>status(task)==='合格'));
  const source=[{start:0,end:total,file:ref.path,sourceStart:0,replaced:false}];
  const check=createPictureReview({ffmpeg:'ffmpeg',run});
  const {approved}=await restore(result.tasks,result.pairs,context);
  let count=0;
  for(const [i,{actual}] of approved.entries()){
    assert.deepEqual(actual.filter(x=>x.replaced).map(x=>[x.start,x.end]),[[60,120]]);
    const measured=await check.detail(source,actual,band);
    assert.equal(measured.frames,60);
    assert.equal(measured.repeatPercent,result.tasks[i].replacementCoverage.originalRepeatPercent);
    for(let j=0;j<i;j++){
      const d=await check.detail(approved[j].actual,actual,band);
      const record=result.pairs.find(p=>p.left===j+1&&p.right===i+1);
      assert.equal(d.frames,60);
      assert.equal(d.repeatPercent,record.repeatPercent);
      count++;
    }
  }
  assert.equal(count,45);
});
