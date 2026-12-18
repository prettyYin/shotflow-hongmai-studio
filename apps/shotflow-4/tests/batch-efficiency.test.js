'use strict';
process.env.SHOTFLOW_V11='1';
process.env.SHOTFLOW_PH_STUDIO='1';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const lesson=require('../application-review'),micro=require('../micro-retime');
const {pack}=require('../batch-pictures');
const {reviewer}=require('../continuity');
const {createStore}=require('../review-store');
const {rule:direction}=require('../ph-direction');
const intent={kind:'apply',direction,wholeAction:true,areas:['眼下'],level:'benefit',context:['speaker','demo','creator']};
const script=[{text:'化妆一定要学会遮黑眼圈'}];
async function tmp(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'jc-qa-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  return root;
}
test('相同素材排重跨预估只解码一次，移动切点或改文件重读，未审核仍然不通过',async t=>{
  const root=await tmp(t),a={file:path.join(root,'a'),start:0,frames:90},b={...a,file:path.join(root,'b')};
  await Promise.all([a,b].map(x=>fs.writeFile(x.file,'source')));
  let calls=0;
  const check=()=>reviewer({root,readFrames:async(file,ts)=>{
    calls++;return ts.map(t=>Buffer.from(file+t));
  }}).separate(a,b,true);
  for(let i=0;i<2;i++)await assert.rejects(check(),/未找到/);
  assert.equal(calls,2);
  a.start++;await assert.rejects(check(),/未找到/);
  assert.equal(calls,3);
  await fs.appendFile(b.file,'updated');await assert.rejects(check(),/未找到/);
  assert.equal(calls,4);
});
test('单侧教学不套用双眼对比，显式对比、测试与说话人仍受保护',()=>{
  assert(lesson.lesson(intent,script));
  for(const diff of [{kind:'compare'},{checks:['shade']},{level:'strict'},{context:['demo','speaker']},{color:'橘色'},{wearTest:true},{tools:['化妆刷']}])
    assert(!lesson.lesson({...intent,...diff},script));
  for(const text of ['请看左右眼对比','两侧都要遮','上妆前后','双眼','另一边','全脸','要全部遮盖'])
    assert(!lesson.lesson(intent,[...script,{text}]));
  const r={cutFailure:'edit',veto:['对比失真'],score:93,start:1,end:6,at:3,reason:'完成眼下点涂及手指推开，但左右眼同框参照缺失'};
  assert(lesson.oldComparison(r));
  for(const diff of [{lessonRule:lesson.rule},{veto:['动作截断']},{uncertain:true},{score:89},{reason:r.reason+'，中途换人'}])
    assert(!lesson.oldComparison({...r,...diff}));
});
test('相近选区只找回原切法，同稿同素材证据可复用，换文案、超范围、旧退回都不借分',async t=>{
  const root=await tmp(t),asset={id:'A',path:'a',signature:'s'},benchmark={sourceFingerprint:'b',path:'b'};
  const cut={benchmark,asset,script,intent,sourceStart:10/30,start:1,end:5};
  const store=()=>createStore({root,model:'qa',apiKey:'fake',controller:{stats:{cacheHits:0},perform:fn=>fn()}});
  let n=0;
  t.mock.method(require('../library-vision'),'reviewAction',async(c,{onEvidence})=>{
    n++;onEvidence({evidenceTimes:[.4,2,4],reason:'动作完整'});return null;
  });
  await store().review(cut);
  const seek={...cut,lessonRule:lesson.rule,sourceStart:3/30};
  const check=async (c,limit=20,excluded=()=>false)=>store().nearby(c,0,limit,excluded);
  assert.equal(await check(seek),10);assert(!await store().cached(seek));
  assert.equal((await store().review({...cut,lessonRule:lesson.rule})).decision,null);assert.equal(n,1);
  for(const diff of [{script:[{text:'另一句'}]},{asset:{...asset,signature:'b'}},{sourceStart:2/30},
    {evidenceTimes:[.1,1,3]},{benchmark:{...benchmark,sourceFingerprint:'new'}}])assert.equal(await check({...seek,...diff}),undefined);
  assert.equal(await check(seek,9),undefined);assert.equal(await check(seek,20,p=>p===10),undefined);
  await fs.writeFile(path.join(root,'review-holds.json'),JSON.stringify([{...asset,start:12,end:50,reason:'动作不完整'}]));
  assert.equal(await check(seek),undefined);
});
test('旧的单侧误判仅补审一次，不改写旧记录，接口失败不算通过',async t=>{
  const root=await tmp(t),asset={id:'A',path:'a',signature:'s'},benchmark={sourceFingerprint:'b',path:'b'};
  const cut={benchmark,asset,script,intent,sourceStart:0,start:1,end:5};
  const store=()=>createStore({root,model:'qa',apiKey:'fake',controller:{stats:{cacheHits:0},perform:fn=>fn()}});
  let n=0;
  t.mock.method(require('../library-vision'),'reviewAction',async(c,{onEvidence})=>{
    if(++n===1)return '仅完成单侧演示，未对另一侧进行遮瑕';
    if(n===2)throw Error('timeout');
    assert.equal(c.lessonRule,lesson.rule);onEvidence({evidenceTimes:[.4,2,3.9],reason:'同人完整点涂拍开并展示'});return null;
  });
  await store().review(cut);
  const recheck={...cut,lessonRule:lesson.rule};
  assert(!await store().cached(recheck));assert((await store().review(recheck)).deferred);
  assert.equal((await store().review(recheck)).decision,null);
  assert.equal((await store().review(recheck)).decision,null);
  assert.match((await store().cached(cut)).decision,/单侧/);
  assert.equal(n,3);
});
test('长镜内完整动作差数帧时按锚点微调，不越界、不带声、不丢收手，不沿用动作通过标记',()=>{
  const asset={id:'A',signature:'s',enabled:true,duration:12,path:'local.mp4',segments:[{start:0,end:12,overlay:false}]};
  const c={asset,min:0,max:240,pos:0,evidence:{passed:true},prior:true,localOK:true};
  const times=[32/30,3,146/30];
  const fit=(clip=c,t=times,holds=[])=>micro.anchored(clip,t,120,{scope:'all',holds});
  const a=fit();assert.equal(a.asset.micro.min,30);assert.equal(a.asset.micro.frames,122);
  assert.equal(a.asset.micro.target,120);assert(!a.evidence&&!a.prior&&!a.localOK);
  assert(a.evidenceTimes[0]>0&&a.evidenceTimes[2]<4);
  for(const clip of [{...c,min:31},{...c,localOverlay:'comparison'},{...c,asset:{...asset,creatorAudio:true}},
    {...c,asset:{...asset,segments:[{...asset.segments[0],speaking:true}]}}])assert(!fit(clip));
  assert(!fit(c,[1,2,5.5]));assert(!fit(c,[1,4,2]));assert(!fit(c,times,[{...asset,start:150,end:151}]));
});
test('局部试剪要求实际帧证明，缺证据、倒序、过快、跨段以及硬否决均不能通过',async t=>{
  const root=await tmp(t),story=[{start:0,end:60,type:'speaker'},{start:60,end:210,type:'demo'},{start:210,end:300,type:'speaker'}];
  const ctx={story,productionScenes:[]},edits=[{start:60,end:210,currentClaim:{lessonRule:lesson.rule}}];
  let n=0;
  for(const [frames,veto,ok] of [[[60,105,209],[],true],[[60,105,209],['动作截断'],false],[[60,63,69],[],false],
      [[60,105,210],[],false],[[60,105,98],[],false],[null,[],false]]){
    const vote={scores:[25,25,20,15,10,5],veto,uncertain:false,reason:'按可见动作判断',lessons:[{start:60,frames}]};
    const engine=reviewer({root,model:'test-'+n++,apiKey:'fake',controller:{perform:fn=>fn()},
      readFrames:async(file,ts)=>ts.map(x=>Buffer.from('actual-'+x)),request:async(url,opts)=>{
        assert.match(JSON.parse(opts.body).messages[0].content,/单侧完整示范/);
        return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(vote)}}]})};
      }});
    const r=await engine.preview(ctx,edits,async()=>({file:'render',key:'test'}));
    assert.equal(r.passed,ok,r.reason);assert(!r.deferred,r.reason);
  }
});
const groups=Array.from({length:3},(_,i)=>({action:i,start:i*150,end:i*150+120,length:120,approved:[],pending:[]}));
function row(name){
  const picks=groups.map((g,i)=>({asset:{id:name+i,path:name},interval:{key:name+i,start:0,end:4},key:name+i,pos:0}));
  return {key:name,pass:true,picks,parts:groups.map(({start,end},i)=>({i,id:i,start,end,c:picks[i],origin:name+i}))};
}
test('先对真实画面查重，主动避开阻挡其他版本的首选，十条各两两核对',async()=>{
  const rows='Xabcdefghij'.split('').map(row);
  const pictures={detail:async(a,b)=>({frames:a[0].file==='X'||b[0].file==='X'?359:360,actions:3})};
  const args={rows,groups,approved:[],goal:10,total:600,benchmark:{path:'ref'},pictures};
  const {picks,stats}=await pack(args);
  assert.equal(picks.length,10);assert(!picks.includes(rows[0]));assert(stats.compared>=45);
  const resumed=await pack({...args,rows:rows.slice(2),approved:[{line:[{file:'X'}],row:rows[0]}]});
  assert.equal(resumed.picks.length,0);
});
test('优先补能解锁下一条的动作，未审核方案不能污染已审素材',()=>{
  const gs=groups.map((g,i)=>({...g,choices:[],pending:[{...row('b').picks[i],score:92}],approved:i===2?[]:[{...row('a').picks[i],score:90}]}));
  const {queue,route}=require('../ph-search').plan(gs,600,{lower:60,upper:60,target:60},[],10,3,{focusBatch:true});
  assert.equal(queue.length,1);assert.equal(route,1);assert.equal(queue[0].g,gs[2]);assert.equal(gs[2].approved.length,0);
});

test('同区间的高排名素材彼此冲突时，也能从候选后排找齐合格组合',async()=>{
  // Two preferred edits can each coexist with two, but not all four,
  // of the independent versions. Multiple greedy starts are insufficient.
  const rows='XYabcd'.split('').map(row);
  const pictures={detail:async(a,b)=>{
    const pair=[a[0].file,b[0].file].sort().join('');
    return {frames:['Xa','Xb','Yc','Yd'].includes(pair)?359:360,actions:3};
  }};
  const {picks,stats}=await pack({rows,groups,approved:[],goal:4,total:600,benchmark:{path:'ref'},pictures});
  assert.equal(picks.length,4);
  assert.deepEqual(picks.map(r=>r.key).sort(),['a','b','c','d']);
  assert(stats.compared<=15);
});

test('单点反复受阻时改查能独立补足时长的其他位置，不能改选过短的动作',()=>{
  const gs=groups.map((g,i)=>({...g,approved:i?[]:[{...row('a').picks[i],score:97}],
    pending:i?[{...row('b').picks[i],score:i===1?99:81}]:[],choices:[]}));
  const plan=()=>require('../ph-search').plan(gs,600,require('../public/replacement-budget').compute(40,600,600),[],10,3);
  assert.equal(plan().queue[0].g,gs[1]);
  gs[1].assessedOrigins=new Set(['rejected']);
  assert.equal(plan().queue[0].g,gs[2]);
  gs[2].length=30;gs[2].end=gs[2].start+30;
  assert.equal(plan().queue[0].g,gs[1]);
  assert(!gs[2].approved.length);
});
test('批量储备按原片区间去重，同一整段跨位置只算一次，人工指定除外',()=>{
  const {batchSupply}=require('../production-capacity');
  const one={asset:{creatorAudio:true},interval:{key:'same',start:0,end:17}};
  const ordinary={...groups[0],approved:[row('a').picks[0]]};
  const gs=[ordinary,ordinary,...groups.slice(1).map(g=>({...g,creator:true,approved:[one]}))];
  assert.deepEqual(batchSupply(gs,600,240,10),{ordinaryFrames:120,additionalFrames:120,uniqueTakes:1,shortTakes:9});
  assert.equal(batchSupply(gs,600,240,1),undefined);
  gs[2].pin=true;
  assert.equal(batchSupply(gs,600,240,10),undefined);
});
test('只为已签名待复核防水剪点补齐抽样空隙，连续真切点和密集复审失败不再尝试',()=>{
  const {motionGap,RULE}=require('../review-timing');
  const ctx={workspaceId:'w',benchmark:{id:'b'},cutDecisions:[{id:'water',kind:'waterProof',start:90,end:180,workspaceId:'w',benchmarkId:'b'}]};
  const r={reviewRule:RULE,cutFailure:'edit',manualReferenceChecked:true,start:3,end:6,at:4,
    veto:['动作截断'],reason:'前一帧120，下一帧126'};
  assert.deepEqual(motionGap(r,ctx),{id:'water',start:90,end:180,first:30,last:36});
  for(const diff of [{reason:'前一帧120，下一帧121'},{denseReview:true},{manualReferenceChecked:false},{end:5},{veto:['动作截断','字幕冲突']}])
    assert.equal(motionGap({...r,...diff},ctx),undefined);
  ctx.cutDecisions[0].state='revoked';
  assert.equal(motionGap(r,ctx),undefined);
});
test('连续漏识别字幕仅在三个边界均有四帧证据时找回，人工锁定优先',async t=>{
  const root=await tmp(t);
  const build=()=>{
    const [a,b,c,d]=['第一句','产品展示','完整动作','下一句'].map((text,i)=>({id:'c'+i,start:i,end:i+1,confidence:.99,samples:4,text}));
    return {benchmark:{path:'b',id:'b',cutTimes:[2],sourceFingerprint:'fp'},timingReport:{benchmarkId:'b',sourceFingerprint:'fp',
      units:[a,d].map(x=>({...x,subtitleCues:[x]})),unmatchedSubtitles:[b,c]},phPixels:{root,python:'python',run:async(cmd,args)=>({
        code:0,stdout:JSON.stringify(JSON.parse(args.at(-1)).map(({mid,left,right})=>({edge:mid,observations:[0,0,1,1].map(v=>[v,.99,0,0,0,v?right:left])})))})}};
  };
  const {recoverGap}=require('../ph-caption-recheck');
  const ctx=build();await recoverGap(ctx);assert.equal(ctx.timingReport.units.length,4);assert.equal(ctx.phCaptionEvidence.edges.length,3);
  for(const mode of ['lock','missing','confirmed','bad']){
    const q=build();
    if(mode==='lock')q.originalLocks=[{start:2.3,end:2.8}];
    if(mode==='missing')q.timingReport.unmatchedSubtitles.pop();
    if(mode==='confirmed')q.timingReport.units[0].confirmed=true;
    if(mode==='bad'){q.phPixels.root=await tmp(t);q.phPixels.run=async()=>({code:0,stdout:'[]'})}
    await recoverGap(q);assert.equal(q.timingReport.units.length,2);
  }
});
test('批量预估分开提示目标与下限的瓶颈，重叠备选不重复计时，同源微移不新增来源',()=>{
  const {scarceWindows}=require('../production-capacity');
  const gs=groups.map((g,i)=>({...g,approved:i===1?[]:[row('a').picks[i]],
    pending:i===1?[row('b').picks[i],{...row('b').picks[i],pos:2}]:[],pin:i===0,replay:i===2}));
  const plan=lo=>scarceWindows(gs,600,{basis:'replaceable',lo,goal:330},10);
  assert.deepEqual(plan(220),[{start:150,end:270,required:'target',capacity:3,otherFrames:240,origins:1}]);
  assert.equal(plan(260)[0].required,'minimum');
  assert.deepEqual(plan(380),[]);
  gs.push({...gs[1],start:151,end:271});
  assert.deepEqual(plan(220),[]);
});
test('字幕残留仅指向切点前的原帧时，逐帧核对至切点，不跳过原 veto',()=>{
  const check=require('../ph-cut-proof');
  const g={start:877,end:1095,edits:[{start:952,end:1020}]};
  const data={issueFrame:949,edgeChecks:[{frames:[951,952],ok:true}],origin:'splice',veto:['字幕冲突'],reason:'换句符合预期，949帧临近新句，存在残留'};
  const meta={captionSwitchPairs:[[951,952]],frameNumbers:[949,951,952]};
  assert.deepEqual(check.dispute(data,g,meta).indices,[949,950,951,952]);
  for(const diff of [{origin:'edit'},{edgeChecks:[]},{correction:{}},{veto:['动作截断']},{issueFrame:944},{reason:'换句时出现双字幕残留'}])
    assert(!check.dispute({...data,...diff},g,meta));
  assert(!check.dispute(data,{...g,edits:[{start:900,end:951},...g.edits]},meta));
});
test('原片最后四帧同字同样式才允许补到出点，保留字幕采样时间并尊重锁定',async t=>{
  const {checkLeads,alignTrack}=require('../ph-caption-recheck');
  const cue={text:'真的挑不出其他缺点',start:32.625,end:33.875,confidence:.935};
  for(const mode of ['full','locked','blank','style']){
    const root=await tmp(t);
    const ctx={benchmark:{sourceFingerprint:mode,cutTimes:[34]},timingReport:{units:[{subtitleCues:[cue]}]},
      originalLocks:mode==='locked'?[{sourceRange:{start:33,end:34}}]:[],
      phPixels:{root,run:async(_,args)=>({code:0,stdout:JSON.stringify(JSON.parse(args.at(-1)).map(s=>s.frames
        .filter(f=>mode!=='blank'||f!==1017).map(frame=>({frame,x:mode==='style'&&frame===1017?.35:.5,y:.78,width:.36,size:.05,confidence:.99,highlightColor:'#FFE34E'}))))})}};
    await checkLeads(ctx,true);
    const tails=ctx.phCaptionEvidence?.tails;
    const [first]=alignTrack([cue],[],[],tails);
    if(mode==='full'){
      assert.equal(first.end,34);
      assert.equal(first.sampleEnd,33.875);
      const render=require('../original-production').replacementCues({captionTiming:{cues:[first]}},952,1020)[0];
      assert.equal(render.sampleEnd,33.875);
      assert.equal(Math.round(render.end*30),68);
      assert.equal(alignTrack([cue,{text:'下一句',start:33.95,end:35}],[],[],tails)[0].end,33.875);
    }else assert.equal(first.end,cue.end);
    assert.equal(cue.end,33.875);
  }
});
