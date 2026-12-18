'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const {randomUUID} = require('crypto');
const {validatePlan, renderSubtitleCues,durationFit} = require('./storyboard');

const filterPath = file => file.replace(/\\/g,'/').replace(/:/g,'\\:').replace(/'/g,"'\\\\''");
const concatLine = file => `file '${file.replace(/'/g,"'\\''")}'`;

async function render(body, context, deps) {
  const selected = validatePlan(body.plan,context.assets);
  const id = `${Date.now()}-${randomUUID().slice(0,8)}`;
  const dir = path.join(deps.outputs,context.workspaceId,id);
  await fsp.mkdir(dir,{recursive:true});
  const width = body.resolution === '1080' ? 1080 : 720, height=width*16/9;
  const clips=[], audios=[], timeline=[], subtitles=[];
  let cursor=0;
  async function ffmpeg(args,label) {
    const r=await deps.run(deps.ffmpeg,['-y','-hide_banner','-loglevel','error','-threads','2','-filter_threads','1',...args]);
    if(r.code!==0) throw new Error(`${label}：${r.stderr.slice(-500)}`);
  }
  for(let i=0;i<selected.length;i++) {
    const item=selected[i], sceneDir=path.join(dir,`scene-${i+1}`);
    await fsp.mkdir(sceneDir,{recursive:true});
    await deps.report?.(i/selected.length,`镜头 ${i+1}/${selected.length} · 配音与画面合成`);
    const voice=body.sceneVoices?.[i] || await deps.createVoice(item.text,body.voiceMode||'system',context.benchmark?.path,String(body.referenceText||context.benchmark?.referenceText||''),sceneDir);
    const rawDuration=(await deps.probe(voice)).duration;
    if(!Number.isFinite(rawDuration)||rawDuration<=0) throw new Error(`第${i+1}段配音无有效时长`);
    const duration=Math.ceil(rawDuration*30)/30;
    // Never silently loop unrelated action or truncate speech. Slight slow-down
    // and <= half a second of held frame cover only small timing differences.
    const fit=durationFit(item.available,duration);
    if(item.strictTiming && fit.kind==='missing')throw Error(`第${i+1}镜头缺 ${fit.shortfall.toFixed(1)} 秒画面`);
    const stretch=item.strictTiming?fit.stretch:Math.min(1.25,Math.max(1,duration/item.available));
    const hold=item.strictTiming?0:Math.max(0,duration-item.available*stretch);
    if(hold>.5) throw new Error(`第${i+1}镜头口播${duration.toFixed(1)}秒，素材仅剩${item.available.toFixed(1)}秒；请选择更长片段或精简本段文案`);
    const audio=path.join(sceneDir,'aligned.wav');
    await ffmpeg(['-i',voice,'-af','apad','-t',duration.toFixed(6),'-ar','48000','-ac','2','-c:a','pcm_s16le',audio],`第${i+1}段配音对齐失败`);
    audios.push(audio);
    const cues=renderSubtitleCues(item,rawDuration);
    const srt=path.join(sceneDir,'subtitle.srt');
    await fsp.writeFile(srt,cues.map((c,n)=>`${n+1}\n${deps.srtTime(c.start)} --> ${deps.srtTime(c.end)}\n${c.text}\n`).join('\n'));
    const filters=[`setpts=(PTS-STARTPTS)*${stretch.toFixed(6)}`,`scale=${width}:${height}:force_original_aspect_ratio=decrease`,`pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black`,'setsar=1','fps=30'];
    if(hold>0) filters.push(`tpad=stop_mode=clone:stop_duration=${(hold+.04).toFixed(4)}`);
    if(body.coverOriginalSubtitles===true) filters.push('drawbox=x=iw*0.05:y=ih*0.73:w=iw*0.90:h=ih*0.15:color=black@0.68:t=fill');
    filters.push(`subtitles=filename='${filterPath(srt)}':force_style='FontName=PingFang SC,FontSize=16,Outline=1,Shadow=0,Alignment=2,MarginV=30'`);
    const clip=path.join(sceneDir,'clip.mp4');
    await ffmpeg(['-ss',String(item.sourceStart),'-t',String(Math.min(item.available,duration/stretch)),'-i',item.asset.path,'-an','-vf',filters.join(','),'-t',duration.toFixed(6),'-c:v','libx264','-threads','2','-preset','veryfast','-crf','21','-pix_fmt','yuv420p',clip],`第${i+1}镜头合成失败`);
    if((await deps.probe(clip)).duration<duration-.1) throw new Error(`第${i+1}镜头画面不足，未生成完整视频`);
    clips.push(clip);
    const start=cursor;cursor+=duration;
    timeline.push({sceneId:item.sceneId||item.id,start,end:cursor,text:item.text,subtitles:cues.map(c=>({...c,start:c.start+start,end:c.end+start})),source:item.asset.path,sourceStart:item.sourceStart,stage:item.stage,matchReason:item.matchReason,voiceDuration:rawDuration,stretch,hold});
    subtitles.push(...cues.map(c=>({...c,start:c.start+start,end:c.end+start})));
  }
  const videoList=path.join(dir,'video-concat.txt'), audioList=path.join(dir,'audio-concat.txt');
  await fsp.writeFile(videoList,clips.map(concatLine).join('\n'));
  await fsp.writeFile(audioList,audios.map(concatLine).join('\n'));
  const voice=path.join(dir,'口播.wav');
  await ffmpeg(['-f','concat','-safe','0','-i',audioList,'-c:a','pcm_s16le',voice],'配音拼接失败');
  const output=path.join(dir,`${String(body.outputName||'镜策逐镜头成片').replace(/[\\/:*?"<>|]/g,'-').slice(0,80)}.mp4`);
  await ffmpeg(['-f','concat','-safe','0','-i',videoList,'-i',voice,'-map','0:v:0','-map','1:a:0','-c:v','copy','-c:a','aac','-b:a','192k','-t',cursor.toFixed(6),'-movflags','+faststart',output],'完整成片封装失败');
  const meta=await deps.probe(output);
  if(!meta.width || !meta.hasAudio || Math.abs(meta.duration-cursor)>.15) throw new Error('成片校验失败：音视频轨道或总时长不完整');
  if(subtitles.some((cue,i)=>cue.end<=cue.start || cue.end>meta.duration+.05 || (i>0&&cue.start<subtitles[i-1].end-.001))) throw Error('成片校验失败：字幕重叠或越界');
  let qualityWarnings=[];
  if(selected.some(item=>item.strictTiming)) {
    const scan=await deps.run(deps.ffmpeg,['-hide_banner','-threads','1','-i',output,'-vf','scale=240:-2,blackdetect=d=0.25:pic_th=0.98,freezedetect=n=0.003:d=0.8','-an','-f','null','-']);
    if(scan.code!==0)throw Error('成片自动检查无法完成');
    qualityWarnings=[
      ...[...scan.stderr.matchAll(/black_start:([\d.]+)/g)].map(m=>`${Number(m[1]).toFixed(1)} 秒附近有黑场，请复看`),
      ...[...scan.stderr.matchAll(/freeze_start: ([\d.]+)/g)].map(m=>`${Number(m[1]).toFixed(1)} 秒附近画面变化较少，请复看`)
    ].slice(0,12);
  }
  const subtitle=path.join(dir,'字幕.srt'), manifest=path.join(dir,'分镜与生成记录.json');
  await fsp.writeFile(subtitle,subtitles.map((c,n)=>`${n+1}\n${deps.srtTime(c.start)} --> ${deps.srtTime(c.end)}\n${c.text}\n`).join('\n'));
  await fsp.writeFile(manifest,JSON.stringify({schemaVersion:1,workspaceId:context.workspaceId,benchmark:context.benchmark?.path,resolution:`${width}x${height}`,duration:meta.duration,timeline,checks:{allScenesRendered:true,subtitleBurned:true,audioPresent:meta.hasAudio,timing:'per-scene-audio',subtitleTiming:'clause-proportional-within-scene'}},null,2));
  return {id,workspaceId:context.workspaceId,createdAt:new Date().toISOString(),output,subtitle,voice,manifest,qualityWarnings,subtitleBurned:true,clipCount:selected.length,duration:meta.duration,resolution:`${width}×${height}`,type:'storyboard-production'};
}
module.exports={render};
