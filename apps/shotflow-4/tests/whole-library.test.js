'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {canonical,directories,managed,classifyCard,comparator}=require('../whole-library');
const {sharedSequence}=require('../picture-review');
const {complete}=require('../creator-segments');
const mixed='KOL\\koc片段';
function take(data={}){
  return {path:'demo.mp4',group:canonical(mixed),enabled:true,signature:'test',duration:12,
    creatorAudio:true,transcript:'先点涂眼下，轻轻拍开',speech:[{start:.1,end:11.6,text:'先点涂眼下，轻轻拍开'}],
    hints:[{text:'这是三文鱼色'}],...data};
}
test('混合目录按整段入库，普通产品、素材归档与越界目录不误收',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'jc-whole-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  for(const folder of [mixed,'KOC片段','明星素材','各镜头合集','KOL/koc片段','试色KOL','KOL + KOC素材'])
    fs.mkdirSync(path.join(root,folder),{recursive:true});
  const dirs=directories(root);
  for(const name of [mixed,'KOL/koc片段','kol_koc','ＫＯＣ、ＫＯＬ素材','KOC片段'])assert.equal(canonical(name),'KOC片段');
  for(const name of ['..','../KOC片段','其他/KOC片段','试色KOL','KOL同款','KOL//../KOC'])assert.equal(canonical(name),null);
  assert(dirs.some(d=>d.name===mixed&&d.group==='KOC片段'));
  assert(!dirs.some(d=>d.name==='试色KOL'));
  assert(managed({path:path.join(root,mixed,'xyz.mov')},path.join(root,'各镜头合集')));
  assert(!managed({path:path.join(root,'各镜头合集','产品','KOL.mp4')},root));
  assert(!managed({path:path.join(root,mixed,'abc.json')},root));
});
test('整段口播自动生成概要，手改角色和内容有效，无法覆盖重复、截断或停用',()=>{
  const item=classifyCard(take());
  assert(item.wholeReady&&complete(item));assert.equal(item.role,'KOL / KOC');
  assert.match(item.description,/点涂.*拍开.*三文鱼/);
  assert.equal(classifyCard(take(),{enabled:false}).wholeReady,false);
  assert.equal(classifyCard(take(),{usableEnd:8}).wholeReady,false);
  assert.equal(classifyCard(take(),{reviewHold:true},{enabled:true}).wholeReady,false);
  const dup=classifyCard(take({duplicate:{referenceStart:78.6}}),null,{enabled:true,description:'展示',role:'KOC'});
  assert(!dup.wholeReady);assert.equal(dup.description,'展示');assert.equal(dup.role,'KOC');
  assert.match(dup.wholeReason,/重复/);
  for(const flag of [{duration:2.96},{speech:[]},{transcript:''},{speech:[{text:'试',start:3,end:11}]},{compareError:true}])
    assert(!classifyCard(take(flag)).wholeReady);
});
test('长片内部重复需要持续的活动画面，单帧相同及静止背景不会命中',()=>{
  const seq=Array.from({length:22},(_,i)=>Buffer.from(Array.from({length:576},(_,j)=>(i*47+j*13)%255)));
  const still=Array(25).fill(seq[0]);
  assert.equal(sharedSequence(still,still),null);
  assert.equal(sharedSequence(seq,still),null);
  assert.deepEqual(sharedSequence(seq,[...still,...seq.slice(0,16)]),{assetStart:0,referenceStart:5,seconds:3});
});
test('整段查重并发复用，换原片或换素材后重新比对，不写全局禁用',async()=>{
  let calls=0;
  const compare=comparator(()=>({overlap:async(a,b)=>{calls++;return b.file===__filename?{referenceStart:10}:null}}));
  const ref={path:__filename,duration:100};
  await Promise.all([compare(take(),ref),compare(take(),ref)]);
  assert.equal(calls,1);
  assert.equal(await compare(take(),{...ref,path:require.resolve('../whole-library')}),null);
  await compare(take({signature:'new'}),ref);
  assert.equal(calls,3);
});
test('有整段未审时只提示复核，明确拒绝后仍需补料，均不计入通过数',()=>{
  const {supply}=require('../production-capacity');
  const g={creator:true,creatorKind:'kol',start:2355,end:3092,length:737,variant:'full',brief:'KOL / KOC',script:[{text:'使用介绍'}],
    choices:[{asset:{id:'1'}},{asset:{id:'2'}}],approved:[],reason:'人物段待复核'};
  const [r]=supply([g],[],4866,1);
  assert.equal(r.pendingSources,2);assert.equal(r.count,0);assert.equal(r.alternatives,0);
  assert.equal(r.type,'复核库内备选');
  const [rejected]=supply([{...g,reason:'未通过画面衔接审核'}],[],4866,1);
  assert.equal(rejected.count,1);assert.equal(rejected.pendingSources,0);
});
