'use strict';
// Five samples per second, no caption band. All time weights remain in
// 30 fps source frames. The first 576 bytes are luma, then two colour planes.
const step=6,bytes=864;
const filter='fps=5:round=up,crop=iw:ih*0.65:0:0,scale=24:24:flags=area:out_range=full,format=yuv420p';
const unpack=raw=>Array.from({length:Math.floor(raw.length/bytes)},(_,i)=>raw.subarray(i*bytes,(i+1)*bytes));
const features=new WeakMap();
function describe(p){
  if(features.has(p))return features.get(p);
  const d=new Float32Array(19);
  for(let i=0;i<576;i++){
    d[(Math.floor(i/144)*4+Math.floor((i%24)/6))]+=p[i]/36;
    d[16]+=p[i]/576;
  }
  for(let i=576;i<864;i++)d[i<720?17:18]+=p[i]/144;
  features.set(p,d);
  return d;
}
// Similar brightness on a skin-coloured background is insufficient evidence.
// Check local edges and chroma where coarse luma alone is ambiguous.
function similar(x,y,aligned=false){
  const a=describe(x),b=describe(y);
  if(Math.abs(a[16]-b[16])>42||Math.abs(a[17]-b[17])+Math.abs(a[18]-b[18])>23)return false;
  const shift=Math.max(-28,Math.min(28,a[16]-b[16])),limit=aligned?26.775:17.85;
  let grid=0;
  for(let i=0;i<16;i++){
    grid+=Math.abs(a[i]-b[i]-shift);
    if(grid>limit*16)return false;
  }
  let diff=0,edge=0,energy=0,colour=0;
  for(let i=0;i<576;i++){
    diff+=Math.abs(x[i]-y[i]-shift);
    if(diff>limit*576)return false;
  }
  for(let i=576;i<864;i++)colour+=Math.abs(x[i]-y[i]);
  if(colour>288*12)return false;
  if(diff<576*6)return true;
  for(let i=25;i<576;i++){
    if(i%24===0)continue;
    const dx=x[i]-x[i-1],dy=y[i]-y[i-1],ux=x[i]-x[i-24],uy=y[i]-y[i-24];
    edge+=Math.abs(dx-dy)+Math.abs(ux-uy);
    energy+=Math.abs(dx)+Math.abs(dy)+Math.abs(ux)+Math.abs(uy);
  }
  return edge<=(aligned?.57:.48)*energy+1100;
}
// Detect a run in order at any position. One skipped sample accommodates
// slight speed changes. Isolated similar frames are not a moved scene.
function runs(a,b,close=similar){
  const x=new Uint8Array(a.length),y=new Uint8Array(b.length);
  const n=Math.min(a.length,b.length,3);
  if(!n)return [x,y];
  for(let i=0;i<=a.length-n;i++){
    for(let j=0;j<=b.length-n;j++){
      if(x[i+n-1]&&y[j+n-1]||!close(a[i],b[j]))continue;
      let u=i,v=j,k=1;
      while(k<n){
        if(close(a[u+1],b[v+1])){u++;v++}
        else if(u+2+n-k<=a.length&&close(a[u+2],b[v+1])){u+=2;v++}
        else if(v+2+n-k<=b.length&&close(a[u+1],b[v+2])){u++;v+=2}
        else break;
        k++;
      }
      if(k===n){x.fill(1,i,u+1);y.fill(1,j,v+1)}
    }
  }
  return [x,y];
}
module.exports={step,bytes,filter,unpack,similar,runs};
