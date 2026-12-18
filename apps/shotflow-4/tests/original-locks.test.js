const test=require('node:test');
const assert=require('node:assert/strict');
const {layout}=require('../original-production');
const {reconcileOriginalPlan}=require('../public/original-locks');
const assets=[{id:'asset',enabled:true,duration:3}];
const locked={id:'first',start:0,end:2,retainOriginal:true};
const original={sceneId:'first',sourceRange:{start:0,end:2},duration:2,text:'原片',assetId:'asset',needsReview:true};
const replacement={sceneId:'next',sourceRange:{start:2,end:4},duration:2,text:'原片第二镜',assetId:'asset',needsReview:true};

test('已有方案和过时的替换请求都不能覆盖最新草稿的锁定原画',()=>{
  const plan=[{...original},{...replacement,matchConfirmed:true}];
  reconcileOriginalPlan(plan,[locked]);
  assert.equal(plan[0].locked,true);
  assert.equal(plan[0].keepOriginal,true);
  assert.equal(plan[0].needsReview,false);
  assert.equal(plan[1].assetId,'asset');
  const context={benchmark:{duration:4,scenes:[]},assets,originalLocks:[locked]};
  const parts=layout([original,plan[1]],context);
  assert.equal(parts[0].item,undefined);
  assert.equal(parts[1].item.asset.id,'asset');
});

test('原版模式提示真正待确认的镜头编号，已锁原画不进入确认',()=>{
  const context={benchmark:{duration:4,scenes:[]},assets,originalLocks:[locked]};
  assert.throws(()=>layout([original,replacement],context),/第 2 镜（2\.0 秒）有替换画面待确认/);
  const [unlocked]=reconcileOriginalPlan([{...original,keepOriginal:true,locked:true}],[{...locked,retainOriginal:false}]);
  assert.equal(unlocked.locked,false);
  assert.equal(unlocked.keepOriginal,true);
});
