'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const takes=require('./whole-takes');
const frame=x=>Math.round(30*x);
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const overlaps=(s,r)=>frame((s.sourceRange||s).start)<r.end&&frame((s.sourceRange||s).end)>r.start;

// Spoken copy and desired imagery alone do not establish what is visible.
// Use the descriptions of the actual source, never the user's replacement brief.
function local(ctx,s){
  const inside=ctx.productionScenes.filter(x=>overlaps(x,s)&&x.visualDescription);
  if(!inside.length||inside.some(x=>frame(x.start)<s.start-3||frame(x.end)>s.end+3))return;
  const visual=[...new Set(inside.map(x=>x.visualDescription.trim()))].join(' ');
  if(/可能|不确|疑似|无法|切换|承接|延续|未完|衔接|上一镜|前一镜|原镜头/.test(visual))return;
  const voice=takes.spoken(s.script);
  let type;
  if(!voice&&takes.classify([{...s,visual}],[],[],[],ctx)==='oneTake')type='demo';
  else if(voice&&/明星推荐|明星口播|艺人推荐|博主实测|达人推荐|KOC|KOL/i.test(visual)&&
    /完整|讲解|口播|讲述|介绍/.test(visual))type='creator';
  else if(voice&&/正面口播|独立口播|正面说话|对镜讲述|本人讲解/.test(visual)&&
    !/无口播|没有|并非|不是|未见/.test(visual))type='speaker';
  else if(!/上脸|眼下|人物|人脸|脸部|面部|口播|真人|对比|涂抹|使用|开盖|拿起|取出|拔出|放回|涂开|旋开/.test(visual)&&
    /产品(?:包装|外观|展示|特写)|展示(?:产品|包装|瓶身|笔身)|包装特写|手持.{0,8}特写/.test(visual))type='product';
  else if(/同人|同一(?:位|个|名)?(?:人|女|男)|同一侧/.test(visual)&&
    /前后对比|左右对比|对比.{0,15}(?:前后|左右)/.test(visual))type='compare';
  else if(/完整/.test(visual)&&/点涂|涂抹|拍匀|上妆/.test(visual)&&/收手|展示结果|展示妆效/.test(visual))type='demo';
  if(type)return {type,join:false,reason:visual.slice(0,128)};
}

// Reuse raw observations independently of locks, inventory and batch options.
// The item and its neighbours are the evidence for a physical cut. Renaming a
// video, adding a later cut, or changing the requested count leaves it valid.
async function classify(ctx,list,{folder,stat,model,sourcePrompt,types,mapLimit,frames,ask,cacheOnly,legacy}){
  const {sourceFingerprint:fp,path:file}=ctx.benchmark;
  const prompt=sourcePrompt+' 仅返回 requestedIds 中的镜头。其他帧仅供衔接参考。reason 说明可见的明星推荐标识、达人或素人完整介绍和演示、普通独立口播，或无口播一镜到底使用并展示结果的依据。不同独立介绍或不同的一镜到底不得合并。不要凭长相判断身份。画面内容或衔接难以判断时填 uncertain=true。';
  const dir=path.join(folder,'framework',hash([prompt,model,ctx.workspaceName,fp||[file,stat.size,stat.mtimeMs]]));
  const locks=[...ctx.originalLocks||[],...ctx.productionScenes.filter(x=>x.retainOriginal||x.locked)];
  const locked=list.map(s=>locks.some(r=>overlaps(r,s)));
  const raw=list.map(({start,end,visual,script})=>[start,end,visual,script]);
  const keys=list.map((s,i)=>path.join(dir,hash([raw[i-1],raw[i],raw[i+1]])+'.json'));
  const valid=r=>r&&!r.deferred&&!r.uncertain&&types.has(r.type)&&typeof r.join==='boolean';
  const fields=r=>({type:r.type,join:r.join,reason:String(r.reason||'').slice(0,128)});
  const records=await mapLimit(keys,async key=>{
    const row=await fs.readFile(key,'utf8').then(JSON.parse).catch(()=>null);
    return valid(row)?fields(row):null;
  });
  const fresh=[];
  if(fp&&records.some((r,i)=>!r&&!locked[i])){
    const previous=await legacy();
    for(const [i,row] of previous.entries())if(!records[i]&&valid(row)){
      records[i]=fields(row);
      fresh.push(i);
    }
  }
  const pending={deferred:'原片镜头待分析'};
  const groups=[];
  for(const [i,s] of list.entries()){
    if(records[i])continue;
    const known=local(ctx,s);
    if(known){records[i]=known;continue}
    if(locked[i]||cacheOnly){records[i]=pending;continue}
    if(!groups.length||groups.at(-1).length===7||groups.at(-1).at(-1).id!==i-1)groups.push([]);
    groups.at(-1).push(s);
  }
  await mapLimit(groups,async group=>{
    const requestedIds=group.map(s=>s.id);
    const context=list.slice(Math.max(0,requestedIds[0]-1),requestedIds.at(-1)+2);
    try{
      const input=[{product:ctx.workspaceName,requestedIds}];
      const indices=context.flatMap(s=>{
        const n=Math.min(4,Math.floor((s.end-s.start)/4));
        return [s.start+n,(s.start+s.end)>>1,s.end-1-n];
      });
      const images=await frames(file,indices,288);
      context.forEach((s,i)=>input.push(s,...images.slice(3*i,3*i+3)));
      const find=(r,id)=>r.rows.filter(x=>x&&String(x.id)===String(id));
      const result=await ask('story',prompt,input,r=>{
        if(!Array.isArray(r?.rows))throw Error('原片段落识别不完整');
        for(const id of requestedIds){
          const rows=find(r,id);
          if(rows.length!==1||!valid(rows[0])&&rows[0].uncertain!==true)throw Error('原片段落识别不完整');
        }
      });
      for(const id of requestedIds){
        const [row]=find(result,id);
        if(!valid(row))continue;
        records[id]=fields(row);
        fresh.push(id);
      }
    }catch(error){
      for(const id of requestedIds)records[id]={deferred:error.message||pending.deferred};
    }
  });
  if(fresh.length){
    await fs.mkdir(dir,{recursive:true});
    await mapLimit(fresh,async i=>{
      const tmp=keys[i]+'.'+randomUUID();
      await fs.writeFile(tmp,JSON.stringify(records[i]),{mode:0o600})
        .then(()=>fs.rename(tmp,keys[i])).catch(()=>fs.rm(tmp,{force:true}));
    });
  }
  return list.map((s,i)=>({...s,...records[i]||pending}));
}

module.exports={classify};
