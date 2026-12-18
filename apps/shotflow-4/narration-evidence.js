'use strict';
// An insert can have its own subject and action, while the surrounding
// recommendation still owns its soundtrack. Work in source frames throughout.
const takes=require('./whole-takes');
const F=t=>Math.round(t*30);
const clean=text=>String(text||'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const ending=/不要错过(?:它|这款)?(?:啦|哦|了)?$|试一试吧$|赶紧(?:去)?入手吧$|推荐给你们$|分享就到这里$/;
const dangling=/(?:但是|因为|即使|如果|只要|而且|所以|然后|比如|就是|这种|这个|的时候|你看|的话|不想|给你|让你)(?:呢|啊|哦)?$/;
const direct=/明星(?!同款|产品|单品|都|也|们|喜欢|常用)|艺人推荐/;
const heading=/爱用好物推荐|好物分享|好物推荐/;
const introduction=/^(?:哈[喽啰罗]|大家好|姐妹们好|哎不得不承认|今天(?:我来|给大家)|接下来我)/;

// Character pairs tolerate individual ASR/OCR substitutions. Compare the
// complete narration, never just a shared product name or a closing line.
function similarity(left,right){
  const a=clean(left),b=clean(right);
  if(!a||!b)return 0;
  if(a===b)return 1;
  if(Math.min(a.length,b.length)<6)return 0;
  const counts=new Map();
  for(let i=1;i<a.length;i++){
    const token=a.slice(i-1,i+1);
    counts.set(token,(counts.get(token)||0)+1);
  }
  let n=0;
  for(let i=1;i<b.length;i++){
    const token=b.slice(i-1,i+1);
    if(counts.get(token)>0){n++;counts.set(token,counts.get(token)-1)}
  }
  return 2*n/(a.length+b.length-2);
}

// A local 20 ms energy envelope matches the same recording after a re-encode
// or volume adjustment. It is not a speaker identity or a lip-sync test.
const tracks=new Map();
function envelope(file,signature,ffmpeg,run){
  const key=JSON.stringify([file,signature]);
  if(tracks.has(key))return tracks.get(key);
  if(tracks.size>=48)tracks.delete(tracks.keys().next().value);
  const promise=run(ffmpeg,['-nostdin','-v','error','-threads','1','-i',file,'-map','0:a:0',
    '-ac','1','-af','highpass=f=170','-ar','4000','-f','s16le','-'],{binary:true}).then(({code,stdout})=>{
    if(code||!Buffer.isBuffer(stdout))return;
    const levels=new Float32Array(Math.floor(stdout.length/160));
    for(let i=0;i<levels.length;i++){
      let sum=0;
      for(let j=i*160;j<i*160+160;j+=2)sum+=stdout.readInt16LE(j)**2;
      levels[i]=Math.log(1+sum/80);
    }
    return levels;
  }).catch(()=>undefined);
  tracks.set(key,promise);
  return promise;
}
function sameRecording(ref,asset,start){
  if(!ref||!asset||asset.length<100)return false;
  const at=Math.round(start*50/30);
  // The original cut and the library export may differ by a few frames.
  for(let offset=at-10;offset<=at+10;offset++){
    let x=0,y=0,xx=0,yy=0,xy=0,n=0;
    const step=Math.max(1,Math.floor(asset.length/500));
    for(let i=10;i<asset.length-10&&offset+i<ref.length;i+=step){
      const a=asset[i],b=ref[offset+i];
      x+=a;y+=b;xx+=a*a;yy+=b*b;xy+=a*b;n++;
    }
    const vx=xx*n-x*x,vy=yy*n-y*y;
    if(n>60&&vx>n*n*.1&&vy>n*n*.1&&(xy*n-x*y)>.82*Math.sqrt(vx*vy))return true;
  }
  return false;
}
async function audio(ctx,ffmpeg,run,complete){
  const b=ctx.benchmark,clips=(ctx.assets||[]).filter(a=>complete(a)&&a.enabled&&!a.offline&&a.duration<=b.duration+1);
  if(!clips.length&&!ctx.creatorMarks?.some(m=>direct.test(m.label))&&
     !ctx.productionScenes?.some(s=>/达人|讲解|口播|博主|KOC|KOL/i.test(s.visualDescription)))return;
  const ref=await envelope(b.path,b.sourceFingerprint||b.fileStamp,ffmpeg,run);
  if(!ref)return;
  const samples=new Map();
  // Keep simultaneous decodes bounded, also when the product library is large.
  for(const a of clips)samples.set(a.id,await envelope(a.path,a.signature,ffmpeg,run));
  return {ref,samples};
}

// Require a sustained drop relative to the surrounding audio. A pause is
// secondary evidence, never a reason to break an already matched recording.
function quietCut(levels,frame){
  if(!levels)return false;
  const pos=Math.round(frame*50/30);
  if(pos<50||pos+50>levels.length)return false;
  const surrounding=levels.slice(pos-50,pos+50).sort();
  const low=surrounding[75]-5;
  return levels.slice(pos-10,pos+10).every(v=>v<low);
}

function narration(ctx,list){
  const report=ctx.timingReport,b=ctx.benchmark||{};
  const valid=report&&(!report.benchmarkId||report.benchmarkId===b.id)&&
    (!report.sourceFingerprint||report.sourceFingerprint===b.sourceFingerprint);
  const said=(valid?report.units||[]:[]).filter(u=>takes.spoken(u.audioText)&&u.audioEnd>u.audioStart)
    .map(u=>({start:F(u.audioStart),end:F(u.audioEnd),text:u.audioText}));
  if(!said.length)for(const s of b.segments||[]){
    if(takes.spoken(s.text))said.push({start:F(s.start),end:F(s.end),text:s.text});
  }
  return list.map(s=>{
    const inShot=said.filter(u=>u.start+u.end>=2*s.start&&u.start+u.end<2*s.end);
    const text=said.length?inShot.map(u=>u.text).join(''):(takes.spoken(s.script)?s.script:'');
    const marks=(ctx.creatorMarks||[]).filter(m=>m.frame>=s.start&&m.frame<s.end).map(m=>m.label);
    const title=marks.find(m=>heading.test(m)&&clean(m.split(heading)[0]).length>=2);
    const sign=marks.find(m=>direct.test(m));
    const name=clean(sign?.match(/(?:明星|艺人)[·：:\s]*([^\s·，]+)/)?.[1]).replace(/推荐|口播/g,'');
    const crossing=said.some(u=>u.start<s.start-2&&u.end>s.start+2);
    return {text:clean(text),title:clean(title),name,crossing,
      start:inShot[0]?.start,end:inShot.at(-1)?.end,
      voice:!!text||crossing||said.some(u=>u.start<s.end-2&&u.end>s.start+2),
      credit:!!sign||/明星推荐|明星口播|艺人推荐/.test(s.visual||''),
      other:marks.some(m=>/达人推荐|博主实测|KO[LC]/i.test(m))};
  });
}

function connected(a,b){
  return b.crossing||/(?:即使|哪怕|就算|虽然|只要|如果|不仅|不但)[^。]{0,20}$/.test(a.text)&&
    /^(?:也|都|但|却|就|还|而且)/.test(b.text)||dangling.test(a.text)&&b.voice;
}

// Find a complete library narration inside the reference. Its own interval
// is evidence for grouping, and the matching file must then be excluded.
function references(ctx,list,lines,complete){
  const result=new Map(),track=ctx.starAudio,proposals=[];
  for(const a of ctx.assets||[]){
    if(!complete(a)||a.enabled===false||a.offline)continue;
    const frames=F(a.duration),slack=Math.max(4,Math.min(20,Math.round(frames*.025))),script=clean(a.transcript);
    let j=0;
    for(let i=0;i<list.length;i++){
      const end=list[i].start+frames;
      j=Math.max(j,i);
      while(j+1<list.length&&Math.abs(list[j+1].end-end)<Math.abs(list[j].end-end))j++;
      if(Math.abs(list[j].end-end)>slack)continue;
      const text=lines.slice(i,j+1).map(s=>s.text).join('');
      const score=similarity(text,script);
      const recorded=sameRecording(track?.ref,track?.samples.get(a.id),list[i].start);
      // Two windows shifted by one short shot can share almost every word.
      // Require both outer phrases and rank the alignment before taking a span.
      if(!recorded&&(score<.72||similarity(text.slice(0,16),script.slice(0,16))<.35||
        similarity(text.slice(-16),script.slice(-16))<.35))continue;
      proposals.push({i,j,id:a.id,score:score+Number(recorded)});
    }
  }
  const occupied=new Set();
  for(const {i,j,id} of proposals.sort((a,b)=>b.score-a.score||b.j-b.i-(a.j-a.i))){
    if(result.get(i)?.j===j){result.get(i).ids.push(id);continue}
    if(list.slice(i,j+1).some((_,k)=>occupied.has(i+k)))continue;
    result.set(i,{j,ids:[id]});
    for(let k=i;k<=j;k++)occupied.add(k);
  }
  return result;
}

module.exports={clean,ending,dangling,introduction,direct,similarity,sameRecording,audio,quietCut,narration,connected,references};
