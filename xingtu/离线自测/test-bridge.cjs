'use strict';
// Synthetic URLs and in-memory extension messages only.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const dir=fs.existsSync(path.join(__dirname,'bridge.js'))?__dirname:path.join(__dirname,'../星图跟踪扩展');
const file=n=>fs.readFileSync(path.join(dir,n),'utf8');
const manifest=JSON.parse(file('manifest.json'));
const urls=[3260,3263].map(port=>'http://127.0.0.1:'+port+'/content-review-lite.html');
const blocked=['http://localhost:3260/content-review-lite.html','https://127.0.0.1:3263/content-review-lite.html',
 'http://127.0.0.1:3261/content-review-lite.html','http://127.0.0.1:3263/','http://user@127.0.0.1:3260/content-review-lite.html',
 'http://127.0.0.1:3260/content-review.html','http://127.0.0.1:3263/other?redirect='+urls[1],
 ...urls.flatMap(u=>[u+'.bak',u+'/sub',u+'-other',u+'%3Fx'])];
const inject=manifest.content_scripts.filter(c=>c.js.includes('bridge.js'));
assert.equal(inject.length,1);
assert.deepEqual(inject[0].matches.sort(),urls.flatMap(u=>[u,u+'?*']).sort());
assert.ok(!inject[0].all_frames&&!inject[0].match_about_blank);
assert.ok(!manifest.host_permissions.some(s=>s.includes('127.0.0.1')));
console.log('通过  仅两端口预审页和查询参数，未增加全站访问');
function bridge(address,child=false){
 const sent=[],posts=[],queue=[],location=new URL(address);
 const window={postMessage:(data,target)=>posts.push({data,target}),addEventListener:(n,fn)=>window[n]=fn};
 window.top=child?{}:window;
 const chrome={storage:{onChanged:{addListener:f=>window.changed=f}},runtime:{sendMessage:async m=>{
   sent.push(m.op);window.during?.();return {ok:true,time:1,records:[{title:'虚构记录'}]}
 }}};
 vm.runInNewContext(file('bridge.js'),{location,window,chrome,setTimeout:f=>queue.push(f)},{timeout:1000});
 return {window,location,sent,posts,flush:async()=>{while(queue.length)await queue.shift()()}};
}
function worker(){
 let listen;
 const addListener=()=>{},here='chrome-extension://test/';
 const chrome={storage:{local:{get:async()=>({})}},alarms:{onAlarm:{addListener}},runtime:{
  id:'test',getURL:n=>here+n,onInstalled:{addListener},onStartup:{addListener},onMessage:{addListener:f=>listen=f}}};
 vm.runInNewContext(file('core.js')+'\n'+file('worker.js'),{chrome,URL,importScripts(){}},{timeout:1000});
 return (url,op='snapshot',extra={})=>new Promise(resolve=>{
  const accepted=listen({op},{id:'test',frameId:0,url,origin:new URL(url).origin,...extra},resolve);
  if(accepted!==true)resolve(null);
 });
}
(async()=>{
 const send=worker();
 for(const url of urls){
  for(const suffix of ['','?workspace=demo&product=sample','#xt-board','?fromTask=demo#xt-board']){
   const b=bridge(url+suffix);await b.flush();
   assert.deepEqual(b.sent,['snapshot']);assert.equal(b.posts.length,1);assert.equal(b.posts[0].target,new URL(url).origin);
   assert.equal(b.posts[0].data.type,'shotflow.xt.data.v2');assert.equal(b.posts[0].data.records[0].title,'虚构记录');
   assert.equal((await send(url+suffix))?.ok,true);
  }
  for(const op of ['watch','preview','stop','check','focus','finish'])assert.equal(await send(url,op),null);
  for(const ctx of [{frameId:1},{id:'other'},{origin:'null'},{origin:'http://localhost:3260'}])assert.equal(await send(url,'snapshot',ctx),null);
  const child=bridge(url,true);await child.flush();assert.deepEqual(child.sent,[]);
 }
 console.log('通过  3260 与 3263 都能接收快照，仅顶层、同源和只读命令有效');
 for(const url of blocked){
  const b=bridge(url);await b.flush();assert.deepEqual(b.sent,[]);assert.deepEqual(b.posts,[]);
  assert.equal(await send(url),null,url);
 }
 console.log('通过  异端口、相似路径、内嵌凭据及其他来源均无法读快照');
 for(const url of urls){
  const b=bridge(url);await b.flush();
  const e={origin:b.location.origin,source:b.window,data:{type:'shotflow.xt.read.v2'}};
  b.window.message({...e,origin:'https://invalid.example'});b.window.message({...e,source:{}});
  b.window.message({...e,data:{type:'watch'}});b.window.changed({xt2:{}},'session');await b.flush();
  assert.equal(b.sent.length,1);b.window.message(e);b.window.changed({xt2:{}},'local');await b.flush();
  assert.equal(b.sent.length,2);b.window.message(e);b.location.pathname='/other';await b.flush();assert.equal(b.sent.length,2);
  const moved=bridge(url);moved.window.during=()=>moved.location.pathname='/other';await moved.flush();
  assert.equal(moved.sent.length,1);assert.deepEqual(moved.posts,[]);
 }
 console.log('通过  仅响应当前窗口，页面在请求前后切换路径均停止回填');
})().catch(e=>{console.error(e);process.exitCode=1});
