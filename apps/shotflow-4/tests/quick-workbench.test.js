'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {generationSettings}=require('../public/framework-ui');
const {forecast}=require('../public/quick-workbench');
const {describe,localLabel}=require('../public/result-ui');
const {status}=require('../public/delivery');

const policy={original:50,pair:50};
const job={id:'5-videos',workspaceId:'遮瑕液',type:'render-batch',localMode:true,status:'completed',
  benchmarkId:'example',recipe:{count:5,repeatPolicy:policy,input:{edits:{a:'keep'},locks:[1],variants:[1]}}};
const defaults={original:70,pair:80,count:10};
const latest={...policy,count:5};

test('新对标只继承本品上次实际生成的三项设置，未生成过使用默认值',()=>{
  const jobs=[{...job,previewOnly:true},{...job,status:'failed'},{...job,legacy:true},
    {...job,localMode:false},{...job,type:'library-vision'},{...job,workspaceId:'软膜'}];
  assert.deepEqual(generationSettings(null,jobs,'遮瑕液','new'),defaults);
  assert.deepEqual(generationSettings(null,[...jobs,job],'遮瑕液','new'),latest);
  assert.deepEqual(generationSettings(null,[],'遮瑕液','new',latest),latest);
  assert.deepEqual(generationSettings(null,[job],'其他','new'),defaults);
});

test('老对标优先恢复自己的设置，切换对标不覆盖个人调整',()=>{
  const original={...job,benchmarkId:'old',recipe:{count:1,repeatPolicy:{original:0,pair:100}}};
  const jobs=[job,original];
  assert.deepEqual(generationSettings(null,jobs,'遮瑕液','old'),{count:1,original:0,pair:100});
  assert.deepEqual(generationSettings({count:3,original:52,pair:70},jobs,'遮瑕液','old'),
    {count:3,original:52,pair:70});
  assert.deepEqual(generationSettings(null,jobs,'遮瑕液','new'),latest);
});

test('首页预估区分达标、超限、排不出的条数和素材库为空',()=>{
  const ready={count:5,qualified:5,requested:5};
  assert.equal(forecast(ready),'预计 5 条达标');
  assert.equal(forecast({...ready,qualified:2}),'预计 2 条达标 · 3 条超限');
  assert.equal(forecast({...ready,qualified:0,count:2}),'预计 0 条达标 · 2 条超限 · 还缺 3 条');
  assert.match(forecast({...ready,count:0,qualified:0}),/暂无可用组合/);
  assert.match(forecast({inventory:{files:0},count:0,qualified:0,requested:5}),/补充本品素材/);
});

const video=(original,pair,overLimits=[])=>({localMode:true,localCheck:{passed:true},overLimits,
  replacementCoverage:{repeatPolicy:policy,originalRepeatPercent:original,maxPairRepeatPercent:pair}});
const tasks=[video(48.44,48.44),video(49.61,48.44),video(51.54,52.48,['与原片重复度超限','与视频 1 重复度超限']),
  video(48.44,80.05,['与视频 1 重复度超限']),video(49.61,80.15,['与视频 2 重复度超限'])];

test('五条结果按实际检测值分组，仅成片间超限的版本说明原因，完成后不重复提示',()=>{
  const {badge,text}=describe({...job,result:{tasks}},status);
  assert.equal(badge,'已生成 5 条 · 达标 2 条 · 超限 3 条');
  assert.equal(text,'');
  assert.deepEqual(tasks.map(localLabel),['达标','达标','超限','成片间超限','成片间超限']);
  assert.deepEqual(tasks.map(status),['重复度达标','重复度达标','重复度超限','重复度超限','重复度超限']);
});

test('未出片、任务中断和补料缺口保留提示，检查记录不充当已生成视频',()=>{
  assert.match(describe({...job,status:'queued',result:null},status).text,/排队/);
  const result={tasks:[tasks[0],{...tasks[1],localCheck:{passed:false}}],previews:[tasks[2]]};
  assert.equal(describe({...job,result,status:'running'},status).badge,'已生成 1 / 5 条');
  assert.equal(describe({...job,result,status:'failed',error:'文件不可用'},status).text,'文件不可用');
  assert.match(describe({...job,result},status).text,/还差 4 条/);
  result.stats={stopReason:'还差 4 条。请补充素材。'};
  assert.equal(describe({...job,result},status).text,result.stats.stopReason);
});

test('全部超限的成片计入已生成，全部达标的列表不显示多余超限提示',()=>{
  const state=tasks=>describe({...job,recipe:{...job.recipe,count:tasks.length},result:{tasks}},status);
  assert.equal(state(tasks.slice(2)).badge,'已生成 3 条 · 达标 0 条 · 超限 3 条');
  assert.equal(state(tasks.slice(0,2)).badge,'已生成 2 条 · 达标 2 条');
});
