'use strict';
// One frame-based rule for the slider, both planners and final verification.
(function(){
  function compute(target,baseFrames,totalFrames){
    if(!Number.isFinite(target)||target<20||target>100||
      !Number.isSafeInteger(baseFrames)||baseFrames<0||
      !Number.isSafeInteger(totalFrames)||totalFrames<baseFrames)throw Error('可替换时长或目标比例无效');
    const lower=target-10,upper=Math.min(100,target+10),wholeUpper=Math.min(100,target+20);
    const at=percent=>baseFrames*percent/100;
    return {basis:'replaceable',target,baseFrames,totalFrames,lower,upper,wholeUpper,
      goal:Math.round(at(target)),lo:baseFrames?Math.max(1,Math.ceil(at(lower)-1e-7)):0,
      hi:Math.floor(at(upper)+1e-7),wholeHi:Math.floor(at(wholeUpper)+1e-7)};
  }
  function source(target,baseFrames,totalFrames,selectionFrames){
    const b=compute(target,baseFrames,totalFrames);
    if(selectionFrames==null)return b;
    if(!Number.isSafeInteger(selectionFrames)||selectionFrames<=0||selectionFrames>baseFrames)throw Error('请重新勾选可替换画面');
    const share=100*selectionFrames/baseFrames;
    return {...b,manual:true,target:share,lower:share,upper:share,wholeUpper:share,
      goal:selectionFrames,lo:selectionFrames,hi:selectionFrames,wholeHi:selectionFrames};
  }
  // These are hard upper bounds on repeated picture time, on the original
  // clock. Even at 100% a newly delivered file must contain a real change.
  function framework(policy,totalFrames){
    const valid=n=>Number.isInteger(n)&&n>=0&&n<=100;
    if(!valid(policy?.original)||!valid(policy?.pair))throw Error('两项画面重复度上限都需要填写 0–100 的整数');
    if(!Number.isSafeInteger(totalFrames)||totalFrames<=0)throw Error('原片时长无效，请重新分析');
    const {original,pair}=policy;
    const minimum=pct=>Math.max(1,totalFrames-Math.floor(totalFrames*pct/100));
    const lo=minimum(original),target=100-original;
    return {basis:'replaceable',repeatPolicy:{original,pair},baseFrames:totalFrames,totalFrames,
      target,lower:target,upper:100,wholeUpper:100,goal:lo,lo,hi:totalFrames,wholeHi:totalFrames,
      pairLo:minimum(pair)};
  }
  // Never pad a valid edit with another shot. Extra time is only allowed
  // when dropping any one complete run would leave the edit too short.
  function accepts(band,frames,runs){
    if(!band.baseFrames||!Number.isSafeInteger(frames)||frames<band.lo||frames>band.wholeHi)return false;
    if(frames<=band.hi)return true;
    return runs.length>0&&runs.every(r=>frames-(r.end-r.start)<band.lo)&&
      runs.some(r=>r.variant!=='split'&&r.item?.actionVariant!=='split'&&r.complete!==false);
  }
  // Stop rewarding duration once a path reaches the target. Otherwise high
  // quality, over-long edits can crowd out every valid path before sorting.
  function rank(score,frames,goal){
    return score*goal/frames-180*(frames-goal);
  }
  function compare(band,a,b){
    if(band?.basis!=='replaceable')return 0;
    if(band.repeatPolicy){
      if(a.pass&&b.pass)return 0;
      return Number(b.pass)-Number(a.pass)||b.frames-a.frames;
    }
    const tier=r=>!r.pass?2:r.frames>band.hi?1:0;
    return tier(a)-tier(b)||Math.abs(a.frames-band.goal)-Math.abs(b.frames-band.goal);
  }
  const api={compute,source,framework,accepts,compare,rank};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  else window.replacementBudget=api;
})();
