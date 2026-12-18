'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const ui=require('../public/framework-ui');
const budget=require('../public/replacement-budget');
const results=require('../public/result-ui');

test('框架默认 10 条，两个重复上限独立校验且包含 0 和 100',()=>{
  assert.deepEqual(ui.settings({target:35}),{original:70,pair:80,count:10});
  assert.deepEqual(ui.settings({original:0,pair:100,count:1}),{original:0,pair:100,count:1});
  assert.deepEqual(ui.settings({original:70.5,pair:101,count:-2}),ui.settings());
  assert.throws(()=>ui.fields({policy:{original:-1,pair:50}}),/上限/);
  assert.throws(()=>ui.fields({policy:{original:NaN,pair:50}}),/上限/);
  const {lo,pairLo}=budget.framework({original:70,pair:80},300);
  assert.equal(lo,90);assert.equal(pairLo,60);
});

test('预估与提交共享全库、手选和锁定，提交只额外携带有效计划编号',()=>{
  const old={sourceRange:{start:2,end:7},locked:true};
  const manual={sourceRange:{start:7,end:13},pickMode:'pin',assetId:'clip-1',sourceStart:3};
  const input={policy:{original:62,pair:78},selection:{ids:['210-390']},count:5,
    benchmarkId:'b',resolution:'1080',plan:[old,{...manual,candidates:new Array(50)}]};
  const first=ui.fields(input),submit=ui.fields({...input,planId:'p'});
  assert.deepEqual(submit,{...first,planId:'p'});
  assert.deepEqual(first.locks,[old]);assert.deepEqual(first.manual,[manual]);
  assert.deepEqual(first.sourceSelection,input.selection);assert.deepEqual(first.repeatPolicy,input.policy);
  assert.equal(first.creatorSegments,true);assert.equal(first.matchingStrategy,'adaptive');
  assert.equal(first.materialScope,'all');assert.equal(first.requestedOutputCount,5);
});

test('全片框架保留同类多段，按时间合并锁定、待判与匹配状态',()=>{
  const first={id:'0-150',start:0,end:150,creatorKind:'oneTake'};
  const second={...first,id:'150-300',start:150,end:300};
  const rows=ui.blocks({rows:[{...first,count:0}],held:[{...second,locked:true}],blocks:[second,first]});
  assert.deepEqual(rows.map(r=>r.id),['0-150','150-300']);
  assert.deepEqual(rows.map(ui.blockStatus),['待补素材','已锁定']);
  assert.equal(ui.blockStatus({pending:true}),'识别待判');
  assert.equal(ui.blockStatus({reason:'切口不安全'}),'边界不安全');
  assert.equal(ui.blockStatus({pending:true,reason:'切点跨过口播或字幕'}),'边界不安全');
  const source={baseFrames:300,rows:[first,second]};
  assert.equal(ui.selectedFrames(source),300);
  assert.equal(ui.selectedFrames(source,[first.id]),150);
  source.rows[1].status='未勾选';
  assert.equal(ui.selectedFrames(source),150);
});

test('结果显示实际两种重复度，旧任务不推算，检查版不算合格名额',()=>{
  const repeatPolicy={original:70,pair:80};
  assert.equal(ui.actual({actualOfReplaceablePercent:66}),'');
  assert.match(ui.actual({repeatPolicy,originalRepeatPercent:0,maxPairRepeatPercent:71.23}),/0%.*71.23%/);
  assert.doesNotMatch(ui.actual({repeatPolicy,originalRepeatPercent:52}),/其他成片/);
  const job={status:'completed',result:{stats:{repeatPolicy},tasks:['合格'],previews:['检查版'],requestedCount:5}};
  const status=results.describe(job,t=>t);
  assert.equal(status.badge,'1 / 5 条合格');assert.match(status.text,/还差 4 条/);
  assert.match(ui.timing({timing:{firstQualifiedMs:75201}}),/首条合格用时 1 分 15 秒/);
});

test('本地一键生成只提交一次，不授权动作复核、补料和付费去字幕',async()=>{
  const app=fs.readFileSync(require.resolve('../public/app.js'),'utf8');
  const start=app.indexOf('async function renderBatch(preview)');
  const code=app.slice(start,app.indexOf("$('selectBenchmark').onclick",start));
  const field={checked:false,value:'720',valueAsNumber:10,dispatchEvent(){}},calls=[];
  const data={version:'12.1.0',phStudio:true,benchmark:{id:'b'},variants:[],scenes:[{text:''}]};
  const policy={original:70,pair:80};
  const framework={local:()=>true,enabled:()=>true,valid:()=>true,policy:()=>policy,current:()=>ui.fields({
    policy,count:10,benchmarkId:'b',plan:[],resolution:'720',selection:{}})};
  const render=vm.runInNewContext(code+';renderBatch',{
    window:{jcFramework:framework,jingceUI:{enabled:true},sourceUI:{ready:()=>true,request:()=>({})},jcResults:{status(){}}},Event,
    renderSubmitting:false,renderJobActive:false,$:()=>field,revision:0,data,currentWorkspaceId:'遮瑕液',
    productionMode:()=>'original',matchingStrategy:()=>'adaptive',materialScope:()=>'all',updateRenderButtons(){},
    persistDraft:async()=>calls.push('draft'),watchJob(){},toast(){},
    post:async(url,body)=>{calls.push([url,body]);return {job:{}}}
  });
  await render(false);
  assert.equal(calls.length,2);assert.equal(calls[0],'draft');
  const [url,body]=calls[1];
  assert.equal(url,'/api/jobs/render-batch');assert.equal(body.variants,undefined);
  assert.equal(body.planId,undefined);assert.equal(body.phAutoIntake,false);assert.equal(body.creatorSegments,true);
  assert.equal(body.actionReviewAuthorized,false);assert.equal(body.autoRefill,false);assert.equal(body.requestedOutputCount,10);
  assert.deepEqual(body.repeatPolicy,policy);
});
