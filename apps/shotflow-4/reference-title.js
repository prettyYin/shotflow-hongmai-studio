'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');

// A traced title belongs to a single verified reference, never to a product
// or a name. Only polygon coordinates are accepted, not arbitrary ASS tags.
async function load(root,benchmark){
  const key=benchmark.sourceFingerprint;
  if(!/^[0-9a-f]{64}$/.test(key||''))return;
  const file=path.join(root,'reference-titles',key+'.json');
  const buf=await fs.readFile(file).catch(e=>{if(e.code!=='ENOENT')throw e});
  if(!buf)return;
  const p=JSON.parse(buf);
  const [x,y,w,h]=p.rect;
  const validPair=a=>Array.isArray(a)&&a.length===2&&a.every(Number.isSafeInteger);
  if(p.fingerprint!==key||p.width!==benchmark.width||p.height!==benchmark.height||
    !Number.isSafeInteger(p.frames)||Math.abs(p.frames-Math.round(benchmark.duration*30))>2||p.rect.length!==4||!p.rect.every(Number.isSafeInteger)||
    x<0||y<0||w<=0||h<=0||x+w>p.width||y+h>p.height*.28||
    !p.paths.length||!p.paths.every(row=>row.length>=3&&row.every(pt=>validPair(pt)&&pt[0]>=0&&pt[0]<w&&pt[1]>=0&&pt[1]<h))||
    !p.ranges.length||!p.ranges.every((r,i)=>validPair(r)&&r[0]>=(p.ranges[i-1]?.[1]||0)&&r[0]<r[1]&&r[1]<=p.frames))
    throw Error('栏目标题与原片尺寸或时间轴不匹配，请重新核对标题');
  return {...p,key:createHash('sha256').update(buf).digest('hex')};
}
function overlaps(profile,part){
  if(!profile||!part.item||part.item.asset.creatorAudio||!part.cues?.length)return [];
  return profile.ranges.map(([a,b])=>[Math.max(a,part.start),Math.min(b,part.end)]).filter(([a,b])=>b>a);
}
function layer(p,part,width,height,time){
  const spans=overlaps(p,part);
  if(!spans.length)return '';
  const [x,y,w,h]=p.rect,scale=width/p.width;
  const paths=p.paths.map(row=>row.map(([u,v])=>[x+u,y+v]));
  if(p.stars===true)for(const center of [x-11,x+w+9]){
    paths.push([[0,-12],[3,-4],[12,0],[3,4],[0,12],[-3,4],[-12,0],[-3,-4]].map(([a,b])=>[center+a,y+h/2+b]));
  }
  const draw=paths.map(row=>'m '+row.map(([a,b])=>Math.round(a*width/p.width*4)+' '+Math.round(b*height/p.height*4)).join(' l ')).join(' ');
  const style=String.raw`{\an7\pos(0,0)\p3\1c&HE4FBFF&\3c&H2857BC&\3a&H38&\4c&H16379F&\4a&H50&\bord${(scale*1.15).toFixed(2)}\shad${(scale*2).toFixed(2)}\blur0.55}`;
  return spans.map(([a,b])=>'Dialogue: 1,'+time((a-part.start)/30)+','+time((b-part.start)/30)+',Default,,0,0,0,,'+style+draw+'\n').join('');
}
module.exports={load,layer,overlaps};
