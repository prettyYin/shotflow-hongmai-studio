'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {fingerprint,hash}=require('./production-v9');

function limit(n){
  const queue=[];let active=0;
  return async fn=>{
    if(active>=n)await new Promise(resolve=>queue.push(resolve));
    else active++;
    try{return await fn()}
    finally{if(queue.length)queue.shift()();else active--}
  };
}
// Intersect encoded runs with a review window. Keep subtitle clock relative
// to the original run, including when the left edge falls within a caption.
function windowParts(runs,g,benchmark,script){
  const pieces=[];
  for(const r of runs){
    const left=Math.max(g.start,r.start),right=Math.min(g.end,r.end);
    if(right<=left)continue;
    const offset=left-r.start;
    pieces.push({file:r.item?.asset.path||benchmark.path,seek:r.item?r.item.sourceStart+offset/30:((r.refStart??r.start)+offset)/30,
      length:right-left,offset:r.item&&r.cues?.length?offset:0,ass:r.item&&r.cues?.length?script(r):null});
  }
  if(pieces.reduce((n,p)=>n+p.length,0)!==g.end-g.start)throw Error('试剪区间缺帧');
  return pieces;
}
function renderer({runs,benchmark,script,fontsDir,width,height,cache,encode,escape,readVideoTimeline,fontKey}){
  const media=cache.trials??=new Map();
  const gate=cache.previewGate??=limit(2);
  const scale=Math.min(1,360/Math.min(width,height));
  const w=Math.round(width*scale/2)*2,h=Math.round(height*scale/2)*2;
  return async g=>{
    const parts=windowParts(runs,g,benchmark,script);
    const key=hash(['splice-v9.0',w,h,g.start,g.end,fontKey,parts,await Promise.all(parts.map(p=>fingerprint(p.file)))]);
    if(media.has(key))return media.get(key);
    const work=gate(async()=>{
      const name=path.join(cache.dir,'trial-'+randomUUID());
      const file=name+'.mp4',args=[],filters=[],subs=[];
      try{
        for(const [i,p] of parts.entries()){
          args.push('-threads','1','-ss',p.seek.toFixed(7),'-t',(p.length/30+.1).toFixed(7),'-i',p.file);
          let chain='['+i+':v:0]scale='+w+':'+h+':force_original_aspect_ratio=decrease,pad='+w+':'+h+':(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,trim=end_frame='+p.length+',settb=1/30,setpts=N';
          if(p.ass){
            const sub=name+'-'+i+'.ass';subs.push(sub);
            await fs.writeFile(sub,p.ass,{mode:0o600});
            chain+=",setpts=PTS+"+p.offset+",ass=filename='"+escape(sub)+"':fontsdir='"+escape(fontsDir)+"',setpts=N";
          }
          filters.push(chain+',format=yuv420p[v'+i+']');
        }
        filters.push(parts.map((_,i)=>'[v'+i+']').join('')+'concat=n='+parts.length+':v=1:a=0[out]');
        await encode([...args,'-filter_complex',filters.join(';'),'-map','[out]','-an','-r','30','-c:v','libx264','-threads:v','2',
          '-preset','ultrafast','-crf','17','-pix_fmt','yuv420p',file],'切点试剪失败');
        const pts=await readVideoTimeline(file);
        if(pts.length!==g.end-g.start||pts.some((s,i)=>!Number.isFinite(s)||Math.abs(s-i/30)>.002))throw Error('切点试剪时间线不完整');
        return {file,key};
      }finally{await Promise.all(subs.map(f=>fs.rm(f,{force:true})))}
    });
    media.set(key,work);
    try{return await work}catch(e){media.delete(key);throw e}
  };
}
module.exports={renderer,windowParts,limit};
