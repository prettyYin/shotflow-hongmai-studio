(() => {
  const container=$('storyGroups');
  const {groupScenes,timedLines,segmentPreviewTimes,applyContinuity,resizeGroup,splitGroupAt}=window.ShotflowStoryGroups;
  let selected='',dragged=null,previewTime=null;
  window.clearStoryGroupSelection=()=>{selected='';previewTime=null};
  const checkButton=$('checkStoryContinuity');
  const reviewButton=$('reviewStoryBoundaries');
  const reviewDialog=document.createElement('dialog');
  reviewDialog.className='mediakit-dialog';
  reviewDialog.setAttribute('aria-labelledby','boundaryReviewTitle');
  reviewDialog.innerHTML='<div class="group-detail-heading"><h3 id="boundaryReviewTitle">待复核边界</h3><button type="button" class="ghost">关闭</button></div><div class="boundary-review-list"></div>';
  document.body.append(reviewDialog);
  reviewDialog.querySelector('button').onclick=()=>reviewDialog.close();
  const pendingBoundaries=()=>data.scenes.flatMap((scene,index)=>{
    const previous=data.scenes[index-1];
    return previous&&scene.contentJoinSource!=='manual'&&scene.continuityCheck?.status==='uncertain'&&
      scene.continuityCheck.previousId===previous.id?[{scene,previous,index}]:[];
  });
  function renderBoundaryReview(){
    const pending=pendingBoundaries();
    reviewButton.hidden=!pending.length;
    reviewButton.textContent=`复核边界（${pending.length}）`;
    if(!reviewDialog.open)return;
    const list=reviewDialog.querySelector('.boundary-review-list');
    const frame=time=>'/api/benchmark/frame?id='+encodeURIComponent(data.benchmark.id)+'&time='+time.toFixed(2);
    list.innerHTML=pending.map(({scene,previous,index})=>`<article class="boundary-review-item">
      <div class="boundary-review-frames"><img loading="lazy" src="${frame(Math.max(previous.start,previous.end-.16))}" alt="边界之前">
      <img loading="lazy" src="${frame(Math.min(scene.end-.02,scene.start+.16))}" alt="边界之后"></div>
      <div><strong>${storyTime(scene.start)}</strong><p>${esc(previous.text)}</p><p>${esc(scene.text)}</p>
      <div class="actions"><button class="ghost" type="button" data-review-join="${index}">合并</button>
      <button class="ghost" type="button" data-review-separate="${index}">保留分界</button></div></div>
    </article>`).join('')||'<p>待复核边界已处理完。</p>';
    list.querySelectorAll('[data-review-join],[data-review-separate]').forEach(button=>button.onclick=async()=>{
      const join=button.hasAttribute('data-review-join');
      const index=Number(join?button.dataset.reviewJoin:button.dataset.reviewSeparate);
      data.scenes[index].contentJoin=join;
      data.scenes[index].contentJoinSource='manual';
      invalidate(true);
      renderStory();
      try{await persistDraft()}catch(error){toast(error.message)}
    });
  }
  reviewButton.onclick=()=>{reviewDialog.showModal();renderBoundaryReview()};
  window.checkStoryContinuity=async({quiet=false}={})=>{
    if(!data.benchmark||data.scenes.length<2)return toast('请先拆解对标视频');
    const benchmarkId=data.benchmark.id;
    const timing=()=>JSON.stringify(data.scenes.map(s=>[s.id,s.start,s.end]));
    const snapshot=timing();
    checkButton.disabled=true;
    checkButton.textContent='检查相邻画面…';
    try{
      const {notes}=await post('/api/storyboard/continuity',{benchmarkId,scenes:data.scenes});
      if(data.benchmark?.id!==benchmarkId||timing()!==snapshot)return toast('分镜时间已改动，请重新检查');
      const {scenes,changes,pending}=applyContinuity(data.scenes,notes);
      data.scenes=scenes;
      if(changes)invalidate(true);
      renderStory();
      $('continuitySummary').textContent='已检查连续画面'+(pending?' · '+pending+'处待复核':'');
      await persistDraft();
      if(!quiet)toast(`已调整 ${changes} 处段落边界${pending?` · ${pending} 处待复核`:''}`);
    }catch(error){if(!quiet)toast(error.message)}
    finally{checkButton.disabled=false;checkButton.textContent='检查连续画面'}
  };
  checkButton.onclick=()=>window.checkStoryContinuity();

  const rangeDialog=document.createElement('dialog');
  rangeDialog.className='mediakit-dialog';
  rangeDialog.setAttribute('aria-labelledby','storyRangeTitle');
  rangeDialog.innerHTML=`<h3 id="storyRangeTitle">调整段落时间</h3>
    <form class="mediakit-form" id="storyRangeForm">
      <label>段首（秒）<input type="number" id="storyRangeStart" step="any" min="0" required></label>
      <label>段尾（秒）<input type="number" id="storyRangeEnd" step="any" min="0" required></label>
      <button type="button" class="ghost" id="storyRangeCancel">取消</button>
      <button type="submit" class="primary">保存时间</button>
    </form><p class="mediakit-hint">相邻段共用的切点会同步调整。</p><p id="storyRangeError" role="status"></p>`;
  document.body.append(rangeDialog);
  $('storyRangeCancel').onclick=()=>rangeDialog.close();

  async function saveSegments(scenes,id) {
    data.scenes=scenes;selected=id;
    syncText();
    invalidate(true);
    if(id!==storyGroupId)showStoryGroup(id);
    else renderStory();
    await persistDraft();
  }

  function editRange(group,index) {
    const first=data.scenes[group.indices[0]],last=data.scenes[group.indices.at(-1)],benchmarkId=data.benchmark.id;
    $('storyRangeTitle').textContent=`调整第 ${index+1} 段时间`;
    $('storyRangeStart').value=first.start;
    $('storyRangeEnd').value=last.end;
    $('storyRangeStart').max=data.benchmark.duration;
    $('storyRangeEnd').max=data.benchmark.duration;
    $('storyRangeError').textContent='';
    $('storyRangeForm').onsubmit=async event=>{
      event.preventDefault();
      if(data.benchmark?.id!==benchmarkId)return;
      try{
        const current=groupScenes(data.scenes,data.benchmark.cutTimes||[]).find(entry=>entry.id===group.id);
        if(!current)throw Error('当前段落已变动，请重新打开时间设置');
        const scenes=resizeGroup(data.scenes,current.indices,$('storyRangeStart').valueAsNumber,$('storyRangeEnd').valueAsNumber,data.benchmark.duration);
        if(scenes!==data.scenes)await saveSegments(scenes,group.id);
        rangeDialog.close();
        toast('段落时间已保存');
      }catch(error){$('storyRangeError').textContent=error.message;}
    };
    rangeDialog.showModal();
  }

  function thumbnails(scenes,groupIndex) {
    const times=segmentPreviewTimes(scenes,data.benchmark.cutTimes||[],data.benchmark.duration);
    return times.map((time,index)=>{
      const label=['段首','段中','段尾'][index];
      const at=time.toFixed(2);
      const url='/api/benchmark/frame?id='+encodeURIComponent(data.benchmark.id)+'&time='+at;
      return `<button type="button" class="segment-frame" data-preview-group="${groupIndex}" data-preview-time="${at}"
        aria-label="第 ${groupIndex+1} 段 · ${label} ${storyTime(time)}"><img src="${url}" alt="" loading="lazy" decoding="async">
        <span>${label} <time>${storyTime(time)}</time></span></button>`;
    }).join('');
  }

  function move(groups,from,to) {
    if (!groups[from] || !groups[to] || from===to) return;
    const [moved]=groups.splice(from,1);
    groups.splice(to,0,moved);
    data.scenes=groups.flatMap(group=>group.indices.map((i,n)=>({...data.scenes[i],contentJoin:n>0,contentJoinSource:'manual'})));
    syncText();
    invalidate(true);
    renderStory();
    scheduleDraft();
  }

  window.renderStoryGroups=()=>{
    renderBoundaryReview();
    const groups=groupScenes(data.scenes,data.benchmark?.cutTimes || []);
    if(!groups.length){container.replaceChildren();return}
    const scrollLeft=container.querySelector('.content-group-list')?.scrollLeft || 0;
    let detail='';
    const cards=groups.map((group,g)=>{
      const scenes=group.indices.map(i=>data.scenes[i]);
      const first=scenes[0],last=scenes.at(-1);
      const category=first.contentLabel || scenes.find(s=>s.continuity?.label)?.continuity.label || names[first.stage] || '';
      const count=scenes.reduce((sum,s)=>sum+timedLines(s,captionFor(s)).length,0);
      const isOpen=selected===group.id;
      const previous=data.scenes[group.indices[0]-1];
      const joinButton=previous&&first.start>=previous.start&&first.end>previous.end&&Math.abs(first.start-previous.end)<=.3
        ?`<button class="ghost" type="button" data-group-join="${group.indices[0]}">并入上一段</button>`:'';
      if(isOpen) detail=`<section class="group-detail-panel" data-start="${first.start}" data-end="${last.end}"><div class="group-detail-heading">
          <h3>第 ${g+1} 段 · 逐条字幕</h3><div class="actions"><button type="button" class="ghost" data-edit-group="${g}">编辑本段镜头</button>
          <button type="button" class="ghost" data-split-at-playhead="${g}">在当前播放位置分段</button></div></div><div class="group-detail">
          <div class="group-video"><video controls playsinline preload="metadata" src="${media(data.benchmark.path)}"></video><p class="group-live-caption" aria-live="off"></p></div>
          <div class="group-cues">
          ${joinButton}
          ${scenes.map((scene,n)=>`<div class="group-shot"><div class="group-shot-title"><b>镜头 ${group.indices[n]+1}</b>
          <button class="ghost" type="button" data-retain-shot="${group.indices[n]}" aria-pressed="${scene.retainOriginal===true}">${scene.retainOriginal?'已锁原画':'锁定本镜'}</button>
          ${n>0?`<button class="ghost" type="button" data-group-split="${group.indices[n]}">从此另起一段</button>`:''}</div>
          ${timedLines(scene,captionFor(scene)).map(c=>`<button type="button" class="group-cue" data-cue-start="${c.start}" data-cue-end="${c.end}"><time>${storyTime(c.start)}–${storyTime(c.end)}${c.estimated?' ≈':''}</time><span>${esc(c.text)}</span></button>`).join('')}
          <details><summary>编辑本镜字幕</summary><textarea rows="3" data-group-caption="${group.indices[n]}" aria-label="镜头 ${group.indices[n]+1} 字幕">${esc(captionFor(scene))}</textarea><small>每行一条。修改后时间会重新估算。</small></details></div>`).join('')}
          </div></div></section>`;
      return `<article class="content-group ${isOpen?'is-selected':''}" data-group="${g}">
        <div class="content-group-head">
          <button class="ghost content-grip" type="button" data-group-drag="${g}" draggable="true" aria-label="移动第 ${g+1} 段，用左右方向键排序">⠿</button>
          <strong>第 ${g+1} 段</strong>
          <button class="ghost" type="button" data-group-open="${g}" aria-expanded="${isOpen}">${isOpen?'收起字幕':count+' 条字幕'}</button>
        </div>
        <div class="content-group-frames">${thumbnails(scenes,g)}</div>
        <div class="content-group-meta"><strong>${category&&category!=='待分类'?esc(category):'原片片段'}</strong>
        <button class="ghost" type="button" data-retain-group="${g}" aria-pressed="${scenes.every(s=>s.retainOriginal===true)}">${scenes.every(s=>s.retainOriginal===true)?'已锁整段':'锁定整段原画'}</button>
        ${productionMode()==='original'&&!scenes.some(s=>s.retainOriginal)?`<button class="ghost" type="button" data-priority-group="${g}" aria-pressed="${scenes.every(s=>s.preferReplacement===true)}">${scenes.every(s=>s.preferReplacement===true)?'已优先替换':'优先替换'}</button>`:''}
        <small><button class="segment-range" type="button" data-edit-range="${g}" aria-label="调整第 ${g+1} 段时间">${storyTime(first.start)}–${storyTime(last.end)}</button> · 第 ${group.indices[0]+1}${scenes.length>1?'–'+(group.indices.at(-1)+1):''} 镜${group.indices.some(i=>{
          const scene=data.scenes[i];
          return scene.contentJoinSource!=='manual'&&scene.continuityCheck?.status==='uncertain'&&scene.continuityCheck.previousId===data.scenes[i-1]?.id;
        })?' · 边界待复核':''}</small>
        <button class="ghost segment-mediakit" type="button" data-mediakit-group="${g}"
          data-start="${Math.min(...scenes.map(s=>s.start))}" data-end="${Math.min(data.benchmark.duration,Math.max(...scenes.map(s=>s.end)))}">去字幕</button>
        ${joinButton}
        <button class="ghost segment-mediakit" type="button" data-mediakit-location="${g}" hidden>选择入库位置</button></div>
      </article>`;
    }).join('');
    container.innerHTML=`<div class="group-rail-controls"><button type="button" class="ghost" data-rail-direction="-1" aria-label="向左查看段落">←</button><button type="button" class="ghost" data-rail-direction="1" aria-label="向右查看段落">→</button></div><div class="content-group-list" tabindex="0" aria-label="横向浏览内容段落">${cards}</div>${detail}`;
    const rail=container.querySelector('.content-group-list');
    rail.scrollLeft=scrollLeft;
    const bind=(selector,fn)=>container.querySelectorAll(selector).forEach(fn);
    function toggleLock(indices){
      const value=!indices.every(i=>data.scenes[i].retainOriginal===true);
      for(const i of indices)data.scenes[i].retainOriginal=value;
      reconcileOriginalLocks();
      invalidate(true);window.renderStoryGroups();renderVariants();renderTimeline();persistDraft().catch(e=>toast(e.message));
      toast(value?'已锁定原画，所有组合都会保留':'已解锁，可重新匹配');
    }
    bind('[data-retain-group]',el=>el.onclick=()=>toggleLock(groups[+el.dataset.retainGroup].indices));
    bind('[data-retain-shot]',el=>el.onclick=()=>toggleLock([+el.dataset.retainShot]));
    bind('[data-priority-group]',el=>el.onclick=()=>{
      const indices=groups[+el.dataset.priorityGroup].indices;
      const value=!indices.every(index=>data.scenes[index].preferReplacement===true);
      for(const index of indices)data.scenes[index].preferReplacement=value;
      invalidate(true);window.renderStoryGroups();
    });
    bind('[data-mediakit-group]',el=>el.onclick=()=>window.openMediaKitSegment?.(groups[+el.dataset.mediakitGroup].indices.map(i=>data.scenes[i])));
    bind('[data-mediakit-location]',el=>el.onclick=()=>window.openMediaKitSegment?.(groups[+el.dataset.mediakitLocation].indices.map(i=>data.scenes[i]),true));
    window.refreshMediaKitCards?.();
    bind('[data-rail-direction]',el=>el.onclick=()=>rail.scrollBy({left:rail.clientWidth*.8*Number(el.dataset.railDirection),behavior:'smooth'}));
    bind('[data-group-open]',el=>el.onclick=()=>{
      const group=groups[+el.dataset.groupOpen];
      previewTime=null;
      selected=selected===group.id?'':group.id;
      showStoryGroup(selected);
    });
    bind('[data-preview-group]',el=>el.onclick=()=>{
      const group=groups[+el.dataset.previewGroup];
      previewTime=Number(el.dataset.previewTime);
      if(selected!==group.id){
        selected=group.id;
        showStoryGroup(selected);
      }else{
        const preview=container.querySelector('.group-video video');
        if(preview){preview.pause();preview.currentTime=previewTime;}
      }
    });
    bind('[data-edit-group]',el=>el.onclick=()=>showStoryGroup(groups[+el.dataset.editGroup].id,true));
    bind('[data-edit-range]',el=>el.onclick=()=>editRange(groups[+el.dataset.editRange],+el.dataset.editRange));
    bind('[data-split-at-playhead]',el=>el.onclick=async()=>{
      const video=container.querySelector('.group-video video');
      if(!video||!video.readyState)return toast('请等片段载入后再选切点');
      video.pause();
      const cut=Number(video.currentTime.toFixed(3));
      const group=groups[+el.dataset.splitAtPlayhead];
      try{
        const split=splitGroupAt(data.scenes,group.indices,cut,'scene-'+crypto.randomUUID(),captionFor);
        previewTime=cut;
        await saveSegments(split.scenes,split.rightId);
        toast(split.estimated?'已分段，镜内拆开的口播和字幕请核对':'已在现有镜头边界分段');
      }catch(error){toast(error.message)}
    });
    bind('[data-group-join],[data-group-split]',el=>el.onclick=()=>{
      const join=el.hasAttribute('data-group-join');
      const index=Number(join?el.dataset.groupJoin:el.dataset.groupSplit);
      data.scenes[index].contentJoin=join;
      data.scenes[index].contentJoinSource='manual';
      if(!join)selected=data.scenes[index].id;
      else if(selected===data.scenes[index].id)selected=groups[groups.findIndex(g=>g.indices[0]===index)-1].id;
      if(selected!==storyGroupId)showStoryGroup(selected);
      else renderStory();
      persistDraft().catch(error=>toast(error.message));
    });
    bind('[data-group-caption]',el=>el.onchange=()=>{
      data.scenes[+el.dataset.groupCaption].captionText=el.value;
      invalidate(true);
      renderStory();
    });
    bind('[data-group-drag]',el=>{
      const index=+el.dataset.groupDrag;
      el.ondragstart=event=>{dragged=index;event.dataTransfer.setData('text/plain',String(index));event.dataTransfer.effectAllowed='move'};
      el.ondragend=()=>{dragged=null;bind('.story-drop-active',node=>node.classList.remove('story-drop-active'))};
      el.onkeydown=event=>{
        if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return;
        event.preventDefault();
        const target=index+(['ArrowLeft','ArrowUp'].includes(event.key)?-1:1);
        move(groups,index,target);
        container.querySelector(`[data-group-drag="${target}"]`)?.focus();
      };
    });
    bind('[data-group]',el=>{
      el.ondragover=event=>{if(dragged!==null){event.preventDefault();el.classList.add('story-drop-active')}};
      el.ondragleave=event=>{if(!el.contains(event.relatedTarget))el.classList.remove('story-drop-active')};
      el.ondrop=event=>{if(dragged!==null){event.preventDefault();const from=dragged;dragged=null;el.classList.remove('story-drop-active');move(groups,from,+el.dataset.group)}};
    });
    const video=container.querySelector('.group-video video');
    if(!video)return;
    const cues=[...container.querySelectorAll('.group-cue')];
    const live=container.querySelector('.group-live-caption');
    const range=video.closest('.group-detail-panel').dataset;
    const start=Number(range.start),end=Number(range.end);
    let stopAt=end;
    const seekToStart=()=>{video.currentTime=previewTime!=null&&previewTime>=start&&previewTime<end?previewTime:start};
    if(video.readyState>=1)seekToStart();
    else video.onloadedmetadata=seekToStart;
    function update(){
      const time=video.currentTime;
      if(stopAt>0 && time>=stopAt && !video.paused)video.pause();
      const active=cues.find(c=>+c.dataset.cueStart<=time && time<+c.dataset.cueEnd);
      live.textContent=active?.querySelector('span').textContent || '';
      cues.forEach(c=>c.classList.toggle('is-current',c===active));
    }
    video.ontimeupdate=update;
    video.onseeked=update;
    cues.forEach(cue=>cue.onclick=()=>{
      stopAt=+cue.dataset.cueEnd;
      video.currentTime=+cue.dataset.cueStart;
      video.play().catch(()=>{});
    });
  };
})();
