(() => {
  const dialog=document.createElement('dialog');
  dialog.className='mediakit-dialog';
  dialog.setAttribute('aria-labelledby','mediaKitTitle');
  dialog.innerHTML='<div class="group-detail-heading"><h3 id="mediaKitTitle">片段去字幕</h3><button type="button" class="ghost">关闭</button></div><p id="mediaKitRange"></p><div id="mediaKitBody"></div>';
  dialog.querySelector('button').onclick=()=>dialog.close();
  document.body.append(dialog);

  const body=$('mediaKitBody');
  let jobs=[],selection,showing='',pollTimer,historyRequest=0;
  const active=job=>job.status==='queued'||job.status==='running';
  const savedAsset=job=>data.assets.find(asset=>asset.id==='mediakit-'+job.id)||job.savedAsset;
  const closeTime=(a,b)=>Math.abs(a-b)<.035;
  const sameRange=(a,b)=>closeTime(a.start,b.start)&&closeTime(a.end,b.end);

  function segmentJobs(range) {
    return jobs.filter(job=>{
      const segment=job.segment||job.result;
      if(!segment||segment.benchmarkId!==range.benchmarkId)return false;
      return job.segment?sameRange(segment,range):segment.start>=range.start-.035&&segment.end<=range.end+.035;
    });
  }

  function refreshCards() {
    for(const button of $('storyGroups').querySelectorAll('[data-mediakit-group]')){
      const match=segmentJobs({benchmarkId:data.benchmark?.id,start:Number(button.dataset.start),end:Number(button.dataset.end)});
      const running=match.find(active), completed=match.filter(job=>job.status==='completed'&&job.result);
      const pending=completed.filter(job=>!savedAsset(job)).length;
      button.textContent=running?(running.status==='queued'?'去字幕排队中':'去字幕处理中'):
        pending?'保存素材'+(pending>1?' ('+pending+')':''):
        completed.length?'已入库 · 查看':'去字幕';
      button.classList.toggle('mediakit-save',Boolean(pending)&&!running);
      button.parentElement.querySelector('[data-mediakit-location]').hidden=!completed.length;
    }
  }
  window.refreshMediaKitCards=refreshCards;

  async function refreshJobs(benchmarkId=data.benchmark?.id) {
    clearTimeout(pollTimer);
    if(!benchmarkId)return;
    const request=++historyRequest;
    try{
      const response=await api('/api/mediakit/jobs?benchmark='+encodeURIComponent(benchmarkId));
      if(request!==historyRequest||benchmarkId!==data.benchmark?.id)return;
      jobs=response.jobs;
      refreshCards();
      if(dialog.open&&showing==='status'){
        const current=segmentJobs(selection).find(active);
        if(current)paintStatus(current);
        else showSegment();
      }
      if(jobs.some(active))pollTimer=setTimeout(()=>void refreshJobs(benchmarkId),3000);
    }catch(error){
      if(request!==historyRequest)return;
      if(dialog.open&&showing==='status')$('mediaKitJobStatus').textContent=error.message;
      if(jobs.some(active))pollTimer=setTimeout(()=>void refreshJobs(benchmarkId),5000);
    }
  }

  function paintStatus(job) {
    showing='status';
    body.innerHTML='<p id="mediaKitJobStatus" role="status">'+esc(job.message)+' · '+Math.round(job.progress||0)+'%</p>';
  }

  const folderField=`<div class="mediakit-folder">
    <button type="button" class="ghost" data-choose-folder>选择文件夹…</button>
    <span role="status" data-folder-path>尚未选择保存位置</span></div>`;

  function submitFolder(form,action) {
    const choose=form.querySelector('[data-choose-folder]');
    const display=form.querySelector('[data-folder-path]');
    const button=form.querySelector('[type="submit"]');
    let folderChoice;
    button.disabled=true;
    choose.onclick=async()=>{
      choose.disabled=true;
      button.disabled=true;
      try{
        const result=await post('/api/mediakit/choose-folder',{});
        if(result.cancelled||!form.isConnected||!dialog.open)return;
        folderChoice=result.folderChoice;
        display.textContent=result.folder;
        choose.textContent='更换文件夹…';
      }catch(error){toast(error.message)}
      finally{choose.disabled=false;button.disabled=!folderChoice}
    };
    form.onsubmit=async event=>{
      event.preventDefault();
      if(button.disabled||!folderChoice)return;
      button.disabled=true;
      choose.disabled=true;
      try{
        const saved=(await action(folderChoice)).asset;
        const savedJob=jobs.find(job=>saved.id==='mediakit-'+job.id);
        if(savedJob)savedJob.savedAsset=saved;
        if(!data.libraryCleared)data.assets=[...data.assets.filter(previous=>previous.id!==saved.id),saved];
        renderAssets();invalidate(true);refreshCards();
        if(button.isConnected&&dialog.open&&savedJob)paintResult(savedJob);
        toast('已保存到 '+saved.group);
      }catch(error){toast(error.message);button.disabled=false;choose.disabled=false;}
    };
    return choose;
  }

  function paintResult(job,chooseLocation=false) {
    showing='result';
    const item=job.result,asset=savedAsset(job);
    const completed=segmentJobs(selection).filter(entry=>entry.status==='completed'&&entry.result);
    body.innerHTML=`
      ${completed.length>1?`<label>本段处理记录<select id="mediaKitHistory">${completed.map(entry=>
        `<option value="${esc(entry.id)}" ${entry.id===job.id?'selected':''}>${storyTime(entry.result.start)}–${storyTime(entry.result.end)} · ${savedAsset(entry)?'已入库':'待保存'} · ${esc(entry.result.model)}</option>`).join('')}</select></label>`:''}
      <div class="mediakit-preview"><figure><figcaption>原片段</figcaption><video controls preload="metadata" src="${media(item.original)}"></video></figure>
      <figure><figcaption>去字幕 · ${storyTime(item.start)}–${storyTime(item.end)}</figcaption><video controls preload="metadata" src="${media(item.output)}"></video></figure></div>
      ${asset?`<div class="actions mediakit-result-actions"><span class="mediakit-saved-path">保存位置　${esc(asset.registeredFolder||asset.path.slice(0,-asset.name.length))}</span>
        <button id="mediaKitReveal" type="button" class="primary">在文件管理器中定位</button></div>
        <details id="mediaKitFolderDetails"><summary>更换保存文件夹</summary>
        <form id="mediaKitMoveForm" class="mediakit-form">${folderField}<button type="submit" class="primary">移动到所选文件夹</button></form></details>`:`<form id="mediaKitImportForm" class="mediakit-form">
        <label>素材名称<input id="mediaKitLabel" maxlength="60" required></label>
        ${folderField}
        <label>镜头用途<select id="mediaKitStage">${Object.entries(names).map(([value,label])=>`<option value="${value}">${label}</option>`).join('')}</select></label>
        <label>标签<input id="mediaKitTags" placeholder="用逗号分开标签"></label>
        <button type="submit" class="primary">确认并保存到素材库</button>
      </form>`}
      <div class="actions mediakit-result-actions"><a href="${download(asset?.path||item.output)}">下载 MP4</a>
      <button type="button" id="mediaKitRedo" class="ghost">重新处理本段</button></div>`;
    $('mediaKitRedo').onclick=()=>paintForm();
    if($('mediaKitHistory'))$('mediaKitHistory').onchange=event=>paintResult(completed.find(entry=>entry.id===event.target.value));
    if(asset){
      const reveal=$('mediaKitReveal');
      if(/Mac/i.test(navigator.platform))reveal.textContent='在 Finder 中显示';
      reveal.onclick=async()=>{
        reveal.disabled=true;
        try{await post('/api/mediakit/reveal',{assetId:asset.id})}
        catch(error){toast(error.message)}
        finally{reveal.disabled=false}
      };
      const form=$('mediaKitMoveForm');
      const choose=submitFolder(form,folderChoice=>post('/api/mediakit/move',{assetId:asset.id,folderChoice}));
      if(chooseLocation){
        $('mediaKitFolderDetails').open=true;
        choose.click();
      }
      return;
    }
    $('mediaKitLabel').value=item.label||'去字幕片段';
    $('mediaKitStage').value=item.stage;
    $('mediaKitTags').value=(item.label||'').split(/[·、]/).map(word=>word.trim()).filter(Boolean).join('，');
    const form=$('mediaKitImportForm');
    const choose=submitFolder(form,folderChoice=>post('/api/mediakit/import',{jobId:job.id,label:$('mediaKitLabel').value,
      stage:$('mediaKitStage').value,tags:$('mediaKitTags').value,folderChoice}));
    if(chooseLocation)choose.click();
  }

  async function paintForm(errorText='') {
    showing='form';
    const segment=selection;
    body.innerHTML=`<details id="mediaKitSettings"><summary>火山 MediaKit 配置</summary>
      <form id="mediaKitKeyForm" class="mediakit-form"><label>MediaKit API Key<input id="mediaKitKey" type="password" autocomplete="off" required></label>
      <button type="submit" class="ghost">保存到本机</button><a href="https://console.volcengine.com/imp/ai-mediakit/settings" target="_blank" rel="noopener noreferrer">火山控制台</a></form></details>
      <form id="mediaKitEraseForm" class="mediakit-form">
        <label>起点（秒）<input id="mediaKitStart" type="number" min="${segment.start}" max="${segment.end}" value="${segment.start}" step="any" required></label>
        <label>终点（秒）<input id="mediaKitEnd" type="number" min="${segment.start}" max="${segment.end}" value="${segment.end}" step="any" required></label>
        <label>模型<select id="mediaKitModel"><option value="v5.6">V5.6 · 画面稳定</option><option value="v5">V5 · 较快</option></select></label>
        <button id="mediaKitSubmit" type="submit" class="primary" disabled>上传并去字幕</button>
      </form><p class="mediakit-hint">沿用原片的字幕选区。火山按处理产物时长计费。</p><p id="mediaKitError" role="status">${esc(errorText)}</p>`;
    const submit=$('mediaKitSubmit'),message=$('mediaKitError');
    $('mediaKitKeyForm').onsubmit=async event=>{
      event.preventDefault();
      const input=$('mediaKitKey'),settings=$('mediaKitSettings');
      try{
        await post('/api/mediakit/settings',{key:input.value});
        input.value='';settings.open=false;submit.disabled=false;message.textContent='已保存，可以开始处理。';
      }catch(error){message.textContent=error.message}
    };
    $('mediaKitEraseForm').onsubmit=async event=>{
      event.preventDefault();
      if(submit.disabled)return;
      const start=Number($('mediaKitStart').value),end=Number($('mediaKitEnd').value);
      if(end<=start+.1){message.textContent='请检查片段起止时间。';return;}
      if(!confirm(`将上传本段 ${(end-start).toFixed(1)} 秒视频到火山 AI MediaKit，并按火山规则计费。确认继续？`))return;
      submit.disabled=true;message.textContent='正在提交…';
      try{
        const {job}=await post('/api/mediakit/erase',{benchmarkId:segment.benchmarkId,
          segmentStart:segment.start,segmentEnd:segment.end,start,end,label:segment.label,stage:segment.stage,
          model:$('mediaKitModel').value,uploadConfirmed:true});
        jobs=[job,...jobs.filter(item=>item.id!==job.id)];
        refreshCards();
        if(submit.isConnected&&dialog.open)paintStatus(job);
        void refreshJobs(segment.benchmarkId);
      }catch(error){message.textContent=error.message;submit.disabled=false}
    };
    try{
      const {configured}=await api('/api/mediakit/settings');
      if(!submit.isConnected)return;
      submit.disabled=!configured;
      $('mediaKitSettings').open=!configured;
      if(!configured)message.textContent='请先保存火山 MediaKit API Key。';
    }catch(error){message.textContent=error.message}
  }

  function showSegment(chooseLocation=false) {
    const matched=segmentJobs(selection),running=matched.find(active);
    const completed=matched.filter(job=>job.status==='completed'&&job.result);
    const result=completed.find(job=>!savedAsset(job))||completed[0];
    if(result&&(chooseLocation||!running))paintResult(result,chooseLocation);
    else if(running)paintStatus(running);
    else void paintForm(matched[0]?.error||'');
  }

  window.openMediaKitSegment=(scenes,chooseLocation=false)=>{
    if(!data.benchmark||!scenes.length)return;
    selection={benchmarkId:data.benchmark.id,start:Math.min(...scenes.map(s=>s.start)),
      end:Math.min(data.benchmark.duration,Math.max(...scenes.map(s=>s.end))),
      label:scenes.find(s=>s.contentLabel)?.contentLabel||scenes.find(s=>s.visualDescription)?.visualDescription||'原片片段',
      stage:scenes.find(s=>s.stage!=='general')?.stage||'general'};
    $('mediaKitRange').textContent=selection.label+' · '+storyTime(selection.start)+'–'+storyTime(selection.end);
    if(chooseLocation){
      dialog.showModal();
      showSegment(true);
    }else{
      showSegment();
      dialog.showModal();
    }
  };

  window.loadMediaKitHistory=async()=>{
    jobs=[];refreshCards();
    await refreshJobs();
    if(params.get('mediakit')==='1'){
      const latest=jobs.find(job=>job.status==='completed'&&job.result);
      if(latest&&!dialog.open){
        selection=latest.segment||latest.result;
        $('mediaKitRange').textContent=latest.result.label+' · '+storyTime(selection.start)+'–'+storyTime(selection.end);
        showSegment();
        dialog.showModal();
      }
    }
  };
})();
