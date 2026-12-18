'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
function eligible(o, edits) {
  // Unrecognized older jobs, music, or picture replacements require the full pass.
  return !o.full && o.task.musicAdded===false && o.task.partial===true &&
    Array.isArray(edits) && edits.length>0 && edits.length<=6 &&
    edits.every(e=>['voice','subtitle'].includes(e.source)&&Number.isFinite(e.start)&&Number.isFinite(e.end)&&e.start>=0&&e.end>e.start) &&
    edits.reduce((sum,e)=>sum+e.end-e.start,0)<=22 &&
    (edits.some(e=>e.source==='voice')||o.task.audioCopied===true);
}
function samples(edits,duration){
  const values=new Set();
  const at=t=>{if(t>=0&&t<duration-.012)values.add(+t.toFixed(3))};
  for(const e of edits){
    const len=e.end-e.start;
    for(const t of [e.start-1,e.start-.22,e.end+.16,e.end+.94])at(t);
    const n=Math.max(e.source==='subtitle'?3:1,Math.ceil(len/.65));
    for(let i=0;i<n;i++)at(e.start+len*(i+.5)/n);
  }
  return [...values].sort((a,b)=>a-b);
}
async function runCheck(o,edits,dir,assess){
  const {task,run,ffmpeg,ffprobe,whisper,model,parseWhisper,python}=o;
  const start=Date.now(), errors=[],segments=[],timing={};
  let audioVerified=false,frames=[];
  const voices=edits.filter(e=>e.source==='voice').sort((a,b)=>a.start-b.start);
  if(!voices.length){
    const hash=async file=>{
      if(!file)return '';
      const r=await run(ffmpeg,['-nostdin','-v','error','-i',file,'-map','0:a:0','-c','copy','-f','hash','-']);
      return r.code===0?r.stdout.trim():'';
    };
    try{const a=await hash(o.original);audioVerified=!!a&&a===await hash(task.output)}catch{}
    if(!audioVerified)errors.push('无法确认原音轨是否保留，请试听或选择整片复检。');
  }
  // Transcribe exact sentence boundaries, without providing the expected answer as a prompt.
  for(const [i,e] of voices.entries()){
    const base='check-'+i;
    try {
      const a=await run(ffmpeg,['-nostdin','-y','-v','error','-ss',String(e.start),'-i',task.output,'-t',String(e.end-e.start),'-vn','-af','aresample=16000,apad=pad_len=5600','-ac','1','-ar','16000','-c:a','pcm_s16le',base+'.wav'],{cwd:dir});
      if(a.code!==0)throw Error();
      const w=await run(whisper,['-m',model,'-f',base+'.wav','-l','zh','-t','5','-bs','1','-bo','1','--prompt','以下是简体中文电商视频口播字幕：','-oj','-of',base],{cwd:dir});
      if(w.code!==0)throw Error();
      const text=parseWhisper(JSON.parse(await fs.readFile(path.join(dir,base+'.json'),'utf8'))).map(x=>x.text).join('').trim();
      if(!text)throw Error();
      segments.push({start:e.start,end:e.end,text});
    }catch{errors.push(e.start.toFixed(2)+' 秒口播复听未完成，请回放核对。')}
  }
  timing.audioMs=Date.now()-start;
  const times=samples(edits,Number(task.duration)||Math.max(...edits.map(e=>e.end)));
  try{
    const r=await require('./review-timeline').readFrames({video:task.output,python,ffprobe,tempDir:dir,extraTimes:times,targeted:true});
    frames=r.extraFrames||[];
    if(!frames.length||frames.length<times.length||frames.some(f=>!f.decoded))errors.push('部分抽样未能解码，请检查字幕边界。');
  }catch{errors.push('局部画面检查失败，请选择整片复检或人工核对。')}
  timing.subtitlesMs=Date.now()-start-timing.audioMs;
  const terms=Array.isArray(o.riskTerms)?o.riskTerms:[];
  const checks=edits.map(e=>({...e,terms:[...(e.terms||[]),...terms]}));
  const result=assess({edits:checks,segments,frames,errors,riskTerms:terms});
  return {...result,timing:{...timing,totalMs:Date.now()-start},scope:'local-window',outputTaskId:task.id,checkedAt:new Date().toISOString(),
    speech:{segments,audioVerified,reusedAudio:false},screen:{sampleCount:frames.length,extraSamples:frames.length,sampleTimes:frames.map(f=>f.time)}};
}
module.exports={eligible,runCheck,samples};
