'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const fsp=fs.promises;
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const MiB=1024*1024;
const hasPH=name=>/^(?:\d+-)?【PH】/i.test(path.basename(name||'').normalize('NFC'));
// Old clients and saved recipes may still submit acquisition filters.
// A workspace always selects from its entire admitted product library.
const LOCAL_PH='local-ph';
function scopeFor(body){
  if(!['all','ph',LOCAL_PH].includes(body.materialScope??'all'))throw Error('未知素材范围');
  return 'all';
}
function compatible(prior,ctx){
  return prior===ctx.materialScope||ctx.materialScope==='all'&&['ph',LOCAL_PH].includes(prior)||
    ctx.workspaceId==='遮瑕液'&&ctx.materialScope===LOCAL_PH&&prior==='ph';
}
const staged=file=>typeof file==='string'&&/(?:^|[\\/])redcube-sources(?:[\\/]|$)/i.test(file);
function fromCube(asset){
  const s=asset.source;
  return !!(asset.redcubeId||s?.redcubeId||asset.origin==='redcube'||s?.origin==='redcube'||
    [asset.file,asset.path,asset.sourceFile,s?.file,s?.path,typeof s==='string'?s:null].some(staged)||
    // Older indexed downloads sometimes retain only the numerical download name.
    [asset.name,asset.file,asset.path,asset.sourceName,s?.file,s?.name,typeof s==='string'?s:null]
      .some(x=>typeof x==='string'&&/^\d{7,}-【/.test(path.basename(x))));
}
function inScope(asset,scope){
  if(scope===LOCAL_PH){
    if(!fromCube(asset))return true;
    const s=asset.source;
    const labels=(s&&typeof s==='object'?[s.file,s.name,s.path]:s?[s]:[asset.sourceFile,asset.sourceName].some(Boolean)?
      [asset.sourceFile,asset.sourceName]:[asset.file,asset.path,asset.name]).filter(Boolean);
    return labels.length>0&&labels.every(x=>typeof x==='string'&&hasPH(x));
  }
  if(scope!=='ph')return true;
  if(asset.creatorAudio)return false;
  const s=asset.source;
  if(s){
    const labels=[s.file,s.name].filter(Boolean);
    return labels.length>0&&labels.every(hasPH);
  }
  const labels=[asset.path,asset.name].filter(Boolean);
  return labels.length>0&&labels.every(hasPH);
}
async function digest(file){
  const h=createHash('sha256');
  for await(const b of fs.createReadStream(file))h.update(b);
  return h.digest('hex');
}
// The linked take has no independent PH label. Only the approved, exact
// derivative may be used, never the remainder of its original video.
const linked='9f2fd700bbee8a2e5c3c3c74e22043f7b051a793eb168b2715604648902a64c9';
async function supplement(ctx,exclusions){
  if(ctx.workspaceId!=='遮瑕液'||!ctx.libraryRoot||!ctx.assets.length)return [];
  const dir=path.join(require('./product-library').categoryRoot(ctx.libraryRoot),'PH补充素材');
  const receipt=await fsp.readFile(path.join(dir,'PH来源与剪辑记录.json'),'utf8').then(JSON.parse).catch(()=>null);
  const items=[];
  for(const s of Array.isArray(receipt?.sources)?receipt.sources:[]){
    try{
      const a=receipt.rawAlignment;
      const wet=s.materialID===22178169&&s.sha256===linked&&s.frames===127&&s.sourceName.startsWith('1000201255-【PH】')&&
        a?.asset===s.materialID&&a.status==='通过'&&a.n===133&&a.minimum>.99&&a.originalName===s.sourceName;
      if(!hasPH(s.sourceName)||path.basename(s.sourceFile)!==s.sourceName||!s.silent||!Number.isInteger(s.frames)||s.frames<1)continue;
      if(!wet&&!(s.tag==='PH'&&hasPH(s.name)&&ctx.assets.some(i=>i.enabled&&i.path===s.input&&i.source?.name===s.sourceName&&
        s.start>=i.source.start-.001&&s.end<=i.source.end+.001&&!require('./review-holds').conflict(ctx.reviewHolds||[],{asset:i,start:0,end:s.end-s.start,sourceStart:s.start-i.source.start}))))continue;
      const file=path.join(dir,path.basename(s.name));
      if(await fsp.realpath(file)!==file||s.path!==file||await digest(file)!==s.sha256)continue;
      const st=await fsp.stat(file),duration=s.frames/30;
      const source={name:s.sourceName,file:s.sourceFile,start:s.parentStart??s.start,end:s.parentEnd??s.end,...(wet?{exception:22178169}:{})};
      const description=wet?'防水测试，同一前臂试色干色块遇水后擦拭展示效果':s.preflight?.data?.reason||s.name;
      const item={id:'ph-supplement-'+s.sha256.slice(0,24),name:s.name,path:file,source,signature:st.size+':'+st.mtimeMs,
        group:'PH补充素材',width:1080,height:1920,duration,enabled:true,silent:true,usableStart:0,usableEnd:duration,tags:['PH'],manualTags:[],
        description,segments:[{start:0,end:duration,action:wet?'防水测试':'眼下点涂推开收手',description,stage:wet?'proof':'usage',overlay:false}]};
      if(ctx.assets.some(i=>i.path===file)||exclusions.blocked(ctx.workspaceId,item)||await exclusions.blockedFile(ctx.workspaceId,file))continue;
      items.push(item);
    }catch{/* A moved or unverified supplement is never a fallback. */}
  }
  return items;
}
async function applyScope(ctx,body,exclusions){
  const scope=scopeFor(body,ctx.workspaceId);
  ctx.materialScope=scope;
  ctx.assets=ctx.assets.filter(a=>!a.offline&&(ctx.localMode||!a.reviewHold)&&!exclusions.blocked(ctx.workspaceId,a));
  const checked=[];
  for(const asset of ctx.assets){
    if(!asset.id?.startsWith('ph-verified-')||await require('./ph-linked').verified(asset,ctx.workspaceId,exclusions))checked.push(asset);
  }
  ctx.assets=checked;
  ctx.assets.push(...await supplement(ctx,exclusions));
  return ctx;
}

// Keep the file count separate from action evidence and the delivery forecast.
function libraryBreakdown(assets){
  const groups=new Map();
  for(const a of assets){
    if(!a.enabled||a.offline||a.reviewHold||a.creatorAudio||a.id.startsWith('ph-supplement-'))continue;
    const group=(a.group||'未分类').split(/[\\/]/)[0];
    const item=groups.get(group)||{group,count:0,clear:0,overlay:0,unknown:0,generated:0,recheck:0};
    item.count++;
    if(/^镜策-(检查预览|原版换画面|本批)/.test(a.source?.name||a.name))item.generated++;
    else if(a.segments?.some(s=>s.overlay===false))item.clear++;
    else if(a.localNote)item.recheck++;
    else if(a.segments?.length&&a.segments.every(s=>s.overlay===true))item.overlay++;
    else item.unknown++;
    groups.set(group,item);
  }
  return Array.from(groups.values());
}
function history(jobs,ctx,resolution,count){
  const values=[];
  for(const j of jobs){
    if(j.status!=='completed'||j.workspaceId!==ctx.workspaceId||j.recipe?.engine!==9||
      j.recipe?.resolution!==resolution||j.recipe?.materialScope!==ctx.materialScope)continue;
    const stats=j.result?.stats,completed=stats?.pipeline?.finished;
    if(!completed||!stats.ai?.elapsedMs||!stats.totalFrames||stats.pipeline.paused)continue;
    values.push(stats.ai.elapsedMs/completed/stats.totalFrames);
    if(values.length>=6)break;
  }
  if(!values.length)return null;
  values.sort((a,b)=>a-b);
  const total=Math.round(30*(ctx.benchmark.videoDuration||ctx.benchmark.duration));
  return {samples:values.length,seconds:Math.ceil(values[values.length>>1]*total*count/1000)};
}
function budget(total,resolution,free,count=1){
  const estimated=Math.ceil(total/30*(String(resolution)==='1080'?1.55:.85)*MiB);
  const required=768*MiB+3*estimated;
  const batchRequired=required+Math.max(0,count-1)*estimated;
  return {free,required,ok:free>=required,...(count>1?{batchRequired,batchFits:free>=batchRequired}: {})};
}
async function space(root,total,resolution,count=1){
  const s=await fsp.statfs(root);
  return budget(total,resolution,s.bavail*s.bsize,count);
}
function checkSpace(result){
  if(!result.ok)throw Object.assign(Error('磁盘空间不足，需再腾出 '+Math.ceil((result.required-result.free)/MiB)+' MB，进度已保存'),{code:'ENOSPC'});
}
function pipeline(goal,done,estimate){
  const start=Date.now();
  const slots=Array.from({length:goal},(_,i)=>({version:i+1,stage:i<done?'合格':'待规划',repairs:0}));
  const info={version:9,slots,finished:0,prechecks:0,precheckHits:0,fullAttempts:0,repairs:0,encoded:0,reused:0,cachePercent:0,
    perVersionLimit:3,limit:3*(goal-done),remainingSeconds:estimate?.seconds??null,historySamples:estimate?.samples||0};
  function refresh(){
    const elapsed=(Date.now()-start)/1000;
    info.cachePercent=info.encoded+info.reused?Math.round(100*info.reused/(info.encoded+info.reused)):0;
    info.remainingSeconds=info.paused?null:info.finished?Math.ceil(elapsed/info.finished*(goal-done-info.finished)):
      estimate?.seconds?Math.max(1,Math.ceil(estimate.seconds-elapsed)):null;
  }
  return {info,refresh};
}
// Physical encoding blocks never introduce a storyboard cut or change audio.
// Align unchanged footage to a stable five-second grid across different edits.
function blocks(runs){
  return runs.flatMap(run=>{
    if(run.item||run.end-run.start<=150)return [run];
    const pieces=[];
    let start=run.start;
    for(let end=(Math.floor(start/150)+1)*150;end<run.end-5;end+=150){
      if(end-start<6)continue;
      pieces.push({...run,start,end});start=end;
    }
    pieces.push({...run,start});
    return pieces;
  });
}
async function fingerprint(file){
  const stat=await fsp.stat(file,{bigint:true});
  return [file,String(stat.ino),String(stat.size),String(stat.mtimeNs),String(stat.ctimeNs)];
}
// Only self-generated, content-addressed media is evicted. Inputs, audits and
// user outputs are never in this directory. A render job owns the cache lease.
async function trim(root,max=768*MiB){
  const entries=await fsp.readdir(root,{withFileTypes:true}).catch(()=>[]);
  const files=[];
  for(const entry of entries){
    if(entry.isFile()&&/^[a-f0-9]{64}\.mp4\.[a-f0-9-]{36}\.mp4$/.test(entry.name)){
      const tmp=path.join(root,entry.name);
      const stat=await fsp.stat(tmp).catch(()=>null);
      if(stat&&Date.now()-stat.mtimeMs>86400000)await fsp.rm(tmp,{force:true});
    }
    if(!entry.isFile()||!/^([a-f0-9]{64})\.mp4$/.test(entry.name))continue;
    const file=path.join(root,entry.name);
    const stat=await fsp.stat(file).catch(()=>null);
    if(stat)files.push({file,size:stat.size,time:stat.mtimeMs});
  }
  let bytes=0;
  for(const x of files.sort((a,b)=>b.time-a.time)){
    if(Date.now()-x.time<7*86400000&&bytes+x.size<=max){bytes+=x.size;continue}
    await Promise.all([x.file,x.file+'.json'].map(p=>fsp.rm(p,{force:true})));
  }
}
async function segments(root){
  await fsp.mkdir(root,{recursive:true});
  await trim(root);
  const jobs=new Map();
  async function obtain(signature,encode){
    const key=hash(['v9.0-h264-30-2',signature]);
    if(jobs.has(key))return {file:await jobs.get(key),hit:true};
    let hit=false;
    const work=(async()=>{
      const file=path.join(root,key+'.mp4');
      try{
        const record=JSON.parse(await fsp.readFile(file+'.json','utf8'));
        if(record.key===key&&record.digest===await digest(file)){
          hit=true;const now=new Date();await fsp.utimes(file,now,now);return file;
        }
      }catch{}
      const tmp=file+'.'+randomUUID()+'.mp4';
      try{
        await encode(tmp);
        const info=JSON.stringify({key,digest:await digest(tmp)});
        await fsp.rename(tmp,file);
        await fsp.writeFile(file+'.json',info,{mode:0o600});
        return file;
      }finally{await fsp.rm(tmp,{force:true})}
    })();
    jobs.set(key,work);
    try{return {file:await work,hit}}
    catch(e){jobs.delete(key);throw e}
  }
  return {obtain,finish:()=>trim(root)};
}
module.exports={libraryBreakdown,LOCAL_PH,compatible,fromCube,blocks,scopeFor,hasPH,inScope,applyScope,history,space,budget,checkSpace,pipeline,fingerprint,segments,trim,hash};
