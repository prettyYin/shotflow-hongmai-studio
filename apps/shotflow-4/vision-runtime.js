'use strict';
const {setTimeout:wait}=require('node:timers/promises');

// One governor per batch. Waiting callers share the same cooldown, including retries.
function governor({sleep=wait,delays=[2000,5000,15000]}={}){
  let active=0,limit=3,successes=0,paused='',cooldown=Promise.resolve();
  const queue=[];
  const stats={calls:0,retries:0,deferred:0,cacheHits:0};
  function drain(){
    while(queue.length&&active<limit){active++;queue.shift()();}
  }
  async function perform(task){
    await new Promise(resolve=>{queue.push(resolve);drain()});
    try{
      for(let attempt=0;;attempt++){
        await cooldown;
        if(paused){stats.deferred++;throw Error(paused)}
        try{
          stats.calls++;
          const value=await task();
          if(++successes>=6){successes=0;limit=Math.min(3,limit+1);drain()}
          return value;
        }catch(error){
          const msg=error.message;
          if(/HTTP (401|403|404)/.test(msg))paused=msg;
          if(!/HTTP (408|429|5\d\d)|超时|fetch failed|timeout|timed out|ECONNRESET/i.test(msg))throw error;
          successes=0;limit=Math.max(1,Math.floor(limit/2));
          if(attempt===delays.length){
            stats.deferred++;paused=msg;throw error;
          }
          stats.retries++;
          cooldown=sleep(delays[attempt]);
        }
      }
    }finally{active--;drain()}
  }
  return {perform,stats,get paused(){return paused},get limit(){return limit}};
}

function splitJpeg(data){
  const frames=[];
  for(let i=0;i<data.length;){
    const start=data.indexOf(Buffer.from([255,216]),i);
    if(start<0)break;
    const end=data.indexOf(Buffer.from([255,217]),start+2);
    if(end<0)break;
    frames.push(data.subarray(start,end+2));i=end+2;
  }
  return frames;
}
function frameReader({run,ffmpeg,readTimeline}){
  const timelines=new Map(),cache=new Map(),pictures=new Map();
  let bytes=0;
  function remember(key,jpeg){
    if(pictures.has(key))return;
    const copy=Buffer.from(jpeg); // don't retain a whole image2pipe batch for one cached frame
    pictures.set(key,copy);bytes+=copy.length;
    while(bytes>32*1024*1024){
      const oldest=pictures.keys().next().value;
      bytes-=pictures.get(oldest).length;pictures.delete(oldest);
    }
  }
  async function get(file,times,width=384){
    if(!times.length)return [];
    if(!times.every(Number.isFinite))throw Error('抽帧时间无效');
    const us=times.map(t=>Math.max(0,Math.round(t*1e6)));
    const key=JSON.stringify([file,us,width]);
    if(cache.has(key))return cache.get(key);
    const fetchFrames=async()=>{
      if(!timelines.has(file))timelines.set(file,readTimeline(file).then(list=>{
        if(!list.length||!list.every(Number.isFinite))throw Error('素材无有效画面时间戳');
        return list.map(t=>Math.round(t*1e6));
      }).catch(error=>{timelines.delete(file);throw error}));
      const pts=await timelines.get(file);
      const indices=us.map(t=>{
        let l=0,r=pts.length;
        while(l<r){const m=(l+r)>>1;if(pts[m]<t)l=m+1;else r=m}
        return Math.min(l,pts.length-1);
      });
      async function decode(start,rel){
        const select=rel.length>1?"select='"+rel.map(x=>'eq(n,'+x+')').join('+')+"',setpts=N/FRAME_RATE/TB,":'';
        // Long sparse creator samples still require decoding all intervening frames.
        const threads=rel.at(-1)>=120?'4':'1';
        const result=await run(ffmpeg,['-nostdin','-v','error','-threads',threads,'-filter_threads','1','-ss',(start/1e6).toFixed(6),
          '-i',file,'-an','-vf',select+'scale='+width+':-2,format=yuvj420p','-frames:v',String(rel.length),
          '-threads','1','-c:v','mjpeg','-q:v','4','-f','image2pipe','pipe:1'],{binary:true});
        return result.code===0?splitJpeg(result.stdout):[];
      }
      // Reuse individual PTS frames across overlapping cut reviews. Bound
      // the select expression and output size even on very long timelines.
      const ordered=[...new Set(indices)].sort((a,b)=>a-b);
      const id=i=>JSON.stringify([file,width,i]);
      const found=new Map(),missing=[];
      for(const i of ordered){
        const image=pictures.get(id(i));
        if(image)found.set(i,image);
        else missing.push(i);
      }
      for(let pos=0;pos<missing.length;pos+=64){
        const group=missing.slice(pos,pos+64);
        // With a coarse stream time base (e.g. 1/30), FFmpeg rounds -ss
        // to the nearest tick before trimming. The midpoint can round BACK
        // to the preceding frame, shifting all images in the batch by one.
        // Stay just inside the requested tick, never past its true timestamp.
        const seek=i=>i===0?0:pts[i]-Math.max(1,Math.floor((pts[i]-pts[i-1])/10));
        const out=pts[0]===0?await decode(seek(group[0]),group.map(i=>i-group[0])):[];
        for(const [j,i] of group.entries()){
          const jpeg=out.length===group.length?out[j]:(await decode(pts[0]===0?seek(i):us[indices.indexOf(i)],[0]))[0];
          if(!jpeg)throw Error('无法读取实际裁切画面');
          found.set(i,jpeg);remember(id(i),jpeg);
        }
      }
      return indices.map(i=>found.get(i));
    };
    const promise=fetchFrames().finally(()=>cache.delete(key));
    cache.set(key,promise);return promise;
  }
  return get;
}
module.exports={governor,frameReader,splitJpeg};
