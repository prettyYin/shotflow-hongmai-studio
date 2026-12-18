'use strict';
// Explain the estimate on the original 30 fps timeline. No edit decisions here.
(()=>{
  const budget=typeof module!=='undefined'&&module.exports?require('./replacement-budget'):window.replacementBudget;
  function describe(row,scenes){
    // Exclude neighbouring shots that only touch a few frames at a cut.
    const inside=scenes.filter(s=>Math.min(row.end,Math.round(s.end*30))-Math.max(row.start,Math.round(s.start*30))>3);
    const visual=inside.map(s=>s.visualIntent||s.visualDescription).filter(Boolean).join(' ')||row.brief||'';
    const context=visual+' '+inside.map(s=>s.text).join(' ')+' '+(row.text||'');
    const eye=/眼下|眼部|下眼睑|黑眼圈|泪沟/.test(context);
    const joined=inside.some(s=>s.contentJoinSource==='manual'&&s.contentJoin&&Math.round(s.start*30)>row.start);
    if(row.kind==='creator'){
      const demo=eye?'眼下遮瑕'+(/对比|左右|前后/.test(context)?'与效果对比':'演示')+' · ':'';
      return {title:row.label,joined,action:demo+(row.creatorKind==='oneTake'?'无口播 · 保留新段 BGM 和画面文字':'保留新段口播、字幕和 BGM')};
    }
    const steps=[];
    if(/点涂|点搽/.test(context))steps.push('点涂');
    if(/晕开|涂开|推开|拍开|拍匀/.test(context))steps.push(/手指|指腹|食指/.test(visual)?'指腹拍匀':'晕开');
    if(row.kind==='compare')steps.push((/自然光/.test(context)?'自然光下':'')+(/两侧|左右|半脸|两边/.test(visual)?'左右对比':'前后对比'));
    const title=row.kind==='compare'?'同一人'+(eye?'眼下':'同部位')+'对比':
      row.kind==='demo'&&eye?'眼下完整演示':
      row.kind==='product'&&/化妆包/.test(visual)?'化妆包与产品展示':row.label;
    return {title,joined,action:steps.length>1?steps.join(' → '):''};
  }
  function explain(result,scenes=[]){
    const b=result.replacementBudget,source=result.source,verified=result.verifiedFrames;
    if(!b?.baseFrames||!source?.rows||source.pending||!Number.isSafeInteger(verified))return;
    const need=Math.max(0,b.goal-verified),minimum=Math.max(0,b.lo-verified);
    const rows=source.rows.filter(r=>r.status!=='未勾选'&&(!b.manual||b.selection?.includes(r.id)));
    const pending=rows.filter(r=>r.status!=='已复核').map(r=>{
      const frames=r.end-r.start,other=b.baseFrames-frames;
      // A whole group cannot be shortened. Even perfect matching on all
      // other ranges would not suffice if their combined time is below lo.
      const essential=!b.manual&&!!r.whole&&other<b.lo;
      const alone=essential&&budget.accepts(b,frames,[r]);
      return {...r,...describe(r,scenes),frames,other,essential,alone};
    });
    pending.sort((a,b)=>Number(b.essential)-Number(a.essential)||Number(!!b.count)-Number(!!a.count)||b.frames-a.frames);
    return {need,minimum,pending};
  }
  if(typeof module!=='undefined'&&module.exports)module.exports=explain;
  else window.explainShortfall=explain;
})();
