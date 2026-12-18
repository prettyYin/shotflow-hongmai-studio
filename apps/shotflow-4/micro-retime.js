'use strict';
// Uniformly fit a complete silent demonstration to a fixed 30 fps window.
// Never time-stretch the benchmark, an appearance, an audio stream or a cue.
const fs=require('node:fs/promises');
const path=require('node:path');
const v9=require('./production-v9');
const {sourceInterval}=require('./storyboard');
const {conflict}=require('./review-holds');
const VERSION='silent-fit-1';

function fit(r,target,scope,voiceover=false){
  const {asset:a,min,end}=r,frames=end-min;
  // A directly indexed local shot can carry an audio stream. Only the
  // picture enters the derivative. The benchmark audio is never stretched.
  const local=!a.source&&(scope==='all'||scope===v9.LOCAL_PH&&!v9.fromCube(a));
  if(!Number.isSafeInteger(min)||min<0||!Number.isSafeInteger(frames)||frames<30||
    !Number.isSafeInteger(target)||target<30||target===frames||Math.abs(frames-target)*100>5*target||
    !a.enabled||!a.signature||a.offline||a.reviewHold||a.replay||a.micro||a.creatorAudio||!Number.isFinite(a.duration)||!a.path||
    a.source?.exception||!v9.inScope(a,scope)||!local&&(a.silent!==true||!Number.isFinite(a.source?.start)||!a.source?.name)||
    min/30<(a.usableStart||0)-.0001||end/30>Math.min(a.usableEnd??a.duration,a.duration)+.0001)return;
  const active=(a.segments||[]).filter(s=>s.start<(end-.01)/30&&s.end>(min+.01)/30);
  if(!active.length||active.some(s=>s.overlay!==false||s.visualConflict||s.complete===false||
     !voiceover&&(s.speaking===true||/开口讲解|正在说话|持续讲话|对口型|正在口播|(?:向镜头|对镜|同时)(?:讲解|说话|口播)/.test(s.description||'')))||
     !active.some(s=>s.start<=min/30+.0001&&s.end>=end/30-.0001))return;
  return {min,frames,target,speed:frames/target};
}
function held(rows,asset,spec,voiceover=false){
  return conflict(rows,{asset,sourceStart:spec.min/30,start:0,end:spec.frames/30,voiceover});
}
// A longer clip may contain one indexed gesture just over the target length.
// Reserve two frames before contact and five after the reveal, within the
// annotated clean shot. Never infer missing action from a short source.
function anchored(c,times,target,adapt){
  if(!adapt||c.localOverlay||!Array.isArray(times)||times.length!==3||
     !times.every((t,i)=>Number.isFinite(t)&&(!i||t>times[i-1])))return;
  const min=Math.floor(times[0]*30+1e-5)-2,end=Math.ceil(times[2]*30-1e-5)+6;
  if(min<c.min||end>c.max+target||end-min<=target)return;
  const spec=fit({asset:c.asset,min,end},target,adapt.scope,adapt.voiceover);
  if(!spec||held(adapt.holds||[],c.asset,spec,adapt.voiceover))return;
  const candidate=variant({...c,fit:spec,evidenceTimes:times,anchored:true});
  for(const k of ['evidence','prior','localOK','legacy','reposition','priorStrict','conflicts','forecastConflicts'])delete candidate[k];
  return candidate;
}
const current=async a=>{
  const s=await fs.stat(a.path);
  if(!s.isFile()||s.size+':'+s.mtimeMs!==a.signature)throw Error('微调速来源已变化');
};
function variant(c){
  const a=c.asset,m=c.fit;
  const id='micro-'+v9.hash([VERSION,a.id,a.path,a.signature,m]);
  const interval=sourceInterval({asset:a,assetId:a.id,sourceStart:m.min/30,sourceRange:{start:0,end:m.frames/30}});
  const duration=m.target/30;
  const evidenceTimes=c.evidenceTimes?.map(t=>(t-m.min/30)/m.speed);
  const segment=a.segments.find(s=>s.start<=m.min/30+.0001&&s.end>=(m.min+m.frames)/30-.0001);
  const asset={...a,id,signature:id,path:null,duration,usableStart:0,usableEnd:duration,
    segments:[{...segment,actions:[],start:0,end:duration}],
    micro:{...m,source:a,interval}};
  return {...c,asset,min:0,max:0,pos:0,key:id+'@0',interval,evidenceTimes,provider:'micro-retime'};
}
function converter({root,ffmpeg,run,readTimeline}){
  let cache;
  return async function render(asset){
    const {source,min,frames,target}=asset.micro;
    await current(source);
    cache??=v9.segments(path.join(root,'micro-cache-v1'));
    const signature=[VERSION,await v9.fingerprint(source.path),min,frames,target];
    const result=await (await cache).obtain(signature,async file=>{
      const args=['-nostdin','-loglevel','error','-threads','2','-filter_threads','1','-ss',String(min/30),'-i',source.path,
        '-map','0:v:0','-an','-sn','-dn','-vf','trim=duration='+(frames/30)+',settb=AVTB,setpts=(PTS-STARTPTS)*'+
        target+'/'+frames+',fps=30,trim=end_frame='+target+',settb=1/30,setpts=N','-c:v','libx264','-threads','2',
        '-preset','veryfast','-crf','15','-pix_fmt','yuv420p','-fps_mode','cfr','-r','30',file];
      const res=await run(ffmpeg,args);
      if(res.code!==0)throw Error('微调速转码失败');
      const pts=await readTimeline(file);
      if(pts.length!==target||pts.some((t,i)=>!Number.isFinite(t)||Math.abs(t-i/30)>.0001))
        throw Error('微调速未覆盖完整帧区间');
      await current(source);
    });
    asset.path=result.file;
    return result.hit;
  };
}
// The pixel audit reads the actual retimed frames. Persist the original
// source clock for holds, history, later reuse and cross-version dedup.
async function canonicalize(record,assets){
  const map=new Map(assets.filter(a=>a.micro).map(a=>[a.id,a]));
  for(const p of record.timeline){
    const a=map.get(p.sourceId);
    if(!a)continue;
    const {source,min,frames,target,speed,interval}=a.micro;
    const start=Math.round(p.start*30),end=Math.round(p.end*30);
    if(end-start!==target||p.sourceStart!==0||p.audioSource!=='benchmark')throw Error('微调速选区或音轨发生变化');
    await current(source);
    Object.assign(p,{sourceId:source.id,sourceStart:min/30,sourceSignature:source.signature,
      sourceSpeed:speed,sourceFrames:frames,reviewedSourceId:a.id,candidateProvider:'micro-retime'});
    (record.sourceChecks??=[]).push({sourceId:a.id,sourcePH:source.source?.name,derivedFrom:source.path,
      sourceTimesSec:[interval.start,interval.end],speed,output:[start,end]});
  }
}
module.exports={fit,held,anchored,variant,converter,canonicalize};
