'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {promisify}=require('node:util');
const exec=promisify(require('node:child_process').execFile);
const {randomUUID}=require('node:crypto');
const {hash}=require('./local-plan');
const {pool}=require('./local-compare');
const visual=require('./visual-frames');
const sec=n=>(n/30).toFixed(8);
const round=n=>Math.round(n*30);
function timeline(rows,total){
  let pos=0,out=0;
  const line=[];
  function add(r){
    if(r.start!==pos||r.end<=r.start||r.end>total||!r.frames)throw Error('镜头时间范围无效');
    line.push({...r,out});out+=r.frames;pos=r.end;
  }
  function keep(end){
    if(end>pos)add({start:pos,end,pos,frames:end-pos,used:end-pos,tempo:1,speed:1,audio:'original'});
  }
  for(const row of rows){keep(row.start);add(row)}
  keep(total);return line;
}
function captionTrack(ctx){
  const by=new Map();
  for(const u of ctx.timingReport?.units||[])for(const c of u.subtitleCues||[]){
    if(c.staticOverlay||!c.text||!(c.end>c.start))continue;
    by.set([c.start,c.end,c.text].join('/'),{start:round(c.start),end:round(c.end),text:c.text});
  }
  if(!by.size)for(const s of ctx.sourceScenes||[]){
    const speech=ctx.benchmark?.preparation?.localCutsOnly&&s.timingSource==='speech-recognition'&&!s.silent?s.text:'';
    const text=s.captionText||speech;
    if(text)by.set(s.start,{start:round(s.start),end:round(s.end),text});
  }
  const sorted=[...by.values()].sort((a,b)=>a.start-b.start);
  return sorted.map((c,i)=>({...c,end:Math.min(c.end,sorted[i+1]?.start??Infinity)}));
}
function captions(cues,p){
  if(!p.assetId||p.audio!=='original'||p.overlay)return [];
  if(p.parentId&&p.captions)cues=p.captions;
  const time=t=>Math.round((Math.max(p.start,Math.min(p.end,t))-p.start)*p.frames/(p.end-p.start));
  return cues.filter(c=>c.end>p.start&&c.start<p.end).map(c=>({start:time(c.start),end:time(c.end),text:c.text})).filter(c=>c.end>c.start);
}
function ass(cues,w,h){
  const fmt=n=>{
    const t=Math.round(n*100/30);
    return Math.floor(t/360000)+':'+[Math.floor(t/6000)%60,Math.floor(t/100)%60].map(n=>String(n).padStart(2,'0')).join(':')+'.'+String(t%100).padStart(2,'0');
  };
  const size=Math.round(Math.min(w*.052,h*.053));
  return ['[Script Info]','ScriptType: v4.00+','PlayResX: '+w,'PlayResY: '+h,'ScaledBorderAndShadow: yes',
    '[V4+ Styles]','Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Default,'+(process.platform==='win32'?'Microsoft YaHei':'PingFang SC')+','+size+',&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,'+Math.max(1,Math.round(size*.07))+',0,2,20,20,'+Math.round(h*.206)+',1',
    '[Events]','Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...cues.map(c=>'Dialogue: 0,'+fmt(c.start)+','+fmt(c.end)+',Default,,0,0,0,,'+String(c.text).replace(/[{}\\\r\n]/g,''))
  ].join('\n')+'\n';
}
// Join contiguous original intervals before decoding. Even a dozen
// cutaways inside a speech then use one uninterrupted audio trim.
function audioRuns(line){
  const runs=[];
  for(const p of line){
    const last=runs.at(-1);
    if(last&&last.audio==='original'&&p.audio==='original'&&last.end===p.start&&
       last.tempo===1&&p.tempo===1&&last.frames===last.end-last.start&&p.frames===p.end-p.start){
      last.end=p.end;last.frames+=p.frames;
    }else runs.push({...p});
  }
  return runs;
}
function audioFilter(line,refHasAudio){
  line=audioRuns(line);
  let idx=2;const inputs=[],filters=[];
  for(const [i,p] of line.entries()){
    const sample=p.frames*1600;
    const fromMaterial=p.audio==='material';
    if(fromMaterial)inputs.push('-i',p.file);
    const source=fromMaterial||refHasAudio?'['+(fromMaterial?idx++:1)+':a:0]atrim=start='+sec(fromMaterial?p.pos:p.start)+':end='+sec(fromMaterial?p.pos+p.used:p.end)+',asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo':
      'anullsrc=r=48000:cl=stereo';
    filters.push(source+(p.tempo!==1?',atempo='+p.tempo.toFixed(9):'')+',apad,atrim=end_sample='+sample+',asetpts=N/SR/TB[a'+i+']');
  }
  filters.push(line.map((_,i)=>'[a'+i+']').join('')+'concat=n='+line.length+':v=0:a=1[aout]');
  return {inputs,filter:filters.join(';')};
}
const originals=new Map();
async function engine({ctx,ffmpeg,ffprobe,outputs,resolution}){
  const ref=ctx.benchmark.path,total=ctx.sourceCatalog.total,info=ctx.refInfo;
  const short=resolution==='1080'?1080:720;
  const scale=Math.min(short/Math.min(info.width,info.height),1);
  const w=Math.round(info.width*scale/2)*2,h=Math.round(info.height*scale/2)*2;
  const track=captionTrack(ctx),clips=new Map(),all=new Map();
  await fs.mkdir(outputs,{recursive:true});
  const temp=await fs.mkdtemp(path.join(outputs,'.local-'));
  const invoke=async(bin,args,opts={})=>{
    try{return (await exec(bin,args,{cwd:temp,maxBuffer:32*1024*1024,timeout:240000,windowsHide:true,...opts})).stdout}
    catch(e){throw Error((e.stderr?.toString()||e.message).slice(-500))}
  };
  const run=(args,opts)=>invoke(ffmpeg,['-nostdin','-hide_banner','-v','error','-y',...args],opts);
  async function metadata(file){
    const data=JSON.parse(await invoke(ffprobe,['-v','error','-show_entries','stream=codec_type,duration,nb_frames,width,height','-of','json',file]));
    const video=data.streams.find(s=>s.codec_type==='video'),audio=data.streams.find(s=>s.codec_type==='audio');
    return {frames:Number(video?.nb_frames),video:Number(video?.duration),audio:Number(audio?.duration),width:video?.width,height:video?.height};
  }
  let hw=process.platform==='darwin';
  async function encode(p,key,subs){
    const name=key+'.mp4';
    if(subs.length)await fs.writeFile(path.join(temp,key+'.ass'),ass(subs,w,h));
    const filter=['scale='+w+':'+h+':force_original_aspect_ratio=increase','crop='+w+':'+h,'setsar=1',
      'setpts=(PTS-STARTPTS)*'+(1/p.speed).toFixed(10),'fps=30','tpad=stop_mode=clone:stop_duration=0.10','trim=end_frame='+p.frames,'setpts=N/(30*TB)',
      ...(subs.length?['ass='+key+'.ass']:[]),'format=yuv420p'].join(',');
    const args=['-filter_threads','2','-threads','3','-ss',sec(p.pos),'-t',sec(p.used),'-i',p.file||ref,'-map','0:v:0','-an','-vf',filter,'-frames:v',String(p.frames)];
    const tail=['-bf','0','-g','60','-video_track_timescale','90000','-map_metadata','-1',name];
    if(hw)try{await run([...args,'-c:v','h264_videotoolbox','-b:v',short===1080?'6100k':'3400k','-allow_sw','1',...tail])}
    catch{hw=false}
    if(!hw)await run([...args,'-c:v','libx264','-threads','4','-preset','veryfast','-crf','19',...tail]);
    const meta=await metadata(name);
    if(meta.frames!==p.frames)throw Error((p.name||'原画')+' 解码帧数不足');
    return name;
  }
  function clip(p){
    const subs=captions(track,p),key=hash([p.file||ref,p.pos,p.used,p.frames,subs]);
    if(!clips.has(key))clips.set(key,encode(p,key,subs).catch(e=>{clips.delete(key);throw e}));
    return clips.get(key);
  }
  async function decode(file){
    const raw=await run(['-threads','4','-filter_threads','1','-i',file,'-an','-vf',visual.filter,'-f','rawvideo','pipe:1'],{encoding:'buffer'});
    return visual.unpack(raw);
  }
  const refKey=hash([ref,ctx.benchmark.sourceFingerprint,ctx.benchmark.fileStamp,ctx.referenceStamp,total]);
  if(!originals.has(refKey)){
    if(originals.size>=3)originals.delete(originals.keys().next().value);
    const pending=decode(ref);
    pending.catch(()=>originals.delete(refKey));
    originals.set(refKey,pending);
  }
  all.set(ref,originals.get(refKey));
  const workers=pool();
  const original=[{start:0,end:total,file:ref,sourceStart:0}];
  async function render(plan,prior){
    require('./creator-narration').validate(plan.rows,ctx.sourceCatalog);
    const line=timeline(plan.rows,total),names=[];
    const count=line.at(-1).out+line.at(-1).frames;
    for(let i=0;i<line.length;i+=2){
      const encoded=await Promise.allSettled(line.slice(i,i+2).map(clip));
      for(const r of encoded){if(r.status==='rejected')throw r.reason;names.push(r.value)}
    }
    await fs.writeFile(path.join(temp,'clips.txt'),names.map((name,i)=>"file '"+name+"'\nduration "+sec(line[i].frames)).join('\n')+'\n');
    const {inputs,filter}=audioFilter(line,info.hasAudio);
    await run(['-f','concat','-safe','1','-i','clips.txt','-i',ref,...inputs,'-filter_complex',filter,
      '-map','0:v:0','-map','[aout]','-c:v','copy','-video_track_timescale','90000','-c:a','aac','-b:a','192k','-movflags','+faststart','film.mp4']);
    const file=path.join(temp,'film.mp4'),meta=await metadata(file);
    if(meta.frames!==count||meta.width!==w||meta.height!==h||!(Math.abs(meta.video-count/30)<.05&&Math.abs(meta.audio-count/30)<.05))
      throw Error('输出文件音画长度异常 '+JSON.stringify(meta)+' 预期 '+count+' 帧');
    // Use a fresh key per attempt, even for a rejected duplicate.
    for(const t of prior){const file=t.sampleLine[0].file;if(!all.has(file))all.set(file,await decode(file))}
    const key=randomUUID();
    all.set(key,decode(file));
    const samples=line.map(p=>({start:p.start,end:p.end,file:key,sourceStart:p.out,mediaFrames:p.frames,
      replaced:!!p.assetId,origin:p.origin,originStart:p.originStart,originFrames:p.used,wholeTake:!!p.c?.asset.creatorAudio,group:p.id}));
    let match;
    try{match=await workers.measure(samples,original,prior,total,all)}
    catch(e){all.delete(key);throw e}
    const [source,...pairs]=match;
    const diff={frames:source.frames,repeatPercent:source.percent,segments:plan.rows.map(p=>({
      id:p.id,frames:p.end-p.start,distinct:source.ranges.reduce((n,r)=>n+Math.max(0,
        Math.min(p.end,round(r.end))-Math.max(p.start,round(r.start))),0),
      reason:p.reason,group:p.visualId,source:path.basename(p.origin||p.file),name:p.name,
      kind:p.kind,audio:p.audio,estimate:p.fresh,originStart:p.originStart
    }))};
    if(!diff.frames||pairs.some(p=>!p.frames)){
      all.delete(key);return {skip:!diff.frames?'与原片画面相同':'与已生成视频画面相同'};
    }
    const id=randomUUID(),folder=path.join(outputs,id),output=path.join(folder,'镜策-'+id.slice(0,8)+'.mp4');
    const manifest=path.join(folder,'manifest.json');
    const sampleLine=samples.map(s=>({...s,file:output}));
    await fs.mkdir(folder);
    await fs.writeFile(manifest,JSON.stringify({version:'12.2.0',benchmarkId:ctx.benchmark.id,benchmark:ref,total,frames:count,output,diff,
      narrations:(ctx.sourceCatalog.blocks||[]).filter(b=>b.narration).map(b=>{
        const picks=plan.rows.filter(p=>p.start<b.end&&p.end>b.start);
        return {id:b.id,start:b.start/30,end:b.end/30,treatment:!picks.length?'keep':picks[0].parentId?'inserts':'whole',changes:picks.map(p=>p.id)};
      }),
      timeline:line.map(p=>({start:p.start/30,end:p.end/30,sourceId:p.assetId,sourceStart:p.pos/30,audioSource:p.audio,outputStart:p.out/30,
        outputEnd:(p.out+p.frames)/30,speed:p.speed,audioTempo:p.tempo,material:p.file})),sampleLine,rows:plan.rows,meta},null,2));
    await fs.rename(file,output);all.set(output,all.get(key));all.delete(key);
    return {id,output,manifest,meta,sampleLine,pairs,diff,rows:plan.rows};
  }
  return {render,close:async()=>{await workers.close();await fs.rm(temp,{recursive:true,force:true})},clips};
}
module.exports={engine,timeline,captionTrack,captions,audioRuns,audioFilter};
