'use strict';
// A derived, local index. Neither raw media nor its existing recognition
// records are moved or rewritten. Match a new reference from cached samples.
const fs=require('node:fs/promises'),path=require('node:path');
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads');
const {createHash,randomUUID}=require('node:crypto');
const exec=require('node:util').promisify(require('node:child_process').execFile);
const {step,bytes,filter,unpack,runs,similar}=require('./visual-frames');
const digest=s=>createHash('sha256').update(s).digest('hex');
const version='visual-122-v1';
const pending=new Map();
const slotKey=x=>[x.a.id,x.start,x.end,x.kind||'visual'].join(':');
const count=x=>x.reduce((n,t)=>n+t,0);
async function atomic(file,data){
  const tmp=file+'.'+randomUUID();
  try{await fs.writeFile(tmp,data,{mode:0o600});await fs.rename(tmp,file)}
  finally{await fs.unlink(tmp).catch(()=>{})}
}
async function sample(file,root,ffmpeg){
  const info=await fs.stat(file);
  const key=digest([version,file,info.size,info.mtimeMs,info.ctimeMs].join('|'));
  const dest=path.join(root,key+'.yuv');
  let raw=await fs.readFile(dest).catch(()=>null);
  const hit=!!(raw?.length&&raw.length%bytes===0);
  if(!hit){
    const result=await exec(ffmpeg,['-nostdin','-v','error','-threads','2','-filter_threads','1',
      '-i',file,'-an','-vf',filter,'-f','rawvideo','pipe:1'],{encoding:'buffer',timeout:120000,maxBuffer:32*1024*1024});
    raw=result.stdout;
    if(!raw.length||raw.length%bytes)throw Error('未读到有效画面');
    const check=await fs.stat(file);
    if(check.size!==info.size||check.mtimeMs!==info.mtimeMs)throw Error('视频文件已变化');
    await atomic(dest,raw);
  }
  return {frames:unpack(raw),hit,key};
}
function groupClips(slices){
  const groups=[],byKey={};
  // Compare several separated anchors before verifying the full span.
  // Comparing a trim against the entire parent would merge unrelated shots.
  for(const clip of slices.slice().sort((a,b)=>a.key.localeCompare(b.key))){
    const a=clip.pictures;
    let group;
    for(const g of groups){
      const b=g.representative.pictures;
      if(Math.min(a.length,b.length)<.74*Math.max(a.length,b.length))continue;
      let hit=0;
      for(const p of [.18,.5,.82]){
        const sample=a[Math.floor(p*a.length)];
        const start=Math.max(0,Math.floor((p-.23)*b.length));
        for(let i=start;i<Math.min(b.length,(p+.23)*b.length);i++)if(similar(sample,b[i])){hit++;break}
      }
      if(hit<2)continue;
      const [x,y]=runs(a,b);
      if(count(x)>=.82*x.length&&count(y)>=.82*y.length){group=g;break}
    }
    if(!group){
      group={id:digest(clip.key).slice(0,18),representative:clip,keys:[]};
      groups.push(group);
    }
    group.keys.push(clip.key);
  }
  for(const g of groups)for(const k of g.keys)byKey[k]={id:g.id,size:g.keys.length};
  return byKey;
}
async function build({directory,ffmpeg,stock,ref}){
  const root=path.join(directory,version);
  await fs.mkdir(root,{recursive:true});
  const files=new Map(),bad=[],work=[...new Set(stock.map(a=>a.file))];
  const original=ref?await sample(ref,root,ffmpeg):null;
  let cursor=0,hits=0;
  async function scan(){
    while(cursor<work.length){
      const file=work[cursor++];
      try{
        const piece=await sample(file,root,ffmpeg);
        files.set(file,piece);
        hits+=Number(piece.hit);
      }catch{bad.push(file)}
    }
  }
  await Promise.all(Array.from({length:3},scan));
  const clips=[],masks={},seen=new Map();
  for(const {id,file,slots} of stock){
    const input=files.get(file);
    if(!input)continue;
    if(original){
      if(!seen.has(input.key)){
        const record=path.join(root,digest(original.key+input.key)+'.overlap');
        let mask=await fs.readFile(record).catch(()=>null);
        if(!mask||mask.length!==input.frames.length){
          [mask]=runs(input.frames,original.frames);
          await atomic(record,mask);
        }
        seen.set(input.key,Array.from(mask));
      }
      masks[id]=seen.get(input.key);
    }
    for(const slot of slots){
      const pictures=input.frames.slice(Math.floor(slot.start/step),Math.ceil(slot.end/step));
      if(pictures.length)clips.push({key:slot.key,stamp:input.key,pictures});
    }
  }
  const stamp=digest(JSON.stringify(clips.map(c=>[c.key,c.stamp])));
  const dest=path.join(root,stamp+'.groups.json');
  let groups=await fs.readFile(dest,'utf8').then(JSON.parse).catch(()=>null);
  if(!groups){groups=groupClips(clips);await atomic(dest,JSON.stringify(groups))}
  return {groups,masks,hits,files:files.size,failed:bad.length};
}
if(!isMainThread&&workerData?.visualWorker){
  build(workerData).then(r=>parentPort.postMessage(r),e=>{throw e});
}
function index(ctx,entries,opts){
  const files=new Map();
  for(const x of entries){
    const a=x.a;
    if(!files.has(a.id))files.set(a.id,{file:a.path,id:a.id,signature:a.stockStamp||a.signature,slots:[]});
    files.get(a.id).slots.push({key:slotKey(x),start:x.start,end:x.end});
  }
  const stock=[...files.values()],b=ctx.benchmark;
  const key=digest(JSON.stringify([version,opts.directory,ctx.workspaceId,b?.path,b?.fileStamp,b?.sourceFingerprint,ctx.referenceStamp,stock]));
  if(pending.has(key))return pending.get(key);
  const work=new Promise((resolve,reject)=>{
    const w=new Worker(__filename,{workerData:{visualWorker:true,...opts,ref:b?.path,stock}});
    w.once('message',resolve);
    w.once('error',reject);
    w.once('exit',code=>{if(code)reject(Error('本地画面索引中断，请重新预估'))});
  });
  pending.set(key,work);
  work.then(result=>{
    if(result.failed)pending.delete(key);
    while(pending.size>6)pending.delete(pending.keys().next().value);
  },()=>pending.delete(key));
  return work;
}
function attach(entries,visual){
  if(!visual)return;
  for(const x of entries){
    const g=visual.groups[slotKey(x)];
    x.visualId=g?.id;x.copies=g?.size||1;
    x.mask=visual.masks[x.a.id];
    x.unreadable=!g;
  }
}
function difference(x,start,used,frames){
  if(!x.mask)return x.unreadable?0:frames;
  const end=start+used;
  let repeat=0;
  for(let p=start;p<end;){
    const i=Math.floor(p/step),next=Math.min(end,(i+1)*step);
    if(x.mask[Math.min(x.mask.length-1,i)])repeat+=next-p;
    p=next;
  }
  return Math.round(frames*(used-repeat)/used);
}
module.exports={index,attach,difference,slotKey,groupClips,version,atomic};
