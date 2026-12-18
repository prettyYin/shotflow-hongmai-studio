'use strict';
const {lockedSource}=require('./public/original-locks');
const {timedLines}=require('./public/story-groups');
const frame=t=>Math.round(t*30);

// Use a derived timeline only for groups without a usable candidate. Keep the
// editor's time ranges, manual text, accepted shots and locks intact.
function recoverTiming(scenes,groups,context,report){
  const {benchmark}=context;
  if(!benchmark?.sourceFingerprint||benchmark.sourceFingerprint!==report?.sourceFingerprint||
      benchmark.id!==report.benchmarkId||!report.units?.length)return scenes;
  const blocked=new Set(groups.filter(g=>!g.choices.length).flatMap(g=>g.shots.map(s=>s.sceneId||s.id)));
  const locks=context.originalLocks||scenes.filter(s=>s.retainOriginal);
  const eligible=s=>blocked.has(s.id)&&!s.retainOriginal&&!lockedSource({id:s.id,sourceRange:s},locks)&&
    !s.manualScriptEdit&&!s.captionText?.trim();
  const cuts=(benchmark.cutTimes||[]).map(frame);
  const source=report.units.flatMap(u=>(u.subtitleCues||[]).map(c=>({...c,unitId:u.id})))
    .filter(c=>Number.isFinite(c.start)&&Number.isFinite(c.end)&&c.end>c.start&&!c.staticOverlay&&c.text?.trim())
    .sort((a,b)=>a.start-b.start);
  const revised=scenes.map(s=>({...s}));
  for(let i=1;i<revised.length;i++){
    const a=revised[i-1],b=revised[i];
    if(!blocked.has(a.id)||!blocked.has(b.id)||b.contentJoin||b.contentJoinSource==='manual'||frame(a.end)!==frame(b.start))continue;
    const edges=cuts.filter(t=>Math.abs(t-frame(b.start))<=7);
    if(edges.length!==1)continue;
    const t=edges[0];
    if(t===frame(b.start)||t-frame(a.start)<=7||frame(b.end)-t<=7)continue;
    // A lock may only be extended by retained footage, never shortened.
    if(eligible(a)&&eligible(b)){
      a.end=b.start=t/30;
    }else if(eligible(b)&&a.retainOriginal&&t>frame(a.end)){
      b.start=t/30;
    }else if(eligible(a)&&b.retainOriginal&&t<frame(b.start)){
      a.end=t/30;
    }
  }
  for(const s of revised){
    if(!eligible(s))continue;
    const sync=s.recognitionSync;
    if(s.text.includes('�')&&sync?.text&&!sync.text.includes('�')&&sync.text===sync.caption&&sync.cues?.length&&
       sync.cues?.every(c=>source.some(o=>o.text===c.text&&o.start===c.start&&o.end===c.end&&o.confidence>=.9))){
      s.text=sync.text;
    }
    const original=scenes.find(x=>x.id===s.id);
    if(s.start===original.start&&s.end===original.end&&timedLines(s,s.text).some(c=>!c.estimated))continue;
    const cues=source.filter(c=>frame(c.end)>frame(s.start)&&frame(c.start)<frame(s.end));
    if(!cues.length||cues.some((c,i)=>!(c.confidence>=.9)||c.estimated||c.text.includes('�')||
       i&&(c.start<cues[i-1].end||c.start-cues[i-1].end>.3))||
       cues[0].start>s.start+.3||cues.at(-1).end<s.end-.3)continue;
    const caption=cues.map(c=>c.text).join('');
    const text=s.text.replace(/\s/g,'');
    if(!caption.includes(text)&&!text.includes(caption)&&!cues.some(c=>sync?.cues?.some(x=>x.unitId===c.unitId)))continue;
    s.recognitionSync={text:s.text,caption,cues:cues.map(({text,start,end,unitId})=>({
      text,start,end,unitId,sampleStart:start,sampleEnd:end
    }))};
  }
  return revised;
}
module.exports={recoverTiming};
