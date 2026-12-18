'use strict';

const FPS=30;
const STEP=6;
const WIDTH=24, HEIGHT=24, PIXELS=WIDTH*HEIGHT;
const MINIMUM_DIFFERENCE=12*FPS;
const POLICY=Object.freeze({seconds:12,actions:3,shifted:0,preferredShifted:2,planningSeconds:15});
function qualifies(d,band,kind='pair'){
  if(band?.repeatPolicy){
    const lo=kind==='original'?band.lo:band.pairLo;
    return Number.isSafeInteger(d?.frames)&&d.frames>=lo&&d.frames<=band.totalFrames&&
      !d.duplicateTake;
  }
  return Number.isSafeInteger(d.frames)&&d.frames>=MINIMUM_DIFFERENCE&&
    Number.isSafeInteger(d.actions)&&d.actions>=POLICY.actions&&
    (!POLICY.shifted||Number.isSafeInteger(d.shifted)&&d.shifted>=POLICY.shifted);
}
const DUPLICATE_DISTANCE=.070;
const UNCERTAIN_DISTANCE=.105;

function thumbnail(pixels,inset=0,shiftX=0,shiftY=0){
  const result=new Uint8Array(PIXELS);
  for(let y=0;y<HEIGHT;y++)for(let x=0;x<WIDTH;x++){
    const sx=Math.max(0,Math.min(WIDTH-1,Math.round(inset+shiftX+x*(WIDTH-1-2*inset)/(WIDTH-1))));
    const sy=Math.max(0,Math.min(HEIGHT-1,Math.round(inset+shiftY+y*(HEIGHT-1-2*inset)/(HEIGHT-1))));
    result[y*WIDTH+x]=pixels[sy*WIDTH+sx];
  }
  return result;
}

function distance(a,b){
  let difference=0, brightness=0;
  for(let i=0;i<PIXELS;i++)brightness+=a[i]-b[i];
  brightness=Math.max(-28,Math.min(28,brightness/PIXELS));
  for(let i=0;i<PIXELS;i++)difference+=Math.abs(a[i]-b[i]-brightness);
  return difference/(PIXELS*255);
}

function compareThumbnails(a,b){
  const normal=distance(a,b);
  if(normal<=DUPLICATE_DISTANCE||normal>.24)return normal;
  return Math.min(normal,...[1,2,3].flatMap(inset=>[
    distance(a,thumbnail(b,inset)),distance(thumbnail(a,inset),b),
  ]),...[[-1,0],[1,0],[0,-1],[0,1]].map(([x,y])=>distance(a,thumbnail(b,0,x,y))));
}

function sequenceMatch(a,b){
  const limit=Math.min(a.length,b.length);
  if(!limit)return 'uncertain';
  const maxShift=Math.min(5,Math.floor(limit/2));
  let uncertain=false;
  for(let offset=-maxShift;offset<=maxShift;offset++){
    let strong=0, similar=0, compared=0;
    for(let i=0;i<a.length;i++){
      const j=i+offset;
      if(j<0||j>=b.length)continue;
      const d=compareThumbnails(a[i],b[j]);
      if(d<=DUPLICATE_DISTANCE)strong++;
      if(d<=UNCERTAIN_DISTANCE)similar++;
      compared++;
    }
    if(compared<Math.ceil(limit*.6))continue;
    if(strong>=Math.ceil(limit*.6)&&(limit>1||compareThumbnails(a[0],b[0])<=.035))return 'duplicate';
    if(similar>=Math.ceil(limit*.6))uncertain=true;
  }
  return uncertain?'uncertain':'different';
}

function segment(file,start,frames){return {file,start,frames};}

// A creator take may include a few seconds of the reference plus unrelated footage.
// Require a moving sequence, not one similar portrait or static packshot.
function sharedSequence(take,source){
  const length=15;
  const close=(a,b)=>{
    let sum=0;
    for(let i=0;i<PIXELS;i+=12)sum+=Math.abs(a[i]-b[i]);
    return sum<=12*PIXELS/12&&distance(a,b)<.035;
  };
  for(let t=0;t+length<=take.length;t+=2){
    for(let s=0;s+length<=source.length;s++){
      if(!close(take[t],source[s])||!close(take[t+length-1],source[s+length-1]))continue;
      let hits=2,moved=false;
      for(let i=1;i<length-1;i++){
        if(close(take[t+i],source[s+i])){
          hits++;
          if(distance(take[t],take[t+i])>.045)moved=true;
        }
      }
      if(moved&&hits>=13)return {assetStart:t/5,referenceStart:s/5,seconds:length/5};
    }
  }
  return null;
}
const hot=new Map();
// Short cuts make up most of a batch. Cache the same 24×24 comparison
// samples across consecutive runs, bounded by a dedicated disk budget.
const stores=new Map();
async function persistSamples(root,key,frames){
  const fs=require('node:fs/promises'),path=require('node:path');
  let store=stores.get(root);
  if(!store){
    store={used:0};
    store.ready=(async()=>{
      await fs.mkdir(root,{recursive:true});
      const files=(await fs.readdir(root,{withFileTypes:true})).filter(e=>e.isFile()&&/^[a-f0-9]{64}$/.test(e.name));
      for(const e of files)store.used+=await fs.stat(path.join(root,e.name)).then(s=>s.size).catch(()=>0);
    })();
    stores.set(root,store);
  }
  await store.ready;
  const data=Buffer.concat(frames);
  if(store.used+data.length>128*1024*1024)return;
  store.used+=data.length;
  const dest=path.join(root,key),tmp=dest+'.'+require('node:crypto').randomUUID();
  try{
    await fs.writeFile(tmp,data,{mode:0o600});
    await fs.rename(tmp,dest);
  }catch(err){
    store.used-=data.length;
    await fs.rm(tmp,{force:true}).catch(()=>{});
    throw err;
  }
}
function createPictureReview({ffmpeg,run,cacheRoot}){
  async function reuse(w,decode=extract,version='thumb-v1',expected=Math.ceil(w.frames/STEP),size=PIXELS){
    if(!cacheRoot)return decode(w);
    const fs=require('node:fs/promises'),{join}=require('node:path');
    const stat=await fs.stat(w.file);
    const key=require('node:crypto').createHash('sha256').update(JSON.stringify([version,w.file,w.start,w.frames,stat.size,stat.mtimeMs,stat.ctimeMs])).digest('hex');
    if(hot.has(key))return hot.get(key);
    const pending=(async()=>{
      const file=join(cacheRoot,key);
      const data=await fs.readFile(file).catch(()=>null);
      if(data?.length&&data.length===expected*size)
        return Array.from({length:expected},(_,i)=>data.subarray(i*size,(i+1)*size));
      const frames=await decode(w);
      if(frames.length===expected&&expected>0)
        await persistSamples(cacheRoot,key,frames).catch(()=>{});
      return frames;
    })();
    if(hot.size>=512)hot.delete(hot.keys().next().value);
    hot.set(key,pending);
    try{return await pending}catch(e){hot.delete(key);throw e}
  }
  const samples=new Map(), comparisons=new Map();
  const fine=require('./visual-disambiguation'),verify=fine.verifier({ffmpeg,run,reuse});
  const adjudicated=new Map();
  async function withinFilm(a,b){
    const initial=await compare(a,b);
    if(initial!=='uncertain'||a.file===b.file)return initial;
    const key=JSON.stringify([keyOf(a),keyOf(b)].sort());
    if(!adjudicated.has(key))adjudicated.set(key,verify(a,b)
      .then(result=>fine.distinct(result)?'different':initial).catch(()=>initial));
    return adjudicated.get(key);
  }
  async function extract(window){
    const requested=Math.max(1,Math.ceil(window.frames/STEP));
    const result=await run(ffmpeg,['-nostdin','-v','error','-threads',window.frames>=900?'4':'1','-filter_threads','1','-ss',String(window.start/FPS),
      '-i',window.file,'-map','0:v:0','-an','-vf',
      `crop=trunc(iw*.90/2)*2:trunc(ih*.62/2)*2:trunc(iw*.05/2)*2:trunc(ih*.08/2)*2,fps=5:start_time=0:round=up,scale=${WIDTH}:${HEIGHT}:flags=area,format=gray`,
      '-frames:v',String(requested),'-c:v','rawvideo','-threads','1','-f','rawvideo','pipe:1'],{binary:true});
    if(result.code!==0||result.stdout.length%PIXELS||!result.stdout.length)throw Error('无法完成画面去重复核');
    return Array.from({length:result.stdout.length/PIXELS},(_,i)=>result.stdout.subarray(i*PIXELS,(i+1)*PIXELS));
  }
  const keyOf=({file,start,frames})=>JSON.stringify([file,start,frames]);
  function read(window){
    const key=keyOf(window);
    if(!samples.has(key))samples.set(key,reuse(window));
    return samples.get(key);
  }
  function compare(a,b){
    if(a.file===b.file&&a.start===b.start&&a.frames===b.frames)return Promise.resolve('duplicate');
    const key=JSON.stringify([keyOf(a),keyOf(b)].sort());
    if(!comparisons.has(key)){
      comparisons.set(key,Promise.all([read(a),read(b)]).then(([left,right])=>sequenceMatch(left,right)).catch(()=> 'uncertain'));
    }
    return comparisons.get(key);
  }
  // Different encodes or program titles can change every file hash. For
  // intake only, require agreement across the full action at the same time.
  async function sameTake(a,b){
    if(Math.abs(a.frames-b.frames)>1||Math.min(a.frames,b.frames)<FPS)return false;
    const [x,y]=await Promise.all([read(a),read(b)]);
    const n=Math.min(x.length,y.length);
    if(n<5||Math.abs(x.length-y.length)>1||n<Math.floor(Math.min(a.frames,b.frames)/STEP))return false;
    let equal=0,matched=0;
    for(let k=0;k<n;k++){
      const d=compareThumbnails(x[k],y[k]);
      if(d>UNCERTAIN_DISTANCE)return false;
      if(d<.055)equal++;
      if(d<=DUPLICATE_DISTANCE)matched++;
    }
    return equal>=Math.ceil(n*.8)||(n>=25&&matched>=Math.ceil(n*.7));
  }
  // A planning wave often compares the same two shots in many timelines.
  // Keep the ordered pair because the neighbour check is directional.
  const differences=new Map();
  async function changed(first,second){
    const key=JSON.stringify([keyOf(first),keyOf(second)]);
    if(differences.has(key))return differences.get(key);
    let frames=0;
    if(await compare(first,second)==='different'){
      const [l,r]=await Promise.all([read(first),read(second)]);
      for(let i=0;i<Math.min(l.length,r.length);i++){
        if(r.slice(Math.max(0,i-1),i+2).every(f=>compareThumbnails(l[i],f)>UNCERTAIN_DISTANCE)){
          frames+=Math.min(STEP,first.frames-i*STEP);
        }
      }
    }
    if(differences.size>=4096)differences.clear();
    differences.set(key,frames);
    return frames;
  }
  const frameworkDetail=require('./framework-repeat').createComparator({read,compareThumbnails,step:STEP});
  async function detail(a,b,band){
    if(band?.repeatPolicy)return frameworkDetail(a,b,band.totalFrames);
    const actions=new Set(),shifted=new Set(),ranges=[];
    const selected=list=>new Set(list.filter(x=>x.replaced).map(x=>x.group??x.start));
    const chosenA=selected(a),chosenB=selected(b);
    let distinct=0;
    for(let i=0,j=0;i<a.length&&j<b.length;){
      const left=a[i],right=b[j];
      const start=Math.max(left.start,right.start),end=Math.min(left.end,right.end);
      if(end>start&&(left.replaced||right.replaced)){
        const first=segment(left.file,left.sourceStart+start-left.start,end-start);
        const second=segment(right.file,right.sourceStart+start-right.start,end-start);
        const sameSource=left.replaced&&right.replaced&&left.origin&&left.origin===right.origin&&
          Math.abs((left.originStart+start-left.start)-(right.originStart+start-right.start))<Math.max(end-start,FPS);
        const before=distinct;
        if(!sameSource)distinct+=await changed(first,second);
        if(distinct>before){
          const action=left.replaced?left.group??left.start:right.group??right.start;
          actions.add(action);
          const moved=left.replaced!==right.replaced&&!(chosenA.has(action)&&chosenB.has(action));
          if(moved)shifted.add(action);
          ranges.push({start:start/FPS,end:end/FPS,seconds:(distinct-before)/FPS,shifted:moved});
        }
      }
      if(left.end<=right.end)i++;
      if(right.end<=left.end)j++;
    }
    return {frames:distinct,seconds:distinct/FPS,actions:actions.size,shifted:shifted.size,ranges};
  }
  // Decode the original just once. Search at every 5 fps position, including locked footage.
  async function duplicatesOriginal(window,original){
    const [clip,whole]=await Promise.all([read(window),read(original)]);
    if(clip.length<2)return true;
    const probes=[0,Math.floor(clip.length/2),clip.length-1];
    for(let i=0;i+clip.length<=whole.length;i++){
      if(!probes.some(k=>distance(clip[k],whole[i+k])<=.085))continue;
      let matched=0;
      for(let k=0;k<clip.length;k++){
        if(compareThumbnails(clip[k],whole[i+k])<=DUPLICATE_DISTANCE)matched++;
        if(matched+clip.length-k-1<clip.length*.7)break;
      }
      if(matched>=clip.length*.7)return true;
    }
    return false;
  }
  async function overlap(a,b){
    const [take,source]=await Promise.all([read(a),read(b)]);
    if(take.length<Math.floor(a.frames/STEP)-1||source.length<Math.floor(b.frames/STEP)-1)
      throw Error('画面采样不完整');
    return sharedSequence(take,source);
  }
  return {compare,overlap,withinFilm,independent:verify.independent,crossSource:verify.crossSource,detail,difference:async(a,b,band)=>(await detail(a,b,band)).frames,duplicatesOriginal,sameTake};
}

module.exports={compareThumbnails,createPictureReview,sharedSequence,segment,MINIMUM_DIFFERENCE,POLICY,qualifies};
