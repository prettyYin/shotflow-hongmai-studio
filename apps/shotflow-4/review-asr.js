const fs=require('fs'),path=require('path'),crypto=require('crypto');
const model=path.join(__dirname,'models','ggml-small-q5_1.bin');
const digest='ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb';
let verified='',lex;
function choose(mode,base){
 if(mode!=='small')return base;
 if(!fs.existsSync(model))throw Error('精识别模型未安装，请选快速识别');
 const stat=fs.statSync(model),key=stat.mtimeMs+'/'+stat.size;
 if(verified!==key){
  if(crypto.createHash('sha256').update(fs.readFileSync(model)).digest('hex')!==digest)throw Error('精识别模型校验失败，请先选快速识别');
  verified=key;
 }
 return model
}
function suggest(text,terms){
 if(!terms)return [];
 if(!lex){
  lex=new Map();
  const file=path.resolve(__dirname,'../../runtime/sherpa-onnx-zipvoice-distill-int8-zh-en-emilia/lexicon.txt');
  if(fs.existsSync(file))for(const line of fs.readFileSync(file,'utf8').split(/\r?\n/)){
   const [k,...v]=line.trim().split(/\s+/);if(k.length===1&&v.length)lex.set(k,v.join(' '));
  }
 }
 const result=[];
 for(const b of new Set(terms.split(/[、\s]+/))){
  if(!/^[\u4e00-\u9fff]{2,12}$/.test(b))continue;
  for(let i=0;i<=text.length-b.length;i++){
   const a=text.slice(i,i+b.length);
   if(a!==b&&[...b].every((c,j)=>lex.has(c)&&lex.get(c)===lex.get(a[j])))result.push({a,b,term:true});
  }
 }
 return result.filter(p=>!result.some(x=>x.a===p.a&&x.b!==p.b))
}
function measure(wav,segments,terms){
 const bytes=fs.readFileSync(wav),idx=bytes.indexOf('data',12);
 if(idx<0)return;
 const pcm=new Int16Array(bytes.buffer,bytes.byteOffset+idx+8,Math.floor((bytes.length-idx-8)/2));
 for(const seg of segments){
   seg.corrections=suggest(seg.text,terms);
   let peak=0,hot=0,count=0;const levels=[];
   for(let i=Math.floor(seg.start*16000);i<Math.min(pcm.length,seg.end*16000);i+=320){
     let sum=0;
     for(let j=i;j<Math.min(pcm.length,i+320);j++){
       const x=Math.abs(pcm[j])/32768;sum+=x*x;peak=Math.max(peak,x);if(x>.99)hot++;count++;
     }
     levels.push(Math.sqrt(sum/320));
   }
   if(!count)continue;
   const high=levels.slice().sort((a,b)=>a-b)[Math.floor(levels.length*.85)];
   const active=levels.map(x=>x>Math.max(.005,high*.15));
   const first=active.indexOf(true),last=active.lastIndexOf(true);
   const len=seg.end-seg.start;
   const q={peakDb:Math.round(20*Math.log10(Math.max(.00001,peak))),front:first<0?0:Math.min(.25,first*.02),tail:last<0?0:Math.min(.3,(levels.length-last-1)*.02),activity:active.filter(Boolean).length/active.length};
   q.warning=high<.009?'音量偏低':hot/count>.002?'疑似削波':q.activity<.48?'停顿偏长':'';
   q.score=Math.abs(6-len)+(q.warning?12:0);
   seg.sound=q;
 }
}
function recommend(segments,start,end){
 const choices=segments.filter(s=>s.text&&s.end-s.start>=2.5&&s.end-s.start<=10&&s.sound&&!s.sound.warning&&(s.end<=start||s.start>=end));
 const rank=s=>s.sound.score+Math.min(12,Math.min(Math.abs(s.end-start),Math.abs(s.start-end)))*.45;
 return choices.sort((a,b)=>rank(a)-rank(b))[0]
}
module.exports={choose,suggest,measure,recommend};