'use strict';
process.env.SHOTFLOW_PH_STUDIO='1';
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),os=require('node:os'),fs=require('node:fs/promises');
const dir=require('../ph-direction'),search=require('../ph-search');
const {consistent,restore}=require('../ph-caption-recheck');
const {matchScenes}=require('../storyboard');
const {governor}=require('../vision-runtime');
const {batch}=require('../batch-engine');
const {layout,checkCoverage}=require('../original-production');
const {createStore}=require('../review-store');
test('同位置换画面有效，保留十二秒与三个动作的双重门槛',()=>{
  const {qualifies}=require('../picture-review');
  const d={frames:360,actions:3,shifted:2};
  assert(qualifies(d));
  assert(qualifies({...d,shifted:0}));
  for(const change of [{frames:359},{actions:2}])assert(!qualifies({...d,...change}));
});
const tmp=async t=>{
  const d=await fs.mkdtemp(path.join(os.tmpdir(),'ph103-test-'));
  t.after(()=>fs.rm(d,{recursive:true,force:true}));return d;
};
const makeCandidate=(i,j=0)=>({key:i+'@'+j,uid:i+'@'+j,pos:j,asset:{id:String(i)},score:85-j,interval:{key:'origin'+i,start:j/30,end:(j+30)/30}});
const group=i=>({action:i,start:i*90+30,end:i*90+60,length:30,approved:[],choices:[],pending:[makeCandidate(i)]});
test('全片联合检索能覆盖需要九个以上选区的组合，试排不污染审核结论',()=>{
  const gs=Array.from({length:10},(_,i)=>group(i));
  const plan=search.plan(gs,1500,{lower:20,upper:23,target:20},[],10,18);
  assert.equal(plan.frames,300);assert.equal(plan.route,10);assert.equal(plan.queue.length,10);
  assert(gs.every(g=>!g.approved.length&&g.pending.length===1));
  gs[0].locked=true;assert.equal(search.plan(gs,1500,{lower:20,upper:23,target:20},[],2,18).route,0);
});
test('先选不同来源，去掉已查选区；五个来源仍不足可继续扩大',()=>{
  const g=group(0);g.pending=[makeCandidate(1),makeCandidate(1,2),...Array.from({length:6},(_,i)=>makeCandidate(i+2,5))];
  let pool=search.optionsFor(g);assert.equal(new Set(pool.slice(0,5).map(c=>c.interval.key)).size,5);
  g.approved=pool.slice(0,5);g.phConsumed=new Set([pool[5].key]);pool=search.optionsFor(g);
  assert.equal(pool.length,2);assert(!pool.some(c=>g.phConsumed.has(c.key)));
});
test('卖点允许等价证据，指定部位、颜色和完整对比必须保留',()=>{
  const p=text=>dir.direct({},text,'result');
  assert.equal(p('遮住黑眼圈').kind,'apply');assert(p('遮住黑眼圈').paths.includes('compare'));
  assert.equal(p('看着非常显老显疲惫').kind,'pain');
  assert(p('轻薄自然不卡粉').paths.includes('texture'));
  assert.deepEqual(p('防水防汗').areas,[]);assert.deepEqual(p('看看手背的防水').areas,['手背']);
  assert.deepEqual(p('前臂防水实验').areas,['手臂']);assert.equal(p('橘色').color,'橘色');
  assert.equal(p('三文鱼色').level,'strict');assert.equal(p('看看左右脸对比').kind,'compare');
});
test('动作合并尊重手动锁、出镜口播、同人对比与历史截断证据',()=>{
  const story=[{id:1,start:0,end:75,type:'product'},{id:2,start:75,end:134,type:'product'}];
  const units=story.map(s=>({...s,scene:{},shot:{}})),a={...story[0],variant:'full',intent:{},storyIds:[1],body:[units[0]]};
  const track=()=>[{start:0,end:2.5,text:'旋转笔身'},{start:2.5,end:4.46,text:'看刷头出料'}];
  const get=()=>dir.alternatives([a],{story},units,[],track);
  assert(get().some(g=>g.end===134&&g.intent.kind==='twist'));
  units[1].manual=true;assert.equal(get().length,1);units[1].manual=false;
  for(const type of ['speaker','creator','compare','cta']){story[1].type=type;assert.equal(get().length,1)}
  story[0].type='speaker';assert.equal(get().length,0);
  const ctx={workspaceId:'遮瑕液',benchmark:{id:'b',duration:10}};
  const job={type:'render-batch',status:'completed',workspaceId:ctx.workspaceId,benchmarkId:'b',result:{
    stats:{totalFrames:300},repairs:[{at:4,start:4,reason:'主讲还在说话',veto:['动作截断']}]}};
  assert.deepEqual([...dir.spokenEdges([job],ctx)],[120]);job.benchmarkId='other';assert.equal(dir.spokenEdges([job],ctx).size,0);
});
test('字幕恢复须多帧一致和临近已验证字型，不继承隔壁的高亮',()=>{
  const a={confidence:.98,x:.5,y:.8,width:.38,size:.047,highlights:[2],highlightColor:'#ef8090',highlightMode:'outline',frame:106};
  const other={...a,frame:109};
  assert.equal(consistent([a,a]).length,0);
  assert.equal(consistent([a,{...other,highlights:[]}]).length,0);
  assert.equal(consistent([a,{...other,y:.72}]).length,0);
  const anchor={t:1,s:{...a,highlights:[],renderFont:{},verified:true}};
  assert(!restore({sampleStart:10},[a,other],[anchor]));
  const st=restore({sampleStart:3},[a,other],[anchor]);
  assert.deepEqual(st.highlights,[2]);assert.equal(st.highlightMode,'outline');assert.deepEqual(st.checkedFrames,[106,109]);
});
test('定位、字幕、语义判退分开处理，硬性错误禁止自动复议',()=>{
  const cut={intent:dir.direct({},'轻薄自然','result'),asset:{}};
  assert.equal(search.reject('动作结束不完整'),'locate');assert.equal(search.reject('原片字幕样式无法恢复'),'caption');
  assert(!search.appeal(cut,{decision:'动作截断且场景不同'}));
  assert(!search.appeal(cut,{decision:'产品错误，机位不同'}));
  const next=search.appeal(cut,{decision:'手势与服装不同'});assert(next.intent.independent);
  assert(!search.appeal(next,{decision:'服装不同'}));assert(!search.appeal({...cut,intent:{...cut.intent,level:'strict'}},{decision:'服装不同'}));
});
async function simulate(t,{fail=false,duplicate=false,passAt=5,count=1,target=20,pool=6,replenish,local,final=false}={}){
  const root=await tmp(t),scenes=Array.from({length:5},(_,i)=>({id:'s'+i,start:i*4,end:i*4+4,text:'这款产品',visualDescription:'产品外观展示',
    timingSource:'subtitle-sampling',subtitleText:'这款产品',contentJoin:false,contentJoinSource:'manual',retainOriginal:i===3}));
  const assets=Array.from({length:pool},(_,i)=>({id:'a'+i,name:'【PH】同款'+i,path:__filename,enabled:true,duration:4,
    segments:[{start:0,end:4,action:'产品展示',description:'同款遮瑕液展示笔身',overlay:false}]}));
  const context={workspaceId:'遮瑕液',materialScope:'ph',productionScenes:scenes,phPixels:{root},benchmark:{id:'b',path:'ref',duration:20,sourceFingerprint:'unit',cutTimes:[4,8,12,16]},
    assets,originalLocks:scenes.filter(s=>s.retainOriginal)};
  const matched=matchScenes(scenes,assets,{original:true,automatic:true,rebuildSubtitles:true,useOriginalTiming:true});
  const calls=[];
  const store={classify:async(s,p,only)=>{if(local)assert.equal(only,true);return new Map()},cached:async c=>local?.(c),controller:governor(),review:async c=>{
    calls.push(c.asset.id);return fail?{deferred:'HTTP 429'}:calls.length<passAt?{decision:'产品不符'}:{decision:null,evidence:{result:'产品展示'}}},
    continuity:{source:async()=>scenes.map((s,i)=>({id:i,start:s.start*30,end:s.end*30,type:i===1?'product':'speaker',script:s.text})),
    review:async()=>final?{passed:true,repairs:[],intervals:[]}:{passed:false,deferred:true,reason:'终审超时',intervals:[]}}};
  const result=await batch({replenish,body:{matchingStrategy:'adaptive',replacementTargetPercent:target,requestedOutputCount:count,reviewLimit:2,resolution:'720'},
    context,matched,report:async()=>{},store,total:600,cache:{subtitleStyles:new Map()},
    readStyles:async(b,r,items)=>Object.fromEntries(items.map(i=>[i.key,{verified:true,renderFont:{}}])),
    pictures:{compare:async()=>'different',duplicatesOriginal:async()=>duplicate},
    render:async(plan,verified)=>{
      const parts=layout(plan,context,{rebuildSubtitles:true,safeEdges:verified.safeEdges});
      await verified.validate(parts);const manifest=path.join(root,'footage');await fs.writeFile(manifest,'{"timeline":[]}');
      return {output:'preview',id:'preview',manifest,diagnosticPreview:verified.diagnostic,
        replacementCoverage:checkCoverage(parts,{replacementTargetPercent:target,replacementPreview:verified.diagnostic})};
    }});
  const dir=path.join(root,'ph-search-103');
  const receipt=JSON.parse(await fs.readFile(path.join(dir,(await fs.readdir(dir))[0])));
  return {result,calls,receipt};
}
test('单条先用本地通过的素材，有可交付组合时不再买备选复核或拆片；缺一处只审一个',async t=>{
  const old=process.env.SHOTFLOW_V11;
  process.env.SHOTFLOW_V11='1';
  t.after(()=>{if(old==null)delete process.env.SHOTFLOW_V11;else process.env.SHOTFLOW_V11=old});
  for(const hit of [true,false]){
    let found=false;
    const {result,calls}=await simulate(t,{passAt:1,final:true,local:()=>{
      if(hit&&!found){found=true;return {decision:null,evidence:{result:'产品展示'}}}
    },replenish:async()=>assert.fail('已有可交付成片')});
    assert.equal(result.stats.localMatch.frames,hit?120:0);
    assert.equal(result.tasks.length,1);
    assert.equal(calls.length,hit?0:1);
  }
});
test('连续四次无增长仍分批续查，断点持久化，终审超时不可交付',async t=>{
  const {result:r,calls,receipt}=await simulate(t);
  assert.equal(calls.length,5);assert.equal(new Set(calls).size,5);assert.equal(receipt.report.page,3);
  assert.equal(receipt.decisions.length,5);assert.equal(receipt.report.actionPassed,1);assert.equal(r.tasks.length,0);
  assert.equal(r.previews.length,1);assert.equal(r.previews[0].phSummary.page,3);
});
test('服务失败保留检查版，不把异常记为拒绝，不重复请求',async t=>{
  const {result:r,calls,receipt}=await simulate(t,{fail:true});
  assert.equal(calls.length,1);assert.equal(receipt.decisions.length,0);assert.equal(r.tasks.length,0);
  assert.match(r.stats.phSearch.stop,/重试|429/);assert.equal(r.previews.length,1);
});
test('重复画面在本地排除，不耗费审核额度',async t=>{
  const {result:r,calls}=await simulate(t,{duplicate:true});
  assert.equal(calls.length,0);assert.equal(r.tasks.length,0);assert.equal(r.stats.verifiedFrames,0);assert(r.stats.duplicates>0);
});
test('相同规则与选区只调用一次，指纹、审核版本和独立复审必须隔离，接口异常可重试',async t=>{
  const root=await tmp(t),model='ph-test',vision=require('../library-vision');
  const cut={benchmark:{path:'b',sourceFingerprint:'fp'},asset:{id:'a',path:'a',signature:'sig'},intent:{direction:dir.rule,level:'benefit'},
    sourceStart:3,start:8,end:11,script:[{text:'保持自然妆效'}]};
  let count=0;
  t.mock.method(vision,'reviewAction',async()=>{if(++count===1)throw Error('timeout');return '动作缺失'});
  const create=()=>createStore({root,model,apiKey:'synthetic',controller:{stats:{cacheHits:0},perform:fn=>fn()}});
  const store=create();assert.match((await store.review(cut)).deferred,/timeout/);
  await Promise.all([store.review(cut),store.review(cut)]);
  assert.equal((await create().review(cut)).decision,'动作缺失');assert.equal(count,2);
  const again=create();
  for(const changes of [{intent:{...cut.intent,independent:true}},{intent:{...cut.intent,direction:'new'}},{sourceStart:4},
    {asset:{...cut.asset,signature:'changed'}},{script:[{text:'另一个动作'}]}])assert(!await again.cached({...cut,...changes}));
});
test('定位仅缓存成功结果，异常可再次定位，相同来源和时间范围不重复识别',async t=>{
  const root=await tmp(t),vision=require('../library-vision'),asset={path:'a',signature:'s'};
  let calls=0;
  t.mock.method(vision,'analyzeAsset',async()=>{if(++calls===1)throw Error('offline');return [{actions:[]}]});
  const create=()=>createStore({root,model:'test',apiKey:'synthetic',controller:{perform:fn=>fn()}});
  const store=create();await assert.rejects(store.locate(asset,1,90,'遮瑕液'),/offline/);
  await store.locate(asset,1,90,'遮瑕液');await create().locate(asset,1,90,'遮瑕液');
  assert.equal(calls,2);
  await create().locate(asset,2,90,'遮瑕液');assert.equal(calls,3);
});
test('刷头按细节重新定位，展示区间、出料和普通位置分开缓存',async t=>{
  const root=await tmp(t),vision=require('../library-vision'),asset={path:'a',signature:'s',segments:[{description:'握持银色笔身并展示刷头'}]};
  const intent=dir.direct({},'海绵刷头均匀出料','product','dispense');
  const d=dir.detail({intent,length:89},{asset});
  assert.equal(d.kind,'twist');assert.equal(d.frames,89);
  assert(!dir.detail({intent,length:19},{asset}));assert(!dir.detail({intent,length:89},{asset:{...asset,creatorAudio:true}}));
  let n=0;
  t.mock.method(vision,'analyzeAsset',async(a,o)=>{n++;return [{actions:o.detail?[{action:'独立出料过程',evidenceTimes:[.32,1.4,2.6]}]:[]}]});
  const create=()=>createStore({root,model:'test',apiKey:'synthetic',controller:{perform:fn=>fn()}});
  await create().locate(asset,0,120,'遮瑕液');
  const r=await create().locate(asset,0,120,'遮瑕液',d);
  assert.equal(r[0].action,'独立出料过程');assert.equal(n,2);
  await create().locate(asset,0,120,'遮瑕液',d);assert.equal(n,2);
  await create().locate(asset,0,120,'遮瑕液',{...d,frames:65});assert.equal(n,3);
});
test('无明确动作时先读原话，封面是产品也不能替代痛点或质地；听到色号而 OCR 缺字不放宽',()=>{
  assert.equal(dir.direct({},'暗沉看着很疲惫','product').kind,'pain');
  assert.equal(dir.direct({},'轻薄不卡粉','product').kind,'result');
  const unit={start:0,end:90,shot:{text:'三文鱼色'},scene:{}},story=[{id:0,start:0,end:90,type:'product'}];
  const rows=dir.alternatives([{start:0,end:90,body:[unit],intent:{color:'三文鱼色'},variant:'full',storyIds:[0]}],{story},[unit],[],
    ()=>[{start:0,end:3,text:'展示一下'}]);
  assert.equal(rows.length,0);
});
test('精确字幕校时只采信切点两侧的连续原帧，原始识别、样式样本与人工操作不被修改', async t=>{
  const {edgeRequests,alignTrack,preciseEdges}=require('../ph-caption-recheck');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ph-seam-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  let calls=0;
  const cues=[{start:1,end:2,text:'旧句',confidence:.96},{start:2,end:4,text:'新句',confidence:.99}];
  const ctx={benchmark:{sourceFingerprint:'edge-source',cutTimes:[64/30]},timingReport:{units:[{subtitleCues:cues}]},
    phPixels:{root,run:async()=>{calls++;return {code:0,stdout:JSON.stringify([{edge:64,observations:[[0,.95],[0,.97],[1,.96],[1,.94]]}])}}}};
  assert.equal(edgeRequests(ctx)[0].guess,64);
  await preciseEdges(ctx);await preciseEdges(ctx);assert.equal(calls,1);
  const pair=alignTrack(cues,ctx.phCaptionEvidence.edges);
  assert.equal(pair[0].end,64/30);assert.equal(pair[1].start,64/30);
  assert.equal(pair[0].sampleEnd,2);assert.equal(cues[1].start,2);
  assert.equal(alignTrack([cues[0],{...cues[1],text:'手改'}],ctx.phCaptionEvidence.edges)[0].end,2);
  ctx.phCaptionEvidence=null;ctx.benchmark.sourceFingerprint='other';
  ctx.phPixels.run=async()=>({code:0,stdout:JSON.stringify([{edge:64,observations:[[0,.95],[0,.84],[1,.96],[1,.94]]}])});
  await preciseEdges(ctx);assert.equal(ctx.phCaptionEvidence,null);
  ctx.originalLocks=[{sourceRange:{start:2.01,end:2.8}}];assert.equal(edgeRequests(ctx).length,0);
  ctx.originalLocks=[];ctx.timingReport.units[0].confirmed=true;assert.equal(edgeRequests(ctx).length,0);
});

test('不把明确否定口型问题的历史意见当作说话人锁，也不把无冲突说明当作冲突',()=>{
  const ctx={workspaceId:'遮瑕液',benchmark:{id:'b',duration:10}};
  const job={type:'render-batch',status:'completed',workspaceId:ctx.workspaceId,benchmarkId:'b',result:{
    stats:{totalFrames:300},repairs:[{at:4,start:4,reason:'未进行说话口型动作，无口型错位问题',veto:['动作截断']}]}};
  assert.equal(dir.spokenEdges([job],ctx).size,0);
  const cut={intent:dir.direct({},'遮住黑眼圈','demo'),asset:{}};
  assert(search.appeal(cut,{decision:'无法同框清晰对比，无其他遮挡或冲突文字，动作连贯'}));
  assert(!search.appeal(cut,{decision:'动作被截断、无法同框，存在遮挡或冲突文字'}));
  job.result.repairs[0].reason='前镜主讲人正在口播，直接切入候选';
  assert.deepEqual([...dir.spokenEdges([job],ctx)],[120]);
});
test('口播未明确要求分屏时同镜左右眼可作参照，仍需同人同部位的全程可见证据',()=>{
  const w={start:0,end:150,body:[{scene:{}}],intent:{},storyIds:[0]};
  const story=[{start:0,end:150,type:'compare'}];
  const make=text=>dir.alternatives([w],{story},[],[],()=>[{start:0,end:5,text}])[0].intent;
  const intent=make('黑眼圈的青色被中和了，融合得很自然');
  assert(intent.inlineProof);assert(!make('左右眼前后对比，遮住黑眼圈').inlineProof);
  const verify=require('../action-evidence').validate;
  const decision={productOK:true,areaOK:true,toolOK:true,resultOK:true,adjacentOK:true,area:'眼下',tool:'手指',action:'推开',result:'中和',evidence:[1,2,3]};
  const read=()=>verify(decision,{intent},[0,1,2]);
  assert(!read());decision.eyeProof={samePerson:true,sameArea:true,complete:true,visibleContrast:true,frames:[1,2,3]};
  assert.deepEqual(read().eyeTimes,[0,1,2]);decision.eyeProof.samePerson=false;assert(!read());
  decision.eyeProof.samePerson=true;decision.eyeProof.frames=[1,3,3];assert(!read());
});
test('拼接审核按原帧校正后的换句边界读取台词，不将识别采样提前到上一帧',()=>{
  const {frameTiming}=require('../continuity');
  const a={start:25.625,end:26.625,text:'前句'},b={start:26.625,end:28.125,text:'后句'};
  const c={timingReport:{units:[{subtitleCues:[b,a]}]},phCaptionEvidence:{edges:[{left:a.text,right:b.text,old:a.end,next:b.start,edge:797/30}]}};
  assert.equal(frameTiming(c,796).originalCaption[2],a.text);
  assert.equal(frameTiming(c,797).originalCaption[2],b.text);
  assert.deepEqual(frameTiming(c,797,'creator'),{});
  assert.equal(b.start,26.625);
});
test('同长的前五套方案占用后段唯一来源时，保留能达标的低分分支并继续查重',()=>{
  const {schedules}=require('../adaptive-planner');
  const early=group(0),end=group(1);
  early.intent={direction:dir.rule};end.intent={direction:dir.rule};
  end.approved=[makeCandidate(10)];
  early.approved=Array.from({length:6},(_,i)=>({...makeCandidate(i),score:98-i,conflicts:i<5?[end.approved[0].uid]:[]}));
  const band={target:20,lower:20,upper:23},rows=schedules([early,end],300,band);
  assert(rows[0].pass);assert.equal(rows[0].frames,60);assert.equal(rows[0].parts[0].c.asset.id,'5');
  assert(rows.filter(x=>x.pass).every(x=>x.parts[0].c.asset.id==='5'));
  assert.doesNotThrow(()=>JSON.stringify(rows));
  early.approved.pop();
  assert(!schedules([early,end],300,band).some(x=>x.pass));
});
const proof=require('../ph-cut-proof');
const proofGroup={start:55,end:171,edits:[{start:65,end:111}]};
const captionData={issueFrame:111,veto:['字幕冲突'],uncertain:false,reason:'换句时未过渡而跳切'};
const switchMeta={captionSwitchPairs:[[64,65],[110,111]]};
test('PH 字幕争议仅核对实剪同帧，不能用普通口播材料覆盖硬否决',()=>{
  const cue=proof.dispute(captionData,proofGroup,switchMeta);
  assert.deepEqual(cue.indices,[110,111]);
  assert(!proof.dispute({...captionData,veto:['字幕冲突','口型错位']},proofGroup,switchMeta));
  assert(!proof.dispute({...captionData,issueFrame:1100},proofGroup,switchMeta));
  assert(!proof.dispute({...captionData,reason:'新增白色残字'},proofGroup,switchMeta));
  assert(!proof.dispute({...captionData,uncertain:true},proofGroup,switchMeta));
  const motion={issueFrame:65,veto:['动作截断'],reason:'涂抹动作连贯，收手自然衔接'};
  assert.deepEqual(proof.dispute(motion,proofGroup,{}).indices,[64,65,88,110,111]);
  assert(!proof.dispute({...motion,reason:motion.reason+'，但后续动作被切断'},proofGroup,{}));
});
test('PH 字幕判定有分歧须独立采样同帧，无新证据保留否决，异常不可放行',async()=>{
  const seen=[];
  const testCase={data:captionData,g:proofGroup,meta:switchMeta,material:[],prompt:'',grade:d=>({score:95,passed:!d.veto.length}),
    read:async indices=>{seen.push(indices);return [[1,2],[3,4]]}};
  const observations=[110,111].map(frame=>({frame,original:'同帧',edited:'同帧',consistent:true,originalText:'原文'+frame,editedText:'原文'+frame}));
  const run=obs=>proof.verify({...testCase,ask:async()=>({veto:[],observations:obs})});
  assert.deepEqual((await run([])).veto,captionData.veto);
  assert.deepEqual((await run([...observations].reverse())).veto,captionData.veto);
  assert.deepEqual((await run([observations[0],{...observations[1],editedText:'残字'}])).veto,captionData.veto);
  const res=await run(observations);
  assert(res.correction.valid);assert.deepEqual(res.correction.veto,captionData.veto);assert.deepEqual(res.veto,[]);
  assert.deepEqual(seen[0],[110,111]);
  await assert.rejects(proof.verify({...testCase,ask:async()=>{throw Error('接口超时')}}),/接口超时/);
});
test('PH 校色复核同时保留样式切换末帧和次句首帧',()=>{
  const d=proof.dispute({issueFrame:73,veto:[],reason:'同句样式不统一'},proofGroup,
    {captionSamples:[{start:2.2,end:2.8,frames:[68,73,79]}]});
  assert.deepEqual(d.indices,[68,73,79,83,84]);
});
test('PH 同帧证据在 1/30 时间基上按刻度取帧，首帧不得向前取整',async()=>{
  const {frameReader}=require('../vision-runtime');
  const reader=frameReader({readTimeline:async()=>Array.from({length:4099},(_,i)=>i/30),run:async(_,args)=>{
    const start=Math.round(Number(args[args.indexOf('-ss')+1])*30);
    const len=Number(args[args.indexOf('-frames:v')+1]);
    return {code:0,stdout:Buffer.concat(Array.from({length:len},(_,i)=>Buffer.from([255,216,(start+i)%127,255,217])))};
  }});
  for(const first of [0,514,622,796,2102,3438,4097]){
    const items=await reader('coarse',[first,first+1].map(n=>Math.max(0,(n-.1)/30)));
    assert.deepEqual(items.map(b=>b[2]),[first%127,(first+1)%127]);
  }
});
test('PH 明确区分来源丰富与选区不足，重叠窗口不能重复记时',()=>{
  const list=[{start:20,end:62,alternatives:5},{start:90,end:903,alternatives:1}];
  assert.deepEqual(search.fixedLayout(list,820),{count:2,available:855,minimum:820,shortest:42,slack:35});
  assert(!search.fixedLayout(list,813));
  assert(!search.fixedLayout(list,856));
  assert(!search.fixedLayout([...list,{start:20,end:52,alternatives:1}],820));
  assert(!search.fixedLayout([...list,{start:950,end:996,alternatives:1}],820));
});
test('检查版比例达标仍被拒绝时，显示的是替代方案缺口',()=>{
  assert.match(search.depleted({previewFrames:855,verifiedFrames:607},820),/检查版.*未通过复核.*其余.*7.10 秒/);
  assert.doesNotMatch(search.depleted({previewFrames:607,verifiedFrames:607},820),/已达下限/);
});

test('素材上限不足时保留检查版，不给已完整的同一位置反复寻找备用',async t=>{
  const requests=[];
  const {result:r,calls,receipt}=await simulate(t,{pool:20,passAt:1,count:5,target:25,
    replenish:async(gaps,paused,opt)=>{requests.push({gaps,paused,opt});return {summary:{}}}});
  assert.equal(calls.length,1);
  assert.equal(receipt.report.ceilingFrames,120);
  assert.equal(receipt.report.minimumFrames,132);
  assert.equal(receipt.report.insufficient,true);
  assert.equal(r.tasks.length,0);
  assert.equal(r.previews.length,1);
  assert.equal(requests.length,1);
  assert.equal(requests[0].opt.focused,true);
  assert(!requests[0].gaps.some(g=>g.start===4));
});
test('三轮无增量后再查三轮新来源，剩余备选保留，不无限翻页',async t=>{
  const {result:r,calls,receipt}=await simulate(t,{pool:24,passAt:Infinity});
  assert.equal(calls.length,6);
  assert.equal(new Set(calls).size,6);
  assert.equal(receipt.report.searchPhase,'refill');
  assert(receipt.report.remaining>0);
  assert.match(r.stats.stopReason,/已暂停/);
  assert.equal(r.tasks.length,0);
});
