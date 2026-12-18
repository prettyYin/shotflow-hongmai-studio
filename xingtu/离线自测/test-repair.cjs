'use strict';
// Offline only. No browser APIs, real stored tasks, media, server or outgoing requests.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const source=path.join(__dirname,'review-link.js');
const src=fs.readFileSync(fs.existsSync(source)?source:path.join(__dirname,'..','..','apps','shotflow-4','public','xt-repair.js'),'utf8');
const base={taskId:'9900000000000000011',itemId:'9800000000000000001',uploadedAt:'2026-01-08 12:00:00',title:'虚构原片测试'};
const bindingKey='shotflow.xt.repair.1:'+JSON.stringify(['test',base.taskId,base.uploadedAt]);
const endReply='2：06-2：57s，请重做这段内容';
const long={...base,durationSec:177,contacts:[{text:endReply,final:true}]};
const old={reviewId:'local-short',sourceName:'同名片.mp4',itemId:base.itemId,outputId:'short-output',duration:77.74};
class El{
 constructor(tag){this.tag=tag;this.children=[];this.style={};this.textContent='';this.value='';this.hidden=false;this.attributes={}}
 append(...args){for(const x of args){x.remove();x.parent=this;this.children.push(x)}}
 get lastChild(){return this.children.at(-1)}
 replaceChildren(...args){for(const x of this.children)x.parent=null;this.children=[];this.append(...args)}
 remove(){if(this.parent)this.parent.children=this.parent.children.filter(x=>x!==this);this.parent=null}
 setAttribute(k,v){this.attributes[k]=v}
 scrollIntoView(){this.scrolled=true}
 focus(){this.focused=true}
 click(){if(!this.disabled)this.onclick?.()}
 all(){return [this,...this.children.flatMap(x=>x.all())]}
}
function setup({duration=177,id='local-long',output='',binding,record=long}={}){
 const db=new Map(),alerts=[],prompts=[],events=[],listeners={},tabs=[],picks=[];
 if(binding)db.set(bindingKey,JSON.stringify(binding));
 const root=new El('section'),player=Object.assign(new El('video'),{currentTime:0,duration,currentSrc:'blob:test',pause(){this.paused=true}});
 const elements={renderOutput:new El('div'),downloadVideo:new El('a'),videoPreview:player,rowSearch:new El('input'),videoInput:new El('input')};
 const document={body:new El('body'),getElementById:k=>elements[k],createElement:t=>new El(t),
  addEventListener:(k,fn)=>listeners[k]=fn,dispatchEvent:e=>{events.push(e.type);listeners[e.type]?.(e)}};
 const window={reviewTimelineUI:{data:{taskId:id,duration,segments:[],frames:[]}},reviewOutputId:()=>output,
  SFActions:{add:(host,h,tl)=>picks.push({host,h,tl})},InFilm:{rank:()=>[]},sfShotContext:()=>({visual:{samples:[]},hints:[]}),
  alert:t=>alerts.push(t),confirm:t=>{prompts.push(t);return window.allow},allow:true,deskTab:k=>tabs.push(k),addEventListener(){}};
 const env={document,window,currentTaskId:id,sourceName:'同名片.mp4',currentWorkspaceId:'test',crypto:{randomUUID:()=>'offline-'+picks.length},
  localStorage:{getItem:k=>db.get(k)??null,setItem:(k,v)=>db.set(k,v),removeItem:k=>db.delete(k)},
  queueMicrotask:fn=>fn(),Event:class{constructor(type){this.type=type}},
  Option:class extends El{constructor(label,value){super('option');this.textContent=label;this.value=value}}};
 vm.runInNewContext(src,env,{filename:'xt-repair.js',timeout:1600});
 const api=window.XTRepair;
 const open=r=>api.open(r,root),find=(tag,label)=>root.all().find(x=>x.tag===tag&&(label===undefined||x.textContent===label));
 const btn=t=>find('button',t),click=t=>{assert.ok(btn(t),'未找到 '+t);btn(t).click()};
 const read=()=>JSON.parse(db.get(bindingKey)||'null');
 const setSource=(reviewId,seconds)=>{env.currentTaskId=reviewId;player.duration=seconds;
  window.reviewTimelineUI.data={taskId:reviewId,duration:seconds,segments:[],frames:[]};document.dispatchEvent(new env.Event('review-timeline-ready'))};
 const setOutput=value=>{output=value;document.dispatchEvent(new env.Event('review-output-changed'))};
 const options=()=>find('select')?.children.map(x=>x.value).filter(Boolean)||[];
 const seek=t=>{const select=find('select');assert.ok(options().includes(String(t)),'缺少定位选项 '+t);select.value=String(t);select.onchange()};
 open(record);
 return {api,open,find,btn,click,read,setSource,setOutput,options,seek,alerts,prompts,events,tabs,db,player,window,env,picks,
  visible:()=>root.all().map(x=>x.textContent).join('\n')};
}
function test(label,fn){fn();console.log('PASS  '+label)}
function blocked(t){
 for(const name of ['确认关联','核对并更换原片','逐句修复','登记修复版','选镜建议'])assert.ok(!t.btn(name),'时长不符不应出现 '+name);
 assert.deepEqual(t.options(),[]);assert.ok(t.btn('选择原片'));
}
test('同名短片与星图时长冲突，保留旧输出但不能关联、定位或登记',()=>{
 const t=setup({duration:77.74,id:old.reviewId,binding:old,output:'wrong'});
 blocked(t);assert.match(t.visible(),/版本不符/);assert.match(t.visible(),/01:17/);assert.match(t.visible(),/02:57/);
 const b=t.api.read(long);assert.equal(b.outputId,'');assert.equal(b.previousId,old.outputId);assert.match(b.conflict,/版本不符/);
 assert.deepEqual(t.read(),old);assert.equal(t.prompts.length,0);assert.equal(t.events.length,0);
 const unbound=setup({duration:77.74});blocked(unbound);assert.equal(unbound.read(),null);
});
test('重新确认长版才替换旧关联，历史和旧输出都保留',()=>{
 const t=setup({duration:77.74,id:old.reviewId,binding:old});t.setSource('matching',177.22);
 assert.ok(!t.btn('逐句修复'));t.window.allow=false;t.click('核对并更换原片');assert.deepEqual(t.read(),old);
 t.window.allow=true;t.click('核对并更换原片');assert.deepEqual(t.read().history,[old]);assert.equal(t.read().reviewId,'matching');
 assert.equal(t.read().duration,177.22);assert.equal(t.read().outputId,'');assert.equal(t.api.read(long).conflict,'');
 t.setOutput('matching-output');t.click('登记修复版');assert.equal(t.api.read(long).outputId,'matching-output');
 assert.deepEqual(t.read().history,[old]);assert.equal(t.db.size,1);assert.deepEqual(t.alerts,[]);
});
test('匹配版本须确认，分秒区间去重，复核可定位到第 126 秒',()=>{
 const t=setup({record:{...long,reply:endReply,reason:'视频 02:06–02:57，调整画面'}});
 assert.ok(!t.btn('逐句修复'));assert.deepEqual(t.options(),[]);t.window.allow=false;t.click('确认关联');assert.equal(t.read(),null);
 t.window.allow=true;t.click('确认关联');assert.equal(t.read().reviewId,'local-long');assert.deepEqual(t.options(),['126']);
 t.seek(126);assert.equal(t.player.currentTime,126);assert.ok(t.player.paused&&t.player.scrolled);
 t.click('逐句修复');assert.deepEqual(t.tabs,['edit']);assert.equal(t.events.filter(e=>e==='xt-bind').length,1);
 t.player.duration=77;t.player.currentTime=0;t.seek(126);assert.equal(t.player.currentTime,0);assert.equal(t.alerts.length,1);
});
test('星图 00:00 占位不作精确时长，缺少原片实际时长时不误判通过',()=>{
 const t=setup({record:{...base,durationSec:0,manualNote:'星图详情视频时长 00:00'}});
 assert.equal(t.api.inspectTiming({durationSec:0,manualNote:'星图详情视频时长 00:00'}).expected,0);
 assert.ok(t.btn('确认关联'));assert.equal(t.api.inspectTiming({manualNote:'星图详情视频时长 02:57'}).expected,177);
 assert.equal(t.api.inspectTiming({durationSec:177,manualNote:'送审时长 01:17'}).expected,177);
 blocked(setup({duration:0}));blocked(setup({duration:NaN}));
});
test('没有星图时长也拦截超片长区间，客服时间和旧测试备注不能拿来定位',()=>{
 const t=setup({duration:77.74,record:{...base,reply:endReply}});blocked(t);assert.match(t.visible(),/超出片长/);
 const record={...base,reply:'客服在线 09:00-18:00。16:42:41 请等 15 分钟，预计 5 分钟。00:10-00:35',
  contacts:[{final:false,text:'2：06-2：57s'}],manualNote:'【闭环测试 · 演示】视频第61秒，请查看'};
 t.open(record);t.click('确认关联');assert.deepEqual(t.options(),[]);assert.equal(t.player.currentTime,0);
 t.open({...record,reason:'请查看字幕第 12.5 秒'});assert.deepEqual(t.options(),['12.5']);
});
test('任务号与上传时间相同但视频 ID 变化，已登记记录不能复用',()=>{
 const t=setup({binding:old,record:{...base,itemId:'9800000000000000002'}});
 assert.match(t.visible(),/不同视频/);assert.deepEqual(t.read(),old);assert.ok(!t.btn('逐句修复'));assert.ok(!t.btn('确认关联'));
});
const commercial='巨量千川预审\n审核未通过，违规点：1m1s';
function assertPick(t,start,end){
 const pick=t.picks.at(-1);assert.ok(pick,'未打开候选预览 '+t.alerts.at(-1));
 assert.equal(pick.host.tag,'div');assert.equal(pick.tl,t.window.reviewTimelineUI.data);
 assert.equal(pick.h.key,'manual');assert.equal(pick.h.start,start);assert.equal(pick.h.end,end);
 assert.match(pick.h.id,/^xt-/);assert.equal(t.read().outputId,'');assert.ok(t.player.paused);
}
test('千川 1m1s 单点默认前后 1 秒，仅预览不应用，上次未核实的时间不使用',()=>{
 const record={...base,commercial:commercial+'\n巨量千川品牌广告审核\n违规点：1m1s'};
 const t=setup({record});assert.ok(!t.btn('选镜建议'));t.click('确认关联');assert.deepEqual(t.options(),['61']);
 const before=t.read();t.click('选镜建议');assertPick(t,60,62);assert.equal(t.player.currentTime,61);
 assert.deepEqual(t.read(),before);assert.equal(t.prompts.length,1);assert.equal(t.picks.length,1);
 t.open({...record,commercialPrevious:true});assert.deepEqual(t.options(),[]);assert.ok(!t.btn('选镜建议'));
 t.open({...base,commercial:'违规点：1m61s，等待时间 1m1s'});assert.deepEqual(t.options(),[]);
});
test('短区间精确传入候选，单点靠近片头或片尾时不越界',()=>{
 const t=setup({record:{...base,reply:'0：19-0：27s，画面内容不符'}});t.click('确认关联');
 t.click('选镜建议');assertPick(t,19,27);
 t.open({...base,commercial:'违规点：0m0s'});t.click('选镜建议');assertPick(t,0,1);
 t.open({...base,reason:'请核对视频第176.8秒'});t.click('选镜建议');assertPick(t,175.8,177);
 assert.equal(t.picks.length,3);assert.deepEqual(t.alerts,[]);
});
test('51 秒区间只给原生内容建议，多点须先选，选择长区间拦截换镜',()=>{
 const t=setup();t.click('确认关联');assert.match(t.visible(),/原生/);assert.ok(!t.btn('选镜建议'));
 t.open({...long,commercial});assert.deepEqual(t.options(),['61','126']);
 t.click('选镜建议');assert.match(t.alerts.at(-1),/请先.*选择/);assert.equal(t.picks.length,0);
 t.seek(126);t.click('选镜建议');assert.match(t.alerts.at(-1),/长段/);assert.equal(t.picks.length,0);
 t.seek(61);t.click('选镜建议');assert.equal(t.picks.length,1);assertPick(t,60,62);
});
test('播放器、已关联任务或选镜接口不可用时禁止打开候选',()=>{
 const t=setup({record:{...base,commercial}});t.click('确认关联');
 t.player.duration=77;t.click('选镜建议');assert.match(t.alerts.at(-1),/原片|版本/);
 t.player.duration=177;t.window.SFActions=null;t.click('选镜建议');assert.match(t.alerts.at(-1),/准备好/);
 t.env.currentTaskId='other-local-id';t.click('选镜建议');assert.match(t.alerts.at(-1),/视频或修复版已变化/);
 assert.equal(t.picks.length,0);assert.equal(t.read().outputId,'');
});
