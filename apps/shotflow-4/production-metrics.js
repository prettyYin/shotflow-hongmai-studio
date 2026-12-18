'use strict';
const {AsyncLocalStorage}=require('node:async_hooks');
const runs=new AsyncLocalStorage();
function measure(fn){
  const metrics={requests:0,ok:0,errors:0,tokens:0,metered:0,byStage:{},http:{},networkMs:0,started:Date.now()};
  return runs.run(metrics,()=>fn(metrics));
}
// Count actual requests (including retries and dense rechecks), not scheduled jobs.
// Do not retain prompts, frames, headers or response text.
const withSlot=require('./finished-materials').limitLocalChecks(3);
function arkRequest(stage,send,url,options){
  const request=()=>measuredRequest(stage,send,url,options);
  return require('./ph10-mode').enabled?withSlot(request):request();
}
async function measuredRequest(stage,send,url,options){
  const m=runs.getStore();
  if(!m)return send(url,options);
  const t=Date.now();
  m.requests++;m.byStage[stage]=(m.byStage[stage]||0)+1;
  try{
    const r=await send(url,options);
    m.http[r.status]=(m.http[r.status]||0)+1;
    if(!r.ok){m.errors++;return r}
    m.ok++;
    return {ok:true,status:r.status,json:async()=>{
      const result=await r.json();
      const n=result?.usage?.total_tokens;
      if(Number.isFinite(n)){m.tokens+=n;m.metered++}
      return result;
    }};
  }catch(e){m.errors++;throw e}
  finally{m.networkMs+=Date.now()-t}
}
module.exports={measure,arkRequest};
