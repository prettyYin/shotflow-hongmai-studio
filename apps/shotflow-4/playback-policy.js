'use strict';
const {cutFault}=require('./public/delivery');
const {kind}=require('./whole-takes');
const rule='playback-1';
const tolerance=4;
const independent='独立完整段允许直接切换人物、服饰、地点、机位、字幕模板和配乐，不需要过渡镜头。促单说完后仍举着产品或保持表情可以直接接一镜到底，无需等手放下。只检查上一段核心动作和话是否讲完、新段能否独立开始及结束。半句话、点涂未拍完、同人对比或人物指代被打断仍须否决。';
const guidance='按观看效果判断。字幕在同一个连续画面内早出、晚出、提前收尾或多停1至'+tolerance+'帧，能完整读懂且不闪烁，不扣分、不否决。只要同一句口播字幕实际跨到另一个画面，哪怕一帧、样式相同也否决。双字幕、错词、缺句、闪字、同句样式突变仍否决。不要把常驻标题当作口播字幕。'+
  '仅 independentSegments 内标记的创作者整段适用以下规则。'+independent;
const edgeGuidance='在每个 edgeChecks 内用 leftText 和 rightText 分别抄录成片相邻两帧可见的口播字幕，不含常驻贴纸、栏目名或备案文字，无字幕填空字符串。核对切点前后各四帧，若出现一句字幕短暂被另一句打断又返回（甲→乙→甲），必须否决字幕冲突，在该 edgeChecks 内返回 flashFrame 为闪回的实际帧号。若仅有同镜轻微计时偏差，另在顶层返回 captionTiming，first、last 为受影响的首末成片帧号（含），sameShot、readable、timingOnly 分别表示在同一画面内、可完整阅读、只有时间偏差。独立整段的切点在 edgeChecks 内另填 leftComplete、rightIndependent、changeOnly 布尔值，分别表示前段说完且动作完成、后段独立完整、仅人物场景或音乐变化。';
// Only an exact whole-take swap on the OUTPUT clock can have an independent join.
function segments(story,edits){
  return edits.flatMap(e=>{
    if(e.audio!=='creator'||e.offset!==0)return [];
    const s=story.find(s=>s.type==='creator'&&s.originalSound===true&&s.start===e.start&&s.end===e.end);
    return s&&['oneTake','star','kol'].includes(s.creatorKind)?[{start:e.start,end:e.end,kind:s.creatorKind}]:[];
  });
}
const words=t=>typeof t==='string'&&!/^(?:无|无字幕|无字|无口播字幕|none|null)$/i.test(t.trim())?
  t.normalize('NFKC').replace(/[\p{P}\s]/gu,''):'';
function checksFor(r,[a,b]){
  return (Array.isArray(r.edgeChecks)?r.edgeChecks:[]).filter(e=>e?.frames?.length===2&&e.frames[0]===a&&e.frames[1]===b);
}
function timingOnly(r,meta){
  const c=r.captionTiming;
  if(c?.sameShot!==true||c.readable!==true||c.timingOnly!==true)return false;
  const {first,last}=c;
  if(!Number.isInteger(first)||!Number.isInteger(last)||first<0||first>last||last-first>=tolerance||
     r.issueFrame<first||r.issueFrame>last)return false;
  // Do not interpolate a conclusion over missing samples, even at a one-frame cut.
  for(let n=first;n<=last;n++)if(!meta.frameNumbers.includes(n))return false;
  if(meta.cutPairs.some(([,b])=>first<b&&b<=last))return false;
  return !/重叠|双字幕|串到|跨画面|跨镜|闪字|错字|漏字|缺字|丢字|错词|缺句|样式突变|位置突变|颜色突变|字体突变|(?:换画|切换|切入|切回)后.{0,10}(?:仍|残留)/.test(r.reason);
}
// Work on a copy of the original vote. Never inflate a score or turn an
// uncertain/failed edge, missing proof or another veto into a timing exception.
function resolve(r,meta){
  r=require('./voiceover-policy').resolve(r,meta);
  const pairs=meta?.cutPairs;
  if(!pairs?.length||!Array.isArray(r.edgeChecks))return r;
  const checked=pairs.map(p=>checksFor(r,p));
  for(const [i,list] of checked.entries()){
    const [a,b]=pairs[i];
    const overlap=list.find(e=>words(e.leftText)&&words(e.leftText)===words(e.rightText));
    const flash=list.find(e=>Number.isInteger(e.flashFrame)&&e.flashFrame>=b-tolerance&&e.flashFrame<b+tolerance&&
      meta.frameNumbers?.includes(e.flashFrame));
    if(!overlap&&!flash){
      if(meta.independentSegments?.some(s=>s.start===b||s.end===b)&&
          list.some(e=>e.leftComplete===false||e.rightIndependent===false)){
        return {...r,veto:[...new Set([...r.veto,'衔接不自然'])],issueFrame:b,at:b/30,origin:'splice',
          reason:a+' → '+b+' 帧前段未结束或后段无法独立开始。'+r.reason};
      }
      continue;
    }
    const issue=overlap?'换画后仍显示同一句口播字幕「'+overlap.leftText+'」':'附近第 '+flash.flashFrame+' 帧字幕闪回';
    return {...r,local:true,veto:[...new Set([...r.veto,'字幕冲突'])],issueFrame:b,at:b/30,origin:'splice',
      reason:a+' → '+b+' 帧'+issue,correction:{rule,reason:r.reason,veto:r.veto,proofFrames:[a,b]}};
  }
  if(r.uncertain!==false||r.dispute||r.correction||r.veto?.length!==1||r.scores.reduce((a,b)=>a+b,0)<90||
     !Number.isInteger(r.issueFrame)||!meta.frameNumbers?.includes(r.issueFrame)||
     Number.isFinite(r.at)&&Math.round(r.at*30)!==r.issueFrame||
     ['动作截断','字幕冲突','人物错接'].includes(cutFault({reason:r.reason}))||
     /动作未完成|收尾未完成|仍在涂抹|半句被切|口型明显错位|产品错误|同人对比中断/.test(r.reason))return r;
  for(const list of checked){
    const [e]=list;
    if(list.length!==1||e.ok!==true||typeof e.reason!=='string'||!e.reason.trim()||cutFault(e)||
       typeof e.leftText!=='string'||typeof e.rightText!=='string')return r;
  }
  let reason;
  if(r.veto[0]==='字幕冲突'&&!cutFault(r)&&timingOnly(r,meta)){
    reason='同一画面内字幕时间相差 '+(r.captionTiming.last-r.captionTiming.first+1)+' 帧，句子可读，切点两侧没有串字幕';
  }else if(r.veto[0]==='衔接不自然'&&r.origin==='splice'&&!/不完整|未完成|没做完|未收手|中途|截断|打断|未结束|不连贯|跳步|跨人|对比失真|字幕冲突/.test(r.reason)){
    const e=checked.flat().find(c=>c.frames.includes(r.issueFrame));
    if(e?.leftComplete===true&&e.rightIndependent===true&&e.changeOnly===true&&
      meta.independentSegments?.some(s=>s.start===e.frames[1]||s.end===e.frames[1]))
      reason='前段口播和动作已结束，下一段完整独立，允许直接切换场景和人物';
  }
  if(!reason)return r;
  return {...r,reason,veto:[],correction:{rule,reason:r.reason,veto:r.veto,issueFrame:r.issueFrame,
    score:r.scores.reduce((a,b)=>a+b,0),captionTiming:r.captionTiming,proofFrames:pairs.flat()}};
}
// A legacy negative blocks selection before the current reviewer can see it.
// Release only its search exclusion. Source, match, preview and finished
// reviews still run. An additional rejection of the same cut remains binding.
function retryIndependent(r,ctx,checks){
  if(!ctx.creatorSegments||r.playbackRule||r.uncertain!==false||r.sourceFrame!==0||r.veto?.length!==1||
     r.veto[0]!=='衔接不自然'||!Number.isFinite(r.score)||r.score<90||!Number.isFinite(r.at)||
     ![r.start,r.end].some(t=>Math.abs(Math.round(t*30)-Math.round(r.at*30))<=1)||
     !/换人|人物|场景|服饰|地点|配乐/.test(r.reason)||!/过渡|直切|硬切|直接跳转|直接切换/.test(r.reason))return false;
  const a=ctx.assets.find(x=>x.id===r.source);
  if(!a||!require('./creator-segments').complete(a))return false;
  return checks?.some(g=>g.start===r.start&&g.end===r.end&&g.creatorKind===kind(a)&&!g.sourceRejected&&g.approved>0&&
    g.candidates?.some(c=>c.passed===true&&c.score>=90&&(c.id?c.id===a.id:c.name===a.name&&
      ctx.assets.filter(x=>x.creatorAudio&&x.name===a.name).length===1)));
}
module.exports={rule,tolerance,independent,guidance,edgeGuidance,segments,resolve,retryIndependent};
