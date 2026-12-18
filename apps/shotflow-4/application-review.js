'use strict';

// This rule is limited to a standalone lesson. Product claims, explicit
// comparisons, joined actions and talking heads keep their existing rules.
const rule='eye-lesson-1';
const instruction='本段是眼下遮瑕教学。口播未要求双眼或前后对比，单侧完整示范可以成立。必须在同一人物同一部位看清起手接触、连续推开或拍匀、收手及自然停留的改善效果。刚接触就切走、跳过中间动作、结果一闪而过或看不清改善均不通过。不得凭未同时展示另一只眼判对比失真。实际呈现的对比仍要查同人同部位、光线和真实性。';
function lesson(intent,script){
  if(!intent?.direction||intent.kind!=='apply'||intent.level!=='benefit'||!intent.wholeAction||
     intent.context?.[1]!=='demo'||intent.checks?.length||intent.tools?.length||intent.inlineProof||
     intent.color||intent.wearTest||!intent.areas?.includes('眼下'))return false;
  const text=(script||[]).map(s=>s.text).join('');
  return /学会|教你|方法|手法|技巧|怎么遮|如何遮/.test(text)&&/黑眼圈|眼下/.test(text)&&
    !/对比|左右|两边|两侧|两只|双眼|另一|半边|一边|分屏|同框|前后|妆前|妆后|对照|全脸|全部遮/.test(text);
}
// A historical mismatch is only a reason to seek fresh evidence. It cannot
// make a failed clip eligible for delivery or override a safety hold.
function misread(reason){
  reason=String(reason||'').replace(/(?:无|未见|没有)(?:人物错接、)?口型错位(?:、字幕冲突)?/g,'');
  return /单侧|另一侧|另一只|两侧|左右眼|同框参照/.test(reason)&&
    !/动作截断|动作断裂|硬切|动作跳|未收手|尚未收手|没有收手|未推开|闪过|退回区间|素材区间已退回|不同人|中途换人|产品错误|色号错误|口型错位|字幕冲突|未见改善|无改善|仍然?存在黑眼圈|双眼持续/.test(reason);
}
function oldComparison(row){
  return !row.lessonRule&&!row.correction&&!row.uncertain&&row.cutFailure==='edit'&&
    row.veto?.length===1&&row.veto[0]==='对比失真'&&row.score>=90&&
    Number.isFinite(row.at)&&row.at>=row.start&&row.at<row.end&&/完成.{0,16}点涂.{0,14}(?:推开|拍匀|拍开)/.test(row.reason)&&
    /同框参照缺失|没有同时展示|未同时展示/.test(row.reason)&&misread(row.reason);
}
function proof(data,edit,indices){
  const frames=data.lessons?.find?.(v=>v?.start===edit.start)?.frames;
  return Array.isArray(frames)&&frames.length===3&&frames.every((n,i)=>Number.isInteger(n)&&
    n>=edit.start&&n<edit.end&&indices.includes(n)&&(!i||n>frames[i-1]))&&
    frames[2]-frames[0]>=15;
}
module.exports={rule,instruction,lesson,misread,oldComparison,proof};
