'use strict';
// One local editor. Legacy stores stay intact and are never used as live queues.
const fs=require('node:fs'),path=require('node:path');
const version='12.3.0';
const byDate=(a,b)=>String(b.createdAt||'').localeCompare(String(a.createdAt||''));
function merge(states){
  if(!states.length)return {jobs:[],tasks:[],assets:[],drafts:{},savedBenchmarks:{}};
  const out=structuredClone(states[0]);
  const byId=key=>[...new Map(states.flatMap(s=>s[key]||[]).filter(v=>v.id).reverse().map(x=>[x.id,x])).values()].sort(byDate);
  out.jobs=byId('jobs').map(j=>j.type==='render-batch'?{...j,resumeDisabled:true,legacy:true}:j);
  out.tasks=byId('tasks');
  out.savedBenchmarks||={};
  const workspace=out.workspaceId||'default';
  for(const s of states.slice(1)){
    for(const key of ['librariesByWorkspace','assetsByWorkspace','benchmarksByWorkspace','drafts','recognitionReports','glossaries','recognitionSettings','chatCutCandidates'])
      out[key]={...s[key],...out[key]};
    for(const [w,list] of Object.entries(s.savedBenchmarks||{}))out.savedBenchmarks[w]={...list,...out.savedBenchmarks[w]};
    const w=s.workspaceId||'default',b=s.benchmark;
    if(b?.sourceFingerprint&&out.benchmark?.id!==b.id){
      const map=out.savedBenchmarks[w]||={};
      const report=s.recognitionReports?.[w],draft=s.drafts?.['benchmark-workflow:'+w];
      if(!map[b.sourceFingerprint]||String(map[b.sourceFingerprint]?.draft?.savedAt||'')<String(draft?.savedAt||''))
        map[b.sourceFingerprint]={benchmark:b,report:report?.benchmarkId===b.id?report:null,draft:draft?.benchmarkId===b.id?draft:null};
    }
    if(w===workspace&&s.libraryRoot===out.libraryRoot&&out.libraryRoot&&!out.clearedLibraries?.[w]){
      const seen=new Set(out.assets.flatMap(a=>[a.id,a.path]));
      for(const a of s.assets||[]){
        if(!a.path||seen.has(a.path)||seen.has(a.id)||!a.enabled||a.offline||a.reviewHold||
          !path.resolve(a.path).startsWith(path.resolve(out.libraryRoot)+path.sep)||!fs.existsSync(a.path))continue;
        out.assets.push(a);seen.add(a.path);seen.add(a.id);
      }
      out.assetsByWorkspace[w]=out.assets;
    }
  }
  if(out.benchmark?.sourceFingerprint&&out.savedBenchmarks[workspace])delete out.savedBenchmarks[workspace][out.benchmark.sourceFingerprint];
  return out;
}
function bootstrap(root){
  fs.mkdirSync(root,{recursive:true});
  const read=name=>JSON.parse(fs.readFileSync(path.join(root,name),'utf8'));
  function seed(name,sources,combine){
    const dest=path.join(root,name);
    if(fs.existsSync(dest)){read(name);return}
    const files=sources.filter(f=>fs.existsSync(path.join(root,f))).sort((a,b)=>fs.statSync(path.join(root,b)).mtimeMs-fs.statSync(path.join(root,a)).mtimeMs);
    if(!files.length)return;
    const tmp=dest+'.'+process.pid;
    fs.writeFileSync(tmp,JSON.stringify(combine(files.map(read))),{mode:0o600,flag:'wx'});
    try{fs.linkSync(tmp,dest)}finally{fs.unlinkSync(tmp)}
  }
  seed('state-v11.json',['state-ph-v10.json','state.json'],merge);
  seed('output-library-v11.json',['output-library-ph10.json','output-library-v1.json'],arrays=>
    [...new Map(arrays.flat().reverse().map(t=>[t.id,t])).values()].sort(byDate));
}
module.exports={version,merge,bootstrap};
if(require.main===module){
  process.env.SHOTFLOW_V11='1';
  process.env.SHOTFLOW_PH_STUDIO='1';
  process.env.PORT=process.env.JINGCE_PORT||'3263';
  bootstrap(process.env.SHOTFLOW_DATA_ROOT||path.join(__dirname,'data-shotflow'));
  require('./server');
}
