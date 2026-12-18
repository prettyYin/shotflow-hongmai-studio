'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const variants = new Map(Array.from('這裝負軟華膠體護膚產品說認實驗時無對臉後潤顯見質潔淨與療醫藥絕強變長雙過紅達選購讓輕條細紋愛開個會們來還顏緊緻彈補濕爲為頭發從邊樣幾', (c,i)=>[c,'这装负软华胶体护肤产品说认实验时无对脸后润显见质洁净与疗医药绝强变长双过红达选购让轻条细纹爱开个会们来还颜紧致弹补湿为为头发从边样几'[i]]));
for (const [raw,simple] of [['妝','妆'],['學','学'],['鏡','镜'],['圈','圈'],['條','条'],['聲','声'],['畫','画'],['歲','岁'],['選','选'],['號','号']]) variants.set(raw,simple);
function normalized(value) {
  return String(value ?? '').normalize('NFKC').replace(/[一-鿿]/g,c=>variants.get(c)||c).toLowerCase().replace(/(?!%)[\s\p{P}\p{S}]/gu, '');
}

function seconds(value) {
  const [hours, minutes, rest] = value.split(':');
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(rest.replace(',', '.'));
}

function srtCues(source) {
  return source.trim().split(/\r?\n\s*\r?\n/).flatMap(block => {
    const times = block.match(/(\d{2,}:\d{2}:\d{2}[,.]\d+)\s*-->\s*(\d{2,}:\d{2}:\d{2}[,.]\d+)\s*\r?\n([\s\S]+)/);
    return times ? [{ start: seconds(times[1]), end: seconds(times[2]), text: times[3].trim() }] : [];
  });
}

async function readSpeech({task, run, ffmpeg, whisper, model, parseWhisper}, dir) {
  const wav = path.join(dir, 'observed.wav');
  const extracted = await run(ffmpeg, ['-nostdin','-y','-loglevel','error','-i',task.output,'-vn','-ac','1','-ar','16000','-c:a','pcm_s16le',wav]);
  if (extracted.code !== 0) throw new Error('成片音轨读取失败');
  const decoded = await run(whisper, ['-m',model,'-f','observed.wav','-l','zh','-oj','-of','speech'], {cwd:dir});
  if (decoded.code !== 0) throw new Error('成片口播识别失败');
  return parseWhisper(JSON.parse(await fs.readFile(path.join(dir, 'speech.json'), 'utf8')));
}

function uniqueTerms(terms) {
  return [...new Set((Array.isArray(terms) ? terms : []).filter(term => typeof term === 'string' && normalized(term)))];
}

function assess({edits, cues, approved, riskTerms, segments, frames, errors, extraFrames=[]}) {
  const issues = [...errors];
  const residuals = [];
  const findings = [];
  const seen = new Set();
  const record = (channel, term, start, end) => {
    const key = JSON.stringify([channel, term, start, end]);
    if (!seen.has(key)) residuals.push({channel, term, start, end});
    seen.add(key);
  };
  const speechIn = (start, end) => segments.filter(item => item.end > start && item.start < end);
  const framesIn = (start, end) => frames.filter(frame => frame.decoded !== false && frame.time >= start && frame.time < end);
  function frameText(frame, region) {
    const lines = (frame.lines || []).filter(line => {
      if (!region) return true;
      if (!line.box) return false;
      const x = line.box.x + line.box.width / 2, y = line.box.y + line.box.height / 2;
      return x >= region.x && x <= region.x + region.width && y >= region.y && y <= region.y + region.height;
    });
    return lines.map(line => line.text).join('');
  }

  function scanSpeech(items, terms, window) {
    const spans = [];
    let joined = '';
    for (const item of items) {
      const start = joined.length;
      joined += normalized(item.text);
      spans.push({ start, end: joined.length, item });
    }
    for (const term of terms) {
      const needle = normalized(term);
      for (let pos = joined.indexOf(needle); pos !== -1; pos = joined.indexOf(needle, pos + needle.length)) {
        const first = spans.find(span => span.end > pos);
        const last = spans.find(span => span.end >= pos + needle.length);
        if (window && (first.item.start < window.start - .1 || last.item.end > window.end + .1)) {
          const note = `口播识别分段跨过修改边界，${first.item.start.toFixed(1)}–${last.item.end.toFixed(1)} 秒识别到“${term}”，请回放确认是否位于替换片段。`;
          if (!issues.includes(note)) issues.push(note);
        } else {
          record('voice', term, first.item.start, last.item.end);
        }
      }
    }
  }
  function scanFrames(items, terms) {
    for (const frame of items) {
      const text = normalized(frameText(frame));
      for (const term of terms) if (text.includes(normalized(term))) record('subtitle', term, frame.time, frame.time);
    }
  }
  function check(channel, start, end, expected, matched, observed) {
    findings.push({channel, start, end, expected, observed, matched});
    if (!matched) issues.push(`${channel === 'voice' ? '口播' : '字幕'} ${start.toFixed(1)}–${end.toFixed(1)} 秒未能核实确认稿，请回放核对。`);
  }
  if (edits) {
    for (const edit of edits) {
      const channel = edit.source;
      const start = Number(edit.start), end = Number(edit.end);
      if(channel==='shot'&&Number.isFinite(start)&&Number.isFinite(end)&&end>start){
        const terms=uniqueTerms([...(Array.isArray(riskTerms)?riskTerms:[]),...(edit.terms||[])]);
        scanSpeech(speechIn(start,end),terms,{start,end});scanFrames(framesIn(start,end),terms);
        const focus=extraFrames.filter(f=>f.time>=start&&f.time<end&&f.decoded);
        scanFrames(focus,terms);
        let count=0;
        for(const c of edit.captions||[]){
          const mid=(c.start+c.end)/2;
          const sample=focus.find(f=>Math.abs(f.time-mid)<.001);
          const visible=sample?frameText(sample,edit.box):'';
          const matched=!!normalized(c.text)&&normalized(visible)===normalized(c.text);
          check('subtitle',c.start,c.end,c.text,matched,visible);
          if(matched)count++;
          for(const term of terms)if(normalized(term)&&normalized(c.text).includes(normalized(term)))record('subtitle',term,c.start,c.end);
        }
        const remains=(edit.donorWords||[]).some(word=>normalized(word)&&[...focus,...framesIn(start,end)].some(f=>normalized(frameText(f)).includes(normalized(word))&&!(edit.captions||[]).some(c=>c.start<=f.time&&c.end>f.time&&normalized(c.text).includes(normalized(word)))));
        if(remains)issues.push(start.toFixed(2)+' 秒附近仍读到借用镜头的字幕，请换一段干净镜头。');
        issues.push(start.toFixed(2)+'–'+end.toFixed(2)+' 秒已换画面，'+(edit.captions?.length?'回填字幕抽查一致 '+count+'/'+edit.captions.length+' 条':'未补字幕')+'。请回放核对商品、字幕边界和切镜衔接。');continue;
      }
      if (!['voice','subtitle'].includes(channel) || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
        issues.push('修改记录包含无效时间段，请核对成片。');
        continue;
      }
      const expected = normalized(edit.text);
      const terms = uniqueTerms(edit.terms);
      if (channel === 'voice') {
        const observed = speechIn(start, end);
        scanSpeech(observed, terms, {start, end});
        const spoken = observed.map(item => item.text).join('');
        check(channel, start, end, edit.text, Boolean(expected && normalized(spoken).includes(expected)), spoken);
      } else {
        const observed = [...framesIn(start, end),...extraFrames.filter(f=>f.decoded&&f.time>=start&&f.time<end&&!frames.some(x=>x.time===f.time))];
        scanFrames(observed, terms);
        const labels = observed.map(frame => frameText(frame, edit.box));
        const matched = Boolean(expected && labels.length && labels.every(label => normalized(label).includes(expected)));
        check(channel, start, end, edit.text, matched, labels.join(' / '));
      }
    }
  } else {
    const terms = uniqueTerms(riskTerms);
    scanSpeech(segments, terms);
    scanFrames(frames, terms);
    const spoken = segments.map(item => item.text).join('');
    check('voice', 0, Math.max(0, ...segments.map(item => item.end)), approved, Boolean(normalized(approved) && normalized(spoken) === normalized(approved)), spoken);
    if (!cues.length) issues.push('缺少可定位的确认字幕，请人工核对。');
    for (const cue of cues) {
      const observed = framesIn(cue.start, cue.end);
      const labels = observed.map(frame => frameText(frame));
      const matched = Boolean(labels.length && labels.every(label => normalized(label).includes(normalized(cue.text))));
      check('subtitle', cue.start, cue.end, cue.text, matched, labels.join(' / '));
    }
  }
  return {status:residuals.length ? 'residual' : issues.length ? 'review' : 'matched', residuals, issues, findings};
}

const active = new Set();

async function recheckOutput(options) {
  const {task, python, ffprobe, riskTerms} = options;
  if (!task || task.type !== 'content-review-repair' || !task.output) throw new Error('未找到当前工作区的修复成片');
  if (active.has(task.output)) throw new Error('此成片正在复检，请稍候');
  active.add(task.output);
  let temp;
  try {
    await fs.access(task.output);
    const dir = path.dirname(task.output);
    let edits = null;
    try {
      edits = JSON.parse(await fs.readFile(path.join(dir, 'edits.json'), 'utf8'));
      if (!Array.isArray(edits) || !edits.length) throw new Error('局部修改记录无效');
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const approved = edits ? '' : await fs.readFile(path.join(dir, '修复后口播文案.txt'), 'utf8');
    let cues = [];
    if (!edits && task.subtitle) {
      try { cues = srtCues(await fs.readFile(task.subtitle, 'utf8')); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    temp = await fs.mkdtemp(path.join(dir, 'recheck-'));
    if(require('./review-focused-check').eligible(options, edits))return await require('./review-focused-check').runCheck(options,edits,temp,assess);
    const errors = [];
    let segments = [], frames = [], extraFrames=[], interval = null,audioVerified=false,reusedAudio=false,detectedDuration=task.duration,scene={};
    const begin=Date.now(),timing={};
    if(task.audioCopied&&options.original&&!edits?.some(e=>e.source==='voice')){
      const hash=async file=>{
        const v=await options.run(options.ffmpeg,['-v','error','-i',file,'-map','0:a:0','-c','copy','-f','hash','-']);
        return v.code===0&&/^SHA256=[a-f0-9]{64}$/i.test(v.stdout.trim())?v.stdout.trim():'';
      };
      try{const a=await hash(options.original);if(a&&a===await hash(task.output)){audioVerified=true;reusedAudio=!!options.originalSegments?.length}}catch{}
      if(!audioVerified&&task.shotCount)errors.push('原音轨未能核实，请试听声音和背景音乐。');
    }
    try {
      segments = reusedAudio?options.originalSegments:await readSpeech(options, temp);
      if (!segments.length) errors.push('成片未识别出清晰口播。');
    } catch (error) { errors.push(error.message); }
    try {
      timing.audioMs=Date.now()-begin;
      const times=(edits||[]).filter(e=>e.source==='shot').flatMap(e=>[+((e.start+e.end)/2).toFixed(3),...(e.captions||[]).map(c=>+((c.start+c.end)/2).toFixed(3))]);
      for (const e of (edits||[]))if(e.source==='subtitle')times.push(+((e.start+e.end)/2).toFixed(3));
      const extraTimes=Array.from(new Set(times)).slice(0,480);
      if(new Set(times).size>480)errors.push('部分字幕未逐条抽查，请分段核对。');
      const screen = await require('./review-timeline').readFrames({video:task.output, python, ffprobe, tempDir:temp,extraTimes});
      extraFrames=screen.extraFrames||[];
      timing.subtitlesMs=Date.now()-begin-timing.audioMs;
      detectedDuration=screen.duration;interval = screen.interval;
      frames = screen.frames;
      if (!frames.length || frames.some(frame => frame.decoded === false)) errors.push('部分画面未能读取，请人工核对。');
    } catch (error) { errors.push('成片画面识字未完成：' + error.message); }
    const tick=Date.now();
    if(frames.length)try{
      const v=await require('node:util').promisify(require('node:child_process').execFile)(python,['-B','-X','utf8',path.join(__dirname,'review-cues.py'),task.output,String(interval),String(frames.length)],{windowsHide:true,timeout:120000,maxBuffer:16*1024*1024});
      scene=JSON.parse(v.stdout);
      if(!scene.faceDetector||scene.samples.length<frames.length)errors.push('部分画面检查未完成，请人工核对。');
    }catch{errors.push('画面前后变化未完成复查，需人工判断。')}
    timing.sceneMs=Date.now()-tick;
    const result = assess({edits, cues, approved, riskTerms, segments, frames, errors, extraFrames});
    return {...result,timing:{...timing,totalMs:Date.now()-begin},rescan:{frames,scene,duration:detectedDuration,interval}, checkedAt:new Date().toISOString(), outputTaskId:task.id, speech:{segments,reusedAudio,audioVerified}, screen:{extraSamples:extraFrames.length,interval, sampleCount:frames.length}, scope:edits ? 'edited-segments' : 'whole-output'};
  } finally {
    active.delete(task.output);
    if (temp) await fs.rm(temp, {recursive:true, force:true}).catch(() => {});
  }
}

module.exports = {recheckOutput};
