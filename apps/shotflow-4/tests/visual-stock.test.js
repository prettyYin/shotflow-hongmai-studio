'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const v=require('../visual-frames');
const stock=require('../visual-stock');
const planner=require('../local-plan');
const report=require('../stock-report');
const {estimateParts}=require('../framework-repeat');
const {framework}=require('../public/replacement-budget');
const frame=(luma,u=100,vv=120)=>Buffer.alloc(v.bytes,luma).fill(u,576,720).fill(vv,720);
const clip=(id,more={})=>({id,name:id+'.mp4',path:id+'.mp4',enabled:true,duration:3,group:'产品展示',description:'展示遮瑕液，旋转出料',...more});
const group=(assets,conf={})=>{
  const groups={},masks={};
  for(const x of planner.index(assets)){
    const {id}=x.a,c=conf[id]||{};
    groups[stock.slotKey(x)]={id:c.group||id,size:c.copies||1};
    masks[id]=c.mask||Array(15).fill(0);
  }
  return {groups,masks,failed:0,hits:0};
};
function setup(assets,conf={},count=1,plan=[]){
  const source={id:'0-90',kind:'product',label:'产品',start:0,end:90,brief:'产品旋转出料',audioSource:'original'};
  const ctx={assets,benchmark:{id:'ref'},workspaceId:'A',visualStock:group(assets,conf),allowedRanges:[source],
    sourceCatalog:{rows:[source],blocks:[source],total:90,lockedFrames:0}};
  const repeatPolicy={original:50,pair:50},budget=framework(repeatPolicy,90);
  const body={requestedOutputCount:count,repeatPolicy,variants:[{plan}]};
  const result=planner.schedule(ctx,body,budget);
  return {...result,report:report.diagnostics({...result,ctx,body,budget}),inventory:report.inventory(ctx)};
}
test('不同色相或不同局部边缘不会因为亮度相同而被归为同一画面',()=>{
  assert.equal(v.similar(frame(120),frame(128,103,121)),true);
  assert.equal(v.similar(frame(120),frame(120,162,97)),false);
  const a=frame(115),b=frame(115);
  for(let i=0;i<576;i++){a[i]+=i%2?8:-8;b[i]+=i%2?-8:8}
  assert.equal(v.similar(a,b),false);
});
test('连续位移三帧能命中，孤立相似帧不误判，不同裁剪不合并',()=>{
  const p=[10,80,150,222].map(x=>frame(x));
  const [x]=v.runs(p,[p[0],p[0],p[1],p[2],p[3]]);
  assert.deepEqual([...x],[1,1,1,1]);
  assert.deepEqual([...v.runs(p,[p[3],p[2],p[1],p[0]])[0]],[0,0,0,0]);
  const groups=stock.groupClips([{key:'a',pictures:p},{key:'b',pictures:p.map(f=>Buffer.from(f))},
    {key:'c',pictures:p.slice(0,2)}]);
  assert.equal(groups.a.size,2);assert.equal(groups.b.id,groups.a.id);
  assert.notEqual(groups.a.id,groups.c.id);
});
test('复用改名素材不计入批次差异，自动选择只算一组',()=>{
  const conf={a:{group:'same',copies:2},b:{group:'same',copies:2}};
  const r=setup([clip('a'),clip('b')],conf,5);
  assert.equal(r.inventory.copies,1);assert.equal(r.inventory.groups,1);
  assert.equal(r.plans.length,1);assert.equal(r.report.rows[0].available,1);
  const part=r.plans[0].rows[0];
  assert.equal(estimateParts([part],[{...part,origin:'renamed',assetId:'new'}]).frames,0);
});
test('历史拆片仅在撞到当前对标时自动避开，可手选但不虚计差异',()=>{
  const assets=[clip('a',{source:{name:'镜策-原版换画面-替换8.9%.mp4',start:14}}),clip('b')];
  const conf={a:{mask:Array(15).fill(1)}};
  const r=setup(assets,conf);
  assert.equal(r.inventory.items[0].generated,true);
  assert.equal(r.inventory.items[0].segments[0].sourceStart,420);
  assert.equal(r.plans[0].rows[0].assetId,'b');assert.equal(r.report.rows[0].repeated,1);
  assert.equal(r.editMenu[0].choices.find(c=>c.id==='a').risk,'与对标画面重复');
  const pin={pickMode:'pin',sourceRange:{start:0,end:3},assetId:'a',sourceStart:0};
  const pinned=setup(assets,conf,1,[pin]);
  assert.equal(pinned.plans[0].fresh,0);
  assert.equal(pinned.report.shortage,45);
  assert.equal(setup(assets).report.rows[0].available,2);
  assert.equal(assets[0].enabled,true);
});
test('按原时间轴计算部分重复，补料缺口不含锁定或重复帧的虚假贡献',()=>{
  const x={mask:[1,1,0,0,0]};
  assert.equal(stock.difference(x,3,15,30),12);
  const r=setup([clip('a')],{a:{mask:Array.from({length:15},(_,i)=>Number(i<10))}});
  assert.equal(r.plans[0].fresh,30);
  assert.equal(r.report.shortage,15);
  assert.equal(r.report.estimate,66.67);
  assert.equal(r.inventory.clips,1);
});
test('同一口播优先无字画面，明确指定带字素材时仍可使用',()=>{
  const assets=[clip('a',{overlay:true}),clip('b')];
  const r=setup(assets,{},5);
  assert.equal(r.plans.length,1);assert.equal(r.plans[0].rows[0].assetId,'b');
  assert.equal(setup(assets,{},1,[{pickMode:'pin',sourceRange:{start:0,end:3},assetId:'a',sourceStart:0}]).plans[0].rows[0].assetId,'a');
});
test('十组独立画面能排出十个达标版本，逐对核验 45 组',()=>{
  const assets=Array.from({length:10},(_,i)=>clip('asset'+i));
  const result=setup(assets,{},10);
  assert.equal(result.plans.length,10);
  let count=0;
  for(const [i,p] of result.plans.entries()){
    assert.equal(p.miss,0);
    for(const other of result.plans.slice(0,i)){
      assert.equal(estimateParts(p.rows,other.rows).frames,90);count++;
    }
  }
  assert.equal(count,45);
});
test('宽泛产品镜头不抢占后面只有两个选项的试色镜头',()=>{
  const rows=['product','demo'].map((kind,i)=>({id:i*90+'-'+((i+1)*90),kind,
    start:i*90,end:(i+1)*90,brief:i?'手背试色':'包装展示',audioSource:'original'}));
  const assets=['a','b'].map(id=>clip(id,{description:'包装展示，手背试色'}))
    .concat(['c','d','e','f'].map(id=>clip(id,{description:'完整产品展示'})));
  const ctx={assets,visualStock:group(assets),sourceCatalog:{total:180,rows},allowedRanges:rows};
  const repeatPolicy={original:5,pair:5};
  const {plans}=planner.schedule(ctx,{requestedOutputCount:2,repeatPolicy,variants:[{plan:[]}]},framework(repeatPolicy,180));
  assert.equal(plans.length,2);
  assert.deepEqual(plans.map(p=>p.miss),[0,0]);
  assert.deepEqual(new Set(plans.map(p=>p.rows[1].assetId)),new Set(['a','b']));
});
test('无效索引不计作新素材，手动选择也不能跳过文件检查',()=>{
  const asset=clip('lost'),row={id:'0-90',kind:'product',start:0,end:90,brief:'旋转出料',audioSource:'original'};
  const ctx={assets:[asset],visualStock:{groups:{},masks:{}},sourceCatalog:{total:90,rows:[row]},allowedRanges:[row]};
  const repeatPolicy={original:50,pair:50},run=plan=>planner.schedule(ctx,
    {requestedOutputCount:1,repeatPolicy,variants:[{plan}]},framework(repeatPolicy,90));
  assert.equal(run([]).plans.length,0);
  assert.throws(()=>run([{pickMode:'pin',assetId:'lost',sourceRange:{start:0,end:3},sourceStart:0}]),/不可用/);
});
