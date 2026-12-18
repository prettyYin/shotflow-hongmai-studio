'use strict';
// Local unit and DOM-fixture tests. All identifiers, titles, states and suggestions are fictitious.
const assert=require('node:assert/strict');
const {inspect,checkIdentity,rowInfo,choose,detailInfo}=require('../星图跟踪扩展/xt-page.js');
const id='9912345678901234567',other='9900000000000000011', item='9922220000000000001';
const path='/sup/creator/submission/detail/'+id, href='https://xingtu.cn'+path+'?task_id='+id;
assert.equal(checkIdentity(id,href.replace("https://xingtu.cn","https://www.xingtu.cn"),"任务ID："+id),"");
assert.ok(checkIdentity(id,href.replace("https://xingtu.cn","https://other.xingtu.cn"),"任务ID："+id));
const title='示例眼霜', stamp='2026-01-02 10:09:08';
const mkRow=(st='审核未通过，申诉未通过 审核失败原因 平台审核拒绝',time=stamp)=>rowInfo(title+' '+time+' '+st);
const row=mkRow(), older=mkRow('视频与线上视频重复度过高 审核失败原因 平台审核拒绝','2026-01-01 15:24:20');
const info='查看详情 上传时间 2026-01-02 10:09 视频ID（Item ID）'+item+' 视频规范 审核通过 内容审核 安全初审 审核通过 内容审核 申诉审核未通过，请修改您的视频 内容审核规则 字幕声称当日消除细纹，请核对。 详细说明 内容审核未通过，请修改后重新上传 请核对字幕内容与口播的一致性。 详细说明 风险剧目版权审核 审核通过 商业审核 商业初审 审核通过 视频内容 不应采集';
const reason=detailInfo(info,row);
assert.equal(reason.itemId,item);
assert.match(reason.reason,/当日消除细纹/);assert.match(reason.reason,/一致性/);
assert.doesNotMatch(reason.reason,/详细说明|不应采集|视频规范|版权审核|审核通过/);
assert.equal(detailInfo(info.replace('10:09','10:10'),row).reason,'');
assert.equal(detailInfo(info.replace('10:09','10:09:07'),row).reason,'');
assert.equal(detailInfo(info,{...row,itemId:other}).reason,'');
assert.equal(detailInfo(info.replace(item,'未知'),row).itemId,'');
assert.equal(detailInfo(info.replace('申诉审核未通过','审核通过').replace('内容审核未通过','审核通过'),row).reason,'');
assert.equal(checkIdentity(id,href,'任务 ID：'+id),'');
assert.ok(checkIdentity(Number(id),href,'任务 ID：'+id));
assert.ok(checkIdentity(id,href+'&task_id='+other,'任务 ID：'+id));
assert.ok(checkIdentity(id,href.replace('xingtu.cn','xingtu.cn.invalid'),'任务 ID：'+id));
assert.ok(checkIdentity(id,href,'任务 ID：'+other));
assert.ok(checkIdentity(id,href,'任务 ID：'+id+' 任务ID：'+other));
assert.deepEqual(choose([older,row]).row,row);
assert.equal(row.status,'rejected');
assert.equal(mkRow('作品审核通过').status,'approved');
assert.equal(mkRow('审核中').status,'pending');
assert.notEqual(mkRow('安全初审 审核通过').status,'approved');
assert.notEqual(mkRow('内容审核 审核通过').status,'approved');
assert.notEqual(mkRow('版权审核 审核通过').status,'approved');
assert.ok(choose([row,{...older,uploadedAt:stamp}]).warning);
assert.ok(choose([row,{...older,uploadedAt:stamp.slice(0,-1)+'9'}]).warning);
assert.ok(choose([older,mkRow('状态待刷新')]).warning);
assert.ok(choose([]).warning);
const splitLabels=info.replace('申诉审核未通过','申诉审核 未通过').replace('内容审核未通过','内容审核 未通过').replace('字幕声称当日消除细纹','请修改视频内容 然后再上传');
assert.match(detailInfo(splitLabels,row).reason,/视频内容 然后再上传/);
assert.match(detailInfo(splitLabels,row).reason,/口播的一致性/);
assert.ok(detailInfo(info.replace('请核对字幕内容与口播的一致性。',''),row).warning);
assert.ok(detailInfo(info.replace(/申诉审核未通过.*?详细说明/,' '),row).warning);
console.log('PASS  时间、身份校验、版本歧义和内容审核分区提取');
// The first occurrence in the checks is a status, not media metadata.
const drawerText=footer=>info.replace('视频规范 审核通过','视频规范 视频时长 审核通过')
 .replace('视频内容 不应采集','视频内容 示例预览 '+footer);
const withTime=drawerText('视频时长 02:57');
assert.equal(detailInfo(withTime,row).durationSec,177);
assert.equal(detailInfo(withTime,row).reason,reason.reason);
assert.equal(detailInfo(drawerText('视频时长： 00:09'),row).durationSec,9);
for(const footer of ['视频时长 00:00','视频时长 审核通过','02:57','视频时长 --:--','视频时长 02:60',
 '视频时长 02:571','视频时长 02:57 / 03:08','视频时长 02:57 03:08','视频时长 02:57 视频时长 01:40']){
  assert.equal(detailInfo(drawerText(footer),row).durationSec,undefined,footer);
}
assert.equal(detailInfo(withTime.replace('视频内容','描述'),row).durationSec,undefined);
assert.equal(detailInfo(withTime,{...row,itemId:other}).durationSec,undefined);
assert.equal(detailInfo(withTime.replace('10:09','10:10'),row).durationSec,undefined);
assert.equal(detailInfo(withTime+' 视频 ID '+other,row).durationSec,undefined);
console.log('PASS  明确视频时长与审核状态分离，忽略零值、歧义、无效格式、异版和异号');
const pre='巨量千川预审 审核未通过，客户无法用于投放 违规点：示例甲(违规点：1m1s 请核对第一处说明)';
const brand='巨量千川品牌广告审核 广告审核未通过，客户无法用于广告投放 违规点：示例乙(违规点：1m1s 请复核第二处字幕)';
const qcInfo=(source,section)=>source.replace('商业审核 商业初审 审核通过','商业审核 咨询客服 '+section);
const splitQC=qcInfo(withTime,pre+' '+brand);
const extracted=detailInfo(splitQC,row);
assert.equal(extracted.reason,reason.reason);assert.equal(extracted.durationSec,177);
assert.equal(extracted.commercial,pre.replace(' ','\n')+'\n\n'+brand.replace(' ','\n'));
assert.doesNotMatch(extracted.commercial,/咨询客服|审核通过|视频内容|示例预览|视频时长|字幕声称/);
assert.equal(detailInfo(qcInfo(withTime,'巨量千川预审 审核通过'),row).commercial,'巨量千川预审\n审核通过');
assert.equal(detailInfo(qcInfo(withTime,brand),row).commercial,brand.replace(' ','\n'));
for(const invalid of [withTime,splitQC.replace('商业审核',''),splitQC.replace('视频内容',''),
 splitQC.replace('10:09','10:12'),splitQC.replace(item,'无'),splitQC+' 视频 ID '+other,
 qcInfo(withTime,pre+' '+pre),qcInfo(withTime,'巨量千川预审 暂无'),qcInfo(withTime,'巨量千川品牌广告审核 加载中')]){
 assert.equal(detailInfo(invalid,row).commercial,undefined);
}
assert.equal(detailInfo(splitQC,{...row,itemId:other}).commercial,undefined);
console.log('PASS  巨量千川预审与品牌广告审核单独提取，保留各段原文和时间，缺失或歧义时不推断');

class Element{
  constructor(tag,children=[],attrs={}){this.nodeType=1;this.tagName=tag.toUpperCase();this.attrs=attrs;this.childNodes=[];this.className=attrs.class||'';this.hidden=false;this.isConnected=true;for(const c of children)this.add(c)}
  add(c){const child=typeof c==='string'?{nodeType:3,nodeValue:c}:c;this.childNodes.push(child);child.parentElement=this;return child}
  get children(){return this.childNodes.filter(x=>x.nodeType===1)}
  get childElementCount(){return this.children.length}
  get innerText(){return this.childNodes.map(x=>x.nodeType===3?x.nodeValue:x.hidden?'':x.innerText).join(' ')}
  get textContent(){return this.innerText}
  getClientRects(){return this.hidden?[]:[{}]}
  getAttribute(key){return this.attrs[key]??null}
  contains(node){for(let x=node;x;x=x.parentElement)if(x===this)return true;return false}
  matches(selector){
    return selector.split(',').some(part=>{
      const m=part.match(/^\[(.+?)(?:="(.*?)")?\]$/);
      return m?m[1] in this.attrs&&(m[2]==null||this.attrs[m[1]]===m[2]):this.tagName===part.toUpperCase()
    });
  }
  closest(selector){for(let x=this;x;x=x.parentElement)if(x.matches(selector))return x;return null}
  querySelectorAll(selector){return this.children.flatMap(x=>[...(x.matches(selector)?[x]:[]),...x.querySelectorAll(selector)])}
  click(){this.onclick?.()}
}
const div=(...args)=>new Element('div',args),span=x=>new Element('span',[x]);
function create({ambiguous=false,noClose=false,pending=false,badDate=false,preOpen=false,badHref=false,accordion=false,headerLayout='',late=0,duplicate=false,duration='',loaded='',drawerTask='',commercial=''}={}){
 const clicks=[];
 const link=new Element('a',['审核失败原因'],badHref?{href:'https://invalid.example'}:{});
 const close=new Element('button',['×'],{'aria-label':'关闭'});
 const explain=new Element('button',['详细说明'],{'aria-expanded':'false'});
 const drawer=new Element('div',[div(span('查看详情'),...(noClose?[]:[close])),span(info.slice(5).replace('10:09',badDate?'12:09':'10:09')),explain],{role:'dialog'});
 let opened=drawer;
 if(accordion||headerLayout){
  const first=span('补充说明甲：需核对试色镜头。'),last=span('补充说明乙：需核对口播承诺。');
  first.hidden=last.hidden=true;
  const fold=(v,other)=>{const b=new Element('summary',[span('详细说明')]),c=new Element('details',[b,v]);c.open=false;
   b.onclick=()=>{clicks.push('展开');other.hidden=true;v.hidden=false;c.open=true};return c};
  drawer.childNodes.length=1;
  const parts=info.slice(5).split('详细说明');
  let review=drawer;
  if(headerLayout){
   // Keep the complete identity in the small header. Approval details live outside that header.
   const start=parts[0].indexOf('视频规范');
   drawer.children[0].add(span(parts[0].slice(0,start)));
   parts[0]=parts[0].slice(start);
   if(headerLayout==='otherDialog'){
    // A shared portal has no extra ID or date to expose accidental cross-dialog matches.
    review=new Element('div',[],{role:'dialog'});
    opened=div(drawer,review);
   }else review=drawer.add(div());
  }
  for(const n of [span(parts[0]),fold(first,last),span(parts[1]),fold(last,first),span(parts[2])])review.add(n);
 }
 const head=div(span('任务 ID'),span('：'+id));
 const oldLink=span('审核失败原因');oldLink.onclick=()=>clicks.push('错误入口');
 const before=div(span('旧作品'),span(ambiguous?'2026-01-02 10:09:01':older.uploadedAt),div('视频与线上视频重复度过高',oldLink),span('平台审核拒绝'));
 const latest=div(span(title),span(stamp),pending?span('审核中'):div('审核未通过，申诉未通过',link),...(pending?[]:[span('平台审核拒绝')]));
 if(duplicate)latest.children[2].add(span('审核失败原因'));
 if(late){
  const original=latest.children[2];original.hidden=true;
  const show=()=>{if(--late===0)original.hidden=false;else queueMicrotask(show)};
  queueMicrotask(show)
 }
 const chat=new Element('div',['在线客服','2026-01-03 08:00:01','任务 ID：'+other,'审核通过'],{class:'chat-panel'});
 const page=div(span('我的任务'),span('任务详情'),head,div('交付截止',span('2027-01-01 01:02:45')),div(before,latest),chat);
 const body=new Element('body',[page,...(preOpen?[drawer]:[])]);
 link.onclick=()=>{
  clicks.push('审核失败原因');body.add(opened);
  if(duration){
   const media=value=>qcInfo(drawerText('视频时长 '+value),commercial).slice(5);
   drawer.children[1].childNodes[0].nodeValue=media(duration);
   if(drawerTask)drawer.add(span('任务 ID '+drawerTask));
   if(loaded==='scroll'){
    drawer.children[1].childNodes[0].nodeValue=media(duration).replace('视频时长 00:00','');
    const marker=drawer.add(span('视频时长 00:00'));
    marker.scrollIntoView=()=>{clicks.push('时长滚动');marker.childNodes[0].nodeValue='视频时长 01:35'};
   }else if(loaded){
    let remaining=6;
    const reveal=()=>{if(--remaining>0)queueMicrotask(reveal);else drawer.children[1].childNodes[0].nodeValue=media(loaded)};
    queueMicrotask(reveal);
   }
  }
 };
 close.onclick=()=>{clicks.push('关闭');drawer.hidden=true};
 explain.onclick=()=>{clicks.push('详细说明');explain.attrs['aria-expanded']='true'};
 global.document={body,querySelectorAll:s=>body.querySelectorAll(s)};
 global.location={href,pathname:path};
 global.getComputedStyle=()=>({display:'block',visibility:'visible',opacity:'1',pointerEvents:'auto'});
 return clicks;
}
(async()=>{
 const oldTimer=global.setTimeout;global.setTimeout=f=>queueMicrotask(f);
 try{
  const run=()=>inspect({taskId:id,openReason:true});
  let clicks=create();let a=await run();
  assert.equal(a.reason,reason.reason);assert.equal(a.blockChat,false);assert.equal(a.itemId,item);
  assert.deepEqual(clicks,['审核失败原因','详细说明','关闭']);
  clicks=create({duration:'00:00',loaded:'02:57',drawerTask:id,commercial:pre+' '+brand});a=await run();
  assert.equal(a.durationSec,177);assert.equal(a.reason,reason.reason);assert.equal(a.warning,'');
  assert.equal(a.commercial,extracted.commercial);
  assert.deepEqual(clicks,['审核失败原因','详细说明','关闭']);
  clicks=create({duration:'00:00'});a=await run();assert.equal(a.durationSec,undefined);assert.equal(a.warning,'');
  assert.equal(a.reason,reason.reason);assert.deepEqual(clicks,['审核失败原因','详细说明','关闭']);
  clicks=create({duration:'02:57',drawerTask:other,commercial:pre});a=await run();assert.equal(a.durationSec,undefined);assert.equal(a.commercial,undefined);
  assert.ok(a.warning);assert.equal(a.itemId,'');assert.equal(a.reason,'');
  for(const hidden of [true,false]){
   clicks=create({duration:'00:00',drawerTask:id,loaded:'scroll'});document.hidden=hidden;a=await run();
   assert.equal(a.durationSec,hidden?95:undefined);
   assert.equal(clicks.filter(x=>x==='时长滚动').length,hidden?1:0)
  }
  console.log('PASS  仅同任务后台页滚动到延迟加载的时长，前台不滚动，异号不读取意见');
  clicks=create({duration:'02:57'});a=await inspect({taskId:other,openReason:true});
  assert.equal(a.durationSec,undefined);assert.deepEqual(clicks,[]);
  console.log('PASS  只读取当前任务详情，时长可从 00:00 延后就绪，持续占位不影响原有审核说明');
  clicks=create({accordion:true});a=await run();
  assert.deepEqual(clicks,['审核失败原因','展开','展开','关闭']);assert.match(a.reason,/说明甲/);assert.match(a.reason,/说明乙/);assert.equal(a.warning,'');
  console.log('PASS  两份说明交替折叠时，保留初审及申诉，缺一提示核对');
  clicks=create({headerLayout:'sameDialog'});a=await run();
  assert.equal(a.itemId,item);assert.match(a.reason,/当日消除细纹/);assert.match(a.reason,/口播的一致性/);
  assert.match(a.reason,/说明甲/);assert.match(a.reason,/说明乙/);assert.equal(a.warning,'');
  assert.deepEqual(clicks,['审核失败原因','展开','展开','关闭']);
  clicks=create({headerLayout:'otherDialog'});a=await run();
  assert.equal(a.reason,'');assert.ok(a.warning);assert.ok(!clicks.includes('展开'));
  console.log('PASS  标题区含上传时间和视频 ID 时，仅读取同一对话框内的两条说明');
  clicks=create({late:7,headerLayout:'sameDialog'});a=await run();
  assert.equal(a.warning,'');assert.match(a.summary,/申诉未通过/);assert.match(a.reason,/说明乙/);
  assert.deepEqual(clicks,['审核失败原因','展开','展开','关闭']);
  clicks=create({duplicate:true});a=await run();assert.ok(a.warning);assert.deepEqual(clicks,[]);
  console.log('PASS  平台审核拒绝先出现，入口延后出现时重新核对最新作品，只点一次，多个入口不操作');
  clicks=create({pending:true});a=await run();assert.equal(a.status,'pending');assert.deepEqual(clicks,[]);
  clicks=create({ambiguous:true});a=await run();assert.equal(a.status,'unknown');assert.deepEqual(clicks,[]);
  clicks=create({noClose:true});a=await run();assert.equal(a.blockChat,true);assert.equal(a.reason,reason.reason);
  clicks=create({preOpen:true});a=await run();assert.equal(a.blockChat,true);assert.deepEqual(clicks,[]);
  clicks=create({badHref:true});a=await run();assert.equal(a.blockChat,true);assert.deepEqual(clicks,[]);
  clicks=create({badDate:true});a=await run();assert.equal(a.reason,'');assert.equal(a.status,'unknown');assert.deepEqual(clicks,['审核失败原因']);
  clicks=create();a=await inspect({taskId:other,openReason:true});assert.equal(a.status,'unknown');assert.deepEqual(clicks,[]);
  clicks=create();a=await inspect({taskId:id});assert.equal(a.status,'rejected');assert.deepEqual(clicks,[]);
  console.log('PASS  模拟 DOM 详情触发、时间核对、仅最新作品、误触阻断、关闭失败保护');
 }finally{global.setTimeout=oldTimer}
})().catch(e=>{console.error(e);process.exitCode=1});
