const fs=require('fs'),path=require('path'),cp=require('child_process'),crypto=require('crypto'),net=require('net');
process.chdir(__dirname);
const log=s=>fs.appendFileSync('install.log',new Date().toISOString()+' '+s+'\n');
const status=s=>fs.writeFileSync('progress.txt','\ufeff'+s);
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const checksum=async f=>{const h=crypto.createHash('sha256');for await(const b of fs.createReadStream(f))h.update(b);return h.digest('hex')};
async function main(){
 const locks=require('./lock.json'),records=[];
 for(const l of locks){
  status('正在核验 '+l.name);const local=await checksum(l.name);
  if(local!==l.sha256)throw Error('SHA256 mismatch '+l.name);
  records.push({...l,local});
 }
 const files=fs.readdirSync('cpu',{recursive:true}).filter(f=>/\.(exe|dll)$/i.test(f));
 const exe=files.find(f=>path.basename(f)==='llama-server.exe');if(!exe)throw Error('missing llama-server.exe');
 for(const file of files){const f=path.join('cpu',file);const expected=require('./cpu-lock.json').find(x=>x.name==='cpu/'+file);if(!expected||expected.local!==await checksum(f))throw Error('changed '+f);records.push(expected)}
 const manifest='components.json',contents=JSON.stringify(records,null,2);
 if(fs.existsSync(manifest)&&fs.readFileSync(manifest,'utf8')!==contents)throw Error('本机组件已更改');
 fs.writeFileSync(manifest,contents);
 const bin=path.resolve('cpu',exe);
 const probe=cp.spawnSync(bin,['--version'],{windowsHide:true,timeout:20000,encoding:'utf8'});
 if(probe.status!==0)throw Error('CPU runtime check failed '+probe.status);
 log('CPU check OK '+(probe.stderr+probe.stdout).slice(0,160));
 await new Promise((ok,no)=>{const s=net.createServer();s.once('error',no);s.listen(18089,'127.0.0.1',()=>s.close(ok))});
 status('正在加载本地模型');
 const proc=cp.spawn(bin,['-m',locks[0].name,'--host','127.0.0.1','--port','18089','--alias','shotflow-local','-c','4096','-np','1','-ngl','0','--no-webui','--offline'],{windowsHide:true,stdio:'ignore',env:{...process.env,HF_HUB_OFFLINE:'1'}});
 fs.writeFileSync('server.pid',String(proc.pid));
 proc.on('exit',code=>{status('模型服务已停止 '+code);log('server exit '+code)});
 let ready=false;
 for(let i=0;i<180&&proc.exitCode===null;i++){
  await pause(1000);
  try{const res=await fetch('http://127.0.0.1:18089/health',{signal:AbortSignal.timeout(1500),redirect:'error'});if(res.ok){ready=true;break}}catch{}
 }
 if(!ready){proc.kill();throw Error('server not ready')}
 status('本地模型已启动，正在运行虚构样例');
 if(!fs.existsSync('results.json')||process.argv.includes('--test'))await require('./test.cjs')();
 status('本机模型已启动。实测结果见 results.txt，请核对每项结果。');
}
main().catch(e=>{log(e.message);status('启动或实测未完成，请查看 install.log。'+e.message);process.exitCode=1})