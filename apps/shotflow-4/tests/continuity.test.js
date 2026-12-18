'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {VERSION,regions,reviewer,grade,status}=require('../continuity');
const {windows}=require('../adaptive-windows');
const {matchScenes}=require('../storyboard');
const {governor}=require('../vision-runtime');
const {production}=require('../production-service');
const vote={scores:[25,25,20,15,10,5],uncertain:false,veto:[],reason:'完整动作和自然衔接'};
const ok=grade(vote);
const passed={version:VERSION,technical:true,originalAudio:true,duplicateCheck:true,passed:true,score:100,overall:ok,intervals:[ok]};
const task={id:'take',matchingStrategy:'adaptive',replacementCoverage:{passed:true,preview:false},continuity:passed};
const tmp=async t=>{const dir=await fs.mkdtemp(path.join(os.tmpdir(),'continuity-test-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));return dir};
test('审核阈值和一票否决独立生效，历史与待确认状态不能混进合格成片',()=>{
  assert.equal(grade({...vote,veto:['对比失真']}).passed,false);
  assert.equal(grade({...vote,uncertain:true}).passed,false);
  assert.equal(grade({...vote,scores:[15,25,20,15,10,5]}).passed,true);
  assert.equal(grade({...vote,scores:[14,25,20,15,10,5]}).passed,false);
  assert.throws(()=>grade({...vote,scores:[100]}));
  assert.equal(status({...task,continuity:null}),'待复核');
  assert.equal(status({...task,continuity:{...passed,deferred:true},diagnosticPreview:true}),'待复核');
  assert.equal(status({...task,awaitingApproval:true}),'待确认');
  assert.equal(status({...task,diagnosticPreview:true}),'检查版');
  assert.equal(status(task),'合格');
});
test('每个切点前后有实际相邻帧，重叠复核段合并',()=>{
  const g=regions([{end:900}],[{start:100,end:180},{start:200,end:266},{start:730,end:900}]);
  assert.equal(g.length,2);
  assert.equal(g[0].start,25);assert.equal(g[0].end,341);
  for(const n of [99,100,179,180,199,200,265,266])assert.ok(g[0].indices.includes(n));
  assert.equal(g[1].indices.at(-1),899);
});
test('连续人物演示按原镜成组，禁止中途插镜、拆对比、短人像和促单换人',()=>{
  const scenes=[0,2,3,5,7,8,11].map((s,i,a)=>({id:String(i),start:s,end:a[i+1]||13,text:'这款产品',visualIntent:'展示产品',stage:'product',timingSource:'subtitle-sampling',subtitleText:'这款产品'}));
  const ctx={productionScenes:scenes,assets:[],benchmark:{duration:13,cutTimes:[2,5,7,8,11]},story:[
    {start:0,end:60,type:'hook'},{start:60,end:150,type:'demo'},{start:150,end:210,type:'compare',join:true},
    {start:210,end:240,type:'demo'},{start:240,end:330,type:'speaker'},{start:330,end:390,type:'cta'}]};
  const run=()=>windows(matchScenes(scenes,[],{original:true,automatic:true,rebuildSubtitles:true,useOriginalTiming:true}),ctx);
  assert.deepEqual(run().map(g=>[g.start,g.end]),[[60,210]]);
  scenes[2].retainOriginal=true;assert.equal(run().length,0);
});
test('实际导出抽帧审核使用独立缓存，画面变化重审，断网不准交付',async t=>{
  const root=await tmp(t),output='export.mp4',manifest=path.join(root,'m'),audit=path.join(root,'a');
  await fs.writeFile(manifest,JSON.stringify({originalAudio:true,timeline:[{start:2,end:5,sourceId:'a',sourceStart:0}]}));
  await fs.writeFile(audit,JSON.stringify({frames:210,cadence_ok:true,audio_payload_unchanged:true,suspect_frames:[]}));
  let calls=0,revision=0,blocked=false;
  const r=reviewer({root,model:'test',apiKey:'test',controller:governor(),readFrames:async(file,ns)=>{
    assert.equal(file,output);return ns.map(n=>Buffer.from(revision+'-'+n));
  },request:async()=>{
    calls++;
    return blocked?{ok:false,status:403}:{ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(vote)}}]})};
  }});
  const run=()=>r.review({}, {manifest,audit,output},[{start:0,end:60},{start:60,end:150},{start:150,end:210}]);
  assert.ok((await run()).passed);assert.equal(calls,2);
  assert.equal((await run()).hits,2);assert.equal(calls,2);
  revision++;blocked=true;
  const result=await run();assert.ok(result.deferred&&!result.passed);assert.match(result.reason,/403/);
});
test('首条等待认可期间，自动补料和手动续跑都不能绕过确认',async t=>{
  const dir=await tmp(t),output=path.join(dir,'v'),manifest=path.join(dir,'m');
  await fs.writeFile(output,'x');await fs.writeFile(manifest,JSON.stringify({...task,timeline:[{start:0,end:1}]}));
  const ctx={workspaceId:'A',benchmark:{id:'b'},productionScenes:[],assets:[]};
  const first={...task,manifest,output,awaitingApproval:true,approvalJobId:'batch'};
  const state={...ctx,jobs:[]},saved=[];
  const service=production({state:()=>state,contextFor:async()=>ctx,allowed:()=>true,library:{list:()=>[first],save:async t=>saved.push(...t)},
    submit:async(body,meta,continuation)=>{assert.equal(body.requestedOutputCount,5);return continuation}});
  const recipe=service.recipe({matchingStrategy:'adaptive',originalCoverageRange:true,actionReviewAuthorized:true,productionMode:'original',
    requestedOutputCount:5,variants:[{plan:[],autoMatched:true}]},ctx);
  state.jobs.push({id:'batch',benchmarkId:'b',workspaceId:'A',type:'render-batch',status:'completed',recipe,result:{tasks:[],previews:[first]}});
  assert.ok(!await service.resume('batch',true));assert.ok(!await service.resume('batch'));
  assert.ok(!await service.resume('batch',false,'another'));
  assert.equal(saved.length,0);
  const result=await service.resume('batch',false,'take');assert.equal(result.tasks.length,1);
  assert.equal(status(result.tasks[0]),'合格');assert.equal(saved.length,1);
});
test('合并后的切点复审只回退问题镜头，缺失定位时保守处理',()=>{
  const {repairTargets}=require('../batch-engine');
  const parts=[{start:60,end:120},{start:150,end:210}];
  const run=at=>[...repairTargets({intervals:[{passed:false,targets:[60,150],start:0,end:10,at}]},parts)];
  assert.deepEqual(run(6),[150]);
  assert.deepEqual(run(null),[60,150]);
  assert.equal(status({...task,continuity:{...passed,overall:{...ok,veto:['人物错接']}}}),'待复核');
});
test('V8 五条任务只出首条，连贯性未通过时试两轮备用后恢复原画',async t=>{
  const {batch}=require('../batch-engine');
  const {layout,checkCoverage}=require('../original-production');
  const dir=await tmp(t);
  for(const failures of [0,1,3]){
    const scenes=Array.from({length:5},(_,i)=>({id:'s'+i,start:i*4,end:i*4+4,text:'这款产品',visualDescription:'手持产品展示',timingSource:'subtitle-sampling',subtitleText:'这款产品'}));
    const assets=Array.from({length:5},(_,i)=>({id:'a'+i,name:'同款'+i,path:__filename,enabled:true,duration:4,segments:[{start:0,end:4,action:'产品展示',description:'手持同款遮瑕液展示笔身',overlay:false}]}));
    const context={productionScenes:scenes,benchmark:{id:'b',path:'ref',duration:20,cutTimes:[4,8,12,16]},assets,originalLocks:[]};
    const matched=matchScenes(scenes,assets,{original:true,automatic:true,rebuildSubtitles:true,useOriginalTiming:true});
    const seen=[];
    const store={classify:async()=>new Map(),cached:async()=>undefined,controller:governor(),review:async()=>({evidence:{result:'产品展示'}}),
      continuity:{source:async()=>scenes.map((s,i)=>({start:s.start*30,end:s.end*30,type:i===1?'product':'speaker',script:s.text})),
      review:async()=>seen.length<=failures?{passed:false,reason:'字幕冲突',intervals:[{passed:false,targets:[120],at:5}]}:passed}};
    const result=await batch({body:{matchingStrategy:'adaptive',replacementTargetPercent:20,requestedOutputCount:5,_jobId:'j'},context,matched,report:async()=>{},store,
      pictures:{compare:async()=>'different',duplicatesOriginal:async()=>false},cache:{subtitleStyles:new Map()},readStyles:async(b,r,items)=>Object.fromEntries(items.map(i=>[i.key,{verified:true,renderFont:{}}])),
      total:600,render:async(plan,verified)=>{
        const parts=layout(plan,context,{rebuildSubtitles:true});
        await verified.validate(parts);
        seen.push(parts.find(p=>p.item)?.item.asset.id);
        const manifest=path.join(dir,'m'+seen.length);
        await fs.writeFile(manifest,'{}');
        return {output:'export',manifest,replacementCoverage:checkCoverage(parts,{replacementTargetPercent:20,replacementPreview:verified.diagnostic}),diagnosticPreview:verified.diagnostic};
      }});
    assert.equal(result.tasks.length,0);
    assert.equal(result.previews.length,1,JSON.stringify(result.failures));
    assert.equal(seen.length,1+failures,JSON.stringify(seen));
    assert.equal(new Set(seen).size,seen.length);
    assert.equal(status(result.previews[0]),failures===3?'检查版':'待确认');
    if(failures===3)assert.equal(seen.at(-1),undefined);
  }
});
test('校正短句识别出的孤立字体，不改变关键词色和原句位置',()=>{
  const {harmonizeCaptions}=require('../original-production');
  const cues=['A','B','A'].map((fontFamily,i)=>({text:'测试'+i,sampleStart:i,sampleEnd:i+1,style:{fontFamily,fontFile:fontFamily,fontWeight:600,
    outline:i===1?.15:.10,verified:true,x:.5,y:.7+i*.01,size:.04,highlights:i===1?[1]:[]}}));
  harmonizeCaptions([{cues}]);
  assert.equal(cues[1].style.fontFile,'A');assert.equal(cues[1].style.y,.71);
  assert.deepEqual(cues[1].style.highlights,[1]);assert.equal(cues[1].style.outline,.10);
});
test('统计可用时长优先最大帧数，保留原有好镜头的加分不能缩短预估',()=>{
  const {schedules}=require('../adaptive-planner');
  const groups=['a','b'].map((key,i)=>({start:i*120+60,end:i*120+120,action:i,length:60,priority:1,
    preferred:'a',approved:[{uid:key,key,score:95,interval:{key,start:0,end:60}}]}));
  assert.equal(schedules(groups,400,{lower:0,upper:100,target:100})[0].frames,120);
});
test('全片否决定位在未改动的原画中，保留否决并停止返工远处的镜头',()=>{
  const {repairTargets}=require('../batch-engine');
  const targets=at=>[...repairTargets({intervals:[],overall:{passed:false,at}},[{start:1096,end:1264}])];
  assert.deepEqual(targets(56),[]);
  assert.deepEqual(targets(null),[]);
  assert.deepEqual(targets(42.15),[1096]);
});
test('实际出片出现自相矛盾的否决，独立裁决必须引用本次实际取样帧，不能用空证据放行',async t=>{
  for(const proofFrames of [[],[60,149],[149,60],[60,9999]]){
    const root=await tmp(t),output='export.mp4',manifest=path.join(root,'m'),audit=path.join(root,'a');
    await fs.writeFile(manifest,JSON.stringify({originalAudio:true,timeline:[{start:2,end:5,sourceId:'a',sourceStart:0}]}));
    await fs.writeFile(audit,JSON.stringify({frames:210,cadence_ok:true,audio_payload_unchanged:true,suspect_frames:[]}));
    let calls=0;
    const r=reviewer({root,model:'test',apiKey:'test',controller:governor(),
      readFrames:async(file,ns)=>ns.map(n=>Buffer.from('shot'+n)),
      request:async()=>{
        const response=[{...vote,veto:['字幕冲突'],reason:'没有字幕冲突'}, {...vote,proofFrames}, vote][calls++];
        return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(response)}}]})};
      }});
    const inspect=()=>r.review({}, {manifest,audit,output},[{start:0,end:60},{start:60,end:150},{start:150,end:210}]);
    const result=await inspect(),ok=proofFrames[0]===60&&proofFrames[1]===149;
    assert.equal(result.passed,ok,JSON.stringify(result));
    await inspect();assert.equal(calls,ok?3:2);
  }
});
