'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {intent,features,classify}=require('../adaptive-intent');
const {windows,indexAssets,captionTrack}=require('../adaptive-windows');
const {buildPlan,schedules,estimate,shortlist,recoverStyles}=require('../adaptive-planner');
const {styleKey,layout,checkCoverage}=require('../original-production');
const {matchScenes}=require('../storyboard');
const {validate}=require('../action-evidence');
const {batch}=require('../batch-engine');
const {governor}=require('../vision-runtime');
const {qualifies}=require('../picture-review');
const band={target:20,lower:20,upper:23};
function scene(i,text='它除了贵',duration=2){
  return {id:'s'+i,start:i*duration,end:(i+1)*duration,text,visualDescription:'车窗外秋景，手持产品展示',timingSource:'subtitle-sampling',subtitleText:text};
}
function asset(i,duration=4){
  return {id:'a'+i,name:'同款'+i,path:__filename,enabled:true,duration,segments:[{start:0,end:duration,action:'产品展示',description:'手持同款遮瑕液展示笔身',overlay:false}]};
}
function make(scenes,assets=[asset(1)]){
  const context={productionScenes:scenes,benchmark:{id:'b',path:'ref',duration:scenes.at(-1).end,cutTimes:[]},assets,originalLocks:scenes.filter(s=>s.retainOriginal)};
  const matched=matchScenes(scenes,assets,{original:true,automatic:true,rebuildSubtitles:true,useOriginalTiming:true});
  return {context,matched,groups:windows(matched,context)};
}
test('同款展示能跨两镜，价格评价不强制复刻车窗及手提包',()=>{
  const {groups,matched}=make([scene(0),scene(1,'真的挑不出其他缺点')]);
  const g=groups.find(g=>g.length===120);assert.ok(g?.choices.length);assert.equal(g.intent.level,'free');
  assert.ok(!g.script[0].visual.includes('车窗'));
  const plan=buildPlan(groups,groups.map(x=>x===g?g.choices[0]:null),matched,120);
  assert.equal(plan.length,1);assert.equal(plan[0].captionTiming.cues.length,2);
});
test('指定部位和工具不随场景放宽，口播泛卖点可换手法',()=>{
  assert.equal(intent({text:'特别好推开',visualDescription:'手指眼下推开'}).level,'benefit');
  const p=intent({text:'用粉扑在眼下推开'}, {kind:'blend',level:'benefit',goal:'推开'});
  assert.deepEqual(p.areas,['眼下']);assert.deepEqual(p.tools,['粉扑']);assert.equal(p.level,'strict');
  const a=asset(0);a.segments[0].description='手指在额头推开膏体';
  const sc=scene(0,'用粉扑在眼下均匀的涂开');
  assert.equal(make([sc],[a]).groups[0].choices.length,0);
});
test('镜头边界差两帧时，手背喷水与前镜面部展示分开取证',()=>{
  const ss=[scene(0,'展示妆面'),{...scene(1,'它防水防汗'),visualDescription:'手背喷水后有水珠'}];
  const {context,matched}=make(ss);
  context.benchmark.cutTimes=[2+2/30];
  const gs=windows(matched,context),g=gs.find(x=>x.start===62);
  assert.deepEqual(g.intent.checks,['handDrops']);assert.deepEqual(g.intent.areas,['手背']);
  assert.equal(gs.some(x=>x.start<62&&x.end>62&&x.choices.length),false);
  assert.equal(ss[1].start,2);
  const face=intent({text:'防水',visualDescription:'脸颊喷水后有水珠'});
  assert.deepEqual(face.checks,['drops']);
  const ok={area:'脸',tool:'喷雾',action:'喷',result:'水滴',evidence:[1,2,3],areaOK:true,productOK:true,toolOK:true,resultOK:true,adjacentOK:true,checks:{handDrops:3}};
  assert.equal(validate(ok,{intent:face},[0,.5,1]),null);
});
test('一镜用两段短素材完整覆盖或局部保留，拆分不增加独立动作数',()=>{
  const {groups,matched,context}=make([scene(0,'它除了贵',4)],[asset(1,2),asset(2,2)]);
  const [row]=schedules(groups,120,{target:100,upper:100,lower:100},'choices');
  assert.equal(row.frames,120);assert.equal(row.parts.length,2);
  assert.equal(estimate(row.parts,[]).actions,1);
  const pieces=layout(buildPlan(groups,row.picks,matched,120),context,{rebuildSubtitles:true});
  assert.equal(pieces.length,2);assert.notEqual(pieces[0].item.assetId,pieces[1].item.assetId);
  assert.equal(pieces[1].cues[0].start,0);
  const [partial]=schedules(groups,120,{target:50,lower:47,upper:50},'choices');
  assert.equal(partial.frames,60);
  const kept=layout(buildPlan(groups,partial.picks,matched,120),context,{rebuildSubtitles:true});
  assert.equal(kept.filter(x=>!x.item).length,1);
  assert.equal(checkCoverage(kept,{replacementTargetPercent:50}).passedSeconds,2);
});
test('不改手动分组、不跨原片锁定、保护第一人称年龄',()=>{
  const list=[scene(0),{...scene(1),contentJoinSource:'manual',contentJoin:false},{...scene(2),retainOriginal:true},scene(3,'我今年四十岁了')];
  const {groups}=make(list);
  assert.ok(groups.every(g=>g.end<=120&&!(g.start<60&&g.end>60)));
});
test('干净素材子区间保留证据帧，未去字幕片段不入选',()=>{
  const a=asset(3);a.segments[0].actions=[{start:.2,end:2,action:'法令纹点涂',evidenceTimes:[.2,.5,1.9]}];
  const b=asset(2);b.segments[0].overlay=true;
  const rows=indexAssets({benchmark:{path:'orig'},assets:[a,b]});
  assert.deepEqual(rows.map(x=>x.min),[0,6]);assert.equal(rows[1].times.length,3);
  assert.ok(features(rows[1].text).tags.includes('fold'));
});
test('相邻样式须一致，不跨行复制强调色，字幕错误原句不回填',()=>{
  const cues=[0,1,2].map(i=>({sampleStart:i,sampleEnd:i+1,text:'字幕'+i}));
  const sample={fontFamily:'黑体',fontWeight:700,x:.5,y:.78,size:.04,outline:.09,verified:true,renderFont:{},highlights:[]};
  const styles=new Map([[styleKey(cues[0]),sample],[styleKey(cues[2]),{...sample,y:.70}]]);
  assert.equal(recoverStyles(cues,styles),0);
  styles.set(styleKey(cues[2]),sample);
  assert.equal(recoverStyles(cues,styles),1);assert.deepEqual(styles.get(styleKey(cues[1])).highlights,[]);
  const {matched,context}=make([scene(0)]);
  matched[0].captionTiming.cues[0].text='�';
  assert.deepEqual(captionTrack(matched,context)(0,60),[]);
});
test('同一动作只改切点，不能充当两个错开动作',()=>{
  const a=[{start:0,end:62,origin:'A',id:1}],b=[{start:18,end:100,origin:'B',id:1}];
  assert.deepEqual(estimate(a,b),{frames:100,actions:1,shifted:0});
});
test('先排五个候选版本，所有组合在目标内且两两满足差异',()=>{
  const gs=Array.from({length:18},(_,i)=>({start:i*120,end:i*120+120,length:120,action:i,approved:[
    {uid:i,key:'a'+i,score:90,interval:{key:'file'+i,start:0,end:4}}]}));
  const rows=shortlist(gs,2400,band,5,[]).slice(0,5);
  assert.equal(rows.length,5);
  for(const [i,row] of rows.entries()){
    assert.equal(row.frames,480);for(const r of rows.slice(0,i))assert.ok(qualifies(estimate(row.parts,r.parts)));
  }
});
test('智能编排在卖点服务断开且没有可验证证据时仍生成检查版',async()=>{
  const {matched,context}=make([scene(0),scene(1)]);
  const controller=governor(),cache={subtitleStyles:new Map()};
  const store={classify:async()=>new Map(),cached:async()=>undefined,review:async()=>({deferred:'HTTP 500'}),controller};
  const pics={compare:async()=>'different',duplicatesOriginal:async()=>false};
  const result=await batch({body:{matchingStrategy:'adaptive',replacementTargetPercent:20,requestedOutputCount:5},context,matched,
    report:async()=>{},store,pictures:pics,cache,readStyles:async(b,r,s)=>Object.fromEntries(s.map(x=>[x.key,{verified:true,renderFont:{}}])),
    total:120,render:async(plan,verified)=>{assert.ok(verified.diagnostic);await verified.validate(layout(plan,context,{rebuildSubtitles:true}));return {output:'check'}}});
  assert.equal(result.tasks.length,0);assert.equal(result.previews.length,1);assert.ok(result.retryQueue.length);
});
test('同一位置换来源分开报告，局部回退不重复累计',()=>{
  const {compareWindows}=require('../adaptive-report');
  const clip=(start,end,source)=>({start,end,source,sourceStart:0});
  const delta=compareWindows([clip(0,60,'one'),clip(90,120,'two')],[clip(0,30,'one'),clip(90,120,'three'),clip(120,180,'four')]);
  assert.deepEqual(delta,{netSeconds:1,netFrames:30,unchangedCutSeconds:1,newPositionSeconds:2,restoredOriginalSeconds:1,otherCutAtSamePositionSeconds:1});
});
test('五条实算组合，每条按原片区间复核后再做10对渲染后检查',async()=>{
  const scenes=Array.from({length:20},(_,i)=>({...scene(i,'这款产品',4),contentJoin:false,contentJoinSource:'manual',retainOriginal:i>15}));
  const {matched,context}=make(scenes,Array.from({length:16},(_,i)=>asset(i,4)));
  let checks=0;
  const controller=governor(),cache={subtitleStyles:new Map()};
  const store={classify:async()=>new Map(),cached:async()=>undefined,controller,review:async()=>({decision:null,evidence:{evidenceTimes:[0,1,3],result:'产品展示'}})};
  const pics={compare:async()=>'different',duplicatesOriginal:async()=>false,detail:async(a,b)=>{
    if(a[0].file.startsWith('output'))checks++;
    const transform=z=>z.filter(x=>x.replaced).map(x=>({...x,id:x.group}));
    const result=estimate(transform(a),transform(b));
    return {...result,seconds:result.frames/30};
  }};
  let n=0;
  const result=await batch({body:{matchingStrategy:'adaptive',replacementTargetPercent:20,requestedOutputCount:5},context,matched,report:async()=>{},store,
    pictures:pics,cache,readStyles:async(b,r,items)=>Object.fromEntries(items.map(i=>[i.key,{verified:true,renderFont:{}}])),
    total:2400,render:async(plan,verified)=>{
      const parts=layout(plan,context,{rebuildSubtitles:true});
      await verified.validate(parts);
      const detail=checkCoverage(parts,{replacementTargetPercent:20});assert.ok(detail.passed);
      assert.equal(parts.some(p=>p.item&&p.end>1920),false);
      const output='output'+(++n);await verified.after(output);
      return {output,replacementCoverage:detail};
    }});
  assert.equal(result.tasks.length,5);assert.equal(checks,10);assert.equal(result.pairs.length,10);
  assert.ok(result.pairs.every(qualifies));
});
test('橘色与黄色同画面时，出现橘色但手指指错色块不能通过',()=>{
  const s=scene(0,'先用橘色');
  const mixed=asset(1);
  mixed.segments[0].description='手上三道试色，米白、橘红、浅黄，先指向黄色';
  const {groups}=make([s],[mixed]);
  const p=groups[0].intent;
  assert.equal(p.color,'橘色');assert.equal(groups[0].choices.length,0);
  const record={area:'手背',tool:'手指',action:'指色',result:'指向橘色',areaOK:true,toolOK:true,resultOK:true,productOK:true,adjacentOK:true,evidence:[1,2,4],checks:{color:2}};
  const check=()=>validate(record,{intent:p},[0,.2,.4,.6]);
  assert.equal(check(),null);
  record.colorProof={name:'黄色',frames:[2,3],unambiguous:true};assert.equal(check(),null);
  record.colorProof.name='橘色';record.colorProof.unambiguous=false;assert.equal(check(),null);
  record.colorProof.unambiguous=true;assert.deepEqual(check().colorTimes,[.2,.4]);
});
test('手动连接的段落遇到锁定原画时，保护整组',()=>{
  const s=scene(0),t={...scene(1),contentJoin:true,contentJoinSource:'manual',retainOriginal:true};
  assert.equal(make([s,t]).groups.length,0);
});
test('同镜年龄自述之后的我的习惯延续原出镜人',()=>{
  assert.equal(make([scene(0,'我今年40岁了'),scene(1,'我的习惯其实很简单')]).groups.length,0);
});
test('联合预览不裁成首条任务，5 条成片实际逐对复查，成片混入锁定或不足 12 秒差异都不可放行',async t=>{
  const fs=require('node:fs/promises'),path=require('node:path');
  const {grade,status,VERSION}=require('../continuity');
  const dir=await fs.mkdtemp(path.join(require('node:os').tmpdir(),'joint-preview-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const scenes=Array.from({length:20},(_,i)=>({...scene(i,'这款产品',4),contentJoin:false,contentJoinSource:'manual',retainOriginal:i>15}));
  const {matched,context}=make(scenes,Array.from({length:16},(_,i)=>asset(i,4)));
  const ok=grade({scores:[25,25,20,15,10,5],uncertain:false,veto:[],reason:'动作完整'});
  const store={classify:async()=>new Map(),cached:async()=>undefined,controller:governor(),
    review:async()=>({decision:null,evidence:{evidenceTimes:[0,1,3],result:'产品展示'}}),
    continuity:{source:async()=>scenes.map(s=>({start:s.start*30,end:s.end*30,type:'product',script:s.text})),
      review:async()=>({version:VERSION,technical:true,originalAudio:true,duplicateCheck:true,passed:true,score:100,overall:ok,intervals:[ok]})}};
  let rendered=0,pairChecks=0;
  const result=await batch({body:{matchingStrategy:'adaptive',replacementTargetPercent:20,requestedOutputCount:5,previewPolicy:'joint',resolution:'1080'},
    context,matched,report:async()=>{},store,total:2400,cache:{subtitleStyles:new Map()},
    readStyles:async(b,r,items)=>Object.fromEntries(items.map(i=>[i.key,{verified:true,renderFont:{}}])),
    pictures:{compare:async()=>'different',duplicatesOriginal:async()=>false,detail:async(a,b)=>{
      const parts=z=>z.filter(x=>x.replaced).map(x=>({...x,id:x.group}));
      if(a[0].file.startsWith('output'))pairChecks++;
      const d=estimate(parts(a),parts(b));
      return {...d,seconds:d.frames/30};
    }},
    render:async(plan,verified)=>{
      const parts=layout(plan,context,{rebuildSubtitles:true,safeEdges:verified.safeEdges});
      await verified.validate(parts);
      assert.equal(verified.diagnostic,false);
      assert.ok(parts.every(p=>!p.item||p.end<=1920));
      const output='output'+(++rendered),manifest=path.join(dir,output);
      await verified.after(output);await fs.writeFile(manifest,'{}');
      return {output,manifest,replacementCoverage:checkCoverage(parts,{replacementTargetPercent:20})};
    }});
  assert.equal(result.firstOnly,false);
  assert.equal(result.tasks.length,5,JSON.stringify(result.failures));
  assert.equal(rendered,5);
  assert.equal(pairChecks,10);
  assert.equal(result.pairs.length,10);
  assert.ok(result.pairs.every(qualifies));
  assert.ok(result.tasks.every(t=>t.manualExport&&status(t)==='合格'));
  assert.equal(result.stats.actualFrames,480);
  assert.equal(result.stats.actualMissingSeconds,0);
});
