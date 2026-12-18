'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {focus,screen,route,summary}=require('../review-priority');
const {secondLook}=require('../second-look');
const {auditConflict,status}=require('../public/delivery');
const {batch}=require('../batch-engine');
const {matchScenes}=require('../storyboard');
const {governor}=require('../vision-runtime');
test('批量补审按批次规模扩展，跳过已耗尽的来源，优先补充同位置不同画面',()=>{
  const {batchFocus,searchDepth}=require('../review-priority');
  const g=group(0,120,'used',true);
  g.pending.push(cut('used','',8),cut('other'));
  const protectedGroup={...group(150,250,'locked'),locked:true};
  const prior=Array(2).fill({parts:[{start:0,end:120,id:0,origin:'used'}]});
  const rows=batchFocus([g,protectedGroup],600,{lower:20,upper:23,target:20},prior,5);
  assert.deepEqual(rows.map(x=>x.c.asset.id),['other']);
  assert.equal(g.approved.length,1);assert.equal(g.pending.length,2);
  assert.equal(searchDepth(5),5);assert.equal(searchDepth(10),10);
});
function cut(id,text='',pos=0){
  return {key:id+'@'+pos,uid:id,pos,score:95,asset:{id,description:text},interval:{key:id,start:0,end:4}};
}
function group(start,end,id,approved=false){
  const c=cut(id);
  return {start,end,length:end-start,variant:'full',action:start,approved:approved?[c]:[],
    pending:approved?[]:[c],choices:[c],intent:{kind:'product'}};
}
test('同一妆效连续展示不能在相邻区间切换人物来源',()=>{
  const {schedules}=require('../adaptive-planner');
  const gs=[group(60,138,'face1',true),group(138,251,'face2',true)];
  const top=()=>schedules(gs,360,{lower:0,upper:100,target:100},'approved')[0].frames;
  assert.equal(top(),191);
  gs.forEach(g=>g.intent.kind='result');
  assert.equal(top(),113);
});
test('对比优先选择有左右差异证据的画面，补审优先使用新来源',()=>{
  const g=group(60,176,'old');g.intent.kind='compare';
  g.pending=[cut('old','展示左右眼下遮瑕覆盖差异'),cut('new','展示左右眼下遮瑕覆盖差异'),cut('weak','抬头展示妆效')];
  g.assessedOrigins=new Set(['old']);
  assert.equal(focus([g],600,0,116,5)[0].c.asset.id,'new');
});
test('眼下口播以对应时间内的动作描述筛选，眨眼不等于眼下试妆，保留未知及多部位选项',()=>{
  const g=group(80,170,'eye');g.intent={kind:'compare',areas:['眼下']};
  const bad=cut('a','眼下推开');
  bad.asset.segments=[{start:0,end:3,description:'在嘴角点涂遮瑕，完成后眨眼表情展示妆效',action:'眼下推开'},
    {start:3,end:9,description:'在眼下点涂推开'}];
  const right={...bad,pos:90},unknown=cut('b'),both=cut('c','在嘴角和眼下分别涂抹');
  const keep=screen(g,[bad,right,unknown,both]);
  assert.deepEqual(keep,[right,unknown,both]);
  assert.equal(summary([g],[]).conflicts,1);
  assert.equal(bad.asset.segments.length,2);
});
test('按整条时间线试排，只计覆盖差额，不拆锁定、重复、已审或互斥的区间',()=>{
  const original=group(30,120,'old',true),long=group(30,180,'new');
  const lock={...group(190,240,'lock'),locked:true},same=group(260,380,'old');
  const tried={...group(420,490,'tried'),tried:new Set(['tried@0'])};
  const blocked={...group(510,580,'blocked'),blockedSources:new Set(['blocked'])};
  const list=[long,original,lock,same,tried,blocked];
  const out=focus(list,600,90,120,4);
  // Moving the same take from a 90-frame slot to a 120-frame slot
  // replaces the old placement. Only the extra 30 frames count.
  assert.deepEqual(out.map(x=>[x.c.asset.id,x.gain]),[['new',60],['old',30]]);
  assert.equal(long.approved.length,0);
  assert.equal(original.approved[0].key,'old@0');
  assert.deepEqual(focus(list,600,120,120,4),[]);
});
test('续剪停滞后只找未试过且足以补足全片的来源，不能复审同一来源的近邻剪点',()=>{
  const gs=[group(30,150,'a'),group(180,300,'b'),group(330,450,'c')];
  for(const g of gs){
    const id=g.pending[0].asset.id;
    g.pending.push(cut(id,'',1),cut(id+'-new'));
    g.assessedOrigins=new Set([id]);
  }
  const fresh=focus(gs,1800,0,360,5,8,true);
  const band={lower:20,target:20,upper:23};
  assert.deepEqual(fresh.map(x=>x.c.asset.id),['a-new','b-new','c-new']);
  assert.equal(route(gs,fresh,1800,band,[{parts:[]}],5).length,3);
  assert.equal(route(gs,fresh.slice(0,2),1800,band,[{parts:[]}],5).length,0);
});
test('首轮试排只优先复核能达标的最小组合，同批差异不足不能作为推荐组合',()=>{
  const existing=group(0,100,'old',true),a=group(150,200,'a'),b=group(230,280,'b'),c=group(320,423,'c');
  const gs=[existing,a,b,c],band={lower:20,target:20,upper:23};
  const ranked=focus(gs,1000,100,200,4);
  assert.equal(ranked.length,3);
  const route1=route(gs,ranked,1000,band,[]);
  assert.deepEqual(route1.map(x=>x.c.asset.id),['c']);
  assert.deepEqual(route(gs,ranked,1000,band,[{parts:[]}]),[]);
  assert.equal(gs[3].approved.length,0);
});
const disputed=()=>({passed:false,score:92,veto:['字幕冲突'],issueFrame:30,
  reason:'手伸入拿取存在动作问题；所有字幕均为独立换句，无同句重叠、残留或样式突变。'});
const sample=async(reader,record,cacheOnly=false)=>{
  const indices=[0,9,10,14,22,30,39,48,49,50,51,87];
  await reader.explain(record,[{start:10,end:50}],indices,indices.map(i=>Buffer.from('img-'+i)),()=>({originalCaption:[0,3,'文案']}),cacheOnly);
};
test('自相矛盾的否决单独提示，真实的刷头跳切和正常否决照常处理',async()=>{
  const row=disputed();
  assert.ok(auditConflict(row));
  assert.equal(auditConflict({...row,veto:['动作截断'],reason:'手部姿势和刷头位置不连续，字幕无冲突'}),'');
  assert.equal(auditConflict({...row,reason:'同句字幕颜色跳变，有重叠'}),'');
  for(const env of [{},{OPENAI_API_KEY:'unused'},{SHOTFLOW_OPENAI_REVIEW:'1'}]){
    const r=secondLook({env,request:async()=>assert.fail('未开启时不许联网')});
    await sample(r,row);assert.equal(r.stats.requests,0);
    assert.ok(row.dispute);assert.equal(row.passed,false);
    assert.equal(status({continuity:row}),'检查版');
  }
});
test('可选接口只读争议关键帧，一批最多一次，缓存模式、重复请求与越界答复不会放行',async()=>{
  for(const frame of [30,999]){
    const env={OPENAI_API_KEY:'mock',SHOTFLOW_OPENAI_REVIEW:'1'};
    let calls=0,body;
    const reader=secondLook({env,request:async(url,opts)=>{
      calls++;body=JSON.parse(opts.body);
      const data={issue:'动作顺序',frames:[frame],reason:'需要核对前后动作'};
      return {ok:true,json:async()=>({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(data)}]}]})};
    }});
    const a=disputed(),b=disputed();
    await sample(reader,a,true);assert.equal(calls,0);
    await Promise.all([sample(reader,a),sample(reader,b)]);
    assert.equal(calls,1);assert.equal(reader.stats.hits,1);assert.equal(body.store,false);
    assert.ok(body.input[0].content.filter(p=>p.type==='input_image').length<=10);
    assert.equal(JSON.stringify(body).includes('mock'),false);
    assert.deepEqual(a.advisory,b.advisory);
    assert.equal(!!a.advisory.unavailable,frame===999);
    assert.equal(a.passed,false);assert.deepEqual(a.veto,['字幕冲突']);
  }
});
function fixture(){
  const scenes=Array.from({length:5},(_,i)=>({id:'s'+i,start:i*4,end:i*4+4,text:'这款产品',visualDescription:'手持产品展示',
    timingSource:'subtitle-sampling',subtitleText:'这款产品',contentJoin:false,contentJoinSource:'manual'}));
  const assets=Array.from({length:8},(_,i)=>({id:'a'+i,name:'同款'+i,path:__filename,enabled:true,duration:4,
    segments:[{start:0,end:4,action:'产品展示',description:'手持同款遮瑕液展示笔身',overlay:false}]}));
  const context={productionScenes:scenes,benchmark:{id:'b',path:'ref',duration:20,cutTimes:[4,8,12,16]},assets};
  const matched=matchScenes(scenes,assets,{original:true,automatic:true,rebuildSubtitles:true,useOriginalTiming:true});
  const reviews=[],recoveries=[];
  const store={classify:async()=>new Map(),cached:async()=>undefined,controller:governor(),
    review:async cut=>{reviews.push(cut.asset.id);return {decision:'动作不清'}},
    continuity:{source:async()=>scenes.map((s,i)=>({start:s.start*30,end:s.end*30,type:i===1?'product':'speaker',script:s.text})),
      review:async()=>({passed:false,intervals:[],reason:'无新增画面'})}};
  return {reviews,recoveries,dep:{body:{matchingStrategy:'adaptive',replacementTargetPercent:20,requestedOutputCount:5,previewPolicy:'joint',resolution:'720'},
    total:600,context,matched,store,cache:{subtitleStyles:new Map()},report:async()=>{},
    readStyles:async(b,r,items)=>Object.fromEntries(items.map(i=>[i.key,{verified:true,renderFont:{}}])),
    pictures:{compare:async()=>'different',duplicatesOriginal:async()=>false},
    replenish:async(gaps,local)=>{recoveries.push(local);return {summary:{imported:0}}},
    render:async()=>{throw Error('测试无需渲染')}}};
}
test('四处固定位置，各十条独立素材，能联合预排十组且全部45对保留实质差异',()=>{
  const {shortlist,jointSelection,estimate}=require('../adaptive-planner');
  const {qualifies}=require('../picture-review');
  const groups=[60,260,460,660].map(start=>{
    const g=group(start,start+120,'');
    g.choices=g.approved=Array.from({length:10},(_,i)=>cut(start+'-'+i));
    g.pending=[];
    return g;
  });
  const band={lower:20,target:20,upper:23};
  const chosen=jointSelection(groups,shortlist(groups,2400,band,10,[]),[],10);
  assert.equal(chosen.length,10);
  for(const [i,row] of chosen.entries())for(const p of chosen.slice(0,i)){
    const diff=estimate(p.parts,row.parts);
    assert.ok(qualifies(diff));assert.equal(diff.shifted,0);
  }
});
test('长素材只剪掉动作前后冗余，三个关键帧不能同时放入则不送审',async()=>{
  for(const times of [[.25,2.1,4.2],[.1,2.1,4.22]]){
    const {dep}=fixture(),cuts=[];
    for(const a of dep.context.assets){a.duration=4.7;a.segments[0].end=4.7}
    dep.store.locate=async()=>[{evidenceTimes:times}];
    dep.store.review=async cut=>{cuts.push(cut);return {decision:'未通过'}};
    await batch(dep);
    if(times[0]===.1)assert.equal(cuts.length,0);
    else{
      assert.ok(cuts.length>0);
      for(const c of cuts){
        assert.deepEqual(c.evidenceTimes,times);
        assert.ok(c.sourceStart<=times[0]&&c.sourceStart+4>times[2]);
      }
    }
  }
});
test('两轮无增益时先查一次本地缓存，末轮只审新候选，仍不合格就停止',async()=>{
  const {dep,reviews,recoveries}=fixture();
  const res=await batch(dep);
  assert.deepEqual(recoveries,[true]);
  assert.equal(res.stats.rounds,3);
  assert.equal(res.stats.director.waves.at(-1).finalLook,true);
  assert.equal(reviews.length,3);assert.equal(new Set(reviews).size,3);
  assert.equal(res.tasks.length,0);
});
test('查重前移后重新挑选，缓存预估不触发方舟及补料',async()=>{
  const {dep,reviews,recoveries}=fixture();
  let calls=0;
  dep.estimateOnly=true;dep.body.verifiedOnly=true;
  dep.pictures.duplicatesOriginal=async()=>++calls<=2;
  const estimate=await batch(dep);
  assert.equal(estimate.priority.originalDuplicates,2);
  assert.equal(estimate.priority.routeCount,1);
  assert.equal(estimate.verifiedFrames,0);
  assert.deepEqual(reviews,[]);assert.deepEqual(recoveries,[]);
});
test('临近换句的估算时间只作上下文，原字幕和音轨不移动，已按新规则否决的剪点不重复尝试',()=>{
  const {sample,previousTimingIssue,RULE}=require('../review-timing');
  const cue={estimated:true,speech:[31.64,32.72,'它除了贵'],originalCaption:[31.625,32.625,'它除了贵']};
  const x=sample(cue,951);
  assert.equal(x.nearBoundary,true);assert.equal(x.speech,undefined);assert.deepEqual(x.nearbyCaption,cue.originalCaption);
  assert.equal(sample(cue,966),cue);
  assert.equal(sample({...cue,estimated:false},951).speech,cue.speech);
  const ctx={timingReport:{units:[{timingEstimated:true,audioStart:31.64,audioEnd:32.72}]}};
  const row={start:869/30,end:952/30,at:951/30,veto:['字幕冲突'],reason:'原语音已切换，字幕残留'};
  assert.ok(previousTimingIssue(row,ctx));
  for(const change of [{at:949/30},{reviewRule:RULE},{veto:['动作截断','字幕冲突']},{reason:'语音切换后同屏双字幕残留'}])
    assert.equal(previousTimingIssue({...row,...change},ctx),false);
});
test('同帧复审明确提示 951 帧，发生争议仍不交付，不新增模型请求',async t=>{
  const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'shotflow-test-edges-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const {reviewer}=require('../continuity');
  let calls=0,items;
  const r=reviewer({root,model:'mock',apiKey:'mock',controller:governor(),
    readFrames:async(file,ts)=>ts.map(n=>Buffer.from(file+n)),
    request:async(url,opts)=>{
      calls++;items=JSON.parse(opts.body).messages[1].content.filter(x=>x.type==='text').map(i=>JSON.parse(i.text));
      const reply={scores:[24,24,19,14,9,5],uncertain:false,veto:['字幕冲突'],reason:'同句残留',issueFrame:951,origin:'edit'};
      return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(reply)}}]})};
    }});
  const ctx={productionScenes:[],benchmark:{path:'bench'},story:[{start:0,end:869},{start:869,end:952},{start:952,end:1100}],
    timingReport:{units:[{timingEstimated:true,audioStart:31.64,audioEnd:32.72,audioText:'它除了贵'}]}};
  const run=()=>r.preview(ctx,[{start:869,end:952}],async()=>({file:'window',key:'rendered'}),[]);
  assert.equal((await run()).passed,false);assert.equal((await run()).hits,1);
  assert.equal(calls,1);assert.ok(items[0].verifyAgainstOriginal.includes(951));
  assert.ok(items.some(x=>x.reference&&x.frame===951));
  assert.deepEqual(items[0].captionSwitchPairs,[[951,952]]);
  assert.equal(items.filter(x=>x.reference&&x.frame===952).length,1);
  assert.ok(items.some(x=>x.frame===952&&x.changed===false));
  assert.ok(items.some(x=>x.frame===951&&x.changed&&x.nearBoundary&&!x.speech));
});
test('按上批参数只做本地续剪预估，不提交、不重复请求、不覆盖当前数量或已有成片',async()=>{
  const vm=require('node:vm'),fs=require('node:fs');
  class Element{
    constructor(){this.children=[];this.value='';this.dataset={}}
    append(...els){this.children.push(...els)}
    replaceChildren(...els){this.children=els}
    querySelector(){return new Element()}
    querySelectorAll(){return [new Element(),new Element(),new Element()]}
    setAttribute(){} after(){} addEventListener(){} checkValidity(){return true}
  }
  const elements=new Map(),$=key=>{
    if(!elements.has(key))elements.set(key,new Element());
    return elements.get(key);
  };
  const window={deliveryStatus:()=> '合格'},calls=[];
  $('variantCount').value='10';
  const post=async (url,body)=>{
    calls.push([url,body]);
    return {resumedCount:1,projectedCount:1,total:5991,projectedFrames:827,minimumFrames:1199};
  };
  const locks=[{sourceRange:{start:1,end:2},locked:true}];
  const recipe={engine:9,target:20,count:5,materialScope:'ph',resolution:'1080',locks};
  vm.runInNewContext(fs.readFileSync(require.resolve('../public/studio.js'),'utf8'),{
    $,window,currentWorkspaceId:'ph',materialScope:()=>'all',document:{createElement:()=>new Element()},setInterval(){},clearTimeout(){},
    renderJobActive:false,renderSubmitting:false,data:{benchmark:{id:'b'}},productionMode:()=>'none',
    setExport(){},setVideoExport(){},URLSearchParams,post,esc:String,fmt:String});
  window.studioResult({id:'previous',status:'completed',benchmarkId:'b',recipe,
    result:{tasks:[{id:'approved'}],requestedCount:5}});
  const [first,buttons,panel]=$('batchRows').children;
  assert.equal(first.dataset.taskId,'approved');
  const check=buttons.children.find(b=>b.textContent==='按上批设置预估续剪');
  assert.equal(calls.length,0);
  await Promise.all([check.onclick(),check.onclick()]);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)),[['/api/production/estimate',{
    benchmarkId:'b',requestedOutputCount:5,replacementTargetPercent:20,materialScope:'all',resolution:'1080',locks}]]);
  assert.match(panel.children[0].textContent,/已保留 1 条，预计可新增 0 条.*13.80%.*12.40 秒/);
  assert.equal($('variantCount').value,'10');
  assert.equal($('batchRows').children[0],first);
});

test('预排扣除与已选镜头冲突的净时长，最终实测不沿用预判',()=>{
  const old=group(0,120,'a',true),newShot=group(150,220,'b');
  newShot.pending[0].forecastConflicts=['a'];
  assert.equal(focus([old,newShot],900,120,180,4).length,0);
  newShot.approved=newShot.pending;
  const actual=require('../adaptive-planner').schedules([old,newShot],900,{target:20,lower:20,upper:23})[0];
  assert.equal(actual.frames,190);
});
test('已有动作定位放不下，不把已经耗尽的原始起点重新放入待审',async()=>{
  const {dep}=fixture();
  for(const a of dep.context.assets){a.duration=4.7;a.segments[0].end=4.7}
  dep.store.locate=dep.store.located=async()=>[{evidenceTimes:[.1,2.1,4.22]}];
  const z=await batch({...dep,estimateOnly:true});
  assert.equal(z.usableFrames,0);
  assert.equal(z.verifiedFrames,0);
});
