'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const os=require('node:os'),path=require('node:path'),fs=require('node:fs/promises');
const v9=require('../production-v9');
const {limit,windowParts,renderer}=require('../splice-preview');
const {reviewer,status,grade,VERSION}=require('../continuity');
const {governor}=require('../vision-runtime');
const {batch}=require('../batch-engine');
const {matchScenes}=require('../storyboard');
const {layout,checkCoverage}=require('../original-production');
const {estimate}=require('../adaptive-planner');
const {qualifies}=require('../picture-review');
const tmp=async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'shotflow-v9-test-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  return dir;
};
const vote={scores:[25,25,20,15,10,5],veto:[],uncertain:false,reason:'完整动作和自然衔接'};
const ok=grade(vote);
const pass={version:VERSION,technical:true,originalAudio:true,duplicateCheck:true,passed:true,score:100,overall:ok,intervals:[ok]};
const ready={stage:'splice',version:'splice-v9.0',passed:true,intervals:[ok]};
test('旧页面与历史参数统一使用当前产品全库，保留旧记录的范围识别',()=>{
  for(const materialScope of ['ph','all','local-ph',undefined])assert.equal(v9.scopeFor({materialScope},'遮瑕液'),'all');
  assert.equal(v9.scopeFor({},'其他'),'all');
  assert.throws(()=>v9.scopeFor({materialScope:'other'},'其他'));
  const ph={file:'/a/322-【PH】1.mp4',name:'【PH】1.mp4'};
  assert.ok(v9.inScope({source:ph},'ph'));
  for(const entry of [{name:'X【PH】.mp4'},{source:{...ph,name:'【X】1.mp4'}},{name:'【PH】1.mp4',source:{}},
    {name:ph.name,path:'/a/X.mp4'},{source:ph,creatorAudio:true}])assert.equal(v9.inScope(entry,'ph'),false);
});
test('编码缓存跨任务复用，画面和字幕变化、损坏、失败写入均不可命中旧编码',async t=>{
  const dir=await tmp(t),input=path.join(dir,'in');
  await fs.writeFile(input,'src');
  const id=await v9.fingerprint(input);
  let writes=0;
  const encode=async file=>{writes++;await fs.writeFile(file,'ok')};
  const signature=[id,100,200,720,'字幕1'];
  const a=await v9.segments(dir);
  const [one,two]=await Promise.all([a.obtain(signature,encode),a.obtain(signature,encode)]);
  assert.equal(writes,1);assert.ok(!one.hit&&two.hit);
  const b=await v9.segments(dir);
  assert.ok((await b.obtain(signature,encode)).hit);
  await fs.writeFile(one.file,'corrupt');
  const c=await v9.segments(dir);
  assert.ok(!(await c.obtain(signature,encode)).hit);
  assert.ok(!(await c.obtain([...signature,'字幕2'],encode)).hit);
  await fs.writeFile(input,'new input');
  assert.notDeepEqual(id,await v9.fingerprint(input));
  await assert.rejects(c.obtain(['err'],async()=>{throw Error('中断')}));
  assert.ok(!(await c.obtain(['err'],encode)).hit);
  await v9.trim(dir,0);
  assert.deepEqual(await fs.readdir(dir),['in']);
});
test('磁盘余量与基于历史的预计时间，不采用其他范围或暂停记录',()=>{
  assert.throws(()=>v9.checkSpace(v9.budget(5991,'1080',1)),{code:'ENOSPC'});
  const ctx={benchmark:{duration:20},workspaceId:'X',materialScope:'ph'};
  const job={status:'completed',workspaceId:'X',recipe:{engine:9,resolution:'720',materialScope:'ph'},
    result:{stats:{totalFrames:600,ai:{elapsedMs:30000},pipeline:{finished:2}}}};
  assert.deepEqual(v9.history([job],ctx,'720',4),{samples:1,seconds:60});
  assert.equal(v9.history([job],ctx,'1080',4),null);
  job.result.stats.pipeline.paused='空间不足';assert.equal(v9.history([job],ctx,'720',4),null);
  const {info,refresh}=v9.pipeline(5,1);assert.equal(info.limit,12);assert.equal(info.perVersionLimit,3);
  info.encoded=3;info.reused=2;refresh();assert.equal(info.cachePercent,40);
});
test('局部试剪使用绝对帧，截入已有字幕时还原字幕时钟，本地并行上限为 2',async()=>{
  const parts=windowParts([{start:0,end:120,item:{asset:{path:'a'},sourceStart:3},cues:[{}]},{start:120,end:220}],{start:60,end:150},{path:'b'},()=>'caption');
  assert.deepEqual(parts,[{seek:5,offset:60,file:'a',ass:'caption',length:60},{seek:4,offset:0,file:'b',ass:null,length:30}]);
  assert.throws(()=>windowParts([],{start:0,end:1}),/缺帧/);
  let active=0,max=0;const gate=limit(2);
  await Promise.all(Array.from({length:6},()=>gate(async()=>{active++;max=Math.max(active,max);await new Promise(r=>setTimeout(r,1));active--})));
  assert.equal(max,2);
});
test('豆包预审有独立凭据，画面、口播、相邻镜头变化触发重审，断网与人工锁定不可交付',async t=>{
  const root=await tmp(t);
  let calls=0,revision=0,blocked=false;
  const r=reviewer({root,model:'test',apiKey:'test',controller:governor(),readFrames:async(file,ns)=>{
    assert.equal(file,'window');return ns.map(n=>Buffer.from(revision+'-'+n));
  },request:async()=>{
    calls++;
    return blocked?{ok:false,status:403}:{ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(vote)}}]})};
  }});
  const ctx={productionScenes:[{start:0,end:8,text:'试色'}],story:[{start:0,end:90},{start:90,end:150},{start:150,end:240}]};
  const run=()=>r.preview(ctx,[{start:90,end:150}],async g=>({file:'window',key:'k'}),[]);
  assert.ok((await run()).passed);assert.equal((await run()).hits,1);assert.equal(calls,1);
  ctx.productionScenes[0].text='新口播';await run();
  ctx.story[0].script='新上文';await run();
  revision++;await run();assert.equal(calls,4);
  revision++;blocked=true;const fail=await run();assert.ok(fail.deferred&&!fail.passed);assert.match(fail.reason,/403/);
  ctx.productionScenes[0].locked=true;await assert.rejects(run(),/保护/);
  const task={pipelineVersion:9,replacementCoverage:{passed:true},continuity:pass};
  for(const splice of [fail,undefined,{...ready,intervals:[{...ok,score:89}]}])assert.equal(status({...task,splice}),'待复核');
  assert.equal(status({...task,splice:ready}),'合格');
});
async function simulate(dir,{count=5,basisFrames,many=false,refuse=0,unavailable=false,disk=false,continuation,joint=false,reviewFailedAt=0,repairAt=[],hooks={}}={}){
  const scenes=Array.from({length:many?20:5},(_,i)=>({id:'s'+i,start:i*4,end:i*4+4,text:'这款产品',visualDescription:'手持产品展示',
    timingSource:'subtitle-sampling',subtitleText:'这款产品',contentJoin:false,contentJoinSource:'manual',retainOriginal:i>15}));
  const assets=Array.from({length:many?16:5},(_,i)=>({id:'a'+i,name:'同款'+i,path:__filename,enabled:true,duration:4,
    segments:[{start:0,end:4,action:'产品展示',description:'手持同款遮瑕液展示笔身',overlay:false}]}));
  const total=scenes.length*120;
  const context={productionScenes:scenes,benchmark:{id:'b',path:'ref',duration:total/30,cutTimes:scenes.slice(1).map(s=>s.start)},
    assets,originalLocks:scenes.filter(s=>s.retainOriginal)};
  if(hooks.studio)Object.assign(context,{workspaceId:'遮瑕液',workspaceName:'遮瑕液',materialScope:'all'});
  const matched=matchScenes(scenes,assets,{original:true,automatic:true,rebuildSubtitles:true,useOriginalTiming:true});
  const trials=[],outputs=[];let finalReviews=0;
  const store={classify:async()=>new Map(),cached:async cut=>hooks.cached?.(cut),controller:governor(),review:async cut=>{
    hooks.assess?.(cut);return {evidence:{result:'产品展示'}};
  },
    continuity:{source:async()=>scenes.map((s,i)=>({start:s.start*30,end:s.end*30,type:many||i===1?'product':'speaker',script:s.text})),
    preview:async(ctx,edits)=>{
      trials.push(edits[0].id);
      const override=hooks.preview?.(edits,trials.length);
      if(override)return override;
      if(unavailable)return {stage:'splice',passed:false,deferred:true,reason:'HTTP 403',intervals:[]};
      return trials.length<=refuse?{stage:'splice',passed:false,reason:'字幕冲突',intervals:[{passed:false,targets:[120],at:5}]}:ready;
    },review:async()=>{
      finalReviews++;
      const override=hooks.review?.(outputs.at(-1).edits,finalReviews);
      if(override)return override;
      if(repairAt.includes(finalReviews)){
        const {start}=outputs.at(-1).edits[0];
        return {passed:false,technical:true,intervals:[{passed:false,targets:[start],at:start/30}],reason:'字幕冲突'};
      }
      return finalReviews===reviewFailedAt?
      {passed:false,reason:'整片节奏需复核',intervals:[],overall:{passed:false,score:89}}:pass}}};
  const goal=basisFrames?{replacementTargetPercent:30,replacementBasis:'replaceable',
    replacementBudget:require('../public/replacement-budget').compute(30,basisFrames,total)}:{replacementTargetPercent:20};
  const result=await batch({body:{matchingStrategy:'adaptive',...goal,requestedOutputCount:count,previewPolicy:joint?'joint':'first',resolution:'1080',_jobId:'j'},
    continuation,context,matched,report:async()=>{},store,total,cache:{persistent:{},discard:hooks.discard,subtitleStyles:new Map(),checkSpace:async()=>{if(disk)v9.checkSpace(v9.budget(total,1080,1))}},
    readStyles:async(b,r,items)=>Object.fromEntries(items.map(i=>[i.key,{verified:true,renderFont:{}}])),
    pictures:{compare:async()=>'different',duplicatesOriginal:async()=>false,detail:async(a,b)=>{
      if(hooks.detail)return hooks.detail(a,b);
      const parts=z=>z.filter(x=>x.replaced).map(x=>({...x,id:x.group}));
      const d=estimate(parts(a),parts(b));return {...d,seconds:d.frames/30};
    }},
    render:async(plan,verified)=>{
      const parts=layout(plan,context,{rebuildSubtitles:true,safeEdges:verified.safeEdges});
      await verified.validate(parts);
      assert.ok(parts.every(p=>!p.item||p.end<=1920));
      const edits=parts.filter(p=>p.item).map(p=>({start:p.start,end:p.end,id:p.item.asset.id}));
      const splice=verified.preview?await verified.preview(edits):verified.priorTrial;
      if(verified.preview&&!splice.passed)return {trialOnly:true,splice};
      await verified.beforeFull();verified.usedClip(true);verified.usedClip(false);
      const output='output'+(outputs.length+1+(continuation?.tasks.length||0)),manifest=path.join(dir,output);
      if(!verified.diagnostic)await verified.after(output);
      await fs.writeFile(manifest,JSON.stringify({timeline:edits.map(e=>({sourceId:e.id,start:e.start/30,end:e.end/30}))}));outputs.push({edits,output});
      return {output,id:output,manifest,splice,diagnosticPreview:verified.diagnostic,
        replacementCoverage:checkCoverage(parts,{...goal,replacementPreview:verified.diagnostic})};
    }});
  assert.deepEqual(result.failures,[]);
  return {result,trials,outputs,finalReviews,v:result.stats.pipeline};
}
test('预审拦截后最多两轮替代，三次拒绝恢复原画，仅合成一次；AI 服务不可用只留检查版',async t=>{
  const dir=await tmp(t);
  for(const refuse of [0,1,2,3]){
    const {result,trials,outputs,finalReviews,v}=await simulate(dir,{refuse});
    assert.equal(trials.length,Math.min(refuse+1,3));assert.equal(new Set(trials).size,trials.length);
    assert.equal(v.fullAttempts,1);assert.equal(finalReviews,1);assert.equal(outputs.length,1);
    assert.equal(v.repairs,Math.min(refuse,2));assert.equal(v.cachePercent,50);
    assert.equal(status(result.previews[0]),refuse===3?'检查版':'待确认');
    assert.equal(outputs[0].edits.length,refuse===3?0:1);
  }
  const paused=await simulate(dir,{disk:true});
  assert.ok(paused.v.paused);assert.equal(paused.v.fullAttempts,0);assert.equal(paused.trials.length,0);
  const failed=await simulate(dir,{unavailable:true});
  assert.equal(status(failed.result.previews[0]),'待复核');assert.equal(failed.finalReviews,0);
});
test('首条认可后按原批次续剪，同批 5 条执行 10 次成片差异检查，原片锁定不变',async t=>{
  const dir=await tmp(t);
  const pilot=await simulate(dir,{many:true});
  assert.equal(pilot.outputs.length,1);assert.equal(status(pilot.result.previews[0]),'待确认');
  const edited=pilot.outputs[0].edits,parts=edited.map(e=>({...e,id:e.start,origin:e.id}));
  const line=Array.from({length:20},(_,i)=>({start:i*120,end:(i+1)*120,file:'output1',sourceStart:i*120,group:i*120,replaced:edited.some(p=>p.start===i*120)}));
  const next=await simulate(dir,{many:true,continuation:{tasks:[{...pilot.result.previews[0],awaitingApproval:false}],
    approved:[{actual:line,line,row:{parts}}],pairs:[]}});
  assert.equal(next.v.limit,12);assert.equal(next.v.fullAttempts,4);assert.equal(next.finalReviews,4);
  assert.equal(next.result.tasks.length,5);
  assert.ok(next.result.tasks.every(t=>status(t)==='合格'));
  assert.equal(next.result.pairs.length,10);
  assert.ok(next.result.pairs.every(qualifies));
});
test('第二条留检查版，后续三个版本独立尝试，只有合格版本写入差异表',async t=>{
  const d=await tmp(t);
  const {result,v}=await simulate(d,{many:true,joint:true,reviewFailedAt:2});
  assert.equal(result.previews.length,1);
  assert.equal(status(result.previews[0]),'检查版');
  assert.equal(result.tasks.length,4);
  assert.equal(result.pairs.length,6);
  assert.deepEqual(result.pairs.map(p=>[p.left,p.right]),[[1,3],[1,4],[3,4],[1,5],[3,5],[4,5]]);
  assert.deepEqual(v.slots.map(s=>s.stage),['合格','检查版','合格','合格','合格']);
  assert.equal(v.shortage,1);
});
test('十条任务保留逐对检查，合格成片必须经过 45 对复核，接口故障只保留一条待复核',async t=>{
  const d=await tmp(t);
  const {result}=await simulate(d,{many:true,joint:true,count:10});
  assert.equal(result.stats.searchDepth,10);
  assert.equal(result.tasks.length,10);
  assert.equal(result.pairs.length,45);
  assert.ok(result.pairs.every(qualifies));
  const fail=await simulate(d,{many:true,joint:true,count:10,unavailable:true});
  assert.equal(fail.result.tasks.length,0);assert.equal(fail.trials.length,1);
  assert.equal(status(fail.result.previews[0]),'待复核');
});
function workbench(t){
  const old=process.env.SHOTFLOW_V11;
  process.env.SHOTFLOW_V11='1';
  t.after(()=>{if(old==null)delete process.env.SHOTFLOW_V11;else process.env.SHOTFLOW_V11=old});
}
test('动作闪过或衔接生硬直接否决，正常切换、否定句和遮盖效果描述不误判',()=>{
  for(const reason of ['涂抹动作太快，还没完成就切走','产品展示正确，但前后画面衔接不自然','动作未收手就切回','切镜时过渡明显生硬']){
    const high=grade({...vote,reason});
    assert.equal(high.passed,false,reason);
    assert.equal(status({replacementCoverage:{passed:true},continuity:{...pass,overall:{...ok,reason}}}),'检查版');
  }
  for(const reason of ['独立卖点正常切换，未出现衔接不自然','无动作截断、衔接生硬等问题','产品快速展示，动作完整自然','对比明显，无突兀跳切','前后镜头衔接自然，无动作截断',
    '未产生连续动作断裂、换人冒充说话人或同一句字幕重叠','未出现连续说话人被替换、同句字幕重叠残留、产品错配或动作截断','上一句未完成就提前切换新字幕'])
    assert.equal(grade({...vote,reason}).passed,true,reason);
});
test('工作台十条请求：先跳过不合格预审，终审淘汰不占名额，补足十条马上停止',async t=>{
  workbench(t);
  t.mock.method(require('../ph10-mode'),'isStudio',ctx=>ctx.workspaceId==='遮瑕液');
  const dir=await tmp(t),discarded=[],events=[];
  const {result,v,outputs,trials}=await simulate(dir,{count:10,many:true,joint:true,hooks:{
    studio:true,
    cached:cut=>cut.asset.id==='a15'?undefined:{decision:null,evidence:{result:'产品展示'}},
    assess:()=>events.push('review'),
    discard:async x=>discarded.push(x.id),
    preview:(edits,n)=>{
      if(n===1)return {...ready,intervals:[{...ok,reason:'涂抹动作太快，还没完成就切走',targets:[edits[0].start],origin:'edit',at:edits[0].start/30}]};
      if(n===2)return {...ready,passed:false,intervals:[{passed:false,veto:['衔接不自然'],targets:[],reason:'前后衔接生硬'}]};
    },
    review:(edits,n)=>n===2?{...pass,overall:{...ok,reason:'产品展示正确，但前后画面衔接不自然'}}:undefined
  }});
  assert.equal(result.tasks.length,10);
  assert.ok(result.stats.phSearch.remaining>0);
  assert.equal(result.previews.length,0);
  assert.deepEqual(result.tasks.map(x=>x.versionNumber),[1,2,3,4,5,6,7,8,9,10]);
  assert.equal(result.pairs.length,45);
  assert.ok(result.pairs.every(qualifies));
  assert.equal(v.skippedEncodes,2);
  assert.equal(v.blockedCuts,3);
  assert.equal(trials.length,13);
  assert.equal(outputs.length,11);
  assert.deepEqual(discarded,['output2']);
  assert.deepEqual(events,[]);
});
test('工作台已审素材足够时直接切下一套，不给被退镜头补审同位素材',async t=>{
  workbench(t);
  const dir=await tmp(t),calls=[];
  const {result,trials,outputs}=await simulate(dir,{joint:true,many:true,count:1,hooks:{
    cached:cut=>cut.asset.id==='a'+(cut.start/4)%8?{decision:null,evidence:{result:'可用'}}:undefined,
    assess:cut=>calls.push(cut.start),
    preview:(edits,n)=>n===1?{...ready,passed:false,intervals:[{passed:false,origin:'edit',at:edits[0].start/30,
      targets:[edits[0].start],veto:['动作截断'],reason:'涂抹未收手就切回'}]}:undefined
  }});
  assert.equal(result.tasks.length,1);
  assert.equal(trials.length,2);
  assert.equal(outputs.length,1);
  assert.deepEqual(calls,[]);
});
test('工作台唯一方案预审发现断动作时只补审所缺镜头，替代过审后只合成一次',async t=>{
  workbench(t);
  const dir=await tmp(t),calls=[];
  const {result,trials,outputs}=await simulate(dir,{joint:true,count:1,hooks:{
    cached:cut=>cut.asset.id==='a0'?{decision:null,evidence:{result:'可用'}}:undefined,
    assess:cut=>calls.push(cut.start),
    preview:(edits,n)=>n===1?{...ready,passed:false,intervals:[{passed:false,origin:'edit',at:edits[0].start/30,
      targets:[edits[0].start],veto:['动作截断'],reason:'动作尚未结束就切回'}]}:undefined
  }});
  assert.equal(result.tasks.length,1);
  assert.equal(result.previews.length,0);
  assert.equal(trials.length,2);
  assert.notEqual(trials[0],trials[1]);
  assert.equal(outputs.length,1);
  assert.deepEqual(calls,[4]);
});
test('工作台复审分数不足先换方案，缺乏通过结果时只保留已合成的检查版',async t=>{
  workbench(t);
  const dir=await tmp(t);
  const more=await simulate(dir,{joint:true,many:true,reviewFailedAt:2});
  assert.equal(more.result.tasks.length,5);
  assert.equal(more.result.previews.length,0);
  assert.equal(more.result.pairs.length,10);
  const none=await simulate(dir,{count:1,joint:true,hooks:{review:()=>({passed:false,technical:true,reason:'需核对',intervals:[],overall:{score:89,passed:false}})}});
  assert.equal(none.result.tasks.length,0);
  assert.equal(none.result.previews.length,1);
  assert.equal(none.outputs.length,none.finalReviews);
  assert.ok(none.outputs.length<=3);
});
test('工作台连续三次发现衔接问题后恢复原画，不能强制合成已知问题镜头',async t=>{
  workbench(t);
  const dir=await tmp(t);
  const {result,trials,outputs}=await simulate(dir,{joint:true,count:1,hooks:{
    cached:()=>({decision:null,evidence:{result:'产品展示'}}),
    preview:edits=>({...ready,passed:false,intervals:[{passed:false,origin:'edit',targets:[edits[0].start],
      at:edits[0].start/30,veto:['衔接不自然'],reason:'前后切换突兀'}]})
  }});
  assert.equal(trials.length,3);
  assert.equal(new Set(trials).size,3);
  assert.equal(result.tasks.length,0);
  assert.ok(outputs.length<=1);
  assert.ok(outputs.every(x=>!x.edits.length));
  assert.equal(result.repairs.at(-1).action,'恢复原画');
});
test('仅改变 5 秒后，其余原画编码块可复用，分块的首尾无缺帧',()=>{
  const all=v9.blocks([{start:0,end:5991}]);
  const changed=v9.blocks([{start:0,end:900},{start:900,end:1050,item:{assetId:'a'}},{start:1050,end:5991}]);
  assert.equal(all.length,changed.length);
  const reused=changed.filter((x,i)=>!x.item&&x.start===all[i].start&&x.end===all[i].end);
  assert.equal(reused.length,all.length-1);
  assert.equal(changed.reduce((n,x)=>n+x.end-x.start,0),5991);
});
test('续剪不将首条的比例算给新版本，预审未通过的检查版不进入正式交付',async t=>{
  const dir=await tmp(t);
  const prior={id:'pilot',replacementCoverage:{passed:true,passedSeconds:16.8,actualPercent:21},continuity:pass};
  const simulated=await simulate(dir,{many:true,unavailable:true,continuation:{tasks:[prior],approved:[],pairs:[]}});
  assert.equal(simulated.v.newQualified,0);
  assert.equal(simulated.v.slots[0].resumed,true);
  assert.equal(simulated.v.slots[0].percent,21);
  assert.equal(simulated.v.bestNewPercent,20);
  assert.equal(simulated.result.stats.actualFrames,480);
  assert.equal(status(simulated.result.previews[0]),'待复核');
});
test('缺失预审记录、变更素材范围或签名后不能原样续用',async t=>{
  const {restore}=require('../output-library');
  const dir=await tmp(t),output=path.join(dir,'output'),manifest=path.join(dir,'manifest');
  const ctx={materialScope:'ph',assets:[{enabled:true,id:'a',name:'【PH】A',path:'/a',signature:'new'}]};
  const task={manifest,output,matchingStrategy:'adaptive',materialScope:'ph',pipelineVersion:9,splice:ready,replacementCoverage:{passed:true},continuity:pass};
  const row={...task,timeline:[{start:0,end:1,sourceId:'a',sourceSignature:'new',sourceStart:0}]};
  const load=async patch=>{await fs.writeFile(manifest,JSON.stringify({...row,...patch}));return restore([task],[],ctx)};
  await fs.writeFile(output,'ok');assert.equal((await load({})).tasks.length,1);
  await assert.rejects(load({splice:null}),/预审/);await assert.rejects(load({materialScope:'all'}),/范围/);
  await assert.rejects(load({timeline:[{...row.timeline[0],sourceSignature:'stale'}]}),/失效/);
});
test('FFmpeg 局部预审真实拼接前景、替换与后景，输出帧数和顺序准确',async t=>{
  const exec=require('node:util').promisify(require('node:child_process').execFile);
  const {spawnSync}=require('node:child_process');
  if(['ffmpeg','ffprobe'].some(f=>spawnSync(f,['-version']).status!==0))return t.skip('需 FFmpeg 与 FFprobe');
  const dir=await tmp(t),red=path.join(dir,'red.mp4'),blue=path.join(dir,'blue.mp4');
  for(const [file,color] of [[red,'red'],[blue,'blue']])await exec('ffmpeg',['-v','error','-f','lavfi','-i','color='+color+':s=96x160:r=30:d=3','-c:v','libx264','-threads','1',file]);
  let encodes=0;
  const render=renderer({runs:[{start:0,end:30},{start:30,end:60,item:{asset:{path:blue},sourceStart:.5}},{start:60,end:90}],
    benchmark:{path:red},cache:{dir},width:96,height:160,encode:async args=>{encodes++;await exec('ffmpeg',['-v','error','-filter_complex_threads','1',...args])},
    readVideoTimeline:async file=>JSON.parse((await exec('ffprobe',['-v','error','-select_streams','v:0','-show_entries','frame=pts_time','-of','json',file])).stdout).frames.map(f=>+f.pts_time)});
  const window={start:15,end:75};
  const {file}=await render(window);
  assert.equal((await render(window)).file,file);assert.equal(encodes,1);
  const {stdout}=await exec('ffmpeg',['-v','error','-i',file,'-vf','scale=1:1','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{encoding:'buffer'});
  assert.equal(stdout.length,60*3);
  for(let i=0;i<60;i++)assert.equal(stdout[i*3+2]>stdout[i*3],i>=15&&i<45);
});

test('所有已入库镜头按同一规则选用，保留停用、退回、离线和删除限制',async()=>{
  const names=['产品镜头','对比镜头','防水镜头','痛点镜头','转化和美好镜头'];
  const local=names.map((group,id)=>({group,id:'s'+id,path:'/本地/'+group+'/1.mp4',enabled:true}));
  const staged='/data/redcube-sources/遮瑕液/';
  const ph={file:staged+'123456789-【PH】素材.mp4',name:'【PH】素材.mp4'};
  const bad={file:staged+'123456789-【其他】素材.mp4',name:'【PH】素材.mp4'};
  const ctx={workspaceId:'遮瑕液',assets:[...local,{id:'yes',enabled:true,source:ph},
    {id:'old',enabled:true,source:{name:'旧片'}},{id:'no',enabled:true,source:bad,name:'【PH】伪装.mp4'},
    {...local[0],id:'paused',reviewHold:true},{...local[1],id:'offline',offline:true}]};
  await v9.applyScope(ctx,{materialScope:'all'},{blocked:(_,a)=>a.id==='old'});
  assert.deepEqual(ctx.assets.map(a=>a.id),['s0','s1','s2','s3','s4','yes','no']);
  assert.equal(v9.libraryBreakdown(ctx.assets).length,6);
  assert.equal(v9.compatible('local-ph',ctx),true);
  assert.equal(v9.compatible('ph',ctx),true);
  assert.equal(v9.compatible('all',ctx),true);
  assert.equal(v9.compatible('local-ph',{workspaceId:'遮瑕液',materialScope:'ph'}),false);
});

test('按 40 秒可换画面的 30% 组片，交付仅占 80 秒原片的 15%，仍需预审和终审',async t=>{
  const {result,trials,finalReviews}=await simulate(await tmp(t),{many:true,basisFrames:1200,count:1});
  assert.equal(result.stats.replacementBudget.goal,360);
  assert.ok(trials.length>0&&finalReviews>0);
  const task=result.tasks[0];
  assert.equal(status(task),'合格');
  assert.equal(task.replacementCoverage.actualPercent,15);
  assert.equal(task.replacementCoverage.actualOfReplaceablePercent,30);
  assert.equal(task.replacementCoverage.passedSeconds,12);
});

test('前 4 个版本用了 7 次完整合成，第 5 个版本仍有独立合成机会',async t=>{
  const dir=await tmp(t);
  const {v,result}=await simulate(dir,{many:true,joint:true,repairAt:[1,2,3,5]});
  assert.deepEqual(v.slots.map(s=>s.fullAttempts),[3,1,2,1,1]);
  assert.equal(v.fullAttempts,8);
  assert.equal(v.paused,undefined);
  assert.equal(result.previews[0].versionNumber,1);
  assert.equal(status(result.previews[0]),'检查版');
  assert.equal(result.tasks.at(-1).versionNumber,5);
});
test('只补缺失文件时，原有检查版既占用原版本号也不算作合格',async t=>{
  const dir=await tmp(t);
  const preserved=[1,3,4].map(n=>({id:'previous'+n,diagnosticPreview:true,versionNumber:n}));
  const prior={id:'accepted',versionNumber:2,continuity:pass,replacementCoverage:{passed:true}};
  const line=[{file:'prior',start:0,end:2400,replaced:false,group:0,sourceStart:0}];
  const {outputs,v,result}=await simulate(dir,{many:true,joint:true,continuation:{tasks:[prior],
    pairs:[],approved:[{actual:line,line,row:{parts:[]}}],preserved,preservedLines:preserved.map(()=>line)}});
  assert.equal(outputs.length,1);
  assert.equal(v.limit,3);
  assert.equal(v.fullAttempts,1);
  assert.deepEqual(result.previews.map(t=>t.id),preserved.map(t=>t.id));
  assert.deepEqual(result.tasks.map(t=>t.versionNumber),[2,5]);
  assert.equal(v.shortage,3);
  assert.deepEqual(result.pairs.map(p=>[p.left,p.right]),[[2,5]]);
});

test('只补空位时与检查版相差 9 秒会明确报告，按合格数量续做可先做首条，第二条仍须通过差异核验',async t=>{
  const dir=await tmp(t);
  const prior={id:'old',diagnosticPreview:true,versionNumber:1,replacementCoverage:{passed:false}};
  const hooks={detail:async()=>({frames:270,seconds:9,actions:3})};
  const options={joint:true,count:2,many:true,hooks};
  const base={tasks:[],pairs:[],approved:[]};
  const strict=await simulate(dir,{...options,continuation:{...base,preserved:[prior],preservedLines:[[]]}});
  assert.equal(strict.outputs.length,0);
  assert.equal(strict.result.stats.checkConflicts.maxFrames,270);
  assert.match(strict.result.stats.stopReason,/与保留的检查版差异不足/);
  assert.equal(strict.result.previews[0].id,prior.id);
  const retry=await simulate(dir,{...options,continuation:{...base,checks:[prior]}});
  assert.equal(retry.result.tasks.length,1);
  assert.equal(retry.result.tasks[0].versionNumber,1);
  assert.equal(retry.v.shortage,1);
  assert.equal(retry.result.stats.checkConflicts,undefined);
});
