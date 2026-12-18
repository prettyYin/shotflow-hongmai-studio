'use strict';
// Ingest a selected download batch only. No network, rendering or paid calls.
// node tools/redcube-import.js 遮瑕液 原片 --tag=PH [--ids=123,456]
const fs=require('node:fs'),path=require('node:path');
const library=require('../product-library');
async function run(){
  const [workspace,kind,...options]=process.argv.slice(2);
  if(!workspace||!['原片','镜头'].includes(kind)||!options.length||options.some(o=>!/^--(tag=[^=]+|ids=\d+(,\d+)*)$/.test(o)))
    throw Error('请指定产品、原片或镜头，以及本次要求的 --tag 或 --ids');
  const tag=options.find(o=>o.startsWith('--tag='))?.slice(6).trim();
  const ids=options.find(o=>o.startsWith('--ids='))?.slice(6).split(',');
  const data=path.resolve(process.env.SHOTFLOW_DATA_ROOT||path.join(__dirname,'../data-shotflow'));
  const states=['state.json','state-ph-v10.json'].map(name=>path.join(data,name)).filter(f=>fs.existsSync(f))
    .map(f=>JSON.parse(fs.readFileSync(f,'utf8')));
  const roots=new Set(states.map(s=>s.librariesByWorkspace?.[workspace]).filter(Boolean));
  if(roots.size!==1||states.some(s=>s.clearedLibraries?.[workspace])||path.basename(workspace)!==workspace||
     workspace==='.'||workspace==='..')throw Error('工作台的产品目录未绑定或不一致');
  const [root]=roots;
  const {stage}=library.sources(data,workspace,root);
  const files=(await fs.promises.readdir(stage)).map(f=>path.join(stage,f));
  const run=async(command,args)=>({...await require('node:util').promisify(require('node:child_process').execFile)(command,args),code:0});
  const exclusions=require('../material-exclusions').loadExclusions(data,file=>require('../finished-duplicates')
    .videoFingerprint(file,undefined,{ffmpeg:process.env.FFMPEG_BIN||'ffmpeg',run,cache:path.join(data,'video-fingerprints-v1')}));
  const result=await library.admit({root,data,workspace,files,kind,batch:{tag,ids},exclusions});
  console.log(JSON.stringify({folder:result.folder,added:result.added.length,existing:result.existing.length,skipped:result.skipped.length}));
}
run().catch(e=>{console.error(e.message);process.exitCode=1});
