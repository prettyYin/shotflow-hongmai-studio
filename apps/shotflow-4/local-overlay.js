'use strict';
// Visual notes only nominate a local cut for a new, exact-window model
// decision. Never rewrite the stored overlay flag or treat OCR as approval.
const fs=require('node:fs/promises');
const path=require('node:path');
const RULE='local-annotation-1';
async function attach(ctx,root){
  if(!['all','local-ph'].includes(ctx.materialScope)||!ctx.libraryRoot)return;
  const notes=await fs.readFile(path.join(root,'local-annotations-v1.json'),'utf8').then(JSON.parse).catch(()=>null);
  if(notes?.workspace!==ctx.workspaceId||notes.root!==ctx.libraryRoot||!Array.isArray(notes.items))return;
  const rows=new Map(notes.items.filter(x=>x?.id).map(x=>[x.id,x]));
  for(const a of ctx.assets){
    const r=rows.get(a.id);
    if(!r||!a.enabled||a.source||a.creatorAudio||a.offline||a.reviewHold||!a.signature||
      r.path!==a.path||r.signature!==a.signature||!Number.isSafeInteger(r.samples)||r.samples<8||
      !['comparison','printed','no-dialogue'].includes(r.type))continue;
    const relative=path.relative(ctx.libraryRoot,a.path);
    if(path.isAbsolute(relative)||relative.startsWith('..'))continue;
    if(r.type==='comparison'&&(!Number.isInteger(r.lastBefore)||!Number.isInteger(r.firstAfter)||
        r.lastBefore<0||r.lastBefore>=r.firstAfter||r.firstAfter>=a.duration*30))continue;
    // A visual observation can fill an empty index. It carries no clearance
    // or approval and is superseded as soon as recognition supplies segments.
    const observed=!a.segments?.length&&Array.isArray(r.observed)?r.observed
      .filter(s=>Number.isInteger(s?.from)&&Number.isInteger(s.to)&&s.from>=0&&s.to>s.from&&s.to<=a.duration*30&&
        typeof s.action==='string'&&s.action.trim())
      .map(s=>({start:s.from/30,end:s.to/30,overlay:null,action:s.action.slice(0,100)})):[];
    if(!a.segments?.length&&!observed.length)continue;
    a.localNote={rule:RULE,type:r.type,lastBefore:r.lastBefore,firstAfter:r.firstAfter,observed};
  }
}
function forSegment(a,s){
  if(!a.localNote||s.overlay===false||s.complete===false||s.visualConflict)return;
  return a.localNote.type;
}
// A comparison needs the two sides of the same demonstration. Retain
// the complete labelled transition, never a fragment for a different claim.
function comparisonBounds(note,kind,length,min,max){
  if(kind!=='compare'||length<60)return;
  // Keep at least half a second of each labelled state, even if the
  // locator moves the cut within the allowed range to fit the action.
  const low=Math.max(min,note.firstAfter+15-length);
  const high=Math.min(max,note.lastBefore-14);
  if(low<=high)return {min:low,max:high};
}
// Nomination only. The current server index must cover every selected frame.
// No draft fields or annotations supplied by the client can clear a clip.
function cleanWindow(asset,from,duration){
  return Boolean(asset.segments?.some(range=>range.overlay===false&&
    range.start<=from+.0001&&range.end>=from+duration-.0001));
}
function canReview(ctx,item,start,end){
  const a=item.asset,pos=Math.round(item.sourceStart*30),length=end-start;
  if(!a.localNote||a.localNote.rule!==RULE||item.candidateProvider!=='adaptive'||
    !['all','local-ph'].includes(ctx.materialScope)||a.source||a.reviewHold||a.offline||
    Math.abs(item.sourceStart*30-pos)>.0001)return false;
  const rows=require('./adaptive-windows').indexAssets({benchmark:ctx.benchmark,assets:[a]},true);
  return rows.some(r=>r.localOverlay&&r.min<=pos&&pos+length<=r.end&&
    (r.localOverlay!=='comparison'||!!comparisonBounds(a.localNote,'compare',length,pos,pos)));
}
function key(a,pos,start,end){return JSON.stringify([a.id,a.signature,pos,start,end])}
function approved(parts){
  return new Set(parts.filter(p=>p.c.localOverlay&&p.c.evidence?.localOverlay===p.c.localOverlay)
    .map(p=>key(p.c.asset,p.c.pos,p.start,p.end)));
}
module.exports={cleanWindow,attach,forSegment,comparisonBounds,canReview,key,approved,RULE};
