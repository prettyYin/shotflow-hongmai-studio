'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path'),os=require('node:os'),fs=require('node:fs/promises');
const {library}=require('../output-library');
const {saveCopies}=require('../output-downloads');
async function setup(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'jc-check-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const rows=Array.from({length:5},(_,n)=>({id:'v'+n,versionNumber:n+1,workspaceId:'p',
    diagnosticPreview:true,continuity:{technical:true,passed:false},output:path.join(root,n+'.mp4')}));
  for(const row of rows)await fs.writeFile(row.output,row.id);
  const lib=library(root,()=>true);
  await lib.init({tasks:rows});
  return {root,lib,options:{root,rows:()=>lib.list('p'),ids:rows.map(t=>t.id),choose:async()=>root,allowed:()=>true,blocked:async()=>false}};
}
test('动作截断和衔接问题不可手动放行，覆盖旧确认但保留原文件',async t=>{
  const {lib}=await setup(t);
  lib.confirmCheck('p','v0',true);
  for(const fault of ['动作截断','衔接不自然']){
    const item=lib.list('p').find(r=>r.id==='v0');
    await lib.save([{...item,splice:{passed:false,intervals:[{passed:false,veto:[fault]}]}}]);
    const row=lib.list('p').find(r=>r.id==='v0');
    assert.equal(row.humanConfirmedAt,undefined);
    assert.equal(row.deliveryStatus,'检查版');
    assert.throws(()=>lib.confirmCheck('p','v0',true),/更换画面/);
    await fs.access(row.output);
  }
});
test('人工确认可撤销、重启不丢失、文件变更自动失效，不修改 AI 结论',async t=>{
  const {root,lib}=await setup(t);
  assert.throws(()=>lib.confirmCheck('q','v0',true));
  const at=lib.confirmCheck('p','v0',true);
  assert.ok(at);
  const next=library(root,()=>true);
  await next.init({});
  const item=next.list('p').find(r=>r.id==='v0');
  assert.equal(item.humanConfirmedAt,at);
  assert.equal(item.deliveryStatus,'检查版');
  assert.equal(item.continuity.passed,false);
  assert.equal(next.confirmCheck('p','v0',false),null);
  assert.equal(next.confirmedAt(item),undefined);
  next.confirmCheck('p','v0',true);
  await fs.appendFile(item.output,'new');
  assert.equal(next.confirmedAt(item),undefined);
  await next.save([{...item,continuity:{technical:false}}]);
  assert.throws(()=>next.confirmCheck('p','v0',true));
});
test('本地批量保存可同时选择重复度达标和超限文件，保留判定并拦截未完成文件',async t=>{
  const {lib,options}=await setup(t);
  await lib.save(options.rows().map((r,i)=>({...r,localMode:true,localCheck:{passed:i<2},overLimits:i?['与原片重复度超限']:[]})));
  const a=await saveCopies({...options,ids:['v0','v1']});
  assert.deepEqual((await fs.readdir(a.folder)).sort(),['01-视频1-重复度达标.mp4','02-视频2-重复度超限.mp4']);
  await assert.rejects(saveCopies({...options,ids:['v2']}),/失效/);
});
test('五条视频一次选目录，混合状态标在文件名里，重复 ID 去重，同名批次不覆盖',async t=>{
  const {lib,options}=await setup(t);
  lib.confirmCheck('p','v0',true);
  let calls=0;
  const rows=()=>options.rows().map((r,i)=>i===1?{...r,deliveryStatus:'合格'}:r);
  const a=await saveCopies({...options,rows,ids:[...options.ids,'v4'],choose:async()=>{calls++;return options.root}});
  assert.equal(calls,1);assert.equal(a.count,5);
  const names=(await fs.readdir(a.folder)).sort();
  assert.match(names[0],/检查版-人工已确认/);assert.match(names[1],/合格/);assert.match(names[2],/检查版/);
  assert.notEqual((await saveCopies(options)).folder,a.folder);
  for(const [n,f] of names.entries())assert.equal(await fs.readFile(path.join(a.folder,f),'utf8'),'v'+n);
});
test('取消选目录、禁用视频、混入待复核、越界路径和保存失败均不留下半批',async t=>{
  const {root,options}=await setup(t);
  assert.deepEqual(await saveCopies({...options,choose:async()=>''}),{cancelled:true});
  await assert.rejects(saveCopies({...options,blocked:async()=>true}));
  await assert.rejects(saveCopies({...options,ids:['../v0']}));
  await assert.rejects(saveCopies({...options,rows:()=>options.rows().map(t=>({...t,deliveryStatus:'待复核'}))}));
  await fs.truncate(path.join(root,'4.mp4'),0);
  await assert.rejects(saveCopies(options),/不完整/);
  assert.equal((await fs.readdir(root)).filter(s=>s.startsWith('镜策')).length,0);
});
test('批量下载按该轮的实际文件选择，保留复用成片并排除同批次的旧版',async()=>{
  const window={deliveryStatus:t=>t.deliveryStatus};
  const vm=require('node:vm');
  const source=await fs.readFile(path.join(__dirname,'../public/output-actions.js'),'utf8');
  vm.runInNewContext(source,{window});
  const rows=['new1','new5','old1','old5','kept2','new3','new4'].map(id=>({
    id,batchId:'shared',versionNumber:Number(id.at(-1)),deliveryStatus:id==='kept2'?'合格':'检查版'
  }));
  const job={status:'completed',type:'render-batch',result:{
    tasks:[rows[4]],previews:[rows[0],rows[5],rows[6],rows[1]],requestedCount:5
  }};
  assert.deepEqual(window.jcFiles.runItems(rows,job).map(t=>t.id),['new1','kept2','new3','new4','new5']);
  rows[0].deliveryStatus='待复核';
  assert.equal(window.jcFiles.runItems(rows,job).length,4);
  assert.equal(window.jcFiles.runItems(rows,{...job,status:'running'}).length,0);
});
