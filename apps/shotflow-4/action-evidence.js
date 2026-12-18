'use strict';

function required(script){
  const words=script.map(s=>s.visual||s.text).join(' ');
  const needs=[];
  if(/(?:可弯曲|柔韧|柔软|回弹|按压|捏压|捏扁|挤压).{0,15}(?:刷头|海绵头)|刷头.{0,16}(柔软|弯曲|回弹|按压|捏压|受压变窄)|海绵.{0,14}(柔软|形变|回弹|按压|捏压|受压变窄)|柔软.{0,14}(刷头|海绵)/.test(words))
    needs.push(['soft','手指按压海绵刷头，清楚看到刷头形变和回弹']);
  if(/法令纹|鼻唇沟/.test(words)&&/涂|点|遮/.test(words))
    needs.push(['fold','刷头接触鼻唇沟或法令纹并留下点涂痕迹，非鼻翼或眼下']);
  if(/水珠|水滴|喷.{0,4}水|防水/.test(words)&&/脸|面部|两颊/.test(words))
    needs.push(['drops','脸部喷水后，脸颊清晰可见液滴，只有喷雾或脖颈水珠不算']);
  return needs;
}
function requirements(cut){
  if(!cut.intent)return required(cut.script);
  const labels={waterProof:'同一色块，必须依次可见干色块、遇水、擦拭后结果。另返回 waterProof 对象，area 只能填手背或手臂（前臂），samePatch 表示同一部位同色块，frames 为依次证明三步的三个候选帧号，checks.waterProof 填最后一个。'+(cut.intent.areas?.length?'口播指定部位必须是'+cut.intent.areas.join('、'):'未指定部位时手背或前臂均可'),color:'必须看到接触或指向'+cut.intent.color+'的证据，返回 colorProof 对象，其中 name 填对应中文颜色，frames 为两个按时间递增的接触帧编号，unambiguous 确认没有指向其他色块，拿不准一律拒绝',soft:'手指按压刷头可见形变并且松开回弹',fold:'法令纹点涂并留下痕迹',drops:'脸部喷水后脸颊有清楚水珠',handDrops:'手背喷水后有清晰水珠，不能用脸或小臂代替'};
  return cut.intent.checks.map(k=>[k,labels[k]]);
}
function instructions(cut){
  const example=cut.intent?.checks?.includes('waterProof')?
    '防水的输出结构必须在顶层包括 "waterProof":{"samePatch":布尔值,"area":"手背或手臂二选一","frames":[干色块编号,遇水编号,擦拭后的结果编号]} 和 "checks":{"waterProof":擦拭后的结果编号}。手臂含前臂。编号均为候选帧编号。必须可以跟踪同一区域，核对袖口、手腕、色块边缘、水迹与背景。中间有换色块、切画面、缺少擦拭后结果则明确退回。':'';
  const contrast=cut.intent?.inlineProof?
    '单镜同人对比必须返回 eyeProof 对象，samePerson、sameArea、complete、visibleContrast 均为布尔值，frames 是能证明基准状态、完整操作过程、收手结果的三个递增候选帧号。允许同镜未遮的一侧为基准，不能虚构基准，不要求另插对比画面。':'';
  const color=cut.intent?.color?'顶层另加 "colorProof":{"name":"实际核实的标准色名，不加低饱和等修饰词","unambiguous":布尔值,"frames":[第一次接触候选帧号,后一次接触候选帧号]}。checks.color 必须与第二个接触帧编号完全相同，不能使用时间或原片帧号。区分前后镜参考与候选内部，切换参考帧不算候选内部跳切。':'';
  return contrast+example+color+'结合相邻原画判断衔接。逐项核实产品、部位、工具、起手、过程、结果，不能凭文案推断。'+
    '独立卖点或已完成的演示间允许换人；同一连续动作中途换人、左右部位突变、用不同人物做前后对比时必须将 adjacentOK 设为 false。'+
    '以下是必需证据 '+JSON.stringify(requirements(cut))+
    '。在返回的 JSON 中另加 productOK,areaOK,toolOK,resultOK,adjacentOK 五个布尔值，以及 area,tool,action,result 四项简短可见说明，'+
    'evidence 为候选帧编号的数组，按起始、过程、结果返回三个不同编号（静态展示也要首中尾）。checks 对象的每个必需证据键只填写一个直接证明结果的候选帧编号（整数），不得填数组。无必需证据时填写空对象。'+
    '看不清时设 uncertain 为 true，不能编造编号。ratings 数组分别是产品卖点、动作结果、画质、衔接四项评分，范围0到100。';
}
function validate(decision,cut,times){
  if(cut.asset?.creatorAudio&&decision.lipTimingOK!==true)return null;
  const indices=decision.evidence;
  const valid=n=>Number.isInteger(n)&&n>=1&&n<=times.length;
  if(!Array.isArray(indices)||indices.length!==3||!indices.every((n,i)=>valid(n)&&(!i||n>indices[i-1])))return null;
  if(!['area','tool','action','result'].every(k=>typeof decision[k]==='string'&&decision[k].trim()))return null;
  if(!['productOK','areaOK','toolOK','resultOK','adjacentOK'].every(k=>decision[k]===true)||decision.uncertain===true)return null;
  if(requirements(cut).some(([key])=>!valid(decision.checks?.[key])))return null;
  if(cut.intent?.checks?.includes('waterProof')){
    const proof=decision.waterProof;
    if(!proof?.samePatch||proof.samePatch!==true||!['手背','手臂'].includes(proof.area)||
       cut.intent.areas?.length&&!cut.intent.areas.includes(proof.area)||
       !Array.isArray(proof.frames)||proof.frames.length!==3||!proof.frames.every((n,i)=>valid(n)&&(!i||n>proof.frames[i-1]))||
       decision.checks.waterProof!==proof.frames[2])return null;
  }
  if(cut.intent?.inlineProof){
    const proof=decision.eyeProof;
    if(!proof||!['samePerson','sameArea','complete','visibleContrast'].every(k=>proof[k]===true)||
       !Array.isArray(proof.frames)||proof.frames.length!==3||!proof.frames.every((n,i)=>valid(n)&&(!i||n>proof.frames[i-1])))return null;
  }
  if(cut.intent?.color){
    const proof=decision.colorProof;
    if(proof?.name!==cut.intent.color||proof.unambiguous!==true||!Array.isArray(proof.frames)||proof.frames.length!==2||
       !proof.frames.every(valid)||proof.frames[0]>=proof.frames[1]||!proof.frames.includes(decision.checks.color))return null;
  }
  const evidenceTimes=indices.map(n=>times[n-1]);
  const {area,tool,action,result,ratings}=decision;
  return {area,tool,action,result,evidenceTimes,...(cut.intent?.inlineProof?{eyeProof:decision.eyeProof,eyeTimes:decision.eyeProof.frames.map(n=>times[n-1])}:{}),...(cut.intent?.checks?.includes('waterProof')?{waterProof:decision.waterProof}:{}),...(cut.asset?.creatorAudio?{lipTimingOK:true}:{}),...(cut.intent?.color?{color:cut.intent.color,colorTimes:decision.colorProof.frames.map(n=>times[n-1])}:{}),checks:Object.fromEntries(requirements(cut).map(([k])=>[k,times[decision.checks[k]-1]])),
    ratings:Array.isArray(ratings)&&ratings.length===4&&ratings.every(x=>Number.isFinite(x)&&x>=0&&x<=100)?ratings:undefined};
}
module.exports={required,instructions,validate};
