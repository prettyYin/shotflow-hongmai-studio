const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs/promises'),os=require('node:os');
const lib=require('../product-library');
const v9=require('../production-v9');
async function tmp(t){
  const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'product-batch-')));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  return dir;
}
test('每个产品都默认调用全库，包括旧草稿、红魔方其他批次和普通本地文件',async()=>{
  for(const workspaceId of ['遮瑕液','软膜','新品'])for(const materialScope of ['ph','local-ph','all',undefined]){
    const assets=['本地','100010000-【PH】','100010001-【自制】'].map(id=>({id,enabled:true,name:id+'.mp4',source:{name:id+'.mp4'}}));
    const ctx=await v9.applyScope({workspaceId,assets},{materialScope},{blocked:()=>false});
    assert.equal(ctx.materialScope,'all');
    assert.deepEqual(ctx.assets,assets);
  }
});
test('筛选只发生在本次收集，同品类原片和成品镜头分开，跨品、重复和排除项无法混入',async t=>{
  const data=await tmp(t),root=path.join(data,'遮瑕液','各镜头合集'),workspace='遮瑕液';
  const {stage,raw,allowed,canonical,belongs}=lib.sources(data,workspace,root);
  assert.equal(raw,path.join(data,workspace,'爆款成片'));
  assert.equal(lib.rawFolder(path.join(data,'软膜')),path.join(data,'软膜','爆款成片'));
  await fs.mkdir(root,{recursive:true});await fs.mkdir(stage,{recursive:true});
  const files=['1-【PH】1.mp4','2-【其他】2.mp4','3-【PH】退回.mp4','4-【PHX】4.mp4','5-自有【PH】5.mp4'].map(n=>path.join(stage,n));
  for(const file of files)await fs.writeFile(file,'a');
  files.push(path.join(data,'redcube-sources','软膜','6-【PH】6.mp4'));
  const input={data,root,workspace,files,kind:'原片',batch:{tag:'PH'},exclusions:{blockedFile:(_,f)=>f.includes('退回')}};
  assert(!allowed(files[0]));assert(!allowed(files[1]));
  const first=await lib.admit(input);
  assert.deepEqual(first.added,['1-【PH】1.mp4']);assert(allowed(files[0]));assert(!allowed(files[1]));
  assert(belongs(files[0]));assert(!belongs(files.at(-1)));
  assert.equal(canonical(path.join(first.folder,first.added[0])),files[0]);
  assert.deepEqual((await lib.admit(input)).existing,first.added);
  const next=await lib.admit({...input,batch:{tag:'其他',ids:[2]},kind:'镜头'});
  assert.deepEqual(next.added,['2-【其他】2.mp4']);assert.equal(next.folder,path.join(root,'红魔方'));
  assert(!allowed(files[1]));
  assert(!lib.matchesBatch(files[0],{}));assert(!lib.matchesBatch(files[0],{tag:'PH',ids:[2]}));
  assert.equal((await lib.admit({...input,batch:{ids:[4]}})).added.length,1);
  await fs.unlink(files[0]);await fs.writeFile(files[0],'b');
  assert(!allowed(files[0]));assert(!belongs(files[0]));
});
test('只修复误绑到其他品类的空目录，保留手动绑定和明确清空的产品',async t=>{
  const data=await tmp(t),concealer=path.join(data,'遮瑕液'),soft=path.join(data,'软膜');
  await fs.mkdir(soft);
  const map={遮瑕液:path.join(concealer,'各镜头合集'),软膜:concealer,其他:path.join(data,'自选')};
  const state={librariesByWorkspace:map,workspaceId:'遮瑕液'};
  assert(!await lib.repairEmptyBindings({...state,clearedLibraries:{软膜:concealer}}));
  assert(!await lib.repairEmptyBindings({...state,assetsByWorkspace:{软膜:[{}]}}));
  assert(await lib.repairEmptyBindings(state));assert.equal(map.软膜,soft);assert.equal(map.其他,path.join(data,'自选'));
  assert(!await lib.repairEmptyBindings(state));
});
