'use strict';
// Node-only test. All records are synthetic. Storage, plugin, repair view and downloads are in memory.
const assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const src=fs.readFileSync(path.join(__dirname,'..','..','apps','shotflow-4','public','xt-board.js'),'utf8');
const base=Object.freeze({taskId:'9000000000000000001',itemId:'9100000000000000001',uploadedAt:'2026-01-03 01:02:03',
 title:'虚构测试',status:'rejected',reason:'请核对字幕',active:true,checked:1767402000000});
const store='shotflow.xt.local.v2',key=base.taskId+'@'+base.uploadedAt;
const old={records:{},edits:{[key]:{itemId:base.itemId,forState:JSON.stringify([base.status,base.reason,'']),note:'旧版复核备注',result:'需修复'}}};
class Element{
 constructor(tag){this.tag=tag;this.children=[];this.dataset={};this.value=''}
 append(...els){this.children.push(...els)}
 replaceChildren(...els){this.children=els}
 before(){} setAttribute(){} scrollIntoView(){} click(){}
 showModal(){this.open=true} close(){this.open=false}
 all(){return [this,...this.children.flatMap(e=>e.all())]}
}
function setup(initial=old){
 const events={},messages=[],repairs=[],db=new Map([[store,JSON.stringify(initial)],['shotflow.feedback.v1:test','千川备注']]);
 const body=new Element('body'),desk=new Element('div'),location={hash:'',origin:'http://127.0.0.1:3260'};
 const document={body,createElement:t=>new Element(t),querySelector:s=>s==='main > .desk'?desk:null,getElementById:()=>null,addEventListener(){}};
 let now=base.checked,blob,output='old-repair';
 const window={addEventListener:(k,v)=>events[k]=v,postMessage:m=>messages.push(m.type),
  XTRepair:{read:r=>r.itemId===base.itemId?{outputId:output}:{},open:r=>repairs.push(r)}};
 const sandbox={window,document,location,structuredClone,Blob,Date:class extends Date{static now(){return ++now}},
  localStorage:{getItem:k=>db.get(k)??null,setItem:(k,v)=>db.set(k,v)},
  Option:class extends Element{constructor(t,v){super('option');this.textContent=t;this.value=v}},
  setInterval(){},setTimeout(){},URL:{createObjectURL:b=>{blob=b;return 'blob:mock'}}};
 const instrumented=src.replace(/\}\)\(\);\s*$/,'window.t={rows,stage,contactLog,signature,detail,recordContact,decision,csv,dialog};})();');
 vm.runInNewContext(instrumented,sandbox,{filename:'xt-board.js',timeout:2000});
 const t=window.t;
 function update(...records){events.message({source:window,origin:location.origin,data:{type:'shotflow.xt.data.v2',records}})}
 const row=()=>t.rows().find(r=>r.itemId===base.itemId),state=()=>t.stage(row());
 const find=(tag,text)=>t.dialog.all().find(e=>e.tag===tag&&(!text||e.textContent===text));
 function click(text){const b=find('button',text);assert.ok(b,'缺少按钮 '+text);b.onclick()}
 function contact(text,final=false,between=()=>{}){
  t.detail(row());click('补录客服回复');find('textarea').value=text;find('select').value=final?'final':'pending';
  between();click('保存客服记录')
 }
 function decide(result,between=()=>{}){
  t.decision(row(),result);find('textarea').value='复核意见';between();click('确认并保存')
 }
 function verify(){
  assert.deepEqual(messages,['shotflow.xt.read.v2'],'只能有初始化时的本机只读请求');
  assert.equal(db.get('shotflow.feedback.v1:test'),'千川备注');assert.equal(db.size,2);
 }
 update(base);
 return {...t,row,state,update,contact,decide,find,verify,repairs,changeOutput:v=>output=v,
  read:()=>JSON.parse(db.get(store)),exportCSV:()=>{t.csv(t.rows());return blob.text()}};
}
async function main(){
 const t=setup(),waiting='正在复查，请稍等',final='=示例,"第 8 秒"\n请调整文案';
 assert.equal(t.state(),'已修复');assert.equal(t.row().manualNote,'旧版复核备注');assert.equal(t.row().contacts.length,0);
 t.contact('   ');assert.deepEqual(t.read(),old);
 t.contact(waiting);assert.equal(t.state(),'等客服');assert.equal(t.row().contacts.length,1);
 t.contact(waiting);assert.equal(t.row().contacts.length,1);
 t.decide('已通过');t.decide('需修复');assert.deepEqual(t.read().edits,old.edits);assert.equal(t.repairs.length,0);
 assert.equal(t.signature(base),t.signature(t.row()));assert.equal(t.row().reply,undefined);
 console.log('PASS  旧 v2、空白与重复拦截、处理中不能误确认、插件原文未变');
 t.contact(final,true);assert.equal(t.state(),'待核对');assert.equal(t.row().oldResult,'需修复');
 t.decide('需修复');assert.equal(t.state(),'待修复');assert.equal(t.row().binding.outputId,'old-repair');
 assert.equal(t.row().priorOutput,'old-repair');assert.equal(t.row().confirmedContact,t.row().contacts.at(-1).at);
 assert.equal(t.repairs.length,1);assert.ok(t.repairs[0].reply.includes(final));assert.ok(!t.repairs[0].reply.includes(waiting));
 t.changeOutput('new-repair');assert.equal(t.state(),'已修复');
 t.contact('新一轮复查',false);assert.equal(t.state(),'等客服');t.contact('新一轮复查通过',true);assert.equal(t.state(),'待核对');
 t.decide('已通过');assert.equal(t.state(),'已通过');assert.equal(t.row().contacts.length,4);
 t.verify();
 console.log('PASS  终结论先核对、旧修复版保留、新输出才算修复、第二轮留言重新确认');
 const u=setup(t.read());assert.equal(u.state(),'已通过');
 u.update({...base,reply:'插件自动留言'});assert.equal(u.state(),'待核对');assert.equal(u.row().result,'');
 const csv=await u.exportCSV();assert.match(csv,/人工客服补录/);assert.match(csv,/插件自动留言/);assert.ok(csv.includes(waiting));
 assert.ok(csv.includes(final.replaceAll('"','""')));assert.ok(csv.includes("'"+base.itemId));assert.ok(csv.includes('新一轮复查通过'));
 u.verify();
 console.log('PASS  重载保留、自动留言变化使旧结论失效、CSV 区分来源和转义引号换行');
 const prior={...base,reply:'上一轮的插件回复',phase:'reply'},next={...prior,reply:'新回复，请核对第 9 秒'};
 const w=setup();w.update(prior);w.contact(waiting);
 const stored=w.read(),entry=stored.contacts[key][0];
 assert.equal(entry.state,w.signature(prior));assert.equal(w.row().reply,prior.reply);
 assert.equal(w.state(),'等客服','上一轮的自动留言不能结束新一轮等待');
 assert.ok(!w.find('button','确认需修复'));assert.ok(!w.find('button','确认已通过'));
 w.decide('已通过');w.decide('需修复');assert.deepEqual(w.read(),stored);assert.equal(w.repairs.length,0);
 w.verify();
 const again=setup(stored);again.update({...prior,checked:prior.checked+600000});
 assert.equal(again.state(),'等客服');assert.deepEqual(again.read(),stored);
 again.detail(again.row());again.update(next);
 assert.equal(again.state(),'待核对');assert.equal(again.row().reply,next.reply);
 assert.ok(again.find('button','确认需修复'));assert.ok(again.find('button','确认已通过'));
 assert.deepEqual(again.read(),stored,'插件更新不应重写台账');
 again.decide('需修复');assert.equal(again.state(),'待修复');
 assert.deepEqual(again.read().contacts,stored.contacts);assert.ok(again.repairs[0].reply.includes(next.reply));
 assert.ok(!again.repairs[0].reply.includes(waiting));again.verify();
 const confirmed={...stored,edits:{[key]:{...old.edits[key],forState:entry.state,contactAt:entry.at,result:'已通过'}}};
 const existing=setup(confirmed);existing.update(prior);
 assert.equal(existing.state(),'已通过');assert.deepEqual(existing.read(),confirmed);existing.verify();
 console.log('PASS  旧自动留言不干扰等待、新留言转待核对、已确认的历史补录不重新开启');
 const other={...base,itemId:'9100000000000000002'},newer={...other,uploadedAt:'2026-01-04 01:02:03'};
 for(const x of [other,{...base,itemId:''},{...base,taskId:'9000000000000000002'},newer]){
  assert.equal(u.contactLog(x).length,0);u.update(x);assert.equal(u.rows()[0].contacts.length,0)
 }
 u.update(base,newer);assert.equal(u.state(),'历史');u.detail(u.row());assert.ok(!u.find('button','补录客服回复'));
 u.update(newer);assert.equal(u.rows()[0].contacts.length,0);
 const v=setup({...t.read(),records:{[key]:{...base,manual:true}}});v.update();
 assert.equal(v.row().contacts.length,0);v.detail(v.row());assert.ok(!v.find('button','补录客服回复'));
 console.log('PASS  同秒异视频、缺 ID、跨任务、重新上传、历史版、手工登记不混入插件补录');
 for(const mutate of [x=>x.update(base,newer),x=>x.update(other),x=>x.update({...base,reason:'新意见'}),x=>x.changeOutput('other')]){
  const x=setup();x.contact('过期草稿',true,()=>mutate(x));assert.deepEqual(x.read(),old);x.verify();
  const y=setup();y.decide('需修复',()=>mutate(y));assert.deepEqual(y.read(),old);assert.equal(y.repairs.length,0);y.verify()
 }
 console.log('PASS  编辑期间版本、反馈或修复版变更拦截，本机补录不发送、不更改千川备注');
 const z=setup(),opinion='巨量千川预审\n审核未通过，违规点：1m1s';
 z.detail(z.row());z.find('button','补录千川意见').onclick();
 z.find('textarea').value=opinion;z.find('input').value='00:00';z.find('button','保存千川意见').onclick();
 assert.equal(z.row().commercial,undefined);
 z.find('input').value='02:57';z.find('button','保存千川意见').onclick();
 assert.equal(z.row().durationSec,177);assert.equal(z.row().commercialManual,true);
 assert.equal(z.row().commercial,opinion);assert.equal(z.row().reason,base.reason);assert.equal(z.row().contacts.length,0);
 z.update({...base,commercial:'新预审结果',commercialAt:base.checked+15,durationSec:177});assert.equal(z.row().commercial,'新预审结果');
 const csv2=await z.exportCSV();assert.ok(csv2.includes(opinion)&&csv2.includes('新预审结果'));
 z.update(other);assert.ok(!z.rows()[0].commercial);assert.equal(z.rows()[0].durationSec,undefined);z.verify();
 console.log('PASS  千川补录时长校验、分栏导出、自动更新与异版隔离');
 const auto=setup({records:{},edits:{}});
 auto.update({...base,reply:'复审未通过，请修改',commercial:opinion,phase:'reply'});
 assert.equal(auto.state(),'待核对');
 auto.decide('需修复');assert.equal(auto.state(),'待修复');
 assert.equal(auto.repairs[0].commercial,opinion);
 auto.changeOutput('new-output');assert.equal(auto.state(),'已修复');
 console.log('PASS  自动客服留言触发复核，旧输出不覆盖新修复需求，千川原文随记录传给选镜');
}
main().catch(e=>{console.error(e);process.exitCode=1});
