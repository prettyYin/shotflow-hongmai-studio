'use strict';
importScripts('core.js');
const {key,minute,note}=XT;
chrome.storage.local.setAccessLevel?.({accessLevel:'TRUSTED_CONTEXTS'}).catch(()=>{});
const nap=n=>new Promise(ok=>setTimeout(ok,n));
const get=async()=> (await chrome.storage.local.get('xt2')).xt2||XT.empty();
const put=s=>chrome.storage.local.set({xt2:s});
const thread=fn=>{const task=thread.tail.then(fn,fn);thread.tail=task.catch(()=>{});return task};
thread.tail=Promise.resolve();
const wake=async()=>{if(!(await chrome.alarms.get('xt-v2')))await chrome.alarms.create('xt-v2',{periodInMinutes:0.5})};
chrome.runtime.onInstalled.addListener(wake);
chrome.runtime.onStartup.addListener(wake);
async function page(tab,id){
 const x=await chrome.tabs.get(tab);
 if(XT.fromURL(x.url)!==id||x.pendingUrl&&XT.fromURL(x.pendingUrl)!==id||x.incognito)throw Error('任务标签页已变化或登录失效。');
 return x
}
async function call(tab,id,data){
 const t=await page(tab,id);
 if(t.active&&data.kind==='chat'&&!['probe','collect'].includes(data.mode))throw Error('专用页已切到前台，停止操作。');
 const m=await chrome.tabs.sendMessage(tab,{...data,taskId:id},{frameId:0});
 if(!m)throw Error('页面未就绪，请刷新星图详情。');return m
}
const read=(tab,id,detail)=>call(tab,id,{kind:'inspect',detail});
async function ready(tab,id){
 let prior='';
 for(let i=0;i<22;i++){
  await nap(500);
  const t=await chrome.tabs.get(tab);
  if(t.status==='complete'&&XT.fromURL(t.url)===id){
   try{
    const x=await read(tab,id,false);
    if(XT.verified(x,id)&&!x.warning){
      const mark=JSON.stringify([x.uploadedAt,x.title,x.itemId,x.status,x.summary]);
      if(prior===mark)return x;
      prior=mark;continue
    }
   }catch{}
  }
  prior=''
 }
 throw Error('专用标签未读取到新状态，请检查登录、页面加载或插件权限。')
}
async function owned(r){
 const id=(await chrome.storage.session.get('work'+r.taskId))['work'+r.taskId];
 if(!id||id!==r.tab)throw Error('专用标签已关闭或浏览器重启，请到当前星图详情重新跟踪。');
 return page(id,r.taskId)
}
async function createTab(r){
 const t=await chrome.tabs.create({url:r.url,active:false});
 r.tab=t.id;await chrome.storage.session.set({['work'+r.taskId]:t.id});
 return ready(t.id,r.taskId)
}
function recordComplete(target,x){
 // Count only this verified detail, never a previous item ID kept by merge().
 if(!x.warning&&x.itemId&&x.reason&&x.status==='rejected'){
   target.lastComplete=target.checked;
   target.fullReads=(target.fullReads||0)+1;
   note(target,'第 '+target.fullReads+' 次完整读取审核原文。',target.checked)
 }
}
async function check(s,r,first){
 const id=r.taskId;
 let x;
 if(first)x=await createTab(r);
 else{
  const t=await owned(r);
  if(t.active||!(await call(t.id,id,{kind:'reload'})).safe)throw Error('专用页正在使用或有对话，请回到镜策，稍后再查。');
  await chrome.tabs.reload(t.id,{bypassCache:false});x=await ready(t.id,id)
 }
 if(x.status==='rejected'){
   const detail=await read(r.tab,id,true);
   if(!XT.verified(detail,id)||x.uploadedAt!==detail.uploadedAt||detail.status!==x.status)throw Error('读取原因时版本变化，请核对最新视频。');
   x=detail
 }
 const target=XT.merge(s,x,Date.now());target.tab=r.tab;target.url=r.url;
 recordComplete(target,x);
 if(x.blockChat&&x.status==='rejected'&&!x.warning){
   // The sole extension-created detail page may still show the reason drawer.
   const t=await owned(target);
   if(t.active)throw Error('请关闭专用页的审核详情，回到镜策后再查。');
   const state=await call(t.id,id,{kind:'uncover'});
   if(!state.safe)throw Error('请人工关闭详情抽屉。');
   await chrome.tabs.reload(t.id);const y=await ready(t.id,id);
   if(y.uploadedAt!==target.uploadedAt||y.status!=='rejected')throw Error('重新读取时状态变化，请人工核对。')
 }
 if(target!==r)target.warning=target.warning||'发现新上传，旧版已归档。需为新版重新确认客服权限。';
 await put(s);return target
}
function snapshot(s){
 return {ok:true,time:Date.now(),records:Object.values(s.rows).map(XT.safe),locked:s.lock}
}
const frameOrigin='https://ngcc.bytedance.com';
const frameKey=r=>'xt-frame:'+key(r);
function frameCheck(ok){
 if(!ok)throw Error('独立客服页状态无法核对，已暂停，请人工查看。')
}
async function supportDocument(tabId,r){
 const allowed=await chrome.permissions.contains({permissions:['scripting','webNavigation'],origins:[frameOrigin+'/*']});
 frameCheck(allowed);
 const frames=await chrome.webNavigation.getAllFrames({tabId});
 const tops=frames.filter(f=>f.frameId===0),children=frames.filter(f=>{
   try{
    const url=new URL(f.url);
    return url.protocol==='https:'&&url.origin===frameOrigin&&!url.username&&!url.password
   }catch{return false}
 });
 const top=tops[0],child=children[0];
 frameCheck(tops.length===1&&XT.fromURL(top.url)===r.taskId&&children.length===1);
 frameCheck(child.parentFrameId===0&&child.frameId>0&&child.documentId!==top.documentId);
 for(const f of [top,child])frameCheck(typeof f.documentId==='string'&&f.documentId&&!f.errorOccurred&&(!f.documentLifecycle||f.documentLifecycle==='active'));
 frameCheck(!child.parentDocumentId||child.parentDocumentId===top.documentId);
 return {parent:top.documentId,documentId:child.documentId}
}
async function supportRoute(s,r,tabId,msg){
 const {mode,transferCount,previous,baseline}=msg;
 frameCheck(r.frameGrant===true&&r.auto&&r.consentAt&&r.active&&!r.archived&&r.itemId&&s.latest[r.taskId]===key(r)&&s.lock===key(r));
 async function visible(){
  const t=await owned(r);
  frameCheck(!t.active&&t.id===tabId&&!t.pendingUrl);
  const x=await call(tabId,r.taskId,{kind:'supportFrame',uploadedAt:r.uploadedAt,itemId:r.itemId,title:r.title});
  frameCheck(x.ok===true&&(x.visible===0||x.visible===1));
  return x.visible
 }
 const mark=frameKey(r);
 let binding=(await chrome.storage.session.get(mark))[mark];
 frameCheck(!!binding===!!r.frameBound);
 if(!(await visible())){
  frameCheck(!binding);
  return call(tabId,r.taskId,msg)
 }
 const doc=await supportDocument(tabId,r),first=!binding;
 if(first){
  // A new frame can only join before any conversation action and via a probe.
  frameCheck(mode==='probe'&&!r.transferCount&&!r.attempt&&!r.sentAt&&!r.baseline);
  binding={...doc,tabId,itemId:r.itemId,opened:r.opened,nonce:crypto.randomUUID()};
  // Journal the binding before injection. An interrupted bind can only pause.
  r.frameBound=true;await put(s);
  await chrome.storage.session.set({[mark]:binding});
  const result=await chrome.scripting.executeScript({target:{tabId,documentIds:[doc.documentId]},files:['xt-chat.js','xt-frame.js']});
  frameCheck(result.length===1&&result[0].documentId===doc.documentId);
  frameCheck(await visible()===1);
  const confirmed=await supportDocument(tabId,r);
  frameCheck(confirmed.parent===doc.parent&&confirmed.documentId===doc.documentId)
 }
 frameCheck(binding.nonce&&binding.opened===r.opened&&binding.tabId===tabId&&binding.itemId===r.itemId&&
  binding.parent===doc.parent&&binding.documentId===doc.documentId);
 const finalTab=await owned(r);
 frameCheck(!finalTab.active&&!finalTab.pendingUrl&&finalTab.id===tabId);
 const reply=await chrome.tabs.sendMessage(tabId,{kind:'frame-chat',taskId:r.taskId,mode,baseline:baseline||binding.firstBaseline||'',previous,transferCount,nonce:binding.nonce},{documentId:doc.documentId});
 frameCheck(reply&&reply.ok!==false&&!reply.changed&&typeof reply.view==='string'&&!JSON.stringify(reply).includes(binding.nonce));
 if(first){
  // The adapter remembers a bot baseline from this handshake. Echo it on the
  // next observation, without asking the state machine for an action yet.
  if(reply.view==='bot'&&reply.baseline){
   binding.firstBaseline=reply.baseline;
   await chrome.storage.session.set({[mark]:binding})
  }
  return {firstFrameProbe:true}
 }
 return reply
}
async function proceed(s,r){
 if(!XT.talk.includes(r.phase))return;
 const at=Date.now(),k=key(r);
 if(!r.active||r.archived||s.lock!==k||!r.auto||!r.consentAt)return;
 if(!r.attempt&&at-r.opened>17*minute){XT.pause(r,'等待过久，请核对客服会话。',at);await put(s);return}
 const tab=await owned(r);
 if(tab.active&&!r.attempt){if(at-r.opened>17*minute)XT.pause(r,'专用页有人操作，稍后请手动核对。',at);else r.warning='请切回镜策，让专用标签留在后台。';await put(s);return}
 if(r.warning==='请切回镜策，让专用标签留在后台。')r.warning='';
 const instruct=(mode,count=r.transferCount)=>{
  const msg={kind:'chat',mode,uploadedAt:r.uploadedAt,itemId:r.itemId,title:r.title,baseline:r.baseline||'',phase:r.phase,transferCount:count,previous:r.reply||''};
  return r.frameGrant===true||r.frameBound?supportRoute(s,r,tab.id,msg):call(tab.id,r.taskId,msg)
 };
 const ob=await instruct(r.sentAt?'collect':'probe');
 if(ob.firstFrameProbe)return;
 if(ob.view==='human'&&!r.attempt){
   // Recheck the latest upload in a separate tab before committing the one message.
   const item=r.itemId,version=r.uploadedAt;
   await audit(s,r);
   if(s.lock!==k||r.archived||!r.auto||r.phase==='reply')return;
   if(!r.reason||r.status!=='rejected'||r.itemId!==item||!r.freshId||r.uploadedAt!==version||r.warning){
    XT.pause(r,'发送前核对最新上传未通过，未发送。',Date.now());await put(s);return
   }
  }
 const action=XT.advance(s,r,ob,Date.now());await put(s);
 if(!action){if(r.phase==='reply'){r.due=0;await put(s)}return}
 const result=await instruct(action,action==='transfer'?r.transferCount-1:r.transferCount);
 if(!result.done)XT.pause(r,result.warning||'动作未完成，请查看客服窗口。',Date.now());
 else note(r,({open:'打开客服。',transfer:'已尝试转人工。',category:'选择审核问题。',send:'已触发提审发送，等候消息回显。'})[action],Date.now());
 await put(s)
}
// Older rows stored a failed read directly in warning. Clear only known read
// failures, never a safety or human handover instruction, on a later success.
const readFailures=new Set([
 '专用标签未读取到新状态，请检查登录、页面加载或插件权限。',
 '只读页在前台，请切回镜策。',
 '页面未就绪，请刷新星图详情。',
 '未能读取星图详情，请检查页面是否已加载、已登录并刷新一次。'
]);
function retainedWarning(r){
 let text=r.warning||'';
 if(!r.attempt&&XT.talk.includes(r.phase))return text; // preserve every pre-send check
 // Legacy summaries could join multiple warnings separated by a space.
 for(const issue of [...readFailures,r.auditReadWarning]){
  if(issue)text=(' '+text+' ').split(' '+issue+' ').join(' ').trim()
 }
 return text
}
function auditWarning(r,issue,keep){
 if(issue)r.auditReadWarning=issue;else delete r.auditReadWarning;
 r.warning=[keep,issue].filter(Boolean).join(' ').slice(0,220)
}
// While support is active, check the task in an independent read-only tab.
async function audit(s,r){
 const saved={lock:s.lock,phase:r.phase,active:r.active,auto:r.auto,warning:retainedWarning(r)};
 const mark='audit'+r.taskId;
 const id=(await chrome.storage.session.get(mark))[mark];
 let exists=false;
 if(id&&r.auditTab===id)try{const tab=await page(id,r.taskId);if(tab.active)throw Error('只读页在前台，请切回镜策。');exists=true}catch(e){if(e.message?.includes('只读页在前台'))throw e}
 if(!exists){
  const tab=await chrome.tabs.create({url:r.url,active:false});r.auditTab=tab.id;
  await chrome.storage.session.set({[mark]:tab.id});await put(s)
 }else{
  if(!(await call(id,r.taskId,{kind:'uncover'})).safe)throw Error('只读页有客服会话，请人工核对。');
  await chrome.tabs.reload(id)
 }
 let x=await ready(r.auditTab,r.taskId);
 if(x.status==='rejected'){
  const detail=await read(r.auditTab,r.taskId,true);
  if(!XT.verified(detail,r.taskId)||x.uploadedAt!==detail.uploadedAt||detail.status!==x.status)throw Error('复查版本有变化，请核对。');
  x=detail
 }
 const newer=XT.merge(s,x,Date.now());newer.freshId=!!x.itemId;
 recordComplete(newer,x);
 if(newer!==r){
  newer.tab=r.auditTab;newer.url=r.url;
  await chrome.storage.session.set({['work'+r.taskId]:r.auditTab});
  newer.warning='新上传已登记，请重新核对是否授权。'
 }else if(saved.lock===key(r)){
  // Never interpret the page as a support reply or automatically close the chat.
  r.phase=saved.phase;r.active=saved.active;r.auto=saved.auto;s.lock=saved.lock;
  auditWarning(r,r.warning,saved.warning);
  if(x.status==='pending'){r.auto=false;r.phase='manual';r.warning='视频状态已变化，已暂停客服动作。'}
  if(x.status==='approved'){r.auto=false;r.phase='reply';r.warning='复查页面显示通过，请核对后结束跟踪。'}
 }else if(r.status==='rejected'&&r.phase==='manual')auditWarning(r,r.warning,saved.warning);
 r.reviewedAt=Date.now();await put(s)
}
async function tick(){
 const s=await get(),active=Object.values(s.rows).filter(x=>x.active&&!x.archived);
 const current=s.rows[s.lock];
 if(current&&XT.talk.includes(current.phase)){
  try{await proceed(s,current)}catch{XT.pause(current,'客服页面不可用，已暂停发送，请人工查看。',Date.now());await put(s)}
 }
 // Only one support conversation at a time. Continue other read-only page checks.
 const todo=active.filter(x=>x.active&&(!x.opened||x.sentAt||!XT.talk.includes(x.phase))&&x.due<=Date.now()).sort((a,b)=>a.due-b.due)[0];
 if(todo){
  try{if(todo.opened)await audit(s,todo);else await check(s,todo,false)}
  catch(e){
   const r=s.rows[s.latest[todo.taskId]]||todo;r.failed=(r.failed||0)+1;
   const issue=localError(e);
   if(r.opened){
    const keep=retainedWarning(r);
    if(readFailures.has(issue))auditWarning(r,issue,keep);
    else auditWarning(r,'',keep.includes(issue)?keep:[issue,keep].filter(Boolean).join(' '));
   }else r.warning=issue;
   r.due=Date.now()+10*minute;if(r.failed>=3&&!r.opened){r.active=false;r.auto=false;r.warning+=' 已暂停，需重新跟踪。'}
   note(r,r.warning,Date.now());await put(s)
  }
 }
 if(!s.lock){
  for(const r of Object.values(s.rows).sort((a,b)=>(a.consentAt||0)-(b.consentAt||0))){
   if(XT.begin(s,r,Date.now())){
    await put(s);
    try{await proceed(s,r)}catch{XT.pause(r,'打开客服失败，请人工检查专用标签。',Date.now());await put(s)}
    break
   }
  }
 }
}
const localError=e=>/^[\u4e00-\u9fff]/.test(e?.message||'')?e.message:'未能读取星图详情，请检查页面是否已加载、已登录并刷新一次。';
async function preview(){
 const [t]=await chrome.tabs.query({active:true,currentWindow:true});
 const id=XT.fromURL(t?.url);if(!id||t.incognito)throw Error('请在已登录的星图任务详情页点插件。');
 let x;try{x=await read(t.id,id,false)}catch{throw Error('请刷新星图任务详情页，再点插件。')}
 if(!XT.verified(x,id))throw Error(x?.warning||'请先在星图刷新已上传的任务详情。');
 return {tab:t.id,url:XT.cleanURL(t.url),row:XT.safe(x)}
}
async function handle(m){
 const s=await get();
 if(m.op==='preview')return {ok:true,...await preview()};
 if(m.op==='snapshot')return snapshot(s);
 if(m.op==='watch'){
  const {url,row:x}=await preview(),k=key(x);
  if(k!==m.key||x.title!==m.title||m.itemId&&x.itemId!==m.itemId||x.status==='approved'||s.rows[k]?.archived)throw Error('任务版本已变更或已通过，未开启。');
  const old=s.rows[s.latest[x.taskId]];
  if(old&&s.lock===key(old))throw Error('已有客服会话，请先核对并结束跟踪。');
  const r=XT.merge(s,x,Date.now());r.active=true;r.url=url;
  if(m.grant===true)XT.grant(s,r,Date.now());else r.auto=false;
  r.frameGrant=m.grant===true&&m.frameGrant===true;
  if(r.opened){r.phase='manual';r.due=0;await put(s);await wake();return {ok:true,msg:'本版只读复查，已有客服记录，不再发送。'}}
  await put(s);await wake();
  try{
   let reuse=false;try{reuse=!!(await owned(r))}catch{}
   const updated=await check(s,r,!reuse);
   if(updated!==r)throw Error('专用页出现了不同版本，请核对。')
  }catch(e){
   const target=s.rows[s.latest[x.taskId]];target.warning=localError(e);target.due=Date.now()+10*minute;
   await put(s);return {ok:true,msg:'已登记。'+target.warning}
  }
  return {ok:true,msg:r.warning||'跟踪已开启。请保留星图专用标签。'}
 }
 const r=s.rows[m.key];if(!r||r.archived)throw Error('请选择当前版本。');
 if(m.op==='stop'){
  r.active=false;r.auto=false;r.warning='已手动暂停。';if(s.lock===key(r))s.lock='';
  if(r.opened)r.phase='manual';note(r,'操作人暂停跟踪。',Date.now())
 }else if(m.op==='finish'){
  if(!r.opened)throw Error('没有本次客服记录。');
  r.active=false;r.auto=false;r.phase='closed';r.warning='本次客服跟踪已结束，请在镜策确认结果。';
  if(s.lock===key(r))s.lock='';note(r,r.warning,Date.now())
 }else if(m.op==='check'){
  if(!r.active||r.opened&&XT.talk.includes(r.phase)&&!r.sentAt)throw Error('当前任务已暂停或在客服阶段。');r.due=0
 }else if(m.op==='focus'){
  const t=await owned(r);await chrome.tabs.update(t.id,{active:true});return {ok:true}
 }else throw Error('操作不支持。');
 await put(s);
 if(r.frameBound&&(m.op==='stop'||m.op==='finish'))await chrome.storage.session.remove(frameKey(r));
 return {ok:true}
}
chrome.runtime.onMessage.addListener((m,sender,respond)=>{
 if(sender.id!==chrome.runtime.id||!m)return;
 let u;try{u=new URL(sender.url)}catch{return}
 const panelOrigins=['http://127.0.0.1:3260','http://127.0.0.1:3263','http://127.0.0.1:3250','http://localhost:3250','https://shotflow.chandleryin.cn'];
 const tabOrigin=(()=>{try{return sender.tab?.url?new URL(sender.tab.url).origin:''}catch{return ''}})();
 const panel=(sender.frameId===0||tabOrigin===u.origin)&&panelOrigins.includes(u.origin)&&
  (u.protocol==='http:'||u.protocol==='https:')&&u.pathname==='/content-review-lite.html'&&!u.username&&!u.password&&
  (sender.origin===undefined||sender.origin===u.origin);
 const popup=sender.url===chrome.runtime.getURL('popup.html');
 if(!popup&&!(panel&&m.op==='snapshot'))return;
 thread(()=>handle(m)).then(respond,e=>respond({ok:false,msg:localError(e)}));return true
});
chrome.alarms.onAlarm.addListener(a=>{if(a.name==='xt-v2')thread(tick).catch(()=>{})});
