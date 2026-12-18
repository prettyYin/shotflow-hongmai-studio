'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {reviewer,VERSION}=require('../continuity');
const {governor}=require('../vision-runtime');
const {catalog,select}=require('../source-ranges');
const repeatPolicy={original:70,pair:80};

async function fixture(t,n=6){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'story-framework-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const file=path.join(root,'original.mp4');
  await fs.writeFile(file,'fixture');
  const productionScenes=Array.from({length:n},(_,id)=>({id,start:4*id,end:4*id+4,text:'画外音 '+id,visualDescription:''}));
  const ctx={productionScenes,frameworkMode:true,sourceFirst:true,assets:[],repeatPolicy,
    benchmark:{id:'a',path:file,duration:4*n,sourceFingerprint:'source',cutTimes:productionScenes.slice(1).map(s=>s.start)}};
  const calls=[],reads=[];
  const service=reviewer({root,model:'mock',apiKey:'fixture',controller:governor(),
    readFrames:async(_,ns)=>{reads.push(ns);return ns.map(n=>Buffer.from(String(n)))},
    request:async(_,args)=>{
      const [header,...shots]=JSON.parse(args.body).messages[1].content.filter(i=>i.type==='text').map(i=>JSON.parse(i.text));
      const ids=header.requestedIds||shots.map(s=>s.id);
      calls.push(ids);
      const rows=ids.map(id=>ctx.uncertain===id?{id,uncertain:true}:{id,type:'product',join:false,reason:'手持产品'});
      return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({rows})}}]})};
    }});
  const run=async(cacheOnly=true)=>{
    ctx.story=await service.source(ctx,120*n,cacheOnly);
    return catalog(ctx,[],120*n);
  };
  return {root,ctx,run,calls,reads};
}

test('本地证据充分时不抽帧。首尾可换，连续两个无口播一镜到底独立成段',async t=>{
  const {ctx,run,calls,reads}=await fixture(t,4);
  const [head,a,b,tail]=ctx.productionScenes;
  head.visualDescription='手持产品展示外包装';
  tail.visualDescription='瓶身包装特写';
  for(const s of [a,b])Object.assign(s,{text:'[无口播]',silent:true,
    visualDescription:'一镜到底，素人完整涂抹遮瑕液，展示妆效。仅背景音乐'});
  const source=await run(false);
  assert.deepEqual(ctx.story.map(s=>s.script),['画外音 0','','','画外音 3']);
  assert.deepEqual(source.rows.map(s=>s.creatorKind||s.kind),['product','oneTake','oneTake','product']);
  assert.equal(calls.length+reads.length,0);
});

test('只审核未锁定的连续疑点，识别不确定保留待判断，已确认结果换文件名复用',async t=>{
  const {root,ctx,run,calls,reads}=await fixture(t);
  ctx.productionScenes[0].visualDescription='展示包装特写';
  ctx.productionScenes[3].retainOriginal=true;
  ctx.productionScenes[5].visualIntent='产品包装特写';
  ctx.uncertain=4;
  const cold=await run();
  assert.equal(cold.pending,4);
  assert.equal(cold.lockedFrames,120);
  assert.equal(calls.length+reads.length,0);
  const warm=await run(false);
  assert.deepEqual(calls.sort(),[[1,2],[4,5]]);
  assert.equal(warm.pending,1);
  assert.equal(warm.blocks[4].status,'待判断');
  const newFile=path.join(root,'renamed.mp4');
  await fs.rename(ctx.benchmark.path,newFile);
  ctx.benchmark.path=newFile;
  assert.deepEqual(await run(),warm);
  assert.equal(reads.length,2);
  ctx.benchmark.sourceFingerprint='another-file';
  const changed=await run();
  assert.equal(changed.pending,cold.pending);
  assert.notEqual(changed.revision,cold.revision);
});

test('修改一句仅重新判断该镜及毗邻两镜，不重复处理整条对标',async t=>{
  const {ctx,run,calls}=await fixture(t);
  assert.equal((await run(false)).pending,0);
  ctx.productionScenes[3].text='修正原片转写';
  assert.equal((await run()).pending,3);
  assert.equal((await run(false)).pending,0);
  assert.deepEqual(calls,[[0,1,2,3,4,5],[2,3,4]]);
});

test('全未判定可预检，全锁定给出明确原因。两者都不误报可选',async t=>{
  const {ctx,run,calls,reads}=await fixture(t,2);
  const pending=await run();
  assert.equal(pending.pending,2);
  assert.equal(select(ctx,{repeatPolicy},pending,true).lo,72);
  ctx.originalLocks=[{sourceRange:{start:0,end:8}}];
  const locked=await run(false);
  assert.equal(locked.pending,0);
  assert.equal(locked.rows.length,0);
  assert.match(locked.reason,/锁定/);
  assert.equal(select(ctx,{repeatPolicy},locked,true).lo,72);
  assert.equal(calls.length+reads.length,0);
});

test('已审原片只读复用旧记录，不覆盖历史分段',async t=>{
  const {root,ctx,run,calls,reads}=await fixture(t);
  ctx.frameworkMode=false;
  await run(false);
  const folder=path.join(root,VERSION);
  const files=await fs.readdir(folder);
  const snapshot=()=>Promise.all(files.map(async f=>(await fs.stat(path.join(folder,f))).mtimeMs));
  const before=await snapshot();
  ctx.frameworkMode=true;
  assert.equal((await run()).pending,0);
  assert.deepEqual(await snapshot(),before);
  assert.equal(calls.length,1);
  assert.equal(reads.length,1);
});
