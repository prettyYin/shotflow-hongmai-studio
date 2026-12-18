'use strict';
(function(){
const VERSION='continuity-8.0';
const VOICEOVER_RULE='benchmark-voiceover-1';
// Also protect historical and cached votes where an explicit defect was
// described in prose but the model forgot the corresponding veto.
function cutFault(row){
  if(!row)return '';
  const veto=Array.isArray(row.veto)?row.veto:[];
  if(row.local&&veto.includes('字幕冲突'))return '字幕冲突';
  if(veto.some(x=>/^动作(?:截断|过快|不完整|断裂)$/.test(x)))return '动作截断';
  if(veto.some(x=>/^(?:(?:镜头|画面)?(?:衔接|转场|过渡)(?:生硬|不自然|突兀|不流畅)|突兀跳切)$/.test(x)))return '衔接不自然';
  const reason=String(row.reason||'');
  const motion=/(?:动作|涂抹|点涂|推开|晕染|上妆)(?:明显|节奏|速度)?(?:被截断|截断|断裂|太快|过快|一闪而过)|(?:尚未|还没|没|未)有?(?:完成|做完|收手|涂完|推开|拍匀|涂开|结束).{0,7}切(?:走|换|出|断|回|到)/;
  const transition=/(?:衔接|转场|切换|切点|拼接|过渡)(?:处|略显|显得|明显|很|过于|较|非常|有些|十分){0,2}(?:不自然|生硬|突兀|不流畅)|(?:突兀|明显)跳切/;
  const hard=/人物错接|字幕(?:发生|出现|短暂|明显)?闪回|跨(?:镜头|画面)串字幕|同一句字幕(?:跨到|串到)(?:了)?(?:后|下|另)一(?:个)?(?:画面|镜头)/;
  for(const part of reason.split(/[，,。；;！!？?\n]|但是|然而|不过|但/)){
    const m=motion.exec(part)||hard.exec(part)||transition.exec(part);
    if(!m)continue;
    const before=part.slice(0,m.index);
    // Negation often scopes over a long enumeration of six checks.
    if(/没有|未见|不存在|无(?!法|关|缝|论)|并非|避免|未(?:出现|发现|发生|察觉|产生|造成|引入|构成|涉及)|不(?:涉及|构成|属于)|不能判定|排除|并未|并不|防止|是否|如果|若/.test(before))continue;
    if(/^(?:的问题)?(?:并不存在|已消除|已修复|未出现|已解决)/.test(part.slice(m.index+m[0].length)))continue;
    if(motion.test(m[0])&&/字幕|口播|台词|上一句/.test(part)&&!/动作|收手|涂抹|点涂|推开|拍匀|上妆/.test(part))continue;
    if(hard.test(m[0]))return m[0]==='人物错接'?'人物错接':'字幕冲突';
    return motion.test(m[0])?'动作截断':'衔接不自然';
  }
  return '';
}
function reviewFault(a){
  if(!a)return '';
  for(const row of [...a.intervals||[],a.overall]){
    const reason=cutFault(row);
    if(reason)return reason;
    if(row?.veto?.includes('字幕冲突'))return '字幕冲突';
    if(row?.passed===false&&row.veto?.includes('人物错接'))return '人物错接';
  }
  return cutFault(a);
}
// A nominal replacement duration cannot certify visual novelty. Only a
// rendered-file comparison on the reference clock can pass these bounds.
function repeatFault(c){
  if(!c?.repeatPolicy)return '';
  const {original,pair}=c.repeatPolicy;
  const valid=x=>Number.isInteger(x)&&x>=0&&x<=100;
  const total=c.totalFrames;
  if(!valid(original)||!valid(pair)||!Number.isSafeInteger(total)||total<=0)
    return '缺少有效的画面重复度设置或原片帧数';
  const reaches=(frames,cap)=>Number.isSafeInteger(frames)&&frames>0&&frames<=total&&
    (total-frames)*100<=total*cap;
  if(!reaches(c.distinctOriginalFrames,original)||
     c.originalRepeatPercent!==Number(((total-c.distinctOriginalFrames)*100/total).toFixed(2)))
    return '与原片的实际画面差异不足或复核记录不完整';
  // Earlier deliveries receive updated percentages as later outputs pass.
  // The comparison count and frame minimum refer to previous files only.
  const count=c.pairCount;
  if(!Number.isSafeInteger(count)||count<0||count>9||
      !count&&(c.minPairDifferenceFrames!=null||c.minimumDifferenceSeconds!=null))return '缺少成片两两对比记录';
  if(count>0||c.maxPairRepeatPercent!=null){
    if(!Number.isFinite(c.maxPairRepeatPercent)||c.maxPairRepeatPercent<0||c.maxPairRepeatPercent>pair)
      return '成片之间的重复度超出上限或复核记录不完整';
  }
  if(count>0){
    const min=c.minPairDifferenceFrames;
    if(!reaches(min,pair)||c.maxPairRepeatPercent<Number(((total-min)*100/total).toFixed(2)))
      return '成片之间的实际画面差异不足或复核记录不完整';
  }
  return '';
}
function deliveryFault(task){
  if(task?.captionIssues?.length)return '字幕或署名不连续';
  return reviewFault(task?.splice)||reviewFault(task?.continuity)||repeatFault(task?.replacementCoverage);
}
// Only flag an explicit disagreement. It is not evidence that a cut passed.
function auditConflict(row){
  if(!row)return '';
  const reason=String(row.reason||'');
  if(row.passed===true||row.pass===true){
    if(row.uncertain===true||row.veto?.length)return '通过标记与不确定或否决项冲突';
    const findings=reason.replace(/(?:不存在|无|未|没有|并未|不)(?:出现|构成|存在|发生|发现|缺少|缺失)(?:明显|严重|明确|了)?/g,'');
    if(row.correction?.rule!==VOICEOVER_RULE&&/(?:存在|出现|发生|构成|发现)(?:明显|严重|明确|了)?口型错位/.test(findings)||
      /(?:无法|不能|不足以|未能).{0,10}(?:证明|确认|判断|推断).{0,9}(?:防水|擦拭后|同一色块|同一人物|对比效果|产品一致|动作完整)|(?:未构成|未形成|缺少|缺失|未给出|未展示|没有).{0,9}(?:擦拭后|擦拭结果|清洁擦拭|干色块|同人对比|左右对比|完整动作|完整结果|完整对比)|(?:存在|出现|发生|构成|发现)(?:明显|严重|明确|了)?(?:动作截断|对比失真|人物错接|产品错误|字幕冲突|同句字幕残留)/.test(findings))
      return '通过标记与理由中的缺失证据或剪辑错误冲突';
    return '';
  }
  if(!Array.isArray(row.veto)||!row.veto.length)return '';
  if(row.veto.includes('口型错位')&&/(?:无|没有|未出现|未见)(?:对应|明显|连续|持续|明显连续)?(?:说话|讲话|开口说话)(?:动作|口型|迹象)|全程闭唇/.test(reason)&&
    !/(?:切断|打断|截断).{0,14}(?:口播|说话)|(?:另一|随后|后半|开始).{0,12}(?:连续|明显)(?:张口|开合|说话)/.test(reason))
    return '说明称没有说话动作，需区分旁白演示与出镜讲解';
  if(row.veto.includes('产品错误')&&/管身.{0,12}(?:印刷|字样|字母|标识|英文|品牌).{0,12}[A-Z]{4,}/.test(reason)&&
    /备案|中文|三资堂|管身品牌均一致/.test(reason))
    return '需要比对原片实物，复核中英文标识及产品属性';
  if(row.veto.includes('人物错接')&&/(?:属于|为|是).{0,18}独立卖点切换/.test(reason)&&
    /未强行接续同一动作|未见人物错接|无人物动作断裂/.test(reason)&&
    !/来回切换|动作被打断|中途插入|同人对比中|同一动作被|不同人.{0,6}对比/.test(reason))
    return '文字称独立卖点切换且无动作断裂，需用成片前后帧重新核实人物错接';
  if(row.veto.includes('人物错接')&&row.veto.includes('动作截断')&&
     /(?:属于|为)跨场景.{0,12}独立切换/.test(reason)&&/静止画面/.test(reason)&&
     !/(?:正在|尚未|没有完成|被切断|遭到截断|来回切换|不同人.{0,6}对比)/.test(reason))
    return '理由称静止画面后为独立演示，需逐帧核实是否截断或错接动作';
  if(row.veto.includes('字幕冲突')&&
     /所有字幕.{0,18}(?:独立换句|正常换句).{0,8}无同句(?:重叠|冲突|残留)|(?:无|不存在|没有|未发现)字幕冲突/.test(reason))
    return '否决项为字幕冲突，说明却排除了字幕冲突。请核对换句和动作顺序';
  if(row.veto.includes('动作截断')&&/(?:全段|全部|所有|全程).{0,15}动作(?:完整|连贯).{0,10}无截断/.test(reason))
    return '否决项为动作截断，说明却称动作完整。请核对动作起止帧';
  return '';
}
function reviewPoint(audit){
  const issue=audit?.overall;
  if(issue?.passed!==false||!Number.isInteger(issue.issueFrame)||issue.issueFrame<0||issue.issueFrame>=audit.frames)return;
  const time=issue.issueFrame/30;
  // Outside all inspected edit neighborhoods there is only unchanged footage.
  const original=!!audit.intervals?.length&&!audit.intervals.some(r=>r.start<=time&&time<r.end);
  return {time,original,score:issue.score,reason:issue.reason,label:issue.veto?.join('、')||'整片复审'};
}
function status(task){
  if(task.localMode)return task.localCheck?.passed?(task.overLimits?.length?'重复度超限':'重复度达标'):'未完成';
  const a=task.continuity;
  if(a?.deferred||task.splice?.deferred)return '待复核';
  if(deliveryFault(task))return '检查版';
  if(task.diagnosticPreview||task.replacementCoverage?.preview||a&&!a.passed)return '检查版';
  if(!task.replacementCoverage?.passed)return '历史输出';
  const valid=x=>x?.passed===true&&!auditConflict(x)&&x.score>=90&&x.score<=100&&x.uncertain===false&&Array.isArray(x.veto)&&!x.veto.length;
  if(task.pipelineVersion===9&&(!task.splice?.passed||task.splice.stage!=='splice'||task.splice.version!=='splice-v9.0'||!task.splice.intervals?.length||
      !task.splice.intervals.every(valid)))return '待复核';
  const audioOK=a?.audioMode==='exclusive-creator-source'?a.audioVerified===true&&a.originalAudio===false:a?.originalAudio===true;
  if(a?.version!==VERSION||a.passed!==true||!a.technical||!audioOK||!a.duplicateCheck||!valid(a.overall)||
    a.score!==a.overall.score||!a.intervals?.length||!a.intervals.every(valid))return '待复核';
  return task.awaitingApproval?'待确认':'合格';
}
if(typeof module==='object'&&module.exports)module.exports={VERSION,VOICEOVER_RULE,status,reviewPoint,auditConflict,cutFault,reviewFault,deliveryFault};
else {window.deliveryStatus=status;window.reviewPoint=reviewPoint;window.auditConflict=auditConflict;window.deliveryFault=deliveryFault}
})();
