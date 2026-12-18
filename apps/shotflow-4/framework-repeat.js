'use strict';

// All weights are half-open frame intervals on the ORIGINAL timeline. An
// inserted clip has a separate decode duration and a separate lineage span.
// Neither extra frames nor moving a take give it extra difference credit.
const visual=require('./visual-frames');
const fps=30;
const size=p=>p.end-p.start;
const span=p=>p.originFrames||p.mediaFrames||size(p);
const sameSource=(a,b)=>a.origin!=null&&a.origin===b.origin;
function fromPart(p){
  const c=p.c,r=c?.interval;
  return {start:p.start,end:p.end,group:p.id,replaced:true,visualId:p.visualId,fresh:p.fresh,origin:p.origin??r?.key,
    originStart:Number.isFinite(r?.start)?Math.round(r.start*fps):c?.pos,
    originFrames:r&&Math.round((r.end-r.start)*fps),wholeTake:!!c?.asset?.creatorAudio};
}
function lineageOverlap(a,b){
  if(a.visualId&&a.visualId===b.visualId)return [a.start,a.end];
  if(!sameSource(a,b))return;
  const x=a.originStart,y=b.originStart;
  if(!Number.isFinite(x)||!Number.isFinite(y))return;
  const lo=Math.max(x,y),hi=Math.min(x+span(a),y+span(b));
  if(hi<=lo)return;
  return [a.start+Math.floor((lo-x)*size(a)/span(a)),a.start+Math.ceil((hi-x)*size(a)/span(a))];
}
// Cheap upper bound for the planner. Unchanged frames shared by both
// schedules and re-used source time are provable repeats without decoding.
function estimateParts(a,b){
  const left=a.map(fromPart),right=b.map(fromPart);
  const union=left.concat(right).sort((x,y)=>x.start-y.start);
  let end=0,frames=0,duplicateTake=false;
  for(const p of union){frames+=Math.max(0,p.end-Math.max(end,p.start));end=Math.max(end,p.end)}
  function reused(first,second){
    let n=0;
    for(const x of first)for(const y of second){
      const r=lineageOverlap(x,y);
      if(!r)continue;
      n+=r[1]-r[0];
      if(x.wholeTake&&y.wholeTake)duplicateTake=true;
    }
    return n;
  }
  frames=Math.max(0,frames-Math.max(reused(left,right),reused(right,left)));
  // A reused source moment not changed by the opposite variant cannot
  // contribute to their difference either.
  function retained(first,second){
    return first.reduce((n,p)=>{
      if(!Number.isFinite(p.fresh))return n;
      const common=second.reduce((v,q)=>v+Math.max(0,Math.min(p.end,q.end)-Math.max(p.start,q.start)),0);
      return n+Math.max(0,size(p)-p.fresh-common);
    },0);
  }
  frames=Math.max(0,frames-retained(left,right)-retained(right,left));
  const ids=new Set(a.map(p=>p.id)),others=new Set(b.map(p=>p.id));
  const shifted=[...new Set([...ids,...others])].filter(x=>ids.has(x)!==others.has(x)).length;
  return {frames,actions:frames?new Set([...ids,...others]).size:0,shifted,duplicateTake};
}
function validate(line,total){
  let cursor=0;
  for(const p of line){
    if(p.start!==cursor||!Number.isSafeInteger(p.end)||p.end<=p.start||p.end>total||
       !Number.isSafeInteger(p.sourceStart)||p.sourceStart<0||!p.file||
       (p.mediaFrames!=null&&(!Number.isSafeInteger(p.mediaFrames)||p.mediaFrames<1)))
      throw Error('画面重复度缺少连续有效的原片时间线');
    cursor=p.end;
  }
  if(cursor!==total)throw Error('画面重复度时间线与原片时长不一致');
}
function createComparator({read,compareThumbnails,step}){
  // Cross-position search uses a 4x4 brightness-compensated descriptor as
  // a cheap screen before matching the actual 24x24 decoded thumbnails.
  const descriptors=new WeakMap(),runs=new WeakMap(),slices=new WeakMap();
  function descriptor(frame){
    if(descriptors.has(frame))return descriptors.get(frame);
    const grid=new Float32Array(17);
    for(let i=0;i<576;i++){
      grid[Math.floor(i/144)*4+Math.floor((i%24)/6)]+=frame[i]/36;
      grid[16]+=frame[i]/576;
    }
    descriptors.set(frame,grid);
    return grid;
  }
  function close(x,y){
    if(x.length===visual.bytes&&y.length===visual.bytes)return visual.similar(x,y);
    const a=descriptor(x),b=descriptor(y);
    const shift=Math.max(-28,Math.min(28,a[16]-b[16]));
    let sum=0;
    for(let i=0;i<16;i++){
      sum+=Math.abs(a[i]-b[i]-shift);
      if(sum>16*255*.07)return false;
    }
    // Coarse averages alone look identical on unrelated textured footage.
    // Skip expensive full comparisons on clearly different spatial detail.
    sum=0;
    for(let i=13;i<576;i+=36){
      sum+=Math.abs(x[i]-y[i]-shift);
      if(sum>16*255*.17)return false;
    }
    return compareThumbnails(x,y)<=.07;
  }
  // Identify consecutive matching footage even if it was renamed, moved
  // to a different section, re-encoded, or retimed. Do not count
  // a single similar frame at an unrelated position as a repeated take.
  function repeated(a,b){
    if(!runs.has(a))runs.set(a,new WeakMap());
    if(runs.get(a).has(b))return runs.get(a).get(b);
    const [x,y]=visual.runs(a,b,close);
    if(!runs.has(b))runs.set(b,new WeakMap());
    runs.get(a).set(b,[x,y]);runs.get(b).set(a,[y,x]);
    return [x,y];
  }
  // Decode unchanged source material only once per job. A batch can have
  // dozens of different layouts retaining pieces of the same reference.
  async function retained(file,start,length,total){
    const all=await read({file,start:0,frames:total});
    if(start===0&&length===total)return all;
    if(!slices.has(all))slices.set(all,new Map());
    const cache=slices.get(all),key=start+':'+length;
    if(!cache.has(key)){
      const samples=all.slice(Math.ceil(start/step),Math.ceil((start+length)/step));
      if(!samples.length)return read({file,start,frames:length});
      cache.set(key,samples);
    }
    return cache.get(key);
  }
  async function prepare(line,total){
    const parts=[];
    const source=line.find(p=>!p.replaced)?.file;
    const original=source&&line.every(p=>p.replaced?p.file!==source:p.file===source&&p.sourceStart===p.start);
    for(const p of line){
      const length=p.mediaFrames??size(p);
      const samples=original&&!p.replaced?await retained(p.file,p.start,length,total):
        await read({file:p.file,start:p.sourceStart,frames:length});
      if(!samples.length||samples.length<Math.floor(length/step))throw Error('画面重复度抽帧不足，请检查视频文件');
      parts.push({p,samples,mask:new Uint8Array(size(p)),length});
    }
    return parts;
  }
  function mark(entry,start,end){
    entry.mask.fill(1,start-entry.p.start,end-entry.p.start);
  }
  function apply(entry,matched){
    const frames=size(entry.p);
    for(let i=0;i<matched.length;i++)if(matched[i]){
      const start=Math.floor(i*step*frames/entry.length);
      const end=i===matched.length-1?frames:Math.floor((i+1)*step*frames/entry.length);
      entry.mask.fill(1,start,end);
    }
  }
  function samePosition(a,b,lo,hi){
    // At the same original position a single close thumbnail suffices.
    // Neighbor alignment belongs to the run check, not the next shot.
    const index=(entry,t)=>Math.min(entry.samples.length-1,
      Math.floor((t-entry.p.start)*entry.length/size(entry.p)/step));
    for(let t=lo;t<hi;t+=step){
      const x=index(a,t),y=index(b,t),first=a.samples[x],second=b.samples[y];
      if(first.length===visual.bytes&&second.length===visual.bytes?visual.similar(first,second,true):compareThumbnails(first,second)<=.105){
        mark(a,t,Math.min(hi,t+step));mark(b,t,Math.min(hi,t+step));
      }
    }
  }
  function changes(entries,other){
    const actions=new Set(),shifted=new Set(),ranges=[];
    let frames=0;
    for(const {p,mask} of entries){
      let i=0;
      while(i<mask.length){
        if(mask[i]){i++;continue}
        const start=p.start+i;
        while(i<mask.length&&!mask[i])i++;
        const end=p.start+i;
        const opposite=other.find(({p:q})=>q.replaced&&q.start<end&&q.end>start)?.p;
        const where=p.replaced?p:opposite;
        const group=where?.group??where?.start??p.start;
        const moved=!p.replaced||!opposite;
        actions.add(group);
        if(moved)shifted.add(group);
        frames+=end-start;
        ranges.push({start:start/fps,end:end/fps,seconds:(end-start)/fps,shifted:moved});
      }
    }
    return {frames,seconds:frames/fps,actions:actions.size,shifted:shifted.size,ranges};
  }
  return async function detail(a,b,total){
    validate(a,total);validate(b,total);
    const [left,right]=await Promise.all([prepare(a,total),prepare(b,total)]);
    let duplicateTake=false;
    for(const x of left)for(const y of right){
      const p=x.p,q=y.p,lo=Math.max(p.start,q.start),hi=Math.min(p.end,q.end);
      if(!p.replaced&&!q.replaced){
        if(lo<hi){mark(x,lo,hi);mark(y,lo,hi)}
        continue;
      }
      const spanX=lineageOverlap(p,q),spanY=lineageOverlap(q,p);
      if(spanX&&spanY){
        mark(x,...spanX);mark(y,...spanY);
        if(p.wholeTake&&q.wholeTake)duplicateTake=true;
      }
      const [rx,ry]=repeated(x.samples,y.samples);
      // Only charge a moved match to the insert. Otherwise a single repeated
      // product frame can fill the entire opposite (unchanged) source mask.
      if(p.replaced)apply(x,rx);
      if(q.replaced)apply(y,ry);
      if(p.wholeTake&&q.wholeTake&&rx.reduce((n,v)=>n+v,0)>=rx.length*.8&&ry.reduce((n,v)=>n+v,0)>=ry.length*.8)
        duplicateTake=true;
      if(lo<hi)samePosition(x,y,lo,hi);
    }
    const one=changes(left,right),two=changes(right,left);
    // If inserts have unequal durations, use the smaller proven difference.
    const diff=one.frames<two.frames?one:two;
    const sharedFrames=total-diff.frames;
    return {...diff,sharedFrames,repeatPercent:Number((sharedFrames*100/total).toFixed(2)),duplicateTake};
  };
}
module.exports={estimateParts,createComparator};
