(() => {
  const library=document.querySelector('.card.library');
  if(!library)return;
  const panel=document.createElement('details');
  panel.id='wholeArchive';
  panel.className='chatcut-panel';
  panel.innerHTML='<summary>批量拆解成片并入库</summary><p id="wholeStock"></p><p>已有完整素材可放进当前产品的「明星素材」「KOL片段」「KOC片段」「独立口播」或「一镜到底」文件夹，再点扫描。拆解成片时可选整段归档，保留原声、字幕和 BGM。</p><div class="actions"><button type="button" class="primary" data-default hidden>处理「爆款成片」</button><button type="button" class="ghost" data-choose>选择成片文件夹</button></div><p data-source></p><p data-state role="status"></p><div data-progress hidden><progress max="100" aria-label="批量任务进度" style="width:100%;height:.85rem;accent-color:#a95778"></progress><small data-progress-text></small></div><div data-plan></div><div data-result></div>';
  const controls=library.querySelector('.product-library-controls');
  if(controls)controls.after(panel);
  else library.prepend(panel);

  const defaultButton=panel.querySelector('[data-default]');
  const chooseButton=panel.querySelector('[data-choose]');
  const status=panel.querySelector('[data-state]');
  const progressPanel=panel.querySelector('[data-progress]');
  const progress=progressPanel.querySelector('progress');
  const progressText=progressPanel.querySelector('[data-progress-text]');
  const plan=panel.querySelector('[data-plan]');
  const results=panel.querySelector('[data-result]');
  const replenishButton=$('replenishFootage');
  let watching,renderedPlan,renderedResult,retrySupported=false;

  function busy(value){
    defaultButton.disabled=chooseButton.disabled=value;
    if(replenishButton)replenishButton.disabled=value;
    for(const button of plan.querySelectorAll('[data-commit],[data-retry],[data-archive]'))button.disabled=value;
  }

  function showProgress(job){
    const active=job?.status==='queued'||job?.status==='running';
    progressPanel.hidden=!active;
    if(!active)return;
    if(job.status==='queued'||!Number.isFinite(job.progress)){
      progress.removeAttribute('value');
      progressText.textContent='等待后台开始';
      return;
    }
    progress.value=Math.max(0,Math.min(99,job.progress));
    progressText.textContent=`本批进度 ${Math.round(progress.value)}%`;
  }

  function failureList(target,items,label){
    if(!items?.length)return;
    const details=document.createElement('details'),summary=document.createElement('summary'),list=document.createElement('ul');
    summary.textContent=`${label}（${items.length}）`;
    for(const item of items){
      const row=document.createElement('li');
      const range=Number.isFinite(item.start)?`${item.start.toFixed(2)}${Number.isFinite(item.end)?'–'+item.end.toFixed(2):''} 秒`:'';
      row.textContent=[item.name,item.action,range,item.error||item.reason].filter(Boolean).join(' · ');
      list.append(row);
    }
    details.append(summary,list);
    target.append(details);
  }

  function showPlan(job,{importedIds=[],pausedImportedIds=[],suggestedIds,archivedIds=[],duplicateIds=[],qualityHeldIds=[],
    targetedIds=[],locatableIds=[],gaps=[]}={}){
    const revision=job&&JSON.stringify([job.id,job.status,job.recoveredAt,retrySupported,importedIds,pausedImportedIds,
      suggestedIds,archivedIds,duplicateIds,qualityHeldIds,targetedIds,locatableIds,gaps]);
    if(revision===renderedPlan)return;
    renderedPlan=revision;
    plan.replaceChildren();
    if(job?.status!=='completed')return;
    const result=job.result;
    const imported=new Set(importedIds);
    const paused=new Set(pausedImportedIds);
    const archived=new Set(archivedIds);
    const duplicates=new Set(duplicateIds);
    const qualityHeld=new Set(qualityHeldIds);
    const locatable=new Set(locatableIds);
    const candidates=[...result.candidates,...(result.skipped||[]).filter(clip=>locatable.has(clip.id))
      .map(clip=>({...clip,kind:undefined,overlay:null}))];
    const pending=candidates.filter(clip=>!imported.has(clip.id)&&!archived.has(clip.id)&&!duplicates.has(clip.id));
    const archiveOnly=(result.skipped||[]).filter(clip=>clip.id&&!locatable.has(clip.id)&&!archived.has(clip.id));
    const grouped=archiveOnly.filter(clip=>clip.kind==='whole');
    const suggested=new Set(suggestedIds||pending.slice(0,6).map(clip=>clip.id));
    const heading=document.createElement('p');
    const counts=[`发现 ${result.fileCount} 条成片`];
    if(Number.isInteger(result.completedFiles))counts.push(`成功拆解 ${result.completedFiles} 条`);
    if(result.failures.length)counts.push(`失败 ${result.failures.length} 条`);
    if(result.unprocessedFiles>0)counts.push(`未处理 ${result.unprocessedFiles} 条`);
    counts.push(`${candidates.length} 个候选`);
    if(grouped.length)counts.push('识别出 '+grouped.length+' 个完整段落，可保留原声归档');
    if(locatable.size)counts.push(`${locatable.size} 段待本地定位字幕`);
    if(candidates.length){
      const pausedCount=candidates.filter(clip=>paused.has(clip.id)).length;
      counts.push(`有已启用入库素材的候选 ${candidates.filter(clip=>imported.has(clip.id)).length-pausedCount} 个`);
      if(pausedCount)counts.push(`已停用 ${pausedCount} 段`);
      if(archived.size)counts.push(`特殊整段已单独归档 ${archived.size} 个候选`);
    }
    heading.textContent=counts.join(' · ');
    if(!result.candidates.length&&result.failures.length===1){
      const detail=document.createElement('p');
      detail.textContent=result.failures[0].error;
      plan.append(detail);
    }
    plan.prepend(heading);
    failureList(plan,result.failures,'查看拆解失败');
    failureList(plan,result.skipped,'查看跳过的字幕区');
    if(gaps.length){
      const details=document.createElement('details'),summary=document.createElement('summary'),list=document.createElement('ul');
      summary.textContent=`查看原片素材缺口（${gaps.length} 段，${gaps.filter(gap=>!gap.candidateCount).length} 段暂无候选）`;
      for(const gap of gaps){
        const item=document.createElement('li');
        item.textContent=`${gap.start.toFixed(2)}–${gap.end.toFixed(2)} 秒 · ${gap.reviewed?'复核后缺口':'规划缺口'} · ${gap.brief} · 待复核候选 ${gap.candidateCount} 段，来自 ${gap.sourceCount} 条成片`;
        list.append(item);
      }
      details.append(summary,list);
      plan.append(details);
    }
    if(retrySupported&&job.source){
      const retry=document.createElement('button');
      retry.type='button';
      retry.className='ghost';
      retry.dataset.retry='';
      retry.textContent='扫描新增成片并补跑待复核片段';
      retry.onclick=()=>{
        if(confirm('扫描原文件夹新增成片，并重新识别失败和待复核片段。已识别的候选将保留。方舟可能产生调用费用。')){
          void submit('/api/finished-materials/analyze',{confirmed:true,retryId:job.id});
        }
      };
      plan.append(retry);
    }
    if(!pending.length&&!archiveOnly.length)return;
    const picker=document.createElement('details'),summary=document.createElement('summary');
    summary.textContent='查看并勾选候选片段';
    picker.append(summary);
    const inputs=[];
    for(const clip of [...grouped,...pending,...archiveOnly.filter(c=>c.kind!=='whole')]){
      const row=document.createElement('label'),input=document.createElement('input');
      input.type='checkbox';
      input.checked=suggested.has(clip.id);
      row.style.display='flex';
      row.style.gap='.5rem';
      row.append(input,document.createTextNode(`${clip.action} · ${clip.name} · ${clip.start.toFixed(1)}–${clip.end.toFixed(1)} 秒${clip.kind||qualityHeld.has(clip.id)?' · 仅原样归档':clip.overlay===null?' · 待本地定位字幕':clip.overlay?' · 可去字幕':''}`));
      picker.append(row);
      inputs.push({input,clip});
    }
    const info=document.createElement('p'),commit=document.createElement('button');
    commit.type='button';
    commit.className='primary';
    commit.dataset.commit='';
    commit.textContent='先预检并复用已有素材';
    const selected=()=>inputs.filter(({input})=>input.checked).map(({clip})=>clip);
    const ordinary=()=>selected().filter(clip=>!clip.kind&&!qualityHeld.has(clip.id));
    const total=clips=>clips.filter(clip=>clip.overlay!==false).reduce((n,c)=>n+c.end-c.start,0).toFixed(1);
    const describe=()=>{
      const selectedCount=selected().length,normal=ordinary();
      commit.disabled=!normal.length;
      info.textContent=selectedCount&&!normal.length?'已选 '+selectedCount+' 段，仅保留原声和字幕归档。':
        `已选 ${selectedCount} 段 · 待检查字幕约 ${total(normal)} 秒 · 预检不提交新去字幕任务`;
    };
    const selectBatch=selectAll=>{
      for(const {input,clip} of inputs)input.checked=selectAll||suggested.has(clip.id);
      describe();
    };
    const choices=document.createElement('div'),pickFirst=document.createElement('button'),pickAll=document.createElement('button');
    choices.className='actions';
    pickFirst.type=pickAll.type='button';
    pickFirst.className=pickAll.className='ghost';
    pickFirst.textContent=`选建议首批（${suggested.size} 段）`;
    pickAll.textContent=`全选（${inputs.length} 段）`;
    pickFirst.disabled=suggested.size===0;
    pickFirst.onclick=()=>selectBatch(false);
    pickAll.onclick=()=>selectBatch(true);
    choices.append(pickFirst,pickAll);
    if(targetedIds.length>suggested.size){
      const ids=new Set(targetedIds),pickGaps=document.createElement('button');
      pickGaps.type='button';
      pickGaps.className='ghost';
      pickGaps.textContent=`选取缺口候选（${ids.size} 段）`;
      pickGaps.onclick=()=>{
        for(const {input,clip} of inputs)input.checked=ids.has(clip.id);
        describe();
      };
      choices.append(pickGaps);
    }
    picker.onchange=describe;
    describe();
    commit.onclick=()=>window.confirmEraseBatch(job.id,ordinary());
    const archiveActions=document.createElement('div'),category=document.createElement('select'),saveArchive=document.createElement('button');
    archiveActions.className='actions';
    category.setAttribute('aria-label','出镜片段归档分类');
    for(const [value,label] of [['','选择归档分类'],['celebrity','明星口播'],['koc','KOL / KOC 介绍与使用'],['oneTake','一镜到底（仅 BGM）']]){
      category.add(new Option(label,value));
    }
    const merge=document.createElement('input'),mergeLabel=document.createElement('label');
    merge.type='checkbox';mergeLabel.append(merge,'合并同一原片的相邻镜头');
    category.onchange=()=>{merge.disabled=category.value==='oneTake';if(merge.disabled)merge.checked=false};
    if(grouped.length){
      const quick=document.createElement('button');
      quick.type='button';quick.className='ghost';quick.textContent='仅选该类完整段落';
      quick.onclick=()=>{
        if(!category.value){category.focus();return}
        merge.checked=false;
        for(const {input,clip} of inputs)input.checked=clip.kind==='whole'&&clip.category===category.value;
        describe();
      };
      archiveActions.append(quick);
    }
    saveArchive.type='button';
    saveArchive.className='ghost';
    saveArchive.dataset.archive='';
    saveArchive.textContent='保留原声和字幕归档';
    saveArchive.onclick=async()=>{
      if(!category.value){category.focus();return;}
      const ids=selected().map(clip=>clip.id);
      if(!ids.length)return;
      await submit('/api/finished-materials/archive',{analysisId:job.id,ids,category:category.value,combine:merge.checked});
    };
    archiveActions.prepend(category);
    archiveActions.append(mergeLabel,saveArchive);
    plan.append(choices,picker,info,commit,archiveActions);
  }

  function showResult(job){
    const summary=job?.result||(job?.preflightId&&job.status==='failed'?{saved:[],failures:[]}:null);
    const revision=job&&`${job.id}:${job.status}:${summary?.saved?.length}:${summary?.failures?.length}:${summary?.duplicates?.length}:${summary?.pending?.length}:${summary?.receipts?.filter(r=>r.status==='completed').length}`;
    if(revision===renderedResult)return;
    renderedResult=revision;
    const wasOpen=results.querySelector('details')?.open;
    results.replaceChildren();
    if(!summary)return;
    const title=document.createElement('p');
    title.textContent=job.type==='finished-materials-archive'
      ?`本批已归档 ${summary.saved.length} 段 · ${summary.failures.length} 段未通过`
      :`本批已入库 ${summary.saved.length} 段 · ${summary.failures.length} 段未通过`;
    if(Number.isInteger(summary.readyCount)){
      title.textContent+=' · 可参与匹配 '+summary.readyCount+' 段';
      if(summary.readyCount<summary.saved.length)title.textContent+='。其余请核对原声、分段、分类或是否与原片重复。';
    }
    if(summary.duplicates?.length)title.textContent+=` · 跳过重复 ${summary.duplicates.length} 段`;
    if(job.type==='finished-materials-import'&&summary.saved.length&&summary.saved.every(clip=>Number.isFinite(clip.start)&&Number.isFinite(clip.end))){
      const seconds=summary.saved.reduce((total,clip)=>total+clip.end-clip.start,0);
      title.textContent+=` · 入库素材 ${seconds.toFixed(1)} 秒`;
    }
    results.append(title);
    if(summary.receipts?.length){
      const done=summary.receipts.filter(r=>r.status==='completed');
      const billed=done.filter(r=>Number.isFinite(r.billedSeconds));
      const note=document.createElement('p');
      note.textContent=`云端完成 ${done.length} / 已受理 ${summary.receipts.length} 段 · 回执计费时长 ${billed.reduce((n,r)=>n+r.billedSeconds,0).toFixed(2)} 秒`+
        (done.length>billed.length?'，部分回执未提供时长':'')+'。含质检退回的已处理片段，实际扣费以火山账单为准。';
      results.append(note);
    }
    if(job.preflightId&&(job.status==='failed'||job.status==='completed'&&summary.receipts?.some(r=>r.status==='running'))){
      const retry=document.createElement('button');
      retry.type='button';retry.className='ghost';retry.textContent='只查原回执并继续复核';
      retry.onclick=()=>submit('/api/finished-materials/import',{confirmed:true,analysisId:job.analysisId,
        preflightId:job.preflightId,approvedKeys:job.approvedKeys,resumeOnly:true});
      results.append(retry);
    }
    if(job.status==='completed'&&summary.pending?.length){
      const details=document.createElement('details'),head=document.createElement('summary');
      head.textContent='待确认的精细化去字幕明细（'+summary.pending.length+' 段）';
      details.append(head);
      const choices=summary.pending.map(item=>{
        const input=document.createElement('input'),row=document.createElement('label');
        const c=item.clip;
        input.type='checkbox';input.checked=true;row.style.display='block';
        row.append(input,document.createTextNode(`${item.expanded?'扩框补擦 · ':''}${c.action} · ${c.name} · ${c.start.toFixed(2)}–${c.end.toFixed(2)} 秒`));
        details.append(row);
        return {input,item};
      });
      const submitPaid=document.createElement('button');
      submitPaid.type='button';submitPaid.className='primary';
      const chosen=()=>choices.filter(c=>c.input.checked).map(c=>c.item);
      const total=items=>items.reduce((sum,i)=>sum+i.seconds,0).toFixed(2);
      const describe=()=>{const items=chosen();submitPaid.disabled=!items.length;
        submitPaid.textContent=`确认收费处理 ${items.length} 段 · ${total(items)} 秒`};
      details.onchange=describe;describe();
      submitPaid.onclick=async()=>{
        const items=chosen();
        if(!items.length||!confirm(`将提交精细化 v5.6 去字幕 ${items.length} 段，原素材共 ${total(items)} 秒。每个选中区间只提交一次，另需扩框时单独确认。处理后即使质检退回也可能收费。继续？`))return;
        submitPaid.disabled=true;
        try{await submit('/api/finished-materials/import',{confirmed:true,paidEraseConfirmed:true,
          preflightId:job.id,analysisId:job.analysisId,approvedKeys:items.map(i=>i.key)});}
        finally{describe();}
      };
      results.append(details,submitPaid);
    }
    failureList(results,summary.failures,job.type==='finished-materials-archive'?'查看未归档原因':'查看未入库原因');
    failureList(results,summary.duplicates,'查看重复片段');
    if(wasOpen&&summary.failures.length)results.querySelector('details').open=true;
  }

  async function refresh(){
    const response=await api('/api/finished-materials/status');
    retrySupported=response.retrySupported===true;
    defaultButton.hidden=!response.source;
    panel.querySelector('[data-source]').textContent=response.source||'选择存放成片的文件夹。';
    const processing=[response.importJob,response.archiveJob].filter(Boolean).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
    const active=[response.analysis,...processing].find(j=>j&&['queued','running'].includes(j.status));
    const latest=[response.analysis,...processing].filter(Boolean).sort((a,b)=>b.createdAt.localeCompare(a.createdAt))[0];
    showPlan(response.analysis,response);
    showResult(processing[0]);
    status.textContent=active?active.message:latest?.error||'';
    showProgress(active);
    busy(Boolean(active));
    if(active)watch(active);
    return response;
  }

  function watch(job){
    if(watching===job.id)return;
    watching=job.id;
    status.textContent=job.error||job.message;
    showProgress(job);
    if(job.type==='finished-materials-analysis'&&['queued','running'].includes(job.status)){
      showPlan(job);
      showResult(null);
    }
    const workspace=currentWorkspaceId;
    const tick=async()=>{
      if(currentWorkspaceId!==workspace){watching=undefined;return;}
      try{
        const {job:current}=await api('/api/job?id='+encodeURIComponent(job.id));
        status.textContent=current.error||current.message;
        showProgress(current);
        if(current.type==='finished-materials-import'||current.type==='finished-materials-archive')showResult(current);
        if(['queued','running'].includes(current.status)){
          setTimeout(tick,1800);
          return;
        }
        watching=undefined;
        await refresh();
        if(['finished-materials-import','finished-materials-archive'].includes(current.type)&&current.result?.saved?.length){
          const next=await api('/api/status');
          data.assets=next.assets;
          data.creatorAssets=next.creatorAssets;
          data.wholeLibrary=next.wholeLibrary;
          renderAssets();
          invalidate(true);
        }
      }catch(error){watching=undefined;status.textContent=error.message;showProgress(null);busy(false);}
    };
    void tick();
  }

  async function submit(route,body){
    busy(true);
    try{
      const {job}=await post(route,body);
      if(job)watch(job);
      else busy(false);
    }catch(error){status.textContent=error.message;busy(false);}
  }

  window.openFinishedIntake=(choose=false)=>{
    if(!$('jcAssets')?.open)$('productionDetails').open=true;
    panel.open=true;
    panel.scrollIntoView({block:'start',behavior:'smooth'});
    if(choose)chooseButton.click();
  };
  window.confirmEraseBatch=async(analysisId,clips)=>{
    if(!clips.length)return toast('请勾选需要处理的片段');
    const total=clips.reduce((sum,c)=>sum+c.end-c.start,0);
    if(!confirm('预检 '+clips.length+' 段，共 '+total.toFixed(2)+' 秒。先排重、定位字幕并复用旧结果，合格素材直接入库。方舟关键帧复核可能产生调用费用。新去字幕任务需另行确认。'))return;
    window.openFinishedIntake();
    await submit('/api/finished-materials/import',{confirmed:true,preparePaid:true,analysisId,ids:clips.map(c=>c.id)});
  };
  if(replenishButton)replenishButton.onclick=async()=>{
    if(!data.benchmark||productionMode()!=='original'){window.openFinishedIntake();return}
    if(renderJobActive||renderSubmitting)return toast('当前任务已在自动补料');
    await renderBatch(false);
  };

  function analyze(useDefault){
    if(confirm('将选定文件夹里的成片一次提交拆解。火山方舟会读取关键帧，可能产生调用费用。继续？')){
      void submit('/api/finished-materials/analyze',{confirmed:true,useDefault});
    }
  }
  defaultButton.onclick=()=>analyze(true);
  chooseButton.onclick=()=>analyze(false);
  panel.addEventListener('toggle',()=>{if(panel.open)void refresh().catch(error=>{status.textContent=error.message;});});
})();
