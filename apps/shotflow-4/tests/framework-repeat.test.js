'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {framework}=require('../public/replacement-budget');
const {qualifies,createPictureReview}=require('../picture-review');
const {clock,comparisonLine}=require('../creator-clock');
const {shortlist,estimate,jointSelection,canUse,slotCounts,schedules}=require('../adaptive-planner');
const {pack}=require('../batch-pictures');
const {scarceWindows}=require('../production-capacity');
const {search}=require('../joint-planner');
const band=framework({original:70,pair:80},3000);
const kept=(start,end)=>({start,end,replaced:false,file:'reference',sourceStart:start});
const changed=(start,end,file,overrides={})=>({start,end,replaced:true,file,sourceStart:0,origin:file,originStart:0,...overrides});
const ref=[kept(0,3000)];
const film=(file,n=900)=>[kept(0,600),changed(600,600+n,file),kept(600+n,3000)];
function footage(rendered=new Map()){
  const reads=new Map(),images=new Map();
  function image(name){
    if(!images.has(name)){
      let value=17;
      for(const ch of name)value=(Math.imul(value,31)+ch.codePointAt(0))>>>0;
      images.set(name,Buffer.from(Array.from({length:576},()=>{
        value=(Math.imul(1664525,value)+1013904223)>>>0;
        return value>>>24;
      })));
    }
    return images.get(name);
  }
  const review=createPictureReview({ffmpeg:'fixture',run:async(_,args)=>{
    const file=args[args.indexOf('-i')+1],count=Number(args[args.indexOf('-frames:v')+1]);
    const offset=Math.round(5*Number(args[args.indexOf('-ss')+1]));
    reads.set(file,(reads.get(file)||0)+1);
    const frames=Array.from({length:count},(_,i)=>{
      if(rendered.has(file)){
        const at=(i+offset)*6;
        return image(rendered.get(file).find(e=>e.start<=at&&at<e.end)?.file||'reference');
      }
      if(file==='alias')return image('A');
      if(file==='old-slot')return image('reference');
      if(file==='moving'||file==='slower')return image('s'+Math.floor((offset+i)*(file==='moving'?1:.96)));
      if(file==='faster')return image('s'+Math.floor((offset+i)*1.5));
      if(file==='mix')return image(i<50?'reference':'X');
      if(file==='output')return image(offset+i>=100&&offset+i<295?'A':'reference');
      return image(file);
    });
    return {code:0,stdout:Buffer.concat(frames)};
  }});
  return {...review,reads};
}
function group(start,n,ids,creator=false){
  const options=ids.map((id,i)=>({key:id,uid:id,pos:0,min:0,max:0,score:98-i%5,
    asset:{id,path:id,creatorAudio:creator,quality:95,duration:n/30},interval:{key:id,start:0,end:n/30}}));
  return {start,end:start+n,length:n,action:start,approved:options,choices:options,pending:[],failed:[],variant:'full'};
}
test('两种重复上限用整片时间和精确帧数，100% 也不交付原片副本',()=>{
  assert.deepEqual([band.lo,band.goal,band.hi,band.pairLo],[900,900,3000,600]);
  assert.equal(qualifies({frames:900,actions:1},band,'original'),true);
  assert.equal(qualifies({frames:899,actions:4},band,'original'),false);
  assert.equal(qualifies({frames:600,actions:1},band),true);
  assert.equal(qualifies({frames:599,actions:4},band),false);
  assert.equal(qualifies({frames:600,actions:1}),false);
  assert.equal(framework({original:70,pair:80},3001).lo,901);
  assert.equal(framework({original:0,pair:100},3001).pairLo,1);
  assert.equal(framework({original:100,pair:0},3001).lo,1);
  for(const x of [-1,101,1.1,'80',null,undefined])assert.throws(()=>framework({original:80,pair:x},3000));
  assert.throws(()=>framework({original:80,pair:60},0));
});
test('未改区和锁定计作重复，只有实际换画才计入差异，改名无效',async()=>{
  const p=footage();
  const d=await p.detail(ref,film('A'),band);
  assert.deepEqual([d.frames,d.sharedFrames,d.repeatPercent],[900,2100,70]);
  assert.equal(qualifies(d,band,'original'),true);
  assert.equal((await p.detail(ref,film('mix'),band)).frames,600);
  assert.equal((await p.detail(ref,film('old-slot'),band)).frames,0);
  assert.equal((await p.detail(film('A'),film('alias'),band)).frames,0);
  assert.equal((await p.detail(film('A'),film('B'),band)).frames,900);
  assert.equal(p.reads.get('reference'),1);
  await assert.rejects(()=>p.detail(ref,film('A').slice(1),band),/时间线/);
});
test('同一来源移位、变速和重命名重编码不能增加画面差异，同类整段同批不复用',async()=>{
  const p=footage();
  const first=[changed(0,900,'A'),changed(900,1800,'B'),kept(1800,3000)];
  const moved=[changed(0,900,'B'),changed(900,1800,'alias'),kept(1800,3000)];
  assert.equal((await p.detail(first,moved,band)).frames,0);
  const second=[kept(0,900),changed(900,1800,'slower',{mediaFrames:936}),kept(1800,3000)];
  const original=[changed(0,900,'moving'),kept(900,3000)];
  assert.ok((await p.detail(original,second,band)).frames<=912);
  const faster=[changed(0,900,'faster',{mediaFrames:600}),kept(900,3000)];
  assert.equal((await p.detail(original,faster,band)).frames,0);
  const part=(start,id)=>({start,end:start+900,origin:id,id:start,c:group(start,900,[id],true).choices[0]});
  const d=estimate([part(0,'A')],[part(900,'A')],band);
  assert.equal(d.frames,900);assert.equal(d.duplicateTake,true);assert.equal(qualifies(d,band),false);
  first[0].wholeTake=true;moved[1].wholeTake=true;moved[0].file='C';moved[0].origin='C';
  const reused=await p.detail(first,moved,band);
  assert.equal(reused.frames,900);assert.equal(reused.duplicateTake,true);assert.equal(qualifies(reused,band),false);
});
test('10 秒换 13 秒或 8 秒均按原片 10 秒计，渲染后的后续画面按新时间取样',async()=>{
  const p=footage();
  for(const frames of [390,240]){
    const t=clock([{start:600,end:900,frames}]);
    const line=comparisonLine(film('A',300),t,undefined,band);
    assert.equal(line[1].mediaFrames,frames);assert.equal(line[1].end,900);
    assert.equal((await p.detail(ref,line,band)).frames,300);
  }
  const t=clock([{start:600,end:1500,frames:1170}]);
  const actual=comparisonLine(film('A'),t,'output',band);
  assert.equal(actual[2].sourceStart,1770);
  assert.equal((await p.detail(ref,actual,band)).frames,900);
});
test('普通素材连续复用由两两重复控制，整段沿用单次限制，同片不重复',()=>{
  const fixed=group(0,300,['fixed']),varied=group(300,600,Array.from({length:10},(_,i)=>'v'+i));
  const groups=[fixed,varied];
  const rows=shortlist(groups,3000,band,10,[]);
  const selected=jointSelection(groups,rows,[],10,band);
  assert.equal(selected.length,10);
  assert.equal(scarceWindows(groups,3000,band,10).length,0);
  const counts=slotCounts(selected);
  assert.equal(canUse(groups,selected[0],counts,3,band),true);
  assert.equal(canUse(groups,selected[0],counts,3),false);
  fixed.choices[0].asset.creatorAudio=true;
  assert.equal(jointSelection(groups,rows,[],10,band).length,1);
  const bad=[group(0,450,['same']),group(450,450,['same'])];
  assert(!schedules(bad,3000,band).some(r=>r.pass));
  assert(!search(bad,3000,band).some(r=>r.pass));
  const required=[group(600,900,['A','B']),{...group(1600,1000,['C']),locked:true}];
  const [gap]=scarceWindows(required,3000,band,10);
  assert.deepEqual([gap.minimumSources,gap.origins],[10,2]);
  assert(schedules(required,3000,band).every(row=>!row.picks[1]));
  assert(search(required,3000,band).every(row=>!row.picks[1]));
});
test('60 秒原片按 90% 双上限，同位置一个 6 秒高质量动作可达标，不强制错位或多换镜头',async()=>{
  const policy=framework({original:90,pair:90},1800);
  const groups=[group(0,180,['A','B']),group(480,180,['D'])];
  groups[1].choices[0].score=88;
  const rows=shortlist(groups,1800,policy,2,[]);
  const chosen=jointSelection(groups,rows,[],2,policy);
  assert.deepEqual(chosen.map(r=>r.key),['A|-','B|-']);
  assert.equal(jointSelection(groups,rows,[],2).length,1);
  assert.ok(search(groups,1800,policy,[chosen[0].picks]).some(r=>r.pass&&r.frames===180&&r.picks[0]?.key==='B'));
  const result=await pack({groups,rows,goal:2,approved:[],total:1800,band:policy,benchmark:{path:'reference'},
    story:[],pictures:footage()});
  assert.deepEqual(result.picks.map(r=>r.key),['A|-','B|-']);
});
test('微调速尚未转码时只读原始输入，渲染复查使用输出文件和原素材的完整帧区间',async()=>{
  const p=footage(),g=group(600,900,['A']),c=g.approved[0];
  const {timeline}=require('../joint-planner');
  c.asset.path=null;c.asset.micro={source:{path:'A'},min:30,frames:885};
  c.interval={key:'A',start:1,end:30.5};
  const raw=timeline([g],[c],{path:'reference'},3000);
  const preview=comparisonLine(raw,clock([]),undefined,band);
  assert.equal(preview[1].file,'A');assert.equal(preview[1].sourceStart,30);
  assert.equal(preview[1].mediaFrames,885);
  assert.equal((await p.detail(ref,preview,band)).frames,900);
  const actual=comparisonLine(raw,clock([]),'output',band);
  assert.deepEqual([actual[1].file,actual[1].sourceStart,actual[1].mediaFrames,actual[1].originFrames],['output',600,900,885]);
});
const verified={passed:true,score:95,veto:[],uncertain:false};
const continuity={version:'continuity-8.0',passed:true,score:95,technical:true,duplicateCheck:true,originalAudio:true,
  overall:verified,intervals:[verified]};
const coverage={repeatPolicy:band.repeatPolicy,passed:true,originalRepeatPercent:70,distinctOriginalFrames:900,totalFrames:3000,pairCount:0};
test('复核记录残缺、与原片重复超限或成片间重复超限时不能交付，旧成片保持旧口径',()=>{
  const {status}=require('../public/delivery');
  const grade=fields=>status({continuity,replacementCoverage:{...coverage,...fields}});
  assert.equal(grade({}),'合格');
  assert.equal(grade({repeatPolicy:undefined,distinctOriginalFrames:0}),'合格');
  assert.equal(grade({distinctOriginalFrames:899}),'检查版');
  assert.equal(grade({originalRepeatPercent:undefined}),'检查版');
  assert.equal(grade({pairCount:1}),'检查版');
  assert.equal(grade({pairCount:undefined}),'检查版');
  assert.equal(grade({pairCount:1,maxPairRepeatPercent:80,minimumDifferenceSeconds:20}),'检查版');
  assert.equal(grade({pairCount:0,minPairDifferenceFrames:600}),'检查版');
  assert.equal(grade({maxPairRepeatPercent:81}),'检查版');
  assert.equal(grade({pairCount:1,maxPairRepeatPercent:80,minPairDifferenceFrames:600}),'合格');
  assert.equal(grade({pairCount:1,maxPairRepeatPercent:80,minPairDifferenceFrames:599}),'检查版');
});
test('续做整段变长与微调速资产还原双方时钟和真实来源，不能切换阈值复用旧审核',async t=>{
  const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
  const {restore}=require('../output-library');
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'framework-restore-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const output=path.join(dir,'v.mp4'),manifest=path.join(dir,'record.json');
  const assets=[{id:'whole',enabled:true,creatorAudio:true,duration:13},
    {id:'micro',enabled:true,source:{name:'take',start:2}}];
  const ctx={assets,frameworkMode:true,repeatPolicy:band.repeatPolicy};
  await fs.writeFile(output,'ok');
  await fs.writeFile(manifest,JSON.stringify({replacementCoverage:coverage,continuity,timeline:[
    {start:0,end:13,refStart:0,refEnd:300,sourceId:'whole',audioSource:'creator',sourceStart:0},
    {start:13,end:33,refStart:300,refEnd:900,sourceId:'micro',sourceStart:1,sourceFrames:590},
    {start:33,end:103,refStart:900,refEnd:3000}]}));
  const tasks=[{output,manifest,continuity,replacementCoverage:coverage}];
  const {actual,row}= (await restore(tasks,[],ctx)).approved[0];
  assert.deepEqual(actual.map(p=>[p.end,p.sourceStart,p.mediaFrames]),[[300,0,390],[900,390,600],[3000,990,2100]]);
  assert.equal(actual[0].wholeTake,true);
  assert.deepEqual([actual[1].originStart,actual[1].originFrames],[90,590]);
  assert.equal(row.parts[1].c.interval.end,3+590/30);
  await assert.rejects(restore(tasks,[],{...ctx,repeatPolicy:{original:60,pair:80}}),/重复度/);
  const record=JSON.parse(await fs.readFile(manifest,'utf8'));
  Object.assign(record.replacementCoverage,{pairCount:1,maxPairRepeatPercent:80,minPairDifferenceFrames:600});
  await fs.writeFile(manifest,JSON.stringify(record));
  await assert.rejects(restore(tasks,[],ctx),/两两重复度/);
  record.pairChecks=[{frames:600,repeatPercent:80,duplicateTake:true}];
  await fs.writeFile(manifest,JSON.stringify(record));
  await assert.rejects(restore(tasks,[],ctx),/两两重复度/);
  record.pairChecks[0].duplicateTake=false;
  await fs.writeFile(manifest,JSON.stringify(record));
  assert.equal((await restore(tasks,[],ctx)).approved.length,1);
});
test('十条一组对原片检查 10 次，再互查 45 对，先排除与原片视觉相同的候选',async()=>{
  const p=footage(),groups=[group(600,900,['old-slot',...Array.from({length:10},(_,i)=>'f'+i)])];
  const rows=shortlist(groups,3000,band,10,[]);
  const options={groups,rows,goal:10,approved:[],total:3000,band,benchmark:{path:'reference'},story:[],pictures:p};
  const result=await pack(options);
  assert.equal(result.picks.length,10);
  assert.equal(result.stats.compared,45);
  assert.equal(result.stats.originalCompared,11);
  assert.equal(result.stats.originalRejected,1);
  assert.ok(result.picks.every(pick=>pick.picks[0].key!=='old-slot'));
  const clean=await pack({...options,rows:result.picks});
  assert.equal(clean.stats.originalCompared,10);
  assert.equal(clean.stats.compared,45);
});

test('实际解码验证同画面重新压缩和整段插入后的差异时长',{skip:process.env.SHOTFLOW_MEDIA_TESTS!=='1'},async t=>{
  const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
  const exec=require('node:util').promisify(require('node:child_process').execFile);
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'framework-repeat-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const input=path.join(dir,'input.mp4'),output=path.join(dir,'output.mp4'),alias=path.join(dir,'copy.mp4');
  const make=(args,out)=>exec('ffmpeg',['-loglevel','error',...args,'-threads','1','-c:v','libx264','-pix_fmt','yuv420p',out]);
  await make(['-f','lavfi','-i','testsrc2=s=160x288:r=30:d=10'],input);
  await make(['-i',input,'-vf','eq=brightness=0.01'],alias);
  await make(['-i',input,'-f','lavfi','-i','color=black:s=160x288:r=30:d=4',
      '-filter_complex','[0:v]trim=end=2,setpts=PTS-STARTPTS[a];[0:v]trim=start=5,setpts=PTS-STARTPTS[b];[a][1:v][b]concat=n=3:v=1:a=0'],output);
  const review=createPictureReview({ffmpeg:'ffmpeg',run:async(cmd,args)=>({code:0,...await exec(cmd,args,{encoding:'buffer'})})});
  const policy=framework({original:70,pair:80},300);
  const source=[{...kept(0,300),file:input}];
  const mapped=comparisonLine([kept(0,60),changed(60,150,'new'),kept(150,300)],
    clock([{start:60,end:150,frames:120}]),output,policy);
  const edit=await review.detail(source,mapped,policy);
  assert.equal(edit.frames,90);assert.equal(edit.repeatPercent,70);
  assert.equal((await review.detail(source,[changed(0,300,alias)],policy)).frames,0);
});

async function runBatch(t,failTrial=0){
  const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
  const {batch}=require('../batch-engine');
  const ranges=require('../source-ranges');
  const {matchScenes}=require('../storyboard');
  const {layout,checkCoverage}=require('../original-production');
  const {status}=require('../public/delivery');
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'framework-joint-')),old=process.env.SHOTFLOW_V11;
  process.env.SHOTFLOW_V11='1';
  t.after(async()=>{
    if(old==null)delete process.env.SHOTFLOW_V11;else process.env.SHOTFLOW_V11=old;
    await fs.rm(dir,{recursive:true,force:true});
  });
  t.mock.method(require('../ph10-mode'),'isStudio',ctx=>ctx.workspaceId==='遮瑕液');
  const total=3000,repeatPolicy=band.repeatPolicy;
  const scenes=Array.from({length:10},(_,i)=>({id:'s'+i,start:i*10,end:i*10+10,text:'这款产品',visualDescription:'手持产品展示',
    timingSource:'subtitle-sampling',subtitleText:'这款产品',contentJoin:false,contentJoinSource:'manual',retainOriginal:i>=8}));
  const assets=Array.from({length:15},(_,i)=>({id:'a'+i,name:'同款'+i,path:path.join(dir,i+'.mp4'),enabled:true,duration:10,
    segments:[{start:0,end:10,action:'产品展示',description:'手持同款遮瑕液展示笔身',overlay:false}]}));
  await Promise.all(assets.map(a=>fs.writeFile(a.path,a.id)));
  const context={productionScenes:scenes,benchmark:{id:'b',path:'reference',duration:100,cutTimes:scenes.slice(1).map(s=>s.start)},
    assets,originalLocks:scenes.filter(s=>s.retainOriginal),workspaceId:'遮瑕液',workspaceName:'遮瑕液',materialScope:'all',
    frameworkMode:true,creatorSegments:true,repeatPolicy,
    story:scenes.map(s=>({...s,type:'product',script:s.text,visual:s.visualDescription,start:s.start*30,end:s.end*30,join:false}))};
  const matched=matchScenes(scenes,assets,{original:true,automatic:true,rebuildSubtitles:true,useOriginalTiming:true});
  const catalog=ranges.catalog(context,[],total);
  const replacementBudget=ranges.select(context,{repeatPolicy},catalog,true);
  const body={matchingStrategy:'adaptive',replacementBudget,repeatPolicy,replacementBasis:'replaceable',
    replacementTargetPercent:30,requestedOutputCount:10,previewPolicy:'joint',resolution:'720',_jobId:'j'};
  const rendered=new Map(),pictures=footage(rendered);
  let calls=0,previews=0,reviews=0,denied;
  const store={classify:async()=>new Map(),cached:async()=>({evidence:{result:'产品展示'}}),
    controller:require('../vision-runtime').governor(),review:async()=>{calls++;throw Error('意外调用外部服务')},
    continuity:{source:async()=>context.story,preview:async(ctx,edits)=>{
      previews++;
      if(failTrial===previews){
        denied=edits[0];
        const {start,end}=denied,reason='涂抹动作被截断';
        return {stage:'splice',version:'splice-v9.0',passed:false,reason,intervals:[
          {passed:false,score:78,veto:['动作截断'],reason,targets:[start],start:start/30,end:end/30,at:start/30}]};
      }
      if(denied)assert(!edits.some(e=>e.id===denied.id&&e.start===denied.start));
      return {stage:'splice',version:'splice-v9.0',passed:true,intervals:[verified]};
    },review:async()=>{reviews++;return continuity}}};
  const result=await batch({body,context,matched,report:async()=>{},store,total,pictures,
    cache:{persistent:{},subtitleStyles:new Map(),checkSpace:async()=>{}},
    readStyles:async(b,r,items)=>Object.fromEntries(items.map(i=>[i.key,{verified:true,renderFont:{}}])),
    render:async(plan,checks)=>{
      const parts=layout(plan,context,{rebuildSubtitles:true,safeEdges:checks.safeEdges});
      await checks.validate(parts);
      assert.ok(parts.every(p=>!p.item||p.end<=2400));
      const edits=parts.filter(p=>p.item).map(p=>({start:p.start,end:p.end,id:p.item.asset.id,file:p.item.asset.path}));
      const splice=await checks.preview(edits);
      if(!splice.passed)return {trialOnly:true,splice};
      await checks.beforeFull();
      checks.usedClip(true);
      const output='video'+rendered.size,manifest=path.join(dir,output+'.json');
      rendered.set(output,edits);
      const replacementCoverage=checkCoverage(parts,body);
      const pairChecks=await checks.after(output,replacementCoverage);
      await fs.writeFile(manifest,JSON.stringify({timeline:edits.map(e=>({sourceId:e.id,start:e.start/30,end:e.end/30})),
        replacementCoverage,pairChecks,splice}));
      return {output,id:output,manifest,splice,replacementCoverage};
    }});
  assert.deepEqual(result.failures,[]);
  assert.deepEqual([result.tasks.length,result.previews.length,calls,previews,reviews,rendered.size],
    [10,0,0,failTrial?11:10,10,10],result.stats.stopReason);
  assert.equal(result.pairs.length,45);
  assert.equal(new Set(result.pairs.map(d=>d.left+'-'+d.right)).size,45);
  assert.ok(result.pairs.every(d=>d.frames>=600&&d.repeatPercent<=80));
  for(const [i,task] of result.tasks.entries()){
    assert.equal(status(task),'合格');
    const c=task.replacementCoverage;
    assert.equal(c.pairCount,i);
    assert.ok(c.distinctOriginalFrames>=900&&c.originalRepeatPercent<=70&&c.maxPairRepeatPercent<=80);
  }
  return result;
}
test('模拟本地全流程，100 秒锁尾 20 秒，按 70% 和 80% 一次交付十条并复核全部 45 对',async t=>{
  const result=await runBatch(t);
  assert.equal(result.repairs.length,0);
});
test('第二条被预审否决，跳过有问题的剪点，改用其他已审组合，仍交付十条且只合成十次',async t=>{
  const result=await runBatch(t,2);
  assert.equal(result.repairs.length,1);
  assert.equal(result.repairs[0].versionNumber,2);
  assert.match(result.repairs[0].action,/改用已审备选|优先其他组合/);
  assert.equal(result.stats.pipeline.skippedEncodes,1);
  assert.equal(result.stats.pipeline.fullAttempts,10);
});
