'use strict';
(()=>{
 const at=id=>['https://xingtu.cn','https://www.xingtu.cn'].includes(location.origin)&&location.pathname.replace(/\/$/,'')==='/sup/creator/submission/detail/'+id&&new URLSearchParams(location.search).getAll('task_id').every(x=>x===id);
 const visible=n=>{
  if(!n?.isConnected||!n.getClientRects().length)return false;
  for(let p=n;p;p=p.parentElement){
   const style=getComputedStyle(p);
   if(p.hidden||style.display==='none'||style.visibility==='hidden'||style.opacity==='0')return false;
  }
  return true
 };
 const editing=()=>[...document.querySelectorAll('input:not([type=hidden]),textarea,[contenteditable=true],[role=textbox]')].some(n=>
   visible(n)&&(n===document.activeElement||String(n.value??n.innerText??'').trim().length>0));
 const overlay=()=>[...document.querySelectorAll('dialog[open],[role=dialog],[aria-modal=true]')].some(visible);
 const busy=()=>editing()||overlay();
 function chatVisible(){
   if([...document.querySelectorAll('iframe,[role=log],textarea,[contenteditable=true]')].some(n=>{
    if(!visible(n))return false;
    const b=n.getBoundingClientRect();return b.width>2&&b.height>2
   }))return true;
   return /在线客服|正在排队|已接入人工|结束会话/.test(document.body.innerText||'');
 }
 chrome.runtime.onMessage.addListener((m,s,respond)=>{
  if(s.id!==chrome.runtime.id||s.url&&s.url.startsWith('http')||!m||!at(m.taskId))return;
  (async()=>{
   const id=m.taskId;
   if(m.kind==='reload'||m.kind==='uncover'){
    if(!document.hidden||editing()||chatVisible())return {safe:false};
    if(m.kind==='uncover'){
     const c=await XTChat.step({mode:'probe',taskId:id});
     return {safe:c.view==='closed'&&at(id)&&document.hidden&&!editing()&&!chatVisible()}
    }
    if(overlay())return {safe:false};
    // Read-only refresh uses the same task identity checks as review extraction.
    // Never require the chat widget or interact with it just to check a review.
    const row=await XTPage.inspect({taskId:id,openReason:false});
    return {safe:at(id)&&row.taskId===id&&!!row.uploadedAt&&!row.warning&&document.hidden&&!busy()&&!chatVisible()}
   }
   if(m.kind==='inspect'){
     if(m.detail&&busy())return {taskId:id,status:'unknown',warning:'请先关闭弹层或完成输入。'};
     return XTPage.inspect({taskId:id,openReason:!!m.detail})
   }
   if(m.kind==='chat'){
     const data=await XTPage.inspect({taskId:id,openReason:false});
     if(!at(id)||data.taskId!==id||data.uploadedAt!==m.uploadedAt||data.title!==m.title||!m.itemId||data.status!=='rejected'||(data.itemId&&m.itemId&&data.itemId!==m.itemId))return {view:'unknown',warning:'任务或视频状态变化，请核对后重新登记。',changed:true};
     if(!['collect','probe'].includes(m.mode)&&!document.hidden)return {view:'unknown',warning:'专用页需留在后台。'};
     return XTChat.step(m)
   }
   throw Error()
  })().then(respond,()=>respond({warning:'本页尚未就绪或结构已变化。',view:'unknown',status:'unknown'}));
  return true
 });
})();
