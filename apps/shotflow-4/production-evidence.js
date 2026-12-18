'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');

// A saved transcript can outlive an OCR correction. Build the production copy
// before classifying, windowing or hashing it. Never edit the user's draft.
function syncedScenes(scenes,benchmark,report){
  if(!benchmark?.sourceFingerprint||report?.sourceFingerprint!==benchmark.sourceFingerprint||
     benchmark.id!==report.benchmarkId||!report.units?.length)return scenes;
  const cues=report.units.flatMap(u=>u.subtitleCues||[]).filter(x=>x.confidence>=.90&&!x.estimated&&!x.staticOverlay);
  return scenes.map(s=>{
    const sync=s.recognitionSync;
    if(s.manualScriptEdit||s.captionText?.trim()||!s.text?.includes('�')||!sync?.text||
       sync.text.includes('�')||sync.text!==sync.caption||!sync.cues?.length)return s;
    if(!sync.cues.every(c=>s.start<c.end&&s.end>c.start&&cues.some(x=>x.start===c.start&&x.end===c.end&&x.text===c.text)))return s;
    if(sync.cues.map(c=>c.text).join('').replace(/\s/g,'')!==sync.text.replace(/\s/g,''))return s;
    return {...s,text:sync.text,restoredText:true};
  });
}

// Reconcile completed receipts by immutable task ID, source range and current
// file signature. Historic reports contain metadata, never execute their paths.
async function recoverEvidence(state,{outputs,exclusions,readTimeline,localActions}){
  const ws=state.workspaceId||'default',root=path.join(outputs,ws);
  const clips=new Map(),receipts=new Map();
  for(const j of state.jobs||[]){
    if(j.workspaceId!==ws||j.type!=='finished-materials-analysis'||j.result?.libraryRoot!==state.libraryRoot)continue;
    for(const c of j.result.candidates||[])if(!clips.has(c.id)||!clips.get(c.id).actions?.length)clips.set(c.id,c);
  }
  for(const dir of (await fs.readdir(root).catch(()=>[])).filter(d=>/^候选预览-\d+$/.test(d)).sort()){
    const ledger=await fs.readFile(path.join(root,dir,'本批核算.json'),'utf8').then(JSON.parse).catch(()=>null);
    if(ledger?.status!=='完成入库'||!Array.isArray(ledger.rows))continue;
    for(const row of ledger.rows)if(row.task)receipts.set(row.task,{...row,batch:dir});
  }
  let changed=0;
  for(const a of state.assets||[]){
    if(!a.source?.cloudTaskId||exclusions.blocked(ws,a))continue;
    const r=receipts.get(a.source.cloudTaskId);
    if(!r)continue;
    // A negative verdict follows the exact cloud output, even after a scan,
    // manual disable, or prior successful backfill. Never rediscover it.
    if(['质检拦截','处理后排重','入库排重'].includes(r.status)){
      if(a.enabled!==false||a.reviewHold?.task!==r.task||a.evidenceIndex){
        a.reviewHold={batch:r.batch,task:r.task,reason:r.reason||r.status};
        delete a.evidenceIndex;
        a.enabled=false;changed++;
      }
      continue;
    }
    if(!r.sec||!a.enabled||a.reviewHold||a.offline||!a.silent||!a.id.startsWith('mediakit-finished-')||
       a.evidenceIndex?.signature===a.signature)continue;
    const c=clips.get(a.id.slice('mediakit-finished-'.length));
    if(!c||exclusions.blocked(ws,c)||c.file!==a.source.file||c.name!==a.source.name||r.path!==a.path||
       c.start!==a.source.start||c.end!==a.source.end||r.start!==c.start||r.end!==c.end||
       Math.abs(a.duration-r.sec)>.01||!Number.isInteger(r.frames)||!a.segments?.length)continue;
    const st=await fs.stat(a.path).catch(()=>null);
    if(!st||st.size+':'+st.mtimeMs!==a.signature||await exclusions.blockedFile(ws,a.path,st))continue;
    const pts=await readTimeline(a.path).catch(()=>[]);
    if(pts.length!==r.frames||pts.some((t,i)=>!Number.isFinite(t)||i&&t<=pts[i-1]))continue;
    const segment=a.segments[0];
    if(a.segments.length===1&&!segment.actions?.length&&segment.overlay===false){
      const actions=localActions(c,a.duration).filter(x=>x.evidenceTimes?.length===3&&
        x.evidenceTimes.every(t=>t>=segment.start&&t<segment.end&&pts.some(p=>Math.abs(p-pts[0]-t)<=.04)));
      if(actions.length)segment.actions=actions;
    }
    a.evidenceIndex={batch:r.batch,signature:a.signature,frames:r.frames,sourceId:c.id,task:r.task,number:r.n};
    changed++;
  }
  if(changed&&state.assetsByWorkspace?.[ws])state.assetsByWorkspace[ws]=state.assets;
  return changed;
}
function scanReview(previous,signature){
  if(!previous)return {};
  if(previous.signature!==signature){
    // A replacement file at the old path has no evidence of passing the
    // original checks. Keep processed imports unavailable until rechecked.
    return previous.source?.cloudTaskId?{enabled:false,reviewHold:{reason:'处理后素材文件已更换，需重新复核'}}:{};
  }
  const {evidenceIndex,reviewHold,intakeReview,duplicateOf}=previous;
  return {evidenceIndex,reviewHold,intakeReview,duplicateOf,...(reviewHold?{enabled:false}:{})};
}
module.exports={syncedScenes,recoverEvidence,scanReview};

// An archived pass can be superseded by a later quality hold. This is a
// read-only gate on published files. Keep the audit history intact.
async function heldExports(state,outputs,library){
  const blocked=new Set();
  const assets=[...(state.assets||[]),...Object.values(state.assetsByWorkspace||{}).flat()];
  const ids=new Set(assets.filter(a=>a.reviewHold).map(a=>a.id));
  const holds=await require('./review-holds').load(path.dirname(outputs));
  if(!ids.size&&!holds.length)return blocked;
  // Holds use the source clock. For an imported retime require the matching
  // original take, signature, frame range and speed before shortening it.
  function held(p,m,t){
    if(ids.has(p.sourceId))return true;
    const rules=holds.filter(r=>r.id===p.sourceId&&!(p.voiceover===true&&p.audioSource==='benchmark'&&
      require('./voiceover-policy').lipHold(r)));
    if(!rules.length)return false;
    const pos=Math.round(p.sourceStart*30),from=Math.round(p.start*30),to=Math.round(p.end*30);
    if(![pos,from,to].every(Number.isSafeInteger)||pos<0||from<0||to<=from)return true;
    let end=pos+to-from;
    if((t.importedReview||p.reusedFrom||p.candidateProvider==='micro-retime')&&p.sourceSpeed!==undefined&&p.sourceSpeed!==1){
      const c=m.sourceChecks?.find(x=>x.output?.[0]===from&&x.output?.[1]===to&&x.sourceId===p.reviewedSourceId);
      const a=assets.find(x=>x.id===p.sourceId&&x.signature===p.sourceSignature&&x.path===c?.derivedFrom);
      const local=p.candidateProvider==='micro-retime'&&!a?.source&&c?.sourcePH===undefined&&['all','local-ph'].includes(m.materialScope);
      if(!a?.signature||!c?.sourceTimesSec||(!local&&(!a.source||a.source.name!==c.sourcePH))||
          !Number.isFinite(c.speed)||c.speed<=0||c.speed!==p.sourceSpeed)return true;
      const [start,stop]=c.sourceTimesSec;
      const baseTime=local?0:a.source.start;
      end=Math.round((stop-baseTime)*30);
      if(Math.round((start-baseTime)*30)!==pos||!Number.isSafeInteger(end)||end<=pos||
          end>Math.round(a.duration*30)||end-pos!==Math.round((to-from)*c.speed))return true;
    }
    return rules.some(r=>r.start<end&&pos<r.end);
  }
  const seen=new Set(),base=path.resolve(outputs)+path.sep;
  const items=[...library,...state.tasks||[],...(state.jobs||[]).flatMap(j=>j.type==='render-batch'?
    [...j.result?.tasks||[],...j.result?.previews||[]]:[])];
  for(const t of items){
    if(!t?.output||!t.manifest||seen.has(t.manifest)||!path.resolve(t.manifest).startsWith(base))continue;
    seen.add(t.manifest);
    const m=await fs.readFile(t.manifest,'utf8').then(JSON.parse).catch(()=>null);
    if(m?.timeline?.some(p=>held(p,m,t)))blocked.add(path.dirname(path.resolve(t.output)));
  }
  return blocked;
}
module.exports.heldExports=heldExports;
