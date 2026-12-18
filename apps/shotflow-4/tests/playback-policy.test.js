'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {reviewer,grade,VERSION}=require('../continuity');
const {previousCuts,cutId}=require('../review-recut');
const {inventory,revision}=require('../output-library');
const {clock}=require('../creator-clock');
const policy=require('../playback-policy');
const pair=(n,leftText,rightText)=>({frames:[n-1,n],ok:true,leftText,rightText,reason:'切点前后是不同的完整短句，动作收尾清楚'});
const edits=[{start:952,end:1020,audio:'benchmark',id:'pack'}];
const meta={cutPairs:[[951,952],[1019,1020]],edits,frameNumbers:[948,949,950,951,952,953,1015,1016,1017,1018,1019,1020]};
const row={scores:[22,23,19,15,8,5],uncertain:false,veto:['字幕冲突'],reason:'仅949、951帧靠近换句语音起点，仍是上一句，字幕短暂延迟',
  issueFrame:949,origin:'splice',at:949/30,edgeChecks:[pair(952,'就用我手上这款三资堂快遮遮瑕液','它除了贵'),pair(1020,'真的挑不出其他缺点','我今年40岁了')],
  captionTiming:{first:949,last:951,sameShot:true,readable:true,timingOnly:true}};
const decision=(patch={},m=meta)=>grade(policy.resolve({...row,...patch},m));
test('换画前仍是上一句，同画面末尾早收四帧，无需改分或返工',()=>{
  const d=decision();
  assert.equal(d.passed,true);assert.equal(d.score,92);assert.equal(d.correction.reason,row.reason);
  assert.deepEqual(row.veto,['字幕冲突']);
  assert.equal(decision({issueFrame:1016,at:1016/30,reason:'同一画面提前四帧收字幕',captionTiming:{...row.captionTiming,first:1016,last:1019}}).passed,true);
  for(const change of [{first:951,last:952},{first:947},{first:950},{first:948,last:952},{last:949.7},{sameShot:false},{readable:false},{timingOnly:false}])
    assert.equal(decision({captionTiming:{...row.captionTiming,...change}}).passed,false);
  for(const patch of [{uncertain:true},{scores:[21,21,19,15,8,5]},{veto:['动作截断','字幕冲突']},{captionTiming:null},
    {edgeChecks:[]},{edgeChecks:[row.edgeChecks[0]]},{reason:'字幕重叠，涂抹动作截断'},{reason:'同一句字幕位置突变'},{reason:'字幕闪回'},{reason:'人物错接'},{reason:'上一句串到下一个画面'}])
    assert.equal(decision(patch).passed,false);
  assert.equal(decision({}, {...meta,frameNumbers:meta.frameNumbers.filter(n=>n!==950)}).passed,false);
});
test('同句跨越换画一帧，即使模型打满分也拦截，不误拦正常换句',()=>{
  const pass={scores:[25,25,20,15,10,5],veto:[],captionTiming:undefined,reason:'产品展示完整'};
  assert.equal(decision(pass).passed,true);
  const d=decision({...pass,edgeChecks:[pair(952,'就用这款！','就用 这款'),row.edgeChecks[1]]});
  assert.equal(d.passed,false);assert.ok(d.veto.includes('字幕冲突'));
  assert.equal(decision({...pass,edgeChecks:[pair(952,'',''),row.edgeChecks[1]]}).passed,true);
});
test('只有独立整段、完整句与完整动作允许直接换场，不放行普通换脸或动作中断',()=>{
  for(const kind of ['oneTake','star','kol']){
    const time=clock([{start:5572,end:5991,frames:511,kind,text:''}]);
    const ctx=time.reviewContext({story:[{start:0,end:5572},{start:5572,end:5991}],productionScenes:[]});
    const changes=[{start:5572,end:6083,audio:'creator',offset:0}];
    const joins=policy.segments(ctx.story,changes);
    assert.deepEqual(joins,[{start:5572,end:6083,kind}]);
    for(const extra of [{end:6082},{audio:'benchmark'},{offset:1}])
      assert.deepEqual(policy.segments(ctx.story,[{...changes[0],...extra}]),[]);
    const m={cutPairs:[[5571,5572]],frameNumbers:[5571,5572],independentSegments:joins};
    const p={...pair(5572,'真的赶紧冲','好的遮瑕不挑手法'),leftComplete:true,rightIndependent:true,changeOnly:true};
    const vote={scores:[24,21,18,15,9,4],uncertain:false,veto:['衔接不自然'],reason:'仅场景人物变化，直接切换，没有过渡镜头',origin:'splice',issueFrame:5572,edgeChecks:[p]};
    const run=(v={},meta=m)=>grade(policy.resolve({...vote,...v},meta));
    assert.equal(run().passed,true);assert.equal(run().score,91);
    assert.equal(run({}, {...m,independentSegments:[]}).passed,false);
    assert.equal(run({veto:[],edgeChecks:[{...p,leftComplete:false}]}).passed,false);
    for(const patch of [{leftComplete:false},{rightIndependent:false},{changeOnly:false},{ok:false},{rightText:p.leftText}])
      assert.equal(run({edgeChecks:[{...p,...patch}]}).passed,false);
    for(const v of [{uncertain:true},{issueFrame:5578},{reason:'上一段收尾动作未完成，直接跳转'},{veto:['人物错接','动作截断']}])
      assert.equal(run(v).passed,false);
  }
});
test('历史独立整段仅释放一次重排资格，仍须接受新预审，新的否决及动作错误继续生效',async()=>{
  const a={id:'take',group:'一镜到底',name:'完整段.mp4',creatorAudio:true,enabled:true,signature:'abc',musicVerified:true,
    duration:17,usableStart:0,usableEnd:17,path:'/local',speech:[]};
  const ctx={workspaceId:'X',creatorSegments:true,productionScenes:[],benchmark:{id:'B'},assets:[a]};
  const r={start:5572/30,end:5991/30,at:5572/30,source:a.id,sourceFrame:0,cutFailure:'edit',score:91,uncertain:false,
    veto:['衔接不自然'],reason:'前后人物、服饰、场景完全跳变，上一段收尾动作未完成即直接跳转至独立表演段，前后无过渡衔接。'};
  const checks=[{start:r.start,end:r.end,creatorKind:'oneTake',approved:1,candidates:[{name:a.name,score:95,passed:true}]}];
  const job={type:'render-batch',workspaceId:'X',benchmarkId:'B',status:'completed',recipe:{version:VERSION,revision:revision(ctx),inventory:inventory(ctx)}};
  const check=(rows,log=checks)=>previousCuts([{...job,result:{repairs:rows,stats:{creatorSegments:{checks:log}}}}],ctx);
  const id=cutId(5572,5991,'take',0);
  assert.deepEqual(await check([r]),[]);
  assert.deepEqual(await check([r],[]),[id]);
  for(const change of [{veto:['动作截断']},{veto:['字幕冲突','衔接不自然']},{score:89},{uncertain:true},{at:190},{playbackRule:policy.rule}])
    assert.deepEqual(await check([r,{...r,...change}]),[id]);
});
test('字幕实际串画和甲乙甲闪回在请求前拦截，预审与成片时间坐标一致',()=>{
  const {conflict}=require('../caption-boundaries');
  const cut={start:523,end:592,audio:'benchmark'};
  const ctx={timingReport:{units:[{subtitleCues:[
    {start:592/30,end:593/30,text:'但是这个你瞒着老公也要买'},
    {start:593/30,end:655/30,text:'遮瑕膏留给十几岁的小姑娘去用'}
  ]}]}};
  for(const title of ['但是这个你瞒着老公也要买','遮瑕膏留给十几岁的小姑娘去用']){
    for(const c of [[title,2,69/30],{text:title,start:583/30,end:592/30}]){
      const block=conflict(ctx,[{...cut,cues:[c]}]);
      assert.equal(block.issueFrame,592);
      assert.match(block.reason,title.startsWith('但是')?/换画后/:/闪回/);
    }
  }
  assert.ok(!conflict(ctx,[{...cut,cues:[['另一句',0,69/30]]}]));
  const d=decision({reason:'原本打满分',veto:[],edgeChecks:[{...row.edgeChecks[0],flashFrame:953},row.edgeChecks[1]]});
  assert.equal(d.passed,false);
  assert.equal(decision({reason:'没有文字',veto:[],edgeChecks:[pair(952,'无字幕','无字幕'),row.edgeChecks[1]]}).passed,true);
});
test('整段变长后仅平移保留镜头的实测字幕，不能把原片旧字带进新段',()=>{
  const time=clock([{start:60,end:360,frames:390,kind:'kol'}]);
  const ctx={productionScenes:[],story:[{start:0,end:60},{start:60,end:360},{start:360,end:600}],
    phCaptionEvidence:{edges:[{old:14,next:14,edge:14,frames:[418,419,420,421]},
      {old:12,next:12,edge:12,frames:[358,359,360,361]}]},
    phVerifiedStyles:[{start:3,end:5,frames:[96,112]},{start:13,end:14,frames:[399,409]}]};
  const adjusted=time.reviewContext(ctx);
  assert.deepEqual(adjusted.phCaptionEvidence.edges,[{old:17,next:17,edge:17,frames:[508,509,510,511]}]);
  assert.deepEqual(adjusted.phVerifiedStyles,[{start:16,end:17,frames:[489,499]}]);
  assert.equal(ctx.phCaptionEvidence.edges[0].edge,14);
});
async function fixture(t,respond){
  const fs=require('node:fs/promises'),path=require('node:path');
  const root=await fs.mkdtemp(path.join(require('node:os').tmpdir(),'playback-regression-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const calls=[];
  const r=reviewer({root,model:'local-test',controller:require('../vision-runtime').governor(),apiKey:'mock',
    readFrames:async (file,ts)=>ts.map(v=>Buffer.from(file+v)),
    request:async (url,{body})=>{
      const [sys,m]=JSON.parse(body).messages,meta=JSON.parse(m.content[0].text);
      calls.push({meta,prompt:sys.content});
      const vote=respond(meta);
      return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(vote)}}]})};
    }});
  const ctx={benchmark:{path:'original',sourceFingerprint:'verified'},phPixels:{},productionScenes:[],
    timingReport:{units:[{start:0,end:1,subtitleCues:[]}]},story:[{start:0,end:952},{start:952,end:1020},{start:1020,end:1095}]};
  return {ctx,r,calls,root,fs};
}
test('实际调用链中同画面计时单独记录，预审一次、终审独立、再次运行命中缓存',async t=>{
  const {ctx,r,calls,root,fs}=await fixture(t,m=>m.cutPairs?row:{scores:[24,24,19,15,10,5],reason:'按顺序复核通过',veto:[],uncertain:false});
  const preview=()=>r.preview(ctx,edits,async()=>({file:'trial'}),[]);
  const first=await preview();
  assert.ok(first.passed,first.reason);assert.equal(first.requests,1);
  const again=await preview();
  assert.equal(again.requests,0);assert.equal(again.hits,1);
  const task={manifest:root+'/m',audit:root+'/a',output:'final'};
  await fs.writeFile(task.manifest,JSON.stringify({timeline:[{sourceId:'pack',sourceStart:0,start:952/30,end:34,audioSource:'benchmark'}],originalAudio:true}));
  await fs.writeFile(task.audit,JSON.stringify({cadence_ok:true,audio_payload_unchanged:true,frames:1095,suspect_frames:[]}));
  const final=await r.review(ctx,task,ctx.story);
  assert.ok(final.passed,final.reason);
  assert.equal(final.requests,2);
  assert.equal(final.intervals[0].score,92);
  assert.equal(calls.length,3);
  assert.equal(calls[2].meta.intervals[0].correction,undefined);
  for(const {meta,prompt} of calls.slice(0,2)){
    assert.match(prompt,/哪怕一帧/);
    assert.ok([948,949,950,951,952,953,954,955,1016,1017,1018,1019].every(n=>meta.frameNumbers.includes(n)));
  }
});
test('一镜到底试接按新段511帧完整复审，不把独立切换当成动作跳步',async t=>{
  const {ctx,r,calls}=await fixture(t,m=>({scores:[24,21,18,15,9,4],veto:['衔接不自然'],uncertain:false,
    issueFrame:5572,origin:'splice',reason:'前后不同人物、服饰和场景，缺过渡镜头',
    edgeChecks:[{...pair(5572,'真的赶紧冲','好的遮瑕不挑手法'),leftComplete:true,rightIndependent:true,changeOnly:true}]}));
  const shifted=clock([{start:5572,end:5991,frames:511,kind:'oneTake'}]).reviewContext({...ctx,story:[{start:0,end:5572},{start:5572,end:5991}]});
  const pre=await r.preview(shifted,[{start:5572,end:6083,audio:'creator',offset:0}],async()=>({file:'test'}),[]);
  assert.ok(pre.passed,pre.reason);assert.equal(pre.requests,1);
  assert.equal(calls[0].meta.independentSegments[0].end,6083);
  assert.match(calls[0].prompt,/促单说完/);
});
test('历史检查版的长片尾切回点映射回原片，不能沿用新规则下的退回',async t=>{
  const {root,fs}=await fixture(t,()=>{throw Error('本地回查不应发起请求')});
  const a={id:'take',group:'一镜到底',name:'整段.mp4',creatorAudio:true,enabled:true,signature:'sample',musicVerified:true,
    duration:17,usableStart:0,usableEnd:17,path:'/local',speech:[]};
  const ctx={workspaceId:'X',creatorSegments:true,productionScenes:[],benchmark:{id:'B'},assets:[a]};
  const manifest=root+'/m';
  await fs.writeFile(manifest,JSON.stringify({timeline:[{sourceId:a.id,sourceStart:0,start:10,end:27,refStart:300,refEnd:690}]}));
  const issue={origin:'edit',targets:[300],at:27,score:91,uncertain:false,passed:false,veto:['衔接不自然'],reason:'直接切换人物，无过渡镜头'};
  const c={passed:false,intervals:[issue]};
  const checks=[{start:10,end:23,creatorKind:'oneTake',approved:1,candidates:[{id:a.id,score:95,passed:true}]}];
  const job={type:'render-batch',workspaceId:'X',benchmarkId:'B',status:'completed',recipe:{version:VERSION,revision:revision(ctx),inventory:inventory(ctx)},
    result:{previews:[{manifest,continuity:c}],stats:{creatorSegments:{checks}}}};
  assert.deepEqual(await previousCuts([job],ctx),[]);
  c.playbackRule=policy.rule;
  assert.deepEqual(await previousCuts([job],ctx),[cutId(300,690,a.id,0)]);
});
test('原画中的字幕晚两帧才消失，已确认的时间不改，原画复测仅运行一次',async t=>{
  const {ctx,root,r,calls}=await fixture(t,()=>{throw Error('串画不应进入模型')});
  const text='而且它是那种丝滑水润的乳霜质地';
  const edited={start:3012,end:3124,audio:'benchmark',cues:[[text,0,112/30]]};
  const source={start:3012/30,end:3124/30,text,confidence:.97};
  ctx.story=[{start:0,end:3012},{start:3012,end:3124},{start:3124,end:3300}];
  ctx.timingReport.units=[{confirmed:true,subtitleCues:[source,{start:source.end,end:3169/30,text:'超级好推开'}]}];
  let reads=0;
  ctx.phPixels={root,run:async(_,args)=>{
    reads++;
    assert.equal(JSON.parse(args.at(-1))[0].guess,3124);
    return {code:0,stdout:JSON.stringify([{edge:3126,observations:[[0,.96],[0,.96],[1,.98],[1,.98]]}])};
  }};
  for(let i=0;i<2;i++){
    const x=await r.preview(ctx,[edited],async()=>{throw Error('串画不应渲染')},[]);
    assert.equal(x.passed,false);assert.match(x.reason,/多出 2 帧/);
    assert.deepEqual(x.intervals[0].proofFrames,[3124,3125,3126,3127]);
  }
  assert.equal(source.end,3124/30);assert.equal(reads,1);assert.equal(calls.length,0);
});
