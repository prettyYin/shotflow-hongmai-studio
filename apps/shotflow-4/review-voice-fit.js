'use strict';
const fs=require('node:fs/promises');
// Generated PCM only. Do not derive cuts from the video's mixed audio or a user's pickup.
function silenceCuts(wav,duration,target){
  const cuts=[];
  if(wav.length<44||wav.toString('ascii',0,4)!=='RIFF'||wav.toString('ascii',8,12)!=='WAVE')return cuts;
  let hz=0,pcm=null;
  for(let i=12;i+8<=wav.length;){
    const tag=wav.toString('ascii',i,i+4),n=wav.readUInt32LE(i+4);i+=8;
    if(n>wav.length-i)return [];
    if(tag==='fmt '&&n>=16&&wav.readUInt16LE(i)===1&&wav.readUInt16LE(i+2)===1&&wav.readUInt16LE(i+14)===16)hz=wav.readUInt32LE(i+4);
    if(tag==='data')pcm=wav.subarray(i,i+n);
    i+=n+(n%2);
  }
  if(!pcm||hz<8000||hz>96000||Math.abs(pcm.length/(hz*2)-duration)>.025)return cuts;
  const hop=Math.round(.01*hz),db=[];
  for(let i=0;i+hop*2<=pcm.length;i+=hop*2){
    let e=0;
    for(let j=i;j<i+hop*2;j+=2)e+=(pcm.readInt16LE(j)/32768)**2;
    db.push(10*Math.log10(e/hop+1e-12));
  }
  const loud=db.slice().sort((a,b)=>a-b)[Math.floor(db.length*.85)];
  if(!Number.isFinite(loud)||loud< -36)return cuts;
  const threshold=Math.min(-34,Math.max(-50,loud-26));
  const edge=x=>x>=threshold;
  const front=db.findIndex(edge),end=db.findLastIndex(edge);
  if(front<0||end-front<18||end-front<db.length*.40)return [];
  // Guard consonant onsets and trailing breaths. Never trim a complete syllable.
  const startCut=Math.min(.38,front*.01-.07);
  const tailCut=Math.min(.4,(db.length-1-end)*.01-.085);
  if(startCut>=.025)cuts.push([0,startCut]);
  if(tailCut>=.025)cuts.push([duration-tailCut,duration]);
  let excess=duration-cuts.reduce((n,[a,b])=>n+b-a,0)-target*1.08;
  if(excess>0){
    for(let i=front;i<end&&excess>0;i++){
      if(db[i]>threshold-9)continue;
      let k=i+1;
      while(k<end&&db[k]<=threshold-9)k++;
      const drop=Math.min((k-i)*.01-.17,.20,excess);
      if(drop>.025){const mid=(i+k)*.005;cuts.push([mid-drop/2,mid+drop/2]);excess-=drop}
      i=k;
    }
  }
  return cuts.sort((a,b)=>a[0]-b[0]);
}
async function fit({wav,seconds,windowLength,generated,original,dir,ffmpeg,run,measure}){
  const rawSeconds=seconds,cuts=[];
  if(generated&&seconds>windowLength*1.025&&seconds<=120){
    const data=await fs.readFile(wav);
    cuts.push(...silenceCuts(data,seconds,windowLength));
    if(cuts.length){
      const path=require('node:path'),out=path.join(dir,'fit.wav');
      const keep=[];let cursor=0;
      for(const [a,b] of cuts){if(a>cursor)keep.push([cursor,a]);cursor=b}
      if(seconds>cursor)keep.push([cursor,seconds]);
      const expr=keep.map(([a,b],i)=>'[0:a]atrim=start='+a.toFixed(5)+':end='+b.toFixed(5)+',asetpts=PTS-STARTPTS[p'+i+']').join(';')+';'+keep.map((_,i)=>'[p'+i+']').join('')+'concat=n='+keep.length+':v=0:a=1[joined]';
      const write=await run(ffmpeg,['-y','-v','error','-i',wav,'-filter_complex',expr,'-map','[joined]','-c:a','pcm_s16le',out]);
      if(write.code!==0)throw Error('配音停顿处理未完成，请重新生成。');
      const actual=await measure(out);
      if(!Number.isFinite(actual)||actual<=0||Math.abs(actual-keep.reduce((n,[a,b])=>n+b-a,0))>.025)throw Error('配音时长核对失败，已停止导出。');
      seconds=actual;wav=out;
    }
  }
  const budget=Math.max(0,windowLength-seconds);
  const lead=Math.min(original?.sound?.front||0,budget*.6),rest=Math.min(original?.sound?.tail||0,budget-lead);
  const rate=Math.max(.9,seconds/(windowLength-lead-rest));
  return {wav,rate,lead,rest,seconds,rawSeconds,trimmed:Math.max(0,rawSeconds-seconds)};
}
module.exports={silenceCuts,fit};
