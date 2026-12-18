'use strict';
// Local integration checks. Run from a fresh extraction without a .env.local.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const os = require('node:os');
const net = require('node:net');
const crypto = require('node:crypto');
const {spawn, spawnSync} = require('node:child_process');
const {once} = require('node:events');
const root = __dirname, app = path.join(root,'apps','shotflow-4');
const py = process.argv[2] || (process.platform==='win32' ? 'python.exe' : 'python3');
const suite = path.join(root,'xingtu','离线自测');
const ext = path.join(root,'xingtu','星图跟踪扩展');
const read = file => fs.readFileSync(file,'utf8');
const node = process.execPath;
const env = {
  ...Object.fromEntries(['SystemRoot','WINDIR','SystemDrive','TEMP','TMP','TMPDIR','PATH','Path','LANG','PATHEXT','ComSpec','HOME']
    .filter(k=>process.env[k]).map(k=>[k,process.env[k]])),
  SHOTFLOW_TEST_NODE:node,PYTHONDONTWRITEBYTECODE:'1'
};
const run = (cwd,cmd,args) => {
  const r=spawnSync(cmd,args,{cwd,env,encoding:'utf8',timeout:45000,windowsHide:true});
  if(r.error)throw r.error;
  if(r.status!==0)throw Error((r.stdout||'')+(r.stderr||''));
  console.log(args.at(-1),r.stdout.trim().split(/\r?\n/).length,'行',r.stdout.trim().split(/\r?\n/)[0]);
};
async function main(){
  assert(!fs.existsSync(path.join(app,'.env.local')),'请在新解压的空白副本中测试');
  const sums=path.join(root,'SHA256SUMS.txt');
  if(fs.existsSync(sums)){
    const entries=read(sums).trim().split(/\r?\n/);
    for(const line of entries){
      const [,digest,name]=/^([a-f0-9]{64})  (.+)$/.exec(line);
      assert(path.resolve(root,name).startsWith(root+path.sep));
      assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(root,name))).digest('hex'),digest,name);
    }
    console.log('SHA256 OK',entries.length);
  }
  const manifest=JSON.parse(read(path.join(ext,'manifest.json')));
  assert.equal(manifest.version,'0.3.0');
  for(const f of [manifest.background.service_worker,manifest.action.default_popup,...manifest.content_scripts.flatMap(c=>c.js)])
    assert(fs.existsSync(path.join(ext,f)),f);
  assert.deepEqual(JSON.parse(read(path.join(app,'public','softmask-feedback.json'))),{rules:[],cases:{}});
  run(app,node,['focus-regression.cjs']);
  for(const file of fs.readdirSync(suite).filter(x=>/^test-.*[.]cjs$/.test(x)).sort())run(suite,node,[file]);
  run(app,py,['-I','-B','-X','utf8','qc-test.py']);
  const sock=net.createServer();sock.listen(0,'127.0.0.1');await once(sock,'listening');
  const port=String(sock.address().port);await new Promise(ok=>sock.close(ok));
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'sf-review-sandbox-'));
  const host='http://127.0.0.1:'+port;
  const child=spawn(node,['server.js'],{cwd:app,env:{...env,PORT:port,SHOTFLOW_DATA_ROOT:path.join(tmp,'data'),SHOTFLOW_WORKSPACES_ROOT:path.join(tmp,'spaces'),SHOTFLOW_OCR_PYTHON:py},stdio:['ignore','pipe','inherit'],windowsHide:true});
  const exited=once(child,'exit');
  try{
    await new Promise((ok,no)=>{
      const timer=setTimeout(()=>no(Error('服务启动超时')),15000);
      child.once('exit',code=>{clearTimeout(timer);no(Error('服务提前退出 '+code))});
      child.stdout.on('data',s=>{if(String(s).includes(host)){clearTimeout(timer);ok()}});
    });
    const get=(path,opts)=>fetch(host+path,{signal:AbortSignal.timeout(12000),redirect:'error',...opts});
    assert.equal((await get('/')).status,200); const html=await get('/content-review-lite.html');
    assert.equal(html.status,200);
    const body=await html.text();assert(body.includes('xt-board.js')&&body.includes('xt-repair.js'));
    const files=[...body.matchAll(/(?:href|src)="([^"#?]+\.(?:css|js)(?:\?[^"]*)?)"/g)].map(m=>m[1]);
    assert.equal(files.length,26);
    for(const name of [...files,'content-review.html','softmask-feedback.json']){
      const r=await get('/'+name);assert.equal(r.status,200,name);assert((await r.text()).length>0);
    }
    console.log('HTTP OK 预审页、26 份资源、状态页、空历史模板');
    const query=(end,text,workspace='default')=>get('/api/content-review/feedback?id=DEMO-A'+end,{
      method:'POST',headers:{Origin:host,'X-ShotFlow-Local':'review','X-ShotFlow-Workspace':workspace},body:text});
    assert.equal((await query('','')).status,400);
    const csv='成片ID,拒绝原因,审核状态\nDEMO-A,虚构检查项,需核对\nDEMO-AB,不应串单,待核对\n';
    assert.equal((await query('&file=selected',csv,'another')).status,409);
    const check=await query('&file=selected',csv);const result=await check.json();
    assert.equal(check.status,200,result.error);assert.equal(result.items.length,1);
    assert.equal(result.items[0].id,'DEMO-A');assert.equal(result.items[0].reason,'虚构检查项');
    console.log('反馈 OK 未选表拦截、商品隔离、相似编号精确命中');
  }finally{
    if(child.exitCode===null)child.kill();
    await exited;
    if(path.dirname(tmp)===path.resolve(os.tmpdir())&&path.basename(tmp).startsWith('sf-review-sandbox-'))
      fs.rmSync(tmp,{recursive:true,force:true,maxRetries:3});
  }
}
main().catch(e=>{console.error(e);process.exitCode=1});
