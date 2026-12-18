'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {auditConflict,status,VERSION}=require('../public/delivery');
const {reviewAction}=require('../library-vision');
const {continuationPlan}=require('../review-priority');
const reason='未构成清洁擦拭后保留效果的最终展示，无法仅凭水珠推断防水表现。';
test('通过标记与说明矛盾不能交付，排除明确否定',()=>{
  assert.ok(auditConflict({pass:true,reason}));
  assert.equal(auditConflict({passed:true,reason:'未发现字幕冲突，不构成动作截断'}),'');
  const ok={passed:true,score:98,uncertain:false,veto:[]};
  const task={replacementCoverage:{passed:true},continuity:{...ok,version:VERSION,technical:true,originalAudio:true,
    duplicateCheck:true,overall:ok,intervals:[{...ok,reason}]}};
  assert.equal(status(task),'待复核');
});
test('候选自相矛盾只重查一次，仍然矛盾就拦截',async()=>{
  for(const solved of [true,false]){
    let n=0;
    const d=await reviewAction({start:1,end:4,script:[{text:'防水'}],benchmark:{path:'bench',duration:10},asset:{path:'a'},sourceStart:0},
      {inspect:async()=>false,readFrame:async()=>Buffer.from('frame'),request:async()=>{
        n++;
        const data={complete:true,continuous:true,matches:true,clean:true,reason:solved&&n===2?'同一色块完整展示，擦拭后仍在':reason};
        return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(data)}}]})};
      }});
    assert.equal(n,2);
    if(solved)assert.equal(d,null);else assert.match(d,/矛盾/);
  }
});
test('补审可替换已覆盖区间，释放唯一来源给未覆盖位置，不拆锁或重试已耗尽来源',()=>{
  const cut=id=>({asset:{id},key:id,pos:0,score:95,interval:{key:id,start:0,end:4}});
  const gs=[60,210,360].map(start=>({start,end:start+120,length:120,action:start,variant:'full',approved:[],pending:[],intent:{kind:'product'}}));
  gs[0].approved=[cut('a')];gs[0].pending=[cut('b')];gs[1].pending=[cut('a')];gs[2].approved=[cut('c')];
  const plan=()=>continuationPlan(gs,1800,{lower:20,upper:23,target:20},[{parts:[]}],10,4);
  assert.deepEqual(plan().map(x=>x.c.key),['b','a']);
  gs[0].assessedOrigins=new Set(['b']);assert.equal(plan().length,0);
  gs[0].assessedOrigins.clear();gs[0].locked=true;assert.equal(plan().length,0);
});
test('同位置首条复用、重复起点、局部选区和历史失败分别计数',()=>{
  const {supply}=require('../production-capacity');
  const c=(id,pos=0)=>({asset:{id},interval:{key:id},pos,key:id+'@'+pos});
  const main={start:30,end:150,length:120,variant:'full',action:1,script:[],approved:[],
    pending:[c('a'),c('b'),c('b',1),c('tried')],tried:new Set(['tried@0'])};
  const first={...main,variant:'accepted',approved:[c('a')],pending:[]};
  const partial={...main,variant:'split',start:45,length:105,pending:[c('partial')]};
  const rows=supply([main,first,partial],[],300,10);
  assert.equal(rows.length,1);assert.equal(rows[0].alternatives,1);
  assert.equal(rows[0].pending,4);assert.equal(rows[0].pendingSources,1);
  assert.equal(rows[0].sourceShortage,3);
});
test('可保留两段已审素材时，优先只补审一段，仍满足片间差异',()=>{
  const cut=(id,score=91)=>({asset:{id},key:id,pos:0,score,interval:{key:id,start:0,end:4}});
  const gs=[60,210,360].map((start,i)=>({start,end:start+120,length:120,action:start,variant:'full',
    approved:i===2?[]:[cut('ok'+i)],pending:[cut('new'+i,110)],intent:{kind:'product'}}));
  const plan=()=>continuationPlan(gs,1800,{lower:20,upper:23,target:20},[{parts:[]}],10,1);
  assert.deepEqual(plan().map(x=>x.c.key),['new2']);
  gs[2].locked=true;assert.deepEqual(plan(),[]);
});
test('闭口演示与双语商标误报只触发带证据的重审，不能自动放行',()=>{
  const {grade}=require('../continuity');
  for(const [veto,reason] of [['口型错位','画面人物无对应说话动作，存在口型错位问题。'],['产品错误','管身印刷字样为「CENSTO」，与底部中文备案信息不同']]){
    const vote={veto:[veto],reason,scores:[25,25,20,15,10,5],uncertain:false};
    assert.ok(grade(vote).dispute);assert.equal(grade(vote).passed,false);
  }
  assert.equal(auditConflict({veto:['口型错位'],reason:'画面人物无对应说话动作，随后连续张口说话，与字幕内容不符'}),'');
  assert.equal(auditConflict({veto:['产品错误'],reason:'色号 01 与指定 02 明显不符'}),'');
});
test('批量补足优先并发检查可各自达标的不同位置，并限制同源重复',()=>{
  const cut=id=>({asset:{id},key:id,pos:0,score:95,interval:{key:id,start:0,end:4}});
  const gs=[60,210,360,510,660].map((start,i)=>({start,end:start+120,length:120,action:start,variant:'full',
    approved:i<2?[cut('ok'+i)]:[],pending:i>=2?[cut(i===4?'new2':'new'+i)]:[],intent:{kind:'product'}}));
  const plan=parallel=>continuationPlan(gs,1800,{lower:20,upper:23,target:20},[{parts:[]}],10,1,parallel);
  assert.equal(plan(1).length,1);assert.deepEqual(plan(3).map(x=>x.c.key),['new2','new3']);
  assert.equal(gs[2].approved.length,0);
});
test('仅一个缺口也可以并行核对不同来源，不能同时选同来源不同起点',()=>{
  const cut=(id,pos=0)=>({asset:{id},key:id+pos,pos,score:95,interval:{key:id,start:pos/30,end:4+pos/30}});
  const gs=[60,210,360].map((start,i)=>({start,end:start+120,length:120,action:start,variant:'full',
    approved:i<2?[cut('ok'+i)]:[],pending:i===2?[cut('a'),cut('a',5),cut('b'),cut('c'),cut('d')]:[],intent:{kind:'product'}}));
  const results=continuationPlan(gs,1800,{lower:20,upper:23,target:20},[{parts:[]}],10,1,3);
  assert.equal(results.length,3);assert.equal(new Set(results.map(x=>x.c.interval.key)).size,3);
  assert.equal(gs[2].approved.length,0);
});
test('静止画面转独立演示与动作错接结论冲突时必须重审，不抬分',()=>{
  const {grade}=require('../continuity');
  const vote={veto:['动作截断','人物错接'],reason:'切点前为静止画面，属于跨场景上妆演示的独立切换。',scores:[25,22,16,14,9,4],uncertain:false};
  const g=grade(vote);assert.ok(g.dispute);assert.equal(g.passed,false);
  const rejected=grade({...vote,reason:vote.reason+'手部正在展开的动作被切断。'});
  assert.ok(!rejected.dispute);assert.equal(rejected.passed,false);
});
test('仅原片与成片的同帧背景不同，只允许重新评估一次已指定的防水切口',()=>{
 const {priorReferenceOnly}=require('../cut-decisions');
 const d={workspaceId:'w',benchmarkId:'b',kind:'waterProof',state:'provisional',start:900,end:1027};
 const ctx={workspaceId:'w',materialScope:'local-ph',benchmark:{id:'b'},cutDecisions:[d]};
 const row={at:30,start:24,end:30,score:92,veto:[],reason:'唯一存疑点：原片手背，成片手臂与原片背景不一致，但属于防水测试，动作连贯无异常。'};
 assert.ok(priorReferenceOnly(row,ctx));
 for(const v of [{at:31},{score:89},{manualReferenceChecked:true},{veto:['动作截断']}])
  assert.ok(!priorReferenceOnly({...row,...v},ctx));
 d.state='revoked';assert.ok(!priorReferenceOnly(row,ctx));
});
