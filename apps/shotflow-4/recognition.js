'use strict';
const {crossCheckSubtitle}=require('./public/recognition-sync');
const normalize=text=>String(text||'').normalize('NFKC').replace(/[^\p{L}\p{N}]/gu,'').toLowerCase();
const round=n=>Math.round(n*1000)/1000;
function distance(a,b){const prev=Array.from({length:b.length+1},(_,i)=>i);for(let i=1;i<=a.length;i++){let old=prev[0];prev[0]=i;for(let j=1;j<=b.length;j++){const v=prev[j];prev[j]=Math.min(prev[j]+1,prev[j-1]+1,old+(a[i-1]===b[j-1]?0:1));old=v}}return prev[b.length]}
const similarity=(a,b)=>1-distance(normalize(a),normalize(b))/Math.max(1,normalize(a).length,normalize(b).length);

function cuesFromFrames(frames,duration){
  const groups=[];let group=null;
  const sorted=frames.filter(f=>Number.isFinite(f.time)).sort((a,b)=>a.time-b.time);
  for(let i=0;i<sorted.length;i++){
    const f=sorted[i],text=String(f.text||'').trim();
    const start=i?(sorted[i-1].time+f.time)/2:0;
    const end=i+1<sorted.length?(f.time+sorted[i+1].time)/2:duration;
    if(!text){group=null;continue}
    if(group&&f.time-group.lastTime<=.8&&similarity(group.text,text)>=.86){
      group.end=end;group.lastTime=f.time;group.samples++;
      const v=group.votes.get(text)||{count:0,score:0};v.count++;v.score+=f.confidence||0;group.votes.set(text,v);
    }else{group={text,start,end,lastTime:f.time,samples:1,votes:new Map([[text,{count:1,score:f.confidence||0}]])};groups.push(group)}
  }
  return groups.map((g,i)=>{
    const [best,...rest]=[...g.votes.entries()].sort((a,b)=>b[1].count-a[1].count||b[1].score-a[1].score);
    const [text,v]=best;
    const alternatives=rest.map(([variant,vote])=>({text:variant,count:vote.count}));
    return {id:'subtitle-'+i,text,start:round(g.start),end:round(g.end),samples:g.samples,confidence:round(v.score/v.count),
      alternatives,staticOverlay:g.end-g.start>Math.max(12,duration*.6)};
  });
}

function parseGlossary(text){
  const terms=[],mappings=[];
  for(const line of String(text||'').split('\n')){const parts=line.trim().split(/=>|→|=/).map(s=>s.trim());if(parts.length===1&&parts[0])terms.push(parts[0]);else if(parts.length===2&&parts.every(Boolean)){mappings.push(parts);terms.push(parts[1])}}
  return {terms:[...new Set(terms)].slice(0,200),mappings:mappings.slice(0,200)};
}
function applyGlossary(text,glossary){let result=text;const changes=[];for(const [from,to] of parseGlossary(glossary).mappings){if(result.includes(from)){result=result.split(from).join(to);changes.push({from,to})}}return {text:result,changes}}

// Monotonic edit alignment combines text evidence and approximate ASR time.
// Missing audio words are retained as separate review units, never discarded.
function fuse(segments,cues,glossary='',duration=0){
  const audio=[];
  segments.forEach((s,segment)=>{const chars=[...normalize(s.text)];chars.forEach((char,i)=>audio.push({char,segment,time:s.start+(s.end-s.start)*(i+.5)/chars.length,start:s.start+(s.end-s.start)*i/chars.length,end:s.start+(s.end-s.start)*(i+1)/chars.length}))});
  const eligible=cues.filter(c=>!c.staticOverlay&&c.confidence>=.7);
  const screen=[];eligible.forEach((c,cue)=>[...normalize(c.text)].forEach(char=>screen.push({char,cue,time:(c.start+c.end)/2})));
  if(audio.length>3500||screen.length>4500)throw Error('当前字幕过长，请按10分钟以内片段处理');
  const w=audio.length+1,rows=screen.length+1,dp=new Uint32Array(w*rows);
  for(let j=0;j<w;j++)dp[j]=j*10;
  for(let i=1;i<rows;i++){dp[i*w]=i*10;for(let j=1;j<w;j++){
    const a=audio[j-1],b=screen[i-1],late=Math.abs(a.time-b.time)>4?10:0;
    dp[i*w+j]=Math.min(dp[(i-1)*w+j]+10,dp[i*w+j-1]+10,dp[(i-1)*w+j-1]+(a.char===b.char?0:12)+late);
  }}
  const mapped=eligible.map(()=>[]);let i=screen.length,j=audio.length;
  while(i||j){const a=audio[j-1],b=screen[i-1];if(i&&j&&dp[i*w+j]===dp[(i-1)*w+j-1]+(a.char===b.char?0:12)+(Math.abs(a.time-b.time)>4?10:0)){mapped[b.cue].push(j-1);i--;j--}else if(i&&dp[i*w+j]===dp[(i-1)*w+j]+10)i--;else j--}
  const ranges=eligible.map((cue,k)=>{const ids=mapped[k];return ids.length?{cue,from:Math.min(...ids),to:Math.max(...ids)+1}:null}).filter(Boolean).filter(r=>{const text=audio.slice(r.from,r.to).map(a=>a.char).join('');return similarity(text,r.cue.text)>=.15&&Math.abs(audio[r.from].time-r.cue.start)<4});
  const units=[],used=new Set();let cursor=0;
  function append(from,to,cue){
    if(to<=from)return;
    const selected=audio.slice(from,to),audioText=selected.map(a=>a.char).join('');
    const match=cue?similarity(audioText,cue.text):0;
    const identical=!!cue&&normalize(audioText)===normalize(cue.text);
    // An eligible, aligned screen subtitle is the primary transcript source.
    // Disagreement still needs review; OCR confidence is not correctness.
    const checked=cue?crossCheckSubtitle(cue.text,audioText,cue.alternatives):{text:audioText,changes:[]};
    const corrected=applyGlossary(checked.text,glossary);
    const needsReview=!identical||corrected.changes.length>0;
    const start=cue?cue.start:selected[0].start,end=cue?cue.end:selected.at(-1).end;
    units.push({id:'review-'+units.length,start:round(start),end:round(end),
      audioStart:round(selected[0].start),audioEnd:round(selected.at(-1).end),audioText,subtitleText:cue?.text||'',text:corrected.text,suggestedText:corrected.text,
      subtitleCues:cue?[cue]:[],glossaryChanges:corrected.changes,crossChecks:checked.changes,similarity:round(match),ocrConfidence:cue?.confidence||0,
      status:checked.changes.length?'已用口播交叉修正':identical?'一致':cue?'字幕优先 · 与声音有差异':'仅声音，需核对',needsReview,confirmed:!needsReview,
      timingSource:cue?'subtitle-sampling':'asr-character-estimate',timingEstimated:true});
    if(cue)used.add(cue.id);
  }
  function gaps(from,to){let n=from;while(n<to){let end=n+1;while(end<to&&audio[end].segment===audio[n].segment)end++;append(n,end,null);n=end}}
  for(const r of ranges){if(r.from<cursor)continue;gaps(cursor,r.from);append(r.from,r.to,r.cue);cursor=r.to}
  gaps(cursor,audio.length);
  // A displayed subtitle may break a noun (口 / 红). Join only short fragments
  // or explicit dictionary words; do not use camera cuts as sentence breaks.
  const words=['口红','面膜','皮肤','防晒',...parseGlossary(glossary).terms];
  for(let k=0;k<units.length-1;k++){
    const a=units[k],b=units[k+1],splitWord=words.some(word=>{for(let n=1;n<word.length;n++)if(normalize(a.text).endsWith(word.slice(0,n))&&normalize(b.text).startsWith(word.slice(n)))return true;return false});
    if(b.start-a.end<.6&&(splitWord||normalize(a.text).length<3||normalize(b.text).length<3)&&normalize(a.text+b.text).length<=36){
      a.text+=b.text;a.suggestedText=a.text;a.audioText+=b.audioText;a.audioEnd=b.audioEnd;a.subtitleText+=b.subtitleText;a.end=Math.max(a.end,b.end);a.subtitleCues.push(...b.subtitleCues);a.glossaryChanges.push(...b.glossaryChanges);a.crossChecks.push(...b.crossChecks);a.needsReview=true;a.confirmed=false;a.status='已合并疑似断词，请核对';units.splice(k+1,1);k--;
    }
  }
  // Sampling and ASR interpolation can overlap. Keep a monotonic timeline but
  // label all these boundaries as estimates, never as word-level alignment.
  for(let k=0;k<units.length;k++){const u=units[k];u.start=Math.max(0,Math.min(duration||Infinity,u.start));u.end=Math.min(duration||Infinity,Math.max(u.start+.05,u.end));if(k&&u.start<units[k-1].end){const mid=round((u.start+units[k-1].end)/2);units[k-1].end=Math.max(units[k-1].start+.01,mid);u.start=units[k-1].end;u.end=Math.max(u.start+.01,u.end)}}
  return {units,unmatchedSubtitles:cues.filter(c=>!used.has(c.id)),summary:{audioCharacters:audio.length,units:units.length,conflicts:units.filter(u=>!u.confirmed).length,subtitleCues:cues.length},timingNote:'字幕变化辅助分段；边界约0.25–0.5秒采样，未做字级强制对齐。'};
}
function region(value={}){const r={x:Number(value.x??.04),y:Number(value.y??.70),width:Number(value.width??.92),height:Number(value.height??.24)};if(Object.values(r).some(v=>!Number.isFinite(v))||r.x<0||r.y<0||r.width<.1||r.height<.03||r.x+r.width>1.001||r.y+r.height>1.001)throw Error('字幕区域超出画面，请检查百分比');return r}
module.exports={normalize,similarity,cuesFromFrames,parseGlossary,applyGlossary,fuse,region};
