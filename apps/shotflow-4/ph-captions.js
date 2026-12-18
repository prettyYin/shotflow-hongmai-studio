'use strict';
const fs=require('node:fs/promises'),path=require('node:path');
const clean=s=>String(s||'').normalize('NFKC').replace(/[^\u3400-\u9fff\d]/gu,'');
const usable=c=>Number.isFinite(c?.start)&&Number.isFinite(c.end)&&c.end-c.start>=.36&&c.end-c.start<=5&&
  !c.staticOverlay&&!c.estimated&&c.confidence>=.93&&c.samples>=2&&/[\u3400-\u9fff]{2}/u.test(c.text)&&!c.text.includes('�');
function derive(context,checked=[]){
  const {benchmark:b,timingReport:report,productionScenes:scenes}=context;
  if(!report||!b?.sourceFingerprint||report.sourceFingerprint!==b.sourceFingerprint||report.benchmarkId!==b.id||
     !scenes?.length||report.confirmedAt)return;
  const units=report.units||[],locked=scene=>scene.retainOriginal||scene.locked||scene.manualScriptEdit||scene.captionText?.trim()||
    context.originalLocks?.some(l=>{const x=l.sourceRange||l;return x.start<scene.end&&x.end>scene.start});
  const touchesLocked=c=>scenes.some(s=>locked(s)&&s.start<c.end&&s.end>c.start);
  const verified=[];
  function correct(c){
    const h=checked.find(h=>h.original===c.text&&h.start===c.start&&h.end===c.end&&h.text?.trim()&&
      h.times?.length>=2&&new Set(h.times).size>=2&&h.times.every(t=>t>=c.start&&t<c.end));
    if(!h||touchesLocked(c))return c;
    verified.push(h);
    return {...c,text:h.text,checkedFrames:h.times};
  }
  const mapped=units.map(u=>u.confirmed?u:{...u,subtitleCues:(u.subtitleCues||[]).map(correct)});
  const linked=mapped.flatMap(u=>u.subtitleCues||[]);
  const missing=(report.unmatchedSubtitles||[]).filter(c=>usable(c)&&!touchesLocked(c)&&
    !linked.some(x=>x.start<c.end&&c.start<x.end)).map(correct).sort((a,b)=>a.start-b.start);
  // A word-alignment failure can assign a whole speech paragraph to one shot.
  // Use a contiguous subtitle run only with sustained matching speech evidence.
  const runs=[];
  for(const c of missing){
    const prev=runs.at(-1)?.at(-1);
    if(prev&&c.start>=prev.end&&c.start-prev.end<=.3)runs.at(-1).push(c);
    else runs.push([c]);
  }
  const recovered=runs.filter(list=>{
    if(list.length<3)return false;
    const speech=clean(units.filter(u=>u.start<list.at(-1).end&&u.end>list[0].start&&!u.confirmed).map(u=>u.audioText||u.text).join(''));
    const matching=list.filter(c=>{
      const t=clean(c.text);
      return Array.from({length:t.length-2},(_,i)=>t.slice(i,i+3)).some(part=>speech.includes(part));
    });
    return matching.length>=2&&matching.length*2>=list.length;
  }).flat();
  if(!recovered.length&&!verified.length)return;
  const all=[...linked.filter(usable),...recovered].sort((a,b)=>a.start-b.start);
  const changed=[];
  const revised=scenes.map(s=>{
    if(locked(s))return s;
    const touched=verified.some(x=>x.start<s.end&&s.start<x.end);
    const lost=recovered.some(x=>x.start<s.end&&s.start<x.end);
    if(!touched&&!lost)return s;
    const cues=all.filter(c=>Math.min(s.end,c.end)-Math.max(s.start,c.start)>.075);
    if(!cues.length||cues[0].start>s.start+.35||cues.at(-1).end<s.end-.35||
      cues.some((x,i)=>i&&(x.start<cues[i-1].end||x.start-cues[i-1].end>.3)))return s;
    const text=cues.filter(c=>Math.min(s.end,c.end)-Math.max(s.start,c.start)>=Math.min(.30,(c.end-c.start)/2)).map(c=>c.text).join('');
    if(!text)return s;
    const track=cues.map(c=>({start:c.start,end:c.end,sampleStart:c.start,sampleEnd:c.end,text:c.text,estimated:false,unitId:c.id}));
    changed.push(s.id);
    return {...s,text,recognitionSync:{text,caption:cues.map(c=>c.text).join(''),cues:track}};
  });
  if(!changed.length)return;
  context.productionScenes=revised;
  context.timingReport={...report,units:[...mapped,...recovered.map(c=>({id:c.id,start:c.start,end:c.end,text:c.text,subtitleCues:[c]}))]};
  context.phCaptionEvidence={corrected:verified.length,aligned:recovered.length,changed,windows:recovered.map(({start,end})=>[start,end])};
}
async function apply(context,root){
  const id=context.benchmark?.sourceFingerprint;
  if(!/^[a-f0-9]{64}$/.test(id))return;
  const checked=await fs.readFile(path.join(root,'ph-caption-evidence',id+'.json'),'utf8').then(JSON.parse).catch(()=>null);
  derive(context,checked?.fingerprint===id&&Array.isArray(checked.items)?checked.items:[]);
}
module.exports={derive,apply};
