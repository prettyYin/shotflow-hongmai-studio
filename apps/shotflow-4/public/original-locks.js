(function(root){
  function lockedSource(shot,scenes){
    const range=shot.sourceRange;
    return scenes.some(scene=>scene.retainOriginal===true&&(
      scene.id===(shot.sceneId||shot.id)||
      (range&&Math.round(range.start*30)<Math.round(scene.end*30)&&Math.round(range.end*30)>Math.round(scene.start*30))
    ));
  }

  function reconcileOriginalPlan(plan,scenes){
    for(const shot of plan||[]){
      if(lockedSource(shot,scenes)){
        Object.assign(shot,{pickMode:undefined,assetId:'',keepOriginal:true,locked:true,sourceStart:0,sourceEnd:undefined,
          fit:undefined,needsReview:false,matchConfirmed:true,matchReason:'已锁原画'});
      }else if(shot.keepOriginal&&shot.locked&&shot.pickMode!=='keep'){
        Object.assign(shot,{locked:false,matchReason:'本组保留原画，可重新匹配'});
      }
    }
    return plan;
  }
  const api={lockedSource,reconcileOriginalPlan};
  if(typeof module!=='undefined')module.exports=api;
  else root.ShotflowOriginalLocks=api;
})(globalThis);
