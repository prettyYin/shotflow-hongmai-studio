const fs=require('fs'),cp=require('child_process'),crypto=require('crypto'),path=require('path');
process.chdir(__dirname);
const locks=require('./lock.json'),size=f=>fs.existsSync(f)?fs.statSync(f).size:0;
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const digest=async f=>{const h=crypto.createHash('sha256');for await(const b of fs.createReadStream(f))h.update(b);return h.digest('hex')};
function log(s){fs.appendFileSync('install.log',new Date().toISOString()+' '+s+'\n')}
async function main(){
const queue=[],plan=[];
for(const l of [...locks].reverse()){
 const f=l.name;if(fs.existsSync(f)){if(await digest(f)!==l.sha256)throw Error('hash '+f);continue}
 const head=f+'.part', parts=[head],step=32*1024*1024;
 for(let i=size(head);i<l.size;i+=step){
   const end=Math.min(l.size,i+step)-1,file=f+'.block-'+i;
   parts.push(file);queue.push({file,i,end,l});
 }
 plan.push({l,parts});
}
function progress(){const n=plan.reduce((a,p)=>a+p.parts.reduce((s,f)=>s+size(f),0),0);fs.writeFileSync('progress.txt','\ufeff下载进度 '+Math.round(n/1e6)+' / '+Math.round(plan.reduce((a,p)=>a+p.l.size,0)/1e6)+' MB  '+new Date().toLocaleString())}
const timer=setInterval(progress,15000);
async function worker(k){
 while(queue.length){
  const {file,i,end,l}=queue.shift();
  for(let n=0;size(file)!==end-i+1;n++){
   if(n>=40||size(file)>end-i+1)throw Error('range '+file);
   const offset=i+size(file);
   const code=await new Promise(resolve=>{
    const c=cp.spawn(path.join(process.env.SystemRoot,'System32','curl.exe'),['-fsSL','--proto','=https','--connect-timeout','20','--max-time','600','--speed-time','60','--speed-limit','2048','--range',offset+'-'+end,'--max-filesize',String(end-offset+1),'-o',file+'.tmp',l.urls[(n+k)%l.urls.length]],{windowsHide:true,stdio:'ignore'});
    c.on('close',resolve);
   });
   if(size(file+'.tmp')>0&&size(file+'.tmp')<=end-offset+1&&[0,18,28,56,92].includes(code))fs.appendFileSync(file,fs.readFileSync(file+'.tmp'));
   if(fs.existsSync(file+'.tmp'))fs.unlinkSync(file+'.tmp');
   if(code)await delay(5000);
  }
 }
}
await Promise.all(Array.from({length:8},(_,k)=>worker(k)));clearInterval(timer);progress();
for(const {l,parts} of plan){
 const out=l.name+'.assembling';fs.writeFileSync(out,'');
 for(const f of parts)for await(const b of fs.createReadStream(f))fs.appendFileSync(out,b);
 if(size(out)!==l.size||await digest(out)!==l.sha256)throw Error('hash '+l.name);
 fs.renameSync(out,l.name);log('SHA256 OK '+l.name)
}
cp.execFileSync('powershell.exe',['-NoProfile','-Command',"Expand-Archive -LiteralPath .\\llama.zip -DestinationPath .\\cpu -Force"],{windowsHide:true});
log('extracted');require('./offline.cjs')
}
main().catch(e=>{log(e.message);process.exit(1)})
