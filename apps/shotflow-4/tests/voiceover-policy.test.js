'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const voiceover=require('../voiceover-policy');
const {indexAssets,rankRanges}=require('../adaptive-windows');
const {grade,reviewer}=require('../continuity');
const {resolve}=require('../playback-policy');
const {conflict}=require('../review-holds');
const {revision,inventory}=require('../output-library');
const {previousCuts}=require('../review-recut');
const {reviewAction}=require('../library-vision');
const {governor}=require('../vision-runtime');
const tmp=async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'jc-voiceover-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));return root;
};
const a={id:'A',path:'demonstration',enabled:true,signature:'s',duration:4,segments:[
  {start:0,end:4,action:'眼下点涂拍开',description:'开口讲解，展示眼下点涂拍匀的效果',speaking:true,overlay:false,complete:true}]};
const hold={id:a.id,signature:a.signature,start:7,end:100,reason:'18 帧复核确认前臂试色时人物持续开口讲解，不能覆盖原片口播'};
const cut={voiceover:true,asset:a,sourceStart:0,benchmark:{path:'origin',duration:4,sourceFingerprint:'reference'},
  script:[{text:'遮黑眼圈',visual:'眼下点涂'}],start:0,end:4};
const lip={scores:[24,23,19,14,9,5],uncertain:false,reason:'演示者持续说话，与原片旁白存在口型错位',veto:['口型错位'],issueFrame:602,origin:'edit'};
const range={start:523,end:655,voiceover:true,audio:'benchmark'};
const reply=data=>({ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(data)}}]})});
test('普通演示边说边涂可按原速或微调速匹配，纯配乐、原声整段不能混入',()=>{
  const index=indexAssets({assets:[a,{...a,id:'C',creatorAudio:true}],benchmark:cut.benchmark});
  assert.equal(index.length,1);assert.equal(index[0].speaking,true);
  const choices=(length,music=false)=>rankRanges({start:0,end:length,length,music,
    intent:{kind:'apply',wholeAction:true,areas:[],tools:[],preferred:[],checks:[]}},index,{scope:'all',holds:[hold]});
  assert.equal(choices(120)[0].asset.id,'A');
  assert.equal(choices(121)[0].asset.micro.speed,120/121);
  assert.equal(choices(120,true).length,0);assert.equal(choices(121,true).length,0);
  assert.equal(indexAssets({assets:[{...a,segments:[{...a.segments[0],overlay:true}]}],benchmark:cut.benchmark}).length,0);
});
test('只释放口型单因退回的区间，人工退回、叠影和原声素材继续受限，调速仍按来源时间检查',()=>{
  const second={...hold,reason:'抽帧核对发现人物持续开口讲解，无法与原口播对齐'};
  const defect={...hold,reason:'开口说话与过渡叠影风险，需重新裁切'};
  assert.equal(conflict([hold,second],cut),undefined);
  for(const c of [{...cut,voiceover:false},{...cut,asset:{...a,creatorAudio:true}},{...cut,music:true}])
    assert.equal(conflict([hold],c),hold);
  assert(conflict([{...hold,manual:true}],cut));
  const stretched={...cut,asset:{micro:{source:a,min:6,frames:10}}};
  assert.equal(conflict([hold],stretched),undefined);
  assert.equal(conflict([hold,defect],stretched),defect);
});
test('口型不计入普通旁白段，禁止用这一例外掩盖独立错误、低分或范围外问题',()=>{
  const audio=voiceover.ranges([range,{...range,start:655,end:800,audio:'creator'},{...range,start:800,end:910,voiceover:false}]);
  assert.deepEqual(audio,[[523,655]]);
  const run=(v={})=>grade(resolve({...lip,...v},{voiceoverRanges:audio}));
  const ok=run();assert(ok.passed);assert.equal(ok.score,94);assert.equal(ok.correction.reason,lip.reason);
  assert.deepEqual(lip.veto,['口型错位']);
  assert(run({veto:[]}).passed);
  const unlocated={...lip,issueFrame:undefined};
  assert(grade(resolve(unlocated,{voiceoverRanges:audio,voiceoverOnly:true})).passed);
  assert(!grade(resolve(unlocated,{voiceoverRanges:audio,voiceoverOnly:false})).passed);
  for(const veto of ['字幕冲突','动作截断','人物错接','衔接不自然','产品错误','对比失真'])
    assert(!run({veto:['口型错位',veto]}).passed);
  for(const reason of ['动作截断','字幕闪回','跨画面串字幕','人物错接','存在产品错误','上一段口播被截断','手部仍有叠影'])
    assert(!run({reason:lip.reason+'，'+reason}).passed,reason);
  for(const patch of [{uncertain:true},{scores:[15,15,14,10,8,4]},{origin:'original'},{issueFrame:655},{issueFrame:522},{issueFrame:801}])
    assert(!run(patch).passed);
  const edge={frames:[522,523],ok:true,reason:'接点',leftText:'同一句',rightText:'同一句'};
  const checked=resolve({...lip,edgeChecks:[edge]},{voiceoverRanges:audio,cutPairs:[edge.frames]});
  assert(checked.veto.includes('字幕冲突'));
});
test('导出只豁免已标明旁白换画的纯口型限制，保留原声、未知来源和手工退回',async t=>{
  const root=await tmp(t),outputs=path.join(root,'outputs');
  const p={start:0,end:4,sourceId:a.id,sourceStart:0,voiceover:true,audioSource:'benchmark'};
  const entries={normal:p,creator:{...p,audioSource:'creator'},unmarked:{...p,voiceover:undefined}};
  const library=[];
  for(const [id,part] of Object.entries(entries)){
    const dir=path.join(outputs,id),manifest=path.join(dir,'manifest.json');
    await fs.mkdir(dir,{recursive:true});
    await fs.writeFile(manifest,JSON.stringify({timeline:[part]}));
    library.push({manifest,output:path.join(dir,'out.mp4')});
  }
  const blocked=async rows=>{
    await fs.writeFile(path.join(root,'review-holds.json'),JSON.stringify(rows));
    const dirs=await require('../production-evidence').heldExports({assets:[a]},outputs,library);
    return [...dirs].map(d=>path.basename(d)).sort();
  };
  assert.deepEqual(await blocked([hold]),['creator','unmarked']);
  for(const extra of [{...hold,manual:true},{...hold,reason:'人物开口和过渡叠影'}])
    assert.deepEqual(await blocked([hold,extra]),['creator','normal','unmarked']);
});
test('素材审核使用旁白规则，必须保留真实动作、证据与字幕审核',async()=>{
  const d={...lip,complete:true,continuous:true,matches:true,clean:true,productOK:true,areaOK:true,toolOK:true,
    resultOK:true,adjacentOK:true,area:'眼下',tool:'手指',action:'点涂',result:'推开收手',evidence:[1,3,6],checks:{}};
  const run=(current,patch={})=>reviewAction(current,{strict:true,dense:true,inspect:async()=>false,
    readFrame:async()=>Buffer.alloc(1),request:async(_,init)=>{
      const prompt=JSON.parse(init.body).messages[0].content[0].text;
      assert.equal(prompt.includes(voiceover.guidance),voiceover.narrated(current));
      return reply({...d,...patch});
    }});
  assert.equal(await run(cut),null);
  for(const patch of [{complete:false},{clean:false},{evidence:[1,2]},{adjacentOK:false},{veto:['口型错位','人物错接']}])
    assert.match(await run(cut,patch),/未通过|未计入可用素材/);
  assert.match(await run({...cut,asset:{...a,creatorAudio:true}}),/未通过|未计入可用素材/);
  assert.match(await run({...cut,music:true}),/未通过|未计入可用素材/);
});
test('旧版口型退回只恢复重审资格，其他问题与新版否决不能靠缓存重置',async t=>{
  const root=await tmp(t);
  const store=require('../review-store').createStore({root,model:'mock',readFrames:async()=>assert.fail()});
  const dir=path.join(root,'action-review-cache');await fs.mkdir(dir);
  const id=require('node:crypto').createHash('sha256').update(JSON.stringify(['action-v5.1:mock','origin','reference',a.path,a.signature,0,4,0,cut.script,undefined])).digest('hex');
  const save=async change=>fs.writeFile(path.join(dir,id+'.json'),JSON.stringify({time:Date.now(),decision:'候选动作未通过完整性复核 · 口型与旁白不匹配',...change}));
  await save({});assert.equal(await store.cached(cut),undefined);assert((await store.review(cut)).deferred);
  assert((await store.cached({...cut,voiceover:false})).decision);
  await save({decision:'口型与旁白不匹配，动作未完成'});assert((await store.cached(cut)).decision);
  await save({voiceoverRule:voiceover.rule});assert((await store.cached(cut)).decision);
  const context={workspaceId:'X',benchmark:{id:'B'},assets:[a],productionScenes:[]};
  const repair={...lip,source:'A',sourceFrame:0,start:2,end:6,cutFailure:'edit'};
  const job={type:'render-batch',status:'completed',benchmarkId:'B',workspaceId:'X',
    recipe:{version:require('../continuity').VERSION,revision:revision(context),inventory:inventory(context)},result:{repairs:[repair]}};
  assert.deepEqual(await previousCuts([job],context),[]);
  job.result.repairs.push({...repair,veto:['动作截断','口型错位']});
  assert.equal((await previousCuts([job],context)).length,1);
});
test('局部预审、成片切点和整片审核都识别旁白区间，口型单项不触发额外复审',async t=>{
  const root=await tmp(t),ctx={productionScenes:[],story:[{start:0,end:60},{start:60,end:150},{start:150,end:210}]};
  const task={output:'out',manifest:path.join(root,'m'),audit:path.join(root,'audit')};
  const edit={...range,start:60,end:150,id:'A'};
  await fs.writeFile(task.manifest,JSON.stringify({originalAudio:true,timeline:[{start:2,end:5,sourceId:'A',sourceStart:0,voiceover:true,audioSource:'benchmark'}]}));
  await fs.writeFile(task.audit,JSON.stringify({frames:210,cadence_ok:true,audio_payload_unchanged:true,suspect_frames:[]}));
  let n=0;
  const instance=reviewer({root,model:'test',apiKey:'test',controller:governor(),
    readFrames:async(f,ns)=>ns.map(x=>Buffer.from('frame'+x)),request:async(_,opts)=>{
      const [system,user]=JSON.parse(opts.body).messages;n++;
      assert(system.content.includes(voiceover.guidance));assert(!system.content.includes('替换人物连续做说话口型'));
      assert.deepEqual(JSON.parse(user.content[0].text).voiceoverRanges,[[60,150]]);
      return reply({...lip,issueFrame:n===3?105:60});
    }});
  const preview=await instance.preview(ctx,[edit],async()=>({file:'trial',key:'one'}),[]);
  assert(preview.passed,preview.reason);
  const review=await instance.review(ctx,task,ctx.story);
  assert(review.passed,review.reason);assert.equal(n,3);
  assert((await instance.review(ctx,task,ctx.story,true)).passed);
  assert.equal(n,3);
});
