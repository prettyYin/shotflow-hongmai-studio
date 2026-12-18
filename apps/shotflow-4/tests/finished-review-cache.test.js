const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {loadHistory}=require('../finished-review-cache');
const clip={id:'a'.repeat(24),name:'cosmetics.mp4',start:3,end:5,action:'眼下点涂'};
async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'intake-history-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const base=path.join(root,'成片批量拆解',clip.id);
  const version=async(ch,id)=>{
    const dir=path.join(base,ch.repeat(16));
    await fs.mkdir(dir,{recursive:true});
    await fs.writeFile(path.join(dir,'火山任务.json'),JSON.stringify({id}));
    if(!id)return;
    const output=path.join(dir,'去字幕.mp4');
    await fs.writeFile(output,'fake');
    await fs.writeFile(path.join(dir,'火山结果.json'),JSON.stringify({cloudTaskId:id,output}));
    return output;
  };
  const output=await version('b','reject');
  const report=path.join(root,'候选预览-77');
  await fs.mkdir(report);
  await fs.writeFile(path.join(report,'本批核算.json'),JSON.stringify({status:'完成入库',rows:[
    {...clip,status:'质检拦截',reason:'字幕残留',task:'reject'},
    {...clip,status:'新处理通过',task:'accept'},
  ]}));
  return {check:await loadHistory(root),output,version};
}

test('同区间同云端任务复用历史拦截，改区间、换来源、替换输出时重新核对',async t=>{
  const {check,output}=await fixture(t);
  assert.equal((await check(clip)).error,'字幕残留');
  assert.equal(await check({...clip,end:5.1}),undefined);
  assert.equal(await check({...clip,name:'other'}),undefined);
  await fs.utimes(output,new Date(),new Date(Date.now()+3000));
  assert.equal(await check(clip),undefined);
});
test('同一片段存在别的处理结果或尚未取回的回执时不能以历史拒绝屏蔽',async t=>{
  for(const state of ['accept','unknown',null]){
    const {check,version}=await fixture(t);
    await version('c',state);
    assert.equal(await check(clip),undefined);
  }
});

test('旧记录仅有起点，出镜库内的字幕缺口不再触发整片扫描，其他起点与新文件照常分析',()=>{
  const {retryInputs}=require('../finished-materials');
  const base={candidates:[],skipped:[{file:'source',start:110.5,kind:'region'}],failures:[],sourceFiles:['source']};
  const opts={autoRefill:true,archivedScenes:[{source:'source',start:110.5,end:118.3}]};
  assert.deepEqual(retryInputs(['source','new'],base,opts),[{file:'new'}]);
  assert.deepEqual(retryInputs(['source'],base),[{file:'source',starts:[110.5]}]);
  base.skipped.push({file:'source',start:118.3,kind:'region'});
  assert.deepEqual(retryInputs(['source'],base,opts),[{file:'source',starts:[118.3]}]);
});
