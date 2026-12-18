const test=require('node:test');
const assert=require('node:assert/strict');
const {groupScenes,timedLines,frameSpans,segmentPreviewTimes,applyContinuity,resizeGroup,splitGroupAt}=require('../public/story-groups');
const {matchScenes,renderSubtitleCues}=require('../storyboard');
const scenes=[
  {id:'a',start:0,end:2,text:'演示产品'},
  {id:'b',start:2,end:4,text:'展示包装',continuity:{previousId:'a',link:'same'}},
  {id:'c',start:4,end:6,text:'切到另一场景',continuity:{previousId:'b',link:'separate'}},
  {id:'d',start:6,end:8,text:'回到上一产品',continuity:{previousId:'b',link:'same'}}
];
test('归组仅连接紧邻镜头，换场、换人和未确认切点保留边界',()=>{
  assert.deepEqual(groupScenes(scenes,[2,4,6]).map(g=>g.indices),[[0,1],[2],[3]]);
  assert.deepEqual(groupScenes([scenes[0],{...scenes[1],contentJoin:false}],[2]).map(g=>g.indices),[[0],[1]]);
  assert.deepEqual(groupScenes([scenes[0],{...scenes[1],start:7,end:9,contentJoin:true}],[2]).map(g=>g.indices),[[0],[1]]);
  const uncertain={...scenes[1],continuityCheck:{previousId:'a',status:'uncertain'}};
  assert.deepEqual(groupScenes([scenes[0],uncertain],[]).map(g=>g.indices),[[0],[1]]);
  assert.deepEqual(groupScenes([scenes[0],{...uncertain,contentJoin:true,contentJoinSource:'manual'}],[]).map(g=>g.indices),[[0,1]]);
});
test('对标缩略图剔除临近切点的短画面，也保留确实很短的单镜',()=>{
  assert.deepEqual(frameSpans({start:4.76,end:7.72},[4.8,6.066667,7.7],32.085),[
    {start:4.8,end:6.066667},{start:6.066667,end:7.7}
  ]);
  assert.deepEqual(frameSpans({start:7.72,end:10.08},[7.7],32.085),[{start:7.72,end:10.08}]);
  assert.deepEqual(frameSpans({start:0,end:.1},[],32.085),[{start:0,end:.1}]);
});
test('段落三张预览贴近段首、段中和段尾，尾图避开下一段',()=>{
  const frames=segmentPreviewTimes([{start:0,end:4.76},{start:4.76,end:7.72}],[1.033,2.167,4.8,6.067,7.7],32.085);
  assert.deepEqual(frames.map(time=>time.toFixed(2)),['0.08','3.85','7.62']);
  const short=segmentPreviewTimes([{start:2,end:2.12}],[],8);
  assert.equal(short.length,3);
  assert.ok(short[0]>2&&short[0]<short[1]&&short[1]<short[2]&&short[2]<2.12);
});
test('调整段尾时同步移动下一段段首，保留镜头及原字幕',()=>{
  const revised=resizeGroup(scenes,[0,1],0,4.2,8);
  assert.equal(revised[1].end,4.2);
  assert.equal(revised[2].start,4.2);
  assert.equal(revised[2].contentJoinSource,'manual');
  assert.deepEqual(revised.map(s=>s.text),scenes.map(s=>s.text));
  assert.throws(()=>resizeGroup(scenes,[0,1],0,6.1,8),/相邻镜头过短/);
  assert.equal(scenes[1].end,4);
});
test('按播放位置切开镜头并保留各自字幕，已有切点可直接另起一段',()=>{
  const text='先展示产品，最后展示包装。';
  const source=[{id:'a',start:0,end:4,text,retainOriginal:true,recognitionSync:{text,cues:[
    {start:0,end:2,text:'先展示产品'},{start:2,end:4,text:'最后展示包装'}
  ]}},{...scenes[2],contentJoin:true}];
  const split=splitGroupAt(source,[0,1],2,'b',s=>s.text);
  assert.equal(split.scenes[0].text,'先展示产品，');
  assert.equal(split.scenes[1].text,'最后展示包装。');
  assert.equal(split.scenes[0].end,2);
  assert.equal(split.scenes[1].start,2);
  assert.ok(split.scenes[1].retainOriginal);
  assert.deepEqual(groupScenes(split.scenes).map(g=>g.indices),[[0],[1,2]]);
  const atExisting=splitGroupAt(source,[0,1],4.02,'unused',s=>s.text);
  assert.equal(atExisting.scenes.length,2);
  assert.equal(atExisting.scenes[1].contentJoin,false);
});
test('连续画面归入上一段，产品画面另起一段，保留字幕和手动分段',()=>{
  const source=[
    {...scenes[0],contentJoin:false,contentLabel:'红衣 · 上脸展示'},
    {...scenes[1],contentJoin:false,contentLabel:'产品搅拌与质地',captionText:'第二句'},
    {...scenes[2],contentJoin:true},
    {...scenes[3],contentJoin:false,contentJoinSource:'manual'}
  ];
  const notes=[
    {id:'b',previousId:'a',link:'same'},
    {id:'c',previousId:'b',link:'separate'},
    {id:'d',previousId:'c',link:'same'}
  ];
  const result=applyContinuity(source,notes);
  assert.equal(result.changes,2);
  assert.deepEqual(groupScenes(result.scenes).map(g=>g.indices),[[0,1],[2],[3]]);
  assert.deepEqual(result.scenes.map(s=>[s.start,s.end,s.text,s.captionText]),source.map(s=>[s.start,s.end,s.text,s.captionText]));
  assert.equal(result.scenes[2].contentLabel,'产品搅拌与质地');
});
test('逐条预览沿用原片字幕时段，导出时随本镜配音缩放且不越界',()=>{
  const scene={...scenes[0],recognitionSync:{text:scenes[0].text,caption:'演示\n产品',cues:[{start:.2,end:.7,text:'演示'},{start:1,end:1.8,text:'产品'}]}};
  assert.deepEqual(timedLines(scene,scene.text).map(c=>[c.start,c.end]),[[.2,.7],[1,1.8]]);
  const [plan]=matchScenes([scene],[]);
  assert.deepEqual(renderSubtitleCues(plan,4),[{start:.4,end:1.4,text:'演示'},{start:2,end:3.6,text:'产品'}]);
  assert.ok(timedLines({...scene,captionText:'人工\n修改'},'人工\n修改').every(c=>c.estimated));
});

test('镜内画面切换另起段，跨切点字幕连续显示',()=>{
  const text='拿起遮瑕然后上脸';
  const scene={id:'mixed',start:0,end:4,text,retainOriginal:true,recognitionSync:{text,caption:text,
    cues:[{start:.3,end:3.7,text}]}};
  const split=applyContinuity([scene],[{id:'mixed',cut:2,link:'separate'}]);
  assert.deepEqual(groupScenes(split.scenes,[2]).map(group=>group.indices),[[0],[1]]);
  assert.equal(split.scenes.map(item=>item.text).join(''),text);
  assert.ok(split.scenes.every(item=>item.retainOriginal));
  assert.deepEqual(split.scenes.flatMap(item=>timedLines(item,item.text)).map(c=>[c.start,c.end,c.text]),[[.3,2,text],[2,3.7,text]]);
});

test('短暂停顿只有画面核实后才合段，人工分界优先',()=>{
  const source=[{id:'a',start:0,end:2},{id:'b',start:2.95,end:4}];
  const notes=[{id:'b',previousId:'a',link:'same',bridgeGap:true}];
  assert.equal(groupScenes(source,[]).length,2);
  assert.equal(groupScenes(applyContinuity(source,notes).scenes,[]).length,1);
  assert.equal(groupScenes(applyContinuity([source[0],{...source[1],contentJoin:false,contentJoinSource:'manual'}],notes).scenes,[]).length,2);
});

test('短插镜并入没说完的口播，回主镜换话题仍保留分界',()=>{
  const scenes=[
    {id:'a',start:0,end:2,text:'我真不用担心'},
    {id:'b',start:2,end:4,text:'黑眼圈又出来的问题'},
    {id:'c',start:4,end:7,text:'但它最近卖得特别火'}
  ];
  const notes=[{id:'b',previousId:'a',link:'separate',shortInsert:true},{id:'c',previousId:'b',link:'separate'}];
  assert.deepEqual(groupScenes(applyContinuity(scenes,notes).scenes).map(group=>group.indices),[[0,1],[2]]);
  assert.equal(applyContinuity([{...scenes[0],text:'先说到这里。'},...scenes.slice(1)],notes).scenes[1].contentJoin,false);
  assert.equal(applyContinuity([scenes[0],{...scenes[1],contentJoin:false,contentJoinSource:'manual'},scenes[2]],notes).scenes[1].contentJoin,false);
});
