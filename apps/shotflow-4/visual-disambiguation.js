'use strict';
// Compare coarse structure at several crops and in both directions. Bright
// product demos often have similar mean luminance even with unrelated props.
// This check only adjudicates an uncertain within-film pair of different files.
const SIDE=64,SIZE=SIDE*SIDE*3;
function describe(pixels){
  if(pixels.length!==SIZE)return;
  const vectors=[],hist=new Float32Array(64);
  for(let i=0;i<SIZE;i+=3)hist[(pixels[i]>>6)*16+(pixels[i+1]>>6)*4+(pixels[i+2]>>6)]+=1/(SIDE*SIDE);
  for(const inset of [0,4,8]){
    const v=new Float32Array(16*16),edge=new Float32Array(16*16);
    let mean=0;
    for(let y=0;y<16;y++)for(let x=0;x<16;x++){
      const a=inset+Math.floor(x*(SIDE-2*inset)/16),b=inset+Math.floor(y*(SIDE-2*inset)/16);
      let sum=0,grad=0;
      for(let j=b;j<b+3;j++)for(let i=a;i<a+3;i++){
        const k=(j*SIDE+i)*3;
        sum+=pixels[k]*.299+pixels[k+1]*.587+pixels[k+2]*.114;
        grad+=Math.abs(pixels[k+1]-pixels[k+4])+Math.abs(pixels[k+1]-pixels[k+1+SIDE*3]);
      }
      mean+=v[y*16+x]=sum/9;
      edge[y*16+x]=Math.min(100,grad/9);
    }
    mean/=v.length;
    const std=Math.sqrt(v.reduce((n,val)=>n+(val-mean)**2,0)/v.length);
    if(!inset&&(std<9||edge.reduce((n,x)=>n+x,0)<900))return;
    vectors.push({v,edge});
  }
  return {vectors,hist};
}
function similarity(a,b,channel="v"){
  let best=-1;
  for(const [x,y] of [[0,0],[0,1],[0,2],[1,0],[2,0]]){
    const u=a.vectors[x][channel],v=b.vectors[y][channel];
    for(const mirror of [false,true])for(const [dx,dy] of [[0,0],[0,-1],[0,1],[-1,0],[1,0]]){
      let aa=0,bb=0,ab=0,left=0,right=0;
      for(let j=1;j<15;j++)for(let i=1;i<15;i++){
        const l=u[j*16+i],r=v[(j+dy)*16+(mirror?15-i:i)+dx];
        aa+=l*l;bb+=r*r;ab+=l*r;left+=l;right+=r;
      }
      const n=196,denom=(aa-left*left/n)*(bb-right*right/n);
      if(denom<=0)return 1;
      best=Math.max(best,(ab-left*right/n)/Math.sqrt(denom));
      if(best>=.60)return best;
    }
  }
  return best;
}
function evidence(a,b){
  if(Math.min(a.length,b.length)<6||a.some(x=>!x)||b.some(x=>!x))return;
  let maximum=-1,closest=1;
  for(const x of a)for(const y of b){
    maximum=Math.max(maximum,similarity(x,y));
    if(maximum>=.60)return;
    let diff=0;
    for(let i=0;i<x.hist.length;i++)diff+=Math.abs(x.hist[i]-y.hist[i]);
    closest=Math.min(closest,diff/2);
    if(closest<=.12)return;
  }
  return {maximum,closest};
}
// A low-contrast pair of disjoint shots in the same approved delivery may
// collide at 24x24. Ask for a second opinion only when *every* sampled pair
// has different structure and edges, including translated and mirrored crops.
function differentStructure(a,b){
  if(Math.min(a.length,b.length)<8||a.some(x=>!x)||b.some(x=>!x))return false;
  for(const x of a)for(const y of b){
    if(!(similarity(x,y)<.50&&similarity(x,y,'edge')<.50))return false;
  }
  return true;
}
function verifier({run,ffmpeg,reuse}){
  const cache=new Map();
  async function extract(c){
    const n=Math.floor(c.frames/6);
    if(n<6||n>70)return [];
    const r=await run(ffmpeg,['-nostdin','-v','error','-threads','1','-filter_threads','1','-ss',String(c.start/30),
      '-i',c.file,'-map','0:v:0','-an','-vf','crop=trunc(iw*.90/2)*2:trunc(ih*.60/2)*2:trunc(iw*.05/2)*2:trunc(ih*.12/2)*2,fps=5:start_time=0:round=up,scale=64:64:flags=area,format=rgb24',
      '-frames:v',String(n),'-threads','1','-f','rawvideo','pipe:1'],{binary:true});
    if(r.code!==0||r.stdout.length!==n*SIZE)return [];
    return Array.from({length:n},(_,i)=>r.stdout.subarray(i*SIZE,(i+1)*SIZE));
  }
  function read(c){
    const key=JSON.stringify(c);
    if(!cache.has(key)){
      const data=reuse?reuse(c,extract,'detail-rgb-1',Math.floor(c.frames/6),SIZE):extract(c);
      cache.set(key,data.then(frames=>frames.map(describe)));
    }
    return cache.get(key);
  }
  const verify=async(a,b)=>a.file!==b.file?evidence(...await Promise.all([read(a),read(b)])):undefined;
  verify.independent=async(a,b)=>a.file===b.file&&(a.start+a.frames<=b.start||b.start+b.frames<=a.start)&&
    differentStructure(...await Promise.all([read(a),read(b)]));
  // An apparent collision on the 24px proxy is not sufficient to release
  // a clip. Require evidence on every 64px pair before a separate AI review.
  verify.crossSource=async(a,b)=>a.file!==b.file&&differentStructure(...await Promise.all([read(a),read(b)]));
  return verify;
}
// Require independent evidence from both structure and color on every
// sampled pair. A single match or unreadable frame keeps the original hold.
function distinct(proof){return !!proof&&proof.maximum<.60&&proof.closest>.12}
module.exports={describe,similarity,evidence,verifier,distinct,differentStructure};
