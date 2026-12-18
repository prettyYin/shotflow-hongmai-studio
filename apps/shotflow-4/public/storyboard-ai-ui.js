(() => {
  const status = $('storyAIStatus'), button = $('storyAIAnalyze'), select = $('storyAIModel');
  const preference = 'shotflow-story-ai-model:'+currentWorkspaceId;
  const autoPreference='shotflow-story-ai-auto-boundaries:'+currentWorkspaceId;
  const autoBoundaries=$('storyAIAutoBoundaries');
  const endpointForm=$('storyAIEndpointForm'), endpointInput=$('storyAIEndpoint');
  const endpointStatus=$('storyAIEndpointStatus'), disableEndpoint=$('storyAIDisableEndpoint');
  autoBoundaries.checked=localStorage.getItem(autoPreference)==='1';
  autoBoundaries.onchange=()=>localStorage.setItem(autoPreference,autoBoundaries.checked?'1':'0');
  let ready = false, busy = false;
  const updateButton = () => {button.disabled=!ready || busy;};
  function showKeyState(){
    $('storyAIConfig').querySelector('summary').textContent=ready?'火山方舟设置':'配置火山方舟';
    $('storyAIKey').placeholder=ready?'仅更新密钥时填写':'输入方舟 API Key';
    $('storyAIKeyForm').querySelector('button').textContent=ready?'更新密钥':'保存到本机';
    $('storyAIKeyHint').textContent=ready?'已配置的密钥会自动沿用，输入框用于更新。':'保存一次，重启镜策后自动沿用。';
  }

  async function watch(job) {
    busy=true;
    updateButton();
    try {
      while (['queued','running'].includes(job.status)) {
        status.textContent = `${job.message} · ${job.progress}%`;
        await new Promise(resolve=>setTimeout(resolve,1500));
        job = (await api('/api/job?id='+encodeURIComponent(job.id))).job;
      }
      if (job.status!=='completed') throw Error(job.error || '分析失败');
      if (job.result?.benchmarkId!==data.benchmark?.id) {
        status.textContent='任务已完成，对标已切换';
        return;
      }
      const current = new Map(data.scenes.map(scene=>[scene.id,scene]));
      let count = 0, matchingChanged = false;
      for (const note of job.result.notes) {
        const scene=current.get(note.id);
        if (!scene || scene.start!==note.start || scene.end!==note.end ||
            scene.text.trim().replace(/[ \t]+/g,' ')!==note.text) continue;
        let changed=false;
        if(scene.contentJoinSource!=='manual'&&scene.continuityCheck?.status==='uncertain'&&
          scene.continuityCheck.previousId===note.previousId&&['same','separate'].includes(note.link)){
          scene.contentJoin=note.link==='same';
          scene.contentJoinSource='visual';
          scene.continuityCheck={previousId:note.previousId,status:note.link};
          scene.continuity={previousId:note.previousId,link:note.link,label:note.label};
          matchingChanged=true;
          changed=true;
        } else if (!job.boundaryOnly && scene.contentJoin===undefined && note.link && note.previousId) {
          scene.continuity={previousId:note.previousId,link:note.link,label:note.label};
          changed=true;
        } else if (!job.boundaryOnly && !scene.continuity && note.label) {
          scene.continuity={label:note.label};
          changed=true;
        }
        if(!job.boundaryOnly){
          for (const field of ['visualDescription','delivery','setting']) {
            if (!scene[field]?.trim()) {
              scene[field]=note[field];
              if(field==='visualDescription')matchingChanged=true;
              changed=true;
            }
          }
          if ((!scene.stage || scene.stage==='general') && note.stage!=='general') {
            scene.stage=note.stage;
            matchingChanged=true;
            changed=true;
          }
        }
        if (changed) count++;
      }
      if (matchingChanged) invalidate(true);
      if (count) {
        renderStory();
        await persistDraft();
      }
      const failed=job.result.failures?.length||0;
      const failureSummary=failed?` · ${failed} 镜仍待分析` : '';
      if(job.boundaryOnly){
        const pending=data.scenes.filter((scene,index)=>scene.contentJoinSource!=='manual'&&
          scene.continuityCheck?.status==='uncertain'&&scene.continuityCheck.previousId===data.scenes[index-1]?.id).length;
        $('continuitySummary').textContent='已检查连续画面'+(pending?` · ${pending} 处待复核`:'');
        status.textContent=`方舟已复核 · 已处理 ${count} 处边界`+failureSummary;
      }else status.textContent=(count?`已补充 ${count} 镜，请对照原片复核`:'分析完成，当前分镜无可填空项')+failureSummary;
    } catch (err) {
      status.textContent = err.message;
    } finally {
      busy=false;
      updateButton();
    }
  }

  window.resumeStoryboardAI = job => {if(!busy) watch(job);};
  async function submit(scenes,boundaryOnly=false){
    busy=true;
    updateButton();
    try{
      const {job}=await post('/api/storyboard/ai',{model:select.value,benchmarkId:data.benchmark.id,scenes,boundaryOnly});
      await watch(job);
    }catch(error){status.textContent=error.message;busy=false;updateButton()}
  }
  window.autoReviewStoryBoundaries=()=>{
    if(!autoBoundaries.checked||!ready||busy||!data.benchmark)return;
    const indices=new Set();
    data.scenes.forEach((scene,index)=>{
      const previous=data.scenes[index-1];
      if(indices.size<=58&&previous&&scene.contentJoinSource!=='manual'&&
        scene.continuityCheck?.status==='uncertain'&&scene.continuityCheck.previousId===previous.id){
        indices.add(index-1);indices.add(index);
      }
    });
    if(indices.size)void submit([...indices].sort((a,b)=>a-b).map(index=>data.scenes[index]),true);
  };
  $('storyAIKeyForm').onsubmit = async event => {
    event.preventDefault();
    const input = $('storyAIKey');
    try {
      await post('/api/storyboard/ai/key',{key:input.value});
      ready=true;
      showKeyState();
      input.value='';
      $('storyAIConfig').open=false;
      status.textContent='方舟 API Key 已保存到本机';
    } catch (err) {status.textContent=err.message;}
    updateButton();
  };
  async function updateEndpoint(body) {
    const controls=Array.from(endpointForm.elements);
    controls.forEach(control=>control.disabled=true);
    endpointStatus.textContent=body.disable?'正在恢复内置模型…':'正在发送测试图…';
    try {
      await post('/api/storyboard/ai/endpoint',body);
      await window.loadStoryboardAI();
    } catch(error) {endpointStatus.textContent=error.message;}
    finally {controls.forEach(control=>control.disabled=false);}
  }
  endpointForm.onsubmit=event=>{
    event.preventDefault();
    void updateEndpoint({endpointId:endpointInput.value});
  };
  disableEndpoint.onclick=()=>updateEndpoint({disable:true});
  select.onchange = () => localStorage.setItem(preference,select.value);
  button.onclick = async () => {
    if (!data.benchmark || !data.scenes.length) return toast('请先导入并拆解对标视频');
    const scenes=data.scenes.filter(scene=>!scene.visualDescription?.trim());
    if(!scenes.length){status.textContent='原片画面描述已齐全，可重新匹配素材';return;}
    if (!confirm(`将发送 ${scenes.length} 镜的原片关键帧和当前口播到火山方舟，可能产生调用费用。继续分析？`)) return;
    await submit(scenes);
  };

  // The app selects the current product before loading module status.
  window.loadStoryboardAI = async () => {
    try {
      const config=await api('/api/storyboard/ai');
      ready=config.ready;
      showKeyState();
      endpointInput.value=config.endpointId||'';
      disableEndpoint.hidden=!config.endpointActive;
      endpointStatus.textContent=config.endpointActive?'接入点已启用':
        config.endpointId?'接入点已登记，当前使用内置模型':'';
      select.replaceChildren(...config.models.map(model=>new Option(model.name,model.id)));
      const selected=localStorage.getItem(preference);
      if (config.models.some(model=>model.id===selected)) select.value=selected;
      if (!busy) status.textContent=ready?(config.endpointActive?'方舟接入点已启用':'方舟已配置'):'请配置方舟 API Key';
    } catch (err) {status.textContent=err.message;}
    updateButton();
  };
})();
