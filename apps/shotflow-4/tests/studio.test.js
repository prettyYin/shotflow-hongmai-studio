'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {intent}=require('../adaptive-intent');
const {supply}=require('../production-capacity');
const {production}=require('../production-service');
const {library,restore}=require('../output-library');
const {measure,arkRequest}=require('../production-metrics');
async function folder(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'studio-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));return root;
}
test('口播决定卖点，原镜中的人数、工具和姿势不自动成为硬要求',()=>{
  const match=(text,visual)=>intent({text,visualDescription:visual},{kind:'apply',level:'strict',goal:visual});
  assert.equal(match('如果你这两年断崖式显老','手持遮瑕笔点涂下眼睑').kind,'pain');
  const eye=match('我们中年女人不遮黑眼圈是没有精神的','依次展示三位女性');
  assert.match(eye.goal,/对比/);assert.doesNotMatch(eye.goal,/三位/);
  assert.deepEqual(eye.areas,['眼下']);
  const apply=match('化妆一定要学会遮黑眼圈','用化妆刷涂抹眼下');
  assert.deepEqual(apply.tools,[]);assert.match(apply.goal,/完整/);
  assert.equal(match('哇','抬手靠脸看向一边').kind,'result');
  const shade=match('它是这种低饱和的三文鱼色','产品展示');
  assert.equal(shade.level,'strict');assert.ok(shade.checks.includes('color'));assert.equal(shade.color,'三文鱼色');
});
test('缺口按净增加的帧数计算，锁定区不补，字幕问题单列',()=>{
  const gap=(start,end,other)=>({start,end,length:end-start,variant:'full',approved:[],script:[{text:'a'}],...other});
  const covered=[{start:0,end:30}];
  const rows=supply([gap(0,120),gap(30,90),gap(120,150,{locked:true}),gap(150,180,{reason:'字幕样式'})],covered,180,5);
  assert.equal(rows.length,3);assert.equal(rows.reduce((s,r)=>s+r.gainSeconds,0),4);
  assert.equal(rows.find(r=>r.type==='校准字幕').count,0);assert.deepEqual(covered,[{start:0,end:30}]);
});
test('成片库能跨重启保留、按产品筛选，失效及禁用输出不可见',async t=>{
  const root=await folder(t),output=path.join(root,'v.mp4');await fs.writeFile(output,'data');
  let ban=false;
  const lib=library(root,()=>!ban);
  await lib.init({jobs:[{id:'b',type:'render-batch',result:{previews:[{id:'p',output,workspaceId:'A',diagnosticPreview:true}]}}]});
  await lib.save([{id:'p',output,workspaceId:'A',benchmarkName:'demo'}]);
  const next=library(root,()=>!ban);await next.init({});
  assert.equal(next.list('A').length,1);assert.equal(next.list('A')[0].batchId,'b');assert.equal(next.list('B').length,0);
  ban=true;assert.equal(next.list('A').length,0);ban=false;
  await fs.unlink(output);assert.equal(next.list('A').length,0);
});
test('续做按实际文件重建画面区间，检查版和停用来源不能带入',async t=>{
  const root=await folder(t),manifest=path.join(root,'a.json'),output=path.join(root,'v.mp4');
  await fs.writeFile(output,'data');
  const task={manifest,output},ctx={assets:[{id:'a',enabled:true}]};
  const save=preview=>fs.writeFile(manifest,JSON.stringify({replacementCoverage:{passed:true,preview},
    timeline:[{start:0,end:1},{start:1,end:2,sourceId:'a',sourceStart:3,actionGroup:7}]}));
  await save(false);
  const x=await restore([task],[],ctx);
  assert.deepEqual(x.approved[0].row.parts,[{start:30,end:60,id:7,origin:'a'}]);
  assert.equal(x.approved[0].actual[1].sourceStart,30);
  await assert.rejects(restore([task],[],{assets:[]}),/失效/);
  await save(true);await assert.rejects(restore([task],[],ctx),/失效/);
});
test('自动续做只接受当前原片、同一脚本及新增可用素材，保留锁定区间',async()=>{
  const context={workspaceId:'A',benchmark:{id:'b'},productionScenes:[{text:'x'}],assets:[]};
  const state={...context,jobs:[]},submitted=[];
  const service=production({state:()=>state,contextFor:async()=>context,allowed:()=>true,submit:(body,meta)=>submitted.push({body,meta})});
  const locked={locked:true,sourceRange:{start:0,end:1}};
  const body={matchingStrategy:'adaptive',originalCoverageRange:true,productionMode:'original',replacementTargetPercent:35,
    requestedOutputCount:5,actionReviewAuthorized:true,variants:[{autoMatched:true,plan:[locked]}]};
  assert.equal(service.recipe({...body,verifiedOnly:true},context),undefined);
  state.jobs.push({id:'job',workspaceId:'A',type:'render-batch',benchmarkId:'b',recipe:service.recipe(body,context),status:'completed',result:{tasks:[]}});
  await service.resume(null,true);
  context.assets.push({enabled:false,id:'a'});await service.resume(null,true);
  context.assets[0].enabled=true;context.productionScenes[0].text='changed';await service.resume(null,true);
  assert.equal(submitted.length,0);
  context.productionScenes[0].text='x';await Promise.all([service.resume(null,true),service.resume(null,true)]);
  assert.equal(submitted.length,1);assert.deepEqual(submitted[0].body.variants[0].plan,[locked]);
  state.jobs.unshift({type:'render-batch',workspaceId:'A',benchmarkId:'b',status:'completed'});
  await service.resume(null,true);assert.equal(submitted.length,1);
});
test('AI 统计按实际请求计重试和用量，各批次互相隔离',async()=>{
  const run=ok=>measure(async m=>{
    const r=await arkRequest('intent',async()=>({ok,status:ok?200:403,json:async()=>({usage:{total_tokens:43}})}));
    if(ok)await r.json();return m;
  });
  const [a,b]=await Promise.all([run(true),run(false)]);
  assert.equal(a.tokens,43);assert.equal(a.requests,1);assert.equal(a.errors,0);
  assert.equal(b.tokens,0);assert.equal(b.errors,1);assert.equal(b.http[403],1);
});
test('方舟返回截断 JSON 时有界重试，不能把响应异常当成动作不匹配',async()=>{
  const {reviewAction}=require('../library-vision');
  const cut={start:1,end:2,sourceStart:0,asset:{path:'target'},benchmark:{path:'source',duration:3},script:[{text:'展示'}]};
  const opts={inspect:async()=>false,readFrame:async()=>Buffer.from('sample'),apiKey:'mock'};
  let calls=0;
  const incomplete={ok:true,status:200,json:async()=>({choices:[{message:{content:'{"complete":'}}]})};
  const ok={...incomplete,json:async()=>({choices:[{message:{content:JSON.stringify({continuous:true,complete:true,matches:true,clean:true,reason:'ok'})}}]})};
  assert.equal(await reviewAction(cut,{...opts,request:async()=>++calls===1?incomplete:ok}),null);
  assert.equal(calls,2);
  await assert.rejects(reviewAction(cut,{...opts,request:async()=>{calls++;return incomplete}}),/返回的动作复核数据不完整/);
  assert.equal(calls,4);
});
test('按整片帧数预排五条，需要足够不同的动作区间，单条达标不算五条',()=>{
  const {capacity}=require('../production-capacity');
  const band={target:20,lower:20,upper:23};
  const groups=Array.from({length:14},(_,i)=>{
    const candidates=[{key:'key'+i,uid:'key'+i,score:85-i%4,interval:{key:'clip'+i,start:0,end:2}}];
    return {action:i,start:i*117,end:i*117+60,length:60,script:[],variant:'full',approved:candidates,choices:candidates};
  });
  assert.equal(capacity(groups.slice(0,11),3000,band,5).projectedCount,1);
  // Ten 2s positions per output, 14 sources usable twice each: the same
  // renderer cap must apply even to positions without an explicit priority.
  assert.equal(capacity(groups,3000,band,5).projectedCount,2);
  const rich=groups.map(g=>{
    const approved=[0,1,2].map(i=>({...g.approved[0],key:g.action+'-'+i,uid:g.action+'-'+i,
      interval:{key:g.action+'-'+i,start:0,end:2}}));
    return {...g,approved,choices:approved};
  });
  assert.equal(capacity(rich,3000,band,5).projectedCount,5);
  const higher=capacity(groups,3000,{target:35,lower:32,upper:38},5);
  assert.equal(higher.missingSeconds,4);
  assert.equal(higher.projectedCount,0);
});

async function studioPage(url,api){
  const vm=require('node:vm');
  const html=await fs.readFile(path.join(__dirname,'../public/index.html'),'utf8');
  const studio=await fs.readFile(path.join(__dirname,'../public/studio.js'),'utf8');
  class Element{
    constructor(tag){this.tag=tag;this.children=[];this.dataset={};this.value='';this.previousElementSibling={}}
    setAttribute(){}after(){}addEventListener(){}checkValidity(){return true}
    showModal(){this.open=true}close(){this.open=false;this.onclose?.()}click(){return this.onclick()}
    set src(value){this.url=value;this.currentTime=0}
    get src(){return this.url}
    removeAttribute(key){if(key==='src')this.src=''}
    pause(){this.paused=true}async play(){this.paused=false}load(){}
    contains(){return false}
    append(d){this.children.push(d);d.parentNode=this}
    replaceChildren(){this.children=[]}
    querySelectorAll(q){
      if(q==='button')return [{},{},{}];
      return this.children.flatMap(row=>row.children.filter(d=>d.tag==='details'&&(q==='details'||d.open)));
    }
    querySelector(q){
      if(q==='video')return this.video??=new Element(q);
      return q.startsWith('details')?this.querySelectorAll(q)[0]:new Element();
    }
  }
  const ids=new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(m=>[m[1],new Element()]));
  for(const id of ['productionMode','matchingStrategy','replacementTarget'])ids.set(id,new Element()); // match-trial.js
  const $=id=>ids.get(id),intervals={},rows=()=>$('vaultRows').children;
  const location=new URL(url,'http://localhost/');
  const window={deliveryStatus:t=>t.grade,history:{replaceState(s,t,url){location.href=url.href}}};
  const context=vm.createContext({$,window,location,URL,URLSearchParams,currentWorkspaceId:'abc',currentProductName:'测试',
    localStorage:{getItem(){}},data:{tasks:[]},productionMode:()=>'none',esc:String,fmt:String,clearTimeout(){},
    document:{createElement:t=>new Element(t)},setInterval(fn,ms){intervals[ms]=fn},
    media:String,download:String,stats(){},api});
  const app=await fs.readFile(path.join(__dirname,'../public/app.js'),'utf8');
  vm.runInContext(app.slice(app.indexOf('function renderReplacementCoverage('),app.indexOf('function watchJob(')),context);
  vm.runInContext(studio,context);
  return {$,intervals,rows,location,window,context};
}

test('生成进度、交付和历史恢复保持原片，成片弹窗独立播放并保留原片位置',async()=>{
  const {window,$,context}=await studioPage('/');
  const original=$('referencePlayer'),modal=$('watchOutput'),output=modal.querySelector('video');
  context.data.benchmark={path:'原片.mp4'};
  window.studioSource();original.currentTime=109;await original.play();
  const task={id:'1',grade:'合格',output:'成片.mp4',versionNumber:1};
  const next={...task,id:'2',versionNumber:2,output:'成片2.mp4'};
  const update=(status,tasks)=>context.updateBatchOutput({id:'batch',status,result:{tasks,requestedCount:2}});
  update('queued',[]);update('running',[task]);window.studioSource();
  assert.equal(original.paused,false);assert.equal(original.currentTime,109);
  assert.equal(output.src,undefined);assert.equal($('benchmarkScreen').hidden,false);
  await window.studioWatchAt(task,110.13);
  assert.equal(original.paused,true);assert.equal(modal.open,true);
  assert.equal(output.src,task.output);assert.equal(output.currentTime,110.13);
  update('completed',[task,next]);
  assert.equal(output.paused,false);assert.equal(output.currentTime,110.13);
  assert.equal(context.data.tasks.length,2);
  $('closeWatch').click();
  assert.equal(output.paused,true);assert.equal(output.src,'');
  assert.equal(original.src,'原片.mp4');assert.equal(original.currentTime,109);
  context.data.benchmark={path:'新原片.mp4'};
  window.studioSource();update('completed',[task,next]);
  assert.equal(original.src,'新原片.mp4');assert.equal(original.currentTime,0);
  context.data.benchmark=null;window.studioSource();
  assert.equal(original.src,'');assert.equal($('sourcePrompt').hidden,false);
});

test('成片库按批次打开，自动更新保留筛选、版本号和正在查看的审核',async()=>{
  const item=(n,grade,batchId='xyz')=>({id:'v'+n,versionNumber:n,grade,batchId,benchmarkName:'示例',createdAt:'2026-12-15T10:00:00',continuity:{intervals:[]}});
  let items=[item(2,'检查版'),item(1,'合格'),item(3,'合格','other')],reads=0;
  const {$,intervals,rows,location,window}=await studioPage('/?workspace=abc&library=1&batch=xyz',
    async()=>{reads++;return {items:items.slice()}});
  window.studioReady();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(rows().length,2);
  assert.match(rows()[0].innerHTML,/版本 2 · 示例/);
  assert.match(rows()[1].innerHTML,/成片 1 · 示例/);
  $('vaultFind').value='示例';$('vaultDay').value='2026-12-15';
  const tick=intervals[8000],first=rows()[0];
  await tick();assert.equal(rows()[0],first);
  $('watchOutput').showModal();
  items.unshift(item(4,'检查版'));await tick();
  assert.equal(rows()[0],first);assert.match($('vaultRefresh').textContent,/有更新/);
  $('watchOutput').close();
  const detail=$('vaultRows').querySelectorAll('details')[0];detail.open=true;
  await tick();assert.equal(rows()[0],first);
  await $('vaultRefresh').click();
  assert.equal(rows().length,3);assert.equal($('vaultRows').querySelector('details[open]').parentNode.dataset.taskId,'v2');
  $('vaultType').value='合格';$('vaultType').oninput();assert.equal(rows().length,1);
  items[0]=item(4,'合格');await tick();
  assert.equal(rows().length,2);assert.match(rows()[0].innerHTML,/成片 4 · 示例/);
  $('vaultClearBatch').click();
  assert.equal(rows().length,3);assert.equal(location.search,'?workspace=abc&library=1');
  assert.deepEqual(['vaultFind','vaultDay','vaultType'].map(k=>$(k).value),['示例','2026-12-15','合格']);
  $('vault').close();const before=reads;await tick();assert.equal(reads,before);
});
