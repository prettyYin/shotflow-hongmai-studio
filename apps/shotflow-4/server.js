const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { randomUUID, createHash } = require('crypto');
const { setTimeout: delay } = require('timers/promises');
const storyboardEngine = require('./storyboard');
const recognitionEngine = require('./recognition');
const arkStoryboard = require('./ark-storyboard');
const originalProduction = require('./original-production');
const mediaKit = require('./mediakit');
const finishedMaterials = require('./finished-materials');
const finishedDuplicates = require('./finished-duplicates');
const intakeReview = require('./finished-preflight');
const planner=require('./joint-planner');
const {recoverTiming}=require('./recover-timing');
const {batch:jointBatch}=require('./batch-engine');
const {createStore}=require('./review-store');
const v9=require('./production-v9');
const products=require('./product-library');
const {frameReader}=require('./vision-runtime');
const {createPictureReview,MINIMUM_DIFFERENCE,POLICY} = require('./picture-review');
const creatorAudio = require('./creator-audio');
const libraryVision = require('./library-vision');
const chatCut = require('./chatcut-candidates');
const {lockedSource,reconcileOriginalPlan}=require('./public/original-locks');
const createRecognitionService = require('./recognition-service');
const {applyContinuity} = require('./public/story-groups');
const {syncScenes} = require('./public/recognition-sync');

const ROOT = __dirname;
const localEnv = path.join(ROOT, '.env.local');
if (fs.existsSync(localEnv)) process.loadEnvFile?.(localEnv);
const PUBLIC = path.join(ROOT, 'public');
const DATA = process.env.SHOTFLOW_DATA_ROOT || path.join(ROOT, 'data-shotflow');
const exclusions = require('./material-exclusions').loadExclusions(DATA,file=>finishedDuplicates.videoFingerprint(file,undefined,
  {ffmpeg:FFMPEG,run,cache:path.join(DATA,'video-fingerprints-v1')}));
const OUTPUTS = path.join(DATA, 'outputs');
const BENCHMARKS = path.join(DATA, 'benchmarks');
const phMode=require('./ph10-mode'),stock=require('./ph-stock');
const unified=process.env.SHOTFLOW_V11==='1';
const frameRun=require('./framework-run');
const appVersion=unified?require('./studio-v11').version:phMode.enabled?'10.3.3':'9.2.2';
const STATE_FILE=path.join(DATA,unified?'state-v11.json':phMode.enabled?'state-ph-v10.json':'state.json');
const cacheSettings=()=>phMode.enabled?{sourceCache:path.join(DATA,'ph-source-v10')}:{};
const phResources=async (inspectOnly=false)=>({root:DATA,ffmpeg:FFMPEG,run,readTimeline:readVideoTimeline,model:(await arkSettings()).model,
  apiKey:inspectOnly?undefined:await arkKey(),inspectOnly});
const MEDIAKIT_KEY_FILE = path.join(DATA, '.mediakit-key');
const ARK_KEY_FILE = path.join(DATA, '.ark-key');
const ARK_ENDPOINT_FILE = path.join(DATA, '.ark-endpoint.json');
const importInProgress = new Set();
const folderChoices = new Map();
const PORT = Number(process.env.PORT || 3260);
const FULL_FFMPEG = '/opt/homebrew/opt/ffmpeg-full/bin';
const LOCAL_FFMPEG = path.join(ROOT, 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
const LOCAL_FFPROBE = path.join(ROOT, 'bin', process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
const FFMPEG = process.env.FFMPEG_BIN || (fs.existsSync(LOCAL_FFMPEG) ? LOCAL_FFMPEG : fs.existsSync(path.join(FULL_FFMPEG, 'ffmpeg')) ? path.join(FULL_FFMPEG, 'ffmpeg') : 'ffmpeg');
const FFPROBE = process.env.FFPROBE_BIN || (fs.existsSync(LOCAL_FFPROBE) ? LOCAL_FFPROBE : fs.existsSync(path.join(FULL_FFMPEG, 'ffprobe')) ? path.join(FULL_FFMPEG, 'ffprobe') : 'ffprobe');
const V3_ROOT = path.resolve(ROOT, '..', 'v3-voice-clone');
const V3_ENTRY = 'http://127.0.0.1:3250';
const V3_WORKSPACES_ROOT = process.env.SHOTFLOW_WORKSPACES_ROOT ||
  path.join(process.env.VIDEO_FISSION_DATA_DIR || path.join(V3_ROOT, 'data-voice-clone'), '产品工作区');
const CONTENT_REVIEW_ROOT = path.resolve(ROOT, '..', 'shotflow-content-review', 'source');
const CONTENT_REVIEW_ENTRY = 'http://127.0.0.1:18080';
const CONTENT_REVIEW_LOG = path.join(CONTENT_REVIEW_ROOT, '.local', 'shotflow-launch.log');
const CONTENT_REVIEW_UPLOADS = path.join(DATA, 'content-review-uploads');
const CLONE_PYTHON = process.env.VOICE_CLONE_PYTHON || path.join(V3_ROOT, '.voice-clone-venv', process.platform === 'win32' ? 'Scripts\\python.exe' : 'bin/python');
const CLONE_SCRIPT = path.join(V3_ROOT, 'voice_clone.py');
const zipRuntime = path.resolve(__dirname, '../../runtime');
const zipModel = path.join(zipRuntime,'sherpa-onnx-zipvoice-distill-int8-zh-en-emilia');
function windowsCloneReady(){
  return process.platform==='win32' && [
    path.join(zipRuntime,'python/python.exe'), path.join(zipRuntime,'zipvoice-libs/sherpa_onnx/__init__.py'),
    path.join(zipRuntime,'zipvoice-vocos.onnx'), ...['encoder.int8.onnx','decoder.int8.onnx','tokens.txt','lexicon.txt'].map(n=>path.join(zipModel,n))
  ].every(file=>fs.existsSync(file)&&fs.statSync(file).size>0);
}
const CLONE_BATCH_SCRIPT = path.join(V3_ROOT, 'voice_clone_batch.py');
const CLONE_MODEL = 'mlx-community/Qwen3-TTS-12Hz-0.6B-Base-4bit';
const WHISPER_BIN = process.env.WHISPER_BIN || (fs.existsSync('/opt/homebrew/bin/whisper-cli') ? '/opt/homebrew/bin/whisper-cli' : path.join(ROOT, 'bin', process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli'));
const WHISPER_MODEL = process.env.WHISPER_MODEL_PATH || path.join(V3_ROOT, 'models', 'ggml-base.bin');
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.m4v', '.avi', '.mkv', '.webm']);

let state = { libraryRoot: '', assets: [], tasks: [], benchmark: null, drafts: {}, jobs: [], preflightCache: null, updatedAt: '' };
let rendering = false;
let contentReviewStarting = false;
let contentReviewRendering = false;
let jobTail = Promise.resolve();
let mediaKitTail = Promise.resolve();
let visionTail = Promise.resolve();
let aiTail = Promise.resolve();
let recognitionTail = Promise.resolve();
let stateWrite = Promise.resolve();
let workspaceSwitch = Promise.resolve();
let workspaceModulesStarting;
function isLocalPageRequest(req) {
  const allowedHosts = [`127.0.0.1:${PORT}`,`localhost:${PORT}`];
  const allowedOrigins = [`http://${req.headers.host}`,'http://127.0.0.1:3250','http://localhost:3250','https://shotflow.chandleryin.cn'];
  return allowedHosts.includes(req.headers.host) &&
    allowedOrigins.includes(req.headers.origin) && !!req.headers['x-shotflow-workspace'];
}
const frameRequests = new Map();
const intakeAudioHashes = new Map();
const assetPreviewRequests = new Map();
const browserReadyAssets = new Set();
let assetPosterTail = Promise.resolve();
const CONTINUITY_VERSION = 6;
const OCR_PYTHON=process.env.SHOTFLOW_OCR_PYTHON||path.join(V3_ROOT,'.subtitle-removal-venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
const recognitionService=createRecognitionService({dataRoot:DATA,python:OCR_PYTHON,workerPath:path.join(ROOT,'recognition_ocr.py'),getState:()=>state,saveState});

async function checkContinuity(benchmark,scenes) {
  if(!fs.existsSync(OCR_PYTHON))throw Error('当前电脑未安装本地画面检查组件');
  if(!scenes.length||(!benchmark.cutTimes?.length&&!scenes.some((scene,i)=>i>0&&scene.start-scenes[i-1].end>.3)))return [];
  const folder=await fsp.mkdtemp(path.join(os.tmpdir(),'shotflow-continuity-'));
  const input=path.join(folder,'boundaries.json');
  try{
    const edges=scenes.map(({id,start,end})=>({id,start,end}));
    await fsp.writeFile(input,JSON.stringify({path:benchmark.path,scenes:edges,cuts:benchmark.cutTimes||[]}));
    const result=await run(OCR_PYTHON,[path.join(ROOT,'continuity_check.py'),input]);
    if(result.code!==0)throw Error('自动检查画面失败，请检查本地视频组件');
    return JSON.parse(result.stdout);
  }finally{await fsp.rm(folder,{recursive:true,force:true})}
}

async function updateSavedContinuity(benchmark,workspace) {
  if(!benchmark?.path||!Array.isArray(benchmark.scenes)||
    benchmark.preparation?.localCutsOnly||benchmark.preparation?.continuityVersion===CONTINUITY_VERSION||!fs.existsSync(benchmark.path))return;
  const key=scopedDraftKey('benchmark-workflow',workspace);
  const savedDraft=()=>state.drafts[key]?.benchmarkId===benchmark.id?state.drafts[key]:null;
  const timing=scenes=>JSON.stringify(scenes.map(({id,start,end})=>[id,start,end]));
  const savedScenes=savedDraft()?.scenes;
  const sameTiming=Array.isArray(savedScenes)&&timing(savedScenes)===timing(benchmark.scenes);
  const notes=await checkContinuity(benchmark,benchmark.scenes);
  const draftNotes=Array.isArray(savedScenes)&&!sameTiming?await checkContinuity(benchmark,savedScenes):notes;
  const latest=savedDraft();
  if((Array.isArray(latest?.scenes)?timing(latest.scenes):null)!==(Array.isArray(savedScenes)?timing(savedScenes):null))return;
  const base=applyContinuity(benchmark.scenes,notes);
  const revised=Array.isArray(latest?.scenes)?applyContinuity(latest.scenes,draftNotes):null;
  benchmark.scenes=base.scenes;
  benchmark.preparation={...benchmark.preparation,continuity:'fulfilled',
    continuityVersion:CONTINUITY_VERSION,pending:(revised||base).pending};
  if(revised)state.drafts[key]={...latest,scenes:revised.scenes,continuityVersion:CONTINUITY_VERSION,
    planStale:latest.planStale||revised.scenes.length!==latest.scenes.length};
}

function workflowContext() {
  const workspaceId=state.workspaceId||'default';
  const draft=state.drafts?.[scopedDraftKey('benchmark-workflow',workspaceId)];
  const currentDraft=draft?.benchmarkId===state.benchmark?.id&&Array.isArray(draft?.scenes);
  return structuredClone({workspaceId,workspaceName:state.workspaceName||'默认产品',assets:activeLibraryAssets(),benchmark:state.benchmark,
    originalLocks:currentDraft?draft.scenes.filter(scene=>scene.retainOriginal):undefined,
    libraryRoot:state.libraryRoot,subtitleRegion:recognitionService.settings(workspaceId).region});
}

const clearedLibraryRoot=()=>state.clearedLibraries?.[state.workspaceId||'default'];
const libraryUnavailable=()=>Boolean(state.libraryRoot&&!fs.existsSync(state.libraryRoot));
const activeLibraryAssets=()=>clearedLibraryRoot()||libraryUnavailable()?[]:state.assets.filter(asset=>!wholeLibrary.managed(asset,state.libraryRoot)&&!asset.offline&&!asset.reviewHold&&!exclusions.blocked(state.workspaceId,asset)&&v9.inScope(asset,v9.scopeFor({},state.workspaceId)));

async function benchmarkFrame(benchmark, requestedTime) {
  const time = Math.max(0, Math.min(benchmark.duration-.05, requestedTime || 0)).toFixed(2);
  const dir = path.join(BENCHMARKS,benchmark.id,'frames');
  const frame = path.join(dir,time+'.jpg');
  if (frameRequests.has(frame)) return frameRequests.get(frame);
  if (fs.existsSync(frame)) return frame;
  const request = (async()=>{
    await fsp.mkdir(dir,{recursive:true});
    const temp = path.join(dir,time+'-'+randomUUID()+'.jpg');
    try {
      const result = await run(FFMPEG,['-hide_banner','-loglevel','error','-threads','1','-ss',time,'-i',benchmark.path,'-frames:v','1','-vf','scale=240:-2','-threads','1','-y',temp]);
      if (result.code!==0 || !fs.existsSync(temp)) throw Error('原片抽帧失败');
      await fsp.rename(temp,frame);
      return frame;
    } finally { await fsp.unlink(temp).catch(()=>{}); }
  })();
  frameRequests.set(frame,request);
  try { return await request; } finally { frameRequests.delete(frame); }
}

async function assetPreviewFile(asset,poster) {
  const stat=await fsp.stat(asset.path);
  const demoPoster=poster&&wholeTakes.kind(asset)==='oneTake';
  const key=createHash('sha256').update(JSON.stringify([asset.path,stat.size,stat.mtimeMs,...(demoPoster?['demo-frame-1']:[])])).digest('hex');
  const dir=path.join(OUTPUTS,'.asset-previews');
  const ext=poster?'jpg':'mp4';
  const target=path.join(dir,key+'.'+ext);
  if(fs.existsSync(target))return target;
  if(!poster&&browserReadyAssets.has(key))return asset.path;
  if(assetPreviewRequests.has(target))return assetPreviewRequests.get(target);
  const build=async()=>{
    if(!poster&&path.extname(asset.path).toLowerCase()==='.mp4'){
      const probe=await run(FFPROBE,['-v','error','-select_streams','v:0','-show_entries','stream=codec_name,pix_fmt','-of','csv=p=0',asset.path]);
      if(probe.stdout.trim()==='h264,yuv420p'){
        browserReadyAssets.add(key);
        return asset.path;
      }
    }
    await fsp.mkdir(dir,{recursive:true});
    const temp=path.join(dir,key+'-'+randomUUID()+'.'+ext);
    const args=poster
      ?['-ss',String(demoPoster?asset.duration*.22:Math.min(.35,asset.duration/5)),'-i',asset.path,'-frames:v','1','-vf','scale=240:-2','-threads','1']
      :['-i',asset.path,'-map','0:v:0','-map','0:a:0?','-vf','scale=640:960:force_original_aspect_ratio=decrease:force_divisible_by=2',
        '-c:v','libx264','-pix_fmt','yuv420p','-preset','ultrafast','-threads','2','-c:a','aac','-movflags','+faststart'];
    try{
      const result=await run(FFMPEG,['-hide_banner','-loglevel','error','-threads','1','-filter_threads','1',...args,temp]);
      if(result.code!==0||!fs.existsSync(temp))throw Error(poster?'封面生成失败':'视频预览生成失败');
      await fsp.rename(temp,target);
      return target;
    }finally{await fsp.unlink(temp).catch(()=>{})}
  };
  const pending=poster?assetPosterTail.then(build):build();
  if(poster)assetPosterTail=pending.catch(()=>{});
  assetPreviewRequests.set(target,pending);
  try{return await pending}finally{assetPreviewRequests.delete(target)}
}

async function ensureData() {
  await fsp.mkdir(CONTENT_REVIEW_UPLOADS,{recursive:true});
  await fsp.mkdir(OUTPUTS, { recursive: true });
  await fsp.mkdir(BENCHMARKS, { recursive: true });
  try { state = { ...state, ...JSON.parse(await fsp.readFile(STATE_FILE, 'utf8')) }; } catch {}
  state.jobs = Array.isArray(state.jobs) ? state.jobs : [];
  state.librariesByWorkspace ||= {};
  if(state.libraryRoot)state.librariesByWorkspace[state.workspaceId||'default'] ||= state.libraryRoot;
  let changed = await products.repairEmptyBindings(state);
  for(const job of state.jobs){
    if(!['queued','running'].includes(job.status))continue;
    if(job.type==='render-batch'&&job.recipe?.engine===9){
      job.status='completed';
      job.message='上次任务中断，已保留进度，可继续本批';
      job.result??={tasks:[],previews:[],requestedCount:job.recipe.count};
      job.result.stats??={};
      job.result.stats.pipeline={...job.result.stats.pipeline,paused:job.message,remainingSeconds:null};
      for(const slot of job.result.stats.pipeline.slots||[])if(!slot.id)slot.stage='已暂停';
    }else{job.status='failed';job.error='软件曾被关闭，任务已中断，请重新开始'}
    job.finishedAt=new Date().toISOString();changed=true;
  }
  if(await recoverFinishedAnalysis())changed=true;
  if((unified||!phMode.enabled)&&state.libraryRoot&&!state.clearedLibraries?.[state.workspaceId]){
    const fresh=await require('./shared-local-clips').discover(DATA,state.workspaceId,state.libraryRoot,state.assets,exclusions);
    if(fresh.length){
      state.assets.push(...fresh);
      state.assetsByWorkspace||={};
      state.assetsByWorkspace[state.workspaceId]=state.assets;
      changed=true;
    }
  }
  if(!unified&&phMode.enabled&&await require('./ph-transfer').sync(state,DATA))changed=true;
  await recoverFinishedSamples();
  if(await muteExistingProcessedAssets())changed=true;
  if(await require('./production-evidence').recoverEvidence(state,{outputs:OUTPUTS,exclusions,
    readTimeline:readVideoTimeline,localActions:finishedMaterials.localActions}))changed=true;
  if (changed) await saveState();
  await outputLibrary.init(state);
  const items=await fsp.readFile(path.join(DATA,'output-library-v1.json'),'utf8').then(JSON.parse).catch(()=>[]);
  heldOutputFolders=await require('./production-evidence').heldExports(state,OUTPUTS,items.concat(outputLibrary.imported()));

}

async function recoverFinishedAnalysis(){
  let changed=false;
  const latest=new Set();
  for(const job of state.jobs){
    if(job.type!=='finished-materials-analysis'||latest.has(job.workspaceId))continue;
    latest.add(job.workspaceId);
    if(job.status!=='completed'||job.recoveredAt||!job.result)continue;
    const record=path.join(OUTPUTS,job.workspaceId,'成片批量拆解','补跑-'+job.id,'补跑结果.json');
    try{
      const recovered=JSON.parse(await fsp.readFile(record,'utf8'));
      if(recovered.analysisId!==job.id||recovered.workspaceId!==job.workspaceId||recovered.source!==job.source||
        recovered.result?.libraryRoot!==job.result.libraryRoot||!Array.isArray(recovered.result.candidates))continue;
      job.result=recovered.result;
      job.recoveredAt=new Date().toISOString();
      job.updatedAt=job.recoveredAt;
      changed=true;
    }catch(error){
      if(error.code!=='ENOENT')console.error('无法读取成片补跑结果：'+error.message);
    }
  }
  return changed;
}

async function recoverFinishedSamples(){
  for(const job of state.jobs){
    if(job.type!=='finished-materials-analysis'||!job.result||!job.source)continue;
    const directory=path.join(OUTPUTS,job.workspaceId,'成片批量拆解','补跑-'+job.id);
    const originalRoot=job.result.libraryRoot;
    if((state.librariesByWorkspace?.[job.workspaceId]||state.libraryRoot)!==originalRoot)continue;
    try{
      const samples=JSON.parse(await fsp.readFile(path.join(directory,'通过复核样本.json'),'utf8'));
      for(const sample of samples){
        const clip=job.result.candidates.find(c=>c.id===sample.id);
        if(!clip||exclusions.blocked(job.workspaceId,clip))continue;
        let label=clip;
        if (sample.verifiedRepair) {
          const root=path.join(OUTPUTS,job.workspaceId,'成片批量拆解',clip.id);
          const dir=path.dirname(sample.output);
          if (dir!==root && (path.dirname(dir)!==root || !/^[0-9a-f]{16}$/.test(path.basename(dir)))) continue;
          const record=await cachedFinishedRepair(dir);
          const approval=await fsp.readFile(path.join(dir,'画面复核通过'),'utf8').then(JSON.parse).catch(()=>null);
          if(!sample.cloudTaskId||record?.cloudTaskId!==sample.cloudTaskId||approval?.cloudTaskId!==sample.cloudTaskId||
            !approval?.repairLabel?.action||!Object.hasOwn(materialGroups,approval.repairLabel.stage)||
            !fs.existsSync(sample.output)||approval.digest!==createHash('sha256').update(await fsp.readFile(sample.output)).digest('hex'))continue;
          label=approval.repairLabel;
        }
        await importCleanSegment({id:'finished-'+clip.id,workspaceId:job.workspaceId,
          result:{output:sample.output,sourceName:clip.name,sourceFile:clip.file,start:clip.start,end:clip.end,cloudTaskId:sample.cloudTaskId}},
          {folder:'成片处理后素材/补跑通过',stage:label.stage,label:label.action,description:label.description,tags:label.action},
          {libraryRoot:originalRoot,action:label.action,recoveredSilent:true,sourceClip:clip});
      }
    }catch(error){if(error.code!=='ENOENT')console.error('无法登记补跑样本：'+error.message);}
  }
}

async function chooseVideo() {
  if (process.platform === 'darwin') {
    const result = await run('osascript', ['-e', 'POSIX path of (choose file with prompt "选择爆款对标视频" of type {"public.movie"})']);
    return result.code === 0 ? result.stdout.trim() : '';
  }
  if (process.platform === 'win32') {
    const script = "Add-Type -AssemblyName System.Windows.Forms;$f=New-Object System.Windows.Forms.OpenFileDialog;$f.Title='选择爆款对标视频';$f.Filter='视频文件|*.mp4;*.mov;*.m4v;*.avi;*.mkv;*.webm';if($f.ShowDialog() -eq 'OK'){[Console]::OutputEncoding=[Text.Encoding]::UTF8;Write-Output $f.FileName}";
    const result = await run('powershell.exe', ['-NoProfile', '-STA', '-Command', script]);
    return result.code === 0 ? result.stdout.trim() : '';
  }
  return '';
}

function parseWhisper(data) {
  const source = data.transcription || data.segments || [];
  return source.map(item => ({
    start: Number(item.offsets?.from ?? item.start ?? 0) / (item.offsets ? 1000 : 1),
    end: Number(item.offsets?.to ?? item.end ?? 0) / (item.offsets ? 1000 : 1),
    text: String(item.text || '').trim()
  })).filter(item => item.text);
}

const wholeTakes=require('./whole-takes');
const wholeLibrary=require('./whole-library');
const creatorScans=new Map();
async function takeSpeech(file,music){
  if(!fs.existsSync(WHISPER_BIN)||!fs.existsSync(WHISPER_MODEL))return null;
  const dir=await fsp.mkdtemp(path.join(os.tmpdir(),'shotflow-creator-audio-'));
  try{
    const wav=path.join(dir,'voice.wav'),prefix=path.join(dir,'speech');
    const extract=await run(FFMPEG,['-v','error','-i',file,'-map','0:a:0','-ac','1','-ar','16000',wav]);
    if(extract.code!==0)return null;
    const result=await run(WHISPER_BIN,['-m',WHISPER_MODEL,'-f',wav,'-l','zh',
      ...(music?[]:['--prompt','以下是简体中文电商视频口播字幕：']),'-t','2','-oj','-of',prefix]);
    if(result.code!==0)return null;
    const transcription=JSON.parse(await fsp.readFile(prefix+'.json','utf8'));
    if(!Array.isArray(transcription.transcription||transcription.segments))return null;
    return parseWhisper(transcription);
  }finally{await fsp.rm(dir,{recursive:true,force:true})}
}
async function indexWholeFile({id,file,group,stat,cache,record,music,kol}){
  const meta=await probe(file),duration=meta.videoDuration||meta.duration;
  const asset={id,name:path.basename(file),path:file,group,duration,enabled:true,creatorAudio:true};
  if(!meta.width||!duration)return null;
  if((kol||music)&&Math.round(duration*30)<90)asset.indexError='不足 3 秒';
  else if(!meta.hasAudio||duration<1||!meta.audioDuration||Math.abs(meta.audioDuration-duration)>.075)
    asset.indexError='缺少完整音画';
  if(!asset.indexError){
    // A previous ASR pass is still evidence, even if lyrics prevented eligibility.
    if(music){
      const old=createHash('sha256').update(JSON.stringify([id,stat.size,stat.mtimeMs,'bgm-single-1'])).digest('hex');
      const previous=await fsp.readFile(path.join(cache,old+'.json'),'utf8').then(JSON.parse).catch(()=>null);
      if(previous?.path===file&&previous.duration===duration&&Array.isArray(previous.speech))asset.speech=previous.speech;
    }
    asset.speech??=await takeSpeech(file,music);
    if(!asset.speech)return null;
    asset.transcript=asset.speech.map(s=>s.text).join('');
    if(music){
      const check=await run(FFMPEG,['-nostdin','-hide_banner','-xerror','-threads','1','-i',file,
        '-map','0:v:0','-map','0:a:0','-vf',"scale=240:-2,select='gt(scene,0.30)',showinfo",
        '-af','volumedetect','-f','null','-']);
      asset.musicCheck=wholeLibrary.musicCheck(check);
      if(asset.musicCheck.indexError)return {...asset,indexError:asset.musicCheck.indexError};
    }
    if((kol||music)&&fs.existsSync(OCR_PYTHON)){
      const result=await run(OCR_PYTHON,[path.join(ROOT,'whole_caption_hints.py'),file,...(music?['--one-take']:[])]).catch(()=>null);
      if(result?.code===0)try{const hints=JSON.parse(result.stdout);if(Array.isArray(hints))asset.hints=hints}catch{}
    }
  }
  const live=await fsp.stat(file);
  if(stat.ino!==live.ino||stat.size!==live.size||stat.mtimeMs!==live.mtimeMs)return null;
  await fsp.mkdir(cache,{recursive:true});
  const tempRecord=record+'.'+randomUUID();
  await fsp.writeFile(tempRecord,JSON.stringify(asset),{mode:0o600});
  await fsp.rename(tempRecord,record);
  return asset;
}
const compareTake=wholeLibrary.comparator(()=>createPictureReview({ffmpeg:FFMPEG,run,cacheRoot:path.join(DATA,'thumb-cache')}));
async function wholeState(context,identify=false){
  const wholeLibrary=[];
  const creatorAssets=await collectTakes(unified?{...context,localMode:true}:context,identify,wholeLibrary);
  return {creatorAssets,wholeLibrary};
}
async function creatorAssets(context,identify=false){
  return collectTakes(context,identify);
}
const indexingLibraries=new Map();
const localTakeInfo=new Map();
async function takeInfo(file,key){
  if(!localTakeInfo.has(key)){
    if(localTakeInfo.size>=512)localTakeInfo.delete(localTakeInfo.keys().next().value);
    localTakeInfo.set(key,probe(file).catch(()=>{localTakeInfo.delete(key);return {duration:0}}));
  }
  return localTakeInfo.get(key);
}
async function collectTakes(context,identify,inventory){
  if(!identify)return readTakes(context,false,inventory);
  const key=context.libraryRoot;
  indexingLibraries.set(key,(indexingLibraries.get(key)||0)+1);
  try{return await readTakes(context,true,inventory)}
  finally{
    const n=indexingLibraries.get(key)-1;
    if(n)indexingLibraries.set(key,n);else indexingLibraries.delete(key);
  }
}
async function readTakes(context,identify,inventory){
  if(!context.libraryRoot||state.clearedLibraries?.[context.workspaceId])return [];
  const priorByFile=new Map((state.assetsByWorkspace?.[context.workspaceId]||[]).map(a=>[a.path,a]));
  if((state.workspaceId||'default')===context.workspaceId)for(const a of state.assets)priorByFile.set(a.path,a);
  const assets=[];
  const root=products.categoryRoot(context.libraryRoot);
  const cache=path.join(DATA,'creator-audio-index');
  for(const {name,group} of wholeLibrary.directories(root)){
    const music=group===wholeTakes.folders.oneTake;
    const speaker=wholeTakes.kind({group})==='speaker';
    const kol=speaker||wholeTakes.kind({group})==='kol';
    const folder=path.join(root,name);
    const clips=await fsp.readFile(path.join(folder,'.出镜片段.json'),'utf8').then(JSON.parse)
      .catch(error=>{if(error.code==='ENOENT')return [];throw error;});
    const known=new Set(clips.map(c=>c.file));
    const entries=await fsp.readdir(folder,{withFileTypes:true}).catch(()=>[]);
    for(const entry of entries){
      if(entry.isFile()&&!entry.name.startsWith('.')&&/\.(mp4|mov|m4v)$/i.test(entry.name)&&!known.has(entry.name))
        clips.push({file:entry.name});
    }
    for(const clip of clips){
      if(typeof clip.file!=='string'||clip.file!==path.basename(clip.file)||!wholeLibrary.media(clip.file))continue;
      const file=path.join(folder,clip.file),stat=await fsp.lstat(file).catch(()=>null);
      if(!stat?.isFile()||exclusions.blocked(context.workspaceId,clip)||await exclusions.blockedFile(context.workspaceId,file,stat))continue;
      const id='creator-'+createHash('sha256').update(file).digest('hex').slice(0,24);
      const signature=stat.size+':'+stat.mtimeMs;
      const prior=priorByFile.get(file);
      const knownAsset=prior?.signature===signature?prior:undefined;
      const identity=(kol||music)&&stat.ino?[context.workspaceId,stat.dev,stat.ino,stat.birthtimeMs]:id;
      const key=createHash('sha256').update(JSON.stringify([identity,stat.size,stat.mtimeMs,music?'bgm-single-2':kol?'kol-zh-ocr-1':'zh-hans-v1'])).digest('hex');
      const setting=state.wholeSettings?.[context.workspaceId]?.[key];
      const record=path.join(cache,key+'.json');
      let item=await fsp.readFile(record,'utf8').then(JSON.parse).catch(()=>null);
      // New full creator takes need local speech timestamps. Never start
      // indexing while estimating or rendering, or on old partial exports.
      const scanLocal=kol&&!speaker&&(!clip.source||clip.whole===true)&&(setting?.enabled??knownAsset?.enabled)!==false;
      if(!item&&identify&&(!context.localMode||scanLocal)&&!(kol&&knownAsset&&Math.round(knownAsset.duration*30)<90)){
        if(!creatorScans.has(key)){
          const scan=indexWholeFile({id,file,group,stat,cache,record,music,kol}).finally(()=>creatorScans.delete(key));
          creatorScans.set(key,scan);
        }
        item=await creatorScans.get(key).catch(error=>{console.warn('整段识别失败',clip.file,error.message);return null});
      }
      const source=typeof clip.source==='string'&&Number.isFinite(clip.start)?
        {name:path.basename(clip.source),file:clip.source,start:clip.start,end:clip.end}:knownAsset?.source;
      const asset={...item,id,name:clip.file,path:file,group,source,signature,creatorAudio:true,
        ...(clip.whole===true&&(clip.category===wholeTakes.kind({group})||
          wholeTakes.folders[clip.category]===group)?{wholeArchive:true}:{})};
      const same=phMode.sameReference(asset,context.benchmark);
      if(context.localMode){
        const enabled=setting?.enabled??(knownAsset?.enabled!==false);
        const blocked=same?'与当前对标相同':!enabled?'已停用':music&&setting?.audioReview==='speech'?'已标为含口播':'';
        const localAsset={...knownAsset,...asset,enabled,description:setting?.description||knownAsset?.description||asset.description};
        if(inventory){
          const info=localAsset.duration?localAsset:await takeInfo(file,key);
          localAsset.duration=info.videoDuration||info.duration;
          const problem=blocked||(!localAsset.duration?'文件不可读':
            kol&&!speaker?require('./creator-narration').wholeProblem(localAsset):'');
          localAsset.wholeReady=!problem;
          if(kol||music){
            const card=wholeLibrary.classifyCard(localAsset,knownAsset,setting);
            inventory.push({id,name:clip.file,path:file,role:card.role,group,duration:localAsset.duration,enabled,
              description:card.description,wholeReady:!problem,wholeReason:problem,creatorAudio:true,signature,settingsKey:key,
              tags:kol&&!speaker&&problem?card.tags.filter(t=>t!=='整段口播'):card.tags,captions:card.captions,...(music?{audioReview:card.audioReview,canCheckMusic:true,
                musicVerified:!problem&&(setting?.audioReview==='bgm'||card.musicVerified)}:{})});
          }
        }
        if(!blocked&&(!inventory||localAsset.wholeReady))assets.push(localAsset);
        continue;
      }
      if(kol||music){
        if(!item&&!creatorScans.has(key)&&(identify||!indexingLibraries.has(context.libraryRoot)))
          asset.indexError=identify?'未能识别，请重新扫描':'待识别，请扫描素材库';
        if(!item&&(!fs.existsSync(WHISPER_BIN)||!fs.existsSync(WHISPER_MODEL)))asset.indexError='缺少本地语音识别组件';
        if(speaker)asset.folderRole=wholeTakes.folders.speaker;
        else if(kol&&!/kol/i.test(name))asset.folderRole='KOC';
        else if(kol&&!/koc/i.test(name))asset.folderRole='KOL';
        if(same)asset.duplicate={sameSource:true};
        let card=wholeLibrary.classifyCard(asset,knownAsset,setting);
        if(card.wholeReady&&context.benchmark?.path){
          try{asset.duplicate=await compareTake(card,context.benchmark)}
          catch{asset.compareError=true}
          card=wholeLibrary.classifyCard(asset,knownAsset,setting);
        }
        if(inventory){
          const {id,name,role,duration,enabled,description,wholeReason,wholeReady,duplicate,captions}=card;
          inventory.push({id,name,role,duration,enabled,description,wholeReason,wholeReady,duplicate,captions,
            path:file,creatorAudio:true,signature,settingsKey:key,group,tags:card.tags,
            ...(music?{audioReview:card.audioReview,hasWords:card.hasWords,musicVerified:card.musicVerified,
              canCheckMusic:!!(asset.musicCheck?.audible&&asset.musicCheck.singleShot&&!asset.indexError)}:{})});
        }
        if(card.wholeReady)assets.push(card);
      }else if(!same&&item?.transcript){
        asset.wholeReady=require('./creator-segments').complete(asset);
        assets.push(asset);
      }
    }
  }
  return assets;
}

function matchingStrategy(body){
  const mode=body.matchingStrategy??body.variants?.[0]?.matchingStrategy??'adaptive';
  if(!['adaptive','strict'].includes(mode))throw Error('未知画面匹配策略');
  return mode;
}

async function withProductionContext(body){
  body._context=await productionContext(body);
  return body;
}

async function productionContext(body,{estimate=false}={}) {
  // Only the requested basis travels over the wire. Frame counts come from
  // this server's current benchmark, locks, stock and local reviews.
  delete body.replacementBudget;
  if(body.repeatPolicy){
    if(!unified)throw Error('请在镜策 12 使用框架编排');
    frameRun.normalize(body);
  }
  if(body.replacementBasis!=null&&body.replacementBasis!=='replaceable')throw Error('未知替换比例口径');
  if(body.productionMode==='original')body.matchingStrategy=matchingStrategy(body);
  const context=workflowContext();
  if(body.repeatPolicy)Object.assign(context,{frameworkMode:true,repeatPolicy:body.repeatPolicy});
  if(unified&&body.repeatPolicy&&body.localMode){
    context.localMode=true;
    if(!clearedLibraryRoot()&&!libraryUnavailable())context.assets=structuredClone(state.assets.filter(a=>!wholeLibrary.managed(a,state.libraryRoot)));
  }
  const draft=state.drafts?.[scopedDraftKey('benchmark-workflow',context.workspaceId)];
  if(body.productionMode==='original'&&context.benchmark){
    context.referenceTitle=await require('./reference-title').load(DATA,context.benchmark);
    context.reviewHolds=await require('./review-holds').load(DATA);
    context.cutDecisions=await require('./cut-decisions').load(DATA);
    context.productionScenes=structuredClone(draft?.benchmarkId===context.benchmark.id&&draft.scenes?.length?draft.scenes:context.benchmark.scenes);
    context.timingReport=state.recognitionReports?.[context.workspaceId];
    context.productionScenes=require('./production-evidence').syncedScenes(context.productionScenes,context.benchmark,context.timingReport);
    if(!context.localMode&&phMode.enabled&&context.workspaceId==='遮瑕液')await require('./ph-captions').apply(context,DATA);
    const external=state.chatCutCandidates?.[context.workspaceId];
    if(external&&external.token===chatCut.taskFor(context,context.productionScenes).token)context.chatCutByScene=external.byScene;
  }
  const plans=[body.plan,...(Array.isArray(body.variants)?body.variants.map(item=>item.plan):[])];
  if(body.productionMode==='original'&&(body.originalCoverageRange||body.replacementBasis==='replaceable'||plans.some(plan=>Array.isArray(plan)&&plan.some(shot=>String(shot.assetId).startsWith('creator-'))))){
    context.creatorSegments=unified&&body.creatorSegments===true&&body.matchingStrategy==='adaptive'&&(!body.replacementPreview||body.replacementBasis==='replaceable');
    if(v9.scopeFor(body,context.workspaceId)==='all')context.assets.push(...await creatorAssets(context,!context.localMode&&context.creatorSegments));
  }
  if(body.productionMode==='original'){
    await v9.applyScope(context,body,exclusions);
    if(context.localMode){
      context.assets=context.assets.filter(a=>!phMode.sameReference(a,context.benchmark)&&(!a.workspaceId||a.workspaceId===context.workspaceId));
      context.creatorMarks=await require('./creator-marks').scan(context.benchmark,
        {root:DATA,python:OCR_PYTHON,run,cachedOnly:!fs.existsSync(OCR_PYTHON)}).catch(()=>[]);
      context.inventoryKey=await frameRun.inventoryKey(context);
      context.starAudio=await require('./star-recommendations').audio(context,FFMPEG,run);
      return context;
    }
    if(body.matchingStrategy==='adaptive'&&(unified||!body.replacementPreview))await require('./local-overlay').attach(context,DATA);
    if(phMode.isStudio(context)){
      if(body.matchingStrategy==='adaptive'&&(unified||!body.replacementPreview))await require('./ph-caption-recheck').align(context,{root:DATA,run,python:OCR_PYTHON});
      context.phSpokenEdges=require('./ph-direction').spokenEdges(state.jobs,context);
      // Exclude the benchmark and all its known derivatives before proposing shots.
      await stock.enrich(context,await phResources(true));
      context.excludedSources=context.assets.filter(a=>phMode.sameReference(a,context.benchmark)).map(a=>a.id);
      context.assets=context.assets.filter(a=>!context.excludedSources.includes(a.id));
    }
    if(context.creatorSegments&&context.benchmark){
      context.creatorMarks=await require('./creator-marks').scan(context.benchmark,
        {root:DATA,python:OCR_PYTHON,run,cachedOnly:estimate&&body.replacementBasis!=='replaceable'}).catch(()=>{
          context.creatorMarksUnavailable=true;return [];
        });
    }
    body.materialScope=context.materialScope;
    if(unified&&context.benchmark&&body.matchingStrategy==='adaptive'){
      context.acceptedPilot=outputLibrary.list(context.workspaceId).find(t=>t.benchmarkId===context.benchmark.id&&
        t.acceptedAt&&t.importedReview&&t.manifest&&fs.existsSync(t.manifest)&&require('./public/delivery').status(t)==='合格');
    }
    if(context.benchmark&&body.matchingStrategy==='adaptive'&&!body.replacementPreview){
      const disputed=unified&&phMode.isStudio(context)?new Set():undefined;
      context.previousCuts=await require('./review-recut').previousCuts(state.jobs.map(jobForReview).filter(visibleJob),context,disputed);
      context.lessonDisputes=[...disputed||[]].sort();
    }
  }
  if(context.frameworkMode&&context.benchmark)context.inventoryKey=await frameRun.inventoryKey(context);
  if(context.benchmark&&body.replacementBasis==='replaceable'&&body.productionMode==='original'&&!estimate){
    if(body.benchmarkId!==context.benchmark.id)throw Error('对标已变化，请重新预估');
    body.replacementBudget=unified?await sourceBudget(body,context,true):await resolveBudget(body,context);
    if(context.frameworkMode)frameRun.bind(body,context,body.enforcePlan===true);
  }
  return context;
}

function savedBenchmark(workspace) {
  const benchmark=(state.workspaceId||'default')===workspace?state.benchmark:state.benchmarksByWorkspace?.[workspace];
  if(!benchmark)return null;
  const report=recognitionService.last(workspace);
  const draft=state.drafts[scopedDraftKey('benchmark-workflow',workspace)];
  return {benchmark,report:report?.benchmarkId===benchmark.id?report:null,draft:draft?.benchmarkId===benchmark.id?draft:null};
}

function storeBenchmark(workspace,analysis,report,restoredDraft) {
  const previous=savedBenchmark(workspace);
  const fingerprint=previous?.benchmark.sourceFingerprint||previous?.report?.sourceFingerprint;
  state.savedBenchmarks ||= {};
  state.savedBenchmarks[workspace] ||= {};
  if(fingerprint&&previous.benchmark.id!==analysis.id)state.savedBenchmarks[workspace][fingerprint]=previous;
  delete state.savedBenchmarks[workspace][analysis.sourceFingerprint];
  if((state.workspaceId||'default')===workspace)state.benchmark=analysis;
  state.benchmarksByWorkspace ||= {};
  state.benchmarksByWorkspace[workspace]=analysis;
  state.recognitionReports ||= {};
  if(report)state.recognitionReports[workspace]=report;
  else delete state.recognitionReports[workspace];
  const key=scopedDraftKey('benchmark-workflow',workspace);
  if(restoredDraft)state.drafts[key]=exclusions.cleanDraft(workspace,{...restoredDraft,benchmarkPath:analysis.path});
  else if(previous?.benchmark.id!==analysis.id)delete state.drafts[key];
}

async function analyzeBenchmark(file,context=workflowContext()) {
  const started=Date.now();
  const target = path.resolve(String(file || ''));
  if (!fs.existsSync(target) || !VIDEO_EXTS.has(path.extname(target).toLowerCase())) throw new Error('请选择有效的对标视频');
  const workspace=context.workspaceId;
  if(await exclusions.blockedFile(workspace,target))throw Error('该视频已禁用，不能作为对标');
  const sourceFingerprint=await createRecognitionService.fingerprint(target);
  const info=await fsp.stat(target),fileStamp=info.size+':'+info.mtimeMs;
  const current=savedBenchmark(workspace);
  const currentFingerprint=current?.benchmark.sourceFingerprint||current?.report?.sourceFingerprint;
  const saved=sourceFingerprint===currentFingerprint?current:state.savedBenchmarks?.[workspace]?.[sourceFingerprint];
  if(saved && (saved.benchmark?.segments?.length || !fs.existsSync(WHISPER_BIN) || !fs.existsSync(WHISPER_MODEL))){
    const analysis={...saved.benchmark,path:target,name:path.basename(target),sourceFingerprint,fileStamp};
    storeBenchmark(workspace,analysis,saved.report,saved.draft);
    await updateSavedContinuity(analysis,workspace).catch(()=>{});
    await saveState();
    return {analysis,restored:true,elapsedMs:Date.now()-started};
  }
  const id = `${Date.now()}-${randomUUID().slice(0,6)}`; const dir = path.join(BENCHMARKS, id); await fsp.mkdir(dir,{recursive:true});
  const media = await probe(target); const wav = path.join(dir,'speech-input.wav');
  if(!media.width||!media.height||!media.duration)throw Error('无法读取有效的视频画面');
  async function localSpeech(){
    if(!media.hasAudio||!fs.existsSync(WHISPER_BIN)||!fs.existsSync(WHISPER_MODEL))return [];
    const audio=await run(FFMPEG,['-y','-i',target,'-vn','-ac','1','-ar','16000',wav]);
    if(audio.code!==0)throw Error('无法提取对标视频声音');
    const prefix='whisper-result';
    const terms=recognitionEngine.parseGlossary(state.glossaries?.[context.workspaceId]||'').terms.join('、').slice(0,500);
    const speech=await run(WHISPER_BIN,['-m',WHISPER_MODEL,'-f',path.basename(wav),'-l','zh','--prompt','简体中文电商口播。产品术语：'+terms,'-t','2','-oj','-of',prefix],{cwd:dir});
    if(speech.code!==0)throw Error('对标口播识别失败，'+speech.stderr.slice(-140));
    return parseWhisper(JSON.parse(await fsp.readFile(path.join(dir,prefix+'.json'),'utf8'))).filter(s=>wholeTakes.spoken(s.text));
  }
  const [segments,r]=await Promise.all([localSpeech(),run(FFMPEG,['-threads','3','-filter_threads','2','-i',target,'-vf',"scale=320:-2,select='gt(scene,0.30)',showinfo",'-an','-f','null','-'])]);
  const transcript=segments.map(item=>item.text).join('');
  if(r.code!==0)throw Error('无法检测对标视频的画面切点');
  const cuts = [...r.stderr.matchAll(/pts_time:([0-9.]+)/g)].map(m=>Number(m[1])).filter(Number.isFinite);
  const boundaries = [0,...cuts,media.duration].sort((a,b)=>a-b); const shotDurations=[];
  for(let i=1;i<boundaries.length;i++){const d=boundaries[i]-boundaries[i-1];if(d>.15)shotDurations.push(d)}
  const avgShot = shotDurations.length ? shotDurations.reduce((a,b)=>a+b,0)/shotDurations.length : Math.max(1,media.duration/Math.max(1,segments.length));
  const firstEight = segments.filter(x=>x.start<8).map(x=>{const span=Math.max(.1,x.end-x.start);const ratio=Math.max(0,Math.min(1,(8-x.start)/span));return ratio>=.99?x.text:[...x.text].slice(0,Math.max(1,Math.round([...x.text].length*ratio))).join('')}).join('');
  const analysis={id,path:target,name:path.basename(target),duration:media.duration,width:media.width,height:media.height,segments,transcript,referenceText:firstEight,sceneCuts:cuts.length,avgShot:Number(avgShot.toFixed(2)),speechRate:Number((transcript.replace(/\s/g,'').length/Math.max(1,media.duration)).toFixed(2)),createdAt:new Date().toISOString()};
  analysis.fileStamp=fileStamp;
  analysis.cutTimes=cuts;
  analysis.sourceFingerprint=sourceFingerprint;
  analysis.scenes=storyboardEngine.storyboard(analysis);
  if (!analysis.scenes.length) throw new Error('未读到有效的视频帧，请检查文件是否完整');
  const [subtitles,continuity]=await Promise.allSettled([
    segments.length?recognitionService.review(analysis,context.workspaceId,{
      ...recognitionService.settings(context.workspaceId),persistReport:false,cacheOnly:unified
    },async()=>{}):Promise.resolve(null),
    unified?Promise.resolve([]):checkContinuity(analysis,analysis.scenes)
  ]);
  analysis.preparation={localCutsOnly:unified,continuity:unified?'manual':continuity.status,
    continuityVersion:!unified&&continuity.status==='fulfilled'?CONTINUITY_VERSION:undefined};
  let appliedReport;
  if(!segments.length){analysis.preparation.subtitles='visual'}
  else if(subtitles.status==='fulfilled'&&!subtitles.value){analysis.preparation.subtitles='audio'}
  else if(subtitles.status==='fulfilled'){
    const report=subtitles.value;
    const synchronized=syncScenes(analysis.scenes,report.units,{useAudioAnchors:!report.fromLibrary});
    analysis.scenes=synchronized.scenes;
    analysis.preparation.subtitles=report.warning?'audio':'ready';
    appliedReport={...report,automatic:true,applied:true,matched:synchronized.matched};
  }else{
    analysis.preparation.subtitles='failed';
    analysis.preparation.subtitleError=subtitles.reason.message;
  }
  const grouping=applyContinuity(analysis.scenes,continuity.status==='fulfilled'?continuity.value:[]);
  analysis.scenes=grouping.scenes;
  analysis.preparation.pending=grouping.pending;
  analysis.preparation.analysisMs=Date.now()-started;
  storeBenchmark(workspace,analysis,appliedReport);
  await saveState(); return {analysis};
}

async function saveState() {
  state.updatedAt = new Date().toISOString();
  const snapshot = JSON.stringify(state, null, 2);
  stateWrite = stateWrite.catch(()=>{}).then(async()=>{
    const temp = `${STATE_FILE}.${randomUUID()}.tmp`;
    await fsp.writeFile(temp, snapshot, { encoding:'utf8', mode:0o600 });
    await fsp.rename(temp, STATE_FILE);
  });
  await stateWrite;
}

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    // JSON chunks can split a Chinese character across two buffers.
    req.setEncoding('utf8');
    let overflow = false;
    req.on('data', chunk => {
      if(overflow)return;
      raw+=chunk;
      if(raw.length>10*1024*1024){
        overflow=true;raw='';
        const message=req.url.startsWith('/api/draft?key=benchmark-workflow')
          ?'分镜草稿过大，未能保存。请刷新镜策后重新匹配，无需压缩原片'
          :'请求内容过大';
        reject(new Error(message));
      }
    });
    req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { reject(new Error('请求格式不正确')); } });
    req.on('error', reject);
  });
}

function draftKey(value) {
  const key = String(value || '');
  if (!['benchmark-workflow', 'content-review'].includes(key) && !/^content-review-[a-zA-Z0-9_-]{1,100}$/.test(key)) throw new Error('草稿类型不正确');
  return key;
}

function workspaceId(value) {
  const id = String(value || 'default').trim();
  if (!/^[\w\-\u4e00-\u9fff]{1,80}$/u.test(id) || id === '.' || id === '..') throw new Error('产品工作区编号不正确');
  return id;
}

function scopedDraftKey(key, id) {
  return `${draftKey(key)}:${workspaceId(id || state.workspaceId || 'default')}`;
}

async function workspaceName(root,id) {
  try {
    const meta=JSON.parse(await fsp.readFile(path.join(root,'工作区.json'),'utf8'));
    return String(meta.name||meta.title||id);
  }catch{return id==='default'?'默认产品':id}
}

async function listWorkspaces() {
  const entries=await fsp.readdir(V3_WORKSPACES_ROOT,{withFileTypes:true});
  const products=await Promise.all(entries.filter(entry=>entry.isDirectory()&&/^[\w\-\u4e00-\u9fff]{1,80}$/u.test(entry.name))
    .map(async entry=>({id:entry.name,name:await workspaceName(path.join(V3_WORKSPACES_ROOT,entry.name),entry.name)})));
  return products.sort((a,b)=>Number(b.id==='default')-Number(a.id==='default')||a.name.localeCompare(b.name,'zh-CN'));
}

async function useWorkspace(value) {
  const id=workspaceId(value);
  const root=path.resolve(V3_WORKSPACES_ROOT,id);
  // Only provision the standalone workspace when it is explicitly opened.
  if(id==='default'&&!fs.existsSync(root))await fsp.mkdir(root,{recursive:true});
  if(!(await fsp.stat(root).catch(()=>null))?.isDirectory())throw Error('产品工作区不存在，请先在主工作台创建产品');
  const name=await workspaceName(root,id);
  const boundRoot=state.librariesByWorkspace[id]||state.clearedLibraries?.[id];
  const libraryRoot=boundRoot||path.join(root,'素材库');
  if(!boundRoot)await fsp.mkdir(libraryRoot,{recursive:true});
  const from=state.workspaceId||'default';
  const knownAssets=id===from?state.assets:state.assetsByWorkspace?.[id]||[];
  const available=(await fsp.stat(libraryRoot).catch(()=>null))?.isDirectory();
  const assets=available&&!state.clearedLibraries?.[id]?await readLibraryAssets(libraryRoot,knownAssets,id):knownAssets;
  state.benchmarksByWorkspace ||= {};
  state.benchmarksByWorkspace[from]=state.benchmark;
  state.assetsByWorkspace ||= {};
  state.assetsByWorkspace[from]=state.assets;
  state.assetsByWorkspace[id]=assets;
  state.workspaceId=id;
  state.workspaceName=name;
  state.benchmark=state.benchmarksByWorkspace[id]||null;
  state.assets=assets;
  state.libraryRoot=libraryRoot;
  await updateSavedContinuity(state.benchmark,id).catch(()=>{});
  await saveState();
  return {id,name,root,libraryRoot,assets:activeLibraryAssets()};
}

function currentWorkspaceItems(items) {
  const id = state.workspaceId || 'default';
  return (Array.isArray(items) ? items : []).filter(item => (item.workspaceId || 'default') === id);
}

async function saveDraft(key, draft) {
  state.drafts = state.drafts || {};
  const incoming = draft && typeof draft === 'object' ? {...draft} : {};
  if(key.startsWith('benchmark-workflow:')&&incoming.benchmarkId){
    const current=savedBenchmark(key.slice('benchmark-workflow:'.length));
    if(current&&current.benchmark.id!==incoming.benchmarkId)throw Error('对标已切换，请刷新后继续编辑');
  }
  const previous = state.drafts[key];
  if (previous?.benchmarkId && previous.benchmarkId===incoming.benchmarkId &&
      Array.isArray(previous.scenes) && Array.isArray(incoming.scenes)) {
    // A tab which predates the group editor can still save on page exit.
    const staleGrouping=previous.continuityVersion>Number(incoming.continuityVersion||0);
    if(staleGrouping&&previous.scenes.some(scene=>scene.contentJoinSource==='visual'&&
      /-cut-\d+$/.test(scene.id)&&!incoming.scenes.some(candidate=>candidate.id===scene.id)))
      throw Error('内容段落已更新，请刷新后继续编辑');
    if(staleGrouping)incoming.continuityVersion=previous.continuityVersion;
    const savedScenes = new Map(previous.scenes.map(scene=>[scene.id,scene]));
    incoming.scenes = incoming.scenes.map(scene=>{
      const saved = savedScenes.get(scene.id);
      if (!saved || saved.start!==scene.start || saved.end!==scene.end) return scene;
      if(staleGrouping&&scene.contentJoinSource!=='manual'){
        scene={...scene,contentJoin:saved.contentJoin,contentJoinSource:saved.contentJoinSource,
          continuityCheck:saved.continuityCheck};
      }
      if(saved.contentJoinSource==='visual'&&scene.contentJoinSource===undefined){
        scene={...scene,contentJoin:saved.contentJoin,contentJoinSource:saved.contentJoinSource,contentLabel:saved.contentLabel};
      }
      const grouping = Object.fromEntries(['contentJoin','contentJoinSource','contentLabel','continuity','continuityCheck','retainOriginal']
        .filter(field=>saved[field]!==undefined && scene[field]===undefined).map(field=>[field,saved[field]]));
      return {...scene,...grouping};
    });
  }
  if(key.startsWith('benchmark-workflow:'))exclusions.cleanDraft(key.slice('benchmark-workflow:'.length),incoming);
  state.drafts[key] = { ...incoming, savedAt: new Date().toISOString() };
  if(Array.isArray(incoming.scenes)){
    for(const variant of [...(Array.isArray(incoming.variants)?incoming.variants:[]),...(incoming.modePlans?.original?.variants||[])])
      if(variant.productionMode==='original')reconcileOriginalPlan(variant.plan,incoming.scenes);
    if(incoming.variants?.[incoming.activeVariant]?.productionMode==='original')reconcileOriginalPlan(incoming.plan,incoming.scenes);
  }
  await saveState();
  return state.drafts[key];
}

async function updateJob(job, patch = {}) {
  Object.assign(job, patch, { updatedAt: new Date().toISOString() });
  if(job.status==='running'&&!patch.status){
    const dir=path.join(DATA,'progress');
    await fsp.mkdir(dir,{recursive:true});
    await fsp.writeFile(path.join(dir,job.id+'.json'),JSON.stringify({id:job.id,progress:job.progress,message:job.message,updatedAt:job.updatedAt}),{mode:0o600});
  }else{
    await saveState();
    await fsp.rm(path.join(DATA,'progress',job.id+'.json'),{force:true}).catch(()=>{});
  }
  return job;
}

async function createBackgroundJob(type, runner, details = {}) {
  const job = { ...details, id: `${Date.now()}-${randomUUID().slice(0,8)}`, workspaceId: state.workspaceId || 'default', type, status: 'queued', progress: 0, message: '已进入后台任务队列', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), result: null, error: '' };
  state.jobs = Array.isArray(state.jobs) ? state.jobs : [];
  const recent=new Set(state.jobs.filter(item=>item.type!=='mediakit-erase').slice(0,39));
  const pinned=new Set();
  for(const j of state.jobs){
    if(['queued','running'].includes(j.status))recent.add(j);
    if(j.recipe&&j.status==='completed'&&!pinned.has('render:'+j.workspaceId)){
      recent.add(j);pinned.add('render:'+j.workspaceId);
    }
    if(j.type==='finished-materials-analysis'&&j.status==='completed'&&!pinned.has(j.workspaceId)){
      recent.add(j);pinned.add(j.workspaceId);
    }
  }
  state.jobs=[job,...state.jobs.filter(item=>item.type==='mediakit-erase'||recent.has(item))];
  await saveState();
  const execute = async () => {
    try {
      await updateJob(job, { status: 'running', progress: 2, message: '后台任务正在运行' });
      const result = await runner(async (progress, message, partial) => updateJob(job, {
        progress:Math.max(2,type==='render-batch'?job.progress:0,Math.min(99,Number(progress)||2)),message:String(message||'处理中'),
        ...(partial===undefined?{}:{result:partial})
      }));
      if(type==='render-batch'){
        estimates.clear();
        const indexed=[...result.replenishment?.importedIds||[],...(result.stats?.libraryIndex?.saved||[]).map(a=>a.id)];
        if(job.recipe&&job.workspaceId===(state.workspaceId||'default')&&indexed.length){
          const {inventory,supplyInventory}=require('./output-library');
          const ctx=workflowContext(),seen=inventory(ctx),supply=supplyInventory(ctx);
          for(const id of indexed)if(seen[id]){
            job.recipe.inventory[id]=seen[id];
            if(job.recipe.supplyInventory&&supply[id])job.recipe.supplyInventory[id]=supply[id];
          }
        }
        const ready=[...result.tasks||[],...result.previews||[]];
        await outputLibrary.save(ready.map(t=>({...t,batchId:job.parentBatch||job.id,benchmarkName:job.benchmarkName})));
        if(job.continuedFrom&&ready.some(t=>t.replacementCoverage?.actualPercent>0)){
          const prior=state.jobs.find(j=>j.id===job.continuedFrom&&j.workspaceId===job.workspaceId);
          const empty=(prior?.result?.previews||[]).filter(t=>t.diagnosticPreview&&t.replacementCoverage?.actualPercent===0);
          await outputLibrary.save(empty.map(t=>({...t,supersededBy:ready[0].id})));
        }
      }
      await updateJob(job, { status: 'completed', progress: 100, message: result?.stats?.pipeline?.paused||
        (type==='render-batch'&&!result?.tasks?.length&&result?.stats?.stopReason)||'任务已完成', result, finishedAt: new Date().toISOString() });
      const emptyImport=type==='finished-materials-import'&&result.saved?.length===0||
        type==='library-vision'&&!result.saved?.some(a=>a.segments>0);
      if(!unified&&!emptyImport&&!job.missingOnly&&(!phMode.enabled||job.recipe?.phAutoIntake||state.jobs.find(x=>x.type==='render-batch'&&x.workspaceId===job.workspaceId)?.recipe?.phAutoIntake)&&(job.recipe||['finished-materials-import','finished-materials-archive','library-vision'].includes(type))&&job.workspaceId===(state.workspaceId||'default')){
        productionService.resume(null,true).catch(e=>console.warn('自动续做暂停',e.message));
      }
    } catch (error) {
      await updateJob(job, { status: 'failed', message: '任务失败', error: error.message || String(error), finishedAt: new Date().toISOString() });
    }
  };
  if(type==='mediakit-erase'||type==='finished-materials-import')mediaKitTail=mediaKitTail.catch(()=>{}).then(execute);
  else if(type==='library-vision'||type==='whole-vision')visionTail=visionTail.catch(()=>{}).then(execute);
  else if(type==='storyboard-ai')aiTail=aiTail.catch(()=>{}).then(execute);
  else if(type==='recognition')recognitionTail=recognitionTail.catch(()=>{}).then(execute);
  else jobTail = jobTail.catch(()=>{}).then(execute);
  return job;
}

async function readLocalKey(file) {
  return (await fsp.readFile(file,'utf8').catch(error=>{
    if(error.code==='ENOENT')return '';
    throw error;
  })).trim();
}

async function saveLocalKey(file,key) {
  const temp=file+'.'+randomUUID();
  await fsp.writeFile(temp,key+'\n',{mode:0o600,flag:'wx'});
  try {await fsp.rename(temp,file)}
  catch(error){await fsp.rm(temp,{force:true});throw error}
}

async function mediaKitKey() {
  return process.env.VOLCENGINE_MEDIAKIT_API_KEY?.trim() || await readLocalKey(MEDIAKIT_KEY_FILE);
}

async function arkKey() {
  return await readLocalKey(ARK_KEY_FILE) || process.env.ARK_API_KEY?.trim() || '';
}

async function arkSettings() {
  const saved=JSON.parse(await readLocalKey(ARK_ENDPOINT_FILE)||'{}');
  const endpointId=saved.id||'';
  const endpointActive=Boolean(endpointId&&saved.active===true);
  return {endpointId,endpointActive,model:endpointActive?endpointId:libraryVision.MODEL,
    models:endpointActive?[{id:endpointId,name:'方舟接入点 · '+endpointId}]:arkStoryboard.models};
}

const materialGroups={hook:'01_开头',pain:'02_痛点',product:'03_产品',usage:'04_使用',proof:'05_效果',cta:'06_结尾',general:'未分类'};

async function materialFolders(root) {
  const folders=new Set(Object.values(materialGroups));
  async function walk(relative){
    for(const entry of await fsp.readdir(path.join(root,relative),{withFileTypes:true})){
      if(!entry.isDirectory()||entry.name.startsWith('.'))continue;
      const child=path.join(relative,entry.name);
      folders.add(child.split(path.sep).join('/'));
      await walk(child);
    }
  }
  await walk('');
  return [...folders].sort((a,b)=>a.localeCompare(b,'zh-CN',{numeric:true}));
}

async function materialDestination(root,value) {
  if(typeof value!=='string'||value.length>180)throw Error('请输入有效的素材库文件夹');
  const names=value.split('/').map(part=>part.trim());
  if(names.some(part=>!part||part.startsWith('.')||/[<>:"\\|?*\x00-\x1f]/.test(part)||part.endsWith('.')))
    throw Error('请选择当前产品素材库内的文件夹');
  let folder=path.resolve(root);
  for(const name of names){
    folder=path.join(folder,name);
    await fsp.mkdir(folder).catch(error=>{if(error.code!=='EEXIST')throw error});
    const info=await fsp.lstat(folder);
    if(!info.isDirectory()||info.isSymbolicLink())throw Error('请选择素材库内的实际文件夹');
  }
  return {folder,group:names.join('/')};
}

async function selectedMaterialDestination(root,body,workspace) {
  if(body.folderChoice===undefined)return materialDestination(root,body.folder??materialGroups[body.stage]);
  const choice=folderChoices.get(body.folderChoice);
  if(!choice||choice.workspace!==workspace||choice.expires<=Date.now())throw Error('文件夹选择已失效，请重新选择');
  const folder=choice.folder;
  if(!(await fsp.stat(folder)).isDirectory())throw Error('所选文件夹不可用，请重新选择');
  const relative=path.relative(root,folder);
  return {folder,group:relative&&!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative)?relative:path.basename(folder)||folder,
    registeredFolder:folder};
}

async function finishedMaterialFrame(file,time){
  const result=await run(FFMPEG,['-v','error','-threads','1','-ss',time.toFixed(4),'-i',file,
    '-frames:v','1','-vf','scale=360:-2','-threads','1','-c:v','mjpeg','-f','image2pipe','pipe:1'],{binary:true});
  if(result.code!==0||!result.stdout.length)throw Error('无法读取成片画面');
  return result.stdout;
}

async function cachedFinishedRepair(directory){
  const result=await fsp.readFile(path.join(directory,'火山结果.json'),'utf8').then(JSON.parse)
    .catch(error=>{if(error.code!=='ENOENT')throw error;});
  if(result&&[result.original,result.output].every(file=>typeof file==='string'&&
    path.dirname(file)===directory&&fs.existsSync(file)))return result;
}

// Older subtitle detections used different region hashes. A stored clip may be
// audited again under today's box; its old approval marker is never inherited.
async function olderRepair(directory,exclude){
  const entries=await fsp.readdir(directory,{withFileTypes:true}).catch(()=>[]);
  for(const entry of entries){
    if(!entry.isDirectory()||!(/^[a-f0-9]{16}$/.test(entry.name)))continue;
    const folder=path.join(directory,entry.name);
    if(folder===exclude)continue;
    const cached=await cachedFinishedRepair(folder);
    if(cached)return cached;
  }
}
async function findFinishedCuts(clip){
  const length=clip.end-clip.start;
  const result=await run(FFMPEG,['-hide_banner','-threads','1','-filter_threads','1',
    '-ss',String(clip.start),'-t',String(length),'-i',clip.file,
    '-vf',"scale=320:-2,select='gt(scene,0.24)',showinfo",'-an','-f','null','-']);
  if(result.code!==0)throw Error('无法检查片段内部切点');
  return [...result.stderr.matchAll(/pts_time:([0-9.]+)/g)].map(match=>Number(match[1]))
    .filter(time=>time>.10&&time<length-.10);
}

async function intakeAudioHash(file){
  const stat=await fsp.stat(file);
  const key=JSON.stringify([file,stat.size,stat.mtimeMs]);
  if(!intakeAudioHashes.has(key)){
    if(intakeAudioHashes.size>=24)intakeAudioHashes.delete(intakeAudioHashes.keys().next().value);
    intakeAudioHashes.set(key,run(FFMPEG,['-nostdin','-v','error','-i',file,'-map','0:a:0','-c:a','copy',
      '-f','hash','-hash','sha256','pipe:1']).then(result=>result.code===0&&result.stdout.trim()||null));
  }
  return intakeAudioHashes.get(key);
}

async function finishedIntakeReference(context){
  const {benchmark,workspaceId}=context;
  if(!benchmark)return {};
  const batches=state.jobs.filter(job=>job.workspaceId===workspaceId&&job.type==='render-batch'&&job.status==='completed'&&visibleJob(job));
  const tasks=batches.flatMap(({result})=>[...result?.tasks||[],...result?.previews||[]]
    .map(task=>({...task,requestedCount:result.requestedCount})));
  const byCoverage=(a,b)=>(b.visualChange?.replacedPercent||0)-(a.visualChange?.replacedPercent||0);
  const pictureVersion=task=>task.replacementCoverage?.pictureReviewVersion||Number(task.replacementCoverage?.missingSeconds!=null);
  const checked=tasks.filter(task=>task.benchmarkId===benchmark.id&&Array.isArray(task.checkedGaps)).sort((a,b)=>
    pictureVersion(b)-pictureVersion(a)||byCoverage(a,b))[0];
  if(checked)return checked;
  // Older exports lacked a benchmark ID. Reuse their timeline only when the
  // original audio payload and video duration match the current source.
  const legacy=[...new Map([...tasks,...state.tasks].filter(task=>visibleTask(task)&&task.workspaceId===workspaceId&&
    !task.benchmarkId&&task.productionMode==='original'&&Math.abs(task.duration-benchmark.duration)<.012&&
    task.manifest&&task.audit&&task.output).map(task=>[task.output,task])).values()].sort(byCoverage);
  if(!legacy.length)return {};
  const hash=await intakeAudioHash(benchmark.path).catch(()=>null);
  if(!hash)return {};
  for(const task of legacy.slice(0,5)){
    try{
      const [record,audit,outputHash]=await Promise.all([task.manifest,task.audit]
        .map(file=>fsp.readFile(file,'utf8').then(JSON.parse)).concat(intakeAudioHash(task.output)));
      if(!record.originalAudio||!audit.audio_payload_unchanged||!audit.cadence_ok||
        audit.suspect_frames?.length||!Array.isArray(record.timeline)||hash!==outputHash)continue;
      return {...task,checkedGaps:record.timeline.filter(part=>!part.sourceId).map(part=>({
        start:part.start,end:part.end,reason:part.fallback||'暂无通过复核的替换素材',
      }))};
    }catch{continue;}
  }
  return {};
}

function prioritizeFinishedClips(clips,context,reference){
  const draft=state.drafts?.[scopedDraftKey('benchmark-workflow',context.workspaceId)];
  const useDraft=context.benchmark&&draft?.benchmarkId===context.benchmark.id;
  return finishedMaterials.prioritizeClips(clips,{scenes:(useDraft?draft.scenes:context.benchmark?.scenes)||[],
    plan:useDraft?draft.plan||[]:[],gaps:reference.checkedGaps,readyIds:reference.readyIds,
    requestedCount:reference.localRecovery?reference.requestedCount:
      Math.max(3,Number(reference.requestedCount)||0,Number(draft?.variantCount)||0),
    benchmark:context.benchmark,focusActions:context.workspaceName==='遮瑕液'});
}

async function copySilentMaterial(source,target,{replace=false}={}){
  const temporary=path.join(path.dirname(target),'.'+randomUUID()+'.mp4');
  try{
    const result=await run(FFMPEG,['-nostdin','-v','error','-i',source,'-map','0:v:0','-c:v','copy','-an','-movflags','+faststart',temporary]);
    if(result.code!==0)throw Error('无法去除素材音轨');
    const [meta,before,after]=await Promise.all([probe(temporary),readVideoTimeline(source),readVideoTimeline(temporary)]);
    if(!meta.width||meta.hasAudio||!before.length||before.length!==after.length||
      before.some((time,index)=>!Number.isFinite(time)||!Number.isFinite(after[index])||Math.abs((time-before[0])-(after[index]-after[0]))>.002)){
      throw Error('无声素材未通过画面帧数或时间戳检查');
    }
    if(replace)await fsp.rename(temporary,target);
    else await fsp.copyFile(temporary,target,fs.constants.COPYFILE_EXCL);
    return meta;
  }finally{await fsp.rm(temporary,{force:true});}
}

async function muteExistingProcessedAssets(){
  let changed=false;
  const collections=[state.assets,...Object.values(state.assetsByWorkspace||{})];
  const updated=new Map();
  for(const asset of collections.flat()){
    if(asset.silent===true||asset.offline||!asset.path||
      !(asset.id?.startsWith('mediakit-')||asset.path.includes(path.join('成片处理后素材','火山去字幕')+path.sep)))continue;
    if(updated.has(asset.path)){
      Object.assign(asset,updated.get(asset.path));
      changed=true;
      continue;
    }
    try{
      let stat=await fsp.stat(asset.path);
      if(asset.signature!==`${stat.size}:${stat.mtimeMs}`)continue;
      let meta=await probe(asset.path);
      if(!meta.width)continue;
      if(meta.hasAudio){
        const backupDir=path.join(OUTPUTS,'.processed-audio-originals');
        await fsp.mkdir(backupDir,{recursive:true});
        const version=createHash('sha256').update(JSON.stringify([asset.path,asset.signature])).digest('hex');
        await fsp.copyFile(asset.path,path.join(backupDir,version+'.mp4'),fs.constants.COPYFILE_EXCL)
          .catch(error=>{if(error.code!=='EEXIST')throw error;});
        meta=await copySilentMaterial(asset.path,asset.path,{replace:true});
        stat=await fsp.stat(asset.path);
      }
      const patch={silent:true,signature:`${stat.size}:${stat.mtimeMs}`,duration:meta.duration,
        usableEnd:Math.min(asset.usableEnd||meta.duration,meta.duration)};
      updated.set(asset.path,patch);
      Object.assign(asset,patch);
      changed=true;
    }catch(error){console.error('处理素材音轨失败：'+path.basename(asset.path)+' · '+error.message);}
  }
  return changed;
}

async function registerRecoveredSilentFile(source,target){
  const meta=await probe(source);
  if(!meta.width||meta.hasAudio||!meta.duration)throw Error('补跑结果未通过无声音轨检查');
  await fsp.copyFile(source,target,fs.constants.COPYFILE_EXCL).catch(async error=>{
    if(error.code!=='EEXIST')throw error;
    const fingerprint=async file=>createHash('sha256').update(await fsp.readFile(file)).digest('hex');
    if(await fingerprint(target)!==await fingerprint(source))throw Error('素材库已有其他同名文件');
  });
  return meta;
}

async function importCleanSegment(job, body, reviewed) {
  const assetId='mediakit-'+job.id;
  if(exclusions.blocked(job.workspaceId,{...job.result,id:assetId})||
     (job.result.output&&await exclusions.blockedFile(job.workspaceId,job.result.output)))throw Error('来源已禁用，无法入库');
  const workspace=job.workspaceId;
  const existing=(state.assetsByWorkspace?.[workspace]||state.assets).find(asset=>asset.id===assetId);
  if(existing?.reviewHold)throw Error('该结果已被复核拦截，不能直接恢复入库');
  if(existing)return existing;
  if(importInProgress.has(assetId))throw Error('片段正在入库，请稍候');
  const result=job.result;
  const libraryRoot=reviewed?.libraryRoot||state.libraryRoot;
  if(!libraryRoot)throw Error('请先打开当前产品的素材库');
  if(!Object.hasOwn(materialGroups,body.stage))throw Error('请选择素材主分类');
  const label=String(body.label||result.label||'去字幕片段').trim().slice(0,60);
  const description=String(body.description||label).trim().slice(0,500);
  const tags=[...new Set([body.stage,...String(body.tags||'').split(/[,，、\s]+/).filter(Boolean).slice(0,15).map(tag=>tag.slice(0,30))])];
  const name=(label.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_')||'素材')+'-'+job.id+'.mp4';
  importInProgress.add(assetId);
  try {
    const {folder,group,registeredFolder}=await selectedMaterialDestination(libraryRoot,body,workspace);
    const file=path.join(folder,name);
    const meta=reviewed?.recoveredSilent
      ?await registerRecoveredSilentFile(result.output,file)
      :await copySilentMaterial(result.output,file).catch(error=>{
        if(error.code==='EEXIST')throw Error('目标文件夹已有同名素材，请选择其他文件夹');
        throw error;
      });
    const stat=await fsp.stat(file);
    const asset={id:assetId,name,path:file,group,registeredFolder,duration:meta.duration,width:meta.width,height:meta.height,
      quality:meta.width>=1080?90:meta.width>=720?78:60,enabled:true,used:0,silent:true,
      tags,manualTags:tags,description,usableStart:0,usableEnd:meta.duration,
      segments:[reviewed?.sourceClip?finishedMaterials.reviewedSegment(reviewed.sourceClip,
        {action:reviewed.action,stage:body.stage,description},meta.videoDuration||meta.duration):
        {start:0,end:meta.videoDuration||meta.duration,description,...(reviewed?{action:reviewed.action,actions:reviewed.actions,stage:body.stage,overlay:false}:{})}],signature:`${stat.size}:${stat.mtimeMs}`,
      source:{benchmarkId:result.benchmarkId,name:result.sourceName,file:result.sourceFile,start:result.start,end:result.end,
        cloudTaskId:result.cloudTaskId,parentId:result.parentId}};
    state.assetsByWorkspace=state.assetsByWorkspace||{};
    const current=(state.workspaceId||'default')===workspace;
    const assets=[...(current?state.assets:state.assetsByWorkspace[workspace]||[]).filter(item=>item.path!==file),asset];
    state.assetsByWorkspace[workspace]=assets;
    if(current)state.assets=assets;
    await saveState();
    return asset;
  } finally { importInProgress.delete(assetId); }
}

async function moveCleanSegment(asset,body,workspace) {
  if(importInProgress.has(asset.id))throw Error('素材正在保存，请稍候');
  importInProgress.add(asset.id);
  try{
    const root=state.libraryRoot;
    const {folder:destination,group,registeredFolder}=await selectedMaterialDestination(root,body,workspace);
    const source=await fsp.realpath(asset.path);
    const rootPath=await fsp.realpath(root);
    if(!asset.registeredFolder&&!source.startsWith(rootPath+path.sep))throw Error('素材不在当前产品素材库内');
    const target=path.join(destination,asset.name);
    if(source===path.join(await fsp.realpath(destination),asset.name))return asset;
    await fsp.copyFile(source,target,fs.constants.COPYFILE_EXCL).catch(error=>{
      if(error.code==='EEXIST')throw Error('目标文件夹已有同名素材，请选择其他文件夹');
      throw error;
    });
    let stat;
    try{
      stat=await fsp.stat(target);
      await fsp.unlink(source);
    }
    catch(error){await fsp.unlink(target);throw error;}
    const updated={...asset,path:target,group,registeredFolder,offline:false,signature:`${stat.size}:${stat.mtimeMs}`};
    const replace=items=>items.map(item=>item.id===asset.id?updated:item);
    state.assetsByWorkspace=state.assetsByWorkspace||{};
    state.assetsByWorkspace[workspace]=replace(state.assetsByWorkspace[workspace]||[]);
    if((state.workspaceId||'default')===workspace)state.assets=replace(state.assets);
    try{await saveState()}
    catch(error){
      const restore=items=>items.map(item=>item.id===asset.id?asset:item);
      state.assetsByWorkspace[workspace]=restore(state.assetsByWorkspace[workspace]);
      if((state.workspaceId||'default')===workspace)state.assets=restore(state.assets);
      await fsp.copyFile(target,source,fs.constants.COPYFILE_EXCL);
      await fsp.unlink(target);
      throw error;
    }
    return updated;
  }finally{importInProgress.delete(asset.id)}
}

const videoSlots=finishedMaterials.limitLocalChecks(2);
function run(command,args,options){
  return phMode.enabled&&command===FFMPEG?videoSlots(()=>runCommand(command,args,options)):runCommand(command,args,options);
}
function runCommand(command, args, {binary=false,...options} = {}) {
  return new Promise(resolve => {
    const pythonArgs = process.platform === 'win32' && command === OCR_PYTHON ? ['-X', 'utf8', ...args] : args;
    const child = spawn(command, pythonArgs, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const chunks=[];
    if(!binary)child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', d => {if(binary)chunks.push(d);else stdout+=d});
    child.stderr.on('data', d => stderr += d);
    child.on('error', error => resolve({ code: -1, stdout, stderr: `${stderr}\n${error.message}` }));
    child.on('close', code => resolve({ code, stdout:binary?Buffer.concat(chunks):stdout, stderr }));
  });
}

function httpReachable(target, timeout = 1200) {
  return new Promise(resolve => {
    const request = http.get(target, response => {
      response.resume();
      resolve(response.statusCode >= 200 && response.statusCode < 500);
    });
    request.setTimeout(timeout, () => { request.destroy(); resolve(false); });
    request.on('error', () => resolve(false));
  });
}

async function ensureWorkspaceModules() {
  const health = `${V3_ENTRY}/api/status`;
  if (await httpReachable(health)) return;
  workspaceModulesStarting ??= (async () => {
    const log = await fsp.open(path.join(DATA, 'workspace-modules.log'), 'a', 0o600);
    let child;
    let failure;
    try {
      child = spawn(process.execPath, ['server.js'], {
        cwd: V3_ROOT, detached: true,
        env: {...process.env, VIDEO_FISSION_PORT: '3250', VIDEO_FISSION_HOST: '127.0.0.1', HF_HUB_DISABLE_XET: '1'},
        stdio: ['ignore', log.fd, log.fd],
      });
      child.once('error', error => { failure = error; });
      child.unref();
    } finally {
      await log.close();
    }
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      if (await httpReachable(health, 500)) return;
      if (failure) throw failure;
      if (child.exitCode !== null || child.signalCode !== null) throw Error('本地工作台启动进程已退出');
      await delay(150);
    }
    throw Error('等待本地工作台启动超时');
  })().finally(() => { workspaceModulesStarting = undefined; });
  return workspaceModulesStarting;
}

function contentReviewPython() {
  return process.platform === 'win32' ? 'python' : 'python3';
}

async function contentReviewStatus() {
  const sourceReady = fs.existsSync(path.join(CONTENT_REVIEW_ROOT, 'local.py'));
  const configured = fs.existsSync(path.join(CONTENT_REVIEW_ROOT, '.env'));
  const live = sourceReady && await httpReachable(`${CONTENT_REVIEW_ENTRY}/api/health`);
  let doctor = { ok: false, tools: [], configuration: { ok: false } };
  if (sourceReady && !live) {
    const result = await run(contentReviewPython(), [path.join(CONTENT_REVIEW_ROOT, 'local.py'), 'doctor', '--json'], { cwd: CONTENT_REVIEW_ROOT });
    try { doctor = JSON.parse(result.stdout); } catch {}
  }
  return {
    name: '内容预审与修复',
    sourceReady,
    configured,
    live,
    starting: contentReviewStarting,
    entry: CONTENT_REVIEW_ENTRY,
    doctor,
    capabilities: ['文本规则预检', '视频口播识别', '画面文字 OCR', '风险时间轴', '字幕遮罩', '静音与跳剪修复', '局部复检', '报告导出']
  };
}

async function startContentReview() {
  const current = await contentReviewStatus();
  if (current.live) return current;
  if (!current.sourceReady) throw new Error('内容预检源码未找到');
  if (!current.configured) throw new Error('内容预检配置未就绪');
  if (!current.doctor?.ok) {
    const missing = (current.doctor?.tools || []).filter(item => !item.ok).map(item => item.tool).join('、');
    throw new Error(`运行环境未就绪${missing ? `：${missing}` : ''}。请先按模块说明完成本机组件准备。`);
  }
  if (contentReviewStarting) return { ...current, starting: true };
  contentReviewStarting = true;
  await fsp.mkdir(path.dirname(CONTENT_REVIEW_LOG), { recursive: true, mode: 0o700 });
  const log = fs.openSync(CONTENT_REVIEW_LOG, 'a', 0o600);
  const child = spawn(contentReviewPython(), [path.join(CONTENT_REVIEW_ROOT, 'local.py'), 'start'], {
    cwd: CONTENT_REVIEW_ROOT,
    detached: true,
    stdio: ['ignore', log, log]
  });
  child.once('error', () => { contentReviewStarting = false; });
  child.once('exit', () => { contentReviewStarting = false; });
  child.unref();
  setTimeout(() => { contentReviewStarting = false; }, 120000);
  return { ...current, starting: true };
}

async function openContentReviewFolder() {
  if (!fs.existsSync(CONTENT_REVIEW_ROOT)) throw new Error('内容预检目录不存在');
  if (process.platform === 'darwin') return run('open', [CONTENT_REVIEW_ROOT]);
  if (process.platform === 'win32') return run('explorer.exe', [CONTENT_REVIEW_ROOT]);
  return run('xdg-open', [CONTENT_REVIEW_ROOT]);
}

async function receiveContentReviewVideo(req) {
  await fsp.mkdir(CONTENT_REVIEW_UPLOADS, { recursive: true });
  let sourceName = 'video.mp4';
  try { sourceName = decodeURIComponent(String(req.headers['x-file-name'] || sourceName)); } catch {}
  const ext = path.extname(path.basename(sourceName)).toLowerCase();
  if (!VIDEO_EXTS.has(ext)) throw new Error('请选择 MP4、MOV、M4V、AVI、MKV 或 WebM 视频');
  const taskDir = path.join(CONTENT_REVIEW_UPLOADS, `${Date.now()}-${randomUUID().slice(0,8)}`);
  await fsp.mkdir(taskDir, { recursive: true });
  const video = path.join(taskDir, `source${ext}`);
  const limit = 2 * 1024 * 1024 * 1024;
  await new Promise((resolve, reject) => {
    const stream = fs.createWriteStream(video, { mode: 0o600 });
    let size = 0; let settled = false;
    const fail = error => { if (settled) return; settled = true; stream.destroy(); reject(error); };
    req.on('data', chunk => { size += chunk.length; if (size > limit) fail(new Error('视频超过 2GB，暂不支持识别')); });
    req.on('error', fail); stream.on('error', fail);
    stream.on('finish', () => { if (!settled) { settled = true; resolve(); } });
    req.pipe(stream);
  });
  return { taskDir, video, sourceName };
}

async function transcribeContentReviewVideo(req, existingUpload) {
  const initialWorkspace=state.workspaceId||'default';
  const shared=recognitionEngine.parseGlossary(state.glossaries?.[initialWorkspace]||'');
  const manualTerms=decodeURIComponent(req.headers['x-review-terms']||'').replace(/[,，;；]/g,'、').replace(/[^\p{L}\p{N}、 .-]/gu,'').slice(0,120);
  const terms=[...new Set([...manualTerms.split('、'),...shared.terms.filter(t=>/^[\p{L}\p{N} .-]{2,24}$/u.test(t))])].filter(Boolean).join('、').slice(0,350);
  const upload = existingUpload || await receiveContentReviewVideo(req);
  upload.workspaceId=initialWorkspace;
  const speechStart=Date.now();
  try {
    const chosen=require('./review-asr').choose(req.headers['x-review-model'],WHISPER_MODEL);
    const modelName=path.basename(chosen);
    const media = await probe(upload.video);
    if (!media.width || !media.height || !(media.duration > 0)) throw new Error('无法读取有效的视频画面或时长');
    const quick=media.duration>60&&req.headers['x-review-speed']!=='full';
    const wav = path.join(upload.taskDir, 'speech.wav');
    const prefix = 'transcript';
    const transcriptPath = path.join(upload.taskDir, prefix + '.json');
    let segments = [];
    if (media.hasAudio) {
      const audio = await run(FFMPEG, ['-y','-hide_banner','-nostats','-i',upload.video,'-map','0:a:0','-vn','-af','volumedetect','-ac','1','-ar','16000','-c:a','pcm_s16le',wav]);
      if (audio.code !== 0) throw new Error(`无法提取视频声音：${audio.stderr.slice(-180)}`);
      const peak = /max_volume:\s*(-?[\d.]+|-inf)\s*dB/i.exec(audio.stderr);
      if (!peak || Number.parseFloat(peak[1]) > -80) {
        if (!fs.existsSync(WHISPER_BIN) || !fs.existsSync(chosen)) throw new Error('本地 Whisper 识别引擎未就绪');
        const speech = await run(WHISPER_BIN, ['-m',chosen,...(quick?['-bs','1','-bo','1']:[]),'-f',path.basename(wav),'-l','zh','-ml','24','--prompt',terms?'简体中文电商口播，商品词：'+terms:(/软膜/.test(upload.sourceName||'')?'以下为软膜产品口播，使用简体中文。':'以下是简体中文电商视频口播字幕：'),'-oj','-of',prefix], {cwd:upload.taskDir});
        if (speech.code===3221226505) throw Error('口播模型加载异常，请确认包内模型路径正常。');
        if (speech.code !== 0) throw new Error(`视频口播识别失败：${speech.stderr.slice(-220)}`);
        const parsed = JSON.parse(await fsp.readFile(transcriptPath, 'utf8'));
        if (!Array.isArray(parsed.transcription ?? parsed.segments)) throw new Error('口播识别结果格式无效');
        segments = parseWhisper(parsed).filter(item => !/^\[(BLANK_AUDIO|silence|无声|静音)\]$/i.test(item.text));
      }
    }
    if(segments.length)require('./review-asr').measure(wav,segments,terms);
    for(const s of segments)for(const [a,b] of shared.mappings)if(a!==b&&s.text.includes(a)&&!(s.corrections||[]).some(x=>x.a===a&&x.b===b))(s.corrections??=[]).push({a,b,upstream:true});
    require('./review-brain').attach(segments,upload.cues||[]);
    const transcript = segments.map(item => item.text).join('');
    const taskId = path.basename(upload.taskDir);
    const referenceText = segments.filter(item => item.start < 8).map(item => item.text).join('') || transcript.slice(0, 80);
    await fsp.writeFile(path.join(upload.taskDir, 'metadata.json'), JSON.stringify({
      taskId, quick, originalCues:(upload.cues||[]).filter(c=>Number.isFinite(c.start)&&Number.isFinite(c.end)&&c.end>c.start&&typeof c.text==='string').map(({start,end,text})=>({start,end,text})), speechMs:Date.now()-speechStart, workspaceId: upload.workspaceId || state.workspaceId || 'default', sourceTaskId:upload.sourceTaskId, name: upload.sourceName, source: path.basename(upload.video), modelName, terms, transcript, segments, referenceText, createdAt: new Date().toISOString()
    }, null, 2), { encoding: 'utf8', mode: 0o600 });
    await fsp.rm(wav, { force: true }).catch(() => {});
    await fsp.rm(transcriptPath, { force: true }).catch(() => {});
    return { taskId, name: upload.sourceName, sourcePath: upload.video, transcript, segments, referenceText,
      modelName,engine: segments.length ? 'Whisper.cpp · '+modelName : '未识别到口播，可检查画面文字' };
  } catch (error) {
    await fsp.rm(upload.taskDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

function contentReviewTaskDir(taskId) {
  const id = String(taskId || '');
  if (!/^\d{10,}-[a-f0-9]{8}$/i.test(id)) throw new Error('预审任务编号无效，请重新选择视频识别');
  const dir = path.resolve(CONTENT_REVIEW_UPLOADS, id);
  if (!dir.startsWith(`${path.resolve(CONTENT_REVIEW_UPLOADS)}${path.sep}`)) throw new Error('预审任务路径无效');
  return dir;
}

function splitSubtitleText(text) {
  const normalized = String(text || '').replace(/\s+/g, '').trim();
  if (!normalized) return [];
  const sentences = normalized.match(/[^，。！？；,.!?;]{1,18}[，。！？；,.!?;]?/g) || [normalized];
  return sentences.flatMap(sentence => {
    const chars = [...sentence]; const parts = [];
    while (chars.length) parts.push(chars.splice(0, 18).join(''));
    return parts;
  }).filter(Boolean);
}

function subtitleSrt(text, duration) {
  const parts = splitSubtitleText(text);
  const total = parts.reduce((sum, item) => sum + Math.max(1, [...item].length), 0) || 1;
  let cursor = 0;
  return parts.map((item, index) => {
    const span = index === parts.length - 1 ? duration - cursor : duration * Math.max(1, [...item].length) / total;
    const end = Math.min(duration, cursor + Math.max(.45, span));
    const block = `${index + 1}\n${srtTime(cursor)} --> ${srtTime(end)}\n${item}\n`;
    cursor = end; return block;
  }).join('\n');
}

function subtitleFilterPath(file) {
  return String(file).replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'").replace(/,/g, '\\,');
}

const timelineForReview = require('./review-timeline').createTimeline({taskDir:contentReviewTaskDir,python:OCR_PYTHON,ffprobe:FFPROBE});
async function renderContentReviewVideo(body) {
  if (contentReviewRendering) throw new Error('已有预审修复成片正在生成，请稍候');
  const text = String(body.text || '').trim();
  if (!text && !body.edits?.length) throw new Error('请先确认修改后的口播文案');
  const mode = body.voiceMode === 'system' ? 'system' : 'clone';
  if (!body.edits?.length && mode === 'clone' && body.cloneConsent !== true) throw new Error('使用原声克隆前，请确认已获得该声音的使用授权');
  const repairWorkspace=state.workspaceId||'default';
  const sourceDir = contentReviewTaskDir(body.taskId);
  const metadataFile = path.join(sourceDir, 'metadata.json');
  if (!fs.existsSync(metadataFile)) throw new Error('源视频任务已失效，请重新选择视频识别');
  const metadata = JSON.parse(await fsp.readFile(metadataFile, 'utf8'));
  if(metadata.workspaceId && metadata.workspaceId!==repairWorkspace)throw Error('工作区已切换，请回到原工作区进行修复');
  const source = path.join(sourceDir, metadata.source);
  if (!fs.existsSync(source)) throw new Error('没有找到源视频，请重新选择视频识别');
  contentReviewRendering = true;
  const taskId = `${Date.now()}-${randomUUID().slice(0, 8)}`;
  const dir = path.join(OUTPUTS, 'content-review', taskId);
  try {
    await fsp.mkdir(dir, { recursive: true });
    if (body.edits?.length) {
      const takes=new Map(),temporary=new Set();
      let result;
      try {
        for(const shot of body.edits.filter(x=>x.source==='shot')){
          if(body.workspaceId!==repairWorkspace||shot.approved!==true)throw Error('请核对当前工作区、镜头与授权后再替换');
          const id=String(shot.assetId||''),from=Number(shot.from),to=from+Number(shot.end)-Number(shot.start);
          if(!Number.isFinite(from)||!Number.isFinite(to)||from<0||to<=from)throw Error('请核对镜头入点和时长');
          let file;
          if(id==='same-film'){
            if(body.edits.some(e=>e.source==='shot'&&((from<Number(e.end)-.0001&&to>Number(e.start)+.0001)||(e!==shot&&e.assetId==='same-film'&&Number(e.from)<to-.0001&&Number(e.from)+Number(e.end)-Number(e.start)>from+.0001))))throw Error('借用镜头与换画面区间或已选镜头重叠，请重新选择');
            file=source;
          }else if(/^take-[a-f0-9-]{36}$/.test(id)){
            file=path.join(sourceDir,id+'.mp4');temporary.add(file);
          } else {
            const a=activeLibraryAssets().find(a=>a.id===id&&a.enabled&&!a.offline);
            if(!a||from<Number(a.usableStart||0)||to>Number(a.usableEnd??a.duration)+.001||
              (a.segments?.length&&!a.segments.some(s=>from>=s.start&&to<=s.end+.001)))throw Error('候选镜头已不可用或选段超出素材范围，请重新选取');
            file=a.path;
          }
          const info=await probe(file);
          if(!info.width||!(to<=(info.videoDuration||info.duration)+.001))throw Error('替换镜头太短或无法读取，请换一段或缩短区间');
          takes.set(shot,file);
        }
        result=await require('./review-local-render').renderLocalEdits(body,{source,metadata,dir,run,ffmpeg:FFMPEG,ffprobe:FFPROBE,mediaDuration,createVoice,takes,python:OCR_PYTHON});
      } finally {for(const file of temporary)await fsp.unlink(file).catch(()=>{})}
      const task = {id:taskId,workspaceId:repairWorkspace,createdAt:new Date().toISOString(),type:'content-review-repair',reviewTaskId:body.taskId,sourceTaskId:metadata.sourceTaskId,sourceName:metadata.name,...result};
      state.tasks.unshift(task); state.tasks=state.tasks.slice(0,100); await saveState();
      return task;
    }
    const referenceSegment=require('./review-sound').selected(metadata,body.referenceIndex)||(metadata.segments||[]).find(s=>s.text && s.end-s.start>=3 && s.end-s.start<=8);
    const {target:voice,timing}=await require('./review-sound').narrate({text,dir,run,ffmpeg:FFMPEG,measure:mediaDuration,generate:(part,sub)=>createVoice(part,mode,source,metadata.referenceText||metadata.transcript,sub,referenceSegment)});
    const voiceDuration = await mediaDuration(voice);
    const sourceDuration = await mediaDuration(source);
    const gain=await require('./review-local-render').matchedGain({run,ffmpeg:FFMPEG,source,voice,start:0,span:sourceDuration});
    const outputDuration = voiceDuration + .12;
    const subtitle = path.join(dir, '修复字幕.srt');
    let count=0;
    const cues=timing.flatMap(t=>{
      const parts=splitSubtitleText(t.text);let pos=t.start;
      const chars=parts.join('').length;
      return parts.map(p=>{const from=pos;pos+=(t.end-t.start)*p.length/chars;return [++count,srtTime(from)+' --> '+srtTime(pos),p,''].join('\n')});
    });
    await fsp.writeFile(subtitle,cues.join('\n'),'utf8');
    const output = path.join(dir, '内容预审修复成片.mp4');
    const filters = [];
    if (outputDuration > sourceDuration + .03) filters.push(`tpad=stop_mode=clone:stop_duration=${(outputDuration - sourceDuration).toFixed(3)}`);
    const coverOriginalSubtitles = body.coverOriginalSubtitles !== false;
    if (coverOriginalSubtitles) filters.push('split[main][sub];[sub]crop=iw*0.92:ih*0.15:iw*0.04:ih*0.73,boxblur=12:3:1:1[sm];[main][sm]overlay=main_w*0.04:main_h*0.73');
    const subtitleStyle = coverOriginalSubtitles
      ? 'FontName=Microsoft YaHei,Bold=1,FontSize=13,Outline=1,Shadow=1,BorderStyle=1,Alignment=2,MarginV=46'
      : 'FontName=PingFang SC,FontSize=12,Outline=2,BorderStyle=3,BackColour=&H50000000,Alignment=2,MarginV=42';
    filters.push(`subtitles=filename='${subtitleFilterPath(subtitle)}':force_style='${subtitleStyle}'`);
    const result = await run(FFMPEG, ['-y','-hide_banner','-loglevel','error','-i',source,'-i',voice,'-map','0:v:0','-map','1:a:0','-af','aformat=channel_layouts=stereo,volume='+gain.toFixed(2)+'dB,alimiter=limit=0.96:level=0:release=15','-vf',filters.join(','),'-c:v','libx264','-preset','veryfast','-crf','20','-pix_fmt','yuv420p','-c:a','aac','-b:a','192k','-t',outputDuration.toFixed(3),'-movflags','+faststart',output]);
    if (result.code !== 0 || !fs.existsSync(output)) throw new Error(`修复成片生成失败：${result.stderr.slice(-260)}`);
    await fsp.writeFile(path.join(dir, '修复后口播文案.txt'), text, 'utf8');
    const task = { id: taskId, workspaceId: repairWorkspace, createdAt: new Date().toISOString(), type: 'content-review-repair', reviewTaskId:body.taskId, sourceTaskId:metadata.sourceTaskId, sourceName: metadata.name, output, subtitle, voice, voiceMode: mode, duration: outputDuration, subtitleBurned: true, originalAudioReplaced: true };
    state.tasks.unshift(task); state.tasks=state.tasks.slice(0,100); await saveState();
    return task;
  } finally {
    contentReviewRendering = false;
  }
}

async function chooseFolder(prompt='选择镜策4.0素材库文件夹') {
  if (process.platform === 'darwin') {
    const result = await run('osascript', ['-e', `POSIX path of (choose folder with prompt "${prompt}")`]);
    if (result.code !== 0) return '';
    const folder=result.stdout.trim();
    return folder?path.resolve(folder):'';
  }
  if (process.platform === 'win32') {
    const script = `Add-Type -AssemblyName System.Windows.Forms;$f=New-Object System.Windows.Forms.FolderBrowserDialog;$f.Description='${prompt}';if($f.ShowDialog() -eq 'OK'){[Console]::OutputEncoding=[Text.Encoding]::UTF8;Write-Output $f.SelectedPath}`;
    const result = await run('powershell.exe', ['-NoProfile', '-STA', '-Command', script]);
    return result.code === 0 ? result.stdout.trim() : '';
  }
  return '';
}

function inferTags(file) {
  const source = `${path.basename(path.dirname(file))} ${path.basename(file, path.extname(file))}`.toLowerCase();
  const rules = {
    hook: ['开头', '片头', '钩子', '吸引', '对比', '惊讶', '爆款', 'hook'],
    pain: ['痛点', '问题', '干燥', '卡粉', '暗沉', '困扰', 'pain'],
    product: ['产品', '主体', '包装', '展示', '特写', 'product'],
    usage: ['使用', '涂抹', '上脸', '试用', '教程', '过程', 'usage'],
    proof: ['效果', '卖点', '对比', '反馈', '实测', '成分', '证明', 'proof'],
    cta: ['结尾', '片尾', '购买', '活动', '福利', '下单', 'cta'],
    person: ['人物', '女生', '男生', '模特', '口播', '真人'],
    closeup: ['近景', '特写', '细节', 'close'],
    wide: ['全景', '远景', '环境', 'wide']
  };
  const tags = [];
  for (const [tag, words] of Object.entries(rules)) if (words.some(word => source.includes(word))) tags.push(tag);
  if (!tags.some(t => ['hook', 'pain', 'product', 'usage', 'proof', 'cta'].includes(t))) tags.push('general');
  return tags;
}

async function probe(file) {
  const result = await run(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height,r_frame_rate,duration', '-of', 'json', file]);
  if (result.code !== 0) return { duration: 0, width: 0, height: 0 };
  try {
    const data = JSON.parse(result.stdout); const video = (data.streams || []).find(s => s.width);
    const audio=(data.streams||[]).find(stream=>stream.codec_type==='audio');
    return { duration: Number(data.format?.duration || 0), videoDuration:Number(video?.duration)||undefined, width: Number(video?.width || 0), height: Number(video?.height || 0), hasAudio:Boolean(audio), audioDuration:Number(audio?.duration)||undefined };
  } catch { return { duration: 0, width: 0, height: 0 }; }
}

async function walkVideos(root,workspace,skipTop) {
  const files = [];
  async function walk(dir) {
    for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')||dir===root&&skipTop?.has(entry.name)) continue;
      const target = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(target);
      else if (entry.isFile() && VIDEO_EXTS.has(path.extname(entry.name).toLowerCase()) && !await exclusions.blockedFile(workspace,target)) files.push(target);
    }
  }
  await walk(root);
  return files;
}

async function readLibraryAssets(root,knownAssets,workspace) {
  const old = new Map(knownAssets.map(item => [item.path, item]));
  for(const item of await require('./shared-local-clips').discover(DATA,workspace,root,knownAssets,exclusions))
    old.set(item.path,item);
  // Include ordinary sibling folders of 各镜头合集 as well as its subfolders.
  const base=path.basename(root)==='各镜头合集'?products.categoryRoot(root):root;
  const files = new Set(await walkVideos(base,workspace,products.dedicated));
  for(const asset of old.values()){
    if(asset.registeredFolder&&!asset.productSibling&&fs.existsSync(asset.path)&&!await exclusions.blockedFile(workspace,asset.path))files.add(asset.path);
  }
  const assets = [];
  for (const file of files) {
    const sibling=!products.inside(root,file)&&products.inside(base,file);
    const previous = old.get(file); if(exclusions.blocked(workspace,previous))continue; const stat=await fsp.stat(file);
    const signature=`${stat.size}:${stat.mtimeMs}`;
    const meta = previous?.signature===signature ? previous : await probe(file);
    assets.push({
      id: previous?.id || randomUUID(), name: path.basename(file), path: file, signature,
      group:sibling?(path.relative(base,path.dirname(file))||'未分类'):previous?.registeredFolder?previous.group:(path.relative(root, path.dirname(file)) || '未分类'),
      registeredFolder:sibling?path.dirname(file):previous?.registeredFolder,
      productSibling:sibling||undefined,
      duration: meta.duration, width: meta.width, height: meta.height,
      tags: previous?.manualTags?.length ? previous.manualTags : inferTags(file),
      manualTags: previous?.manualTags || [], quality: previous?.quality || (meta.width >= 1080 ? 90 : meta.width >= 720 ? 78 : 60),
      used: previous?.used || 0, enabled: previous?.enabled !== false
      ,description:previous?.signature!==signature&&previous?.description===clipDescription(previous?.segments)?'':previous?.description||'',
      usableStart:previous?.usableStart||0,usableEnd:Math.min(previous?.usableEnd||meta.duration,meta.duration),
      segments:previous?.signature===signature ? previous.segments : undefined,source:previous?.source,
      vision:previous?.signature===signature?previous.vision:undefined,
      visionFailure:previous?.signature===signature?previous.visionFailure:undefined,
      silent:previous?.signature===signature?previous.silent:undefined,
      ...require('./production-evidence').scanReview(previous,signature)
    });
  }
  for(const asset of old.values())if(asset.registeredFolder&&!asset.productSibling&&!files.has(asset.path)&&!fs.existsSync(asset.path)&&!exclusions.blocked(workspace,asset))assets.push({...asset,offline:true});
  if(unified)assets.forEach(frameRun.indexAsset);
  return assets;
}

async function scanLibrary(root,workspace=state.workspaceId||'default') {
  if(workspace!==(state.workspaceId||'default'))throw Error('产品已切换，请重新选择素材文件夹');
  const sameProduct=products.categoryRoot(state.libraryRoot)===products.categoryRoot(root);
  const assets=await readLibraryAssets(root,sameProduct?state.assets.filter(a=>a.duration>0):[],workspace);
  if(workspace!==(state.workspaceId||'default'))throw Error('产品已切换，未更新素材目录');
  // A background job can finish while the scanner is probing a new video.
  // Never replace its newly saved evidence with an earlier snapshot.
  if(sameProduct){
    const live=new Map(state.assets.map(a=>[a.id,a]));
    for(const asset of assets){
      const current=live.get(asset.id);
      if(current&&current.signature===asset.signature&&!asset.offline)
        Object.assign(asset,{vision:current.vision,segments:current.segments,description:current.description||'',
          visionFailure:current.visionFailure,enabled:current.enabled!==false});
    }
  }
  state.librariesByWorkspace[workspace]=root;
  if((state.workspaceId||'default')===workspace){state.libraryRoot=root;state.assets=assets;}
  state.assetsByWorkspace ||= {};
  state.assetsByWorkspace[workspace]=assets;
  if(state.clearedLibraries)delete state.clearedLibraries[workspace];
  await saveState();
  return state.clearedLibraries?.[workspace]?[]:assets.filter(asset=>!wholeLibrary.managed(asset,root)&&!asset.offline&&!asset.reviewHold&&!exclusions.blocked(workspace,asset)&&v9.inScope(asset,v9.scopeFor({},workspace)));
}

const clipDescription=segments=>[...new Set((segments||[]).map(s=>s.description).filter(Boolean))].join('；').slice(0,500);
const visionKey=a=>a.id+'@'+a.signature;
async function queueLibraryVision(workspace,{all,limit,automatic=false}={}){
  const check=()=>{
    if(workspace!==(state.workspaceId||'default'))throw Error('产品已切换，请重新提交识别');
  };
  check();
  const pending=()=>activeLibraryAssets().filter(a=>a.enabled&&a.duration>=.35&&!a.vision&&
    !a.segments?.length&&(!automatic||!a.visionFailure));
  const none={message:'没有待识别的新增素材'};
  if(!pending().length)return none;
  const [apiKey,{model}]=await Promise.all([arkKey(),arkSettings()]);
  check();
  // Check after asynchronous configuration reads. createBackgroundJob
  // registers the job synchronously before yielding to the next request.
  const active=currentWorkspaceItems(state.jobs).filter(j=>j.type==='library-vision'&&['queued','running'].includes(j.status));
  const claimed=new Set(active.flatMap(j=>j.visionInputs||[]));
  const newAssets=pending().filter(a=>!claimed.has(visionKey(a)));
  if(!newAssets.length||active.some(j=>!j.visionInputs))return active.length?{job:active[0]}:none;
  if(!apiKey)throw Error('请先配置火山方舟 API Key');
  const assets=all===true?newAssets:newAssets.slice(0,Math.max(1,Math.min(24,Math.trunc(Number(limit))||24)));
  const product=state.workspaceName||'默认产品';
  const job=await createBackgroundJob('library-vision',progress=>
    indexNewAssets({workspace,assets,product,apiKey,model,progress}),
    {assetCount:assets.length,visionInputs:assets.map(visionKey)});
  return {job};
}
async function queueWholeLibraryVision(workspace, items) {
  const [apiKey, {model}] = await Promise.all([arkKey(), arkSettings()]);
  if (!apiKey) return;
  if (currentWorkspaceItems(state.jobs).some(j => j.type === 'whole-vision' && ['queued', 'running'].includes(j.status))) return;
  const targets = (items || []).filter(a => a && !a.description && a.duration >= 0.35 && a.path && a.settingsKey);
  if (!targets.length) return;
  await createBackgroundJob('whole-vision', async progress => {
    for (let i = 0; i < targets.length; i++) {
      const a = targets[i];
      await progress(i / targets.length * 95, `正在识别第 ${i + 1}/${targets.length} 条整段素材`);
      try {
        const frames = [];
        for (const ratio of [0.25, 0.65]) {
          const t = Math.max(0.05, Math.min(a.duration - 0.05, a.duration * ratio));
          const r = await run(FFMPEG, ['-v','error','-threads','1','-ss',t.toFixed(3),'-i',a.path,'-frames:v','1','-vf','scale=320:-2','-c:v','mjpeg','-f','image2pipe','pipe:1'], {binary:true});
          if (r.code === 0 && r.stdout.length) {
            frames.push({type:'image_url', image_url:{url:'data:image/jpeg;base64,' + r.stdout.toString('base64')}});
          }
        }
        if (!frames.length) continue;
        const resp = await fetch('https://ark.cn-beijing.volces.com/api/v3/chat/completions', {
          method: 'POST',
          headers: {'Content-Type':'application/json', 'Authorization':'Bearer ' + apiKey},
          body: JSON.stringify({
            model,
            messages: [{role:'user', content:[...frames, {type:'text', text:'请用一句简短中文（10-25字）描述画面中的主体和核心动作，不要输出序号或多余解释。'}]}],
            max_tokens: 120
          })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) throw Error(data?.error?.message || `HTTP ${resp.status}`);
        const desc = String(data?.choices?.[0]?.message?.content || '').trim();
        if (desc) {
          state.wholeSettings = state.wholeSettings || {};
          state.wholeSettings[workspace] = state.wholeSettings[workspace] || {};
          state.wholeSettings[workspace][a.settingsKey] = {
            ...(state.wholeSettings[workspace][a.settingsKey] || {}),
            description: desc
          };
          await saveState();
        }
      } catch (err) {
        console.warn('整段豆包识别失败', a.name, err.message);
      }
    }
    await progress(100, '整段素材动作描述识别完成');
  }, {assetCount: targets.length});
}
const libraryScans=new Map();
function scanAndIdentify(workspace,root){
  const key=JSON.stringify([workspace,root]);
  if(libraryScans.has(key))return libraryScans.get(key);
  const scan=(async()=>{
    const assets=await scanLibrary(root,workspace);
    let vision;
    try{vision=await queueLibraryVision(workspace,{all:true,automatic:true})}
    catch(error){vision={message:'扫描完成，识别未启动。'+error.message,retry:true}}
    const context=workflowContext();
    if(context.workspaceId!==workspace||context.libraryRoot!==root)throw Error('产品已切换，请重新扫描当前产品');
    const featured=await wholeState(context,true);
    queueWholeLibraryVision(workspace, featured.wholeLibrary).catch(err => console.warn('整段豆包识别未启动', err.message));
    if(unified)stockForLibrary(context,featured.creatorAssets).catch(error=>console.warn('本地画面索引未就绪',error.message));
    return {assets,libraryRoot:root,vision,...featured};
  })().finally(()=>libraryScans.delete(key));
  libraryScans.set(key,scan);
  return scan;
}


function createVariants(source,count=3) {
  const scenes=storyboardEngine.storyboard(state.benchmark);
  if(!scenes.length)throw new Error('请先分析对标并确认分段脚本');
  if(String(source||'').replace(/\s/g,'')!==scenes.map(s=>s.text).join('').replace(/\s/g,''))throw new Error('请在逐段脚本中编辑文案后重新生成，避免丢失时间对应关系');
  return Array.from({length:Math.max(1,Math.min(20,Number(count)||1))},(_,i)=>({id:i+1,name:`素材组合 ${i+1}`,text:scenes.map(s=>s.text).join('\n'),plan:storyboardEngine.matchScenes(scenes,activeLibraryAssets(),{variantIndex:i})}));
}

async function preflight(body={}){
  const context=body._context||workflowContext();
  const checks=[]; const check=(key,label,ok,detail)=>checks.push({key,label,ok:Boolean(ok),detail});
  let r=await run(FFMPEG,['-version']); check('ffmpeg','视频渲染引擎',r.code===0,r.code===0?'FFmpeg可用':'FFmpeg无法运行');
  r=await run(FFPROBE,['-version']); check('ffprobe','媒体信息检测',r.code===0,r.code===0?'FFprobe可用':'FFprobe无法运行');
  if(body.productionMode==='original'){
    const source=context.benchmark?.path;
    check('original','原片画面与音轨',source&&fs.existsSync(source)&&(await probe(source)).hasAudio,source?'原片音轨与时间线可用':'请先拆解对标视频');
    try{
      if(!context.benchmark || body.benchmarkId!==context.benchmark.id)throw Error('对标已变化，请重新匹配');
      if(context.frameworkMode){
        const issue=frameRun.shortage(context,body.replacementBudget,1);
        check('coverage','框架及锁定区间',!issue,issue||'已按整片时长核对锁定范围');
        check('library','可用素材',context.assets.some(a=>a.enabled),'请在当前产品库启用可用素材');
      }else{
      const pendingText=[];
      const adaptiveDraft=unified&&body.autoMatched===true&&body.matchingStrategy==='adaptive'&&body.replacementTargetPercent!=null;
      const parts=originalProduction.layout(body.plan,context,{automatic:body.autoMatched===true&&body.matchingStrategy!=='adaptive',
        rebuildSubtitles:true,pendingText:adaptiveDraft?pendingText:undefined});
      const band=originalProduction.replacementTarget(body);
      const candidates=originalProduction.visualChange(parts,body.plan.length);
      if(band)originalProduction.limitCoverage(parts,band);
      const estimate=originalProduction.visualChange(parts,body.plan.length);
      const targetNote=band?.manual?' · 已勾选 '+(band.goal/30).toFixed(2)+' 秒':band?.basis==='replaceable'?' · 可替换共 '+(band.baseFrames/30).toFixed(2)+' 秒 · 目标 '+band.target+'%（'+(band.goal/30).toFixed(2)+' 秒）':
        band?` · 目标 ${band.target}% · 验收范围 ${band.lower}%–${band.upper}%`:'';
      if(pendingText.length){
        const shown=pendingText.slice(0,4).join('、')+(pendingText.length>4?'等':'');
        checks.push({key:'pendingText',label:pendingText.length+' 处画面文字待复核',ok:true,pending:true,
          detail:shown+'。可继续生成，系统会核对画面文字。暂不计入预计替换率，未通过的片段不会采用。无需手动去字幕。'});
      }
      const selectedFrames=parts.reduce((n,p)=>n+(p.item?p.end-p.start:0),0);
      check('coverage','画面检查',body.autoMatched===true||estimate.replacedClips>0,
        band?.basis==='replaceable'?'当前方案 '+estimate.replacedClips+' 镜，预检计入 '+(selectedFrames/30).toFixed(2)+' 秒'+targetNote+' · 以成片复核为准':
        `候选覆盖整片 ${candidates.replacedPercent}% · 预计替换 ${estimate.replacedClips} 镜，占整片 ${estimate.replacedPercent}%${targetNote} · 实际以质检为准`);
      }
    }catch(error){check('coverage','替换片段检查',false,error.message)}
    if(context.benchmark&&body.matchingStrategy==='adaptive'){
      const total=Math.round((context.benchmark.videoDuration||context.benchmark.duration)*30);
      const free=await v9.space(DATA,total,body.resolution);
      check('disk','磁盘空间',free.ok,free.ok?'可用 '+(free.free/1024**3).toFixed(1)+' GB':'空间不足，再腾出 '+Math.ceil((free.required-free.free)/1048576)+' MB 后可生成');
    }
    return {passed:checks.every(c=>c.ok),checks};
  }
  check('whisper','对标口播识别',fs.existsSync(WHISPER_BIN)&&fs.existsSync(WHISPER_MODEL),fs.existsSync(WHISPER_MODEL)?'Whisper中文模型已就绪':'缺少Whisper模型');
  const wantsClone=(body.voiceMode||'clone')==='clone';
  const cloneReady=fs.existsSync(CLONE_PYTHON)&&fs.existsSync(CLONE_SCRIPT);
  check('voice',wantsClone?'3.3原声克隆':'系统配音',wantsClone?cloneReady:true,wantsClone?(cloneReady?'Qwen3-TTS克隆引擎已连接':'Windows完整包可先使用系统配音；原声克隆需另行安装兼容的本地模型'):'Windows/macOS系统配音可用');
  check('benchmark','对标视频',Boolean(context.benchmark?.path&&fs.existsSync(context.benchmark.path)),context.benchmark?.name||'尚未分析对标视频');
  const enabled=context.assets.filter(a=>a.enabled&&a.duration>.8); check('library','产品素材库',enabled.length>=1,`${enabled.length}条可用素材`);
  let decodeOk=false;if(context.benchmark?.path){r=await run(FFMPEG,['-v','error','-ss','0','-t','0.6','-i',context.benchmark.path,'-f','null','-']);decodeOk=r.code===0}check('decode','对标视频解码',decodeOk,decodeOk?'画面和声音可读取':'对标视频无法正常解码');
  const script=String(body.script||context.benchmark?.transcript||'');
  let planValid=false,planDetail='请先生成并确认镜头方案';
  try{const selected=storyboardEngine.validatePlan(body.plan,context.assets);planValid=true;planDetail=`${selected.length}个镜头已匹配当前产品素材`;}catch(e){planDetail=e.message;}
  check('coverage','逐镜头完整性',planValid,planDetail);
  try{const disk=await fsp.statfs(DATA);const free=disk.bavail*disk.bsize;check('disk','磁盘空间',free>2*1024**3,`可用 ${(free/1024**3).toFixed(1)} GB`)}catch{check('disk','磁盘空间',true,'系统未返回容量，跳过')}
  let clonePreview='';
  const preflightReference=String(body.referenceText||context.benchmark?.referenceText||'').trim();
  let cachedCloneRun=false;
  if(body.deep===true&&wantsClone&&checks.every(x=>x.ok)&&preflightReference){
    const dir=path.join(BENCHMARKS,context.benchmark.id,'preflight');await fsp.mkdir(dir,{recursive:true});
    const text=String(body.testText||script||context.benchmark.transcript).slice(0,36); const out=path.join(dir,'克隆链路测试.wav');
    const sourceStat=await fsp.stat(context.benchmark.path);
    const signature=createHash('sha256').update(JSON.stringify({path:context.benchmark.path,mtime:sourceStat.mtimeMs,reference:preflightReference,text,model:CLONE_MODEL})).digest('hex');
    if(state.preflightCache?.signature===signature&&state.preflightCache?.passed&&fs.existsSync(state.preflightCache.preview||'')){
      clonePreview=state.preflightCache.preview;cachedCloneRun=true;check('cloneRun','原声克隆实测',true,'声音与文案未变化，复用已通过的克隆检查');
    }else{
      try{await createVoice(text,'clone',context.benchmark.path,preflightReference,dir);const generated=path.join(dir,'口播.wav');if(fs.existsSync(generated)){await fsp.copyFile(generated,out);clonePreview=out;state.preflightCache={signature,passed:true,preview:out,checkedAt:new Date().toISOString()};await saveState();check('cloneRun','原声克隆实测',true,'已生成短口播试听')}}catch(error){check('cloneRun','原声克隆实测',false,error.message)}
    }
  } else if(body.deep===true&&wantsClone&&!preflightReference) {
    check('cloneRun','原声克隆实测',false,'请填写与对标前8秒准确对应的参考文字');
  }
  return {passed:checks.every(x=>x.ok),checks,clonePreview,cachedCloneRun,checkedAt:new Date().toISOString()};
}

function srtTime(seconds) {
  const ms = Math.max(0, Math.round(seconds * 1000)); const h = Math.floor(ms / 3600000); const m = Math.floor(ms % 3600000 / 60000); const s = Math.floor(ms % 60000 / 1000); const x = ms % 1000;
  return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')},${String(x).padStart(3,'0')}`;
}

async function createVoice(text, mode, reference, referenceText, dir, refSegment) {
  const output = path.join(dir, '口播.wav');
  if(mode==='clone' && windowsCloneReady()){
    const ref=path.join(dir,'参考声音.wav');
    const result=await run(FFMPEG,['-y','-ss',String(refSegment?.start??0),'-i',reference,'-t',String(refSegment?refSegment.end-refSegment.start:8),'-vn','-ac','1','-ar','24000','-c:a','pcm_s16le',ref]);
    if(result.code!==0)throw Error('原片参考音频提取失败');
    const synth=await run(path.join(zipRuntime,'python/python.exe'),['-X','utf8',path.join(__dirname,'zipvoice_windows.py'),ref,refSegment?.text||referenceText,text,output]);
    if(synth.code!==0)throw Error('Windows 原声克隆失败：'+synth.stderr.slice(-500));
    return output;
  }
  if (mode === 'clone') {
    if (!fs.existsSync(CLONE_PYTHON) || !fs.existsSync(CLONE_SCRIPT)) throw new Error('没有找到3.3本地克隆引擎');
    if (!reference || !referenceText) throw new Error('克隆原声需要选择参考素材并填写对应参考文字');
    const ref = path.join(dir, '参考声音.wav');
    let r = await run(FFMPEG, ['-y', '-ss', '0', '-t', '8', '-i', reference, '-vn', '-ac', '1', '-ar', '24000', ref]);
    if (r.code !== 0) throw new Error('无法提取参考声音');
    r = await run(CLONE_PYTHON, [CLONE_SCRIPT, '--model', CLONE_MODEL, '--text', text, '--ref-audio', ref, '--ref-text', referenceText, '--output', output], { env: { ...process.env, HF_HUB_DISABLE_XET: '1' } });
    if (r.code !== 0) throw new Error(`克隆口播失败：${(r.stderr || r.stdout).slice(-280)}`);
    return output;
  }
  if (process.platform === 'darwin') {
    const aiff = path.join(dir, '口播.aiff'); let r = await run('say', ['-v', 'Tingting', '-r', '180', '-o', aiff, text]);
    if (r.code !== 0) throw new Error('系统配音失败');
    r = await run(FFMPEG, ['-y', '-i', aiff, '-ar', '48000', '-ac', '2', output]);
    if (r.code !== 0) throw new Error('配音格式转换失败'); return output;
  }
  if (process.platform === 'win32') {
    const script = "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Speech;$s=New-Object System.Speech.Synthesis.SpeechSynthesizer;$zh=$s.GetInstalledVoices()|Where-Object{$_.VoiceInfo.Culture.Name -like 'zh-*'}|Select-Object -First 1;if($zh){$s.SelectVoice($zh.VoiceInfo.Name)};$s.Rate=1;$s.SetOutputToWaveFile($env:SHOTFLOW_TTS_OUTPUT);$s.Speak($env:SHOTFLOW_TTS_TEXT);$s.Dispose()";
    const r = await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], { env: { ...process.env, SHOTFLOW_TTS_TEXT: text, SHOTFLOW_TTS_OUTPUT: output } });
    if (r.code !== 0) throw new Error(`Windows系统配音失败：${r.stderr.slice(-180)}`);
    return output;
  }
  throw new Error('当前系统暂不支持系统配音');
}

async function createClonedVoicesBatch(variants, reference, referenceText, dir) {
  if (!fs.existsSync(CLONE_PYTHON) || !fs.existsSync(CLONE_BATCH_SCRIPT)) throw new Error('批量原声克隆引擎未就绪');
  if (!reference || !referenceText) throw new Error('批量克隆需要对标视频和准确的参考文字');
  await fsp.mkdir(dir, { recursive: true });
  const ref = path.join(dir, '批量参考声音.wav');
  let result = await run(FFMPEG, ['-y','-hide_banner','-loglevel','error','-ss','0','-t','8','-i',reference,'-vn','-ac','1','-ar','24000',ref]);
  if (result.code !== 0) throw new Error('无法提取批量克隆参考声音');
  const jobs = variants.map((item, index) => ({ text: (item.plan || []).map(shot => shot.text).join(''), output: path.join(dir, `批量口播-${String(index+1).padStart(2,'0')}.wav`) }));
  const jobsFile = path.join(dir, '批量克隆任务.json');
  await fsp.writeFile(jobsFile, JSON.stringify(jobs, null, 2), 'utf8');
  result = await run(CLONE_PYTHON, [CLONE_BATCH_SCRIPT,'--model',CLONE_MODEL,'--ref-audio',ref,'--ref-text',referenceText,'--jobs-json',jobsFile], { env: { ...process.env, HF_HUB_DISABLE_XET: '1' } });
  if (result.code !== 0) throw new Error(`批量克隆口播失败：${(result.stderr||result.stdout).slice(-320)}`);
  if (jobs.some(job => !fs.existsSync(job.output))) throw new Error('批量克隆结果不完整');
  return jobs.map(job => job.output);
}

async function mediaDuration(file) { return (await probe(file)).duration; }

const styleJobs=new Map();
async function readSubtitleStyles(benchmark,region,samples,dir){
  const key=JSON.stringify([benchmark.path,benchmark.sourceFingerprint,region,samples]);
  if(!styleJobs.has(key))styleJobs.set(key,sampleStyles(benchmark,region,samples,dir).finally(()=>styleJobs.delete(key)));
  return styleJobs.get(key);
}
async function sampleStyles(benchmark,region,samples,dir){
  if(!fs.existsSync(OCR_PYTHON))return {};
  const key=createHash('sha256').update(JSON.stringify([benchmark.sourceFingerprint,region,samples,'outline-v1',fs.statSync(path.join(ROOT,'recognition_ocr.py')).mtimeMs])).digest('hex');
  const folder=path.join(DATA,'subtitle-style-cache');
  const saved=path.join(folder,key+'.json');
  if(benchmark.sourceFingerprint){
    const cached=await fsp.readFile(saved,'utf8').then(JSON.parse).catch(()=>null);
    if(cached&&Object.values(cached).every(x=>!x?.renderFont?.fontFile||fs.existsSync(x.renderFont.fontFile)))return cached;
  }
  const group=createHash('sha256').update(JSON.stringify([benchmark.sourceFingerprint,region,'outline-v1',fs.statSync(path.join(ROOT,'recognition_ocr.py')).mtimeMs])).digest('hex');
  const perCue=path.join(folder,'cues-'+group+'.json');
  const prev=benchmark.sourceFingerprint?await fsp.readFile(perCue,'utf8').then(JSON.parse).catch(()=>({})):{};
  samples=samples.filter(({key})=>!prev[key]?.verified||!prev[key].renderFont||prev[key].renderFont.fontFile&&!fs.existsSync(prev[key].renderFont.fontFile));
  if(!samples.length)return prev;
  const input=path.join(dir,'字幕样式采样.json'),output=path.join(dir,'字幕样式结果.json');
  await fsp.writeFile(input,JSON.stringify(samples.map(c=>({...c,allowOutline:true}))));
  try{
    const result=await run(OCR_PYTHON,[path.join(ROOT,'recognition_ocr.py'),'--input',benchmark.path,'--output',output,
      '--duration',String(benchmark.duration),'--region',JSON.stringify(region),'--style-samples',input]);
    if(result.code!==0)return {};
    const learned=JSON.parse(await fsp.readFile(output,'utf8'));
    await fsp.mkdir(folder,{recursive:true});
    Object.assign(prev,learned);
    if(benchmark.sourceFingerprint&&Object.keys(learned).length){
      await fsp.writeFile(perCue,JSON.stringify(prev),{mode:0o600}).catch(()=>{});
      await fsp.writeFile(saved,JSON.stringify(prev),{mode:0o600}).catch(()=>{});
    }
    return prev;
  }catch{return prev;}
  finally{await Promise.all([input,output].map(file=>fsp.rm(file,{force:true})));}
}

async function verifyRenderedSplices(task,benchmark,assets,audioReference){
  const dir=path.dirname(task.output);
  const input=path.join(dir,'逐帧质检输入.json');
  const record=JSON.parse(await fsp.readFile(task.manifest,'utf8'));
  const used=new Set(record.timeline.map(part=>part.sourceId).filter(Boolean));
  await fsp.writeFile(input,JSON.stringify({task,benchmark:benchmark.path,audio_reference:audioReference,
    assets:assets.filter(asset=>used.has(asset.id)).map(({id,path})=>({id,path}))}));
  try{
    const result=await run(OCR_PYTHON,[path.join(ROOT,'rendered-splice-audit.py'),'--input',input]);
    if(result.code!==0)throw Error('无法核验成片接缝：'+result.stderr.trim().split('\n').at(-1));
    const audit=JSON.parse(result.stdout);
    const auditFile=path.join(dir,'自动质检记录.json');
    await fsp.writeFile(auditFile,JSON.stringify(audit,null,2));
    if(!audit.cadence_ok)throw Error('逐帧复核发现成片时间戳异常');
    if(!audit.audio_payload_unchanged)throw Error('成片音轨与预期音源不一致');
    if(audit.suspect_frames.length){
      const first=audit.suspect_frames[0];
      throw Error(`逐帧复核发现 ${audit.suspect_frames.length} 帧与预期画面不同，首处 ${first.seconds.toFixed(3)} 秒`);
    }
    return auditFile;
  }finally{await fsp.rm(input,{force:true});}
}

async function readVideoTimeline(file){
  const result=await run(FFPROBE,['-v','error','-select_streams','v:0','-show_entries','packet=pts_time','-of','json',file]);
  if(result.code!==0)throw Error('无法复查成片画面时间戳');
  return (JSON.parse(result.stdout).packets||[]).map(packet=>Number(packet.pts_time)).sort((a,b)=>a-b);
}

async function actionReviewer(authorized){
  if(!authorized)return undefined;
  const apiKey=await arkKey();
  const {model}=await arkSettings();
  let unavailable=apiKey?'':'方舟尚未配置，无法确认动作完整，已保留原画';
  let serverFailures=0;
  const cacheRoot=path.join(DATA,'action-review-cache');
  const cacheVersion=createHash('sha256').update(fs.readFileSync(require.resolve('./library-vision'))).digest('hex');

  const priorApprovedReviews=['83c7e341c85cae142178c36d44d89941d55d7d21e3ffa56f1f3c04c9a07bb712',
    '9ae7c494dff8d4eb6aa510a6300cb0c7155345ee262d1f053b4d370f8b6c070f'];
  return async cut=>{
    const fingerprint=cut.benchmark.sourceFingerprint;
    const signature=cut.asset.signature;
    const cachePath=version=>path.join(cacheRoot,createHash('sha256').update(JSON.stringify([
      version,cut.benchmark.path,fingerprint,cut.asset.path,signature,cut.start,cut.end,cut.sourceStart,cut.script,cut.evidenceTimes,
    ])).digest('hex')+'.json');
    const cacheFile=fingerprint&&signature?cachePath(`${cacheVersion}:${model}`):null;
    if(cacheFile){
      try{
        const cached=JSON.parse(await fsp.readFile(cacheFile,'utf8'));
        if(cached.decision===null||(typeof cached.decision==='string'&&Date.now()-cached.time<6*60*60*1000))return cached.decision;
      }catch{}
      for(const version of priorApprovedReviews){
        try{
          const approved=JSON.parse(await fsp.readFile(cachePath(version),'utf8'));
          if(approved.decision===null)return null;
        }catch{}
      }
    }
    if(unavailable)return unavailable;
    try{
      const decision=await libraryVision.reviewAction(cut,{apiKey,model,
        inspect:async(file,start,duration)=>{
          const result=await run(FFMPEG,['-hide_banner','-threads','1','-filter_threads','1','-ss',start.toFixed(6),'-i',file,
            '-t',duration.toFixed(6),'-vf',"scale=256:-2,select='gt(scene,0.31)',showinfo",'-an','-f','null','-']);
          if(result.code!==0)throw Error('无法检查实际裁切区间');
          return [...result.stderr.matchAll(/pts_time:([0-9.]+)/g)].some(match=>Number(match[1])>0&&Number(match[1])<duration-1e-5);
        },
        readFrame:async(file,time)=>{
          const result=await run(FFMPEG,['-v','error','-threads','1','-filter_threads','1','-ss',time.toFixed(6),'-i',file,
            '-frames:v','1','-vf','scale=320:-2','-threads','1','-c:v','mjpeg','-f','image2pipe','pipe:1'],{binary:true});
          if(result.code!==0||!result.stdout.length)throw Error('无法读取实际裁切画面');
          return result.stdout;
        }});
      serverFailures=0;
      if(cacheFile){
        await fsp.mkdir(cacheRoot,{recursive:true}).then(()=>fsp.writeFile(cacheFile,JSON.stringify({decision,time:Date.now()}),{mode:0o600})).catch(()=>{});
      }
      return decision;
    }catch(error){
      const reason=`无法确认替换动作完整 · ${error.message}，已保留原画`;
      if(/方舟动作复核失败（HTTP 5\d{2}）/.test(error.message))serverFailures++;
      if(/HTTP (401|403|404|429)/.test(error.message)||serverFailures>=3)unavailable=reason;
      return reason;
    }
  };
}

async function finishedScope(context){
      const sources=products.sources(DATA,context.workspaceId,context.libraryRoot);
      const {raw:source,cube:stagedSource}=sources;
      const archiveNames=wholeTakes.folders;
      const archives=context.libraryRoot?[...new Set([...Object.values(archiveNames),
        ...wholeLibrary.directories(products.categoryRoot(context.libraryRoot)).map(d=>d.name)])]
        .map(name=>path.join(products.categoryRoot(context.libraryRoot),name)):[];
      const isArchiveFile=file=>Boolean(file&&archives.some(archive=>{
        const relative=path.relative(archive,file);
        return !relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative);
      }));
      const archivedScenes=(await Promise.all(archives.map(archive=>fsp.readFile(path.join(archive,'.出镜片段.json'),'utf8')
        .then(JSON.parse).catch(error=>{if(error.code==='ENOENT')return [];throw error;})))).flat();
      const isArchived=clip=>!sources.allowed(clip.file)||exclusions.blocked(context.workspaceId,clip)||isArchiveFile(clip.file)||archivedScenes.some(scene=>scene.source===clip.file&&
        Math.min(scene.end,clip.end)-Math.max(scene.start,clip.start)>.009);
      const jobs=currentWorkspaceItems(state.jobs).filter(j=>j.type.startsWith('finished-materials-'));
      const finishedAssets=context.assets.filter(asset=>asset.id.startsWith('mediakit-finished-')&&fs.existsSync(asset.path));
      const priorDuplicateOwners=new Map([...jobs].reverse().flatMap(j=>j.result?.duplicates||[]).map(clip=>[clip.id,clip.duplicateOf]));
      const lastFailures=new Map([...jobs].reverse().filter(j=>j.type==='finished-materials-import')
        .flatMap(j=>j.result?.failures||[]).map(item=>[item.id,item.error]));
      const qualityHeldIds=[...lastFailures].filter(([,error])=>
        !/(连接火山|超时|timeout|fetch failed|上传片段失败|火山结果下载|HTTP (408|429|5\d{2}))/i.test(error)).map(([id])=>id);
      const qualityHeld=new Set(qualityHeldIds);
      const existingClip=(clip,includeParent=true)=>{
        const owner=priorDuplicateOwners.get(clip.id);
        return finishedAssets.find(asset=>asset.id==='mediakit-finished-'+clip.id||
          (includeParent&&asset.source?.parentId===clip.id)||finishedDuplicates.sameWindow(clip,asset.source)||
          (owner&&(asset.id===owner||asset.id==='mediakit-finished-'+owner||asset.source?.parentId===owner)));
      };
  return {sources,source,stagedSource,archiveNames,archives,isArchiveFile,isArchived,archivedScenes,jobs,finishedAssets,existingClip,qualityHeldIds,qualityHeld};
}

async function importRunner({context,scope,body,plan,queue,reference,paused,approved=new Map()}){
  const {jobs,finishedAssets,isArchived,existingClip}=scope;
        const readFrames=frameReader({run,ffmpeg:FFMPEG,readTimeline:readVideoTimeline});
        const limiter=require('./vision-runtime').governor();
        const cachedOnly=!approved.size;
        const prepare=body.preparePaid===true&&cachedOnly;
        const apiKey=await mediaKitKey();
        const receipts=new Map();
        const needsRepair=queue.some(c=>c.overlay!==false);
        const history=needsRepair?await require('./finished-review-cache').loadHistory(path.join(OUTPUTS,context.workspaceId)):null;
        if(!fs.existsSync(OCR_PYTHON))throw Error('请先配置本地字幕质检组件');
        if(needsRepair&&!cachedOnly&&!apiKey)throw Error('请先配置 MediaKit API Key');
        const reviewKey=await arkKey();
        if(needsRepair&&!reviewKey)throw Error('请配置火山方舟，用于复核去字幕后的画面');
        const {model}=await arkSettings();
        if((state.workspaceId||'default')!==context.workspaceId||state.libraryRoot!==context.libraryRoot)throw Error('产品素材库已切换，请重新选择');
        const existing=jobs.find(j=>['queued','running'].includes(j.status));
        if(existing)throw Error('素材处理正在运行，请稍候');
        const resumes=jobs.find(job=>job.id===body.resumedFrom&&job.type==='finished-materials-import'&&
          job.analysisId===plan.id&&job.status==='failed');
        if(resumes&&Array.isArray(body.resumePriorityIds)){
          const inFlight=new Set(body.resumePriorityIds);
          const recoverCuts=new Set(resumes.result?.failures?.filter(item=>/有画面切换|原片字幕边界证据不足/.test(item.error)).map(item=>item.id));
          const priority=clip=>inFlight.has(clip.id)?2:recoverCuts.has(clip.id)?1:0;
          queue.sort((a,b)=>priority(b)-priority(a));
        }
        const localCheck=finishedMaterials.limitLocalChecks(2);
        const checkSubtitles=args=>localCheck(()=>run(OCR_PYTHON,args));
        const fingerprint=(file,range)=>localCheck(()=>finishedDuplicates.videoFingerprint(file,range,
          {ffmpeg:FFMPEG,run,cache:path.join(DATA,'video-fingerprints-v1')}));
        const originalFingerprints=new Map(), finishedFingerprints=new Map();
        const takeReview=createPictureReview({ffmpeg:FFMPEG,run,cacheRoot:path.join(DATA,'thumb-cache')});
        const knownTakes=context.assets.filter(a=>!a.creatorAudio&&!a.offline&&a.enabled&&a.path&&fs.existsSync(a.path)&&
          (a.id.startsWith('mediakit-finished-')||a.segments?.some(s=>s.overlay===false)))
          .map(a=>({id:a.id,file:a.path,start:0,frames:Math.round(a.duration*30)}));
        const descriptors=new Map();
        const describe=(file,range,id)=>{
          if(!descriptors.has(id))descriptors.set(id,finishedDuplicates.visualSequence(file,range,
            {run,ffmpeg:FFMPEG,cache:path.join(DATA,'intake-visual-v1')}));
          return descriptors.get(id);
        };
        const proposed=[];
        async function findRepeat(clip){
          const raw={file:clip.file,start:Math.round(clip.start*30),frames:Math.round((clip.end-clip.start)*30)};
          let frames;
          const sequence=()=>frames||=describe(clip.file,clip,'clip:'+clip.id);
          for(const known of knownTakes){
            if(Math.abs(raw.frames-known.frames)<=1&&await takeReview.sameTake(raw,known))return known.id;
            if(!(prepare||approved.has(clip.id)&&!body.resumeOnly)||Math.max(raw.frames,known.frames)>3*Math.min(raw.frames,known.frames))continue;
            if(finishedDuplicates.nearTake(await sequence(),await describe(known.file,null,known.id)))return known.id;
          }
          if(prepare){
            const visual=await sequence();
            const other=proposed.find(item=>item.id!==clip.parentId&&finishedDuplicates.nearTake(visual,item.visual));
            if(other)return other.id;
          }
        }
        async function stageOffer(clip,region,parentId,expanded,step){
          if(!prepare&&!expanded)throw Error('需确认新去字幕任务');
          if(paused||!reviewKey)throw Error('方舟待重试，尚未提交去字幕');
          await step(12,'收费前复核实际区间、起手、过程和结果');
          // Analyse the exact interval at higher density than the first pass.
          const [observation]=await limiter.perform(()=>libraryVision.analyzeAsset({path:clip.file},{
            product:context.workspaceName,apiKey:reviewKey,model,readFrames,readFrame:finishedMaterialFrame,
            finished:true,precise:true,ranges:[{start:clip.start,end:clip.end}]}));
          const verified=intakeReview.validatePrecise(clip,observation);
          const item=intakeReview.offer(verified,region,context.workspaceId,plan.id,parentId,expanded);
          const visual=await describe(clip.file,clip,'clip:'+clip.id);
          const other=proposed.find(entry=>finishedDuplicates.nearTake(visual,entry.visual));
          if(other)throw finishedDuplicates.duplicateError(other.id);
          proposed.push({id:clip.id,visual});
          return {id:clip.id,saved:[],duplicates:[],failures:[],pending:[item]};
        }
        async function checkCurrent(clip){
          if((state.workspaceId||'default')!==context.workspaceId||state.libraryRoot!==context.libraryRoot||
              isArchived(clip)||await exclusions.blockedFile(context.workspaceId,clip.file))
            throw Error('工作区、归档或来源状态已变化，已停止处理');
          const stat=await fsp.stat(clip.file);
          if(`${stat.size}:${stat.mtimeMs}`!==clip.signature)throw Error('原片已变动，需重新拆解');
        }
        async function recut(clip,ranges,step){
          const children=await limiter.perform(()=>libraryVision.analyzeAsset({path:clip.file},{
            product:context.workspaceName,apiKey:reviewKey,model,readFrames,readFrame:finishedMaterialFrame,finished:true,precise:true,ranges}));
          const candidates=children.filter(child=>!child.protectedOverlap&&!isArchived({...child,file:clip.file}))
            .map(child=>({...clip,...child,actions:child.actions||[],parentId:clip.id,id:createHash('sha256')
              .update(JSON.stringify([clip.file,clip.signature,child.start,child.end])).digest('hex').slice(0,24)}));
          const {ordered:recovered}=prioritizeFinishedClips(candidates,context,reference);
          if(!recovered.length)throw Error('重裁后未识别到动作完整且字幕可安全处理的子段');
          return finishedMaterials.recoverChildren(recovered,(child,index)=>processClip(child,
            (progress,message)=>step((index+progress/100)/recovered.length*100,
              `子段 ${index+1}/${recovered.length} · ${message}`),clip.id));
        }
        const candidateFiles=new Map(finishedMaterials.intakeClips(plan.result).map(clip=>[clip.name,clip.file]));
        async function processClip(clip,step,parentId){
            const approval=approved.get(clip.id);
            if(approval)parentId=approval.parentId;
            await checkCurrent(clip);
            const dir=path.join(OUTPUTS,context.workspaceId,'成片批量拆解',clip.id);
            await step(2,'准备片段');
            const existing=existingClip(clip,!parentId);
            if(existing)throw finishedDuplicates.duplicateError(existing.id);
            const resumeRegion=approval?.region;
            const cuts=resumeRegion?[]:await localCheck(()=>findFinishedCuts(clip));
            if(cuts.length){
              if(parentId||!reviewKey||paused||body.localRecovery)throw Error(`片段第 ${cuts[0].toFixed(2)} 秒有画面切换，需重新拆解`);
              await step(3,'按画面切点重裁并识别完整动作');
              const ranges=libraryVision.windowsFromCuts(clip.end-clip.start,cuts)
                .filter(range=>range.end-range.start>=.65)
                .map(range=>({start:clip.start+range.start,end:clip.start+range.end}));
              return recut(clip,ranges,step);
            }
            const originalHash=await fingerprint(clip.file,clip);
            return finishedMaterials.reserveFingerprint(originalFingerprints,originalHash,finishedDuplicates.duplicateError,
              async()=>{
                const repeat=await localCheck(()=>findRepeat(clip));
                if(repeat)throw finishedDuplicates.duplicateError(repeat);
                return processUniqueClip(clip,step,parentId,dir,resumeRegion);
              }).catch(error=>{
                if(!error.subtitleParts)throw error;
                // Release the parent fingerprint before entering the children.
                return recut(clip,intakeReview.subranges(clip,error.subtitleParts),step);
              });
        }
        async function processUniqueClip(clip,step,parentId,dir,resumeRegion){
            await fsp.mkdir(dir,{recursive:true});
            let output,cloudTaskId,repairLabel;
            let needsErase=!!resumeRegion||clip.overlay!==false;
            if(!needsErase){
              await step(4,'检查原画是否有漏识别的字幕');
              const checked=await checkSubtitles([path.join(ROOT,'finished_subtitle_region.py'),FFMPEG,clip.file,
                String(clip.start),String(clip.end-clip.start),'null']);
              if(checked.code!==0){
                if(!checked.stderr.includes('原画仍可读到口播字幕'))throw Error('无法确认片段无字幕');
                needsErase=true;
              }
            }
            if(needsErase){
              if((!cachedOnly&&!apiKey)||!reviewKey)throw Error('请配置火山去字幕和方舟复核密钥');
              await step(3,'定位原字幕及描边');
              const open=await intakeReview.openReceipt(dir,clip.id);
              let region=open?.region||resumeRegion;
              if(!region){
                const located=await checkSubtitles([path.join(ROOT,'finished_subtitle_region.py'),FFMPEG,clip.file,
                  String(clip.start),String(clip.end-clip.start),JSON.stringify({hint:clip.region||null})]);
                if(located.code!==0)throw Error(located.stderr.split('ValueError:').at(-1).trim().slice(-165)||'无法定位原字幕');
                region=JSON.parse(located.stdout);
                if(region.parts){
                  if(parentId||paused||body.localRecovery)throw Error('字幕多次移位，需重新核对完整动作');
                  await step(6,'按字幕位置变化分段，逐段核对动作完整性');
                  throw Object.assign(Error('按移动字幕重裁'),{subtitleParts:region.parts});
                }
              }
              const approval=approved.get(clip.id);
              for(let attempt=0;attempt<2;attempt++){
                const version=intakeReview.regionHash(region);
                const repair=path.join(dir,version);
                const record=path.join(repair,'火山结果.json');
                const exact=await cachedFinishedRepair(repair);
                const receipt=fs.existsSync(path.join(repair,'火山任务.json'));
                const previous=exact||(!receipt&&attempt===0&&!approval?.expanded?
                  (await cachedFinishedRepair(dir)||await olderRepair(dir,repair)):null);
                const canPay=!!approval&&body.cachedOnly!==true&&body.resumeOnly!==true&&attempt===0&&
                  version===intakeReview.regionHash(approval.region)&&!open;
                if(!previous&&!receipt&&!canPay){
                  if(!prepare&&!approval)throw Error('需确认新去字幕任务');
                  return stageOffer(clip,region,parentId,attempt>0,step);
                }
                if(!previous&&!apiKey)throw Error('请先配置 MediaKit API Key 以查询原任务');
                await fsp.mkdir(repair,{recursive:true});
                await fsp.writeFile(path.join(repair,'字幕框.json'),JSON.stringify(region));
                const result=previous||await mediaKit.erase({apiKey,dir:repair,source:clip.file,
                  start:clip.start,end:clip.end,region,model:intakeReview.MODEL,token:clip.id+version,report:step,run,probe,ffmpeg:FFMPEG,
                  allowSubmit:canPay,checkCurrent:()=>checkCurrent(clip),
                  onAccepted:async({id,resumed})=>{
                    receipts.set(id,{id,clipId:clip.id,resumed,status:'running'});
                    await step.release?.();
                  },
                  onCompleted:async({id,billedSeconds})=>{
                    receipts.set(id,{...receipts.get(id),status:'completed',billedSeconds});
                  }});
                if(receipts.has(result.cloudTaskId))Object.assign(receipts.get(result.cloudTaskId),
                  {status:'completed',billedSeconds:result.billedSeconds});
                if(result!==previous)await fsp.writeFile(record,JSON.stringify(result));
                const held=history?.declinedTask(result.cloudTaskId);
                if(held)throw Error('历史质检已拦截此处理结果 · '+held);
                const [a,b]=await Promise.all([readVideoTimeline(result.original),readVideoTimeline(result.output)]);
                if(!a.length||a.length!==b.length||a.some((t,n)=>!Number.isFinite(t)||!Number.isFinite(b[n])||
                  (n>0&&(t<=a[n-1]||b[n]<=b[n-1]))||
                  Math.abs((t-a[0])-(b[n]-b[0]))>.003))throw Error('火山处理后帧数或时间戳变化');
                await step(89,'检查字幕残留和画面变化');
                const check=await checkSubtitles([path.join(ROOT,'finished_material_audit.py'),FFMPEG,result.original,result.output,JSON.stringify(region)]);
                if(check.code!==0)throw Error(check.stderr.split('ValueError:').at(-1).trim().slice(-165)||'字幕质量检查失败');
                const {expandedRegion}=JSON.parse(check.stdout);
                if(expandedRegion){
                  if(attempt>0||approval?.expanded)throw Error('扩框补擦后仍有框外口播残字');
                  await step(90,'找到框外口播残字，检查扩框缓存与费用');
                  region=expandedRegion;
                  continue;
                }
                await step(92,'复核字幕区与动作完整性');
                const verification=path.join(repair,'画面复核通过');
                const saved=exact&&await fsp.readFile(verification,'utf8').then(JSON.parse).catch(()=>null);
                const digest=createHash('sha256').update(await fsp.readFile(result.output)).digest('hex');
                if(!saved?.repairLabel?.action||saved.cloudTaskId!==result.cloudTaskId||
                   saved.digest!==digest||saved.policy!=='intake-v2'){
                  if(paused)throw Error('方舟待重试，已保留去字幕结果');
                  const review=await limiter.perform(()=>libraryVision.reviewAction({benchmark:{path:result.original},asset:{path:result.output},
                    // reviewAction samples at end minus one 30 fps frame. Include the actual tail.
                    start:0,end:Math.min(a.at(-1)-a[0],b.at(-1)-b[0])+1/30,sourceStart:0,
                    script:[{visual:clip.description,stage:clip.stage}],repairReview:true},
                    {apiKey:reviewKey,model,inspect:async()=>false,readFrames,readFrame:finishedMaterialFrame,
                     onRepairLabel:label=>{repairLabel=label}}));
                  if(review)throw Error(review.replace('，已保留原画',''));
                  await fsp.mkdir(repair,{recursive:true});
                  if(!previous||exact)await fsp.writeFile(verification,JSON.stringify({repairLabel,cloudTaskId:result.cloudTaskId,digest,policy:'intake-v2'}));
                }else{
                  repairLabel=saved.repairLabel;
                }
                output=result.output;
                cloudTaskId=result.cloudTaskId;
                break;
              }
            }else{
              output=path.join(dir,'干净片段.mp4');
              const result=await run(FFMPEG,['-v','error','-y','-ss',String(clip.start),'-i',clip.file,'-t',String(clip.end-clip.start),'-map','0:v:0','-map','0:a:0?','-c:v','libx264','-preset','veryfast','-threads','2','-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart',output]);
              if(result.code!==0)throw Error('无法截取干净片段');
            }
            await checkCurrent(clip);
            await step(97,'检查入库画面是否重复');
            const finalHash=await fingerprint(output);
            const label=repairLabel||clip;
            return finishedMaterials.reserveFingerprint(finishedFingerprints,finalHash,finishedDuplicates.duplicateError,async()=>{
              const asset=await importCleanSegment({id:'finished-'+clip.id,workspaceId:context.workspaceId,
                result:{output,sourceName:clip.name,sourceFile:clip.file,start:clip.start,end:clip.end,cloudTaskId,parentId}},
                {folder:'成片处理后素材',stage:label.stage,label:label.action,description:label.description,tags:label.action},
                {libraryRoot:context.libraryRoot,action:label.action,sourceClip:clip});
              knownTakes.push({id:asset.id,file:asset.path,start:0,frames:Math.round(asset.duration*30)});
              return {id:asset.id,name:asset.name,path:asset.path,start:clip.start,end:clip.end};
            });
        }
        return async report=>{
          if(finishedAssets.length)await report(2,'核对已入库素材，避免重复处理');
          await Promise.all(finishedAssets.map(async asset=>{
            const source=asset.source, file=source&&(source.file||candidateFiles.get(source.name));
            const [final,raw]=await Promise.all([
              fingerprint(asset.path).catch(()=>null),
              file&&Number.isFinite(source.start)&&Number.isFinite(source.end)
                ?fingerprint(file,source).catch(()=>null):null
            ]);
            if(final&&!finishedFingerprints.has(final))finishedFingerprints.set(final,asset.id);
            if(raw&&!originalFingerprints.has(raw))originalFingerprints.set(raw,asset.id);
          }));
          const attach=partial=>({...partial,receipts:[...receipts.values()]});
          const result=await finishedMaterials.importBatch(queue,processClip,
            (progress,msg,partial)=>report(progress,msg,partial?attach(partial):undefined),
            {maxInFlight:approved.size?24:finishedMaterials.MAX_PARALLEL_IMPORTS});
          return attach(result);
        };
}

function matchCurrent(context){return frameRun.matching(context,matchLocal)}
function matchLocal(context){
  const scenes=context.productionScenes.map(s=>({...s,retainOriginal:s.retainOriginal||lockedSource({id:s.id,sourceRange:s},context.originalLocks||[])}));
  const match=list=>storyboardEngine.matchScenes(list,context.assets,{original:true,automatic:true,rebuildSubtitles:true,
    useOriginalTiming:true,chatCutByScene:context.chatCutByScene});
  const first=match(scenes);
  if(!context.timingReport)return first;
  const derived=recoverTiming(scenes,planner.groupsFor(first,context),context,context.timingReport);
  if(derived===scenes)return first;
  // Subtitle alignment may move unlocked boundaries. Count the shots against
  // the user's unmodified storyboard, not the caption-repaired cuts.
  context.originalScenes??=scenes.map(({id,start,end})=>({id,start,end}));
  context.productionScenes=derived;
  return match(derived);
}
// Only the PH studio can create an automatic offer. The browser never sends
// a source path, rectangle, amount or approval key to this route.
async function phRefill(context,plan,scope,reference,priority,allow){
  if(!phMode.isStudio(context)||!plan||plan.result.libraryRoot!==context.libraryRoot)return;
  const stateMatches=()=>context.workspaceId===state.workspaceId&&context.libraryRoot===state.libraryRoot&&context.benchmark?.id===state.benchmark?.id;
  const busy=()=>state.jobs.find(j=>j.workspaceId===context.workspaceId&&j.type.startsWith('finished-materials-')&&['running','queued'].includes(j.status));
  if(!stateMatches()||busy())return;
  const {rank,prep}=require('./ph-refill');
  const feed=workflowContext();
  await v9.applyScope(feed,{materialScope:'all'},exclusions);
  feed.reviewHolds=await require('./review-holds').load(DATA);
  const groups=(await stock.scan(feed,await phResources(true))).groups;
  const prior=new Set(scope.jobs.flatMap(j=>[...j.phExamined||[],...j.phApproved?.map(x=>x.parentId||x.clip?.id)||[],...j.result?.duplicates?.map(x=>x.id)||[],...j.result?.pending?.map(x=>x.parentId||x.clip?.id)||[]]));
  const clips=finishedMaterials.intakeClips(plan.result).filter(c=>!scope.existingClip(c)&&scope.sources.belongs(c.file)&&!scope.isArchived(c)&&
    !scope.qualityHeld.has(c.id)&&!prior.has(c.id));
  const targetIds=reference.focused&&new Set(priority.map(c=>c.id));
  const queue=rank(targetIds?clips.filter(c=>targetIds.has(c.id)):clips,groups,context.benchmark,priority);
  if(!queue.length||busy()||!stateMatches())return;
  const checkDisk=async()=>v9.checkSpace(await v9.space(DATA,6000,'1080'));
  let task;
  const runner=async report=>{
    const run=async(list,approved,step)=>{
      const runner=await importRunner({context:feed,scope,body:{preparePaid:!approved.size,cachedOnly:!approved.size},
        plan,queue:list,reference,paused:false,approved});
      return runner(step);
    };
    const result=await prep({queue,run,report,groups,current:stateMatches,allow,checkDisk,
      record:async picked=>{
        task.phApproved=picked;await saveState();
      }});
    const delayed=new Set((result.failures||[]).filter(x=>/超时|限流|额度|未配置|网络|连接|暂时|timeout|fetch failed|HTTP (?:401|403|429|5\d\d)/i.test(x.error)).map(x=>x.id));
    task.phExamined=queue.map(c=>c.id).filter(id=>!delayed.has(id));
    if(result.saved?.length&&stateMatches()){
      const latest=workflowContext();await v9.applyScope(latest,{materialScope:'all'},exclusions);
      latest.reviewHolds=feed.reviewHolds;
      const verified=await stock.scan(latest,{...await phResources(),recoverSpeech:true});
      result.stock={ready:verified.ready,goal:verified.goal,reviewed:verified.reviewed,total:verified.total};
      estimates.clear();
    }
    return result;
  };
  task=await createBackgroundJob('finished-materials-import',runner,{analysisId:plan.id,phBatch:true,inputIds:queue.map(c=>c.id)});
  return task;
}
async function refillCurrent(context,gaps,paused,store,report,body={},search={}){
  const summary={pending:[],imported:0,scanned:0,attempted:0,failures:[],duplicates:0};
  const current=()=>context.workspaceId===(state.workspaceId||'default')&&context.libraryRoot===state.libraryRoot&&context.benchmark?.id===state.benchmark?.id;
  if(!current()||!context.libraryRoot||!gaps.length||clearedLibraryRoot())return {summary};
  if(!unified&&phMode.isStudio(context)&&await require('./ph-transfer').sync(state,DATA))await saveState();
  const scope=await finishedScope(context);
  if(scope.jobs.some(j=>['running','queued'].includes(j.status)))return {summary:{...summary,note:'素材库已有任务，保留补料队列'}};
  let plan=scope.jobs.find(j=>j.type==='finished-materials-analysis'&&j.status==='completed'&&j.result?.libraryRoot===context.libraryRoot);
  // Generating a film must never start a bulk source analysis. Even when
  // duration is sufficient, a failed splice can still leave a gap.
  const focused=unified||!!search.focused&&phMode.isStudio(context);
  const reference={checkedGaps:gaps,requestedCount:phMode.target(unified?search.remaining||body.requestedOutputCount||1:body.requestedOutputCount||5),
    focused,localRecovery:unified};
  summary.focused=focused;
  // The clip id includes path, source signature and exact range. Reuse only
  // definitive failures under this policy. Explicit user retries stay available.
  const held=new Map();
  for(const j of currentWorkspaceItems(state.jobs)){
    if(j.type!=='render-batch'||j.status!=='completed'||j.recipe?.version!==require('./public/delivery').VERSION)continue;
    for(const f of j.result?.replenishment?.failures||[]){
      if(f.id&&!held.has(f.id)&&/^(候选动作未通过完整性复核|全画面未找到可安全擦除|擦除区仍检测到文字)/.test(f.error))held.set(f.id,f);
    }
  }
  summary.reusedFailures=0;
  const previousFailure=await require('./finished-review-cache').loadHistory(path.join(OUTPUTS,context.workspaceId));
  const preferred=[];
  const seen=new Set();
  const scanned=new Set();
  const recoveryDir=path.join(OUTPUTS,context.workspaceId,'成片批量拆解');
  const receipts=new Map();
  async function repairStatus(id){
    if(!receipts.has(id)){
      const root=path.join(recoveryDir,id);
      const versions=await fsp.readdir(root).catch(()=>[]);
      const has=name=>versions.includes(name)||versions.some(v=>fs.existsSync(path.join(root,v,name)));
      receipts.set(id,{cached:has('火山结果.json'),verified:paused&&has('画面复核通过')});
    }
    return receipts.get(id);
  }
  async function recover(){
    if(!plan||!current())return;
    const intake=finishedMaterials.intakeClips(plan.result).filter(c=>!seen.has(c.id)&&!scope.existingClip(c)&&scope.sources.belongs(c.file)&&
      !scope.qualityHeld.has(c.id)&&!scope.isArchived(c)&&(!phMode.isStudio(context)||(!phMode.held(c)&&!phMode.sameReference(c,context.benchmark)&&!phMode.sameReference({path:c.file},context.benchmark)))&&!/^镜策-/.test(c.name));
    for(const clip of intake)scanned.add(clip.id);
    summary.scanned=scanned.size;
    // A paid candidate must not crowd out a usable local alternative.
    // File presence only sets priority. importRunner still checks signatures,
    // subtitle regions, quality receipts and duplicates before admission.
    const readyIds=unified?new Set(intake.filter(c=>c.overlay===false).map(c=>c.id)):undefined;
    if(readyIds){
      const folders=new Set(await fsp.readdir(recoveryDir).catch(()=>[]));
      for(const clip of intake){
        if(!folders.has(clip.id)||readyIds.has(clip.id))continue;
        const status=await repairStatus(clip.id);
        if(status.cached&&(!paused||status.verified))readyIds.add(clip.id);
      }
    }
    const {matched}=prioritizeFinishedClips(intake,context,{...reference,readyIds});
    const queue=[];
    for(const c of matched){
      seen.add(c.id);
      const past=await previousFailure(c);
      if(past||held.has(c.id)){
        summary.failures.push(past||held.get(c.id));summary.reusedFailures++;
        continue;
      }
      const {cached,verified}=await repairStatus(c.id);
      if(cached&&paused&&!verified){
        summary.failures.push({id:c.id,name:c.name,start:c.start,end:c.end,action:c.action,error:'方舟待重试，已保留去字幕结果'});
        continue;
      }
      if(c.overlay===false||cached)queue.push(c);
      else {
        preferred.push(c);
        summary.pending.push({id:c.id,name:c.name,start:c.start,end:c.end,action:c.action,description:c.description});
      }
    }
    if(!queue.length)return;
    const runner=await importRunner({context,scope,body:{cachedOnly:true,localRecovery:unified},plan,queue,reference,paused});
    const imported=await runner((_,msg)=>report(55,'回收可复用片段 · '+msg));
    summary.attempted+=queue.length;
    summary.imported+=imported.saved.length;
    summary.importedIds=[...new Set([...(summary.importedIds||[]),...imported.saved.map(item=>item.id)])];
    summary.importedSeconds=activeLibraryAssets().filter(a=>summary.importedIds.includes(a.id))
      .reduce((n,a)=>n+a.duration,0);
    summary.duplicates+=imported.duplicates.length;
    for(const f of imported.failures){
      const c=queue.find(c=>c.id===f.id);
      if(c&&/需确认新去字幕任务/.test(f.error))summary.pending.push({id:c.id,name:c.name,start:c.start,end:c.end,action:c.action,description:c.description});
      else summary.failures.push(f);
    }
    if(imported.saved.length&&current()){
      context.assets=[...activeLibraryAssets(),...context.assets.filter(a=>a.creatorAudio)];
      await v9.applyScope(context,{materialScope:context.materialScope},exclusions);
      if(context.story)await require('./local-overlay').attach(context,DATA);
      if(phMode.isStudio(context)){
        await stock.enrich(context,await phResources(true));
        context.assets=context.assets.filter(a=>!phMode.sameReference(a,context.benchmark));
      }
    }
  }
  await recover();
  const raw=fs.existsSync(scope.source)?await walkVideos(scope.source,context.workspaceId):[];
  const files=[...new Set(raw.map(scope.sources.canonical))]
     .filter(file=>scope.sources.allowed(file)&&!scope.isArchiveFile(file)&&!/^镜策-/.test(path.basename(file)));
  const inputs=plan?finishedMaterials.retryInputs(files,plan.result,{autoRefill:true,archivedScenes:scope.archivedScenes}):files;
  summary.awaitingFiles=inputs.length;
  if(inputs.length&&!paused&&current()){
    // A shortage never waits for uncached, full-length source analysis.
    // Cached clips still pass the usual eligibility, caption and action checks.
    const apiKey=focused?undefined:await arkKey();
    if(focused||apiKey){
      const analysis=await finishedMaterials.analyze(files,context,{...cacheSettings(),sourceHitsOnly:focused,autoRefill:true,archivedScenes:scope.archivedScenes,apiKey,model:store.model,probe,previous:plan?.result,
        report:(_,msg)=>report(56,msg),excludeRange:(file,range)=>scope.isArchived({...range,file}),
        readFrame:finishedMaterialFrame,readFrames:store.readFrames,controller:store.controller,inspect:async file=>{
          const output=await run(FFMPEG,['-hide_banner','-threads','1','-filter_threads','1','-i',file,
            '-vf',"scale=320:-2,select='gt(scene,0.24)',showinfo",'-an','-f','null','-']);
          if(output.code!==0)throw Error('无法检测成片切点');
          return [...output.stderr.matchAll(/pts_time:([0-9.]+)/g)].map(m=>Number(m[1]));
        }});
      if(focused&&analysis.unprocessedFiles){
        summary.deferredFiles=analysis.unprocessedFiles;
        summary.note='已查本地记录，未拆解的长视频可在素材库单独处理';
      }
      if(current()&&analysis.unprocessedFiles<inputs.length){
        const now=new Date().toISOString();
        plan={type:'finished-materials-analysis',id:Date.now()+'-'+randomUUID().slice(0,8),status:'completed',workspaceId:context.workspaceId,
          source:plan?.source||scope.source,result:analysis,createdAt:now,updatedAt:now,finishedAt:now,progress:100};
        state.jobs.unshift(plan);await saveState();
        summary.awaitingFiles=analysis.unprocessedFiles+analysis.failures.length;
        await recover();
      }
    }
  }
  if(phMode.isStudio(context)&&current()&&body.phAutoIntake===true&&!store.controller.paused&&plan){
    const task=await phRefill(context,plan,await finishedScope(context),reference,preferred,true);
    if(task){summary.phJobId=task.id;summary.note='已启动本品补料，质检入库后自动续做'}
  }
  summary.analysisId=plan?.id;
  if(context.frameworkMode&&summary.imported&&current())context.inventoryKey=await frameRun.inventoryKey(context);
  return {summary,matched:summary.imported&&current()?matchCurrent(context):undefined};
}

async function jointProduction(body,context,report,continuation){
  return require('./production-metrics').measure(metrics=>runJoint(body,context,report,metrics,continuation));
}
async function indexNewAssets({workspace,assets,product,apiKey,model,progress,limiter=require('./vision-runtime').governor()}){
  const saved=[],failures=[];
  const readBatch=frameReader({run,ffmpeg:FFMPEG,readTimeline:readVideoTimeline});
  for(const [index,asset] of assets.entries()){
    const currentAsset=activeLibraryAssets().find(x=>x.id===asset.id&&x.signature===asset.signature&&x.enabled);
    if(workspace!==(state.workspaceId||'default')||!currentAsset)continue;
    // A queued analysis may have completed while this job was waiting.
    if(currentAsset.vision||currentAsset.segments?.length){
      Object.assign(asset,structuredClone(currentAsset));
      continue;
    }
    await progress(index/assets.length*95,`正在识别第 ${index+1}/${assets.length} 条素材`);
    try{
      const stat=await fsp.stat(asset.path);
      if(asset.signature&&asset.signature!==stat.size+':'+stat.mtimeMs)throw Error('文件已变化，请重新扫描');
      const segments=await limiter.perform(()=>libraryVision.analyzeAsset(asset,{product,apiKey,model,readFrames:readBatch,
        inspect:async file=>{
          const result=await run(FFMPEG,['-hide_banner','-threads','1','-filter_threads','1','-i',file,'-vf',"scale=320:-2,select='gt(scene,0.30)',showinfo",'-an','-f','null','-']);
          if(result.code!==0)throw Error('无法检测素材切点');
          return [...result.stderr.matchAll(/pts_time:([0-9.]+)/g)].map(match=>Number(match[1]));
        },
        readFrame:async(file,time)=>{
          const result=await run(FFMPEG,['-v','error','-threads','1','-filter_threads','1','-ss',time.toFixed(3),'-i',file,'-frames:v','1','-vf','scale=320:-2','-threads','1','-c:v','mjpeg','-f','image2pipe','pipe:1'],{binary:true});
          if(result.code!==0||!result.stdout.length)throw Error('无法读取素材画面');
          return result.stdout;
        }
      }));
      const current=(state.workspaceId||'default')===workspace;
      const collection=current?state.assets:state.assetsByWorkspace?.[workspace]||[];
      const latest=collection.find(item=>item.id===asset.id&&item.signature===asset.signature);
      if(!latest||latest.segments?.length)throw Error('素材已修改或移出素材库');
      const description=clipDescription(segments);
      Object.assign(latest,{segments,description:latest.description||description,visionFailure:undefined,
        vision:{model,indexedAt:new Date().toISOString()}});
      if(unified)frameRun.indexAsset(latest);
      if(latest!==asset)Object.assign(asset,structuredClone(latest));
      estimates.clear();frameBases.clear();
      await saveState();
      saved.push({id:latest.id,name:latest.name,segments:segments.length});
    }catch(error){
      failures.push({name:asset.name,error:error.message});
      const list=workspace===(state.workspaceId||'default')?state.assets:state.assetsByWorkspace?.[workspace]||[];
      const failed=list.find(a=>a.id===asset.id&&a.signature===asset.signature);
      if(failed&&!failed.vision&&!failed.segments?.length){
        failed.visionFailure=true;
        await saveState();
      }
      if(limiter.paused||/HTTP (401|403|404|429)/.test(error.message))break;
    }
  }
  return {saved,failures};
}

async function runJoint(body,context,report,metrics,continuation){
  const {benchmark}=context;
  if(body.matchingStrategy==='adaptive'||!body.replacementPreview&&body.originalCoverageRange){
    if(!context.phCaptionEvidence)context.timingReport=state.recognitionReports?.[context.workspaceId];
  }
  if(!body.actionReviewAuthorized)throw Error('请先授权对标和素材关键帧复核');
  if(rendering)throw Error('已有成片任务运行中');
  rendering=true;
  let dir,persistent;
  try{
    dir=await fsp.mkdtemp(path.join(os.tmpdir(),'shotflow-joint-'));
    const cache={files:new Map(),subtitleStyles:new Map(),dir};
    const {model}=await arkSettings();
    const store=createStore({root:DATA,apiKey:await arkKey(),model,ffmpeg:FFMPEG,run,readTimeline:readVideoTimeline});
    const pictures=createPictureReview({ffmpeg:FFMPEG,run,cacheRoot:path.join(DATA,'thumb-cache')});
    const meta=await probe(benchmark.path);
    const total=Math.round((meta.videoDuration||benchmark.duration)*30);
    if(context.frameworkMode&&context.sourceCatalog.pending&&!body.verifiedOnly&&!body.replacementPreview&&!context.manualRanges){
      await report(2,'核对尚未识别的原片段落');
      body.sourceSelection={music:body.sourceSelection?.music||[]};
      body.replacementBudget=await sourceBudget(body,context,true,true,store);
      frameRun.bind(body,context);
    }
    if(body.matchingStrategy==='adaptive'&&!body.replacementPreview){
      persistent=cache.persistent=await v9.segments(path.join(DATA,'render-cache-v9'));
      const remaining=Math.max(1,Number(body.requestedOutputCount||1)-(continuation?.tasks.length||0)-(continuation?.preserved?.length||0));
      cache.model=model;
      cache.estimate=v9.history(state.jobs,context,body.resolution,remaining);
      cache.checkSpace=async()=>v9.checkSpace(await v9.space(DATA,total,body.resolution));
      if(phMode.isStudio(context))cache.rollingBudget=await v9.space(DATA,total,body.resolution,remaining);
      cache.discard=async task=>{
        const candidate=path.resolve(OUTPUTS,context.workspaceId,task.id);
        if(!/^\d+-[a-f0-9]{8}$/.test(task.id)||path.dirname(task.output)!==candidate||
          path.dirname(candidate)!==path.resolve(OUTPUTS,context.workspaceId))return;
        // Only an unpublished attempt belonging to this invocation.
        if(!state.tasks.some(t=>t.id===task.id)&&!outputLibrary.list(context.workspaceId).some(t=>t.id===task.id))
          await fsp.rm(candidate,{recursive:true,force:true});
      };
    }
    if(!unified&&persistent&&phMode.isStudio(context)&&!body.verifiedOnly){
      const screened=await stock.scan(context,{...await phResources(),controller:store.controller});
      if(screened.reviewed>screened.hits)await stock.enrich(context,await phResources(true));
      context.stock={total:screened.total,reviewed:screened.reviewed,ready:screened.ready,goal:screened.goal,hits:screened.hits};
    }
    const pending=context.assets.filter(a=>a.enabled&&!a.creatorAudio&&a.duration>=.35&&!a.vision&&!a.segments?.length);
    let intakeIndex;
    if(!unified&&persistent&&body.autoRefill===true&&!body.verifiedOnly&&pending.length&&(await v9.space(DATA,total,body.resolution)).ok){
      const apiKey=await arkKey();
      if(apiKey)intakeIndex=await indexNewAssets({workspace:context.workspaceId,assets:pending,product:context.workspaceName,
        apiKey,model,limiter:store.controller,progress:(_,msg)=>report(1,msg)});
    }
    const render=async(plan,verified,progress)=>{
      const task=await originalProduction.renderOriginal({plan,autoMatched:true,productionMode:'original',
        resolution:verified.diagnostic?'720':body.resolution,replacementTargetPercent:body.replacementTargetPercent,
        repeatPolicy:body.repeatPolicy,replacementBasis:body.replacementBasis,replacementBudget:body.replacementBudget,
        originalCoverageRange:!verified.diagnostic,replacementPreview:Boolean(body.replacementPreview||verified.diagnostic),
        diagnosticPreview:verified.diagnostic},verified.replays?.length?{...context,assets:[...context.assets,...verified.replays]}:context,{
        outputs:OUTPUTS,ffmpeg:FFMPEG,run,probe,readSubtitleStyles,readVideoTimeline,verifyRenderedSplices,
        pictureReview:pictures,report:progress,clipCache:cache,verified});
      if(!verified.adaptive&&!task.diagnosticPreview&&!body.replacementPreview){
        state.tasks.unshift(task);state.tasks=state.tasks.slice(0,100);await saveState();
      }
      return task;
    };
    const baseline=state.jobs.find(job=>job.workspaceId===context.workspaceId&&job.benchmarkId===benchmark.id&&job.status==='completed'&&job.type==='render-batch'&&visibleJob(job)&&
      (job.result?.tasks?.length||job.result?.previews?.length));
    const result=await jointBatch({body,context,metrics,continuation,matched:matchCurrent(context),report,store,pictures,cache,readStyles:readSubtitleStyles,total,render,
      replenish:!context.frameworkMode&&body.autoRefill===true&&!body.verifiedOnly?async(gaps,paused,search)=>{
        try{
          const refilled=await refillCurrent(context,gaps,paused,store,report,body,search);
          // Scanning/importing indexes new assets. A render only reuses the
          // index and tells the operator if some files still need that step.
          if(unified&&pending.length)refilled.summary.unindexed=pending.length;
          return refilled;
        }
        catch(error){return {summary:{note:'补料待重试 · '+error.message,pending:[],imported:0}}}
      }:undefined});
    if(context.frameworkMode){
      const stats=result.stats;
      stats.timing??={};
      stats.timing.elapsedMs=Date.now()-metrics.started;
      stats.cache={reviewHits:store.continuity.counts.hits,actionHits:store.controller.stats.cacheHits||0,
        planned:context.preferredPlans.length,reusedEncodes:stats.pipeline?.reused||0};
      if(result.tasks.length>=body.requestedOutputCount)stats.timing.allQualifiedMs=stats.timing.elapsedMs;
    }
    if(context.stock)result.stats.stock=context.stock;
    if(intakeIndex)result.stats.libraryIndex=intakeIndex;
    if(body.verifiedOnly&&body.resumedFrom){
      // Recombination may carry forward the intake queue, never an approval or a rendered result.
      const prior=state.jobs.find(j=>j.id===body.resumedFrom&&j.status==='completed'&&j.type==='render-batch'&&
        j.workspaceId===context.workspaceId&&j.benchmarkId===benchmark.id);
      const before=prior?.result?.stats,refill=prior?.result?.replenishment;
      if(before?.totalFrames===total&&before.targetPercent===result.stats.targetPercent&&
        before.replacementBudget?.baseFrames===result.stats.replacementBudget?.baseFrames&&Number.isFinite(before.newCoverageSeconds)){
        const baseline=before.verifiedFrames-Math.round(before.newCoverageSeconds*30);
        result.stats.newCoverageSeconds=Math.max(0,result.stats.verifiedFrames-baseline)/30;
        result.resumedFrom=prior.id;
        if(refill&&state.jobs.some(j=>j.id===refill.analysisId&&j.workspaceId===context.workspaceId&&
            j.type==='finished-materials-analysis'&&j.result?.libraryRoot===context.libraryRoot)){
          result.replenishment=structuredClone(refill);
          const batchAssets=context.assets.filter(a=>a.intakeReview?.jobId===prior.id);
          if(batchAssets.length&&batchAssets.length===refill.imported){
            result.replenishment.importedIds=batchAssets.map(a=>a.id);
            result.replenishment.importedSeconds=batchAssets.reduce((n,a)=>n+a.duration,0);
            result.replenishment.duplicates+=batchAssets.filter(a=>a.duplicateOf&&!a.enabled).length;
          }
        }
      }
    }
    const intake=new Set(result.replenishment?.importedIds||[]);
    const indexed=context.assets.filter(a=>a.enabled&&a.evidenceIndex?.signature&&a.evidenceIndex.signature===a.signature);
    const recovered=new Set(indexed.map(a=>a.id));
    if(indexed.length)result.stats.recoveredLibrary={clips:indexed.length,seconds:indexed.reduce((n,a)=>n+a.duration,0)};
    if(intake.size||recovered.size)for(const task of [...result.tasks.slice(continuation?.tasks.length||0),...result.previews.slice(continuation?.preserved?.length||0)]){
      const data=await fsp.readFile(task.manifest,'utf8').then(JSON.parse).catch(()=>null);
      if(!data?.timeline)continue;
      const used=ids=>data.timeline.filter(part=>ids.has(part.sourceId))
        .reduce((n,part)=>n+Math.round(part.end*30)-Math.round(part.start*30),0)/30;
      if(intake.size)task.intakeSeconds=used(intake);
      if(recovered.size)task.recoveredSeconds=used(recovered);
    }
    if(result.matchingStrategy==='adaptive'&&!body.replacementPreview){
      for(const task of result.tasks){
        if(require('./public/delivery').status(task)==='合格'&&!state.tasks.some(t=>t.id===task.id))state.tasks.unshift(task);
      }
      state.tasks=state.tasks.slice(0,100);
      const first=result.tasks[continuation?.tasks.length||0]||result.previews[continuation?.preserved?.length||0];
      const audit=require('./adaptive-report');
      if(first&&!result.stats.pipeline?.paused&&!result.stats.previewReused){
        await report(98,'汇总实际换画区间及版本差异',result);
        try{
          result.reportFile=await audit.writeReport({result,benchmark,first,baseline:baseline?.result.tasks?.[0]||baseline?.result.previews?.[0]});
          first.comparisonFile=await audit.comparison({task:first,benchmark,ffmpeg:FFMPEG,run,readVideoTimeline});
        }catch(e){result.reportWarning=e.message}
      }
    }
    metrics.elapsedMs=Date.now()-metrics.started;
    metrics.adoptedSeconds=result.tasks.slice(continuation?.tasks.length||0).reduce((n,t)=>n+(t.intakeSeconds||0),0);
    return result;
  }finally{
    try{
      if(dir)await fsp.rm(dir,{recursive:true,force:true});
      if(persistent)await persistent.finish().catch(e=>console.warn('片段缓存整理失败',e.code));
    }finally{rendering=false}
  }
}

async function renderPlan(body) {
  if (rendering) throw new Error('已有成片任务运行中，请完成后再试');
  rendering = true;
  const context = body._context || workflowContext();
  try {
    const render=body.productionMode==='original'?originalProduction.renderOriginal:require('./production').render;
    const task = await render(body, context, {
      outputs:OUTPUTS, ffmpeg:FFMPEG, run, probe, srtTime, createVoice, readSubtitleStyles, readVideoTimeline, verifyRenderedSplices,
      reviewAction:body.productionMode==='original'?(body._clipCache?body._clipCache.reviewAction:await actionReviewer(body.actionReviewAuthorized===true)):undefined,
      pictureReview:body.productionMode==='original'?(body._clipCache?.pictureReview||createPictureReview({ffmpeg:FFMPEG,run,cacheRoot:path.join(DATA,'thumb-cache')})):undefined,
      report:body._report, clipCache:body._clipCache
    });
    if(!task.diagnosticPreview&&!(body.productionMode==='original'&&body.replacementPreview===true)){
      state.tasks.unshift(task);state.tasks=state.tasks.slice(0,100);
      await saveState();
    }
    return task;
  } finally { rendering=false; }
}

async function renderBatchBackground(body, report, continuation) {
  const context=body._context || workflowContext();
  const signatures=new Set();
  const variants=(Array.isArray(body.variants)?body.variants.slice(0,storyboardEngine.MAX_COMBINATIONS):[]).filter(item=>{
    const signature=storyboardEngine.planSignature(item.plan,body.productionMode==='original');
    if(signatures.has(signature))return false;
    signatures.add(signature);return true;
  });
  if(!variants.length)throw new Error('没有可生成的方案');
  if(body.productionMode==='original') {
    if(body.benchmarkId!==context.benchmark?.id)throw Error('对标已变化，请重新匹配');
    const minimum=Number(body.minimumReplacementPercent||0);
    if(!Number.isFinite(minimum)||minimum<0||minimum>100)throw Error('最低替换比例须在 0% 到 100% 之间');
    originalProduction.replacementTarget(body);
    if((body.originalCoverageRange||body.replacementPreview&&body.replacementTargetPercent!=null)&&variants.every(v=>v.autoMatched)){
      return jointProduction({...body,replacementTargetPercent:body.replacementTargetPercent??originalProduction.replacementTarget(body).target},context,report,continuation);
    }
    const rangeMode=body.originalCoverageRange===true;
    const target=rangeMode?Math.max(1,Math.min(storyboardEngine.MAX_COMBINATIONS,
      Math.floor(Number(body.requestedOutputCount)||variants.length))):variants.length;
    const attempts=rangeMode?Array.from({length:Math.max(target,variants.length)},(_,i)=>variants[i%variants.length]):variants;
    const tasks=[],failures=[],previews=[],approvedPictures=[],reviewedPictures=[];
    let bestPreview;
    const finalSignatures=new Set();
    const cacheDir=await fsp.mkdtemp(path.join(os.tmpdir(),'shotflow-original-'));
    const pictureReview=createPictureReview({ffmpeg:FFMPEG,run,cacheRoot:path.join(DATA,'thumb-cache')});
    const clipCache={dir:cacheDir,files:new Map(),pictureReview,reviewAction:await actionReviewer(body.actionReviewAuthorized===true)};
    try {
      for (const [i,variant] of attempts.entries()) {
        if(tasks.length>=target||(i>=variants.length&&!tasks.length))break;
        try {
          const task=await renderPlan({...body,minimumReplacementPercent:minimum,_context:context,plan:variant.plan,autoMatched:variant.autoMatched===true,
            finalSignatures:rangeMode||variant.replacementPolicy>=4?finalSignatures:undefined,
            approvedPictures:rangeMode?approvedPictures:undefined,_clipCache:clipCache,
            _report:(fraction,message)=>report(5+(i+fraction)/attempts.length*88,`已完成 ${tasks.length}/${target} 条 · ${message}`)});
          if(body.replacementPreview===true){previews.push(task);break;}
          tasks.push(task);
        }catch(error){
          failures.push({variantId:variant.id,name:rangeMode?`第 ${i+1} 次组合`:variant.name,message:error.message,
            ...(error.coverage?{coverage:error.coverage}:{})});
          if(rangeMode&&error.createPreview){
            const distance=Math.abs(error.coverage.differencePoints);
            if(!bestPreview||distance<bestPreview.distance)bestPreview={distance,create:error.createPreview,message:error.message};
          }
          if(error.pictureTimeline){
            let different=true;
            for(const previous of reviewedPictures){
              if(await pictureReview.difference(error.pictureTimeline,previous)<MINIMUM_DIFFERENCE){different=false;break;}
            }
            if(different)reviewedPictures.push(error.pictureTimeline);
          }
        }
        const currentJob=state.jobs.find(job=>job.id===body._jobId);
        if(currentJob)await updateJob(currentJob,{result:{tasks,failures,requestedCount:target}});
      }
      let previewError;
      if(tasks.length<target&&bestPreview){
          await report(94,'正在生成本批检查预览');
          try{
            if(rendering)throw Error('已有成片任务运行中');
            rendering=true;
            try{
              const preview=await bestPreview.create((fraction,message)=>report(94+Math.min(1,fraction)*5,`检查预览 · ${message}`));
              previews.push(preview);
            }finally{rendering=false;}
          }catch(error){previewError=error.message;}
          const currentJob=state.jobs.find(job=>job.id===body._jobId);
          if(currentJob)await updateJob(currentJob,{result:{tasks,failures,previews,previewError,requestedCount:target}});
      }
      if(!tasks.length&&!previews.length){
        throw Error((bestPreview?.message||failures[0]?.message||'没有通过的成片')+
          (previewError?`。检查预览生成失败，${previewError}`:''));
      }
      return {tasks,failures,previews,previewError,requestedCount:target,
        reviewedPictureCount:reviewedPictures.length};
    } finally {
      await fsp.rm(cacheDir,{recursive:true,force:true});
    }
  }
  if(body.voiceMode==='clone' && variants.some(v=>v.plan.some(s=>s.strictTiming)) && body.voiceAuthorized!==true) {
    throw Error('请确认已获得参考声音的克隆与使用授权');
  }
  for(const item of variants) storyboardEngine.validatePlan(item.plan,context.assets);
  await report(5,'检查当前产品素材与分段脚本');
  const gate=await preflight({...body,plan:variants[0].plan,script:variants[0].text,_context:context,deep:false});
  if(!gate.passed)throw new Error(gate.checks.filter(c=>!c.ok).map(c=>c.detail).join('；'));
  const voices=new Map();
  const entries=[...new Set(variants.flatMap(v=>v.plan.map(s=>s.text)))];
  if((body.voiceMode||'system')==='clone') {
    await report(10,`一次加载音色，生成 ${entries.length} 段口播（相同文案复用）`);
    const dir=path.join(OUTPUTS,context.workspaceId,'.batch-voice',randomUUID());
    const paths=await createClonedVoicesBatch(entries.map(text=>({plan:[{text}]})),context.benchmark?.path,String(body.referenceText||context.benchmark?.referenceText||''),dir);
    entries.forEach((text,i)=>voices.set(text,paths[i]));
  } else {
    for(let i=0;i<entries.length;i++){
      const dir=path.join(OUTPUTS,context.workspaceId,'.batch-voice',randomUUID());await fsp.mkdir(dir,{recursive:true});
      voices.set(entries[i],await createVoice(entries[i],'system','','',dir));
      await report(10+25*(i+1)/entries.length,`配音 ${i+1}/${entries.length}`);
    }
  }
  const tasks=[], failures=[];
  const voiceDurations=new Map();
  for(const [text,file] of voices) voiceDurations.set(text,(await probe(file)).duration);
  for(let i=0;i<variants.length;i++){
    const item=variants[i];
    try {
      const selected=storyboardEngine.validatePlan(item.plan,context.assets);
      const shortage=selected.findIndex(shot=>shot.strictTiming && storyboardEngine.durationFit(shot.available,Math.ceil(voiceDurations.get(shot.text)*30)/30).kind==='missing');
      if(shortage>=0) {
        const shot=selected[shortage], needed=voiceDurations.get(shot.text);
        throw Error(`第${shortage+1}镜实际配音 ${needed.toFixed(1)} 秒，可用画面 ${shot.available.toFixed(1)} 秒，请换更长片段`);
      }
      const task=await renderPlan({...body,_context:context,plan:item.plan,sceneVoices:item.plan.map(s=>voices.get(s.text)),outputName:`镜策-逐镜头成片-${i+1}`,
        _report:(fraction,message)=>report(38+(i+fraction)/variants.length*58,`第${i+1}/${variants.length}条 · ${message}`)});
      tasks.push(task);
    } catch(error) {
      failures.push({variantId:item.id,name:item.name || `组合 ${i+1}`,message:error.message});
    }
    const job=state.jobs.find(j=>j.id===body._jobId);
    if(job)await updateJob(job,{result:{tasks:[...tasks],failures:[...failures]}});
  }
  if(!tasks.length)throw Error(failures[0]?.message || '没有成片通过检查');
  await report(99,`已完成 ${tasks.length} 条，${failures.length} 条未通过`);
  return {tasks,failures};
}
let heldOutputFolders=new Set();
const heldOutput=file=>typeof file==='string'&&heldOutputFolders.has(path.dirname(path.resolve(file)));
function visibleTask(task){return Boolean(task?.output)&&!heldOutput(task.output)&&!exclusions.blockedOutput(task.output)}
function publicJob(job){
  const j=jobForReview(job);
  if(!j?.result?.previews?.length)return j;
  const previews=j.result.previews.map(outputLibrary.project).map(t=>({...t,humanConfirmedAt:outputLibrary.confirmedAt(t)}));
  return {...j,result:{...j.result,previews}};
}
function jobForReview(job){
  return require('./production-service').withoutHeldDiagnostic(job,visibleTask,
    t=>heldOutput(t.output)&&!exclusions.blockedOutput(t.output));
}
function visibleJob(job){
  return job.type!=='render-batch'||[...(job.result?.tasks||[]),...(job.result?.previews||[])].every(visibleTask);
}
function isAllowedMedia(file) {
  if(heldOutput(file)||exclusions.blockedOutput(file)||exclusions.blocked(state.workspaceId,{file}))return false;
  if(!unified&&state.assets.some(asset=>asset.reviewHold&&path.resolve(asset.path)===path.resolve(String(file||''))))return false;
  const target = path.resolve(String(file || ''));
  const creatorFolder=wholeLibrary.managed({path:target},state.libraryRoot)&&
    wholeLibrary.directories(products.categoryRoot(state.libraryRoot)).some(({name})=>
      path.dirname(target)===path.join(products.categoryRoot(state.libraryRoot),name))&&fs.lstatSync(target,{throwIfNoEntry:false})?.isFile();
  return creatorFolder || state.assets.some(asset=>asset.registeredFolder&&target===path.resolve(asset.path)) || (state.libraryRoot && target.startsWith(path.resolve(state.libraryRoot) + path.sep)) || (target.startsWith(path.resolve(OUTPUTS) + path.sep) || fs.existsSync(OUTPUTS)&&target.startsWith(fs.realpathSync(OUTPUTS)+path.sep)) || target.startsWith(path.resolve(BENCHMARKS)+path.sep) || target.startsWith(path.resolve(CONTENT_REVIEW_UPLOADS)+path.sep) || (state.benchmark?.path&&target===path.resolve(state.benchmark.path));
}

async function streamFile(req, res, file, disposition = false) {
  if(exclusions.blockedOutput(file))return json(res,410,{error:'历史成片引用了已禁用素材，请重新生成'});
  if (!isAllowedMedia(file) || !fs.existsSync(file)) return json(res, 404, { error: '文件不存在' });
  const stat = await fsp.stat(file); const range = req.headers.range;
  if(await exclusions.blockedFile(state.workspaceId,file,stat))return json(res,410,{error:'该文件已禁用'});
  const type={'.mp4':'video/mp4','.jpg':'image/jpeg'}[path.extname(file).toLowerCase()]||'application/octet-stream';
  if (range) {
    const match=/^bytes=(\d*)-(\d*)$/.exec(range);
    const start=match?.[1]?Number(match[1]):Math.max(0,stat.size-Number(match?.[2]));
    const end=match?.[1]&&match[2]?Math.min(Number(match[2]),stat.size-1):stat.size-1;
    if(!match||!Number.isSafeInteger(start)||start<0||start>end){
      res.writeHead(416,{'Content-Range':`bytes */${stat.size}`});res.end();return;
    }
    res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end-start+1, 'Content-Type': type }); fs.createReadStream(file,{start,end}).pipe(res); return;
  }
  const headers = { 'Content-Length': stat.size, 'Content-Type': type, 'Accept-Ranges': 'bytes' };
  const repair=disposition&&state.tasks.find(t=>t.type==='content-review-repair'&&t.output&&path.resolve(t.output)===path.resolve(file)&&/^[a-zA-Z0-9_-]{5,80}$/.test(t.id));
  const exportName=repair?'SF-'+repair.id+'.mp4':path.basename(file);
  if (disposition) headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(exportName)}`;
  res.writeHead(200, headers); fs.createReadStream(file).pipe(res);
}

function serveStatic(res, pathname) {
  const file = path.normalize(path.join(PUBLIC, pathname === '/' ? 'index.html' : pathname));
  if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return false;
  const ext = path.extname(file); const types = { '.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8' };
  res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' }); fs.createReadStream(file).pipe(res); return true;
}

const outputLibrary=require('./output-library').library(DATA,t=>visibleTask(t)&&typeof t.output==='string'&&
  path.resolve(t.output).startsWith(path.resolve(OUTPUTS)+path.sep)&&!exclusions.blocked(t.workspaceId||'default',t));
const sourceRanges=require('./source-ranges');
const reviewingSources=new Map();
async function sourceBudget(body,ctx,strict,authorize=false,existing){
  const b=ctx.benchmark;
  const total=Math.round(((await probe(b.path)).videoDuration||b.duration)*30);
  const plan=body.variants?.[0]?.plan||body.plan||[];
  if(!Array.isArray(body.sourceSelection?.music??[]))throw Error('请重新选择背景音乐段');
  const store=existing||createStore({root:DATA,model:(await arkSettings()).model,apiKey:authorize?await arkKey():undefined,
    ffmpeg:FFMPEG,run,readTimeline:readVideoTimeline});
  ctx.sourceFirst=true;
  ctx.sourceScenes=ctx.productionScenes;
  // Older references were classified after local subtitle alignment. Recreate
  // that alignment using the original cues alone, regardless of library size.
  const aligned=ctx.timingReport&&recoverTiming(ctx.sourceScenes,[{choices:[],shots:ctx.sourceScenes}],ctx,ctx.timingReport);
  const originalLocks=ctx.frameworkMode?[...ctx.originalLocks||[],...plan.filter(s=>s.locked||s.pickMode==='keep').map(s=>s.sourceRange||s)]:ctx.originalLocks;
  ctx.story=await store.continuity.source({...ctx,originalLocks,alignedSource:aligned},total,!authorize);
  if(ctx.creatorSegments)ctx.story=require('./creator-segments').protect(ctx);
  const src=sourceRanges.catalog(ctx,plan,total,body.sourceSelection);
  if(ctx.localMode)require('./local-plan').catalog(ctx,src,body.edits);
  if(b.id!==state.benchmark?.id||ctx.workspaceId!==state.workspaceId)throw Error('对标已变化，请重新预估');
  const budget=sourceRanges.select(ctx,body,src,strict);
  if(budget){
    body.sourceSelection={revision:src.revision,...(ctx.manualRanges?{ids:ctx.allowedRanges.map(r=>r.id)}:{}),
      music:src.rows.filter(r=>r.note==='confirm').map(r=>r.id)};
  }
  return budget;
}
const estimates=new Map(),frameBases=new Map();
const frameBudget=require('./public/replacement-budget');
function basisKey(body,context){
  const plan=body.variants?.[0]?.plan||body.plan||[];
  const {revision,inventory}=require('./output-library');
  return createHash('sha256').update(JSON.stringify([context.benchmark.id,revision(context),inventory(context),
    context.originalLocks,context.chatCutByScene,context.reviewHolds,context.cutDecisions,context.acceptedPilot?.id,context.creatorSegments,context.creatorMarks,
    body.repeatPolicy,context.inventoryKey,body.matchingStrategy,require('./accepted-recut').lockKey(plan.filter(s=>s.locked)),require('./edit-choices').choices(plan)]))
    .digest('hex');
}
function cachedBudget(key,target){
  const entry=frameBases.get(key);
  if(entry&&entry.expires>Date.now())return frameBudget.compute(target,entry.baseFrames,entry.totalFrames);
}
async function resolveBudget(body,context){
  const key=basisKey(body,context);
  const hit=cachedBudget(key,body.replacementTargetPercent);
  if(hit)return hit;
  const plan=body.variants?.[0]?.plan||body.plan||[];
  const input={benchmarkId:context.benchmark.id,creatorSegments:!!context.creatorSegments,productionMode:'original',matchingStrategy:body.matchingStrategy,
    materialScope:context.materialScope,replacementTargetPercent:body.replacementTargetPercent,replacementBasis:'replaceable',
    requestedOutputCount:body.requestedOutputCount||1,resolution:body.resolution||'720',verifiedOnly:true,
    originalCoverageRange:true,variants:[{plan:plan.filter(x=>x.locked||x.pickMode)}]};
  const r=await productionEstimate(input,{...context},false);
  return r.replacementBudget;
}
async function productionEstimate(body,context,fast){
  const relative=body.replacementBasis==='replaceable';
  const baseKey=relative?basisKey(body,context):null;
  if(relative){
    if(!body.repeatPolicy)frameBudget.compute(body.replacementTargetPercent,0,0);
    body.replacementBudget=unified?await sourceBudget(body,context,false):cachedBudget(baseKey,body.replacementTargetPercent);
    if(unified&&!body.replacementBudget){
      const source=sourceRanges.describe(context);
      return {total:source.total,source,pendingStoryCount:source.pending,editMenu:[],verifiedFrames:0,potentialFrames:0,
        projectedCount:0,minimumFrames:0,scope:context.materialScope};
    }
  }
  if(context.frameworkMode)frameRun.bind(body,context);
  if(context.sourceCatalog&&!context.assets.some(a=>a.enabled)){
    const b=body.replacementBudget;
    return {planId:body.planId,source:sourceRanges.describe(context),editMenu:[],replacementBudget:b,total:b.totalFrames,projectedCount:0,
      noAssets:true,shortage:body.requestedOutputCount,scope:context.materialScope,eligible:0,minimumFrames:b.lo,missingSeconds:Number((b.lo/30).toFixed(2)),
      potentialFrames:0,verifiedFrames:0,matchedFrames:0,gaps:[]};
  }
  if(fast&&body.matchingStrategy!=='strict'){
    const engine=require('./adaptive-planner');
    if(!context.phCaptionEvidence)context.timingReport=state.recognitionReports?.[context.workspaceId];
    const matched=matchCurrent(context);
    const predictions=await require('./adaptive-intent').classify(context.productionScenes,{root:DATA,product:context.workspaceName,model:(await arkSettings()).model,cacheOnly:true});
    const total=Math.round(((await probe(context.benchmark.path)).videoDuration||context.benchmark.duration)*30);
    const verifier=createStore({root:DATA,model:(await arkSettings()).model,ffmpeg:FFMPEG,run,readTimeline:readVideoTimeline});
    context.story??=await verifier.continuity.source(context,total,true);
    if(context.creatorSegments)context.story=require('./creator-segments').protect(context);
    const inputPlan=body.variants[0].plan;
    const groups=require('./adaptive-windows').windows(matched,context,predictions,inputPlan.filter(x=>x.locked),true);
    const editor=require('./edit-choices');
    const editMenu=editor.menu(groups);
    // A removed pin can block planning, but the user must still be able
    // to open the source catalogue and clear it. Full planning validates pins.
    if(!context.sourceCatalog)editor.bind(groups,inputPlan);
    const row=engine.schedules(groups,total,{target:100,lower:0,upper:100},'choices')[0];
    return {planId:body.planId,total,editMenu,source:sourceRanges.describe(context,groups),replacementBudget:body.replacementBudget,potentialFrames:row?.frames||0,pendingStoryCount:context.story.filter(x=>x.deferred).length};
  }
  if(!relative)originalProduction.replacementTarget(body);
  const {revision,inventory}=require('./output-library');
  const resumed=await productionService.matchingBatch(body,context);
  const key=createHash('sha256').update(JSON.stringify([baseKey,revision(context),inventory(context),context.previousCuts,context.lessonDisputes,context.referenceTitle?.key,context.reviewHolds,context.cutDecisions,resumed?.prior.id,body])).digest('hex');
  if(estimates.has(key))return estimates.get(key);
  const promise=(async()=>{
    const {benchmark}=context;
    if(!context.phCaptionEvidence)context.timingReport=state.recognitionReports?.[context.workspaceId];
    const dir=await fsp.mkdtemp(path.join(os.tmpdir(),'shotflow-estimate-'));
    try{
      const store=createStore({root:DATA,model:(await arkSettings()).model,ffmpeg:FFMPEG,run,readTimeline:readVideoTimeline});
      const total=Math.round(((await probe(benchmark.path)).videoDuration||benchmark.duration)*30);
      const estimatesForBatch=await jointBatch({body,context,estimateOnly:true,continuation:resumed?.continuation,matched:matchCurrent(context),total,store,report:async()=>{},
        readStyles:readSubtitleStyles,cache:{subtitleStyles:new Map(),dir},pictures:createPictureReview({ffmpeg:FFMPEG,run,cacheRoot:path.join(DATA,'thumb-cache')})});
      if(relative&&!unified){
        if(frameBases.size>=64)frameBases.delete(frameBases.keys().next().value);
        frameBases.set(baseKey,{...estimatesForBatch.replacementBudget,expires:Date.now()+10*60*1000});
      }
      const goal=Math.min(500,Math.max(1,Math.trunc(Number(body.requestedOutputCount)||1)));
      const eligible=context.assets.filter(a=>a.enabled&&(context.frameworkMode||!a.creatorAudio));
      const supplements=eligible.filter(a=>a.id.startsWith('ph-supplement-')).length;
      return {...estimatesForBatch,planId:body.planId,
        stopReason:context.frameworkMode?frameRun.shortage(context,body.replacementBudget,goal)||estimatesForBatch.stopReason:undefined,scope:context.materialScope,eligible:eligible.length,
        libraryCount:eligible.length-supplements,supplements,folders:v9.libraryBreakdown(eligible),
        shortage:Math.max(0,goal-estimatesForBatch.projectedCount),estimate:v9.history(state.jobs,context,body.resolution,goal),
        disk:await v9.space(DATA,total,body.resolution,Math.max(1,goal-(estimatesForBatch.resumedCount||0)))};
    }finally{await fsp.rm(dir,{recursive:true,force:true})}
  })();
  estimates.set(key,promise);
  try{return await promise}catch(e){estimates.delete(key);throw e}
  finally{const timer=setTimeout(()=>estimates.delete(key),60000);timer.unref()}
}
const manualChecks=new Map();
const frameworkSubmissions=new Set();
const localService=require('./local-service').create({contextFor:productionContext,sourceBudget,probe,ffmpeg:FFMPEG,
  ffprobe:FFPROBE,outputs:OUTPUTS,save:items=>outputLibrary.save(items)});
async function stockForLibrary(context,creators){
  if(context.workspaceId!==state.workspaceId||context.libraryRoot!==state.libraryRoot)throw Error('产品已切换，请重新打开素材库');
  const assets=clearedLibraryRoot()||libraryUnavailable()?[]:state.assets.filter(a=>!wholeLibrary.managed(a,context.libraryRoot));
  const ctx={...context,assets:structuredClone([...assets,...creators]),localMode:true,frameworkMode:true,
    productionScenes:context.benchmark?.scenes||[]};
  await v9.applyScope(ctx,{materialScope:'all'},exclusions);
  ctx.assets=ctx.assets.filter(a=>!phMode.sameReference(a,ctx.benchmark)&&(!a.workspaceId||a.workspaceId===ctx.workspaceId));
  if(ctx.benchmark)await frameRun.inventoryKey(ctx);
  return localService.library(ctx);
}
async function submitFramework(req,res,input,prior){
  if(!unified||!isLocalPageRequest(req))return json(res,403,{error:'请从本机镜策工作台操作'});
  const workspace=state.workspaceId||'default';
  const running=()=>currentWorkspaceItems(state.jobs).find(j=>j.type==='render-batch'&&['queued','running'].includes(j.status));
  const active=running();
  if(active)return json(res,202,{job:active,reused:true});
  if(frameworkSubmissions.has(workspace))return json(res,409,{error:'正在准备本批成片，请勿重复提交'});
  frameworkSubmissions.add(workspace);
  try{
    if(prior){
      if(!prior.localMode||prior.workspaceId!==workspace||prior.benchmarkId!==state.benchmark?.id||prior.resumeDisabled)
        throw Error('原批次与当前产品或对标不一致，请重新生成');
      if(state.jobs.some(j=>j.continuedFrom===prior.id&&j.workspaceId===workspace&&j.status==='completed'))
        throw Error('这批已续做，请查看最新结果');
      if(prior.result?.tasks?.length>=prior.recipe.count)throw Error('已达到本批生成数量');
    }
    const existing=await localService.resume(prior);
    const data=await localService.prepare({...input,planId:prior?undefined:input.planId},true,existing);
    const {benchmarkId,requestedOutputCount,repeatPolicy,resolution,sourceSelection,edits,variants}=data.body;
    if(workspace!==(state.workspaceId||'default')||benchmarkId!==state.benchmark?.id||running())
      throw Error('当前对标或任务已变化，请刷新后再生成');
    if(!data.plans.length)return json(res,409,{error:'没有新的可用组合，请在「更换画面」查看类型、时长和声音，或补充素材。'});
    const recipe={engine:121,version:'local-12.2',count:requestedOutputCount,repeatPolicy,planId:data.id,
      input:{benchmarkId,requestedOutputCount,repeatPolicy,resolution,sourceSelection,edits,variants}};
    let job;
    job=await createBackgroundJob('render-batch',report=>localService.batch(data,report,existing,job?.parentBatch||job?.id),
      {benchmarkId,benchmarkName:data.ctx.benchmark.name,localMode:true,recipe,
        ...(prior?{parentBatch:prior.parentBatch||prior.id,continuedFrom:prior.id}:{})});
    return json(res,202,{job});
  }finally{frameworkSubmissions.delete(workspace)}
}
async function submitProduction(body,extra={},continuation){
  const ctx=body._context;
  if(phMode.isStudio(ctx)&&!body.replacementPreview){
    body.previewPolicy='joint';
    body.requestedOutputCount=phMode.target(body.requestedOutputCount);
  }
  if(!continuation&&productionService.recipe(body,ctx)){
    const resumed=await productionService.matchingBatch(body,ctx);
    if(resumed){
      const {prior}=resumed;
      continuation=resumed.continuation;
      extra={...extra,parentBatch:prior.parentBatch||prior.id,continuedFrom:prior.id};
    }
  }
  estimates.clear();frameBases.clear();
  let job;
  const meta={benchmarkId:body.benchmarkId,previewOnly:!!body.replacementPreview,benchmarkName:ctx.benchmark?.name,recipe:productionService.recipe(body,ctx),...extra};
  job=await createBackgroundJob('render-batch',async report=>{
    let saved='';
    const track=async(progress,message,result)=>{
      if(result?.tasks||result?.previews){
        const rows=[...result.tasks||[],...result.previews||[]];
        await outputLibrary.save(rows.map(t=>({...t,batchId:meta.parentBatch||job.id,benchmarkName:meta.benchmarkName})));
      }
      await report(progress,message,result);
      if(job?.recipe?.engine===9&&result?.stats?.pipeline){
        if(body.repeatPolicy&&ctx.planId!==job.recipe.planId){
          Object.assign(job.recipe,{planId:ctx.planId,replacementBudget:result.stats.replacementBudget,
            sourceSelection:{...job.recipe.sourceSelection,revision:ctx.sourceCatalog.revision}});
        }
        const checkpoint=[...result.tasks,...result.previews].map(t=>t.id).join(',');
        if(checkpoint&&checkpoint!==saved){await saveState();saved=checkpoint}
      }
    };
    return renderBatchBackground({...body,_jobId:job?.id},track,continuation);
  },meta);
  return job;
}
const productionService=require('./production-service').production({state:()=>state,contextFor:productionContext,submit:submitProduction,localEstimate:unified?localService.estimate:null,localResume:submitFramework,
  allowed:visibleJob,project:jobForReview,estimate:productionEstimate,library:outputLibrary,analyze:analyzeBenchmark,extensions:VIDEO_EXTS,benchmarks:BENCHMARKS,
  local:isLocalPageRequest,reply:json,readBody});

const reviewLocalApi = require('./review-local-api')({python:OCR_PYTHON,root:ROOT,taskDir:contentReviewTaskDir,preview:assetPreviewFile,json,workspace:()=>state.workspaceId||'default',outputs:()=>state.tasks,port:PORT});
ensureData().then(() => http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`); const p = url.pathname;
    if (p.startsWith('/api/v1/') || p === '/hongmai' || p.startsWith('/hongmai/') || p.startsWith('/assets/')) {
      const targetPath = p.startsWith('/hongmai') ? (p.slice(8) || '/') + url.search : url.pathname + url.search;
      const proxyReq = http.request({
        hostname: '127.0.0.1',
        port: 18000,
        path: targetPath,
        method: req.method,
        headers: { ...req.headers, host: '127.0.0.1:18000' }
      }, (proxyRes) => {
        res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
        proxyRes.pipe(res);
      });
      proxyReq.on('error', () => { if (!res.headersSent) json(res, 502, { error: 'HongMai Studio 后端未启动' }); });
      req.pipe(proxyReq);
      return;
    }
    if(unified&&p==='/api/studio/version'&&req.method==='GET')return json(res,200,{version:appVersion});
    if(unified&&p==='/api/studio/references'){
      const w=state.workspaceId||'default';
      const rows=[savedBenchmark(w),...Object.values(state.savedBenchmarks?.[w]||{})].filter(x=>x?.benchmark?.path);
      if(req.method==='GET')return json(res,200,{workspace:w,items:rows.map(({benchmark:b,draft})=>({
        id:b.id,name:b.name,seconds:b.duration,locked:draft?.scenes?.filter(s=>s.retainOriginal).length||0,
        current:b.id===state.benchmark?.id,available:fs.existsSync(b.path)
      }))});
      if(req.method!=='POST'||!isLocalPageRequest(req))return json(res,403,{error:'请从镜策工作台切换对标'});
      const body=await readBody(req);
      const entry=rows.find(x=>x.benchmark.id===body.id);
      if(!entry||body.workspace!==w||body.current!==state.benchmark?.id)throw Error('当前产品或对标已变化，请刷新');
      const b=entry.benchmark;
      if(!fs.existsSync(b.path)||await createRecognitionService.fingerprint(b.path)!==b.sourceFingerprint||await exclusions.blockedFile(w,b.path))
        throw Error('原片已移走、变更或停用，请重新选择');
      if(state.workspaceId!==w||state.benchmark?.id!==body.current||rendering||state.jobs.some(j=>['running','queued'].includes(j.status)))
        throw Error('对标已变更或仍有任务在运行，请稍后切换');
      storeBenchmark(w,b,entry.report,entry.draft);
      estimates.clear();await saveState();return json(res,200,{ok:true});
    }
    if(p==='/'&&req.method==='GET'&&!url.searchParams.has('workspace')&&state.workspaceId&&state.workspaceId!=='default'){
      url.searchParams.set('workspace',state.workspaceId);
      res.writeHead(302,{Location:'/'+url.search,'Cache-Control':'no-store'});res.end();return;
    }
    const moduleView = /^\/modules\/(composer|voice|history)$/.exec(p)?.[1];
    if (moduleView && req.method === 'GET') {
      try {
        await ensureWorkspaceModules();
      } catch (error) {
        console.error('打开本地工作台：'+error.message);
        res.writeHead(503, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'});
        res.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>镜策 · 工作台未打开</title><h1>暂时无法打开本地工作台</h1><button type="button" onclick="location.reload()">重试</button> <button type="button" onclick="history.back()">返回上一页</button>');
        return;
      }
      const target = new URL(V3_ENTRY);
      target.searchParams.set('view', moduleView);
      target.searchParams.set('workspace', url.searchParams.get('workspace') || state.workspaceId || 'default');
      res.writeHead(302, {Location: target.href, 'Cache-Control': 'no-store'});
      res.end();
      return;
    }
    const requestedWorkspace=req.headers['x-shotflow-workspace']
      ?decodeURIComponent(req.headers['x-shotflow-workspace']):'';
    if(p==='/api/workspaces'&&req.method==='GET')return json(res,200,{activeId:state.workspaceId||'default',workspaces:await listWorkspaces()});
    if(p.startsWith('/api/') && p!=='/api/workspace/use' && requestedWorkspace && requestedWorkspace!==(state.workspaceId||'default')) return json(res,409,{error:'其他页面已切换产品，请刷新当前页面后继续；后台任务仍按提交时的产品执行'});
    if(phMode.enabled&&p==='/api/ph-stock/prepare'&&req.method==='POST'){
      if(!isLocalPageRequest(req)||state.workspaceId!=='遮瑕液')return json(res,403,{error:'仅限遮瑕液本机项目'});
      const input=await readBody(req);
      if(input.confirmed!==true||input.benchmarkId!==state.benchmark?.id)return json(res,409,{error:'请核对当前对标'});
      if(state.jobs.some(j=>['queued','running'].includes(j.status)&&j.workspaceId===state.workspaceId))return json(res,409,{error:'当前任务完成后可重新备料'});
      if(!unified&&await require('./ph-transfer').sync(state,DATA)){estimates.clear();await saveState()}
      const ctx=workflowContext();await v9.applyScope(ctx,{materialScope:'all'},exclusions);
      const scope=await finishedScope(ctx);
      const plan=scope.jobs.find(j=>j.type==='finished-materials-analysis'&&j.status==='completed'&&j.result.libraryRoot===ctx.libraryRoot);
      const task=await phRefill(ctx,plan,scope,await finishedIntakeReference(ctx),[],input.phAutoIntake===true);
      return json(res,task?202:200,task?{job:task}:{message:'当前无新增候选或素材任务正在运行'});
    }
    if(phMode.enabled&&p==='/api/ph-stock/info'&&req.method==='GET')return json(res,200,{version:appVersion,ph:true,scope:'all'});
    if(phMode.enabled&&p==='/api/ph-stock'&&['GET','POST'].includes(req.method)){
      if(state.workspaceId!=='遮瑕液')return json(res,409,{error:'请先切换至遮瑕液'});
      if(req.method==='POST'&&!isLocalPageRequest(req))return json(res,403,{error:'请从本机工作台发起复核'});
      const ctx=workflowContext();await v9.applyScope(ctx,{materialScope:'all'},exclusions);ctx.reviewHolds=await require('./review-holds').load(DATA);
      if(req.method==='GET'){
        const {rows,...r}=await stock.scan(ctx,await phResources(true));
        return json(res,200,r);
      }
      const active=state.jobs.find(j=>['queued','running'].includes(j.status)&&j.workspaceId===ctx.workspaceId);
      if(active)return json(res,409,{error:'当前任务完成后可复核新增素材'});
      const opts=await phResources();
      const job=await createBackgroundJob('ph-stock',async report=>{
        const r=await stock.scan(ctx,{...opts,recoverSpeech:true,progress:(i,n)=>{if(i%4===0)report(i*95/n,'复核遮瑕液素材 '+i+'/'+n).catch(()=>{})}});
        estimates.clear();return r;
      });
      return json(res,202,{job});
    }
    if(p==='/api/cut-decisions'&&['GET','POST'].includes(req.method)){
      const decisions=require('./cut-decisions'),workspace=state.workspaceId||'default';
      if(req.method==='POST'){
        if(!isLocalPageRequest(req))return json(res,403,{error:'请从本机成片库核对'});
        const body=await readBody(req);
        if(state.jobs.some(j=>j.workspaceId===workspace&&j.type==='render-batch'&&['queued','running'].includes(j.status)))
          return json(res,409,{error:'请在本批生成结束后再确认或撤回'});
        await decisions.decide(DATA,workspace,body.id,body.state);
        estimates.clear();
      }
      const available=new Set(outputLibrary.list(workspace).map(t=>t.id));
      return json(res,200,{items:(await decisions.load(DATA)).filter(r=>r.workspaceId===workspace&&available.has(r.taskId))});
    }
    if(req.method==='POST'&&(p==='/api/outputs/confirm'||p==='/api/outputs/save')){
      if(!isLocalPageRequest(req))return json(res,403,{error:'请从本机工作台操作'});
      const ws=state.workspaceId||'default',body=await readBody(req);
      const rows=()=>{
        if((state.workspaceId||'default')!==ws)throw Error('已切换产品，请重新选择视频');
        return outputLibrary.list(ws);
      };
      if(p==='/api/outputs/confirm'){
        const [file]=require('./output-downloads').resolveOutputs([body.id],rows(),[],OUTPUTS,isAllowedMedia);
        if(await exclusions.blockedFile(ws,file))return json(res,410,{error:'视频含禁用素材'});
        return json(res,200,{humanConfirmedAt:outputLibrary.confirmCheck(ws,body.id,body.confirmed)});
      }
      const result=await require('./output-downloads').saveCopies({ids:body.ids,rows,root:OUTPUTS,
        allowed:isAllowedMedia,blocked:file=>exclusions.blockedFile(ws,file),choose:chooseFolder});
      return json(res,200,result);
    }
    if(unified&&p==='/api/local/check'&&req.method==='POST'){
      if(!isLocalPageRequest(req))return json(res,403,{error:'请在本机成片列表手动检查'});
      const ws=state.workspaceId||'default',input=await readBody(req);
      if(input.authorized!==true)return json(res,403,{error:'需要手动确认本次 AI 检查'});
      const task=outputLibrary.list(ws).find(t=>t.id===input.id&&t.localMode);
      if(!task)throw Error('当前产品没有这条本地成片');
      const [file]=require('./output-downloads').resolveOutputs([task.id],[task],[],OUTPUTS,isAllowedMedia);
      if(await exclusions.blockedFile(ws,file))throw Error('当前文件已停用');
      if(task.aiCheck?.note)return json(res,200,task.aiCheck);
      if(!manualChecks.has(task.id))manualChecks.set(task.id,(async()=>{
        const aiCheck=await require('./local-check').check({task,key:await arkKey(),model:(await arkSettings()).model,ffmpeg:FFMPEG});
        for(const j of state.jobs)if(j.workspaceId===ws&&j.localMode){
          for(const t of j.result?.tasks||[])if(t.id===task.id)t.aiCheck=aiCheck;
        }
        await outputLibrary.save([{...task,aiCheck}]);await saveState();
        return aiCheck;
      })().finally(()=>manualChecks.delete(task.id)));
      return json(res,200,await manualChecks.get(task.id));
    }
    if(unified&&p==='/api/production/source-review'&&req.method==='POST'){
      if(!isLocalPageRequest(req))return json(res,403,{error:'请从本机镜策操作'});
      const input=await readBody(req);
      if(input.authorized!==true||!input.benchmarkId||input.benchmarkId!==state.benchmark?.id)throw Error('请先确认当前原片分析');
      const body={benchmarkId:input.benchmarkId,repeatPolicy:input.repeatPolicy,localMode:!!input.repeatPolicy,productionMode:'original',matchingStrategy:'adaptive',materialScope:'all',
        originalCoverageRange:true,replacementBasis:'replaceable',creatorSegments:!!input.creatorSegments,replacementTargetPercent:50};
      const context=await productionContext(body,{estimate:true});
      const k=JSON.stringify([context.workspaceId,input.benchmarkId,require('./output-library').revision(context)]);
      if(!reviewingSources.has(k))reviewingSources.set(k,(async()=>{
        await sourceBudget(body,context,false,true);
        estimates.clear();
        return {pending:context.sourceCatalog.pending,reason:context.story.find(s=>s.deferred)?.deferred};
      })().finally(()=>reviewingSources.delete(k)));
      return json(res,200,await reviewingSources.get(k));
    }
    if(await productionService.handle(p,req,res))return;
    if(p==='/api/mediakit/settings' && req.method==='GET')return json(res,200,{configured:Boolean(await mediaKitKey())});
    if(p==='/api/mediakit/folders' && req.method==='GET'){
      if(!state.libraryRoot)throw Error('请先打开当前产品的素材库');
      return json(res,200,{folders:await materialFolders(state.libraryRoot)});
    }
    if(p==='/api/mediakit/jobs' && req.method==='GET'){
      const benchmarkId=url.searchParams.get('benchmark');
      const jobs=currentWorkspaceItems(state.jobs).filter(job=>job.type==='mediakit-erase'&&
        (!benchmarkId||(job.segment?.benchmarkId||job.result?.benchmarkId)===benchmarkId));
      return json(res,200,{jobs:jobs.map(job=>({...job,savedAsset:state.assets.find(asset=>asset.id==='mediakit-'+job.id)}))});
    }
    if(p.startsWith('/api/finished-materials/')){
      const context=workflowContext();
      const {sources,source,stagedSource,archiveNames,archives,isArchiveFile,isArchived,archivedScenes,jobs,finishedAssets,existingClip,qualityHeldIds,qualityHeld}=await finishedScope(context);
      if(p==='/api/finished-materials/status'&&req.method==='GET'){
        if(await recoverFinishedAnalysis())await saveState();
        const imported=finishedAssets;
        const candidateId=asset=>asset.source?.parentId||asset.id.slice('mediakit-finished-'.length);
        const importedIds=imported.map(candidateId);
        const analysis=jobs.find(j=>j.type==='finished-materials-analysis');
        const archivedIds=[...(analysis?.result?.candidates||[]),...(analysis?.result?.skipped||[])]
          .filter(clip=>clip.id&&isArchived(clip)).map(clip=>clip.id);
        const intake=analysis?.result?.libraryRoot===context.libraryRoot&&analysis?.result
          ?finishedMaterials.intakeClips(analysis.result):[];
        const pending=intake.filter(clip=>!existingClip(clip)&&!archivedIds.includes(clip.id));
        const fresh=pending.filter(clip=>!qualityHeld.has(clip.id));
        const reference=await finishedIntakeReference(context);
        const {ordered,matched,gaps}=prioritizeFinishedClips(fresh,context,reference);
        const suggestedIds=(context.benchmark?matched:ordered).slice(0,finishedMaterials.MAX_PARALLEL_IMPORTS)
          .map(clip=>clip.id);
        return json(res,200,{retrySupported:true,maxParallelImports:finishedMaterials.MAX_PARALLEL_IMPORTS,
          source:context.libraryRoot&&fs.existsSync(source)?source:null,
          hasStagedSource:fs.existsSync(stagedSource),
          analysis,importJob:jobs.find(j=>j.type==='finished-materials-import'),suggestedIds,gaps,
          targetedIds:matched.slice(0,30).map(clip=>clip.id),locatableIds:intake.filter(clip=>clip.overlay===null).map(clip=>clip.id),
          archiveJob:jobs.find(j=>j.type==='finished-materials-archive'),
          qualityHeldIds,
          duplicateIds:intake.filter(clip=>!importedIds.includes(clip.id)&&existingClip(clip)).map(clip=>clip.id),
          importedIds,archivedIds,pausedImportedIds:imported.filter(asset=>asset.enabled===false).map(candidateId)});
      }
      if(req.method==='POST'&&!isLocalPageRequest(req))return json(res,403,{error:'请从本机镜策工作台操作'});
      if(req.method==='POST'&&!context.libraryRoot)throw Error('请先配置当前产品的素材库');
      if(p==='/api/finished-materials/archive'&&req.method==='POST'){
        const body=await readBody(req);
        const category=body.category;
        if(!Object.hasOwn(archiveNames,category))throw Error('请选择明星、KOC 或一镜到底');
        const active=jobs.find(j=>['queued','running'].includes(j.status));
        if(active)return json(res,202,{job:active});
        const plan=jobs.find(j=>j.id===body.analysisId&&j.type==='finished-materials-analysis'&&j.status==='completed');
        if(!plan?.result||plan.result.libraryRoot!==context.libraryRoot)throw Error('素材库已切换，请重新拆解成片');
        const ids=new Set(Array.isArray(body.ids)?body.ids:[]);
        const choices=new Map([...plan.result.candidates,...(plan.result.skipped||[]).filter(clip=>clip.id)]
          .map(clip=>[clip.id,clip]));
        const selected=[...choices.values()].filter(clip=>ids.has(clip.id)&&!isArchived(clip));
        if(!selected.length||selected.length!==ids.size)throw Error('请选择尚未归档的完整片段');
        if(selected.some(c=>c.category&&c.category!==category))throw Error('请分别归档不同类型的整段');
        if(!body.combine&&selected.some(c=>c.kind==='partial'))throw Error('请选择同一讲述的全部相邻镜头，合并成整段');
        const clips=body.combine?[wholeTakes.combine(selected,category)]:selected;
        if(clips.some(c=>Math.round((c.end-c.start)*30)<90||isArchived(c)))throw Error('请核对整段至少 3 秒且没有重复归档');
        const folder=path.join(products.categoryRoot(context.libraryRoot),archiveNames[category]);
        const job=await createBackgroundJob('finished-materials-archive',async report=>{
          await fsp.mkdir(folder,{recursive:true});
          const manifest=path.join(folder,'.出镜片段.json');
          const records=await fsp.readFile(manifest,'utf8').then(JSON.parse)
            .catch(error=>{if(error.code==='ENOENT')return [];throw error;});
          const timelines=new Map(), saved=[], failures=[];
          for(const [index,clip] of clips.entries()){
            await report(index/clips.length*97,`裁剪原片 ${index+1}/${clips.length} · ${clip.action}`);
            const label=String(clip.action||'原片段').replace(/[<>:"/\\|?*\x00-\x1f]/g,'').trim().slice(0,40)||'原片段';
            const file=`${label}-${clip.id}.mp4`, output=path.join(folder,file);
            const temporary=path.join(folder,'.'+randomUUID()+'.mp4');
            const nextManifest=path.join(folder,'.'+randomUUID()+'.json');
            try{
              const stat=await fsp.stat(clip.file);
              if(await exclusions.blockedFile(context.workspaceId,clip.file,stat))throw Error('来源已禁用');
              if(`${stat.size}:${stat.mtimeMs}`!==clip.signature)throw Error('原片已变动，需重新拆解');
              if(!timelines.has(clip.file))timelines.set(clip.file,readVideoTimeline(clip.file));
              const timeline=await timelines.get(clip.file);
              const expected=timeline.map(t=>t-timeline[0])
                .filter(t=>t>=clip.start-.00001&&t<clip.end-.00001);
              const cut=await run(FFMPEG,['-nostdin','-v','error','-ss',String(clip.start),'-i',clip.file,
                '-t',String(clip.end-clip.start),'-map','0:v:0','-map','0:a:0?','-c:v','libx264',
                '-preset','fast','-crf','16','-threads','2','-fps_mode','passthrough','-pix_fmt','yuv420p',
                '-c:a','aac','-b:a','192k','-movflags','+faststart',temporary]);
              if(cut.code!==0)throw Error('无法裁出完整原片段');
              const [actual,sourceMeta,outputMeta]=await Promise.all([readVideoTimeline(temporary),probe(clip.file),probe(temporary)]);
              if(!expected.length||actual.length!==expected.length||
                actual.some((t,n)=>Math.abs(t-actual[0]-(expected[n]-expected[0]))>.003)||
                !outputMeta.width||sourceMeta.hasAudio!==outputMeta.hasAudio)throw Error('原片段的帧数、时间戳或音轨校验未通过');
              if(!outputMeta.hasAudio)throw Error('整段缺少原声音轨，请使用带原声的素材');
              const row={file,source:clip.file,start:clip.start,end:clip.end,frames:actual.length,category,
                ...(clip.kind==='whole'?{whole:true}:{})};
              await fsp.writeFile(nextManifest,JSON.stringify([...records,row],null,2));
              await fsp.rename(temporary,output);
              await fsp.rename(nextManifest,manifest);
              records.push(row);
              saved.push({id:clip.id,name:file,path:output});
            }catch(error){
              failures.push({id:clip.id,name:clip.name,action:clip.action,error:error.message});
            }finally{
              await fsp.rm(temporary,{force:true});
              await fsp.rm(nextManifest,{force:true});
            }
          }
          const ready=new Set();
          if(saved.length){
            await report(98,'本地核对原声音轨、口播和镜头完整性');
            try{
              for(const a of await creatorAssets(context,true))if(a.wholeReady)ready.add(a.path);
            }catch(e){console.error('整段索引暂不可用',e.message)}
          }
          return {saved,failures,folder,readyCount:saved.filter(c=>ready.has(c.path)).length};
        },{analysisId:plan.id,category});
        return json(res,202,{job});
      }
      if(p==='/api/finished-materials/analyze'&&req.method==='POST'){
        const body=await readBody(req);
        if(body.confirmed!==true)throw Error('请确认使用火山方舟识别成片');
        const active=jobs.find(j=>['queued','running'].includes(j.status));
        if(active)return json(res,202,{job:active});
        const apiKey=await arkKey();
        if(!apiKey)throw Error('请先配置方舟 API Key');
        const {model}=await arkSettings();
        const adaptive=body.adaptive===true;
        const finishedAnalyses=jobs.filter(j=>j.type==='finished-materials-analysis'&&j.status==='completed'&&j.result?.libraryRoot===context.libraryRoot);
        const retry=adaptive?finishedAnalyses[0]:finishedAnalyses.find(j=>j.id===body.retryId);
        if(body.retryId&&(!retry?.source||retry.result?.libraryRoot!==context.libraryRoot))throw Error('找不到可补跑的拆解结果');
        const chosen=adaptive?(fs.existsSync(source)?source:stagedSource):retry?retry.source:body.useDefault?source:await chooseFolder('选择成片所在文件夹');
        if(!chosen)return json(res,200,{cancelled:true});
        if((state.workspaceId||'default')!==context.workspaceId)throw Error('产品已切换，请重新选择');
        const absolute=await fsp.realpath(chosen);
        const library=await fsp.realpath(context.libraryRoot);
        const rel=path.relative(absolute,library), reverse=path.relative(library,absolute);
        const within=value=>value===''||(!value.startsWith('..'+path.sep)&&value!=='..'&&!path.isAbsolute(value));
        if(within(rel)||within(reverse)&&!products.inside(source,absolute))throw Error('请选独立的成片文件夹，素材库里的片段无需重复拆解');
        const videos=[...new Set((await walkVideos(absolute,context.workspaceId)).map(sources.canonical))];
        if(!videos.length)throw Error('所选文件夹没有视频');
        const files=videos.filter(file=>sources.allowed(file)&&!isArchiveFile(file)&&!exclusions.blocked(context.workspaceId,{file}));
        if(!files.length)throw Error('所选成片均已归档或禁用');
        if(retry&&!finishedMaterials.retryInputs(files,retry.result).length)throw Error('没有新增成片或可补跑的区间');
        if((state.workspaceId||'default')!==context.workspaceId||state.libraryRoot!==context.libraryRoot)throw Error('产品素材库已切换，请重新选择');
        const existing=currentWorkspaceItems(state.jobs).find(j=>j.type.startsWith('finished-materials-')&&['queued','running'].includes(j.status));
        if(existing)return json(res,202,{job:existing});
        const job=await createBackgroundJob('finished-materials-analysis',report=>finishedMaterials.analyze(files,context,{
          ...cacheSettings(),apiKey,model,probe,report,previous:retry?.result,excludeRange:(file,range)=>isArchived({...range,file}),
          inspect:async file=>{
            const result=await run(FFMPEG,['-hide_banner','-threads','1','-filter_threads','1','-i',file,
              '-vf',"scale=320:-2,select='gt(scene,0.24)',showinfo",'-an','-f','null','-']);
            if(result.code!==0)throw Error('无法检测成片切点');
            return [...result.stderr.matchAll(/pts_time:([0-9.]+)/g)].map(m=>Number(m[1]));
          },
          readFrame:finishedMaterialFrame,controller:require('./vision-runtime').governor(),readFrames:frameReader({run,ffmpeg:FFMPEG,readTimeline:readVideoTimeline}),
        }),{source:chosen,fileCount:files.length});
        return json(res,202,{job});
      }
      if(p==='/api/finished-materials/import'&&req.method==='POST'){
        const body=await readBody(req);
        if(body.confirmed!==true)throw Error('请确认批量处理和入库');
        const active=jobs.find(j=>['queued','running'].includes(j.status));
        if(active)return json(res,202,{job:active});
        const plan=jobs.find(j=>j.id===body.analysisId&&j.type==='finished-materials-analysis'&&j.status==='completed');
        if(!plan?.result||plan.result.libraryRoot!==context.libraryRoot)throw Error('素材库已切换，请重新拆解成片');
        if((body.paidEraseConfirmed||body.preparePaid||body.resumeOnly)&&!isLocalPageRequest(req))
          return json(res,403,{error:'请从本机镜策工作台操作'});
        const clips=finishedMaterials.intakeClips(plan.result);
        const approved=body.paidEraseConfirmed===true||body.resumeOnly===true?
          intakeReview.authorizedOffers(jobs.find(j=>j.id===body.preflightId),body.approvedKeys,
            {workspaceId:context.workspaceId,plan,clips}):new Map();
        const ids=new Set(Array.isArray(body.ids)?body.ids:[]);
        const selected=approved.size?[...approved.values()].map(x=>x.clip)
          .filter(c=>!isArchived(c)&&!existingClip(c,false)):
          clips.filter(c=>ids.has(c.id)&&!isArchived(c)&&!existingClip(c)&&
            (body.retryProcessed===true||!qualityHeld.has(c.id)));
        if(!selected.length)throw Error('没有选中尚未入库的候选');
        const reference=await finishedIntakeReference(context);
        const {ordered,matched}=prioritizeFinishedClips(selected,context,reference);
        const queue=body.targetedOnly===true?matched:ordered;
        if(!queue.length)throw Error('当前所选片段没有匹配本批缺口');
        const runner=await importRunner({context,scope:{jobs,finishedAssets,isArchived,existingClip},body,plan,queue,reference,approved});
        const resumes=jobs.find(j=>j.id===body.resumedFrom&&j.type==='finished-materials-import'&&j.analysisId===plan.id&&j.status==='failed');
        const job=await createBackgroundJob('finished-materials-import',runner,
          {analysisId:plan.id,inputIds:queue.map(clip=>clip.id),...(resumes?{resumedFrom:resumes.id}:{}),
            ...(approved.size?{preflightId:body.preflightId,approvedKeys:[...approved.values()].map(x=>x.key)}:{})});
        return json(res,202,{job});
      }
    }
    if(p.startsWith('/api/mediakit/') && req.method==='POST' && !isLocalPageRequest(req))return json(res,403,{error:'请从本机镜策工作台操作'});
    if(p==='/api/mediakit/settings' && req.method==='POST'){
      const key=String((await readBody(req)).key||'').trim();
      if(!/^[A-Za-z0-9._~+/-]{12,512}={0,2}$/.test(key))throw Error('请粘贴有效的 MediaKit API Key');
      await saveLocalKey(MEDIAKIT_KEY_FILE,key);
      return json(res,200,{configured:true});
    }
    if(p==='/api/mediakit/erase' && req.method==='POST'){
      const body=await readBody(req);
      const context=workflowContext();
      const benchmark=context.benchmark;
      if(!benchmark || benchmark.id!==body.benchmarkId)throw Error('对标已切换，请重新选段');
      const start=Number(body.start),end=Number(body.end);
      if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<=start+.1||end>benchmark.duration+.03)throw Error('请选择有效的原片时间范围');
      if(body.uploadConfirmed!==true)throw Error('请确认将选中片段上传至火山');
      const apiKey=await mediaKitKey();
      if(!apiKey)throw Error('请先配置火山 MediaKit API Key');
      const segmentStart=Number(body.segmentStart??start),segmentEnd=Number(body.segmentEnd??end);
      if(!Number.isFinite(segmentStart)||!Number.isFinite(segmentEnd)||segmentStart<0||segmentStart>start||segmentEnd<end||segmentEnd>benchmark.duration+.03)throw Error('去字幕的范围必须在所选段落内');
      const segment={benchmarkId:benchmark.id,start:segmentStart,end:segmentEnd,label:String(body.label||'').slice(0,60)};
      const active=currentWorkspaceItems(state.jobs).find(job=>job.type==='mediakit-erase'&&['queued','running'].includes(job.status)
        &&job.segment?.benchmarkId===benchmark.id&&job.segment.start===segmentStart&&job.segment.end===segmentEnd);
      if(active)return json(res,202,{job:active,reused:true});
      const token=randomUUID(), model=body.model==='v5'?'v5':'v5.6';
      const job=await createBackgroundJob('mediakit-erase',async report=>{
        const result=await mediaKit.erase({apiKey,dir:path.join(OUTPUTS,context.workspaceId,'字幕擦除',token),
          source:benchmark.path,start,end,region:context.subtitleRegion,model,token,report,run,probe,ffmpeg:FFMPEG});
        return {...result,benchmarkId:benchmark.id,sourceName:benchmark.name,start,end,label:String(body.label||'').slice(0,60),
          stage:Object.hasOwn(materialGroups,body.stage)?body.stage:'general'};
      },{segment});
      return json(res,202,{job});
    }
    if(p==='/api/mediakit/import' && req.method==='POST'){
      const body=await readBody(req);
      const job=currentWorkspaceItems(state.jobs).find(j=>j.id===body.jobId&&j.type==='mediakit-erase'&&j.status==='completed');
      if(!job?.result?.output)throw Error('当前产品中找不到已完成的处理结果');
      return json(res,200,{asset:await importCleanSegment(job,body)});
    }
    if(p==='/api/mediakit/choose-folder' && req.method==='POST'){
      const workspace=state.workspaceId||'default';
      if(!['darwin','win32'].includes(process.platform))throw Error('当前系统不支持文件夹选择窗口');
      const folder=await chooseFolder('选择去字幕片段的保存文件夹');
      if(!folder)return json(res,200,{cancelled:true});
      if((state.workspaceId||'default')!==workspace)throw Error('产品已切换，请重新选择');
      const now=Date.now(),folderChoice=randomUUID();
      for(const [id,choice] of folderChoices)if(choice.expires<=now)folderChoices.delete(id);
      folderChoices.set(folderChoice,{workspace,folder:path.resolve(folder),expires:now+30*60*1000});
      return json(res,200,{folderChoice,folder:path.resolve(folder)});
    }
    if(p==='/api/mediakit/move' && req.method==='POST'){
      const body=await readBody(req),asset=state.assets.find(item=>item.id===body.assetId&&item.id.startsWith('mediakit-'));
      if(!asset)throw Error('当前产品找不到这条去字幕素材');
      return json(res,200,{asset:await moveCleanSegment(asset,body,state.workspaceId||'default')});
    }
    if(p==='/api/mediakit/reveal' && req.method==='POST'){
      const {assetId}=await readBody(req);
      const asset=state.assets.find(item=>item.id===assetId&&item.id.startsWith('mediakit-'));
      if(!asset||!state.libraryRoot)throw Error('当前产品找不到这条去字幕素材');
      const file=await fsp.realpath(asset.path).catch(()=>null),root=await fsp.realpath(state.libraryRoot);
      if(!file||(!asset.registeredFolder&&!file.startsWith(root+path.sep)))throw Error('素材文件已移动或不存在，请重新扫描素材库');
      const result=process.platform==='darwin'?await run('open',['-R',file]):
        process.platform==='win32'?await run('explorer.exe',['/select,'+file]):await run('xdg-open',[path.dirname(file)]);
      if(result.code!==0&&!(process.platform==='win32'&&result.code===1))throw Error('无法打开系统文件管理器');
      return json(res,200,{opened:true});
    }
    if(p==='/api/recognition/settings' && req.method==='GET') return json(res,200,{...recognitionService.settings(state.workspaceId||'default'),report:recognitionService.last(state.workspaceId||'default')});
    if(p==='/api/recognition/settings' && req.method==='POST') return json(res,200,await recognitionService.saveSettings(state.workspaceId||'default',await readBody(req)));
    if(p==='/api/recognition/library' && req.method==='POST') return json(res,200,await recognitionService.saveConfirmed(state.workspaceId||'default',await readBody(req)));
    if(p==='/api/jobs/recognition' && req.method==='POST') {
      const body=await readBody(req),context=workflowContext();
      if(body.benchmarkId!==context.benchmark?.id)throw Error('对标已切换，请刷新后重试');
      const active=currentWorkspaceItems(state.jobs).find(j=>j.type==='recognition'&&j.benchmarkId===context.benchmark.id&&['queued','running'].includes(j.status));
      if(active)return json(res,202,{job:active,reused:true});
      const options={region:recognitionEngine.region(body.region),glossary:String(body.glossary||'').slice(0,12000),useConfirmed:body.useConfirmed!==false,persistReport:false};
      const job=await createBackgroundJob('recognition',async report=>{
        const result=await recognitionService.review(context.benchmark,context.workspaceId,options,report);
        const current=state.benchmarksByWorkspace?.[context.workspaceId];
        if(current?.id===context.benchmark.id){
          state.recognitionReports ||= {};
          state.recognitionReports[context.workspaceId]=result;
          await saveState();
        }
        return result;
      },{benchmarkId:context.benchmark.id});
      return json(res,202,{job});
    }
    if(p==='/api/storyboard' && req.method==='GET') return json(res,200,{benchmarkId:state.benchmark?.id,scenes:state.benchmark?.scenes||storyboardEngine.storyboard(state.benchmark),glossary:state.glossaries?.[state.workspaceId||'default']||'',mode:'local-editorial'});
    if(p==='/api/storyboard/continuity' && req.method==='POST'){
      const {benchmarkId,scenes}=await readBody(req),benchmark=state.benchmark;
      if(!benchmark||benchmark.id!==benchmarkId)throw Error('对标已切换，请重新检查');
      const checked=storyboardEngine.validateScenes(scenes);
      if(checked.some(scene=>scene.end>benchmark.duration+.05))throw Error('请先检查镜头时间');
      return json(res,200,{benchmarkId,notes:await checkContinuity(benchmark,checked)});
    }
    if (p==='/api/storyboard/ai' && req.method==='GET') {
      const {models,endpointId,endpointActive}=await arkSettings();
      return json(res,200,{ready:Boolean(await arkKey()),models,endpointId,endpointActive});
    }
    if (p==='/api/storyboard/ai/key' && req.method==='POST') {
      if (!isLocalPageRequest(req)) {
        return json(res,403,{error:'请在本机 ShotFlow 页面配置密钥'});
      }
      const body=await readBody(req), key=String(body.key || '').trim();
      if (!/^[a-z0-9_-]{20,256}$/i.test(key)) throw Error('API Key 格式不正确');
      await saveLocalKey(ARK_KEY_FILE,key);
      return json(res,200,{ready:true});
    }
    if (p==='/api/storyboard/ai/endpoint' && req.method==='POST') {
      if (!isLocalPageRequest(req)) return json(res,403,{error:'请在本机镜策页面配置接入点'});
      const body=await readBody(req);
      if (body.disable===true) {
        const {endpointId}=await arkSettings();
        await saveLocalKey(ARK_ENDPOINT_FILE,JSON.stringify({id:endpointId,active:false}));
        return json(res,200,{endpointActive:false});
      }
      const endpointId=String(body.endpointId||'').trim();
      if (!/^ep-[0-9]{14}-[a-z0-9]+$/i.test(endpointId)||endpointId.length>80) throw Error('请输入有效的方舟接入点 ID');
      const apiKey=await arkKey();
      if (!apiKey) throw Error('请先配置方舟 API Key');
      const frame=await run(FFMPEG,['-v','error','-f','lavfi','-i','color=c=red:s=384x384',
        '-frames:v','1','-c:v','mjpeg','-f','image2pipe','pipe:1'],{binary:true});
      if(frame.code!==0||!frame.stdout.length)throw Error('无法生成方舟接入点测试图');
      const result=await arkStoryboard.checkEndpoint({model:endpointId,apiKey,frame:frame.stdout});
      await saveLocalKey(ARK_ENDPOINT_FILE,JSON.stringify({id:endpointId,active:true}));
      return json(res,200,{endpointActive:true,...result});
    }
    if (p==='/api/storyboard/ai' && req.method==='POST') {
      if (!isLocalPageRequest(req)) return json(res,403,{error:'请从本机 ShotFlow 发起分析'});
      const body=await readBody(req), context=workflowContext();
      const apiKey=await arkKey();
      if (!apiKey) throw Error('请先在分镜页配置火山方舟 API Key');
      if (!context.benchmark || context.benchmark.id!==body.benchmarkId) throw Error('对标视频已切换');
      const {models}=await arkSettings();
      if (!models.some(model=>model.id===body.model)) throw Error('方舟模型设置已变更，请刷新页面后重试');
      const scenes=storyboardEngine.validateScenes(body.scenes);
      if (scenes.some(s=>s.end>context.benchmark.duration+.05)) throw Error('请检查原片时间范围');
      const active=currentWorkspaceItems(state.jobs).find(j=>j.type==='storyboard-ai'&&j.benchmarkId===context.benchmark.id&&['queued','running'].includes(j.status));
      if (active) return json(res,202,{job:active,reused:true});
      const job=await createBackgroundJob('storyboard-ai',report=>arkStoryboard.analyze({scenes,benchmark:context.benchmark,model:body.model,apiKey,report,boundaryOnly:body.boundaryOnly===true,readFrame:async time=>fsp.readFile(await benchmarkFrame(context.benchmark,time))}),
        {benchmarkId:context.benchmark.id,boundaryOnly:body.boundaryOnly===true});
      return json(res,202,{job});
    }
    if(p==='/api/storyboard/chatcut' && req.method==='POST'){
      if(!isLocalPageRequest(req))return json(res,403,{error:'请从本机镜策使用 ChatCut 候选'});
      const body=await readBody(req),context=workflowContext();
      const key=scopedDraftKey('benchmark-workflow',context.workspaceId);
      const draft=state.drafts?.[key];
      const scenes=storyboardEngine.validateScenes(draft?.benchmarkId===context.benchmark?.id?draft?.scenes:context.benchmark?.scenes);
      const task=chatCut.taskFor(context,scenes);
      if(body.action==='export')return json(res,200,{task});
      if(body.action!=='import'&&body.action!=='clear')throw Error('未知的 ChatCut 候选操作');
      const imported=body.action==='import'?chatCut.validateResult(body.result,task):null;
      if(imported?.accepted===0)return json(res,200,imported);
      state.chatCutCandidates??={};
      if(imported)state.chatCutCandidates[context.workspaceId]={token:task.token,byScene:imported.byScene};
      else delete state.chatCutCandidates[context.workspaceId];
      if(draft)draft.planStale=true;
      await saveState();
      return json(res,200,imported||{accepted:0,rejected:[]});
    }
    if(p==='/api/storyboard/plan' && req.method==='POST') {
      const body=await readBody(req);
      if(unified&&body.repeatPolicy)frameRun.normalize(body);
      if(!state.benchmark || body.benchmarkId!==state.benchmark.id) throw new Error('对标视频已变化，请重新读取分镜');
      let scenes=storyboardEngine.validateScenes(body.scenes);
      const glossary=String(body.glossary||'').slice(0,12000);
      const original=body.productionMode==='original';
      if(original){
        const locks=workflowContext().originalLocks||[];
        scenes=scenes.map(scene=>({...scene,retainOriginal:scene.retainOriginal===true||
          lockedSource({id:scene.id,sourceRange:scene},locks)})).sort((a,b)=>a.start-b.start);
      }
      const result=!original&&body.optimize?storyboardEngine.optimize(scenes,glossary):{scenes,changes:[],note:original?'按原片时间线匹配。':'已保留确认文案，重新匹配产品素材'};
      scenes=result.scenes;
      const pick=workflowContext();
      if(original){
        pick.reviewHolds=await require('./review-holds').load(DATA);
        await v9.applyScope(pick,body,exclusions);
      }
      const assets=pick.assets;
      const featured=original&&pick.materialScope==='all'?await creatorAssets(pick,true):[];
      if(body.benchmarkId!==state.benchmark?.id)throw Error('对标视频已变化，请重新读取分镜');
      let chatCutByScene;
      const savedCandidates=state.chatCutCandidates?.[state.workspaceId||'default'];
      if(original&&savedCandidates){
        const task=chatCut.taskFor(workflowContext(),scenes);
        if(savedCandidates.token===task.token)chatCutByScene=savedCandidates.byScene;
      }
      const first=storyboardEngine.matchScenes(scenes,assets,{original,automatic:original,rebuildSubtitles:original,chatCutByScene,speechRate:state.benchmark.speechRate,useOriginalTiming:original||body.trial===true,keepLocks:body.keepLocks===true,previousPlan:body.previousPlan||[]});
      const modern=original&&body.replacementTargetPercent!=null;
      let creatorMarks,sourceContext;
      if(modern&&body.replacementBasis==='replaceable'){
        const inputs={...body,originalCoverageRange:true,requestedOutputCount:body.count,
          variants:[{plan:body.keepLocks?body.previousPlan||[]:[]}]};
        sourceContext=await productionContext(inputs);
        creatorMarks=sourceContext.creatorMarks;
        body.replacementBudget=inputs.replacementBudget;
      }
      const band=modern?originalProduction.replacementTarget(body):null;
      const requested=Math.max(1,Math.min(500,Math.floor(Number(body.count)||1)));
      const strategy=modern?matchingStrategy(body):'strict';
      let adaptiveDraft;
      if(modern&&strategy==='adaptive'){
        const context={...workflowContext(),materialScope:pick.materialScope,assets:[...assets,...featured],productionScenes:scenes,chatCutByScene,reviewHolds:pick.reviewHolds,
          timingReport:state.recognitionReports?.[state.workspaceId||'default']};
        context.productionScenes=require('./production-evidence').syncedScenes(scenes,context.benchmark,context.timingReport);
        if(unified){
          await require('./local-overlay').attach(context,DATA);
          if(phMode.isStudio(context)){
            await require('./ph-captions').apply(context,DATA);
            await require('./ph-caption-recheck').align(context,{root:DATA,run,python:OCR_PYTHON});
            context.phSpokenEdges=require('./ph-direction').spokenEdges(state.jobs,context);
            await stock.enrich(context,await phResources(true));
            context.assets=context.assets.filter(a=>!phMode.sameReference(a,context.benchmark));
          }
        }
        if(sourceContext?.sourceCatalog)Object.assign(context,sourceContext);
        const matched=matchCurrent(context);
        const predictions=await require('./adaptive-intent').classify(context.productionScenes,{root:DATA,product:context.workspaceName,model:(await arkSettings()).model,cacheOnly:true});
        const total=Math.round(((await probe(context.benchmark.path)).videoDuration||context.benchmark.duration)*30);
        const verifier=createStore({root:DATA,model:(await arkSettings()).model,ffmpeg:FFMPEG,run,readTimeline:readVideoTimeline});
        const story=context.story||await verifier.continuity.source(context,total,true);
        context.story=sourceContext?.story||(creatorMarks?require('./creator-segments').protect({story,creatorMarks}):story);
        const buildWindows=()=>require('./adaptive-windows').windows(matched,context,predictions,body.keepLocks?body.previousPlan?.filter(x=>x.locked):[],unified);
        let groups=buildWindows();
        if(await require('./caption-repair').measure(context,groups))groups=buildWindows();
        // The initial plan references native files. Retimed files are materialized
        // only after their complete action passes the render pipeline.
        if(unified)for(const g of groups)g.choices=g.choices.filter(c=>!c.asset.micro);
        const editor=require('./edit-choices');
        if(body.keepLocks)editor.bind(groups,body.previousPlan);
        const engine=require('./adaptive-planner');
        const rows=engine.draftRows(groups,total,band);
        if(!rows.length||editor.missing(groups,rows[0].picks).length)throw Error('指定画面和时长或重复要求冲突，请调整后生成');
        adaptiveDraft={variants:[engine.buildPlan(groups,rows[0].picks,matched,total)]};
        if(body.keepLocks)editor.applyKeeps(adaptiveDraft.variants[0],body.previousPlan);
        result.note='智能编排按卖点选材，显示初选时间线。生成时复核画面并联合规划 '+requested+' 条。';
      }
      const built=adaptiveDraft||(modern?{variants:planner.draft(planner.groupsFor(first,{...workflowContext(),assets:[...assets,...featured]}).map(g=>
        sourceContext?.sourceCatalog&&!sourceRanges.allowed(sourceContext,g)?{...g,locked:true,choices:[]}:g),
        Math.round(((await probe(state.benchmark.path)).videoDuration||state.benchmark.duration)*30),band,requested)}
        :storyboardEngine.buildVariants(first,body.count,{original,automatic:original,benchmark:state.benchmark}));
      if(chatCutByScene)result.note+=` 已纳入 ChatCut 的 ${Object.keys(chatCutByScene).length} 镜候选，成片前仍须复核。`;
      const variants=built.variants.map((plan,i)=>({id:`combination-${i+1}`,name:`素材组合 ${i+1}`,materialScope:pick.materialScope,productionMode:original?'original':'rewrite',autoMatched:original,replacementPolicy:modern?9:original?8:undefined,creatorSegments:body.creatorSegments===true,...(modern?{matchingStrategy:strategy,replacementTargetPercent:body.replacementTargetPercent,replacementBasis:body.replacementBasis,replacementBudget:body.replacementBudget,requestedOutputCount:requested,differencePolicy:POLICY}:{}),text:scenes.map(s=>s.text).join('\n'),
        plan:!modern&&featured.length?creatorAudio.matchCreatorAudio(plan,featured):plan}));
      const featuredMatches=Math.max(0,...variants.map(v=>v.plan.filter(shot=>shot.candidateProvider==='creator-audio').length));
      if(!modern&&featured.length)result.note+=featuredMatches?` 已匹配 ${featuredMatches} 段出镜口播，使用素材原声。`:' 出镜口播没有通过整句和时长匹配，沿用对标口播。';
      const replaceable=original?variants.some(v=>v.plan.some(s=>!s.keepOriginal&&s.assetId)):built.complete;
      result.note+=replaceable?` 本轮规划 ${variants.length} 组，检查通过后可生成。`:original?' 暂无高匹配素材，提供 1 组原画方案。':' 有镜头缺少可用素材，已保留诊断方案。';
      if(modern&&body.repeatPolicy)result.note+=' 已按整片时长计算画面重复度，以实际成片核验为准。';
      else if(modern)result.note+=' 每对画面至少差 12 秒、3 个动作段。优先错开位置，同位置换画面也按实测差异验收。';
      if(replaceable&&!modern){
        const factors=built.choiceCounts.filter(n=>n>1);
        const formula=factors.length>=2&&factors.length<=8?`${factors.join(' × ')} = `:'';
        result.note+=` 候选组合上限 ${formula}${built.possible} 组。`;
      }
      state.benchmark.scenes=scenes;
      if(!original)state.benchmark.transcript=scenes.map(s=>s.text).join('\n');
      state.glossaries=state.glossaries||{};state.glossaries[state.workspaceId||'default']=glossary;
      const candidatesByScene=Object.fromEntries(first.map(s=>[s.sceneId,s.candidates]));
      // Project only the editor response. The planner above needs all matches,
      // and older API clients can still request the original full response.
      let plans;
      if(body.candidatePreview===true){
        plans=require('./public/plan-preview').compact({variants,candidatesByScene},original);
      }else{
        if(original)for(const variant of variants)variant.plan=variant.plan.map(({candidates,...shot})=>shot);
        plans=original?{variants,candidatesByScene}:{variants};
      }
      await saveState();
      return json(res,200,{...result,...plans,...(original?{creatorAssets:featured}:{})});
    }
    if(p==='/api/benchmark/frame' && req.method==='GET') {
      const benchmark=state.benchmark;
      if(!benchmark || benchmark.id!==url.searchParams.get('id'))return json(res,404,{error:'对标不存在'});
      const frame=await benchmarkFrame(benchmark,Number(url.searchParams.get('time')));
      res.writeHead(200,{'Content-Type':'image/jpeg','Cache-Control':'private, max-age=3600'});return fs.createReadStream(frame).pipe(res);
    }
    if (p === '/api/status') {
      const history=currentWorkspaceItems(state.tasks);
      const tasks=history.filter(visibleTask).map(outputLibrary.project);
      const workspaceJobs=currentWorkspaceItems(state.jobs).map(publicJob).filter(visibleJob);
      const jobs=workspaceJobs.slice(0,10);
      const latestRender=workspaceJobs.find(job=>job.type==='render-batch'&&(!job.benchmarkId||job.benchmarkId===state.benchmark?.id));
      if(latestRender&&!jobs.includes(latestRender))jobs.push(latestRender);
      return json(res, 200, { name:'镜策 ShotFlow', version:appVersion,phStudio:phMode.enabled,differencePolicy:POLICY, port:PORT, workspaceId:state.workspaceId||'default', workspaceName:state.workspaceName||'默认产品', libraryRoot:state.libraryRoot, assets:activeLibraryAssets(),...await wholeState(workflowContext()),libraryCleared:Boolean(clearedLibraryRoot()),libraryUnavailable:libraryUnavailable(),tasks, blockedHistoryCount:history.length-tasks.length, benchmark:state.benchmark, rendering, jobs, reviewBuild:'1216focus3',reviewSmallReady:fs.existsSync(path.join(ROOT,'models','ggml-small-q5_1.bin')),contentReviewRendering,cloneReady:windowsCloneReady()||(fs.existsSync(CLONE_PYTHON)&&fs.existsSync(CLONE_SCRIPT)),whisperReady:fs.existsSync(WHISPER_BIN)&&fs.existsSync(WHISPER_MODEL) });
    }
    if (p === '/api/workspace/use' && req.method === 'POST') { const body=await readBody(req);const pending=workspaceSwitch.catch(()=>{}).then(()=>useWorkspace(body.id));workspaceSwitch=pending;const workspace=await pending;return json(res,200,{workspace,assets:workspace.assets}); }
    if (p === '/api/jobs' && req.method === 'GET') return json(res,200,{jobs:currentWorkspaceItems(state.jobs).map(publicJob).filter(visibleJob).slice(0,30)});
    if (p === '/api/job' && req.method === 'GET') { const job=publicJob((state.jobs||[]).find(item=>item.id===url.searchParams.get('id')));if(!job||!visibleJob(job))return json(res,404,{error:'后台任务不存在或已禁用'});return json(res,200,{job}); }
    if (p === '/api/jobs/preflight' && req.method === 'POST') { const body=await readBody(req);body._context=await productionContext(body);const job=await createBackgroundJob('preflight',async report=>{await report(12,'检查当前分镜、素材和配音');return preflight(body)});return json(res,202,{job}); }
    if (p === '/api/jobs/render-batch' && req.method === 'POST') { const body=await readBody(req);if((body.actionReviewAuthorized===true||body.phAutoIntake===true)&&!isLocalPageRequest(req))return json(res,403,{error:'请从本机镜策发起动作复核'});if(body.repeatPolicy)return await submitFramework(req,res,body);body._context=await productionContext(body);const active=currentWorkspaceItems(state.jobs).find(item=>item.type==='render-batch'&&['queued','running'].includes(item.status));if(active)return json(res,202,{job:active,reused:true});if(body.productionMode==='original'){originalProduction.replacementTarget(body);if(body.benchmarkId!==body._context.benchmark?.id)throw Error('对标已切换');for(const v of body.variants||[])originalProduction.layout(v.plan,body._context,{automatic:v.autoMatched===true,rebuildSubtitles:true});}else for(const v of body.variants||[])storyboardEngine.validatePlan(v.plan,body._context.assets);const job=await submitProduction(body);return json(res,202,{job}); }
    if (p === '/api/draft' && req.method === 'GET') { const id=workspaceId(url.searchParams.get('workspace')||state.workspaceId||'default');const base=draftKey(url.searchParams.get('key'));const key=scopedDraftKey(base,id);const legacy=id==='default'?state.drafts?.[base]:null;return json(res,200,{draft:state.drafts?.[key]||legacy||null}); }
    if (p === '/api/draft' && req.method === 'POST') { const key=scopedDraftKey(url.searchParams.get('key'),url.searchParams.get('workspace')||state.workspaceId);const body=await readBody(req);return json(res,200,{draft:await saveDraft(key,body.draft)}); }
    if (p === '/api/draft' && req.method === 'DELETE') { const key=scopedDraftKey(url.searchParams.get('key'),url.searchParams.get('workspace')||state.workspaceId);state.drafts=state.drafts||{};delete state.drafts[key];await saveState();return json(res,200,{cleared:true}); }
    if(p==='/api/finished/import' && req.method==='POST'){
      const workspaceId=state.workspaceId||'default', upload=await receiveContentReviewVideo(req);
      const media=await probe(upload.video);if(!media.duration)throw Error('无法识别成片');
      const task={id:randomUUID(),workspaceId,createdAt:new Date().toISOString(),type:'finished-import',sourceName:upload.sourceName,output:upload.video,duration:media.duration};
      state.tasks.unshift(task);await saveState();return json(res,200,{task});
    }
    if(p==='/api/content-review/local-text'&&req.method==='POST'&&req.headers['x-shotflow-local']==='review')return json(res,200,await require('./review-brain').suggest(await readBody(req)));
    if(p==='/api/content-review/handoff' && req.method==='POST'){
      if(!isLocalPageRequest(req))return json(res,403,{error:'请从本机成片预览送去预审'});
      const body=await readBody(req);
      const workspace=state.workspaceId||'default';
      if(requestedWorkspace!==workspace)return json(res,409,{error:'请切回成片所在的商品'});
      const task=outputLibrary.list(workspace).find(t=>t.id===body.id)||
        currentWorkspaceItems(state.tasks).find(t=>t.id===body.id&&visibleTask(t));
      if(!task?.output||!isAllowedMedia(task.output)||!VIDEO_EXTS.has(path.extname(task.output).toLowerCase()))
        return json(res,404,{error:'当前商品找不到可用的成片任务'});
      const stat=await fsp.stat(task.output);
      if(await exclusions.blockedFile(workspace,task.output,stat))
        return json(res,410,{error:'该文件已禁用'});
      const taskDir=contentReviewTaskDir(Date.now()+'-'+randomUUID().slice(0,8));
      await fsp.mkdir(taskDir);
      const video=path.join(taskDir,'source'+path.extname(task.output));
      try {
        await fsp.copyFile(task.output,video);
        const cues=await require('./review-brain').cues(task);
        if((state.workspaceId||'default')!==workspace)throw Error('产品已切换，请重新送审');
        const result=await transcribeContentReviewVideo(req,{taskDir,video,cues,
          sourceTaskId:task.id,sourceName:task.sourceName||path.basename(task.output)});
        return json(res,200,result);
      } catch(error) {
        await fsp.rm(taskDir,{recursive:true,force:true}).catch(()=>{});
        throw error;
      }
    }
    if (['/api/content-review/scene-cues','/api/content-review/feedback','/api/content-review/resume','/api/content-review/recent'].includes(p)) return await reviewLocalApi(req,res,url);
    if(p==='/api/content-review/platform' && req.method==='GET'){
      if(req.headers['x-shotflow-local']!=='review'||!['127.0.0.1:'+PORT,'localhost:'+PORT].includes(req.headers.host)||req.headers['sec-fetch-site']==='cross-site')return json(res,403,{error:'仅限镜策本机页面'});
      const query=url.searchParams.get('id'),tid=url.searchParams.get('taskId');
      if(!tid&&!/^\d{1,24}$/.test(query))return json(res,400,{error:'请提供完整编号'});
      const items=[];
      for(const id of tid?[tid]:await fsp.readdir(CONTENT_REVIEW_UPLOADS).catch(e=>{if(e.code==='ENOENT')return [];throw e})){
        if(!/^\d{10,}-[a-f0-9]{8}$/i.test(id))continue;
        const f=path.join(contentReviewTaskDir(id),'platform-review.json');
        if(!fs.existsSync(f))continue;
        const rec=JSON.parse(await fsp.readFile(f,'utf8'));
        if(rec.workspace!==(state.workspaceId||'default')||rec.taskId!==id)continue;
        if(tid||[rec.id,rec.material,rec.plan,rec.account].includes(query))items.push(rec);
      }
      const official=await require('./qc-read')(DATA,state.workspaceId||'default',query,tid);
      return json(res,200,{items:items.concat(official)});
    }
    if(p==='/api/content-review/shot-cues'&&req.method==='POST'){
      if(req.headers['x-shotflow-local']!=='review'||!['127.0.0.1:'+PORT,'localhost:'+PORT].includes(req.headers.host)||req.headers['sec-fetch-site']==='cross-site')return json(res,403,{error:'请从本机镜策选择镜头'});
      const body=await readBody(req),dir=contentReviewTaskDir(body.taskId);
      const meta=JSON.parse(await fsp.readFile(path.join(dir,'metadata.json'),'utf8'));
      if((meta.workspaceId||'default')!==(state.workspaceId||'default'))throw Error('请回到原商品工作区');
      const source=path.join(dir,path.basename(meta.source)),info=await probe(source);
      const {start,end,from}=body,duration=end-start,total=info.videoDuration||info.duration;
      if(![start,end,total].every(Number.isFinite)||start<0||duration<.1499||end>total+.001)throw Error('请核对原片起止时间');
      if(from!=null&&(!Number.isFinite(from)||from<0||from+duration>total+.001||(from<end&&from+duration>start+.0001)))throw Error('请从本片其他位置选择足够长的片段');
      const opts={start,duration};if(from!=null)opts.from=from;
      const {stdout}=await require('node:util').promisify(require('node:child_process').execFile)(OCR_PYTHON,['-B','-X','utf8',path.join(ROOT,'review-shot-scan.py'),source,JSON.stringify(opts)],{windowsHide:true,timeout:180000,maxBuffer:12*1024*1024}).catch(()=>{throw Error('局部字幕识别未完成，请缩短区间重试或手动核对字幕')});
      return json(res,200,JSON.parse(stdout));
    }
    if(p==='/api/content-review/candidate'&&req.method==='POST'){
      if(req.headers['x-shotflow-local']!=='review'||!['127.0.0.1:'+PORT,'localhost:'+PORT].includes(req.headers.host)||req.headers['sec-fetch-site']==='cross-site')return json(res,403,{error:'仅限镜策本机页面'});
      const dir=contentReviewTaskDir(url.searchParams.get('taskId')),meta=JSON.parse(await fsp.readFile(path.join(dir,'metadata.json'),'utf8'));
      if((meta.workspaceId||'default')!==(state.workspaceId||'default'))throw Error('请切回原商品工作区');
      if(!/\.mp4$/i.test(req.headers['x-file-name']||''))throw Error('请选本机 MP4 镜头');
      const id='take-'+randomUUID(),target=path.join(dir,id+'.mp4');
      const upload=await receiveContentReviewVideo(req);
      try{
        const info=await probe(upload.video);
        if(!info.width||!(info.duration>0))throw Error('请确认替换文件可播放');
        await fsp.rename(upload.video,target);
        setTimeout(()=>fsp.unlink(target).catch(()=>{}),1800000).unref();
        return json(res,200,{id,duration:info.videoDuration||info.duration});
      }finally{await fsp.unlink(upload.video).catch(()=>{});await fsp.rmdir(upload.taskDir).catch(()=>{})}
    }
    if (p === '/api/content-review/timeline' && req.method === 'GET') {
      const id=url.searchParams.get('taskId');
      const meta=JSON.parse(await fsp.readFile(path.join(contentReviewTaskDir(id),'metadata.json'),'utf8'));
      if((meta.workspaceId||'default')!==(state.workspaceId||'default'))return json(res,409,{error:'请切回原商品工作区'});
      return json(res,200,await timelineForReview(id));
    }
    if (p === '/api/content-review/recheck' && req.method === 'POST') {
      const body = await readBody(req);
      const task = state.tasks.find(t=>t.id===body.outputTaskId && t.type==='content-review-repair' && t.workspaceId===(state.workspaceId||'default'));
      if (!task) throw Error('当前商品工作区找不到此导出任务');
      const recheckStart=Date.now();
      const sourceMeta=task.reviewTaskId?await fsp.readFile(path.join(contentReviewTaskDir(task.reviewTaskId),'metadata.json'),'utf8').then(JSON.parse).catch(e=>{if(e.code==='ENOENT')return {};throw e}):{};
      const reviewModel=require('./review-asr').choose(sourceMeta.modelName==='ggml-small-q5_1.bin'?'small':'base',WHISPER_MODEL);
      const result = await require('./content-review-recheck').recheckOutput({task,full:body.full===true,original:sourceMeta.source?path.join(contentReviewTaskDir(task.reviewTaskId),sourceMeta.source):null,originalSegments:sourceMeta.segments,riskTerms:body.riskTerms||[],run,ffmpeg:FFMPEG,ffprobe:FFPROBE,python:OCR_PYTHON,whisper:WHISPER_BIN,model:reviewModel,parseWhisper});
      await require('./review-receipt').write(task,result,Date.now()-recheckStart).catch(()=>{result.receiptWarning='复检摘要未保存，下次打开请重新核对。'});
      return json(res,200,result);
    }
    if (p === '/api/content-review/status') return json(res, 200, await contentReviewStatus());
    if (p === '/api/content-review/transcribe' && req.method === 'POST') return json(res, 200, await transcribeContentReviewVideo(req));
    if (p === '/api/content-review/render' && req.method === 'POST') { const body=await readBody(req);return json(res,200,{task:await renderContentReviewVideo(body)}); }
    if (p === '/api/content-review/start' && req.method === 'POST') return json(res, 202, await startContentReview());
    if (p === '/api/content-review/open-folder' && req.method === 'POST') { const result=await openContentReviewFolder();if(result.code!==0)throw new Error('无法打开模块目录');return json(res,200,{opened:true}); }
    if (p === '/api/benchmark/select' && req.method === 'POST') { const context=workflowContext();const file=await chooseVideo();if(!file)return json(res,200,{cancelled:true});return json(res,200,await analyzeBenchmark(file,context)); }
    if (p === '/api/benchmark/analyze' && req.method === 'POST') { const body=await readBody(req);return json(res,200,await analyzeBenchmark(body.path)); }
    if (p === '/api/preflight' && req.method === 'POST') { const body=await readBody(req);return json(res,200,await preflight(await withProductionContext(body))); }
    if (p === '/api/variants' && req.method === 'POST') { const body=await readBody(req);const source=String(body.script||state.benchmark?.transcript||'');return json(res,200,{variants:createVariants(source,body.count),benchmark:state.benchmark}); }
    if (p === '/api/library/select' && req.method === 'POST') { const workspace=state.workspaceId||'default'; const folder=await chooseFolder('选择当前产品的素材文件夹'); if (!folder) return json(res, 200, { cancelled:true }); return json(res, 200, { assets:await scanLibrary(folder,workspace), libraryRoot:folder }); }
    if (p === '/api/library/set' && req.method === 'POST') { const body=await readBody(req); const folder=path.resolve(String(body.path||'')); if(!folder||!fs.existsSync(folder)) throw new Error('素材库路径不存在'); return json(res,200,{assets:await scanLibrary(folder),libraryRoot:folder}); }
    if(p==='/api/library/rescan'&&req.method==='POST'){
      const workspace=state.workspaceId||'default',root=state.libraryRoot;
      if(!root)throw Error('请先选择素材库');
      const input=await readBody(req);
      if(input.identifyNew===true){
        if(!isLocalPageRequest(req))return json(res,403,{error:'请从本机镜策工作台操作'});
        return json(res,200,await scanAndIdentify(workspace,root));
      }
      return json(res,200,{assets:await scanLibrary(root,workspace),libraryRoot:root});
    }
    if (p==='/api/library/analyze'&&req.method==='POST'){
      if(!isLocalPageRequest(req))return json(res,403,{error:'请从本机镜策工作台操作'});
      const workspace=state.workspaceId||'default';
      const {limit,all}=await readBody(req);
      const result=await queueLibraryVision(workspace,{all,limit});
      return json(res,result.job?202:200,result);
    }
    if (p === '/api/library/clear-list' && req.method === 'POST') {
      if(!isLocalPageRequest(req))return json(res,403,{error:'请从本机镜策工作台清空列表'});
      if(!state.libraryRoot)throw Error('请先选择素材库');
      const id=state.workspaceId||'default';
      state.clearedLibraries=state.clearedLibraries||{};
      state.clearedLibraries[id]=state.libraryRoot;
      const draft=state.drafts?.[scopedDraftKey('benchmark-workflow',id)];
      if(draft)draft.planStale=true;
      await saveState();
      return json(res,200,{assets:[],libraryRoot:state.libraryRoot,libraryCleared:true});
    }
    if(unified&&p==='/api/library/stock'&&req.method==='GET'){
      const context=workflowContext();
      const {creatorAssets}=await wholeState(context);
      return json(res,200,await stockForLibrary(context,creatorAssets));
    }
    if(p==='/api/library/whole'&&req.method==='GET'){
      const context=workflowContext();
      return json(res,200,{workspaceId:context.workspaceId,benchmarkId:context.benchmark?.id,...await wholeState(context)});
    }
    if(p==='/api/library/whole'&&req.method==='POST'){
      if(!isLocalPageRequest(req))return json(res,403,{error:'请从本机素材库操作'});
      const body=await readBody(req),context=workflowContext(),workspace=context.workspaceId;
      const card=(await wholeState(context)).wholeLibrary.find(a=>a.id===body.id&&a.signature===body.signature);
      if(!card||workspace!==body.workspaceId||workspace!==(state.workspaceId||'default')||context.libraryRoot!==state.libraryRoot)
        return json(res,409,{error:'当前产品或素材已变更，请刷新'});
      const music=card.group===wholeTakes.folders.oneTake;
      const audioReview=body.audioReview??card.audioReview;
      if(typeof body.enabled!=='boolean'||typeof body.description!=='string'||
        (music?(body.role!==card.group||!['auto','bgm','speech'].includes(audioReview)||
          (audioReview==='bgm'&&!card.canCheckMusic)):
          (!(card.group===wholeTakes.folders.speaker?body.role===card.group:['KOL','KOC','KOL / KOC'].includes(body.role))||body.audioReview!=null)))
        return json(res,400,{error:'请核对整段信息'});
      state.wholeSettings||={};
      state.wholeSettings[workspace]||={};
      state.wholeSettings[workspace][card.settingsKey]={enabled:body.enabled,role:body.role,
        ...(music?{audioReview}:{}),
        description:body.description.trim()===card.description?state.wholeSettings[workspace][card.settingsKey]?.description:body.description.trim().slice(0,500)};
      await saveState();estimates.clear();frameBases.clear();
      return json(res,200,{workspaceId:workspace,benchmarkId:context.benchmark?.id,...await wholeState(context)});
    }
    if (p === '/api/library/update' && req.method === 'POST') { const body=await readBody(req);const asset=state.assets.find(a=>a.id===body.id);if(!asset)throw new Error('素材不存在');const start=Number(body.usableStart??asset.usableStart??0),end=Number(body.usableEnd??asset.usableEnd??asset.duration);if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end>asset.duration+.01||end<=start)throw new Error('素材可用起止时间无效');let segments=asset.segments;if(body.segmentText!==undefined){segments=String(body.segmentText).split('\n').map(s=>s.trim()).filter(Boolean).map(line=>{const m=line.match(/^(\d+(?:\.\d+)?)\s*[-–—]\s*(\d+(?:\.\d+)?)\s+(.+)$/);if(!m || Number(m[1])<start || Number(m[2])>end || Number(m[2])-Number(m[1])<.2)throw Error('片段格式为「起点-终点 描述」，并且须在素材可用范围内');return {start:Number(m[1]),end:Number(m[2]),description:m[3].slice(0,160)}});if(segments.length>30)throw Error('单个视频最多标记 30 个片段');}asset.tags=String(body.tags??(asset.tags||[]).join(',')).split(/[,，\s]+/).filter(Boolean);asset.manualTags=asset.tags;asset.enabled=asset.reviewHold||exclusions.blocked(state.workspaceId,asset)?false:(body.enabled??asset.enabled);asset.description=String(body.description??asset.description??'').slice(0,2000);asset.usableStart=start;asset.usableEnd=end;asset.segments=segments;await saveState();return json(res,200,{asset}); }
    if (p === '/api/plan' && req.method === 'POST') { const body=await readBody(req); return json(res,200,{plan:createVariants(body.script||state.benchmark?.transcript,1)[0].plan,assets:activeLibraryAssets()}); }
    if (p === '/api/render' && req.method === 'POST') { const body=await readBody(req);if(body.actionReviewAuthorized===true&&!isLocalPageRequest(req))return json(res,403,{error:'请从本机镜策发起动作复核'});delete body.sceneVoices;return json(res,200,{task:await renderPlan(await withProductionContext(body))}); }
    if (p === '/api/render/batch' && req.method === 'POST') { const body=await readBody(req);if(body.actionReviewAuthorized===true&&!isLocalPageRequest(req))return json(res,403,{error:'请从本机镜策发起动作复核'});return json(res,200,await renderBatchBackground(await withProductionContext(body),async()=>{})); }
    if (p === '/api/content-review/preview' && req.method==='GET') {
      const folder=contentReviewTaskDir(url.searchParams.get('taskId'));
      const meta=JSON.parse(await fsp.readFile(path.join(folder,'metadata.json'),'utf8'));
      if((meta.workspaceId||'default')!==(state.workspaceId||'default'))return json(res,409,{error:'请切回原商品工作区'});
      const input=path.join(folder,path.basename(meta.source));
      if(!fs.existsSync(input))return json(res,404,{error:'草稿缺少原片，请重新导入'});
      const playable=await assetPreviewFile({path:input},false);
      return await streamFile(req,res,playable);
    }
    if (p === '/api/media') return streamFile(req,res,url.searchParams.get('path')||'',false);
    if(p==='/api/library/preview'&&req.method==='GET'){
      if(url.searchParams.get('workspace')!==(state.workspaceId||'default'))return json(res,404,{error:'请切回素材所在产品'});
      const id=url.searchParams.get('id');
      const asset=id?.startsWith('creator-')?(await wholeState(workflowContext())).wholeLibrary.find(item=>item.id===id):
        activeLibraryAssets().find(item=>item.id===id);
      if(!asset)return json(res,404,{error:'素材不存在'});
      const file=await assetPreviewFile(asset,url.searchParams.get('poster')==='1');
      if(!res.destroyed)return await streamFile(req,res,file);
      return;
    }
    if ((p==='/api/outputs.zip' && req.method==='GET') || (p==='/api/outputs/open' && req.method==='POST')) {
      const open=p==='/api/outputs/open';
      if(open&&!isLocalPageRequest(req))return json(res,403,{error:'请从本机镜策工作台操作'});
      const ids=open?[(await readBody(req)).id]:url.searchParams.getAll('id');
      const {resolveOutputs,streamZip}=require('./output-downloads');
      let files;
      try{files=resolveOutputs(ids,[...outputLibrary.list(state.workspaceId||'default'),...currentWorkspaceItems(state.tasks)],currentWorkspaceItems(state.jobs),OUTPUTS,isAllowedMedia)}
      catch(error){return json(res,410,{error:error.message})}
      for(const file of files)if(await exclusions.blockedFile(state.workspaceId,file))return json(res,410,{error:'视频含禁用素材，请重新选择'});
      if(!open){
        const records=outputLibrary.list(state.workspaceId||'default');
        if(ids.some(id=>!records.some(t=>t.id===id&&['合格','重复度达标','重复度超限'].includes(t.deliveryStatus))))return json(res,409,{error:'这组视频包含无法直接打包的旧版，请在批量下载中选择保存文件夹'});
        return streamZip(res,files,OCR_PYTHON);
      }
      const folder=path.dirname(files[0]);
      const result=process.platform==='darwin'?await run('open',['-R',files[0]]):
        await run(process.platform==='win32'?'explorer.exe':'xdg-open',[folder]);
      if(result.code!==0&&process.platform!=='win32')throw Error('无法打开成片文件夹');
      return json(res,200,{opened:true});
    }
    if (p === '/api/download') return streamFile(req,res,url.searchParams.get('path')||'',true);
    if (serveStatic(res,p)) return; json(res,404,{error:'未找到'});
  } catch (error) { json(res,500,{error:error.message||String(error)}); }
}).listen(PORT, '127.0.0.1', () => {
  console.log(`镜策 ShotFlow ${appVersion} http://127.0.0.1:${PORT}`);
  creatorAssets(workflowContext(),true).catch(error=>console.error('出镜口播索引：'+error.message));
}));
