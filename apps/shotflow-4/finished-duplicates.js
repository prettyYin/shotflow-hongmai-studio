'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash, randomUUID} = require('node:crypto');

function sameWindow(a,b) {
  if (!a || !b || ![a.start,a.end,b.start,b.end].every(Number.isFinite)) return false;
  const source = a.file && b.file ? a.file===b.file : a.name && a.name===b.name;
  return Boolean(source && a.end>a.start && b.end>b.start &&
    Math.abs(a.start-b.start)<=.017 && Math.abs(a.end-b.end)<=.017);
}

function duplicateError(owner) {
  const error = new Error('同一素材已处理或已排队，跳过重复片段');
  error.duplicateOf = owner;
  return error;
}

async function videoFingerprint(file,range,{ffmpeg,run,cache}) {
  const stat=await fs.stat(file);
  const key=createHash('sha256').update(JSON.stringify([file,stat.size,stat.mtimeMs,range?.start,range?.end])).digest('hex');
  const record=path.join(cache,key);
  const previous=await fs.readFile(record,'utf8').catch(error=>{
    if(error.code==='ENOENT')return '';
    throw error;
  });
  if(/^[0-9a-f]{64}$/.test(previous))return previous;
  const slice=range?['-ss',String(range.start),'-t',String(range.end-range.start)]:[];
  const result=await run(ffmpeg,['-nostdin','-v','error','-threads','1','-filter_threads','1',...slice,
    '-i',file,'-map','0:v:0','-an','-vf','fps=6,scale=96:54:flags=area,format=gray',
    '-c:v','rawvideo','-threads','1','-f','hash','-hash','sha256','-']);
  const fingerprint=result.code===0&&result.stdout.match(/^SHA256=([0-9a-f]{64})\s*$/)?.[1];
  if(!fingerprint||fingerprint==='e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')throw Error('无法核验画面是否重复');
  await fs.mkdir(cache,{recursive:true});
  const temp=record+'.'+randomUUID();
  try{
    await fs.writeFile(temp,fingerprint);
    await fs.rename(temp,record);
  }finally{await fs.rm(temp,{force:true});}
  return fingerprint;
}

module.exports={sameWindow,duplicateError,videoFingerprint};

// Ignore captions at the bottom. Compare local contrast at the same central
// landmarks under small centre crops before comparing the full sampled sequence.
const W=40,H=72,N=W*H;
function points(scale){
  const offsets=[];
  for(let row=0;row<12;row++)for(let col=0;col<12;col++){
    const x=(W-1)/2+(col-5.5)*2.5*scale, y=(H-1)/2+(row-5.5)*2.65*scale;
    const i=Math.floor(y)*W+Math.floor(x),v=y%1,u=x%1;
    offsets.push({i,a:(1-v)*(1-u),b:(1-v)*u,c:v*(1-u),d:v*u});
  }
  return offsets;
}
const grids=[1,.926,1.08,.96,1.04,.89,1.125,.83,1.20].map(points);
function sampleSequence(raw){
  if(!raw.length||raw.length%N)throw Error('无法验证近似片段');
  const frames=raw.length/N,features=[];
  function at(z,k){
    const slot=z*frames+k;
    if(features[slot])return features[slot];
    const data=new Float32Array(144);
    let avg=0,j=0;
    for(const {i,a,b,c,d} of grids[z]){
      const p=k*N+i,value=a*raw[p]+b*raw[p+1]+c*raw[p+W]+d*raw[p+W+1];
      avg+=value;
      data[j++]=value;
    }
    let variation=0;
    avg/=data.length;
    for(let i=0;i<data.length;i++){data[i]-=avg;variation+=Math.abs(data[i]);}
    return features[slot]={data,variation:variation/data.length};
  }
  return {frames,at};
}
function nearTake(a,b){
  const [x,y]=a.frames<=b.frames?[a,b]:[b,a];
  const n=x.frames,m=y.frames;
  if(n<4||m>n*3)return false;
  const margin=Math.min(3,Math.floor(n*.18));
  for(let off=-margin;off<=m-n+margin;off++){
    const start=Math.max(0,-off),end=Math.min(n,m-off);
    for(let z=0;z<grids.length;z++){
      function same(i){
        const p=x.at(0,i),q=y.at(z,i+off);
        if(Math.min(p.variation,q.variation)<8)return false;
        let delta=0;
        for(let k=0;k<p.data.length;k++){
          delta+=Math.abs(p.data[k]-q.data[k]);
          if(delta>p.data.length*11)return false;
        }
        return true;
      }
      const mid=Math.floor((start+end)/2);
      if(!same(mid)&&!same(Math.floor((start+mid)/2)))continue;
      const needed=Math.ceil(n*.78);
      let hit=0;
      for(let k=start;k<end&&hit+end-k>=needed;k++)if(same(k)&&++hit>=needed)return true;
    }
  }
  return false;
}

async function visualSequence(file,range,{ffmpeg,run,cache}){
  const stat=await fs.stat(file);
  const key=createHash('sha256').update(JSON.stringify(['near-v1',file,stat.size,stat.mtimeMs,stat.ctimeMs,range?.start,range?.end])).digest('hex');
  const record=path.join(cache,key+'.frames');
  const raw=await fs.readFile(record).catch(e=>{if(e.code!=='ENOENT')throw e;});
  if(raw?.length&&!(raw.length%N))return sampleSequence(raw);
  const rangeArgs=range?['-ss',String(range.start),'-t',String(range.end-range.start)]:[];
  const res=await run(ffmpeg,['-nostdin','-v','error','-threads','1','-filter_threads','1',...rangeArgs,'-i',file,
    '-map','0:v:0','-an','-vf','fps=5,scale=40:72:flags=area,format=gray','-f','rawvideo','pipe:1'],{binary:true});
  if(res.code!==0)throw Error('近似画面抽帧失败');
  const result=sampleSequence(res.stdout);
  await fs.mkdir(cache,{recursive:true});
  const tmp=record+'.'+randomUUID();
  try{await fs.writeFile(tmp,res.stdout,{mode:0o600});await fs.rename(tmp,record);}
  finally{await fs.rm(tmp,{force:true});}
  return result;
}

module.exports.sampleSequence=sampleSequence;
module.exports.nearTake=nearTake;
module.exports.visualSequence=visualSequence;
