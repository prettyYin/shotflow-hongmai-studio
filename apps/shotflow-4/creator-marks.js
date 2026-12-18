'use strict';
const fs=require('node:fs/promises'),path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const inflight=new Map();
async function scan(benchmark,{root,python,run,cachedOnly=false}){
  const frames=Math.round(benchmark.duration*30);
  const cuts=[...new Set([0,...(benchmark.cutTimes||[]).map(s=>Math.round(s*30)),frames])].sort((a,b)=>a-b);
  const sample=cuts.slice(1).flatMap((end,i)=>{
    const n=end-cuts[i];
    if(n<12)return [];
    return n>180?[cuts[i]+30,end-30]:[cuts[i]+Math.floor(n/2)];
  });
  if(!sample.length)return [];
  const file=benchmark.path,stat=await fs.stat(file);
  const dir=path.join(root,'creator-marks');
  const targetFor=signature=>path.join(dir,createHash('sha256').update(JSON.stringify(
    ['creator-label-v1',benchmark.sourceFingerprint,...signature,sample])).digest('hex')+'.json');
  const legacy=targetFor([file,stat.size,stat.mtimeMs]);
  const target=benchmark.sourceFingerprint?targetFor([]):legacy;
  const read=f=>fs.readFile(f,'utf8').then(JSON.parse).catch(()=>null);
  if(cachedOnly)return await read(target)||(target!==legacy&&await read(legacy))||[];
  if(inflight.has(target))return inflight.get(target);
  const work=async()=>{
    const previous=await read(target);
    if(previous)return previous;
    const old=target!==legacy&&await read(legacy);
    const matches=old||[];
    for(let i=0;!old&&i<sample.length;i+=300){
      const out=await run(python,[path.join(__dirname,'creator_marks.py'),file,JSON.stringify(sample.slice(i,i+300))]);
      if(out.code)throw Error('画面标识读取失败');
      matches.push(...JSON.parse(out.stdout));
    }
    await fs.mkdir(dir,{recursive:true});
    const tmp=target+'.'+randomUUID();
    await fs.writeFile(tmp,JSON.stringify(matches),{mode:0o600});await fs.rename(tmp,target);
    return matches;
  };
  const promise=work().finally(()=>inflight.delete(target));
  inflight.set(target,promise);return promise;
}
module.exports={scan};
