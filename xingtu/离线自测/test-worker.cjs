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
const media=X.empty();
const verifiedMedia=X.merge(media,{...input,durationSec:177},t0);
assert.equal(verifiedMedia.durationSec,177);
for(const durationSec of [undefined,null,0,-1,NaN,Infinity,1.2,'177']){
 assert.equal(X.merge(media,{...input,durationSec},t0+tick).durationSec,177);
 assert.equal(X.merge(X.empty(),{...input,durationSec},t0).durationSec,undefined);
}
assert.equal(X.merge(media,{...input,itemId:'',durationSec:42},t0+tick).durationSec,177);
assert.equal(X.merge(X.empty(),{...input,itemId:'',durationSec:42},t0).durationSec,undefined);
assert.throws(()=>X.merge(media,{...input,itemId:b,durationSec:42},t0+tick));assert.equal(verifiedMedia.durationSec,177);
const nextMedia=X.merge(media,{...input,itemId:b,uploadedAt:'2026-01-09 12:00:00'},t0+2*tick);
assert.equal(nextMedia.durationSec,undefined);assert.equal(verifiedMedia.durationSec,177);
assert.equal(X.merge(media,{...nextMedia,durationSec:42},t0+3*tick).durationSec,42);
console.log('通过  同版时长保留、无效输入丢弃、异号拦截、新旧版本独立');
function simulation(frame){
 let now=t0,mem={},session={},alarm,clicks=[],calls=[],state={view:'closed'},x={...input},sentTo=[],ids=1;
 const tabs={1:{id:1,url:link(a),status:'complete',active:true}};
 const area=obj=>({get:async k=>structuredClone({[k]:obj[k]}),set:async data=>Object.assign(obj,structuredClone(data)),remove:async k=>{delete obj[k]}});
 const here='chrome-extension://unit/';
 let listener;
 const chrome={storage:{local:area(mem),session:area(session)},alarms:{get:async()=>alarm,create:async(n,a)=>{alarm=a},onAlarm:{addListener(){}}},runtime:{id:'unit',getURL:q=>here+q,onInstalled:{addListener(){}},onStartup:{addListener(){}},onMessage:{addListener(fn){listener=fn}}},tabs:{
 get:async id=>tabs[id],query:async()=>[tabs[1]],create:async o=>{ids++;return tabs[ids]={id:ids,status:'complete',...o}},reload:async id=>calls.push('reload'+id),
 sendMessage:async(id,msg,address)=>{
  calls.push(msg.kind);
  if(msg.kind==='supportFrame'){
   assert.equal(id,2);assert.equal(address.frameId,0);assert.equal(msg.itemId,i);assert.equal(msg.taskId,a);
   assert.equal(msg.title,input.title);assert.equal(msg.uploadedAt,input.uploadedAt);assert.equal(msg.nonce,undefined);
   return {ok:!frame.invalid,visible:frame.visible}
  }
  if(msg.kind==='frame-chat'){
   frame.messages.push({id,msg,address});
   assert.equal(id,2);assert.equal(address.documentId,frame.child.documentId);
   assert.equal(address.frameId,undefined);assert.equal(msg.nonce,frame.nonce);assert.equal(msg.taskId,a);
   assert.ok(Object.values(session).some(v=>v?.nonce===msg.nonce));
   if(frame.reject)return {ok:false};
   if(frame.echo)return {view:'unknown',warning:msg.nonce};
   if(frame.dom)return frame.dom.receive(msg);
   if(frame.baseline!==msg.baseline)return {view:'unknown',changed:true};
   if(msg.mode==='probe'&&state.view==='bot')frame.baseline='x';
   if(['probe','collect'].includes(msg.mode))return {...state,baseline:'x'};
   if(msg.mode==='send'){
    assert.equal(state.view,'human');assert.ok(mem.xt2.rows[X.key(input)].attempt);
    assert.ok(calls.includes('reload3')||tabs[3],'independent upload verification must precede send');
    sentTo.push(msg.taskId)
   }
   clicks.push(msg.mode);return {done:true,view:state.view,baseline:'x'}
  }
  if(msg.kind==='inspect')return {...x,reason:msg.detail?x.reason:'',itemId:msg.detail?x.itemId:'',warning:msg.detail?x.warning:'',durationSec:msg.detail?x.durationSec:undefined,commercial:msg.detail?x.commercial:undefined};
  if(msg.kind==='reload'||msg.kind==='uncover')return {safe:true};
  assert.equal(msg.taskId,a);assert.equal(msg.uploadedAt,input.uploadedAt);
  if(['probe','collect'].includes(msg.mode))return {...state,baseline:'x'};
  if(msg.mode==='send'){assert.equal(state.view,'human');assert.ok(mem.xt2.rows[X.key(input)].attempt,'journal before send');sentTo.push(msg.taskId)}
  clicks.push(msg.mode);return {done:true,baseline:'x'}
 }}};
 const sandbox={URL,chrome,importScripts(){},setTimeout:f=>f(),Date:{now:()=>now}};vm.createContext(sandbox);
 if(frame){
  const origin='https://ngcc.bytedance.com';
  Object.assign(frame,{messages:[],injections:[],nonce:'e0000000-0000-4000-8000-000000000001',uuidCalls:0,baseline:'',
   top:{frameId:0,parentFrameId:-1,url:link(a),documentId:'fictional-task-doc',documentLifecycle:'active'},
   child:{frameId:9,parentFrameId:0,url:origin+'/support/demo',documentId:'fictional-chat-doc',parentDocumentId:'fictional-task-doc'}});
  sandbox.crypto={randomUUID(){frame.uuidCalls++;return frame.nonce}};
  chrome.permissions={contains:async p=>{
   assert.equal(p.origins.join(','),origin+'/*');assert.equal(p.permissions.join(','),'scripting,webNavigation');return !frame.denied
  }};
  chrome.webNavigation={getAllFrames:async o=>{
   assert.equal(o.tabId,2);return [frame.top,frame.child,...(frame.extra||[])]
  }};
  chrome.scripting={executeScript:async o=>{
   frame.injections.push(o);
   assert.equal(o.files.join(','),'xt-chat.js,xt-frame.js');assert.equal(o.target.tabId,2);
   assert.equal(o.target.documentIds.join(','),frame.child.documentId);assert.equal(o.target.allFrames,undefined);
   if(frame.afterInject)frame.afterInject();
   return [{documentId:o.target.documentIds[0]}]
  }};
 }
 vm.runInContext(file('core.js')+'\n'+file('worker.js')+'\nglobalThis.api={tick,handle}',sandbox);
 const api=sandbox.api;
 return {tabs,clicks,sentTo,calls,mem,session,run:async(view,delay=30000,reply='')=>{now+=delay;state={view,reply};await api.tick()},change:(val)=>x={...x,...val},row:()=>mem.xt2.rows[X.key(input)],register:async(grant,frameGrant=false)=>{await api.handle({op:'watch',key:X.key(input),title:input.title,grant,frameGrant});assert.equal(alarm.periodInMinutes,0.5)},op:op=>api.handle({op,key:X.key(input)}),request:(m,url)=>listener(m,{id:'unit',url,frameId:0},()=>{})}
}
async function conversation(s){
 await s.register(true);await s.run('closed');await s.run('bot');await s.run('busy');await s.run('category');await s.run('queued');
 assert.deepEqual(s.clicks,['open','transfer','transfer','category']);
}
async function frameCases(){
 const mark='xt-frame:'+X.key(input);
 for(const [grant,frameGrant] of [[false,true],[true,false]]){
  const f={visible:1},s=simulation(f);await s.register(grant,frameGrant);await s.run('closed');
  assert.equal(s.row().frameGrant,false);assert.equal(f.injections.length,0);
  assert.equal(f.messages.length,0);assert.deepEqual(s.sentTo,[]);
  assert.deepEqual(s.clicks,grant?['open']:[])
 }
 const f={visible:0},s=simulation(f);await s.register(true,true);
 await s.run('closed');assert.deepEqual(s.clicks,['open']);assert.equal(f.messages.length,0);
 f.visible=1;await s.run('bot');
 assert.deepEqual(f.messages.map(m=>m.msg.mode),['probe']);assert.deepEqual(s.clicks,['open']);
 assert.equal(s.row().frameBound,true);assert.equal(s.session[mark].nonce,f.nonce);
 await s.run('bot');await s.run('busy');await s.run('category');await s.run('queued');
 assert.deepEqual(s.clicks,['open','transfer','transfer','category']);
 await s.run('human');await s.run('human');await s.run('sent');await s.run('sent',30000,'虚构客服留言，请核对');
 assert.equal(s.row().reply,'虚构客服留言，请核对');assert.equal(s.row().phase,'reply');
 assert.equal(f.uuidCalls,1);assert.equal(f.injections.length,1);
 assert.ok(f.messages.every(({msg,address,id})=>msg.nonce===f.nonce&&id===2&&address.documentId===f.child.documentId));
 assert.deepEqual(s.sentTo,[a]);assert.equal(f.messages.filter(m=>m.msg.mode==='send').length,1);
 assert.deepEqual(f.messages.filter(m=>m.msg.mode==='transfer').map(m=>m.msg.transferCount),[0,1]);
 assert.ok(!JSON.stringify(s.mem).includes(f.nonce));assert.ok(!JSON.stringify(s.mem).includes(f.child.documentId));
 const report=JSON.stringify(await s.op('snapshot'));
 for(const v of [f.nonce,f.child.url,f.top.url,f.child.documentId,f.top.documentId,'"tab":','"auditTab":','"tabId":'])assert.ok(!report.includes(v));
 await s.op('finish');assert.equal(s.session[mark],undefined);
 console.log('通过  独立客服需双重同意，首轮只观察、单次注入、会话标识隔离、两次转人工上限和一次提审');
 const {fixture,human}=require('./test-frame.cjs'),dom=fixture();
 const realFrame={visible:1,dom},combined=simulation(realFrame);
 await combined.register(true,true);
 await combined.run('bot');assert.deepEqual(dom.messages,[]);
 await combined.run('bot');assert.deepEqual(dom.messages,['转人工']);
 assert.ok(realFrame.messages[1].msg.baseline);assert.equal(realFrame.messages[0].msg.baseline,'');
 dom.post(human);await combined.run('human');await combined.run('sent');
 assert.equal(combined.row().phase,'waiting');
 assert.equal(combined.row().fullReads,2);
 assert.deepEqual(dom.messages,['转人工','您好，请帮忙提审。任务ID：'+a]);
 dom.post('已申请复审，请稍等，以最终审核结果为准。');
 await combined.run('sent');assert.equal(combined.row().reply,undefined);
 dom.post('复审结果为审核未通过，请修改视频。');await combined.run('sent');
 assert.equal(combined.row().reply,'复审结果为审核未通过，请修改视频。');
 assert.equal(combined.row().phase,'reply');assert.equal(dom.messages.length,2);
 console.log('通过  worker 联动实际 xt-frame 与 xt-chat 脚本，模拟 DOM 验证首轮起点保持、转人工和审核回复');
 for(const change of [
  f=>f.denied=true,f=>f.invalid=true,f=>f.visible=2,f=>f.top.url=link(b),
  f=>delete f.top.documentId,f=>delete f.child.documentId,f=>f.child.parentFrameId=8,
  f=>f.child.url='https://ngcc.bytedance.com.invalid/',f=>f.child.url='http://ngcc.bytedance.com/',
  f=>f.child.documentLifecycle='cached',f=>f.extra=[{...f.child,frameId:10,documentId:'another'}]
 ]){
  const frame={visible:1},sim=simulation(frame);await sim.register(true,true);change(frame);await sim.run('bot');
  assert.equal(sim.row().phase,'manual');assert.equal(frame.injections.length,0);
  assert.equal(frame.messages.length,0);assert.deepEqual(sim.clicks,[]);assert.deepEqual(sim.sentTo,[])
 }
 for(const change of [
  f=>f.reject=true,f=>f.echo=true,f=>f.afterInject=()=>{f.child.documentId='new'},
  (f,t)=>f.afterInject=()=>{t.tabs[2].active=true}
 ]){
  const frame={visible:1},sim=simulation(frame);await sim.register(true,true);change(frame,sim);await sim.run('bot');
  assert.equal(sim.row().phase,'manual');assert.ok(!JSON.stringify(sim.mem).includes(frame.nonce));assert.deepEqual(sim.clicks,[])
 }
 console.log('通过  无权限、错误域名、文档或任务不符、重叠窗口、前台切换与握手失败均暂停');
 for(const change of [
  (f,t)=>delete t.session[mark],(f,t)=>t.session[mark].tabId=99,
  f=>f.visible=0,f=>f.denied=true,f=>f.invalid=true,f=>f.child.documentId='other-doc',
  f=>{f.top.documentId='replacement';f.child.parentDocumentId='replacement'}
 ]){
  const frame={visible:1},sim=simulation(frame);await sim.register(true,true);await sim.run('bot');await sim.run('bot');
  assert.deepEqual(sim.clicks,['transfer']);change(frame,sim);await sim.run('human');await sim.run('human',tick);
  assert.equal(sim.row().phase,'manual');assert.deepEqual(sim.sentTo,[]);assert.equal(frame.injections.length,1);
  assert.equal(sim.calls.filter(kind=>kind==='chat').length,0);assert.deepEqual(sim.clicks,['transfer'])
 }
 const revised=simulation({visible:1});await revised.register(true,true);
 await revised.run('bot');await revised.run('bot');revised.change({uploadedAt:'2026-01-09 16:00:00',itemId:b});
 await revised.run('human');assert.ok(revised.row().archived);assert.deepEqual(revised.sentTo,[]);
 const after=simulation({visible:1});await after.register(true,true);await after.run('bot');await after.run('bot');
 await after.run('human');delete after.session[mark];await after.run('human');await after.run('human',tick);
 assert.deepEqual(after.sentTo,[a]);assert.equal(after.row().phase,'manual');assert.ok(after.row().attempt);
 console.log('通过  绑定丢失、权限撤回、子文档切换、新上传或已发送后中断不回退、不重发');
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
 assert.equal(s.request({op:'snapshot'},'https://xingtu.cn'),undefined);
 console.log('通过  只读模式、模拟十分钟定时、镜策页及站点不能发起客服授权');
 const duration=simulation();duration.change({durationSec:177});await duration.register(false);
 assert.equal((await duration.op('snapshot')).records[0].durationSec,177);
 duration.change({durationSec:undefined});await duration.run('closed',tick);
 assert.equal((await duration.op('snapshot')).records[0].durationSec,177);
 assert.equal(duration.row().fullReads,2);assert.deepEqual(duration.clicks,[]);assert.deepEqual(duration.sentTo,[]);
 console.log('通过  详情时长传递至镜策只读快照、下次空读保留，复查频率和授权不变');
 const qc=simulation(),qcText='巨量千川预审\n审核未通过，客户无法用于投放 违规点：示例(违规点：1m1s 请复核。\n\n巨量千川品牌广告审核\n广告审核未通过，客户无法用于广告投放 违规点：示例';
 qc.change({commercial:qcText});await qc.register(false);
 const readQC=async()=>(await qc.op('snapshot')).records.find(r=>!r.archived);
 const first=await readQC();assert.equal(first.commercial,qcText);assert.equal(first.commercialAt,t0);
 assert.equal(first.commercialPrevious,false);assert.equal(first.reason,input.reason);assert.equal(first.status,input.status);
 qc.tabs[2].active=true;await qc.run('closed',tick);
 assert.equal((await readQC()).commercialPrevious,true);assert.equal((await readQC()).commercialAt,t0);
 qc.tabs[2].active=false;qc.change({commercial:undefined});await qc.run('closed',tick);
 assert.equal(qc.row().commercial,qcText);assert.equal(qc.row().commercialAt,t0);assert.equal(qc.row().commercialPrevious,true);
 qc.change({commercial:'巨量千川预审\n审核通过',itemId:''});await qc.run('closed',tick);
 assert.equal(qc.row().commercial,qcText);assert.equal(qc.row().commercialPrevious,true);
 qc.change({itemId:i});await qc.run('closed',tick);
 assert.equal(qc.row().commercial,'巨量千川预审\n审核通过');assert.equal(qc.row().commercialAt,t0+4*tick);
 assert.equal(qc.row().commercialPrevious,false);assert.equal(qc.row().status,'rejected');assert.equal(qc.row().reason,input.reason);
 qc.change({uploadedAt:'2026-01-09 11:11:11',itemId:b,commercial:undefined});await qc.run('closed',tick);
 assert.equal((await readQC()).commercial,undefined);assert.ok(qc.row().archived);assert.equal(qc.row().commercial,'巨量千川预审\n审核通过');
 assert.deepEqual(qc.clicks,[]);assert.deepEqual(qc.sentTo,[]);
 console.log('通过  千川来源时间、读取失败保留并标历史、同版更新不影响星图状态、新版隔离，全程只读');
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
 const manualWarning=loss.row().warning,priorComplete=loss.row().lastComplete,readTab=loss.tabs[loss.row().auditTab];
 assert.match(manualWarning,/人工查看/);assert.equal(loss.row().fullReads,2,'首次读取和发送前独立核对各计一次');
 const wait=tick-90000,earlierClicks=[...loss.clicks];
 readTab.active=true;
 await loss.run('closed',wait-1);assert.equal(loss.row().failed,0);
 await loss.run('closed',1);
 assert.equal(loss.row().failed,1);assert.equal(loss.row().lastComplete,priorComplete);
 assert.match(loss.row().warning,/只读页在前台/);assert.ok(loss.row().warning.includes(manualWarning));
 const failedWarning=loss.row().warning;
 await loss.run('closed',tick);
 assert.equal(loss.row().warning,failedWarning);assert.equal(loss.row().failed,2);assert.equal(loss.row().fullReads,2);
 readTab.active=false;
 await loss.run('closed',tick);
 assert.equal(loss.row().fullReads,3);assert.equal(loss.row().lastComplete,priorComplete+3*tick);
 assert.equal(loss.row().warning,manualWarning);assert.equal(loss.row().failed,0);
 assert.equal(loss.row().history.at(-1).label,'第 3 次完整读取审核原文。');
 const complete=loss.row().lastComplete;
 for(const delta of [{warning:'未展开全部原文'},{warning:'',reason:''},{itemId:'',reason:input.reason}]){
  loss.change(delta);await loss.run('closed',tick);
  assert.equal(loss.row().fullReads,3);assert.equal(loss.row().lastComplete,complete);
  assert.ok(loss.row().warning.includes(manualWarning));
 }
 loss.change(input);await loss.run('closed',tick);
 assert.equal(loss.row().fullReads,4);assert.equal(loss.row().lastComplete,complete+4*tick);
 assert.equal(loss.row().warning,manualWarning);assert.equal(loss.row().phase,'manual');assert.equal(loss.row().auto,false);
 assert.deepEqual(loss.clicks,earlierClicks);assert.deepEqual(loss.sentTo,[a]);assert.equal(loss.mem.xt2.lock,X.key(input));
 console.log('通过  客服转人工后只读页完整计数、部分读取不计、前台失败恢复只清旧读页警告、人工接手保留');
 const legacy=simulation();await conversation(legacy);await legacy.run('human');await legacy.run('human',90000);
 legacy.row().warning='专用标签未读取到新状态，请检查登录、页面加载或插件权限。';
 await legacy.run('closed',tick);assert.doesNotMatch(legacy.row().warning,/未读取到新状态/);
 const safety='同一上传时间出现不同视频 ID，需人工核对。';
 legacy.row().warning=safety+' 只读页在前台，请切回镜策。';
 await legacy.run('closed',tick);assert.equal(legacy.row().warning,safety);
 const lastReads=legacy.row().fullReads;
 legacy.change({itemId:b});await legacy.run('closed',tick);
 assert.equal(legacy.row().fullReads,lastReads);assert.equal(legacy.row().itemId,i);
 const next={...input,uploadedAt:'2026-01-09 12:30:00',itemId:b};
 legacy.change(next);await legacy.run('closed',tick);
 assert.equal(legacy.row().fullReads,lastReads);assert.equal(legacy.row().archived,true);
 const latest=legacy.mem.xt2.rows[X.key(next)];
 assert.equal(latest.fullReads,1);assert.equal(latest.lastComplete,latest.checked);
 assert.equal(latest.auto,false);assert.deepEqual(legacy.sentTo,[a]);
 console.log('通过  旧版读取警告恢复、身份安全提示保留、同秒不同视频不计数、新版单独计数');
 const timeout=simulation();await conversation(timeout);await timeout.run('human');await timeout.run('sent');await timeout.run('sent',15*60000);assert.ok(timeout.row().warning.includes('15'));await timeout.run('sent',4*60000);assert.equal(timeout.row().phase,'manual');assert.equal(timeout.sentTo.length,1);
 const stopped=simulation();await conversation(stopped);await stopped.op('finish');await stopped.run('human');assert.deepEqual(stopped.sentTo,[]);
 console.log('通过  发送前新版替换、已转通过、无回显、15 分钟无结论、超时不重发、停止跟踪');
 await frameCases();
})().catch(e=>{console.error(e);process.exitCode=1});
