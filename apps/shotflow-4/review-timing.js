'use strict';
// OCR samples and a speech estimate are not a frame-accurate clock. Do not
// move a subtitle, cut, or audio sample based on this ambiguity window.
const RULE='edge-reference-3';
const instruction='标有 nearBoundary 的帧接近换句，语音与字幕采样的时间均为近似。先对照同编号原片与实际画面的可见文字和相邻帧，再判断字幕切换是否由替换引入。不得仅据估算时间认定残留或口型错误。同句串到不同画面、跳字、颜色或样式突变、重叠以及影响阅读的迟切仍须否决。按真实帧顺序核对动作。低于90分须写明具体失分画面与对应帧，不能只描述正常剪辑。';
function nearBoundary(timing,pos){
  return timing.estimated===true&&[timing.speech,timing.originalCaption].some(cue=>
    cue&&cue.slice(0,2).some(t=>Number.isFinite(t)&&Math.abs(t*30-pos)<=4));
}
function sample(timing,pos){
  if(!nearBoundary(timing,pos))return timing;
  // Keep the words as nearby context, never label them current-frame truth.
  return {nearBoundary:true,estimated:true,nearbySpeech:timing.speech,nearbyCaption:timing.originalCaption};
}
function previousTimingIssue(r,ctx){
  if(r.reviewRule||r.veto?.length!==1||r.veto[0]!=='字幕冲突'||!Number.isFinite(r.at)||
     !/语音|口播|音频/.test(r.reason)||!/残留|不同步/.test(r.reason)||
     /字体|位置突变|样式突变|重叠|双字幕/.test(r.reason))return false;
  const pos=Math.round(r.at*30);
  if(![Math.round(r.start*30),Math.round(r.end*30)-1].includes(pos))return false;
  return !!ctx.timingReport?.units?.some(u=>u.timingEstimated&&u.audioStart*30<=pos&&pos<u.audioEnd*30&&
    nearBoundary({estimated:true,speech:[u.audioStart,u.audioEnd]},pos));
}
// A sparse sample is not proof of what happened between frames. Only
// reconsider an otherwise blocked, signed cut after adding the missing frames.
function motionGap(r,ctx){
  if(r.denseReview||r.reviewRule!==RULE||r.cutFailure!=='edit'||r.veto?.length!==1||r.veto[0]!=='动作截断'||
     !r.manualReferenceChecked||!Number.isFinite(r.at)||!Number.isFinite(r.start)||!Number.isFinite(r.end))return;
  const start=Math.round(r.start*30),end=Math.round(r.end*30);
  const m=/前一帧\s*(\d+).{0,80}下一帧\s*(\d+)/.exec(r.reason);
  if(!m)return;
  const a=Number(m[1]),b=Number(m[2]);
  const d=ctx.cutDecisions?.find(d=>d.kind==='waterProof'&&d.state!=='revoked'&&d.benchmarkId===ctx.benchmark.id&&
    d.workspaceId===ctx.workspaceId&&d.start===start&&d.end===end);
  if(!d||a<start||b>=end||b-a<2||b-a>12||Math.round(r.at*30)!==a)return;
  return {id:d.id,start,end,first:a-start,last:b-start};
}
module.exports={RULE,instruction,sample,previousTimingIssue,motionGap};
