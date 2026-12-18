'use strict';
// Keep the full review records and the original export controls. Only change
// how the workbench presents them, including on reload and during polling.
(()=>{
  function explain(task,status){
    if(task.localMode)return {text:task.overLimits?.join(' · ')||'重复度达标',tone:task.overLimits?.length?'check':'ok'};
    const audit=task.continuity,splice=task.splice,c=task.replacementCoverage;
    if(status==='合格')return {text:'已通过检查，可以导出',tone:'ok'};
    if(status==='待确认')return {text:'请先看首条视频，满意后继续生成',tone:'ready'};
    if(status==='待复核')return {text:'视频已保存，等待复核',tone:'check'};
    if(status!=='检查版')return {text:status||'视频已保存',tone:'neutral'};
    if(task.captionIssues?.length)return {text:'旧检查版 · 字幕或署名不连续',at:task.captionIssues[0].issueFrame/30,tone:'check'};
    const issues=(audit?.intervals||[]).filter(x=>x.passed===false);
    if(!issues.length)issues.push(...(splice?.intervals||[]).filter(x=>x.passed===false));
    const frame=audit?.overall?.passed===false&&Number.isInteger(audit.overall.issueFrame)?
      audit.overall.issueFrame:issues[0]?.issueFrame;
    const time=Number.isInteger(frame)&&frame>=0?frame/30:issues[0]?.start;
    const at=Number.isFinite(time)&&time>=0&&(!task.duration||time<task.duration)?time:null;
    const fault=(typeof window!=='undefined'?window.deliveryFault:require('./delivery').deliveryFault)?.(task);
    const reason=fault?fault+'，需更换画面':issues.length?issues.length+' 处画面需要检查':splice?.passed===false?'镜头衔接需要检查':
      audit?.passed===false?'视频连贯性需要检查':c?.missingSeconds>0?'还需替换 '+Number(c.missingSeconds).toFixed(1)+' 秒画面':
      c?.passed===false?'替换时长未达标':'仅供预览，不计入合格成片';
    return {text:reason,at,tone:'check'};
  }
  function preferQualified(items,grade){
    const checks=items.filter(t=>grade(t)==='检查版');
    return checks.length>0&&!checks.some(t=>t.humanConfirmedAt);
  }
  function localResult(job){
    const r=job.result||{},videos=(r.tasks||[]).filter(t=>t.localCheck?.passed);
    const done=videos.length,total=job.recipe?.count||r.requestedCount||done;
    const extra=videos.filter(t=>t.overLimits?.length).length;
    const busy=['queued','running'].includes(job.status);
    const badge=busy?'已生成 '+done+' / '+total+' 条':
      '已生成 '+done+' 条 · 达标 '+(done-extra)+' 条'+(extra?' · 超限 '+extra+' 条':'');
    if(busy)return {badge,text:job.status==='queued'?'正在排队':job.message||'正在生成视频',tone:'busy'};
    const missing=Math.max(0,total-done);
    const text=job.error||(job.status==='failed'?'生成中断，请查看原因':missing?
      r.stats?.stopReason||'还差 '+missing+' 条，可补充素材后继续':'');
    return {badge,text,tone:text||extra?'check':'ok'};
  }
  function localLabel(t){
    if(!t.localCheck?.passed)return '未完成';
    if(!t.overLimits?.length)return '达标';
    const c=t.replacementCoverage;
    if(c?.repeatPolicy&&Number.isFinite(c.originalRepeatPercent)&&c.originalRepeatPercent<=c.repeatPolicy.original&&
      c.maxPairRepeatPercent>c.repeatPolicy.pair)return '成片间超限';
    return '超限';
  }
  function describe(job,grade){
    const r=job.result||{},items=[...r.tasks||[],...r.previews||[]];
    if(job.localMode)return localResult(job);
    const ready=items.filter(t=>grade(t)==='合格').length;
    const total=r.requestedCount||job.recipe?.count||items.length;
    const badge=total?ready+' / '+total+' 条合格':'';
    if(job.status==='queued'||job.status==='running'){
      const stage=r.stats?.pipeline?.phase;
      const busy=stage&&stage!=='待规划'?stage:ready?'正在生成':job.continuedFrom?'正在继续本批':'正在处理视频';
      return {badge,text:job.status==='queued'?'正在排队':busy+(ready?' · 已合格 '+ready+' 条':''),tone:'busy'};
    }
    if(job.status==='failed'||job.error)return {badge,text:'生成中断，请查看原因',tone:'check'};
    if(r.stats?.repeatPolicy||job.recipe?.repeatPolicy){
      if(ready>=total&&total)return {badge,text:ready+' 条视频已通过检查',tone:'ok'};
      return {badge,text:ready?'已合格 '+ready+' 条，还差 '+(total-ready)+' 条':'暂时没有合格成片，查看缺口和原因',
        tone:'check',showProcess:!ready};
    }
    if(/整片合成已达上限/.test(r.stats?.pipeline?.paused)&&items.length<total)
      return {badge,text:'本批合成次数已用完，已保存 '+items.length+' 条，还缺 '+(total-items.length)+' 条',tone:'check',canFill:true};
    if(r.stats?.pipeline?.paused)return {badge,text:'生成已暂停，请查看原因',tone:'check'};
    if(!items.length)return {badge,text:'暂时没有可用视频，请查看原因',tone:'check'};
    const pending=items.find(t=>grade(t)==='待确认');
    if(pending)return {badge,...explain(pending,'待确认')};
    const s=r.stats||{};
    if(items.length===1&&items[0].captionIssues?.length)
      return {badge,text:'旧检查版有字幕或署名跳变，请重新生成',tone:'check'};
    const unchanged=job.missingOnly&&s.preservedChecks>0&&s.preservedChecks===r.previews?.length;
    if((unchanged||s.previewReused&&r.previews?.length===1)&&ready===(s.resumed||0)){
      const reason=s.service||s.checkConflicts?.blocked&&!s.renderAttempts&&'候选与旧检查版差异不足'||
        (unchanged?'保留了原检查版':'沿用了上次检查版');
      return {badge,text:'本次未新增视频，'+reason,tone:'check',showProcess:true};
    }
    if(items.length===1&&!ready){
      const issue=explain(items[0],grade(items[0]));
      return {badge,...issue,text:grade(items[0])==='检查版'?'检查版已生成，'+issue.text:issue.text};
    }
    if(ready>=total)return {badge,text:ready+' 条视频已通过检查',tone:'ok'};
    const waiting=items.filter(t=>grade(t)==='待复核').length;
    const checks=items.filter(t=>grade(t)==='检查版').length;
    const missing=Math.max(0,total-ready-waiting-checks);
    return {badge,text:[ready&&ready+' 条已合格',checks&&checks+' 条需要检查',waiting&&waiting+' 条待复核',
      missing&&missing+' 条未完成'].filter(Boolean).join('，')||'请查看生成结果',tone:'check'};
  }
  if(typeof module!=='undefined'&&module.exports){module.exports={explain,describe,preferQualified,localLabel};return}

  function mount(){
    const stats=document.querySelector('.production-result');
    stats.insertAdjacentHTML('beforebegin',
      '<div id="jcStatus" hidden><div><button id="jcNext" class="jc-text" type="button" hidden></button></div></div>');
    $('jcStatus').firstChild.prepend($('renderStatus'));
    $('jcStatus').append($('batchProgress'));
    $('deliveries').querySelector('.studio-head h2').insertAdjacentHTML('afterend','<span id="jcCount"></span>');
    $('batchRows').insertAdjacentHTML('afterend',
      '<div class="jc-footer"><div id="jcResume"></div>'+
      '<details id="jcProcess" class="jc-fold" hidden><summary>查看生成过程</summary>'+
      '<div class="jc-log"><p id="jcLog" hidden></p></div><div id="jcFollow"></div></details></div>');
    const log=$('jcProcess').querySelector('.jc-log');
    log.append(stats,$('batchStages'),$('supply'),$('aiSummary'));
    $('jcOptions').append(document.querySelector('.production-locks'));
    $('openShotSettings').textContent='选择保留的镜头';
    $('replenishFootage').textContent='补充素材并生成';
    $('feedClips').textContent='＋ 补充素材';
    $('openLibrary').textContent='成片库';
    $('renderPreview').textContent='预览方案';
    $('deliveries').querySelector('h2').textContent='生成结果';
    $('batchRows').innerHTML='<p class="jc-empty">生成后，在这里预览和下载视频。</p>';
    $('renderStatus').textContent='';
  }
  function reset(){
    const panel=$('jcProcess');
    panel.hidden=true;panel.open=false;delete panel.dataset.job;
    $('batchRows').replaceChildren();
    $('jcCount').textContent='';
    $('jcResume').replaceChildren();
    $('jcStatus').hidden=true;
    if($('feedClipsSave'))$('feedClipsSave').hidden=true;
  }
  function group(job,items,expanded){
    const rows=$('batchRows');
    if(!items.length){
      rows.replaceChildren();
      return;
    }
    const extra=new Set(items.filter(t=>t.overLimits?.length).map(t=>t.id));
    if(!extra.size)return;
    const fold=document.createElement('details'),title=document.createElement('summary');
    fold.id='jcOverLimit';fold.className='jc-fold';fold.dataset.job=job.id;
    title.textContent='查看'+(extra.size<items.length?'另外 ':' ')+extra.size+' 条超限视频';
    fold.append(title);
    for(const row of [...rows.children])if(extra.has(row.dataset.taskId))fold.append(row);
    fold.open=!!expanded;
    rows.append(fold);
  }
  function process(){
    const panel=$('jcProcess');
    panel.open=true;
    panel.scrollIntoView({block:'nearest'});
    panel.querySelector('summary').focus({preventScroll:true});
  }
  function status(message,tone='neutral',action='',run,log=''){
    const bar=$('jcStatus'),button=$('jcNext');
    bar.hidden=!message;
    bar.dataset.tone=tone;
    $('renderStatus').textContent=message;
    button.textContent=action;
    button.hidden=!run;
    button.onclick=run||null;
    if(log){$('jcLog').textContent=log;$('jcLog').hidden=false}
  }
  function update(job,running){
    const panel=$('jcProcess'),r=job.result||{};
    if(panel.dataset.job!==job.id){
      panel.open=false;panel.dataset.job=job.id;
      $('jcLog').hidden=true;
      $('jcFollow').replaceChildren();
    }
    panel.hidden=false;
    if(!running)$('jcLog').hidden=true;
    const result=describe(job,window.deliveryStatus);
    const legacyBatch=!running&&window.jcFramework?.enabled()&&!r.stats?.repeatPolicy&&!job.recipe?.repeatPolicy;
    $('deliveries').querySelector('h2').textContent=running?'正在生成':legacyBatch?'上次生成（旧版）':job.legacy?'历史结果':'最近生成';
    $('jcCount').textContent=result.badge;
    const at=result.at;
    let label='查看结果',action=()=>$('deliveries').scrollIntoView({block:'nearest'});
    if(running||result.showProcess||job.status==='failed'||job.error||(!result.canFill&&r.stats?.pipeline?.paused)||!(r.tasks?.length||r.previews?.length)){
      label=result.showProcess?'查看原因':'查看过程';action=process;
    }else if(Number.isFinite(at)){
      label='查看问题';
      action=()=>window.studioWatchAt(r.previews?.[0]||r.tasks?.[0],at-1);
    }
    if(job.localMode){
      status(result.text,result.tone,'查看过程',process,job.error||r.stats?.stopReason||'');
      return;
    }
    const reason=(r.stats?.repeatPolicy||job.recipe?.repeatPolicy)&&!running?
      (r.stats?.stopReason||r.failures?.at(-1)?.message||''):result.showProcess?[
      job.missingOnly?'上次只补空位，检查版也参与了画面差异检查。':'',
      r.stats?.stopReason||'没有找到新的可交付组合',
      preferQualified(r.previews||[],window.deliveryStatus)&&job.missingOnly?'点「继续生成合格成片」后，仅合格片参与批内查重。旧检查版仍可在成片库查看。':''
    ].filter(Boolean).join(' '):'';
    status(legacyBatch?'':result.text,result.tone,label,action,job.error||r.stats?.pipeline?.paused||reason||
      (!running&&!r.tasks?.length&&!r.previews?.length&&(r.stats?.stopReason||job.message))||'');
  }
  function preview(body,task){
    const actions=body.querySelector('.finished-downloads');
    const extra=document.createElement('details');
    extra.className='jc-fold jc-file';
    extra.innerHTML='<summary>视频信息</summary><div class="jc-tools"></div>';
    const tools=extra.querySelector('.jc-tools');
    for(const el of actions.querySelectorAll('button,a:not(.primary):not(.send-review)'))tools.append(el);
    for(const p of body.querySelectorAll('p:not([role=status])'))extra.append(p);
    if(task.comparisonFile){
      const a=document.createElement('a');
      a.textContent='对照原片';a.href=media(task.comparisonFile);a.target='_blank';a.rel='noopener';
      actions.append(a);
    }
    actions.append(extra);
  }
  function row(element,t,tag,index,history,playAt){
    const head=element.querySelector('strong'),links=element.querySelector('.studio-links');
    const info=head.querySelector('small'),badge=head.nextElementSibling;
    const audit=element.querySelector('.studio-audit');
    const panel=document.createElement('details');
    panel.className='jc-fold jc-item';
    panel.innerHTML='<summary>查看明细</summary>';
    const tools=document.createElement('div');
    tools.className='jc-tools';
    for(const el of [...links.children]){
      if(el===links.firstElementChild||el.hasAttribute('data-review-export'))continue;
      tools.append(el);
    }
    const description=document.createElement('div');
    description.className='jc-info';
    description.textContent=info.textContent;
    panel.append(tools,description);
    const coverage=t.replacementCoverage;
    if(coverage?.segments?.length&&t.localMode){
      const changes=document.createElement('details'),title=document.createElement('summary');
      const seconds=n=>(n/30).toFixed(2)+' 秒';
      changes.className='jc-differences';
      title.textContent='换入 '+seconds(coverage.replacedFrames)+'，与原片不同 '+seconds(coverage.distinctOriginalFrames)+' · 分段对比';
      changes.append(title);
      for(const s of coverage.segments){
        const row=document.createElement('p');
        row.textContent=storyTime(Number(s.id.split('-')[0])/30)+' · '+(s.name||String(s.source||'').split('/').pop())+
          ' · '+(s.audio==='material'?'素材原声':'对标原声')+' · 不同 '+seconds(s.distinct)+' / '+seconds(s.frames);
        changes.append(row);
      }
      panel.append(changes);
    }
    const checks=element.querySelector('.studio-checks');
    if(checks)panel.append(checks);
    if(audit){
      audit.classList.add('jc-fold');
      const summary=audit.querySelector('summary');
      summary.textContent='完整审核记录 · '+summary.textContent.replace(/ · 查看审核$/,'');
      panel.append(audit);
    }
    const ph=element.querySelector('.ph-search-status');
    if(ph)panel.append(ph);
    if(!history)head.textContent='视频 '+index;
    else info.textContent=new Date(t.createdAt).toLocaleString();
    const note=explain(t,tag);
    const line=document.createElement('div');
    line.className='jc-result-title';
    line.append(head,badge);
    badge.dataset.tone=note.tone;
    const compact=t.localMode&&!history;
    if(compact){
      badge.textContent=localLabel(t);
    }
    if(tag==='检查版'||tag==='待复核'){
      const reason=document.createElement('small');
      reason.textContent=note.text;
      if(Number.isFinite(note.at)){
        const jump=document.createElement('button');
        jump.type='button';
        jump.className='jc-jump';
        jump.textContent='查看 '+storyTime(note.at);
        jump.onclick=()=>playAt(note.at);
        reason.append(jump);
      }
      line.append(reason);
    }
    if(!compact&&!history&&t.duration&&tag!=='检查版'&&tag!=='待复核'){
      const length=document.createElement('small');
      length.textContent='时长 '+storyTime(t.duration).replace(/\.\d+$/,'');
      line.append(length);
    }
    if(t.replacementCoverage?.repeatPolicy){
      const repeat=document.createElement('small');
      const c=t.replacementCoverage;
      repeat.textContent=compact&&Number.isFinite(c.originalRepeatPercent)?
        '与原片重复 '+c.originalRepeatPercent+'%':window.jcFramework.actual(c);
      line.append(repeat);
    }
    if(t.localMode){
      const ai=document.createElement('small'),check=document.createElement('button');
      const show=()=>{ai.textContent='本地检查通过 · AI '+(t.aiCheck?.status||'未检查')};
      show();panel.append(ai);
      check.type='button';check.textContent='AI 检查';check.className='ghost';
      check.onclick=async()=>{
        if(t.aiCheck?.note)return alert(t.aiCheck.note);
        if(!confirm('仅检查这条成片的拼接处。将向豆包发送抽帧，按量计费，结果只作参考。继续吗？'))return;
        check.disabled=true;check.textContent='检查中…';
        try{t.aiCheck=await post('/api/local/check',{id:t.id,authorized:true});show();alert(t.aiCheck.note)}
        catch(e){toast(e.message)}finally{check.disabled=false;check.textContent='AI 检查'}
      };
      tools.append(check);
      if(t.overLimits?.length)description.textContent+=' · '+t.overLimits.join(' · ');
      if(t.pairs?.length)description.textContent+=' · 与之前版本重复 '+t.pairs.map(p=>p.percent+'%').join(' / ');
    }
    element.prepend(line);
    const approve=element.querySelector('.approve-first');
    if(approve)links.append(approve);
    element.append(panel);
  }
  window.jcResults={explain,mount,status,update,preview,row,process,preferQualified,group,reset};
})();
