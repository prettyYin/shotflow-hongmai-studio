'use strict';
const $=id=>document.getElementById(id),el=(tag,text)=>{const x=document.createElement(tag);x.textContent=text;return x};
let preview;
async function cmd(op,data={}){
 const r=await chrome.runtime.sendMessage({op,...data});if(!r?.ok)throw Error(r?.msg||'请重新打开插件。');return r
}
function show(e){$('msg').textContent=e.message||String(e)}
function act(b,fn){b.onclick=async()=>{b.disabled=true;try{await fn()}catch(e){show(e)}finally{b.disabled=false}}}
// Browser permission is independent of a video's consent. This panel never
// sends a runtime command, chooses a task or changes either consent checkbox.
const access={permissions:['scripting','webNavigation'],origins:['https://ngcc.bytedance.com/*']};
let checking=0,requesting=false;
async function verifyAccess(){
 const check=++checking;
 let enabled;
 try{enabled=await chrome.permissions.contains(access)}catch{}
 if(check!==checking)return false;
 $('accessState').textContent=enabled===true?'已开启':enabled===false?'未开启':'未能核验';
 $('accessState').dataset.on=String(enabled===true);
 $('requestAccess').hidden=enabled===true;
 $('requestAccess').disabled=requesting||enabled!==false;
 $('accessMsg').textContent=enabled===undefined?'无法读取权限，请检查扩展设置后重新核验。':'';
 return enabled===true
}
async function requestAccess(){
 if(requesting)return false;
 requesting=true;
 $('requestAccess').disabled=true;
 $('verifyAccess').disabled=true;
 let granted=false;
 try{granted=await chrome.permissions.request(access)}catch{}
 requesting=false;
 $('verifyAccess').disabled=false;
 const confirmed=await verifyAccess();
 if(!confirmed&&!$('accessMsg').textContent)$('accessMsg').textContent='权限未开启，请核对浏览器提示或联系 IT。';
 return granted&&confirmed
}
$('requestAccess').onclick=requestAccess;
$('verifyAccess').onclick=verifyAccess;
const permissionsChanged=()=>{if(!requesting)verifyAccess()};
chrome.permissions.onAdded.addListener(permissionsChanged);
chrome.permissions.onRemoved.addListener(permissionsChanged);
verifyAccess();
const labels={manual:'需核对',rejected:'未通过',watch:'审核中',opening:'打开客服',transfer:'转人工',category:'选择审核问题',queue:'排队中',awaitEcho:'核对回显',waiting:'等待回复',reply:'有客服留言',approved:'通过',closed:'跟踪结束'};
async function list(){
 const {records,locked}=await cmd('snapshot');$('jobs').replaceChildren();
 const rows=records.filter(x=>!x.archived&&(x.active||XT.key(x)===locked));$('count').textContent=rows.length+' 条';
 if(!rows.length)$('jobs').append(el('p','去星图打开一个任务详情，点本插件登记。'));
 rows.sort((a,b)=>Number(XT.key(b)===locked)-Number(XT.key(a)===locked));
 for(const r of rows){
  const k=XT.key(r),box=el('section','');
  box.append(el('strong',(labels[r.phase]||'需核对')+' · '+(r.title||'未命名')),el('small','任务 '+r.taskId+' · '+r.uploadedAt));
  if(r.warning||r.reply)box.append(el('div',r.warning||r.reply));
  if(r.commercial)box.append(el('small',r.commercialPrevious?'千川 · 本轮未核实，保留历史':'千川 · 已读到商业审核意见'));
  if(r.phase==='manual'&&r.opened){
    box.append(el('small','请检查原会话，已发送或不确定时不要重发。点镜策任务标题 → 补录客服回复。'));
  }
  if(locked&&locked!==k&&r.auto)box.append(el('small','等待上一场会话结束。'));
  const button=(title,op)=>{const b=el('button',title);act(b,async()=>{
    if(op==='finish'&&!confirm('请确认已核对客服消息并结束这次跟踪。不会替你结束平台会话。'))return;
    await cmd(op,{key:k});await list()
  });box.append(b)};
  button('查看专用页','focus');if(!r.opened||r.sentAt||r.phase==='manual')button('下轮立即查','check');
  if(r.opened)button('结束跟踪','finish');else button('暂停','stop');$('jobs').append(box)
 }
}
$('grant').onchange=()=>{
 $('frameOpt').hidden=!$('grant').checked;
 if(!$('grant').checked)$('frameGrant').checked=false;
 $('start').textContent=$('grant').checked?'确认本版授权并开启':'开始只读跟踪'
};
act($('show'),()=>chrome.tabs.create({url:'http://127.0.0.1:3260/content-review-lite.html#xt-board'}));
act($('show3263'),()=>chrome.tabs.create({url:'http://127.0.0.1:3263/content-review-lite.html#xt-board'}));
act($('start'),async()=>{
 if(!preview)return;
 const grant=$('grant').checked,frameGrant=grant&&$('frameGrant').checked;
 if(frameGrant&&!await requestAccess()){
   throw Error('独立客服权限未授予，本次未启动。可取消勾选后只读跟踪。');
 }
 $('msg').textContent='正在核对最新视频，首次读取可能需要几秒。';
 const r=await cmd('watch',{key:XT.key(preview),title:preview.title,itemId:preview.itemId,grant,frameGrant});
 $('form').hidden=true;$('msg').textContent=r.msg;await list()
});
(async()=>{
 try{
  preview=(await cmd('preview')).row;
  $('tip').textContent=preview.title||'当前最新上传';
  $('who').textContent='任务 '+preview.taskId+' · '+preview.uploadedAt+' · '+(preview.summary||preview.status);
  $('ask').textContent='“您好，请帮忙提审。任务ID：'+preview.taskId+'”';
  $('form').hidden=preview.status==='approved';
  if($('form').hidden)$('tip').textContent+=' · 已通过'
 }catch(e){$('tip').textContent=e.message}
 await list()
})().catch(show);
chrome.storage.onChanged.addListener(()=>list().catch(show));
