'use strict';
// Read completed source analyses only. Never import a queue, a lock, or another
// editor's decisions about publication. Source eligibility is checked again.
const fs=require('node:fs/promises'),path=require('node:path');
const products=require('./product-library');
function selectAnalysis(state,other,data=path.join(__dirname,'data-shotflow')){
  const {belongs}=products.sources(data,state.workspaceId,state.libraryRoot);
  const match=j=>j.type==='finished-materials-analysis'&&j.status==='completed'&&
    j.workspaceId==='遮瑕液'&&j.result?.libraryRoot===state.libraryRoot&&
    Array.isArray(j.result.sourceFiles)&&Array.isArray(j.result.candidates);
  const prev=state.jobs.find(match);
  const row=other.jobs?.find(match);
  if(!row||state.jobs.some(j=>j.id===row.id))return;
  const files=new Set(row.result.sourceFiles.filter(belongs));
  const old=prev?.result.sourceFiles.filter(belongs)||[];
  if(files.size<=old.length||old.some(f=>!files.has(f)))return;
  const take=c=>files.has(c.file)&&(!c.name||products.consistent(c));
  const candidates=row.result.candidates.filter(take);
  if(!candidates.length||!candidates.some(c=>!old.includes(c.file)))return;
  const skipped=(row.result.skipped||[]).filter(take);
  const failures=(row.result.failures||[]).filter(take);
  const seen=new Set([...candidates,...skipped].map(c=>c.file));
  return {...row,recoveredAt:new Date().toISOString(),fromEditor:true,
    result:{libraryRoot:state.libraryRoot,candidates,skipped,failures,sourceFiles:[...files],
      fileCount:files.size,completedFiles:seen.size,unprocessedFiles:Math.max(0,files.size-seen.size-failures.length)}};
}
// Only mirror enabled, verified derivatives with a matching signature in
// the shared folder. An existing entry (including a manual disable) always wins.
async function mirror(state,other){
  if(other.workspaceId!==state.workspaceId||other.libraryRoot!==state.libraryRoot||
    state.clearedLibraries?.[state.workspaceId]||!Array.isArray(state.assets))return 0;
  const root=await fs.realpath(path.join(state.libraryRoot,'成片处理后素材')).catch(()=>null);
  if(!root)return 0;
  let n=0;
  for(const a of other.assets||[]){
    if(!/^mediakit-finished-[a-f0-9]{24}$/.test(a.id)||!a.enabled||a.offline||a.creatorAudio||a.reviewHold||
      a.silent!==true||!a.segments?.length||!products.consistent(a.source)||
      !a.path||state.assets.some(x=>x.id===a.id||x.path===a.path))continue;
    const file=await fs.realpath(a.path).catch(()=>null);
    if(!file||path.dirname(file)!==root||path.basename(file)!==a.name)continue;
    const stat=await fs.stat(file).catch(()=>null);
    if(!stat?.isFile()||a.signature!==stat.size+':'+stat.mtimeMs)continue;
    if(!state.assets.some(x=>x.id===a.id||x.path===a.path)){state.assets.push(a);n++}
  }
  return n;
}
async function sync(state,root){
  if(state.workspaceId!=='遮瑕液'||!state.libraryRoot)return false;
  const other=await fs.readFile(path.join(root,'state.json'),'utf8').then(JSON.parse).catch(()=>null);
  if(!other)return false;
  const row=selectAnalysis(state,other,root);
  if(row)state.jobs.unshift(row);
  const mirrored=await mirror(state,other);
  return !!(row||mirrored);
}
module.exports={selectAnalysis,sync,mirror};
