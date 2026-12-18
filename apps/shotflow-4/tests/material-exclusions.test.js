const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadExclusions } = require('../material-exclusions');

test('排除同源成片、子段及旧素材，不影响其他产品或近似文件名',t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'shotflow-rule-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  assert.equal(loadExclusions(root).blocked('a',{file:'来源.mp4'}),false);
  const file=path.join(root,'旧片段.mp4'),out=path.join(root,'输出');
  fs.writeFileSync(path.join(root,'.material-exclusions.json'),JSON.stringify({a:{
    names:['来源.mp4'],clipIds:['c'],assetIds:['m'],assetPaths:[file],outputFolders:[out]
  }}));
  const rules=loadExclusions(root);
  for(const item of [{id:'c'},{id:'m'},{file},{path:file},{source:{parentId:'c'}},
    {source:{file:path.join(root,'来源.mp4')}},{source:{name:'来源.mp4'}},{name:'来源.mp4'}]){
    assert.equal(rules.blocked('a',item),true);
    assert.equal(rules.blocked('b',item),false);
  }
  assert.equal(rules.blocked('a',{name:'来源-2.mp4'}),false);
  assert.equal(rules.blockedOutput(path.join(out,'版本','检查.mp4')),true);
  assert.equal(rules.blockedOutput(path.join(out+'2','检查.mp4')),false);
  assert.equal(rules.blockedOutput(''),false);
});

test('归档来源、重切时间窗、改名副本和失效草稿都不得恢复禁用画面',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'shotflow-deny-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const hash=require('node:crypto').createHash('sha256').update('old').digest('hex');
  fs.writeFileSync(path.join(root,'.material-exclusions.json'),JSON.stringify({a:{
    names:['来源.mp4'],clipIds:['clip'],assetIds:['bad'],assetPaths:[],outputFolders:[],
    ranges:[{name:'其他成片.mp4',start:2,end:4}],sha256BySize:{3:[hash]},videoBySize:{4:['v1']}
  }}));
  const rules=loadExclusions(root,async()=> 'v1');
  for(const row of [{source:'/dir/来源.MP4'},{id:'mediakit-finished-clip'},{assetId:'bad'},
    {file:'其他成片.mp4',start:1,end:2.1},{source:{name:'其他成片.mp4',start:3,end:5}}])
    assert.ok(rules.blocked('a',row));
  assert.equal(rules.blocked('a',{file:'其他成片.mp4',start:4,end:5}),false);
  const copy=path.join(root,'copy.mp4'),ok=path.join(root,'ok.mp4'),visual=path.join(root,'visual.mp4');
  fs.writeFileSync(copy,'old');fs.writeFileSync(ok,'new');fs.writeFileSync(visual,'copy');
  assert.ok(await rules.blockedFile('a',copy));
  assert.ok(await rules.blockedFile('a',visual));
  assert.equal(await rules.blockedFile('a',ok),false);
  const draft={scenes:[{retainOriginal:true}],variants:[{plan:[{assetId:'bad'}]}],
    candidatesByScene:{one:[{id:'bad'},{id:'new'}]}};
  rules.cleanDraft('a',draft);
  assert.equal(draft.planStale,true);
  assert.deepEqual(draft.variants,[]);
  assert.deepEqual(draft.candidatesByScene.one,[{id:'new'}]);
  assert.equal(draft.scenes[0].retainOriginal,true);
});
