'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),p=require('node:path');
const X=require('../星图跟踪扩展/core.js');const file=n=>fs.readFileSync(p.join(__dirname,'../星图跟踪扩展',n),'utf8');
const a='9911111111111111111',i='9922222222222222222',b='9933333333333333333';
const link=id=>'https://xingtu.cn/sup/creator/submission/detail/'+id+'?task_id='+id;
const input={taskId:a,itemId:i,title:'虚构·刷头',status:'rejected',uploadedAt:'2026-01-09 10:21:45',reason:'画面对比，请修改',summary:'审核未通过'};
const tick=600000;
const t0=Date.UTC(2026,0,9,3);
assert.equal(X.fromURL(link(a)),a);assert.equal(X.fromURL(link(a)+'&task_id='+b),'');
assert.equal(X.fromURL(link(a).replace('.cn/','.cn.example/')),'');
assert.equal(X.fromURL(link(a).replace('https','http')),'');
assert.equal(X.cleanURL(link(a)+'&debug=1'),link(a));
const store=X.empty();let r=X.merge(store,input,t0);
assert.equal(X.begin(store,r,t0),false);
X.grant(store,r,t0);assert.equal(X.begin(store,r,t0),true);
assert.equal(X.advance(store,r,{view:'human'},t0),'');
const tt={...input,taskId:b,itemId:'9944444444444444444'};const other=X.merge(store,tt,t0);X.grant(store,other,t0);assert.equal(X.begin(store,other,t0),false);
const newer=X.merge(store,{...input,uploadedAt:'2026-01-09 10:30:00',itemId:b},t0+tick);
assert.ok(!newer.auto&&r.archived&&!r.active&&!r.auto);assert.throws(()=>X.grant(store,r,t0));
assert.throws(()=>X.merge(store,input,t0+tick));
assert.equal(X.begin(store,newer,t0+tick),false);
assert.throws(()=>X.merge(store,{...newer,itemId:i},t0+tick));
X.merge(store,{...newer,status:'approved',reason:''},t0+tick);assert.equal(newer.reason,'');assert.ok(newer.history.some(x=>x.label.includes('画面对比')));
console.log('通过  任务网址、旧版归档、同秒异 ID、旧授权隔离、并发客服锁、通过后原文归档');
function simulation(){
 let now=t0,mem={},session={},alarm,clicks=[],calls=[],state={view:'closed'},x={...input},sentTo=[],ids=1;
 const tabs={1:{id:1,url:link(a),status:'complete',active:true}};
 const area=obj=>({get:async k=>structuredClone({[k]:obj[k]}),set:async data=>Object.assign(obj,structuredClone(data))});
 const here='chrome-extension://unit/';
 let listener;
 const chrome={storage:{local:area(mem),session:area(session)},alarms:{get:async()=>alarm,create:async(n,a)=>{alarm=a},onAlarm:{addListener(){}}},runtime:{id:'unit',getURL:q=>here+q,onInstalled:{addListener(){}},onStartup:{addListener(){}},onMessage:{addListener(fn){listener=fn}}},tabs:{
 get:async id=>tabs[id],query:async()=>[tabs[1]],create:async o=>{ids++;return tabs[ids]={id:ids,status:'complete',...o}},reload:async id=>calls.push('reload'+id),
 sendMessage:async(id,msg)=>{
  calls.push(msg.kind);
  if(msg.kind==='inspect')return {...x,reason:msg.detail?x.reason:'',itemId:msg.detail?x.itemId:'',warning:msg.detail?x.warning:''};
  if(msg.kind==='reload'||msg.kind==='uncover')return {safe:true};
  assert.equal(msg.taskId,a);assert.equal(msg.uploadedAt,input.uploadedAt);
  if(['probe','collect'].includes(msg.mode))return {...state,baseline:'x'};
  if(msg.mode==='send'){assert.equal(state.view,'human');assert.ok(mem.xt2.rows[X.key(input)].attempt,'journal before send');sentTo.push(msg.taskId)}
  clicks.push(msg.mode);return {done:true,baseline:'x'}
 }}};
 const sandbox={URL,chrome,importScripts(){},setTimeout:f=>f(),Date:{now:()=>now}};vm.createContext(sandbox);
 vm.runInContext(file('core.js')+'\n'+file('worker.js')+'\nglobalThis.api={tick,handle}',sandbox);
 const api=sandbox.api;
 return {tabs,clicks,sentTo,calls,mem,run:async(view,delay=30000,reply='')=>{now+=delay;state={view,reply};await api.tick()},change:(val)=>x={...x,...val},row:()=>mem.xt2.rows[X.key(input)],register:async grant=>{await api.handle({op:'watch',key:X.key(input),title:input.title,grant});assert.equal(alarm.periodInMinutes,0.5)},op:op=>api.handle({op,key:X.key(input)}),request:(m,url)=>listener(m,{id:'unit',url,frameId:0},()=>{})}
}
async function conversation(s){
 await s.register(true);await s.run('closed');await s.run('bot');await s.run('busy');await s.run('category');await s.run('queued');
 assert.deepEqual(s.clicks,['open','transfer','transfer','category']);
}
(async()=>{
 // Exercise the actual content script with an inactive, already verified task.
 let receive,probeCount=0,panels=[],inputs=[],fakeId=a;
 const doc={hidden:true,activeElement:null,body:{innerText:'任务详情'},querySelectorAll:selector=>selector.startsWith('dialog')?panels:selector.startsWith('input')?inputs:[]};
 const elem={isConnected:true,getClientRects:()=>[{}],value:'',hidden:false};
 const reader={document:doc,location:new URL(link(a)),URLSearchParams,getComputedStyle:n=>({opacity:n.opacity||'1'}),chrome:{runtime:{id:'mock',onMessage:{addListener(fn){receive=fn}}}},
  XTPage:{inspect:async()=>({...input,taskId:fakeId})},XTChat:{step:async()=>{probeCount++;return {view:'unknown'}}}};
 vm.runInNewContext(file('reader.js'),reader);
 const reloadAllowed=async()=> (await new Promise(res=>receive({kind:'reload',taskId:a},{id:'mock'},res))).safe;
 assert.equal(await reloadAllowed(),true);assert.equal(probeCount,0);
 panels=[elem];assert.equal(await reloadAllowed(),false);panels=[{...elem,opacity:'0'}];
 assert.equal(await reloadAllowed(),true);panels=[];
 inputs=[{...elem,value:'示例草稿'}];assert.equal(await reloadAllowed(),false);inputs=[];
 doc.hidden=false;assert.equal(await reloadAllowed(),false);doc.hidden=true;
 doc.body.innerText='在线客服';assert.equal(await reloadAllowed(),false);doc.body.innerText='任务详情';
 fakeId=b;assert.equal(await reloadAllowed(),false);assert.equal(probeCount,0);
 console.log('通过  后台只读复查独立于客服，前台、草稿、活动弹窗、客服和身份不符均不刷新');
 const s=simulation();await s.register(false);await s.run('closed',tick-1);
 assert.deepEqual(s.clicks,[]);assert.ok(!s.calls.includes('reload2'));await s.run('closed',1);assert.ok(s.calls.includes('reload2'));assert.deepEqual(s.clicks,[]);
 assert.equal(s.request({op:'watch'},'http://127.0.0.1:3260/content-review-lite.html'),undefined);
 for(const port of [3260,3263]){
   const panel='http://127.0.0.1:'+port+'/content-review-lite.html';
   assert.equal(s.request({op:'snapshot'},panel+'?workspace=default'),true);
   assert.equal(s.request({op:'watch'},panel),undefined);
   assert.equal(s.request({op:'snapshot'},panel+'.other'),undefined);
 }
 assert.equal(s.request({op:'snapshot'},'http://127.0.0.1:3261/content-review-lite.html'),undefined);
 assert.equal(s.request({op:'snapshot'},'https://xingtu.cn'),undefined);
 console.log('通过  只读模式、模拟十分钟定时、镜策页及站点不能发起客服授权');
 const monitor=simulation();await monitor.register(false);
 const initial=monitor.row().checked;
 monitor.change({reason:'补充审核意见一'});
 for(let round=1;round<=3;round++){
   const prior=monitor.row().checked;
   await monitor.run('closed',tick-1);
   assert.equal(monitor.row().checked,prior);
   await monitor.run('closed',1);
   assert.equal(monitor.row().checked,initial+round*tick);
   assert.equal(monitor.row().lastComplete,monitor.row().checked);assert.equal(monitor.row().fullReads,round+1);
   assert.equal(monitor.row().due,initial+(round+1)*tick);
   assert.equal(monitor.row().reason,'补充审核意见一');
   assert.equal(monitor.calls.filter(op=>op==='reload2').length,round);
   assert.equal(Object.keys(monitor.mem.xt2.rows).length,1);
   assert.deepEqual(monitor.sentTo,[]);assert.deepEqual(monitor.clicks,[]);
 }
 monitor.tabs[2].active=true;
 await monitor.run('closed',tick);
 assert.equal(monitor.row().checked,initial+3*tick);
 assert.ok(monitor.row().warning);
 monitor.tabs[2].active=false;
 await monitor.run('closed',tick);
 assert.equal(monitor.row().checked,initial+5*tick);
 assert.equal(monitor.row().warning,'');assert.deepEqual(monitor.clicks,[]);
 monitor.change({status:'approved',reason:''});
 await monitor.run('closed',tick);
 assert.equal(monitor.row().status,'approved');assert.ok(!monitor.row().active);
 const ended=monitor.calls.length;await monitor.run('closed',tick);
 assert.equal(monitor.calls.length,ended);assert.deepEqual(monitor.sentTo,[]);
 console.log('通过  模拟连续三轮自然复查、同版仅一条、前台保护、恢复、转通过后停止，全程零客服操作');
 const partial=simulation();await partial.register(false);const before=partial.row().lastComplete;
 partial.change({reason:'',warning:'尚未就绪'});await partial.run('closed',tick);
 assert.equal(partial.row().lastComplete,before);assert.equal(partial.row().fullReads,1);
 assert.equal(partial.row().previousComplete.reason,input.reason);assert.equal(partial.row().reason,'');
 partial.change({reason:'更新后的说明',warning:''});await partial.run('closed',tick);
 assert.equal(partial.row().previousComplete,undefined);assert.equal(partial.row().fullReads,2);
 assert.deepEqual(partial.clicks,[]);
 console.log('通过  本轮缺原文只展示同版历史参考，完整次数不增加，恢复后重新计数');
 const live=simulation();await conversation(live);
 await live.run('human');assert.deepEqual(live.sentTo,[a]);await live.run('human');assert.deepEqual(live.sentTo,[a]);
 await live.run('sent');assert.equal(live.row().phase,'waiting');await live.run('sent',5*60000);assert.equal(live.row().reply,undefined);
 live.change({reason:'新的审核建议'});await live.run('sent',5*60000,'虚构回复，请修改画面');
 assert.equal(live.row().reply,'虚构回复，请修改画面');assert.equal(live.row().reason,'新的审核建议');assert.equal(live.row().phase,'reply');
 assert.equal(live.calls.filter(x=>x==='reload2').length,0);
 await live.op('finish');await assert.rejects(()=>live.register(true));assert.deepEqual(live.sentTo,[a]);
 console.log('通过  转人工、高峰重试、选择审核问题、排队、接入、发送前二次核对、单次发出、客服留言和详情复查');
 const confused=simulation();await conversation(confused);confused.change({uploadedAt:'2026-01-09 11:00:33',itemId:b});await confused.run('human');
 assert.deepEqual(confused.sentTo,[]);assert.equal(confused.row().archived,true);
 const changed=simulation();await conversation(changed);changed.change({status:'approved',reason:''});await changed.run('human');assert.deepEqual(changed.sentTo,[]);
 const loss=simulation();await conversation(loss);await loss.run('human');await loss.run('human',90000);assert.equal(loss.row().phase,'manual');assert.deepEqual(loss.sentTo,[a]);
 const timeout=simulation();await conversation(timeout);await timeout.run('human');await timeout.run('sent');await timeout.run('sent',15*60000);assert.ok(timeout.row().warning.includes('15'));await timeout.run('sent',4*60000);assert.equal(timeout.row().phase,'manual');assert.equal(timeout.sentTo.length,1);
 const stopped=simulation();await conversation(stopped);await stopped.op('finish');await stopped.run('human');assert.deepEqual(stopped.sentTo,[]);
 console.log('通过  发送前新版替换、已转通过、无回显、15 分钟无结论、超时不重发、停止跟踪');
})().catch(e=>{console.error(e);process.exitCode=1});
