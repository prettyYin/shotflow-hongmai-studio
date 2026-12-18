const fs = require('fs/promises');
const path = require('path');

function subtitleTime(seconds) {
  const n = Math.round(seconds * 100);
  return Math.floor(n / 360000) + ':' + String(Math.floor(n / 6000) % 60).padStart(2,'0') + ':' + String(Math.floor(n / 100) % 60).padStart(2,'0') + '.' + String(n % 100).padStart(2,'0');
}

async function matchedGain({run,ffmpeg,source,voice,start,span,format='aformat=channel_layouts=stereo'}) {
  async function measure(input, filter) {
    const result=await run(ffmpeg,['-hide_banner','-nostats',...input,'-af',filter+',volumedetect','-f','null','-']);
    const match=/mean_volume:\s*(-?[\d.]+) dB/.exec(result.stderr);
    return result.code===0 && match?Number(match[1]):null;
  }
  const [originalDb,voiceDb]=await Promise.all([
    measure(['-ss',String(start),'-t',String(span),'-i',source,'-vn'],'aformat=channel_layouts=stereo'),
    measure(['-i',voice],format)
  ]);
  if(originalDb==null || originalDb<=-55 || voiceDb==null)return 0;
  let gain=Math.max(-20,Math.min(28,originalDb-voiceDb));
  for(let i=0;i<6;i++){
    const after=await measure(['-i',voice],format+',volume='+gain.toFixed(2)+'dB,alimiter=limit=0.96:level=0:release=15');
    if(after==null || Math.abs(originalDb-after)<0.65)break;
    const adjusted=Math.max(-20,Math.min(28,gain+(originalDb-after)*1.6));
    if(Math.abs(adjusted-gain)<0.1)break;
    gain=adjusted;
  }
  return gain;
}
async function renderLocalEdits(body, context) {
  const {source, metadata, dir, run, ffmpeg, ffprobe, mediaDuration, createVoice} = context;
  const duration = await mediaDuration(source);
  if (!Array.isArray(body.edits) || !body.edits.length || body.edits.length > 200) throw Error('请选择需要修改的片段（每次最多 200 个）');
  const probe = await run(ffprobe,['-v','error','-select_streams','v:0','-show_entries','stream=width,height:stream_side_data=rotation','-of','json',source]);
  const raw=JSON.parse(probe.stdout).streams[0];
  const vertical=raw.side_data_list?.some(x=>Math.abs(x.rotation)%180===90);
  const [width,height]=vertical?[raw.height,raw.width]:[raw.width,raw.height];
  body={...body,edits:await require('./review-snap').refine(body.edits,source,context.python)};
  const shots=[];
  const args = ['-y','-hide_banner','-loglevel','error','-i',source];
  const audio = [], masks = [], overlays = [], voiceWindows = [], edits = [];
  const subHeader = '[Script Info]\nScriptType: v4.00+\nPlayResX: '+width+'\nPlayResY: '+height+'\n[V4+ Styles]\nFormat: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding\nStyle: Default,Microsoft YaHei,28,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,1,0,5,0,0,0,1\n[Events]\nFormat: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text\n';
  const mode=body.voiceMode==='clone'?'clone':'system';
  const changingShots=body.edits.some(e=>e.source==='shot');
  const music=!changingShots&&['light','bright'].includes(body.mix)&&Number(body.volume)>0;
  if(changingShots){
    if(body.edits.some(e=>e.source==='voice'))throw Error('换画面保留原音轨，请单独处理重配。');
    for(const shot of body.edits.filter(s=>s.source==='shot')){
      if(body.edits.some(e=>e.source!=='shot'&&Number(e.start)<Number(shot.end)&&Number(e.end)>Number(shot.start)))throw Error('同一位置已有口播或字幕修改，请在换画面里核对要补的字幕，避免重复覆盖。');
    }
  }
  const usesVoice=body.edits.some(e=>e.source==='voice');
  const bed=usesVoice&&body.bed?path.join(dir,'background.audio'):null;
  if(bed){
    await fs.writeFile(bed,Buffer.from(body.bed,'base64'));
    if(await mediaDuration(bed)<Math.max(...body.edits.filter(e=>e.source==='voice').map(e=>Number(e.end))))throw Error('独立伴奏长度未覆盖所选时段');
    args.push('-i',bed);
  }
  for (const item of body.edits) {
    const start = Number(item.start), end = Math.min(duration,Number(item.end)), text = String(item.text || '').trim();
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || !text || text.length > 600 || !['voice','subtitle','shot'].includes(item.source)) throw Error('请检查片段时间和确认稿，每段限 600 字');
    const original = String(item.original || '').slice(0,600);
    const terms = Array.isArray(item.terms) ? item.terms.filter(x=>typeof x==='string' && x.length<=100) : [];
    edits.push({start,end,text,original,terms,box:item.source==="subtitle"?item.box:undefined,source:item.source});
    if(item.source==='shot'){
      const file=context.takes?.get(item);
      if(!file||item.end>duration+.05||end-start<.15||shots.length>=20)throw Error('请确认镜头区间，每段至少 0.15 秒，每次最多 20 段');
      if(shots.some(x=>x.start<end&&x.end>start))throw Error('两个换画面区间重叠，请只保留一个或调整时间');
      const donorFilters=[];
      shots.push({file,from:Number(item.from),start,end,donorFilters});
      const restored=require('./review-swap-render').restore(item,start,end,width,height,subtitleTime,donorFilters,overlays);
      Object.assign(edits.at(-1),{assetId:item.assetId,from:Number(item.from),approved:true,...restored});continue;
    }
    if (item.source === 'voice') {
      if (voiceWindows.some(pair=>start < pair.end && end > pair.start)) throw Error('两段替换口播的时间重叠，请调整');
      voiceWindows.push({start,end,idx:voiceWindows.length+1});
      const subdir = path.join(dir,'voice-'+voiceWindows.length);
      await fs.mkdir(subdir);
      if(!item.pickup && mode==='clone' && body.cloneConsent!==true)throw Error('请先确认声音授权');
      let wav;
      if(item.pickup){wav=path.join(subdir,'pickup.audio');await fs.writeFile(wav,Buffer.from(item.pickup,'base64'))}
      else {
        // Keep complete utterances so the reference transcript matches the audio.
        const segments=(metadata.segments||[]).filter(s=>s.text?.trim() && s.end>s.start);
        const preceding=segments.filter(s=>s.end<=start && start-s.end<10).sort((a,b)=>b.end-a.end);
        let ref;
        for(const s of preceding){
          if(ref && (ref.start-s.end>.4 || ref.end-s.start>8))break;
          if(s.end-s.start>8)break;
          ref={start:s.start,end:ref?.end??s.end,text:s.text+(ref?.text||'')};
          if(ref.end-ref.start>=5)break;
        }
        if(!ref || ref.end-ref.start<2.5){
          ref=segments.filter(s=>s.end-s.start>=2.5 && s.end-s.start<=10)
            .sort((a,b)=>Math.abs(a.start-start)-Math.abs(b.start-start))[0];
        }
        if(mode==='clone')ref=require('./review-sound').selected(metadata,body.referenceIndex)||require('./review-asr').recommend(segments,start,end)||(segments.some(s=>s.sound)?null:ref);
        if(mode==='clone'&&!ref)throw Error('未找到合适的参考句，请使用补录或系统音');
        const speak=text.replace(/\n+/g,'。').replace(/([，。！？])+/g,'$1').replace(/([^，。！？]{10,18})(然后|接着|但是|所以|再来|最后)/g,'$1，$2');
        wav=await createVoice(speak,mode,source,metadata.referenceText,subdir,ref);
        if(mode==='clone')Object.assign(edits[edits.length-1],{cloneConsent:true,referenceWindow:ref&&[ref.start,ref.end]});
      }
      edits[edits.length-1].voiceMode=item.pickup?'pickup':mode;
      const original=(metadata.segments||[]).find(s=>Math.abs(s.start-start)<.05&&Math.abs(s.end-end)<.05);
      const inputSeconds=await mediaDuration(wav),windowLength=end-start;
      if(!Number.isFinite(inputSeconds)||inputSeconds<=0)throw Error('没有识别到有效配音时长');
      const aligned=await require('./review-voice-fit').fit({wav,seconds:inputSeconds,windowLength,generated:!item.pickup,original,dir:subdir,ffmpeg,run,measure:mediaDuration});
      const {rate,lead,rest,seconds,rawSeconds,trimmed}=aligned;
      wav=aligned.wav;
      Object.assign(edits[edits.length-1],{voiceSeconds:seconds,rawSeconds,trimmed,lead,rest,unfilled:Math.max(0,windowLength-lead-seconds/rate)});
      if(!item.pickup&&windowLength>1.5&&seconds/rate<windowLength*.60)throw Error('第 '+start+' 秒新口播太短，留白超过 40%。请补充文案或缩短修改区间。');
      if(rate>1.10000001)throw Error('第 '+start+' 秒需加速 '+Math.ceil((rate-1)*100-1e-6)+'%，超过 10%。原片 '+windowLength.toFixed(2)+' 秒，新声音 '+rawSeconds.toFixed(2)+' 秒，处理停顿后 '+seconds.toFixed(2)+' 秒。已保留原片。');
      edits[edits.length-1].speed=rate;
      const span=end-start;
      const delay=Math.round(lead*1000);
      const format='atempo='+rate.toFixed(5)+',aformat=channel_layouts=stereo,adelay='+delay+'|'+delay+',apad,atrim=duration='+span;
      const gain=await matchedGain({run,ffmpeg,source,voice:wav,start,span,format});
      edits[edits.length-1].gainDb=gain;
      args.push('-i',wav);
      const idx = voiceWindows.length;
      audio.push('['+(idx+(bed?1:0))+':a]'+format+',volume='+gain.toFixed(2)+'dB,afade=t=in:d=0.018,afade=t=out:st='+Math.max(0,Math.min(span,lead+seconds/rate)-.028)+':d=0.028,alimiter=limit=0.96:level=0:release=15,aresample=48000,apad,atrim=duration='+span+',asetpts=PTS-STARTPTS[dry'+idx+']');
      const background=bed?'[1:a]':'[0:a]';
      const spatial=bed?'':',aformat=channel_layouts=stereo,pan=stereo|c0=0.5*c0-0.5*c1|c1=0.5*c0-0.5*c1';
      audio.push(background+'atrim=start='+start+':end='+end+',asetpts=PTS-STARTPTS'+spatial+',aresample=48000[bed'+idx+']');
      audio.push('[dry'+idx+'][bed'+idx+']amix=inputs=2:duration=first:dropout_transition=0,volume=2[voice'+idx+']');
    } else {
      const b = item.box || {};
      if (![b.x,b.y,b.width,b.height].every(Number.isFinite) || b.x<0 || b.y<0 || b.width<=0 || b.height<=0 || b.x+b.width>1.001 || b.y+b.height>1.001) throw Error('请确认字幕覆盖范围');
      const x=Math.floor(b.x*width), y=Math.floor(b.y*height), w=Math.max(2,Math.round(b.width*width)), h=Math.max(2,Math.round(b.height*height));
      const style=item.style;
      if(style&&(!(style.height>=.012&&style.height<=.14&&style.center>=.44&&style.center<=.97)||original!==text))throw Error('请核实主字幕样式，改字请到逐句编辑');
      if(edits.slice(0,-1).some(e=>e.source==='subtitle'&&(style||e.style)&&e.start<end&&e.end>start))throw Error('同一时段有多条字幕修改，请先取消其中一条');
      const {size:baseSize,safe,lines}=require('./review-sound').caption(text,w,style?style.height*height:h,width,height,!!style);
      // Short emphasis captions often use a larger template than regular body text.
      // Preserve the original OCR bounding box instead of capping every word at the body size.
      const chars=Array.from(text).length;
      const emphasis=!style&&lines===1&&chars>0&&chars<=6&&/^[一-鿿]+$/.test(text)&&h>=height*.042&&h<=height*.105&&Array.from(original).length===chars&&b.y>.35&&b.y<.9;
      const fontSize=emphasis?Math.round(Math.min(h*.93,w*1.13/chars,width*.13)):baseSize;
      if(emphasis)Object.assign(edits.at(-1),{size:fontSize,emphasis:true});
      const px=Math.max(0,Math.floor((x-width*.015)/2)*2),py=Math.max(0,Math.floor((y-height*.007)/2)*2);
      const cw=Math.min(width-px,2*Math.ceil((x+w+width*.015-px)/2)),ch=Math.min(height-py,2*Math.ceil((y+h+height*.007-py)/2));
      const i=overlays.length,blur=Math.max(1,Math.min(22,Math.floor(Math.min(cw,ch)/5)));
      if(item.edgeFps&&cw<width*.94&&ch<height*.18&&px>1&&py>1&&px+cw<width-1&&py+ch<height-1){
        // Match the first and last video frames, including fractional frame rates.
        const a=(start-.25/item.edgeFps).toFixed(6),b=(end-.25/item.edgeFps).toFixed(6);
        masks.push('delogo=x='+px+':y='+py+':w='+cw+':h='+ch+":enable='gte(t,"+a+")*lt(t,"+b+")'");
        Object.assign(edits.at(-1),{edgeFps:item.edgeFps});
      }else masks.push("split[bg"+i+"][fg"+i+"];[fg"+i+"]crop="+cw+":"+ch+":"+px+":"+py+",boxblur="+blur+":3:1:1[soft"+i+"];[bg"+i+"][soft"+i+"]overlay="+px+":"+py+":enable='gte(t,"+start+")*lt(t,"+end+")'");
      const cx=Math.round(Math.max(width*.47,Math.min(width*.53,x+w/2))),cy=Math.round(Math.max(fontSize*lines,Math.min(height-fontSize*lines,style?style.center*height:y+h/2-(emphasis?h*.035:0))));
      if(style)Object.assign(edits.at(-1),{style:{center:+style.center,height:+style.height},originalBox:b,box:{x:0,y:Math.max(0,(cy-fontSize*lines)/height),width:1,height:2*fontSize*lines/height}});
      const shift=item.edgeFps?Math.min(.009,.35/item.edgeFps):0;
      const face=emphasis?'\\b0\\bord'+Math.max(1,Math.round(fontSize*.07))+'\\shad1\\blur'+(fontSize*.0116).toFixed(2)+'\\3c&H373B43&\\1c&HFAFAFA&':'\\b1\\bord'+Math.max(1,Math.round(fontSize*.058))+'\\shad1';
      overlays.push('Dialogue: 0,'+subtitleTime(Math.max(0,start-shift))+','+subtitleTime(end-shift)+',Default,,0,0,0,,{\\an5'+face+'\\pos('+cx+','+cy+')\\fs'+fontSize+'}'+safe);
    }
  }
  if(music){
    const score=path.join(dir,'score.wav');
    await require('./review-sound').music(score,body.mix,Math.min(1,Number(body.volume)/100),duration,[...(metadata.segments||[]),...voiceWindows]);
    args.push('-i',score)
  }
  if (overlays.length) {
    await fs.writeFile(path.join(dir,'edits.ass'),subHeader+overlays.join('\n')+'\n','utf8');
    masks.push("ass=filename=edits.ass");
  }
  const video=[];
  if(shots.length){
    let prev='[0:v:0]';
    shots.forEach(({file,from,start,end,donorFilters},i)=>{
      const idx=1+voiceWindows.length+Number(!!bed)+Number(music)+i;
      args.push('-ss',String(from),'-t',String(end-start),'-i',file);
      video.push('['+idx+':v:0]scale='+width+':'+height+':force_original_aspect_ratio=increase,crop='+width+':'+height+',setsar=1,'+(donorFilters.length?donorFilters.join(',')+',':'')+'settb=AVTB,setpts=PTS-STARTPTS+'+start+'/TB[shot'+i+']');
      video.push(prev+'[shot'+i+']overlay=0:0:repeatlast=1:enable=\'gte(t,'+start+')*lt(t,'+end+')\'[swap'+i+']');
      prev='[swap'+i+']';
    });
    if(masks.length)video.push(prev+masks.join(',')+'[subbed]');
    args.push('-map',masks.length?'[subbed]':prev);
  }else{
    args.push('-map','0:v:0');
    if(masks.length)args.push('-vf',masks.join(','));
  }
  if(shots.length||masks.length)args.push('-c:v','libx264','-preset','veryfast','-crf','18','-pix_fmt','yuv420p');
  else args.push('-c:v','copy');
  if (voiceWindows.length||music) {
    const parts=[];let cursor=0;
    function retain(start,end){
      if(end<=start)return;
      const tag='original'+parts.length;
      audio.push('[0:a]atrim=start='+start+':end='+end+',asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo['+tag+']');
      parts.push('['+tag+']');
    }
    for(const w of voiceWindows.sort((a,b)=>a.start-b.start)){
      retain(cursor,w.start);parts.push('[voice'+w.idx+']');cursor=w.end;
    }
    retain(cursor,duration);
    audio.push(parts.join('')+'concat=n='+parts.length+':v=0:a=1[out]');
    if(music){
      audio.push('[out]['+(1+voiceWindows.length+(bed?1:0))+':a]amix=inputs=2:duration=first:dropout_transition=0,volume=2,alimiter=limit=0.96:level=0[mixed]');
    }
    args.push('-map',music?'[mixed]':'[out]','-c:a','aac','-b:a','192k');
  } else args.push('-map','0:a?','-c:a','copy');
  if(video.length||audio.length)args.push('-filter_complex',video.concat(audio).join(';'));
  const output=path.join(dir,'局部修复成片.mp4');
  args.push('-movflags','+faststart',output);
  const result=await run(ffmpeg,args,{cwd:dir});
  if(result.code!==0) throw Error('局部修复导出失败：'+result.stderr.slice(-400));
  if(shots.length||masks.length){
    const actual=await mediaDuration(output);
    if(!actual||Math.abs(actual-duration)>.20)throw Error('修复后时长异常，请检查素材与剪辑点');
  }
  await fs.writeFile(path.join(dir,'edits.json'),JSON.stringify(edits,null,2));
  return {output,duration,musicAdded:music,subtitleTiming:edits.filter(e=>e.source==='subtitle').map(({start,end,edgeFps})=>({start,end,edgeFps})),voiceTiming:edits.filter(e=>e.source==='voice').map(({start,end,rawSeconds,voiceSeconds,trimmed,speed})=>({start,end,rawSeconds,voiceSeconds,trimmed,speed})),shotCount:shots.length,restoredCaptions:edits.reduce((n,x)=>n+(x.captions?.length||0),0),audioCopied:!music&&!voiceWindows.length,maxSpeed:Math.max(1,...edits.map(e=>e.speed||1)),voiceMode:voiceWindows.length?[...new Set(edits.filter(e=>e.voiceMode).map(e=>e.voiceMode))].join('+'):'original',originalAudioReplaced:false,subtitleBurned:!!overlays.length,partial:true};
}
module.exports={renderLocalEdits,matchedGain};
