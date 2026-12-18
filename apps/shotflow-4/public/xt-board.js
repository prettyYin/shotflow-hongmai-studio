(()=>{
'use strict';
const desk=document.querySelector('main > .desk');if(!desk||document.getElementById('xt-board'))return;
const node=(tag,c='',value='')=>{const a=document.createElement(tag);a.className=c;a.textContent=value;return a};
const div=(c,...nodes)=>{const n=node('div',c);n.append(...nodes);return n};
const button=(title,fn,cls='')=>{const b=node('button',cls,title);b.type='button';b.onclick=fn;return b};
const small=v=>node('small','',v),label=t=>node('strong','',t);
const date=n=>n?new Date(n).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}):'尚未读取';
const clock=n=>new Date(n).toLocaleTimeString('zh-CN',{hourCycle:'h23',hour:'2-digit',minute:'2-digit',second:'2-digit'});
function timing(r){
 if(r.manual||r.demo)return (r.manual?'手工登记 ':'上次查看 ')+date(r.checked);
 const last=r.checked?'上次读取 '+date(r.checked):'等待首次读取';
 if(!live)return last+' · 插件已断开';
 if(!r.active||r.archived||!r.due)return last;
 return last+' · '+(Date.now()>r.due+60000?'复查延迟，请检查后台页':'预计 '+clock(r.due)+' 复查');
}
const page=node('section','xt'),bar=div('xt-row'),inside=div('xt-body'),link=div('xt-link'),dialog=node('dialog','xt xt-modal');
page.id='xt-board';page.append(bar,inside);desk.before(page,link);document.body.append(dialog);
const oldAnchor=document.querySelector('main header a[href="#feedbackPanel"]');
if(oldAnchor){oldAnchor.textContent='千川历史';oldAnchor.title='原千川登记和反馈'}
const oldJump=document.querySelector('main header a[href*="content-review-lite.html"]');
if(oldJump?.onclick)oldJump.onclick=null;
let live=false,plugin=[],demo=false,expanded=location.hash==='#xt-board',filter='',keyword='',pos=0;
const storage='shotflow.xt.local.v2',id=r=>r.taskId+'@'+r.uploadedAt;
let saved={records:{},edits:{}},error='',raw='';
function load(){try{raw=localStorage.getItem(storage)||'';if(raw)saved=JSON.parse(raw);if(!saved.records||!saved.edits)throw Error()}catch{error='本机台账读取异常，已停止写入。';saved={records:{},edits:{}}}}
load();
function save(change){
 if(error)throw Error(error);
 if((localStorage.getItem(storage)||'')!==raw)throw Error('台账已更新，请刷新再试。');
 const n=structuredClone(saved);change(n);const text=JSON.stringify(n);localStorage.setItem(storage,text);saved=n;raw=text;draw()
}
const samples=[
 ['眼下遮瑕 · 上妆演示','rejected','reply','第 12 秒的前后效果对比，请调整展示。','示例回复，复核维持原结果，请修改对比镜头。','需修复'],
 ['刷头展示 · 近景','rejected','waiting','请核对字幕中的效果承诺。','',''],
 ['日常底妆 · 口播','pending','watch','','',''],
 ['柔光粉底 · 试色','approved','approved','','','']
].map(([title,status,phase,reason,reply,result],i)=>({title,taskId:'900000000000000010'+i,itemId:'910000000000000010'+i,uploadedAt:'2026-01-08 10:3'+i+':12',checked:Date.parse('2026-01-08T11:00:00+08:00'),phase,status,reason,reply,result,active:true,demo:true}));
const phases={opening:'打开客服',transfer:'转人工',category:'选择审核问题',queue:'排队中',awaitEcho:'核对回显',waiting:'等客服回复',manual:'需核对',reply:'有新留言',closed:'会话跟踪已结束'};
// Local observations from the operator. Do not modify plugin state or send messages.
function contactLog(r){
 if(!r.itemId||!r.uploadedAt||!r.taskId)return [];
 const entries=saved.contacts?.[id(r)];
 return Array.isArray(entries)?entries.filter(e=>e&&e.itemId===r.itemId&&typeof e.text==='string'):[];
}
function contactText(r){
 return (r.contacts||[]).map(e=>date(e.at)+' · '+(e.final?'复审回复':'处理中')+' · 人工补录\n'+e.text).join('\n\n');
}
const latestContact=r=>r.contacts?.at(-1);
function pendingContact(r){
 const contact=latestContact(r);
 // The saved snapshot already includes any reply from the previous round.
 return contact&&!contact.final&&contact.at!==r.confirmedContact&&r.status==='rejected'&&contact.state===signature(r);
}
function stage(r){
 if(r.archived)return '历史';
 if(pendingContact(r))return '等客服';
 if(latestContact(r)&&latestContact(r).at!==r.confirmedContact)return '待核对';
 if(r.oldResult)return '待核对';
 if(r.result==='已通过'||r.status==='approved'&&!r.reply&&!r.warning&&r.result!=='需修复')return '已通过';
 if(r.binding?.conflict)return r.result==='需修复'?'待修复':'待核对';
 if(r.result==='需修复'&&r.binding?.outputId===r.priorOutput)return '待修复';
 if(!r.result&&r.reply)return '待核对';
 if(r.binding?.outputId)return '已修复';
 if(r.result==='需修复')return '待修复';
 if(r.reply||r.warning||r.phase==='manual'||r.phase==='closed'||r.status==='approved')return '待核对';
 if(phases[r.phase])return '等客服';
 if(r.status==='rejected')return r.auto?'等客服':'待处理';
 return r.active?'审核中':'待核对'
}
const primary=['待处理','待核对','待修复','等客服','审核中','已修复','已通过','历史'];
const tone=t=>['等客服','审核中'].includes(t)?'blue':t==='待核对'?'amber':t==='已通过'||t==='已修复'?'green':t==='历史'?'gray':'red';
function rows(){
 if(demo)return samples;
 const map=new Map(Object.values(saved.records).map(r=>[id(r),r]));
 for(const r of plugin)map.set(id(r),r);
 const newest=new Map();
 for(const r of map.values())if(!newest.has(r.taskId)||r.uploadedAt>newest.get(r.taskId))newest.set(r.taskId,r.uploadedAt);
 return [...map.values()].map(x=>{
  const patch=saved.edits[id(x)]||{},match=!patch.itemId||!x.itemId||patch.itemId===x.itemId;
  const valid=match&&patch.forState===signature(x);
  const contacts=x.manual?[]:contactLog(x),newInfo=contacts.length&&contacts.at(-1).at!==patch.contactAt;
  const localAd=saved.ads?.[id(x)],ad=x.itemId&&localAd?.itemId===x.itemId?localAd:null;
  const useAd=!!ad&&(!x.commercial||x.commercialPrevious&&ad.at>(x.commercialAt||0));
  const row={...x,contacts,priorOutput:valid?patch.priorOutput:null,confirmedContact:valid?patch.contactAt:null,archived:x.archived||newest.get(x.taskId)!==x.uploadedAt,result:valid&&!newInfo?patch.result:'',manualNote:match?patch.note:'',oldResult:(!valid||newInfo)&&patch.result};
  if(ad){
    row.adCopy=ad;
    if(useAd)Object.assign(row,{commercial:ad.text,commercialAt:ad.at,commercialManual:true,commercialPrevious:false});
    if(!row.durationSec&&ad.durationSec)row.durationSec=ad.durationSec;
  }
  row.binding=window.XTRepair?.read(row)||{};
  return row;
 }).sort((a,b)=>primary.indexOf(stage(a))-primary.indexOf(stage(b))||b.uploadedAt.localeCompare(a.uploadedAt))
}
function signature(r){return JSON.stringify([r.status,r.reason||'',r.reply||''])}
const phase=r=>({approved:'审核通过',rejected:'审核未通过',pending:'审核中'})[r.status]||'待核对';
function modal(title,...els){
 delete dialog.dataset.row;
 const close=button('×',()=>dialog.close(),'xt-x');close.setAttribute('aria-label','关闭');
 dialog.replaceChildren(div('xt-row',node('h3','',title),close),...els);
 if(!dialog.open)dialog.showModal();dialog.scrollTop=0
}
function toggle(v=true){expanded=v;draw()}
function pick(t){filter=t;keyword='';pos=0;toggle()}
function demoMode(){demo=!demo;pick('')}
function draw(){
 const all=rows(),n=t=>all.filter(r=>stage(r)===t).length;
 const sum=all.filter(r=>!r.archived).length;
 const tag=div('xt-row',node('span','xt-logo','星'),label(demo?'星图反馈 · 虚构演示':'星图审核反馈'));
 tag.append(node('span','xt-flag '+(live&&!demo?'green':''),demo?'不会发消息':live?'插件已连接':'手动模式'));
 const stats=div('xt-row xt-count');
 if(sum)for(const [t,count] of [['待处理',n('待处理')+n('待核对')],['审核中',n('审核中')],['等客服',n('等客服')],['待修复',n('待修复')],['已通过',n('已通过')]]){
   const b=button(t+' '+count,()=>pick(t==='待处理'?'待办':t),'xt-num '+tone(t));stats.append(b)
 }else stats.append(small('按最新上传跟踪，原版保留在历史里'));
 const ctr=div('xt-row');
 if(!live||demo)ctr.append(button(demo?'退出演示':'看示例',demoMode,'xt-text'));
 if(!demo&&!live)ctr.append(button('连接插件',help,'xt-text'));
 ctr.append(button(expanded?'收起 ︿':'查看进度 ﹀',()=>toggle(!expanded),'xt-show'));
 bar.replaceChildren(tag,stats,ctr);inside.hidden=!expanded;
 if(!expanded)return;
 const search=node('input');search.placeholder='搜任务 ID、视频 ID 或标题';search.type='search';search.value=keyword;
 const mode=node('select');for(const v of ['','待办',...primary])mode.append(new Option(v||'最新上传',v));mode.value=filter;
 const wrap=div('xt-scroll'),foot=div('xt-row xt-foot');
 function table(){
  const list=all.filter(r=>(!filter?!r.archived:filter==='待办'?['待处理','待核对'].includes(stage(r)):stage(r)===filter)&&[r.itemId,r.taskId,r.title,r.reason,r.reply,r.commercial,r.manualNote,r.binding?.sourceName,contactText(r)].join(' ').toLowerCase().includes(keyword.toLowerCase()));
  const max=Math.max(0,Math.ceil(list.length/6)-1);pos=Math.min(pos,max);
  const t=node('table');const head=t.createTHead().insertRow();for(const h of ['视频 / 上传时间','当前进度','审核建议 / 客服留言','修复版','操作'])head.append(node('th','',h));
  const body=t.createTBody();
  for(const r of list.slice(pos*6,pos*6+6)){
    const tr=body.insertRow(),st=stage(r),cell=(...nodes)=>tr.insertCell().append(...nodes);
    const strong=button(r.title||'任务 '+r.taskId,()=>detail(r),'xt-title');strong.title=r.title||r.taskId;
    cell(strong,small(r.uploadedAt+'  ·  尾号 '+r.taskId.slice(-5)+(r.durationSec?' · '+clockText(r.durationSec):'')));
    const contact=latestContact(r);
    cell(node('span','xt-pill '+tone(st),st),small(contact?phase(r):phases[r.phase]||phase(r)));
    const activeContact=contact&&contact.state===signature(r);
    const preview=contact?.text.replace(/^感谢您的耐心等待[，,。！!~～][^\n]{0,24}?[~～。！!]\s*(?=\S)/u,'');
    const msg=(!activeContact&&r.reply)||(contact?'客服补录 · '+(preview||contact.text):'')||r.reason||r.summary||r.warning||(r.status==='approved'?'页面显示审核通过':'等待星图反馈');
    const top=node('div','xt-lines',msg);top.title=msg;
    cell(top,...(r.commercial?[small(adLabel(r))]:[]),...(r.warning?[small((contact?'插件提示 · ':'')+r.warning)]:[]),small(timing(r)));
    cell(r.binding?.conflict|| (r.binding?.outputId?(st==='待修复'?'旧版 · ':'已登记 · ')+r.binding.outputId.slice(-6):r.binding?.sourceName?'已关联原片':'—'));
    cell(button(st==='待修复'&&!demo?'去修复':'查看',()=>st==='待修复'&&!demo?repair(r):detail(r),'xt-text'))
  }
  wrap.replaceChildren(list.length?t:node('div','xt-empty',all.length?'暂无符合条件的记录。':'在星图任务详情页开启跟踪，或手动登记一条审核建议。'));
  const prev=button('上一页',()=>{pos--;table()}),next=button('下一页',()=>{pos++;table()});prev.disabled=!pos;next.disabled=pos===max;
  foot.replaceChildren(small((demo?'虚构演示 · ':live?'来自本机插件与手动登记 · ':'未连接插件 · ')+'共 '+list.length+' 条'+(error?' · '+error:'')),...(max?[div('xt-row',prev,small((pos+1)+' / '+(max+1)),next)]:[]))
 }
 search.oninput=()=>{keyword=search.value.trim();pos=0;table()};mode.onchange=()=>{filter=mode.value;pos=0;table()};
 const tools=div('xt-row',mode,search);
 if(!demo)tools.append(button('手动登记',()=>manual()),button('使用说明',help,'xt-text'));
 if(all.length)tools.append(button('导出表格',()=>csv(all),'xt-text'));
 const focus=document.activeElement?.type==='search'&&inside.contains(document.activeElement);
 inside.replaceChildren(tools,wrap,foot);table();if(focus)search.focus()
}
function repair(r){
 if(r.demo)return;
 const last=latestContact(r);
 const feedbackOnly=[r.reply,last?.final?'客服复审回复（人工补录） '+last.text:''].filter(Boolean).join('\n');
 r={...r,feedbackOnly,reply:[feedbackOnly,r.manualNote].filter(Boolean).join('\n')};
 dialog.close();toggle(false);
 window.XTRepair.open(r,link);link.scrollIntoView({block:'nearest'})
}
function box(t,v){return div('xt-box',label(t),node('div','xt-copy',v))}
function clockText(s){return String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0')}
function adLabel(r){return '千川 · '+(r.commercialManual?'人工补录':r.commercialPrevious?'历史意见，本轮未核实':'自动读取')+(r.commercialAt?' · '+date(r.commercialAt):'')}
function recordAd(r){
 const text=node('textarea'),time=node('input'),msg=small('');
 text.maxLength=6000;text.placeholder='只粘贴千川预审或品牌广告审核原文';text.value=r.adCopy?.text||'';
 time.placeholder='星图视频时长，分:秒（选填）';time.value=r.durationSec?clockText(r.durationSec):'';
 modal('补录千川意见',box('本次上传 '+r.uploadedAt,'任务 '+r.taskId+'\n视频 '+r.itemId),small('仅在本机保存。请对照星图详情底部的视频时长和商业审核分区。'),time,text,msg,
 div('xt-row',button('保存千川意见',()=>{try{
   const fresh=ensureSame(r),value=text.value.trim(),raw=time.value.trim(),m=/^(\d{1,3})[:：]([0-5]\d)$/.exec(raw);
   const durationSec=m?+m[1]*60+Number(m[2]):0;
   if(!fresh.itemId||!value||value.length>6000)throw Error('请核对视频 ID 和千川原文。');
   if(raw&&!durationSec)throw Error('请核对视频时长，例如 02:57。');
   if(fresh.durationSec&&!fresh.commercialManual&&durationSec&&fresh.durationSec!==durationSec)throw Error('与已读时长不一致，请核对版本。');
   save(n=>{(n.ads??={})[id(r)]={itemId:fresh.itemId,text:value,durationSec,at:Date.now()}});
   detail(rows().find(x=>id(x)===id(r)));
 }catch(e){msg.textContent=e.message}},'xt-primary'),button('返回',()=>detail(r))));
}
function detail(r){
 const els=[small((r.demo?'虚构样例 · ':r.manual?'手工登记 · ':'星图插件 · ')+r.uploadedAt+'  /  '+phase(r)),box('星图任务 ID   '+r.taskId,'视频 ID   '+(r.itemId||'未读取')),box('审核建议原文',r.reason||r.summary||'未取得，需人工核对。')];
 if(r.reply||r.phase==='waiting')els.push(box('客服消息 · '+(phases[r.phase]||'待核对'),r.reply||'暂未取得明确结果。'));
 if(latestContact(r))els.push(box('人工客服记录 · 本机补录时间',contactText(r)));
 if(!r.archived&&!r.demo&&!r.manual&&r.itemId&&r.uploadedAt)els.push(button('补录客服回复',()=>recordContact(r),'xt-text'));
 if(r.durationSec)els.push(label('星图送审时长 '+clockText(r.durationSec)));
 if(r.binding?.conflict)els.push(node('p','xt-warn',r.binding.conflict));
 if(r.commercial){
   const ad=node('details');ad.append(node('summary','',adLabel(r)),node('div','xt-copy',r.commercial));
   if(!r.commercialManual&&r.adCopy)ad.append(box('本机另存的千川意见 · '+date(r.adCopy.at),r.adCopy.text));
   els.push(ad);
 }
 if(!r.archived&&!r.demo&&!r.manual&&r.itemId&&r.uploadedAt)els.push(button('补录千川意见',()=>recordAd(r),'xt-text'));
 if(!r.demo&&!r.manual){
   els.push(small(timing(r)));
   if(r.lastComplete&&r.status==='rejected')els.push(small('最近完整读取 '+date(r.lastComplete)+' · 累计 '+r.fullReads+' 次'));
   if(r.status==='rejected'&&r.itemId&&r.previousComplete?.itemId===r.itemId&&r.warning){
     els.push(box('上次完整原文 · '+date(r.previousComplete.at)+'（本次未核实）',r.previousComplete.reason));
   }
   const local=saved.records[id(r)];
   if(r.status==='rejected'&&r.itemId&&r.itemId===local?.itemId&&local.reason&&(!r.reason||r.warning)){
     const prior=node('details');prior.append(node('summary','','查看同版手工登记（仅供核对）'),node('div','xt-copy',local.reason));els.push(prior)
   }
 }
 if(!r.demo&&!r.manual)els.push(small((r.auto?'本版已授权':'当前未开启客服发送')+'  ·  '+(r.active?'跟踪中':'已停止')+(r.sentAt?'  ·  '+date(r.sentAt)+' 已看到提审消息':'')));
 if(r.warning)els.push(node('p','xt-warn',r.warning));
 if(r.manualNote||r.result||r.oldResult)els.push(box(r.oldResult?'此前复核记录 · 新反馈待核对':'人工结论 · '+(r.result||''),r.manualNote||r.oldResult||'已核对'));
 if(r.history?.length){
  const h=node('details');h.append(node('summary','','查看进度记录'),...r.history.slice().reverse().map(v=>node('p','xt-copy',date(v.at)+'  '+v.label)));els.push(h)
 }
 if(!r.demo){
  const change=div('xt-row');
  if(!r.archived&&!pendingContact(r))change.append(button('确认需修复',()=>decision(r,'需修复'),'xt-primary'),button('确认已通过',()=>decision(r,'已通过')));
  change.append(button('关联原片',()=>repair(r),'xt-text'));
  if(r.manual)change.append(button('补充原文',()=>manual(r),'xt-text'));
  els.push(change)
 }else els.push(small('虚构记录仅供试读，不会触发客服和修复操作。'));
 modal(r.title||'任务详情',...els)
 if(!r.demo)dialog.dataset.row=id(r)
}
function ensureSame(r){
 const next=rows().find(x=>id(x)===id(r));
 if(!next||next.archived||next.demo||signature(next)!==signature(r)||r.itemId!==next.itemId||latestContact(next)?.at!==latestContact(r)?.at||next.binding?.outputId!==r.binding?.outputId||next.manualNote!==r.manualNote||next.result!==r.result||next.commercial!==r.commercial||next.durationSec!==r.durationSec||next.adCopy?.at!==r.adCopy?.at)throw Error('反馈、视频或登记信息已变化，请重新打开核对。');
 return next;
}
function recordContact(r){
 const text=node('textarea');text.maxLength=2000;text.placeholder='粘贴本版人工客服回复原文';
 const status=node('select');status.setAttribute('aria-label','客服消息类型');
 status.append(new Option('处理中 · 等待最终回复','pending'),new Option('复审回复 · 保存后人工核对','final'));
 const msg=small('');
 modal('补录客服回复',box('本次上传 '+r.uploadedAt,'任务 '+r.taskId+'\n视频 '+r.itemId),small('仅保存在这台电脑，不会发消息或触发上传。申请复审、稍等均选处理中。'),status,text,msg,
  div('xt-row',button('保存客服记录',()=>{try{
   const fresh=ensureSame(r),value=text.value.trim(),final=status.value==='final';
   if(!fresh.itemId||fresh.manual||!value)throw Error('请核对本次上传并粘贴客服原文。');
   if(fresh.contacts.some(e=>e.text===value&&e.final===final))throw Error('相同内容已有记录。');
   if(!final&&fresh.status!=='rejected')throw Error('平台当前未显示拒审，请先核对最新状态。');
   save(n=>{
    const list=((n.contacts??={})[id(r)]??=[]);
    list.push({itemId:fresh.itemId,text:value,final,at:Date.now(),state:signature(fresh)});
   });
   detail(rows().find(x=>id(x)===id(r)));
  }catch(e){msg.textContent=e.message}},'xt-primary'),button('返回',()=>detail(rows().find(x=>id(x)===id(r))||r))));
}
function decision(r,result){
 const memo=node('textarea');memo.placeholder='可粘贴客服最终留言或补充复核依据';memo.value=r.manualNote||'';
 const msg=small('');
 modal('确认'+result,box('任务 '+r.taskId,r.reply||r.reason||r.summary||'尚无原文，请先核对。'),...(latestContact(r)?[box('客服补录',latestContact(r).text)]:[]),...(r.commercial?[box(adLabel(r),r.commercial)]:[]),memo,msg,
 div('xt-row',button('确认并保存',()=>{try{
   const fresh=ensureSame(r);
   if(pendingContact(fresh))throw Error('客服仍在处理中，请先核对并补录最终回复。');
   if(!memo.value.trim()&&!r.reply&&((result==='已通过'&&r.status!=='approved')||(result==='需修复'&&!r.reason)))throw Error('请记录人工复核依据。');
   save(n=>{n.edits[id(r)]={itemId:r.itemId,result,note:memo.value.trim().slice(0,2000),at:Date.now(),forState:signature(r),contactAt:latestContact(r)?.at,priorOutput:r.binding?.outputId||''}});
   if(result==='需修复')repair(rows().find(x=>id(x)===id(r)));else dialog.close()
  }catch(e){msg.textContent=e.message}},'xt-primary'),button('返回',()=>detail(r))))
}
function manual(old){
 const props=[['title','视频标题或文件名'],['taskId','星图任务 ID'],['itemId','视频 ID（可选）'],['uploadedAt','上传时间，精确到秒'],['reason','平台审核建议原文'],['reply','客服回复（可选）']];
 const values={},els=[];
 for(const [k,t] of props){
  const a=node(['reason','reply'].includes(k)?'textarea':'input');a.value=old?.[k]||'';a.readOnly=!!old&&['taskId','uploadedAt'].includes(k);a.maxLength=k==='reason'?6000:2000;
  if(k==='uploadedAt'){a.type='datetime-local';a.step='1'}
  const field=node('label','',t);field.append(a);els.push(field);values[k]=a
 }
 const msg=small('');
 modal('手动登记未通过的作品',small('仅存本机，不会触发客服操作。请使用虚构或获准的数据。'),...els,msg,
 button('保存记录',()=>{try{
  const o=Object.fromEntries(Object.entries(values).map(([k,v])=>[k,v.value.trim()]));
  if(!/^[1-9]\d{9,19}$/.test(o.taskId)||o.itemId&&!/^[1-9]\d{9,19}$/.test(o.itemId)||!o.title||!o.reason||!o.uploadedAt)throw Error('请核对标题、10 至 20 位编号、上传时间和原文。');
  o.uploadedAt=o.uploadedAt.replace('T',' ');if(o.uploadedAt.length===16)o.uploadedAt+=':00';
  if(!old&&rows().some(x=>id(x)===id(o)))throw Error('本条已登记，请打开原记录核对。');
  save(n=>{n.records[id(o)]={...o,manual:true,status:'rejected',checked:Date.now(),phase:o.reply?'reply':'rejected'}});
  dialog.close();pick()
 }catch(e){msg.textContent=e.message}},'xt-primary'))
}
function help(){
 modal('接入星图审核跟踪',box('1　用同一个浏览器打开星图和镜策','经公司允许后，加载本机试用包中的「星图跟踪扩展」文件夹。刷新星图详情和镜策页面。'),box('2　在星图任务详情点扩展','默认只读。核对任务 ID 和最新上传时间，勾选本版授权才会尝试转人工并发送一次提审。请保持专用页在后台。'),box('3　核对原话','约 10 分钟复查一次。独立客服窗口可能需要人工接手。点任务标题 → 补录客服回复。申请复审选「处理中」，收到结论再选「复审回复」。记录只保存在本机。'),box('4　处理本版','确认需修复后关联原片，检查成片后再决定是否上传。确认客服会话已结束后，在扩展中结束跟踪，释放下一条客服任务。'),small('插件未连接时可用手动登记。查看示例不会写入正式记录。'))
}
function csv(all){
 const col=x=>{let t=String(x||'');if(/^\s*[=+\-@＝＋－＠]|^\d{10,}$/.test(t))t="'"+t;return '"'+t.replaceAll('"','""')+'"'};
 const table=[['来源','任务 ID','视频 ID','原片','上传时间','进度','状态','审核建议','客服留言','人工核对','修复版','上次查看','人工客服补录'],...all.map(r=>[r.demo?'虚构':r.manual?'登记':'星图',r.taskId,r.itemId,r.binding?.sourceName||r.title,r.uploadedAt,stage(r),phase(r),r.reason,r.reply,r.manualNote,r.binding?.outputId,date(r.checked),contactText(r)])];
 table[0].push('星图时长（秒）','商业审核来源','千川商业审核','本机千川补录','关联校验');
 all.forEach((r,i)=>table[i+1].push(r.durationSec,r.commercial?adLabel(r):'',r.commercial,r.adCopy?.text,r.binding?.conflict));
 const a=node('a');a.href=URL.createObjectURL(new Blob(['\ufeff'+table.map(row=>row.map(col).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}));a.download=(demo?'虚构演示-':'')+'星图审核进度.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000)
}
window.addEventListener('message',e=>{
 if(e.source!==window||e.origin!==location.origin||e.data?.type!=='shotflow.xt.data.v2'||!Array.isArray(e.data.records))return;
 const same=live&&JSON.stringify(e.data.records)===JSON.stringify(plugin);
 live=true;last=Date.now();if(same)return;
 plugin=e.data.records;draw();
 if(dialog.open&&dialog.dataset.row){
   const next=rows().find(r=>id(r)===dialog.dataset.row);
   if(next)detail(next)
 }
});
document.addEventListener('xt-bind',draw);
document.addEventListener('review-timeline-ready',()=>queueMicrotask(draw));
let last=0;
function refresh(){if(live&&Date.now()-last>95000){live=false;draw()}window.postMessage({type:'shotflow.xt.read.v2'},location.origin)}
window.addEventListener('storage',e=>{if(e.key===storage){saved={records:{},edits:{}};load();draw()}});
window.addEventListener('hashchange',()=>{if(location.hash==='#xt-board')toggle()});
draw();refresh();setInterval(refresh,45000)
})();
