'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const frame=x=>Math.round(x*30),seconds=n=>Number((n/30).toFixed(3));
const read=async file=>JSON.parse(await fs.readFile(file,'utf8'));
function windows(record,outputClock=false){
  return record.timeline.filter(p=>p.sourceId).map(p=>({
    start:outputClock?frame(p.start):p.refStart??frame(p.start),end:outputClock?frame(p.end):p.refEnd??frame(p.end),source:p.sourceId,sourceStart:frame(p.sourceStart),
    group:p.actionGroup,level:p.matchingLevel||'strict',evidence:p.evidence
  }));
}
function compareWindows(before,after){
  let gained=0,lost=0,substituted=0,same=0;
  const count=rows=>rows.reduce((n,r)=>n+r.end-r.start,0);
  for(const a of before)for(const b of after){
    const shared=Math.max(0,Math.min(a.end,b.end)-Math.max(a.start,b.start));
    if(a.source===b.source&&a.sourceStart-a.start===b.sourceStart-b.start)same+=shared;
    else substituted+=shared;
  }
  gained=count(after)-same-substituted;lost=count(before)-same-substituted;
  return {newPositionSeconds:seconds(gained),restoredOriginalSeconds:seconds(lost),otherCutAtSamePositionSeconds:seconds(substituted),
    unchangedCutSeconds:seconds(same),netFrames:gained-lost,netSeconds:seconds(gained-lost)};
}
async function comparison({task,benchmark,ffmpeg,run,readVideoTimeline}){
  const record=await read(task.manifest),parts=windows(record,true);
  if(!parts.length)return;
  const dir=path.dirname(task.manifest);
  const dest=path.join(dir,'镜策-原片与新版对照-'+record.visualChange.replacedPercent+'%.mp4');
  if(task.continuity){
    const merged=[];
    const point=require('./public/delivery').reviewPoint(task.continuity);
    if(point?.original){
      const pos=frame(point.time);
      parts.push({start:pos-15,end:pos+16});parts.sort((a,b)=>a.start-b.start);
    }
    for(const part of parts){
      const start=Math.max(0,part.start-75),end=Math.min(frame(record.timeline.at(-1).end),part.end+75);
      const prev=merged.at(-1);
      if(prev&&prev.end>=start)prev.end=end;
      else merged.push({start,end});
    }
    parts.splice(0,parts.length,...merged);
  }
  const n=parts.reduce((sum,p)=>sum+p.end-p.start,0);
  const ranges=parts.map(p=>'between(n,'+p.start+','+(p.end-1)+')').join('+');
  const portrait=benchmark.height>benchmark.width,w=portrait?450:640,h=portrait?800:360;
  const select="fps=30,select='"+ranges+"',setpts=N/(30*TB),scale="+w+":"+h+":force_original_aspect_ratio=decrease,pad="+w+":"+h+":(ow-iw)/2:(oh-ih)/2,setsar=1";
  const font=process.platform==='darwin'?'fontfile=/System/Library/Fonts/STHeiti Medium.ttc':process.platform==='win32'?"font='Microsoft YaHei'":"font='Noto Sans CJK SC'";
  const label=(text,x,color)=>"drawtext="+font+":text='"+text+"':fontcolor="+color+":fontsize=24:x="+x+":y=13";
  // Stretch only the silent left comparison pane inside each changed
  // duration. The right pane and its audio are the unmodified new take.
  let reference='';
  if(record.creatorSwaps?.length){
    const terms=record.creatorSwaps.map(x=>'min(max(N-'+x.start+',0),'+(x.end-x.start)+')*'+(x.frames-x.end+x.start)+'/'+(x.end-x.start));
    reference="fps=30,settb=AVTB,setpts='(N+"+terms.join('+')+")/(30*TB)',";
  }
  const graph=['[0:v]'+reference+select+'[a]','[1:v]'+select+'[b]',
    '[a][b]hstack=inputs=2:shortest=1,pad=iw:ih+52:0:52:color=0x201d26,'+label(reference?'原片（段内对齐）':'原片',22,'white')+','+label('智能编排',w+22,'0xffb6d2')+'[v]',
    '[1:a]aresample=48000,asplit='+parts.length+parts.map((p,i)=>'[s'+i+']').join(''),
    ...parts.map((p,i)=>'[s'+i+']atrim=start_sample='+p.start*1600+':end_sample='+p.end*1600+',asetpts=PTS-STARTPTS[t'+i+']'),
    parts.map((p,i)=>'[t'+i+']').join('')+'concat=n='+parts.length+':v=0:a=1[audio]'];
  const temp=dest+'.tmp.mp4';
  try{
    const r=await run(ffmpeg,['-nostdin','-v','error','-y','-filter_complex_threads','2','-threads','2','-i',benchmark.path,'-threads','2','-i',task.output,
      '-filter_complex',graph.join(';'),'-map','[v]','-map','[audio]','-c:v','libx264','-preset','veryfast','-threads','3','-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart',temp]);
    if(r.code)throw Error('未能生成左右对照 '+r.stderr.slice(-220));
    const pts=await readVideoTimeline(temp);
    if(pts.length!==n||pts.some((t,i)=>Math.abs(i/30-t)>.002))throw Error('对照视频的帧数或时间戳不符');
    await fs.rename(temp,dest);
    return dest;
  }finally{await fs.rm(temp,{force:true})}
}
async function writeReport({result,benchmark,first,baseline}){
  const files=[...result.tasks,...result.previews];
  if(!files.length)return;
  let before;
  if(baseline?.manifest&&baseline.benchmarkId===benchmark.id){
    const record=await read(baseline.manifest).catch(()=>null);
    if(record?.timeline&&(record.timeline.at(-1)?.refEnd??frame(record.timeline.at(-1)?.end))===result.stats.totalFrames)before=windows(record);
  }
  const versions=[];
  for(const task of files){
    const record=await read(task.manifest),parts=windows(record,true);
    const audit=await read(task.audit);
    const frames=parts.reduce((n,p)=>n+p.end-p.start,0);
    const changes=before?compareWindows(before,parts):undefined;
    if(changes&&!(result.stats.resumed&&versions.length<result.stats.resumed))task.coverageDelta=changes;
    versions.push({output:task.output,continuity:task.continuity,deliveryStatus:require("./public/delivery").status(task),previewOnly:!!task.diagnosticPreview,frames,seconds:seconds(frames),
      recoveredSeconds:task.recoveredSeconds,intakeSeconds:task.intakeSeconds,referenceTitle:record.referenceTitle,
      ratio:record.visualChange.replacedPercent,changes,checks:{cadence:audit.cadence_ok,audio:audit.audio_payload_unchanged,suspectFrames:audit.suspect_frames?.length},
      creatorSwaps:record.creatorSwaps,outputFrames:audit.frames,windows:parts});
  }
  const dest=path.join(path.dirname((first||files[0]).manifest),'智能编排核对汇总.json');
  await fs.writeFile(dest,JSON.stringify({benchmark:benchmark.name,comparisonBaseline:before?baseline.output:undefined,
    totalFrames:result.stats.totalFrames,requested:result.requestedCount,delivered:result.tasks.filter(t=>require('./public/delivery').status(t)==='合格').length,versions,
    repairs:result.repairs,stopReason:result.stats.stopReason,previousCutsSkipped:result.stats.previousCutsSkipped,
    policy:result.stats.policy,pairs:result.pairs,gaps:result.gaps,review:result.matchAudit},null,2),{mode:0o600});
  return dest;
}
module.exports={comparison,writeReport,compareWindows,windows};
