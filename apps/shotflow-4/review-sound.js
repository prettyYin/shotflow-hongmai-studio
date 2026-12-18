const fs=require('fs/promises');
async function music(file,style,level,duration,segments){
 const rate=24000,n=Math.ceil(duration*rate),buf=Buffer.alloc(44+n*2);
 buf.write('RIFF');buf.writeUInt32LE(36+n*2,4);buf.write('WAVEfmt ',8);
 [16,rate,rate*2,n*2].forEach((v,i)=>buf.writeUInt32LE(v,[16,24,28,40][i]));
 [1,1,2,16].forEach((v,i)=>buf.writeUInt16LE(v,[20,22,32,34][i]));buf.write('data',36);
 const upbeat=style==='bright',beat=60/(upbeat?110:80),chords=[[53,57,60,64],[55,59,62,69],[52,55,59,62],[57,60,64,67]];
 let duck=1,j=0;const spans=segments.slice().sort((a,b)=>a.start-b.start);
 for(let i=0;i<n;i++){
   const t=i/rate,k=Math.floor(t/beat),c=chords[(k>>2)%4],u=t%beat;
   while(j<spans.length&&spans[j].end<t-.12)j++;
   duck+=((j<spans.length&&spans[j].start<t+.1?.34:1)-duck)/(rate*.085);
   const tone=(m,s)=>Math.sin(6.2831853*440*Math.pow(2,(m-69)/12)*s);
   const env=s=>Math.min(1,s*40)*Math.exp(-4*s);
   const s=t%(4*beat);
   let v=(tone(c[0]-12,s)+.55*tone(c[2],s)+.4*tone(c[1],s))*Math.min(1,s*8,(4*beat-s)*5)*Math.exp(-s);
   v+=tone(c[[2,1,3,1,2,3,2,0][k%8]]+12,u)*env(u)*Math.min(1,(beat-u)*70);
   if(upbeat)v+=.6*tone(36,u)*Math.exp(-18*u);
   buf.writeInt16LE(Math.round(5600*level*duck*Math.min(1,t*3,duration-t)*v),44+i*2);
 }
 await fs.writeFile(file,buf)
}
function caption(text,w,h,width,height,fit=false){
 const chars=Array.from(text.replace(/[\\{}]/g,'').replace(/\s+/g,' ').trim());
 if(!chars.length)throw Error('请检查字幕文字');
 const area=fit?width*.92:Math.min(width*.92,Math.max(w,width*.6));
 const cap=Math.max(5,Math.floor(area/(width*.048)));
 const lines=chars.length<=cap?[chars.join('')]:[chars.slice(0,Math.ceil(chars.length/2)).join(''),chars.slice(Math.ceil(chars.length/2)).join('')];
 const size=Math.floor(Math.min(fit?width*.12:width*.061,fit?h*1.32:Math.max(h*.85,width*.044),area/Array.from(lines[0]).length*.92));
 if(size<width*.029)throw Error('字幕太长，请缩短或分两段显示');
 return {size,safe:lines.join('\\N'),lines:lines.length}
}
module.exports={music,caption}
module.exports.selected=(metadata,i)=>{
 if(i==null||i==='')return;
 const s=metadata.segments?.[i];
 if(!s?.text||!(s.end-s.start>=2.5&&s.end-s.start<=10))throw Error('请重新选择 2.5 至 10 秒的参考句');
 return s
};
function phrases(text){
 const lines=text.replace(/\r?\n+/g,'。').match(/[^。？！!?；]+[。？！!?；]?/gu)||[text];
 const out=[];
 for(let line of lines){
   while(line.length>42){
     const part=line.slice(0,40);
     let cut=Math.max(part.lastIndexOf('，'),part.lastIndexOf(','))+1;
     if(cut<12)cut=36;
     out.push(line.slice(0,cut));line=line.slice(cut);
   }
   if(line.trim())out.push(line.trim())
 }
 return out;
}
async function narrate({text,dir,run,ffmpeg,generate,measure}){
 const path=require('path'),parts=phrases(text);
 if(!parts.length||parts.length>80)throw Error('请按完整句子分批处理，每次不超过 80 段');
 const target=path.join(dir,'口播.wav'),args=['-y','-loglevel','error'],filters=[],labels=[],timing=[];
 let at=0;
 for(const [i,p] of parts.entries()){
   const sub=path.join(dir,'part-'+i);await fs.mkdir(sub,{recursive:true});
   const wav=await generate(p,sub),seconds=await measure(wav),gap=i===parts.length-1?0:.16;
   if(!Number.isFinite(seconds)||seconds<=0)throw Error('第 '+(i+1)+' 段配音为空');
   timing.push({text:p,start:at,end:at+seconds});at+=seconds+gap;
   args.push('-i',wav);
   filters.push('['+i+':a]aresample=24000,aformat=channel_layouts=mono,apad,atrim=duration='+(seconds+gap)+',asetpts=PTS-STARTPTS[a'+i+']');labels.push('[a'+i+']');
 }
 filters.push(labels.join('')+'concat=n='+parts.length+':v=0:a=1[s]');
 const r=await run(ffmpeg,[...args,'-filter_complex',filters.join(';'),'-map','[s]',target]);
 if(r.code)throw Error('分句配音合并失败');
 return {target,timing};
}
module.exports.narrate=narrate;module.exports.phrases=phrases;
