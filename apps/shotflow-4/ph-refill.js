'use strict';
const mode=require('./ph10-mode'),stock=require('./ph-stock');
const {consistent}=require('./product-library');
function distinctOffers(items,needed,limit=25){
  const selected=[],seen=new Set(),slots=new Map(needed.map(g=>[g.id,g.missing]));
  for(const o of items){
    const c=o.clip;
    if(!mode.paidEligible(c,seen)||o.expanded||selected.length>=limit)continue;
    const tags=stock.candidates(c.action+' '+c.description,Math.floor((c.end-c.start)*30+.001));
    const tag=tags.find(t=>slots.get(t)>0);
    if(!tag)continue;
    if(selected.some(x=>x.clip.file===c.file&&x.clip.start<c.end&&c.start<x.clip.end))continue;
    slots.set(tag,slots.get(tag)-1);seen.add(c.id);selected.push(o);
  }
  return selected;
}
function rank(clips,groups,reference,priority=[]){
  const depth=new Map(groups.map(g=>[g.id,g.missing]));
  const preferred=new Set(priority.map(c=>c.id));
  const pool=clips.filter(c=>consistent(c)&&!c.protectedOverlap&&!mode.held(c)&&
    !mode.sameReference({path:c.file},reference)&&c.speaking!==true&&!mode.unsuitable(c))
    .map(c=>({c,tags:stock.candidates(c.action+' '+c.description,Math.floor((c.end-c.start)*30+.001))}))
    .filter(x=>x.tags.some(t=>depth.get(t)>0));
  const byId=new Map(),files=new Set();
  for(const {id,missing} of groups){
    if(!missing)continue;
    const score=c=>Number(preferred.has(c.id))*100+Number(c.overlay===false)*20+Number(!files.has(c.file))*10+
      Number(!!c.actions?.length)*5+Number(!/人物|女子|女士|女生/.test(c.description));
    for(const {c} of pool.filter(r=>r.tags.includes(id)).sort((a,b)=>score(b.c)-score(a.c)).slice(0,missing*2)){
      if(byId.size>=36)break;
      files.add(c.file);byId.set(c.id,c);
    }
  }
  return [...byId.values()];
}
const prep=async({queue,run,groups,report,current,allow,checkDisk,record})=>{
  await checkDisk();
  const initial=await run(queue,new Map(),(n,msg,r)=>report(n*.38,'本品预检 · '+msg,r));
  const summary={...initial,receipts:[...initial.receipts||[]]};
  const candidates=initial.pending||[];
  const picked=allow?distinctOffers(candidates,groups):[];
  if(!picked.length||!current())return summary;
  const approved=new Map(picked.map(item=>[item.clip.id,item]));
  await checkDisk();
  await record(picked);
  const merge=partial=>{
    const output={};
    for(const k of ['saved','duplicates','failures','receipts'])output[k]=[...(initial[k]||[]),...(partial[k]||[])];
    output.pending=[...candidates.filter(x=>!approved.has(x.clip.id)),...partial.pending||[]];
    output.submissions=picked.map(o=>({id:o.clip.id,key:o.key,seconds:o.seconds,model:o.model}));
    return output;
  };
  const result=await run(picked.map(x=>x.clip),approved,(n,msg,r)=>report(39+n*.6,'本品去字幕与质检 · '+msg,r?merge(r):undefined));
  return merge(result);
};
module.exports={rank,distinctOffers,prep};
