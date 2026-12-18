'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {execFileSync,spawnSync}=require('node:child_process');
const {fit,held,variant,converter,canonicalize}=require('../micro-retime');
const original=()=>({id:'local',path:'local.mp4',signature:'ok',enabled:true,duration:4,
  segments:[{start:0,end:4,overlay:false,description:'转动笔身，刷头出料'}]});
test('完整动作只在 0.95–1.05 倍内双向适配，既不拆动作也不绕过来源与禁用区间',()=>{
  const a=original(),at=(asset,target=121,scope='local-ph')=>fit({asset,min:0,end:120},target,scope);
  assert.equal(at(a).speed,120/121);
  assert.equal(at(a,121,'ph'),undefined);
  const ph={...a,source:{name:'【PH】手部.mp4',start:3},silent:true};
  assert.equal(at(ph,121,'ph').frames,120);
  assert.ok(!at({...ph,source:{name:'1000242178-【其他】1.mp4',start:3}}));
  assert.ok(!at(a,120)&&!at(a,114)&&!at(a,127));
  assert.equal(at(a,126).speed,120/126);
  assert.equal(at(a,115).speed,120/115);
  for(const n of [95,105])assert.equal(fit({asset:a,min:0,end:n},100,'local-ph').speed,n/100);
  for(const change of [{creatorAudio:true},{enabled:false},{reviewHold:true},{offline:true},{segments:[]},
    ...[{overlay:true},{overlay:null},{speaking:true},{description:'向镜头讲解库存情况'},{complete:false}].map(v=>({segments:[{...a.segments[0],...v}]}))])
    assert.equal(at({...a,...change}),undefined);
  const item=variant({asset:ph,fit:at(ph),evidenceTimes:[.5,2,3]});
  assert.equal(item.interval.start,3);assert.equal(item.interval.end,7);
  assert.equal(item.evidenceTimes[1],2*121/120);
  const rows=[{id:ph.id,signature:ph.signature,start:119,end:120}];
  assert.ok(held(rows,ph,at(ph)));assert.ok(require('../review-holds').conflict(rows,{asset:item.asset}));
});
test('真实 FFmpeg 输出 121 帧静音画面、复用缓存、回写原始帧区间，拒绝损坏或变更来源',async t=>{
  if(['ffmpeg','ffprobe'].some(file=>spawnSync(file,['-version']).status!==0))return t.skip('需 FFmpeg 及 FFprobe');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'retime-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const a=original();a.path=path.join(root,'素材.mp4');
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=96x160:rate=30:duration=4','-f','lavfi','-i','sine=duration=4','-c:v','libx264','-threads','1','-c:a','aac',a.path]);
  const st=await fs.stat(a.path);a.signature=st.size+':'+st.mtimeMs;
  const make=()=>variant({asset:a,fit:fit({asset:a,min:0,end:120},121,'local-ph')}).asset;
  const probe=(file,fields)=>JSON.parse(execFileSync('ffprobe',['-v','error','-of','json','-show_entries',fields,file]));
  const readTimeline=async file=>probe(file,'frame=pts_time').frames.map(f=>Number(f.pts_time));
  const opts={root,ffmpeg:'ffmpeg',run:async(f,args)=>{execFileSync(f,args);return {code:0}},readTimeline};
  const asset=make();assert.equal(await converter(opts)(asset),false);
  const second=make();assert.equal(await converter(opts)(second),true);assert.equal(second.path,asset.path);
  assert.deepEqual(probe(asset.path,'stream=codec_type,nb_frames').streams,[{codec_type:'video',nb_frames:'121'}]);
  const record={timeline:[{sourceId:asset.id,sourceStart:0,start:2,end:2+121/30,audioSource:'benchmark'}]};
  await canonicalize(record,[asset]);assert.equal(record.timeline[0].sourceFrames,120);
  assert.equal(record.timeline[0].sourceId,a.id);assert.deepEqual(record.sourceChecks[0].sourceTimesSec,[0,4]);
  const fast=variant({asset:a,fit:fit({asset:a,min:0,end:120},115,'local-ph')}).asset;
  await converter(opts)(fast);
  assert.deepEqual(probe(fast.path,'stream=codec_type,nb_frames').streams,[{codec_type:'video',nb_frames:'115'}]);
  await fs.writeFile(asset.path,'invalid');
  assert.equal(await converter(opts)(make()),false);
  await fs.appendFile(a.path,'changed');
  await assert.rejects(converter(opts)(make()),/来源已变化/);
});
