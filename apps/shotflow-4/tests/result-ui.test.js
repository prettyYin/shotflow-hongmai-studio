'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {describe,explain,preferQualified}=require('../public/result-ui');
const {status,VERSION}=require('../public/delivery');

const review={passed:true,score:94,veto:[],uncertain:false};
const good={
  duration:199.7,replacementCoverage:{passed:true},
  continuity:{version:VERSION,passed:true,technical:true,originalAudio:true,duplicateCheck:true,
    overall:review,score:94,intervals:[review]}
};
const check={...good,diagnosticPreview:true,splice:{passed:false,intervals:[
  {...review,start:45,end:57},{...review,start:97.9,end:111.4,score:89,passed:false}
]}};
const summarize=(tasks,previews=[],requestedCount=tasks.length+previews.length)=>
  describe({status:'completed',result:{tasks,previews,requestedCount}},status);

test('检查版只标出未通过的位置，替换比例达标也不算合格',()=>{
  const r=summarize([],[check]);
  assert.equal(r.badge,'0 / 1 条合格');
  assert.equal(r.at,97.9);
  assert.match(r.text,/1 处画面需要检查/);
  assert.doesNotMatch(r.text,/89|编码|复用/);
});

test('时长缺口和审核问题分开提示，缺失或越界的时间不跳转',()=>{
  const gap={diagnosticPreview:true,replacementCoverage:{passed:false,missingSeconds:2.84}};
  assert.match(summarize([],[gap]).text,/2\.8 秒/);
  assert.equal(summarize([],[gap]).at,null);
  assert.equal(explain({...check,duration:60},'检查版').at,null);
  assert.equal(explain({...check,continuity:{overall:{passed:false,issueFrame:90}}},'检查版').at,3);
});

test('首条待确认和等待复核的输出不算合格',()=>{
  const first=summarize([],[{...good,awaitingApproval:true}],5);
  assert.match(first.text,/首条/);
  assert.equal(first.badge,'0 / 5 条合格');
  const deferred=summarize([],[{...check,continuity:{deferred:true}}]);
  assert.match(deferred.text,/等待复核/);
  assert.equal(deferred.at,undefined);
});

test('多条视频分别统计合格、检查版、待复核和缺少的数量',()=>{
  const mixed=summarize([good],[check,{...check,splice:{deferred:true}}],5);
  assert.equal(mixed.badge,'1 / 5 条合格');
  assert.equal(mixed.text,'1 条已合格，1 条需要检查，1 条待复核，2 条未完成');
  assert.equal(summarize([good,good]).tone,'ok');
});

test('生成中、排队、暂停、异常或空结果给出对应状态',()=>{
  const message=(state,result)=>describe({status:state,result},status).text;
  assert.match(message('running',{tasks:[good],requestedCount:5}),/正在生成/);
  assert.match(message('queued'),/排队/);
  assert.match(message('failed'),/中断/);
  assert.match(message('completed',{stats:{pipeline:{paused:'reason'}}}),/暂停/);
  assert.match(message('completed'),/没有可用视频/);
});

test('问题跳转以实际问题帧为准，旧的批次合成上限提示保留文件数量',()=>{
  for(const frame of [3012,3124]){
    const continuity={passed:false,intervals:[{start:97.9,end:111.4,passed:false,issueFrame:frame}]};
    assert.equal(explain({...check,continuity},'检查版').at,frame/30);
  }
  const r=describe({status:'completed',result:{tasks:[good],previews:[check,check,check],requestedCount:5,
    stats:{pipeline:{paused:'本轮整片合成已达上限，已保留结果'}}}},status);
  assert.equal(r.canFill,true);
  assert.match(r.text,/已保存 4 条，还缺 1 条/);
  assert.equal(r.badge,'1 / 5 条合格');
});

test('已有未采用检查版时首选继续合格批次，手动采用过的文件默认保留',()=>{
  assert.equal(preferQualified([check],status),true);
  assert.equal(preferQualified([good,check],status),true);
  assert.equal(preferQualified([good],status),false);
  assert.equal(preferQualified([check,{...check,humanConfirmedAt:'2026-12-17'}],status),false);
});

test('只补空位未产出时明确说明沿用旧文件，已有合格成片不算本轮新增',()=>{
  const job={missingOnly:true,status:'completed',result:{tasks:[good],previews:[check],requestedCount:5,
    stats:{resumed:1,preservedChecks:1,checkConflicts:{blocked:5,maxFrames:270}}}};
  const r=describe(job,status);
  assert.match(r.text,/未新增.*差异不足/);
  assert.equal(r.showProcess,true);
  assert.equal(r.badge,'1 / 5 条合格');
  delete job.result.stats.checkConflicts;
  assert.match(describe(job,status).text,/未新增.*保留/);
  job.result.tasks.push(good);
  assert.doesNotMatch(describe(job,status).text,/未新增/);
  job.result.tasks.pop();
  job.result.previews.push(check);
  assert.doesNotMatch(describe(job,status).text,/未新增/);
});
