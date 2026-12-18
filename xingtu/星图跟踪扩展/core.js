'use strict';
const XT=(()=>{
const minute=60000, valid=id=>typeof id==='string'&&/^[1-9]\d{9,19}$/.test(id);
const key=r=>r.taskId+'@'+r.uploadedAt;
function fromURL(raw){
 try{
  const u=new URL(raw),id=u.pathname.match(/^\/sup\/creator\/submission\/detail\/([1-9]\d{9,19})\/?$/)?.[1];
  if(['https://xingtu.cn','https://www.xingtu.cn'].includes(u.origin)&&valid(id)&&u.searchParams.getAll('task_id').every(x=>x===id))return id;
 }catch{}
 return ''
}
function cleanURL(raw){
 const u=new URL(raw),id=fromURL(raw);if(!id)throw Error('请打开星图任务详情页。');
 const a=new URL('/sup/creator/submission/detail/'+id,u.origin);a.searchParams.set('task_id',id);
 for(const k of ['match_spu_id','match_spu_type','front_source']){
  const v=u.searchParams.get(k);if(v&&/^(?:\d{1,20}|pc_task_list)$/.test(v))a.searchParams.set(k,v)
 }
 return a.href
}
function verified(x,id){
 return !!x&&valid(id)&&x.taskId===id&&typeof x.uploadedAt==='string'&&/^20\d\d-\d\d-\d\d \d\d:\d\d:\d\d$/.test(x.uploadedAt)&&['approved','rejected','pending'].includes(x.status)&&(!x.itemId||valid(x.itemId))
}
const shape=x=>({taskId:x.taskId,uploadedAt:x.uploadedAt,itemId:x.itemId||'',title:String(x.title||'').slice(0,150),summary:String(x.summary||'').slice(0,160),reason:String(x.reason||'').slice(0,6100),status:x.status});
function note(r,label,at){
 r.history||=[];if(r.history.at(-1)?.label!==label)r.history.push({at,label});r.history=r.history.slice(-50)
}
const empty=()=>({rows:{},latest:{},pending:{},lock:''});
function safe(r){
 const {tab,url,baseline,auditTab,...view}=r;
 if(view.commercial&&view.failed>0)view.commercialPrevious=true;
 return view
}
const talk=['opening','transfer','category','queue','awaitEcho','waiting','collecting'];
function pause(r,why,at){r.phase='manual';r.warning=why;r.auto=false;note(r,why,at);return r}
function merge(s,x,now){
 const k=key(x);let r=s.rows[k],old=s.rows[s.latest[x.taskId]];
 if(!verified(x,x.taskId))throw Error('无法识别最新视频，请确认上传时间和状态。');
 if(old&&old.uploadedAt>x.uploadedAt)throw Error('页面缺少已登记的最新一条，保持原记录。');
 if(old&&old!==r){
  old.active=false;old.auto=false;old.archived=true;
  note(old,'检测到更新上传，旧版停止跟踪。',now);
  if(s.lock===key(old))s.lock=''
 }
 if(!r){
  r=s.rows[k]={...shape(x),active:true,auto:false,phase:'watch',created:now,history:[],transferCount:0};
  s.latest[r.taskId]=k;
  note(r,'发现新上传，等待单独确认客服权限。',now)
 }
 if(r.itemId&&x.itemId&&r.itemId!==x.itemId)throw Error('同一上传时间出现不同视频 ID，需人工核对。');
 if(r.title&&x.title&&r.title!==x.title&&(!r.itemId||!x.itemId))throw Error('同一上传时间的标题发生变化，请核对视频。');
 const prev=r.status,prevReason=r.reason;
 if(x.status==='rejected'&&r.status==='rejected'&&r.itemId&&prevReason&&!r.warning&&(!x.reason||x.warning)){
   r.previousComplete={itemId:r.itemId,reason:prevReason,at:r.checked}
 }
 if(x.status!=='rejected'||(x.itemId&&x.reason&&!x.warning))delete r.previousComplete;
 Object.assign(r,shape(x),{title:x.title||r.title,itemId:x.itemId||r.itemId,reason:x.status==='rejected'?x.reason||'':'',checked:now,due:now+10*minute,warning:x.warning||'',failed:0});
 // Optional detail metadata belongs to this verified upload only. Do not use
 // a remembered item ID to accept fields from an unidentified fresh read.
 if(valid(x.itemId)&&Number.isSafeInteger(x.durationSec)&&x.durationSec>0)r.durationSec=x.durationSec;
 if(valid(x.itemId)&&typeof x.commercial==='string'&&x.commercial.trim()&&x.commercial.length<=6000){
   r.commercial=x.commercial.trim();r.commercialAt=now;r.commercialPrevious=false;
 }else if(r.commercial)r.commercialPrevious=true;
 if(prevReason&&prevReason!==r.reason)note(r,'上一条审核原文\n'+prevReason,now);
 note(r,({pending:'审核中',approved:'页面显示通过',rejected:'页面显示未通过'})[r.status],now);
 if(!r.registered||prev!==r.status||r.phase==='watch'||r.phase==='rejected'){
   r.phase=r.status==='approved'?'approved':r.status==='pending'?'watch':'rejected'
 }
 if(r.status==='approved'){r.auto=false;r.active=false}
 if(r.status==='rejected'&&!r.reason)r.warning=r.warning||'未读到完整原因，请查看星图详情。';
 if(r.status!=='rejected'&&s.lock===k)s.lock='';
 r.registered=true;
 return r
}
function grant(s,r,at){
 if(!r||r.archived||s.latest[r.taskId]!==key(r)||r.status==='approved'||r.attempt||r.opened||r.transferCount)throw Error('已操作过或版本已变更，不能重复提审。');
 r.auto=true;r.consentAt=at;r.active=true;r.phase=r.status==='pending'?'watch':'rejected';note(r,'已确认仅本次上传允许转人工并发送一次提审。',at)
}
function begin(s,r,now){
 if(s.lock&&s.lock!==key(r))return false;
 if(!r.active||!r.auto||!r.consentAt||r.opened||r.attempt||r.archived||s.latest[r.taskId]!==key(r)||r.status!=='rejected'||r.phase!=='rejected'||r.warning||!r.itemId||!r.reason||now-r.checked>10*minute)return false;
 const reused=Object.values(s.rows).some(x=>x!==r&&x.itemId===r.itemId&&(x.attempt||x.opened));
 if(reused){pause(r,'相同视频 ID 已有客服记录，请人工核对。',now);return false}
 s.lock=key(r);r.phase='opening';r.opened=now;note(r,'准备联系人工客服。',now);return true
}
// Journal a potentially irreversible action before dispatch. Never replay an uncertain send.
function advance(s,r,ob,now){
 if(!r.active||!r.auto||r.archived||s.latest[r.taskId]!==key(r)||s.lock!==key(r)||r.status!=='rejected'||!talk.includes(r.phase))return '';
 const halt=msg=>{pause(r,msg,now);return ''};
 if(ob.changed)return halt('客服页对应版本已变化，请核对。');
 if(r.sentAt){
  if(ob.view!=='sent')return halt(ob.warning||'客服回显不再可见，请核对聊天记录。');
  if(ob.reply){
   r.reply=String(ob.reply).slice(0,2000);r.replyAt=now;r.phase='reply';r.auto=false;r.warning='收到客服留言，请核对最终结论。';note(r,'收到客服候选回复。',now);return ''
  }
  if(now-r.sentAt>=18*minute)return halt('尚未取得明确客服结论，请打开对话框核对。未重发。');
  r.phase='waiting';r.warning=now-r.sentAt>=15*minute?'已等待 15 分钟，请留意人工回复。':'';return ''
 }
 if(r.attempt){
   if(ob.view==='sent'){r.phase='waiting';r.sentAt=now;r.warning='';note(r,'已看到本次提审请求回显，等待回复。',now);return ''}
   if(now-r.attempt>minute)return halt('提审发送结果不明，请人工查看对话，已阻止重复发送。');
   return ''
 }
 if(now-r.opened>17*minute)return halt('排队时间较长，请手动查看客服。');
 const act=(mode,phase)=>{r.phase=phase;r.touched=now;r.warning='';r.unknown=0;return mode};
 if(ob.view==='sent')return halt('已有同号提审消息，未重复发送。');
 if(ob.view==='closed'&&!r.openAction){r.openAction=now;return act('open','opening')}
 if(ob.view==='bot'&&!r.transferCount&&ob.baseline){
  r.baseline=ob.baseline;r.transferCount=1;return act('transfer','transfer')
 }
 if(ob.view==='busy'&&r.transferCount===1&&r.baseline&&now-r.touched>=15000){r.transferCount=2;return act('transfer','transfer')}
 if(ob.view==='category'&&r.transferCount&&r.baseline&&!r.categoryAt){r.categoryAt=now;return act('category','category')}
 if(ob.view==='queued'&&r.transferCount&&r.baseline){r.phase='queue';r.unknown=0;note(r,'客服排队中。',now);return ''}
 if(ob.view==='human'&&r.transferCount&&r.baseline&&ob.baseline===r.baseline){
   r.attempt=now;note(r,'人工已接入，已锁定本次发送。',now);return act('send','awaitEcho')
 }
 if((r.unknown=(r.unknown||0)+1)>=3)return halt(ob.warning||'无法确认客服当前环节，请在星图查看。');
 return ''
}
return {minute,valid,key,verified,fromURL,cleanURL,safe,empty,merge,grant,note,begin,advance,pause,talk}
})();
if(typeof module!=='undefined')module.exports=XT;
