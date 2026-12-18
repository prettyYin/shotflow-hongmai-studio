const test=require('node:test');
const assert=require('node:assert/strict');
const {importBatch,limitLocalChecks,prioritizeClips,retryInputs,intakeClips,recoverChildren,reserveFingerprint}=require('../finished-materials');
const {duplicateError}=require('../finished-duplicates');

test('同时最多六段，先完成先入库，单段失败不影响其余片段',async()=>{
  const clips=Array.from({length:8},(_,index)=>({id:String(index),action:'素材展示'}));
  const finished=[];
  const updates=[];
  let running=0,peak=0,releaseFirst;
  const first=new Promise(resolve=>{releaseFirst=resolve;});
  const result=await importBatch(clips,async(clip,report)=>{
    peak=Math.max(peak,++running);
    await report(50,'去字幕');
    try{
      if(clip.id==='0')await first;
      if(clip.id==='2')throw Error('仍有残留字幕');
      finished.push(clip.id);
      if(clip.id==='7')releaseFirst();
      return {id:clip.id};
    }finally{running--;}
  },async(_progress,_message,partial)=>{if(partial)updates.push(partial);});
  assert.equal(peak,6);
  assert.equal(finished.at(-1),'0');
  assert.deepEqual(result.saved.map(item=>item.id),['0','1','3','4','5','6','7']);
  assert.equal(result.failures[0].id,'2');
  assert(updates.slice(0,-1).some(partial=>partial.failures[0]?.id==='2'&&partial.saved.length<7));
  assert.deepEqual(updates.at(-1),result);
});

test('六个任务同时等待时本地质检最多运行两个，失败后释放位置',async()=>{
  const check=limitLocalChecks(2);
  let active=0,peak=0;
  const tasks=Array.from({length:6},(_,index)=>check(async()=>{
    peak=Math.max(peak,++active);
    await new Promise(resolve=>setImmediate(resolve));
    active--;
    if(index===1)throw Error('质检失败');
    return index;
  }));
  const results=await Promise.allSettled(tasks);
  assert.equal(peak,2);
  assert.equal(results[1].status,'rejected');
  assert.equal(results[5].value,5);
});

test('重裁检查所有子段，记录部分失败并保留多个独立入库结果',async()=>{
  const parent={id:'parent'},children=[{id:'a'},{id:'b'},{id:'c'}];
  const result=await importBatch([parent],()=>recoverChildren(children,async child=>{
    if(child.id==='b')throw Error('残字');
    return child;
  }),async()=>{});
  assert.deepEqual(result.saved.map(clip=>clip.id),['a','c']);
  assert.equal(result.failures[0].id,'b');
  assert.deepEqual(result.settledIds,['parent']);
});

test('重复指纹并行检查时，首段失败不阻止另一段通过',async()=>{
  const owners=new Map();
  const check=fn=>reserveFingerprint(owners,'same visual',duplicateError,fn);
  const [first,second]=await Promise.allSettled([
    check(async()=>{await new Promise(resolve=>setImmediate(resolve));throw Error('旧字幕残留');}),
    check(async()=>({id:'usable'})),
  ]);
  assert.equal(first.status,'rejected');
  assert.equal(second.value.id,'usable');
  await assert.rejects(check(async()=>assert.fail('已有合格素材')),error=>error.duplicateOf==='usable');
});

test('复核退回补料优先分配不同来源，锁定和字幕重建缺口不占素材名额',()=>{
  const scene=(id,start,text,retainOriginal=false)=>({id,start,end:start+2,text,stage:'usage',retainOriginal,
    recognitionSync:{text,caption:text,cues:[{start,end:start+2,text}]}});
  const scenes=[scene('eye',0,'眼下点涂遮瑕'),scene('line',3,'法令纹点涂遮瑕'),
    scene('locked',6,'眼下点涂遮瑕',true),scene('subtitle',9,'眼下点涂遮瑕')];
  const clip=(id,file,action)=>({id,file,action,description:action,start:10,end:13,stage:'usage',overlay:false});
  const clips=[clip('e1','one','眼下点涂遮瑕'),clip('e2','one','眼下点涂遮瑕'),
    clip('e3','three','眼下点涂遮瑕'),clip('l1','two','法令纹点涂遮瑕')];
  const gaps=scenes.map(({start,end,id})=>({start,end,reason:id==='subtitle'?'原片字幕样式未通过复核':'候选动作未通过'}));
  const {matched,gaps:queue}=prioritizeClips(clips,{scenes,gaps,requestedCount:2});
  assert.deepEqual(queue.map(gap=>gap.start),[0,3]);
  assert.deepEqual(matched.map(item=>item.id),['e1','l1','e3']);
  const ready=prioritizeClips(clips,{scenes,gaps,requestedCount:1,readyIds:new Set(['e3'])});
  assert.deepEqual(ready.matched.map(item=>item.id),['e3','l1']);
  assert.equal(queue[0].sourceCount,2);
  const joined={...scenes[0],id:'continued',start:2,end:4,contentJoin:true};
  const continuous=prioritizeClips(clips,{scenes:[scenes[0],joined],gaps:[gaps[0]]});
  assert.equal(continuous.gaps[0].end,4);
  assert.equal(continuous.gaps[0].candidateCount,0);
  assert.equal(continuous.matched.length,0);
});

test('扫描新增成片时保留已有候选，位置不确定的字幕走本地定位，保护文字不进入',()=>{
  const clip={id:'local',file:'known.mp4',signature:'1:1',start:2,end:5};
  const previous={failures:[],sourceFiles:['known.mp4','empty.mp4'],candidates:[{...clip,id:'original'}],skipped:[
    {...clip,kind:'region'},{...clip,id:'protected',kind:'protected',protectedOverlap:true,start:6,end:8},
  ]};
  assert.deepEqual(retryInputs(['known.mp4','empty.mp4','new.mp4'],previous),[
    {file:'known.mp4',starts:[2]},{file:'new.mp4'},
  ]);
  assert.deepEqual(retryInputs(['known.mp4','new.mp4'],previous,{autoRefill:true}),[{file:'new.mp4'}]);
  assert.deepEqual(intakeClips(previous).map(item=>[item.id,item.overlay]),[['original',undefined],['local',null]]);
});
