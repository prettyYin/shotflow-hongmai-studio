'use strict';
// Keep the UI and polling endpoints responsive while matching moved frames.
// Each worker retains only 24 x 24 YUV samples for the active batch.
const {Worker,parentPort,isMainThread}=require('node:worker_threads');
const {createComparator}=require('./framework-repeat');
const {compareThumbnails}=require('./picture-review');
if(!isMainThread){
  const frames=new Map();
  const compare=createComparator({read:({file,start,frames:count})=>{
    const i=Math.floor(start/6);
    return frames.get(file).slice(i,i+Math.ceil(count/6));
  },compareThumbnails,step:6});
  parentPort.on('message',async ({add,left,right,total})=>{
    try{
      for(const [key,data] of add)frames.set(key,data);
      const results=[];
      for(const {line,id} of right){
        const {frames,repeatPercent,ranges}=await compare(left,line,total);
        results.push({id,frames,percent:repeatPercent,...(id==='source'?{ranges}:{})});
      }
      parentPort.postMessage({results});
    }catch(e){parentPort.postMessage({error:e.message})}
  });
}
function pool(){
  const workers=[];
  function run(i,left,right,total,required){
    const w=workers[i]??=new Worker(__filename);
    w.sent??=new Set();
    const add=required.filter(([key])=>!w.sent.has(key));
    return new Promise((resolve,reject)=>{
      const failed=err=>{w.off('message',done);workers[i]=null;reject(err)};
      const done=({results,error})=>{
        w.off('error',failed);
        if(error)return reject(Error(error));
        for(const [key] of add)w.sent.add(key);
        resolve(results);
      };
      w.once('error',failed);w.once('message',done);
      w.postMessage({add,left,right,total});
    });
  }
  async function measure(left,original,prior,total,all){
    const lines=[{line:original,id:'source'},...prior.map(t=>({line:t.sampleLine,id:t.id}))];
    const n=Math.min(3,lines.length);
    const required=await Promise.all([...all].map(async ([key,samples])=>[key,await samples]));
    const results=(await Promise.all(Array.from({length:n},(_,i)=>run(i,left,lines.filter((_,j)=>j%n===i),total,required)))).flat();
    return lines.map(row=>results.find(r=>r.id===row.id));
  }
  return {measure,close:()=>Promise.all(workers.map(w=>w?.terminate()))};
}
module.exports={pool};
