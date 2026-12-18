'use strict';
// A silent insert illustrates the benchmark narration. Speech detection still
// describes the footage and is required for music and original-sound takes.
const {VOICEOVER_RULE:rule,auditConflict,cutFault}=require('./public/delivery');
const guidance='原片旁白配演示画面时，演示者可以开口、连续说话或与旁白口型不同。忽略口型，不扣分、不否决、不标不确定，也不得因此改判人物错接、字幕冲突或动作截断。仍须核实卖点与实拍动作、动作完整性、同人对比、字幕、产品和转场。';
const narrated=cut=>cut.voiceover===true&&!cut.asset?.creatorAudio&&!cut.music&&!cut.repairReview;
function ranges(edits){
  return edits.filter(e=>e.audio==='benchmark'&&e.voiceover===true).map(e=>[e.start,e.end]);
}

// Only the narrowly defined automated observations can be superseded.
// Free-form manual holds and compound defects (e.g. transition ghosting) stay.
function lipHold(row){
  return !row.manual&&/^(?:抽帧核对发现人物持续开口讲解，无法与原口播对齐|\d+ 帧复核确认前臂试色时人物持续开口讲解，不能覆盖原片口播)$/.test(row.reason);
}
const lip=/^(?:人物)?(?:口型|口形|嘴型)(?:错位|不符|不一致|不同步|不匹配|冲突)$/;
const onlyLip=veto=>Array.isArray(veto)&&veto.length>0&&veto.every(v=>lip.test(v));
const additional=/叠影|闪帧|字幕(?:冲突|残留|闪回|重叠)|串字幕|遮挡|水印|对比失真|不同人|错接|换人|跳切|截断|切断|不连贯|未完成|不完整|未收手|未展示|未执行|未见|缺失|缺少|不足|不自然|衔接不|产品错误|色号错误|身份冒用/;
function retryOld(row){
  if(row.voiceoverRule===rule)return false;
  const text=String(row.decision||row.reason||'');
  if(additional.test(text))return false;
  if(row.veto?.length)return onlyLip(row.veto);
  return /(?:口型|口形|嘴型).{0,12}(?:不符|冲突|不同步|不匹配|错位|不一致|无法对齐)|(?:明显|持续|连续|全程)(?:张嘴|开口|张口|对嘴|对镜头)(?:说话|讲解|口播)/.test(text);
}
// A stale model label cannot override explicit audio routing. Preserve
// scores, other vetoes, missing evidence and the original vote for audit.
function resolve(row,meta){
  if(!meta?.voiceoverRanges?.length||row.origin==='original'||row.local||row.uncertain)return row;
  const n=Number.isInteger(row.issueFrame)?row.issueFrame:Number.isFinite(row.at)?Math.round(row.at*30):null;
  if(n==null?!meta.voiceoverOnly:!meta.voiceoverRanges.some(([start,end])=>n>=start&&n<end))return row;
  return withoutLipVeto(row);
}
function withoutLipVeto(row){
  if(row.uncertain||row.veto?.length&&!onlyLip(row.veto))return row;
  const reason=String(row.reason||'');
  if(!row.veto?.length&&!auditConflict({passed:true,reason}))return row;
  const correction={rule,reason,veto:row.veto,issueFrame:row.issueFrame};
  if(cutFault(row)||auditConflict({passed:true,reason,correction})||
    /叠影|口播被截断|半句被切|冒用身份|动作未完成|未收手|字幕残留|同人对比中断/.test(reason))return row;
  return {...row,veto:[],correction};
}
module.exports={rule,guidance,narrated,ranges,lipHold,retryOld,resolve,withoutLipVeto};
