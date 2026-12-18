'use strict';
const fs=require('node:fs/promises'),path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {styleKey}=require('./original-production');
const {isStudio}=require('./ph10-mode');
const {tolerance}=require('./playback-policy');
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const frame=t=>Math.round(t*30);
const pending=new Map();
function consistent(observations){
  const rows=observations.filter(a=>a?.confidence>=.91&&Number.isInteger(a.frame)&&/^#[0-9a-f]{6}$/i.test(a.highlightColor));
  for(const a of rows){
    const same=rows.filter(b=>Math.abs(a.x-b.x)<.009&&Math.abs(a.y-b.y)<.005&&Math.abs(a.width/b.width-1)<.055&&
      Math.abs(a.size/b.size-1)<.06&&a.highlightMode===b.highlightMode&&JSON.stringify(a.highlights)===JSON.stringify(b.highlights)&&
      [1,3,5].every(i=>Math.abs(parseInt(a.highlightColor.slice(i,i+2),16)-parseInt(b.highlightColor.slice(i,i+2),16))<=26));
    if(same.length===rows.length&&new Set(same.map(b=>b.frame)).size>=2)return same;
  }
  return [];
}
async function read(ctx,items,scriptName="ph_caption_pixels.py"){
  const opts=ctx.phPixels,b=ctx.benchmark;
  if(!items.length||!opts||!b.sourceFingerprint)return [];
  const script=path.join(__dirname,scriptName);
  const dir=path.join(opts.root,'ph-pixels-103');
  const file=path.join(dir,digest([b.sourceFingerprint,(await fs.stat(script)).mtimeMs,items,...(scriptName==='ph_caption_edges.py'?[scriptName,(await fs.stat(path.join(__dirname,'ph_caption_pixels.py'))).mtimeMs]:[])])+'.json');
  if(pending.has(file))return pending.get(file);
  const job=(async()=>{
    const saved=await fs.readFile(file,'utf8').then(JSON.parse).catch(()=>null);
    if(saved?.length===items.length)return saved;
    const res=await opts.run(opts.python,['-B',script,b.path,JSON.stringify(items)]);
    if(res.code!==0)return [];
    const out=JSON.parse(res.stdout);
    if(!Array.isArray(out)||out.length!==items.length)return [];
    await fs.mkdir(dir,{recursive:true});
    const tmp=file+'.'+randomUUID();await fs.writeFile(tmp,JSON.stringify(out),{mode:0o600});await fs.rename(tmp,file);
    return out;
  })();
  pending.set(file,job);
  try{return await job}finally{pending.delete(file)}
}
// A missing lead-in may actually be a brand OCR box. Never extend by guesswork.
async function align(ctx,opts){
  if(!isStudio(ctx))return;
  ctx.phPixels=opts;
  const r=ctx.timingReport,b=ctx.benchmark;
  if(!r||r.confirmedAt||!b?.sourceFingerprint||r.sourceFingerprint!==b.sourceFingerprint||r.benchmarkId!==b.id)return;
  const scenes=ctx.productionScenes||[],items=[];
  for(const s of scenes){
    const run=r.units.flatMap(u=>u.subtitleCues||[]).filter(c=>ctx.phCaptionEvidence?.windows?.some(([a])=>a===c.start)&&
      c.start>=s.start&&Math.min(s.end,c.end)-c.start>=.2).sort((a,b)=>a.start-b.start);
    const first=run[0];
    if(!first||run.at(-1).end<s.end-.35||run.some((c,i)=>i&&Math.abs(c.start-run[i-1].end)>.3))continue;
    if(s.manualScriptEdit||s.locked||s.retainOriginal||s.captionText?.trim()||
      !ctx.phCaptionEvidence?.windows?.some(([a])=>a===first.start)||first.start-s.start<=.35||first.start-s.start>.9)continue;
    const left=frame(s.start),right=frame(first.start);
    if(ctx.originalLocks?.some(l=>{const x=l.sourceRange||l;return x.start<first.end&&x.end>s.start}))continue;
    items.push({s,first,run,sample:{frames:Array.from({length:Math.ceil((right-left)/2)},(_,i)=>left+2*i).concat(right+1),
      text:first.text,y:(ctx.subtitleRegion?.y??.70)+.08}});
  }
  const rows=await read(ctx,items.map(x=>x.sample)).catch(()=>[]);
  for(const [i,{s,first,run}] of items.entries()){
    const seq=consistent(rows[i]||[]).sort((a,b)=>a.frame-b.frame);
    if(!seq.length||seq[0].frame>frame(s.start)+10||seq.at(-1).frame<frame(first.start)||
       seq.some((r,k)=>k&&r.frame-seq[k-1].frame>3))continue;
    const edge=seq[0].frame/30,old=first.start;
    if(r.units.some(u=>u.subtitleCues?.some(c=>c.start<old&&c.end>edge&&!c.staticOverlay)))continue;
    ctx.timingReport={...ctx.timingReport,units:ctx.timingReport.units.map(u=>u.confirmed?u:{...u,subtitleCues:(u.subtitleCues||[]).map(c=>
      c.text===first.text&&c.start===old&&c.end===first.end?{...c,start:edge,checkedFrames:seq.map(x=>x.frame)}:c)})};
    const text=run.map(c=>c.text).join('');
    s.text=text;
    s.recognitionSync={text,caption:text,cues:run.map((c,i)=>({start:i?c.start:edge,sampleStart:i?c.start:edge,
      end:c.end,sampleEnd:c.end,text:c.text,estimated:false,unitId:c.id}))};
    ctx.phCaptionEvidence.windows.push([edge,first.end]);
    (ctx.phCaptionEvidence.retimed??=[]).push({old,edge,text:first.text});
  }
  await preciseEdges(ctx);
  await recoverGap(ctx);
  if(process.env.SHOTFLOW_V11==='1'){await checkLeads(ctx);await checkLeads(ctx,true)}
}
// A physical cut can precede the first OCR sample by a few frames. There
// may be no preceding dialogue line (e.g. a title or a speaker break).
// Do not change the source transcript. Require the identical line on every
// missing frame and the first established sample at a stable position.
async function checkLeads(ctx,tail=false){
  const report=ctx.timingReport;
  if(!report?.units||report.confirmedAt)return;
  const cuts=(ctx.benchmark.cutTimes||[]).map(frame);
  const cues=report.units.flatMap(u=>(u.subtitleCues||[]).map(c=>({...c,frozen:u.confirmed||u.locked||u.manualScriptEdit}))).filter(c=>!c.staticOverlay);
  const candidates=[];
  for(const c of cues){
    const t=frame(c.start);
    if(c.frozen||c.estimated||!(c.confidence>=.9)||!c.text?.trim()||c.text.includes('�')||frame(c.end)-t<6)continue;
    if(tail){
      // An OCR sample may stop just before an actual cut. Require identical
      // glyphs on the two preceding frames and ALL missing frames. Never
      // cover a blank, the next line or a manually controlled range.
      const end=frame(c.end),cut=cuts.filter(n=>n>end&&n<=end+6).sort((a,b)=>a-b)[0];
      if(cut==null||cues.some(x=>x!==c&&frame(x.end)>end-2&&frame(x.start)<cut)||
        ctx.phCaptionEvidence?.edges?.some(e=>e.old===c.end)||
        ctx.originalLocks?.some(l=>{const x=l.sourceRange||l;return frame(x.start)<cut&&frame(x.end)>t})||
        report.units.some(u=>(u.confirmed||u.manualScriptEdit||u.locked)&&frame(u.start)<cut&&frame(u.end)>t)||
        ctx.productionScenes?.some(s=>frame(s.start)<cut&&frame(s.end)>t&&
          (s.locked||s.manualScriptEdit||s.retainOriginal||s.captionText?.trim())))continue;
      candidates.push({c,cut,sample:{frames:Array.from({length:cut-end+2},(_,i)=>end-2+i),text:c.text,y:(ctx.subtitleRegion?.y??.70)+.08}});
      continue;
    }
    const cut=cuts.filter(n=>n<t&&n>=t-6).sort((a,b)=>b-a)[0];
    if(cut==null||cues.some(x=>x!==c&&frame(x.end)>cut&&frame(x.start)<t))continue;
    if(ctx.phCaptionEvidence?.edges?.some(e=>e.next===c.start)||
      ctx.originalLocks?.some(l=>{const x=l.sourceRange||l;return frame(x.start)<frame(c.end)&&frame(x.end)>cut})||
      ctx.productionScenes?.some(s=>frame(s.start)<frame(c.end)&&frame(s.end)>cut&&
         (s.locked||s.manualScriptEdit||s.retainOriginal||s.captionText?.trim())))continue;
    candidates.push({c,cut,sample:{frames:Array.from({length:t-cut+1},(_,i)=>cut+i),text:c.text,y:(ctx.subtitleRegion?.y??.70)+.08}});
  }
  const proof=[];
  for(let j=0;j<candidates.length;j+=24){
    const batch=candidates.slice(j,j+24);
    const observations=await read(ctx,batch.map(x=>x.sample)).catch(()=>[]);
    for(const [i,{c,cut,sample}] of batch.entries()){
      const seq=consistent(observations[i]||[]);
      if(seq.length!==sample.frames.length||seq.some((x,k)=>x.frame!==sample.frames[k]))continue;
      proof.push({text:c.text,...(tail?{end:c.end}:{start:c.start}),edge:cut/30,frames:sample.frames});
    }
  }
  if(proof.length)(ctx.phCaptionEvidence??={windows:[]})[tail?'tails':'leads']=proof;
}
// Restore a short OCR-only gap when speech recognition skipped two full
// dialogue lines. Require both neighbours and independent frame evidence
// at every transition. Never write back to the recognition report or draft.
async function recoverGap(ctx){
  const r=ctx.timingReport,b=ctx.benchmark;
  if(!r?.units||r.confirmedAt||!b?.sourceFingerprint||r.sourceFingerprint!==b.sourceFingerprint||r.benchmarkId!==b.id)return;
  const good=c=>c?.text?.trim()&&c.confidence>=.95&&c.samples>=2&&!c.staticOverlay&&!c.estimated&&
    c.end-c.start>=.4&&c.end-c.start<=5&&!/[�@]/.test(c.text);
  const cues=r.units.flatMap(u=>(u.subtitleCues||[]).map(c=>({...c,frozen:u.confirmed||u.locked||u.manualScriptEdit})));
  const candidates=(r.unmatchedSubtitles||[]).filter(good).sort((a,b)=>a.start-b.start);
  const cuts=(b.cutTimes||[]).map(frame);
  const restored=[],proof=[];
  for(const [i,x] of candidates.entries()){
    const y=candidates[i+1];
    if(!y||x.end!==y.start||x.samples<3||y.samples<3||x.text===y.text)continue;
    const prev=cues.find(c=>c.end===x.start),next=cues.find(c=>c.start===y.end);
    if(![prev,next].every(c=>good(c)&&!c.frozen)||!cuts.some(n=>Math.abs(n-frame(y.start))<=6))continue;
    if(cues.some(c=>c.start<y.end&&c.end>x.start)||
       r.units.some(u=>(u.locked||u.confirmed||u.manualScriptEdit)&&u.start<y.end&&u.end>x.start)||
       ctx.productionScenes?.some(s=>(s.locked||s.retainOriginal||s.manualScriptEdit||s.captionText?.trim())&&s.start<y.end&&s.end>x.start))continue;
    const run=[prev,x,y,next];
    const items=run.slice(1).map((c,k)=>{
      const mid=frame(c.start);
      return {mid,guess:cuts.filter(n=>Math.abs(n-mid)<=6).sort((a,b)=>Math.abs(mid-a)-Math.abs(mid-b))[0]??mid,
        left:run[k].text,right:c.text,y:Number(((ctx.subtitleRegion?.y??.70)+.08).toFixed(3))};
    });
    const rows=await read(ctx,items,'ph_caption_edges.py').catch(()=>[]);
    if(rows.length!==3||!rows.every((row,k)=>Number.isInteger(row?.edge)&&Math.abs(row.edge-items[k].mid)<=7&&
      row.observations?.length===4&&row.observations.every((a,j)=>a[0]===Number(j>=2)&&a[1]>=.95&&
        a[5]===run[k+Number(j>=2)].text.toLowerCase().replace(/[^0-9a-z\u3400-\u9fff]/g,''))))continue;
    const [lo,mid,hi]=rows.map(a=>a.edge);
    if(!cuts.includes(mid)||mid-lo<12||hi-mid<12||[...ctx.originalLocks||[],...ctx.productionScenes||[]].some(s=>{
      const range=s.sourceRange||s;
      return frame(range.start)<hi&&frame(range.end)>lo&&
        (s.locked||s.retainOriginal||s.manualScriptEdit||s.captionText?.trim()||ctx.originalLocks?.includes(s));
    }))continue;
    for(const [k,{edge,observations}] of rows.entries()){
      proof.push({old:run[k].end,next:run[k+1].start,left:run[k].text,right:run[k+1].text,edge:edge/30,
        frames:[edge-2,edge-1,edge,edge+1],evidence:observations});
    }
    restored.push(x,y);
  }
  if(!restored.length)return;
  const evidence=ctx.phCaptionEvidence??={windows:[]};
  evidence.edges=[...evidence.edges||[],...proof];
  evidence.restored=alignTrack(cues.concat(restored).sort((a,b)=>a.start-b.start),proof).filter(c=>restored.some(x=>c.id===x.id&&c.text===x.text));
  ctx.timingReport={...r,units:r.units.concat(restored.map(c=>({id:c.id,start:c.start,end:c.end,text:c.text,subtitleCues:[c]}))).sort((a,b)=>a.start-b.start)};
}
function edgeRequests(ctx,playbackCuts){
  const r=ctx.timingReport;
  if(!r?.units||r.confirmedAt&&!playbackCuts)return [];
  const cuts=playbackCuts||(ctx.benchmark.cutTimes||[]).map(frame);
  const cues=r.units.flatMap(u=>(u.subtitleCues||[]).map(c=>({...c,confirmed:u.confirmed,frozen:u.locked||u.manualScriptEdit})))
    .filter(c=>!c.staticOverlay).sort((a,b)=>a.start-b.start);
  const result=[];
  for(let j=1;j<cues.length;j++){
    const a=cues[j-1],b=cues[j],mid=frame(b.start);
    // Regular OCR must not edit confirmed lines. A second, read-only probe
    // of a proposed splice can verify their visible end without editing text.
    if(Boolean(playbackCuts)!==Boolean(r.confirmedAt||a.confirmed||b.confirmed))continue;
    if([a,b].some(c=>c.frozen||c.estimated||!(c.confidence>=.9)||!c.text?.trim()||c.text.length>50||frame(c.end-c.start)<10)||
       Math.abs(a.end-b.start)>.05||a.text===b.text||mid<9)continue;
    if(ctx.originalLocks?.some(l=>{const x=l.sourceRange||l;return x.start<b.end&&x.end>a.start})||
       ctx.productionScenes?.some(s=>s.start<b.end&&s.end>a.start&&(s.locked||s.manualScriptEdit||s.retainOriginal||
         s.captionText?.trim()||playbackCuts&&s.contentJoinSource==='manual')))continue;
    const radius=playbackCuts?tolerance:6;
    const nearest=cuts.filter(n=>Math.abs(n-mid)<=radius).sort((x,y)=>Math.abs(x-mid)-Math.abs(y-mid))[0];
    if(playbackCuts&&(nearest==null||ctx.phCaptionEvidence?.edges?.some(o=>Math.abs(frame(o.edge)-nearest)<=tolerance)))continue;
    const guess=nearest??mid;
    result.push({mid,guess,old:a.end,next:b.start,left:a.text,right:b.text,y:Number(((ctx.subtitleRegion?.y??.7)+.08).toFixed(3))});
  }
  return result;
}
async function observeEdges(ctx,items){
  const edges=[];
  for(let j=0;j<items.length;j+=48){
    const batch=items.slice(j,j+48);
    const rows=await read(ctx,batch,'ph_caption_edges.py').catch(()=>[]);
    for(const [i,row] of rows.entries()){
      if(!row||!Number.isInteger(row.edge)||!batch[i]||Math.abs(row.edge-batch[i].mid)>7||
         row.observations?.length!==4||!row.observations.every((r,k)=>r[0]===Number(k>=2)&&r[1]>=.91))continue;
      const {old,next,left,right}=batch[i];
      const edge=row.edge/30;
      // A precise sample can agree with OCR yet still be later than the
      // camera cut. Keep that proof so a sampled cue is not treated as fuzzy.
      const spill=row.edge-batch[i].guess;
      if(Number.isFinite(old)&&Number.isFinite(next)&&frame(old)===row.edge&&frame(next)===row.edge&&
         !(spill>0&&spill<=tolerance))continue;
      edges.push({old,next,left,right,edge,frames:[-2,-1,0,1].map(k=>row.edge+k),evidence:row.observations});
    }
  }
  return edges;
}
async function preciseEdges(ctx){
  const edges=await observeEdges(ctx,edgeRequests(ctx));
  if(edges.length)(ctx.phCaptionEvidence??={windows:[]}).edges=edges;
}
// Keep the original ASR and style sample times. Apply only to the private
// render track after manual overrides have been reconciled.
function alignTrack(ordered,edges,leads,tails){
  if(!edges?.length&&!leads?.length&&!tails?.length)return ordered;
  const copy=ordered.map(c=>({...c}));
  for(const {text,start,edge} of leads||[]){
    const cue=copy.find(c=>c.text===text&&frame(c.start)===frame(start));
    if(!cue||cue.start<=edge||copy.some(c=>c!==cue&&frame(c.start)<frame(start)&&frame(c.end)>frame(edge)))continue;
    cue.sampleStart??=cue.start;
    cue.start=edge;
  }
  for(const {text,end,edge,frames} of tails||[]){
    const cue=copy.find(c=>c.text===text&&frame(c.end)===frame(end));
    if(!cue||cue.end>=edge||copy.some(c=>c!==cue&&frame(c.start)<frame(edge)&&frame(c.end)>frame(end)))continue;
    cue.sampleStart??=cue.start;
    cue.sampleEnd??=cue.end;
    cue.tailFrames=frames;
    cue.end=edge;
  }
  for(const {old,next,left,right,edge} of edges||[]){
    const i=copy.findIndex((c,i)=>c.text===left&&c.end===old&&copy[i+1]?.text===right&&copy[i+1].start===next);
    if(i<0||copy[i].start>=edge||edge>=copy[i+1].end)continue;
    copy[i].sampleEnd??=old;
    copy[i+1].sampleStart??=next;
    copy[i].end=copy[i+1].start=edge;
  }
  return copy;
}
function restore(v,obs,anchors){
  const seq=consistent(obs);
  if(seq.length<2)return;
  const a=seq[0];
  const nearby=anchors.filter(x=>Math.abs(v.sampleStart-x.t)<7&&Math.abs(x.s.x-a.x)<.016&&
    Math.abs(x.s.y-a.y)<.008&&Math.abs(x.s.size/a.size-1)<.16).sort((x,y)=>Math.abs(v.sampleStart-x.t)-Math.abs(v.sampleStart-y.t));
  if(!nearby.length)return;
  const basis=nearby[0].s;
  return {...basis,x:a.x,y:a.y,width:a.width,highlights:a.highlights,highlightMode:a.highlightMode,highlightColor:a.highlightColor,
    emphasis:1,recovered:'ph-pixels-v1',checkedFrames:seq.map(x=>x.frame)};
}
async function styles(ctx,cues,styles){
  if(!ctx.phPixels)return [];
  const unique=new Map(cues.map(c=>[styleKey(c),c]));
  const anchors=[],missing=[];
  for(const [key,c] of unique){
    const s=styles.get(key);
    if(s?.verified&&s.renderFont){if(!s.recovered)anchors.push({s,t:c.sampleStart});continue}
    if(c.sampleEnd-c.sampleStart>=.28&&c.text.length<=40)missing.push(c);
  }
  if(!anchors.length)return [];
  const fixed=[];
  for(let n=0;n<missing.length;n+=12){
    const part=missing.slice(n,n+12);
    const samples=part.map(c=>{
      const anchor=anchors.slice().sort((a,b)=>Math.abs(a.t-c.sampleStart)-Math.abs(b.t-c.sampleStart))[0];
      return {text:c.text,y:anchor.s.y,frames:[.21,.47,.77].map(f=>frame(c.sampleStart+(c.sampleEnd-c.sampleStart)*f))};
    });
    const rows=await read(ctx,samples).catch(()=>[]);
    for(const [i,v] of part.entries()){
      const style=restore(v,rows[i]||[],anchors);
      if(!style)continue;
      styles.set(styleKey(v),style);
      fixed.push({text:v.text,start:v.sampleStart,end:v.sampleEnd,frames:style.checkedFrames,marks:style.highlights,mode:style.highlightMode});
    }
  }
  return fixed;
}
module.exports={align,checkLeads,styles,consistent,restore,edgeRequests,alignTrack,preciseEdges,observeEdges,recoverGap};
