'use strict';
// Offline integration of the installed shot selector and the proposed review entry.
// The DOM, timestamps, visual features and the optional subtitle response are synthetic.
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'),assert=require('node:assert/strict');
const app=path.join(__dirname,'..','..','apps','shotflow-4','public');
class Element {
 constructor(tag){Object.assign(this,{tag,children:[],attributes:{},style:{},hidden:false,textContent:'',value:'',readyState:1,duration:80})}
 append(...args){for(const x of args){if(typeof x==='string'){this.textContent+=x;continue}x.remove();x.parent=this;this.children.push(x)}}
 before(...args){this.parent.append(...args)}
 after(...args){this.parent.append(...args)}
 get lastChild(){return this.children.at(-1)}
 remove(){if(this.parent)this.parent.children=this.parent.children.filter(x=>x!==this);this.parent=null}
 replaceChildren(...args){for(const x of this.children)x.parent=null;this.children=[];this.append(...args)}
 setAttribute(k,v){this.attributes[k]=v}
 removeAttribute(k){delete this.attributes[k]}
 all(){return [this,...this.children.flatMap(x=>x.all())]}
 querySelectorAll(tag){return this.all().filter(x=>x.tag===tag)}
 showModal(){this.open=true}
 close(){this.open=false;this.onclose?.()}
 pause(){this.paused=true}
 click(){if(!this.disabled)return this.onclick?.()}
 scrollIntoView(){}
}
const db=new Map(),listeners={},alerts=[],prompts=[],calls=[];
const host=new Element('section'),body=new Element('body'),nodes={};
body.append(host);
for(const k of ['clipFilter','partialRender','renderOutput','downloadVideo','videoPreview'])body.append(nodes[k]=new Element('div'));
nodes.videoPreview.currentSrc='blob:test';
const document={body,getElementById:id=>nodes[id],createElement:t=>new Element(t),
 addEventListener:(name,fn)=>(listeners[name]??=new Set()).add(fn),
 removeEventListener:(name,fn)=>listeners[name]?.delete(fn),
 dispatchEvent:e=>{for(const fn of listeners[e.type]||[])fn(e)}};
const actualShots=[8,22,42],product=t=>actualShots.some(n=>n===t||n+1===t);
const timeline={taskId:'synthetic',duration:80,interval:1,segments:[],
 frames:Array.from({length:80},(_,time)=>({time,decoded:true,lines:product(time)?[{text:'产品展示',confidence:1}]:[]}))};
const samples=timeline.frames.map(({time})=>({time,faces:product(time)?0:1,sharp:22,spread:20,change:1,packageShape:product(time),
 grid:Array.from({length:42},(_,i)=>100+(i%2)*36)}));
const runtime={document,currentWorkspaceId:'test',currentTaskId:timeline.taskId,sourceName:'虚构样例.mp4',
 reviewTimelineUI:{data:timeline},reviewOutputId:()=>'',reviewPreview:()=>nodes.videoPreview.currentSrc,
 sfShotContext:()=>({visual:{samples,interval:1},hints:[],loading:false}),crypto:{randomUUID:()=>'mock-1'},
 localStorage:{getItem:k=>db.get(k)??null,setItem:(k,v)=>db.set(k,v)},addEventListener(){},queueMicrotask:fn=>fn(),
 Event:class{constructor(type){this.type=type}},Option:class extends Element{constructor(t,v){super('option');this.textContent=t;this.value=v}},
 alert:t=>alerts.push(t),confirm:t=>{prompts.push(t);return t.includes('确认是本次送审的视频版本')},
 setInterval:()=>1,clearInterval(){},clearTimeout(){},AbortController,
 fetch:async(url,opts)=>{
   calls.push({url,data:JSON.parse(opts.body)});
   return {ok:true,json:async()=>({target:[],donor:[]})};
 }};
runtime.reviewFetch=runtime.fetch;
runtime.window=runtime;
const context=vm.createContext(runtime);
for(const filename of [path.join(app,'review-infilm.js'),path.join(app,'review-actions.js'),path.join(app,'xt-repair.js')]){
 vm.runInContext(fs.readFileSync(filename,'utf8'),context,{filename,timeout:1200});
}
const find=(root,tag,label)=>root.querySelectorAll(tag).find(x=>x.textContent===label);
function click(root,label){
 const button=find(root,'button',label);
 assert.ok(button,'missing '+label+' '+alerts.join(' / '));return button.click()
}
async function run(){
 document.dispatchEvent({type:'review-timeline-ready',detail:timeline});
 const record={taskId:'9910000000000000123',itemId:'9920000000000000123',uploadedAt:'2026-01-08 12:00:00',
  title:'虚构样例',durationSec:80,commercial:'巨量千川预审\n审核未通过，违规点：1m1s'};
 runtime.XTRepair.open(record,host);
 click(host,'确认关联');const original=[...db];
 const select=host.querySelectorAll('select')[0];
 assert.ok(select.children.some(x=>x.value==='61'));select.value='61';select.onchange();
 assert.equal(nodes.videoPreview.currentTime,61);assert.ok(nodes.videoPreview.paused);
 click(host,'选镜建议');
 assert.deepEqual(alerts,[]);const dialog=body.querySelectorAll('dialog')[0];
 assert.equal(dialog.open,true);assert.equal(dialog.className,'sf-film');
 assert.ok(find(dialog,'strong','从本片找镜头 · 3 段'));
 const opts=dialog.all().find(x=>x.className==='sf-film-options');
 const shots=opts.querySelectorAll('button').map(x=>x.textContent).filter(s=>s.endsWith(' 秒'));
 assert.deepEqual(shots,['8–10 秒','22–24 秒','42–44 秒']);
 const inputs=dialog.querySelectorAll('input').filter(x=>x.type==='number');
 assert.deepEqual(inputs.map(x=>Number(x.value)),[60,62,8]);
 assert.equal(runtime.SFActions.all().length,0);assert.equal(prompts.length,1);assert.equal(calls.length,0);
 console.log('PASS  1m1s → 61 s → 原片 60–62 s，原生弹窗打开，候选 '+shots.join('、')+'。未读字幕、未加入计划。');
 click(opts,'22–24 秒');
 assert.deepEqual(dialog.querySelectorAll('input').filter(x=>x.type==='number').map(x=>Number(x.value)),[60,62,22]);
 assert.equal(runtime.SFActions.all().length,0);assert.equal(calls.length,0);
 await click(dialog,'选用并核对字幕');
 assert.deepEqual(calls,[{url:'/api/content-review/shot-cues',data:{taskId:'synthetic',start:60,end:62,from:22}}]);
 assert.equal(runtime.SFActions.all().length,0);assert.equal(prompts.length,1);
 click(dialog,'核对完成，加入修改');assert.equal(prompts.length,2);assert.match(prompts[1],/同一商品/);
 assert.equal(runtime.SFActions.all().length,0);assert.equal(dialog.open,true);
 click(dialog,'关闭');assert.equal(body.querySelectorAll('dialog').length,0);
 assert.deepEqual([...db],original);assert.equal(runtime.SFActions.all().length,0);assert.deepEqual(alerts,[]);
 console.log('PASS  预览换到 22–24 s，虚构字幕核对入参正确，拒绝最终确认后计划仍为 0，原关联未变。');
 runtime.confirm=()=>true;runtime.toast=()=>{};
 click(host,'选镜建议');
 const second=body.querySelectorAll('dialog')[0];
 click(second,'22–24 秒');
 await click(second,'选用并核对字幕');
 assert.equal(runtime.SFActions.all().length,0);
 click(second,'核对完成，加入修改');
 const edits=await runtime.SFActions.prepare(timeline.taskId);
 assert.equal(edits.length,1);
 const e=edits[0];
 assert.deepEqual([e.assetId,e.start,e.end,e.from,e.approved,e.captionsApproved],['same-film',60,62,22,true,true]);
 assert.equal(body.querySelectorAll('dialog').length,0);
 assert.equal(calls.length,2);
 assert.deepEqual([...db],original);
 console.log('PASS  模拟用户确认后仅生成一项同片换镜计划，原片 60–62 s 借用 22–24 s，未渲染、登记或上传。');
}
run().catch(e=>{console.error(e);process.exitCode=1});
