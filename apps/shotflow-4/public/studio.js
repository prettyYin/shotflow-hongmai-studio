'use strict';
(()=>{
  const slider=document.createElement('input'),target=$('replacementTarget'),count=$('variantCount');
  Object.assign(slider,{type:'range',min:20,max:100,step:1,id:'targetSlider',value:target.value});
  slider.setAttribute('aria-label','可替换画面的目标替换比例');
  slider.setAttribute('aria-describedby','replacementSeconds replacementTargetHint');
  target.setAttribute('aria-describedby','replacementSeconds replacementTargetHint');
  target.after(slider);
  slider.oninput=()=>{target.value=slider.value;target.dispatchEvent(new Event('input'))};
  slider.onchange=()=>target.dispatchEvent(new Event('change'));
  const savedCount='shotflow-count:'+currentWorkspaceId;
  count.addEventListener('change',()=>{if(count.checkValidity())localStorage.setItem(savedCount,count.value)});
  let timer,generation=0,lastJob,loaded=false,loading=false;
  const durationText=s=>s<60?Math.ceil(s)+' 秒':Math.ceil(s/60)+' 分钟';
  function phDetails(q,frames,actual,ending){
    if(!q)return '';
    const n=k=>Number(q[k]||0);
    const progress='候选 '+n('candidates')+' 个 · 已审核 '+n('reviewed')+' 个（复用 '+n('reused')+'）'+
      (q.actionPassed!=null?' · 动作通过 '+n('actionPassed')+' 个':'')+
      (n('restoredCuts')?' · 找回已审剪点 '+n('restoredCuts')+' 个':'')+
      (n('collapsedCuts')?' · 合并相近剪点 '+n('collapsedCuts')+' 个':'')+
      (n('focusedWaves')?' · 按成片缺口复核 '+n('focusedWaves')+' 轮':'');
    const coverage=frames==null?'':' · 可组合 '+(frames/30).toFixed(2)+' 秒';
    const final=actual==null?'':' · 本条实际换画 '+Number(actual).toFixed(2)+' 秒';
    const stop=ending||q.stop;
    const bound=Number.isFinite(q.ceilingFrames)&&q.minimumFrames>0?
      '<br>当前可审区间上限 '+(q.ceilingFrames/30).toFixed(2)+' 秒 · 验收下限 '+(q.minimumFrames/30).toFixed(2)+' 秒'+
      (q.insufficient?' · 至少还缺 '+((q.minimumFrames-q.ceilingFrames)/30).toFixed(2)+' 秒':' · 实际以成片复审为准'):'';
    const direction=!stop&&q.searchPhase==='fresh'?' · 改查新来源':!stop&&q.searchPhase==='refill'?' · 只查缺口':'';
    const fixed=q.fixedLayout;
    const positions=fixed?'<br>已审可选的 '+Number(fixed.count)+' 处都要用。仅多出 '+Number(fixed.slack)+' 帧，最短一处 '+Number(fixed.shortest)+' 帧。要让两版选区错开，需增加可替换的位置。':'';
    return '<div class="ph-search-status"><b>智能编排</b> · '+progress+coverage+final+bound+direction+
      '<br>第 '+n('page')+' 批 · 重定位 '+n('relocated')+' 次 · 语义复审 '+n('semantic')+' 次 · 字幕恢复 '+Number(q.restored??q.caption?.length??0)+' 处 · 逐帧校时 '+Number(q.aligned??q.edges?.length??0)+' 处'+
      (stop?' · '+esc(stop):' · 尚有 '+n('remaining')+' 个备选')+positions+'</div>';
  }
  function displayPipeline(job){
    const box=$('batchStages'),v=job.result?.stats?.pipeline;
    if(!box)return;
    const local=job.result?.stats?.localMatch,refill=job.result?.replenishment;
    const summary=[
      local&&'开始时本地已审素材可组合 '+(local.frames/30).toFixed(2)+' 秒',
      refill?.imported&&'本次已自动入库 '+Number(refill.imported)+' 段，后续可复用',
      refill?.unindexed&&'另有 '+Number(refill.unindexed)+' 段缺少描述，可在素材库重新扫描并识别',
      refill?.deferredFiles&&'另有 '+Number(refill.deferredFiles)+' 条原片待拆解，可在素材库处理。'
    ].filter(Boolean).map(s=>'<br>'+esc(s)).join('');
    box.hidden=!v&&!summary;
    if(!v){box.innerHTML=summary?'<strong>本地素材匹配</strong>'+summary:'';return}
    const running=['queued','running'].includes(job.status);
    const slots=v.slots||[];
    const lines=slots.filter(s=>!s.id&&s.stage!=='合格').slice(0,5);
    const short=job.result.stats.phSearch?.insufficient;
    const finding=['匹配本地素材','查找本地备选','复核缺口素材','寻找批量差异'].includes(v.phase)||
      /补跑成片|拆解成片|回查旧库|回收可复用片段/.test(job.message||'');
    const wait=running&&short?' · 当前候选不足，优先查缺口':running&&!finding?(v.remainingSeconds?' · 预计剩余 '+durationText(v.remainingSeconds):' · 正在测算用时'):'';
    const qualified=slots.filter(s=>s.stage==='合格').length;
    const checked=slots.filter(s=>s.precheck==='通过'||s.resumed&&s.stage==='合格').length;
    const oldLimit=/整片合成已达上限/.test(v.paused);
    box.innerHTML='<strong>'+esc(oldLimit?'部分完成':v.paused?'已暂停':v.phase||'本批进度')+'</strong>　已通过预审 '+checked+'/'+slots.length+' 条 · 合格 '+qualified+'/'+slots.length+' 条<br>预审 '+Number(v.prechecks||0)+' 个区间 · 局部返工 '+Number(v.repairs||0)+' 次 · 编码复用 '+Number(v.cachePercent||0)+'%'+wait+
      (v.rejectedCuts?'<br>已跳过 '+Number(v.rejectedCuts)+' 个未通过方案 · 省去 '+Number(v.skippedEncodes||0)+' 次整片合成':'')+
      summary+
      phDetails(job.result.stats.phSearch,job.result.stats.verifiedFrames,null,job.result.stats.stopReason)+
      '<div class="stage-list">'+lines.map(s=>'<span>版本 '+Number(s.version)+' · '+esc(oldLimit&&s.stage==='已暂停'?'未合成':s.stage)+'</span>').join('')+'</div>'+
      (job.result?.stats?.resumed&&v.bestNewPercent!=null?'<p>续剪最高替换率 '+Number(v.bestNewPercent)+'% · 新增合格 '+Number(v.newQualified||0)+' 条</p>':'')+
      (v.paused&&!oldLimit?'<p>'+esc(v.paused)+'</p>':'');
  }
  const scopeText=value=>['ph','local-ph'].includes(value)?'历史筛选':'当前产品全库';
  const expandsScope=recipe=>['ph','local-ph'].includes(recipe?.materialScope);
  function appendPriority(panel,r){
    if(r.scope==='all'&&r.folders?.length){
      const details=document.createElement('details'),summary=document.createElement('summary');
      summary.textContent='查看产品文件夹 · 库内 '+r.libraryCount+' 段已启用 · 入库后不限来源和标签';
      details.append(summary);
      for(const folder of r.folders){
        const p=document.createElement('p');
        p.textContent=folder.group+' '+folder.count+' 段 · 含干净画面 '+folder.clear+' 段'+
          (folder.recheck?' · 可送文字复核 '+folder.recheck+' 段':'')+(folder.overlay?' · 标记有叠字 '+folder.overlay+' 段':'')+(folder.unknown?' · 待识别 '+folder.unknown+' 段':'')+
          (folder.generated?' · 来自历史成片 '+folder.generated+' 段':'');
        details.append(p);
      }
      panel.append(details);
    }
    if(r.phSearch?.insufficient&&r.gaps?.length){
      const gaps=r.gaps.filter(g=>g.gainSeconds>0&&g.type!=='补不同来源');
      if(gaps.length){
        const details=document.createElement('details'),summary=document.createElement('summary');
        summary.textContent='优先处理 '+gaps.length+' 处缺口 · 按可增加的时长排序';
        details.append(summary);
        for(const g of gaps){
          const p=document.createElement('p');
          p.textContent=storyTime(g.start)+'–'+storyTime(g.end)+' · '+g.type+' · '+(g.creator?'整段时长可不同':g.minSeconds+' 秒')+' · '+
            (g.type==='校准字幕'?g.reason:g.goal)+(g.text?'　原话「'+g.text+'」':'');
          details.append(p);
        }
        panel.append(details);
      }
    }
    const fit=r.micro;
    if(fit?.found){
      const p=document.createElement('p');
      p.textContent='微调速初筛 '+fit.found+' 个候选 · 与原片重复 '+fit.duplicates+' 个 · 通过查重 '+fit.screened+' 个，仍需检查动作和衔接';
      panel.append(p);
    }
    const priority=r.priority;
    if(priority&&(priority.targets.length||priority.conflicts||priority.originalDuplicates)){
      const details=document.createElement('details');
      const summary=document.createElement('summary');
      summary.textContent='优先复核 '+(priority.routeCount||priority.targets.length)+' 个区间 · 跳过原片重复 '+priority.originalDuplicates+
        ' 个 · 标签与描述冲突 '+priority.conflicts+' 个';
      details.append(summary);
      const add=text=>{const p=document.createElement('p');p.textContent=text;details.append(p)};
      if(priority.routeCount)add('首选 '+priority.routeCount+' 段若全部通过，有机会达到本条目标。');
      if(priority.batchSearch)add('先找可新增替换的位置和缺少不同来源的区间。每个动作最多优选 '+priority.depth+' 个来源，够用就停。');
      else if(priority.targets.length)add('每个区间单独试排，已扣除挤掉的画面。下列增量不能相加，仍要通过复审。');
      for(const row of [...priority.targets].sort((a,b)=>Number(b.first)-Number(a.first)))add((row.first?'首选 · ':'')+storyTime(row.start)+'–'+storyTime(row.end)+'　'+row.goal+
        (row.speed?' · '+row.speed.toFixed(3)+' 倍速':'')+(priority.batchSearch?
          (row.gainFrames?' · 尝试新增替换位置':' · 同位置寻找不同画面'):' · 若通过，预计多换 '+(row.gainFrames/30).toFixed(2)+' 秒'));
      for(const row of priority.examples)add(storyTime(row.start)+'　'+row.reason+' · 已跳过本次匹配');
      panel.append(details);
    }
  }
  // A saved continuation can use different locks, count and resolution from
  // the editor. Do not apply those settings or start a job just to estimate.
  function appendResumeEstimate(job,parent){
    const recipe=job.recipe;
    if(!recipe?.count||job.resumeDisabled||!Array.isArray(recipe.locks)||job.benchmarkId!==data.benchmark?.id)return;
    const button=document.createElement('button'),panel=document.createElement('div');
    button.type='button';button.className='ghost';
    button.textContent='按上批设置预估续剪';
    panel.setAttribute('aria-live','polite');
    const repeatPolicy=recipe.repeatPolicy||recipe.replacementBudget?.repeatPolicy;
    const label='上批 '+recipe.count+' 条 · '+(repeatPolicy?window.jcFramework.limits(repeatPolicy,recipe.count):recipe.replacementBudget?.manual?'手选 '+(recipe.replacementBudget.goal/30).toFixed(2)+' 秒':
      (recipe.replacementBasis==='replaceable'?'可替换画面目标 ':'整片目标 ')+recipe.target+'%')+' · '+scopeText(recipe.materialScope)+
      (expandsScope(recipe)?' · 续剪用当前产品全库':'')+
      ' · '+recipe.resolution+'p · 锁定 '+recipe.locks.length+' 处';
    button.onclick=async()=>{
      if(button.disabled||renderJobActive||renderSubmitting||lastJob?.id!==job.id)return;
      button.disabled=true;
      panel.textContent=label+' · 正在读取本地复核记录…';
      try{
        const r=await post('/api/production/estimate',{benchmarkId:job.benchmarkId,materialScope:materialScope(),
          creatorSegments:recipe.creatorSegments,sourceSelection:recipe.sourceSelection,repeatPolicy,replacementTargetPercent:repeatPolicy?30:recipe.target,replacementBasis:recipe.replacementBasis,requestedOutputCount:recipe.count,resolution:recipe.resolution,locks:recipe.locks,manual:recipe.manual});
        if(lastJob?.id!==job.id||renderJobActive||renderSubmitting||job.benchmarkId!==data.benchmark?.id){panel.textContent='';return}
        if(r.resumedCount!==(job.result.tasks||[]).length){
          panel.textContent=label+' · 当前设置或审核记录有变化，无法按原批次预估。';return;
        }
        const frames=r.projectedFrames??r.verifiedFrames;
        const gap=Math.max(0,r.minimumFrames-frames);
        const info=document.createElement('p');
        info.textContent=label+'。已保留 '+r.resumedCount+' 条，预计可新增 '+Math.max(0,r.projectedCount-r.resumedCount)+' 条。'+
          '按已复核素材试排，下一条可换 '+(frames/30).toFixed(2)+' 秒（'+(100*frames/r.total).toFixed(2)+'%）'+
          (gap?'，离下限还差 '+(gap/30).toFixed(2)+' 秒。':'。')+
          '仅为本地预估，未生成新视频。';
        panel.replaceChildren(info);
        if(r.phSearch)panel.insertAdjacentHTML('beforeend',phDetails(r.phSearch,r.verifiedFrames));
        appendPriority(panel,r);
      }catch(e){panel.textContent='上批设置暂时无法预估 · '+e.message}
      finally{button.disabled=false}
    };
    parent.append(button);
    (window.jingceUI?.enabled?$('jcFollow'):$('batchRows')).append(panel);
  }
  let basisKey='',menuKey='',basis,initial=false;
  const seconds=frames=>(frames/30).toFixed(2);
  function paintBudget(){
    if(window.jcFramework?.enabled())return window.jcFramework.paint(basis?.totalFrames);
    const line=$('replacementSeconds'),hint=$('replacementTargetHint');
    if(!line||!hint)return;
    line.textContent='';
    if(!target.checkValidity()){hint.textContent='请输入 20 到 100 之间的整数';return}
    if(!data.benchmark){hint.textContent='导入原片后显示预计替换时长';return}
    if(!basis){hint.textContent='正在核对可替换画面…';return}
    const b=basis.manual?basis:window.replacementBudget.compute(target.valueAsNumber,basis.baseFrames,basis.totalFrames);
    if(b.manual){
      line.innerHTML='<strong>已选择 '+seconds(b.goal)+' 秒</strong><span>原片可替换共 '+seconds(b.baseFrames)+' 秒</span>';
      hint.textContent='按勾选区间完整替换';return;
    }
    if(!b.baseFrames){
      line.textContent=initial?'正在核对可替换画面…':'可替换共 0.00 秒';
      hint.textContent=initial?'':'暂无可用区间，请检查锁定范围或补充素材';
      return;
    }
    line.innerHTML='<strong>'+(initial?'初估':'预计')+'替换 '+seconds(b.goal)+' 秒</strong><span>原片可替换共 '+seconds(b.baseFrames)+' 秒</span>';
    hint.textContent=(initial?'初筛中，':'')+'常规 '+seconds(b.lo)+'–'+seconds(b.hi)+' 秒 · 保留完整动作时最多 '+seconds(b.wholeHi)+' 秒';
  }
  function schedule(){
    const seq=++generation;
    clearTimeout(timer);
    window.jcFramework?.sync();
    const framework=window.jcFramework?.enabled();
    if(target.checkValidity())slider.value=target.value;
    const panel=$('capacity');
    panel.hidden=productionMode()!=='original'||!data.benchmark;
    $('autoChecks').hidden=productionMode()!=='original'||!!window.jcFramework?.local();
    const sourceSelection=window.sourceUI?.request();
    const key=panel.hidden?'':JSON.stringify([framework,sourceSelection,currentWorkspaceId,data.benchmark.id,matchingStrategy(),framework||!!$('creatorSegments')?.checked,
      data.plan.filter(s=>s.locked||s.pickMode==='keep').map(s=>s.sourceRange),
      data.scenes?.map(s=>[s.id,s.start,s.end,s.text,s.stage,s.visualDescription,s.visualIntent,s.retainOriginal,s.contentJoin,s.contentJoinSource,s.captionText])]);
    const inventory=key&&JSON.stringify([key,materialScope(),
      data.plan.filter(s=>s.pickMode==='pin').map(s=>[s.sourceRange,s.assetId,s.sourceStart]),
      data.assets?.map(a=>[a.id,a.enabled,a.signature,a.usableStart,a.usableEnd,a.segments?.length,a.updatedAt])]);
    const updateMenu=inventory!==menuKey||!basis;
    window.sourceUI?.reset(key===basisKey&&!!basis,updateMenu);
    window.jingceUI?.reset(!updateMenu);
    if(key!==basisKey){basisKey=key;basis=null;initial=false}
    paintBudget();
    if(!panel.hidden&&!panel.textContent)panel.textContent='准备检查素材覆盖率…';
    if(panel.hidden||!count.checkValidity()||!(framework?window.jcFramework.valid():target.checkValidity()))return;
    const valid=()=>seq===generation&&!renderJobActive&&!renderSubmitting;
    timer=setTimeout(async()=>{
      if(!valid())return;
      panel.textContent='正在核对当前素材和锁定区间…';
      const body=framework?window.jcFramework.current(true):{benchmarkId:data.benchmark.id,sourceSelection,creatorSegments:!!$('creatorSegments')?.checked,matchingStrategy:matchingStrategy(),replacementBasis:'replaceable',materialScope:materialScope(),resolution:$('resolution').value,replacementTargetPercent:target.valueAsNumber,requestedOutputCount:count.valueAsNumber,
        manual:data.plan.filter(s=>s.pickMode),locks:data.plan.filter(s=>s.locked).map(({sourceRange})=>({locked:true,sourceRange}))};
      const received=(r,fast)=>{
        window.sourceUI?.receive(r,fast);
        if(!r.source||r.replacementBudget)return true;
        basis=null;initial=false;
        $('replacementSeconds').textContent=r.source.pending?'原片分析待完成':'原片可替换共 '+seconds(r.source.baseFrames)+' 秒';
        $('replacementTargetHint').textContent=window.sourceUI.status();
        panel.textContent=window.sourceUI.status();
        window.jingceUI?.estimate(r,fast);showSupply([]);return false;
      };
      try{
        // A failed save must not poison subsequent edits or estimates.
        if(draftTimer&&!restoring)await persistDraft();
        else await saveChain.catch(error=>{
          if(!valid()||restoring)throw error;
          return persistDraft();
        });
        if(!valid())return;
        const pct=(n,total)=>(100*n/total).toFixed(1)+'%';
        if(!framework&&body.matchingStrategy!=='strict'&&(updateMenu||!basis||initial)){
          const first=await post('/api/production/estimate',{...body,fast:true});
          if(!valid())return;
          if(!received(first,true))return;
          menuKey=inventory;
          window.jingceUI?.estimate(first,true);
          basis=first.replacementBudget||{baseFrames:first.potentialFrames,totalFrames:first.total};
          initial=!first.replacementBudget;
          paintBudget();
          panel.textContent='初选覆盖整片 '+pct(first.potentialFrames,first.total)+' · 正在排除重复和已退回镜头…';
        }
        const r=await post('/api/production/estimate',body);
        if(!valid())return;
        if(framework)window.jcFramework.received(r);
        if(!received(r,false))return;
        menuKey=inventory;
        basis=r.replacementBudget;initial=false;
        if(!basis)throw Error('请重启新版镜策后刷新页面');
        paintBudget();
        if(r.localMode){
          panel.textContent='';
          window.jingceUI.estimate(r,false);
          showSupply([]);return;
        }
        const possible=r.reviewableFrames??r.phSearch?.ceilingFrames??r.potentialFrames;
        panel.innerHTML='<strong>'+(r.phSearch?'候选最多占整片 ':'初选候选占整片 ')+pct(possible,r.total)+' · 已复核占整片 '+pct(r.verifiedFrames,r.total)+'</strong>　'+
          (r.pendingStoryCount?'还有 '+Number(r.pendingStoryCount)+' 镜待识别，仅统计已识别部分':
          r.phSearch?.insufficient?'当前候选无法达标，优先补缺口并保留检查版':
          r.missingSeconds?'离下限还差 '+r.missingSeconds+' 秒，生成时先复核库内备选':'预排 '+r.projectedCount+' 条，成片复审后确认数量');
        const capacity=document.createElement('div');
        capacity.textContent='当前输入预估 · '+scopeText(r.scope)+' · '+(r.supplements?'库内 '+r.libraryCount+' 段＋补充 '+r.supplements+' 段':r.eligible+' 段')+' · 已保留 '+(r.resumedCount||0)+' 条 · 预计可新增 '+Math.max(0,r.projectedCount-(r.resumedCount||0))+' 条 · 目标共 '+body.requestedOutputCount+' 条'+
          (r.shortage?' · 另有 '+r.shortage+' 条待补或待审':'')+
          (r.phSearch?.insufficient?'':r.estimate?' · 按历史用时约 '+durationText(r.estimate.seconds):' · 暂无同类批次耗时');
        panel.prepend(capacity);
        if(r.phSearch)panel.insertAdjacentHTML('beforeend',phDetails(r.phSearch,r.verifiedFrames));
        const prior=lastJob?.recipe,priorId=lastJob?.id;
        if(r.scope==='all'&&!r.resumedCount&&lastJob?.benchmarkId===body.benchmarkId&&
          lastJob.status==='completed'&&!lastJob.resumeDisabled&&lastJob.result?.tasks?.some(t=>t.acceptedAt)&&
          JSON.stringify(prior?.repeatPolicy||prior?.replacementBudget?.repeatPolicy)===JSON.stringify(body.repeatPolicy)&&
          prior?.replacementBasis===body.replacementBasis&&prior?.target===body.replacementTargetPercent&&prior.count<=body.requestedOutputCount&&
          ['720','1080'].includes(prior.resolution)&&prior.resolution!==body.resolution){
          const notice=document.createElement('p'),align=document.createElement('button');
          notice.textContent='当前 '+body.resolution+'p 单独预估，未计入上批已认可的 '+prior.resolution+'p 成片。';
          align.type='button';align.className='ghost';
          align.textContent='切换至 '+prior.resolution+'p 重新预估';
          align.onclick=()=>{
            if(!valid()||lastJob?.id!==priorId)return;
            $('resolution').value=prior.resolution;
            $('resolution').dispatchEvent(new Event('change',{bubbles:true}));
          };
          notice.append(align);panel.append(notice);
        }
        if(r.resumedCount){
          const reuse=document.createElement('div');
          reuse.textContent='已保留 '+Number(r.resumedCount)+' 条 · 下一条预估沿用 '+(r.approvedFrames/30).toFixed(2)+' 秒 · 另选 '+(r.newFrames/30).toFixed(2)+' 秒 · 整片预估 '+(100*r.projectedFrames/r.total).toFixed(2)+'%'+
            (r.projectedCount===r.resumedCount?' · 尚未组合出满足比例及差异的新版':' · 以实片复审为准');
          panel.append(reuse);
        }
        if(r.disk?.ok&&r.disk.batchFits===false){
          const warn=document.createElement('p');warn.className='disk-warning';
          warn.textContent='可先合成单条。整批预计还需腾出 '+Math.ceil((r.disk.batchRequired-r.disk.free)/1048576)+' MB，空间不足会保留进度。';
          panel.append(warn);
        }
        if(r.disk&&!r.disk.ok){
          const warn=document.createElement('p');warn.className='disk-warning';
          warn.textContent='空间不足，再腾出 '+Math.ceil((r.disk.required-r.disk.free)/1048576)+' MB 后可继续。';
          panel.prepend(warn);
        }
        if(Number.isFinite(r.usableFrames)){
          const detail=document.createElement('div');
          const shortage=Math.max(0,r.minimumFrames-r.usableFrames);
          detail.textContent='最低替换时长 '+(r.minimumFrames/30).toFixed(2)+' 秒 · 含待审备选可预排 '+(r.usableFrames/30).toFixed(2)+' 秒'+
            (shortage?' · 当前预排差 '+(shortage/30).toFixed(2)+' 秒':' · 以成片复审为准');
          if(!r.pendingStoryCount&&r.windowFrames<r.minimumFrames)
            detail.textContent+='。本次检索覆盖 '+(r.windowFrames/30).toFixed(2)+' 秒，建议先核对锁定区间和分段。';
          panel.append(detail);
        }
        appendPriority(panel,r);
        window.jingceUI?.estimate(r,false);
        // Keep historical results on their own cards. Supply recommendations
        // must follow the latest inventory even after an earlier failed batch.
        showSupply(r.shortage||r.missingSeconds||r.pendingStoryCount?r.gaps:[]);
      }catch(e){if(valid()){if(initial||!basis){basis=null;$('replacementSeconds').textContent='';$('replacementTargetHint').textContent='可替换时长暂不可用'}panel.textContent='暂时无法预估 · '+e.message;window.jingceUI?.error(e.message);window.sourceUI?.error(e.message)}}
    },framework?320:650);
  }
  window.studioEstimate=schedule;
  $('resolution')?.addEventListener('change',schedule);
  window.studioSource=()=>{
    const video=$('referencePlayer'),path=data.benchmark?.path||'';
    const fingerprint=data.benchmark?.sourceFingerprint||'';
    $('sourcePrompt').hidden=!!path;
    $('benchmarkScreen').hidden=!path;
    if((video.dataset.source||'')===path&&(video.dataset.fingerprint||'')===fingerprint)return;
    video.pause();
    video.dataset.source=path;
    video.dataset.fingerprint=fingerprint;
    if(path)video.src=media(path);
    else{video.removeAttribute('src');video.load()}
  };
  window.studioReady=()=>{
    if(loaded)return;
    loaded=true;window.studioSource();
    const params=new URLSearchParams(location.search);
    if(params.get('library')==='1'){
      vaultBatch=params.get('batch')||'';
      downloadJob=params.get('downloadJob');
      if(params.get('approved')==='1')$('vaultType').value='合格';
      if(params.has('status'))$('vaultType').value=params.get('status');
      if(params.get('recheck')==='1')$('decisionVault').open=true;
      $('openLibrary').click();
    }
    const ph=data.phStudio&&currentWorkspaceId==='遮瑕液';
    if(ph){
      count.max='10';
      if(!localStorage.getItem('shotflow-minimum-replacement:'+currentWorkspaceId)){
        target.value='20';slider.value='20';target.dispatchEvent(new Event('input'));
      }
    }
    count.value=localStorage.getItem(savedCount)||(ph?'10':count.value||'5');
    if(!count.checkValidity())count.value=ph?'10':'5';
    if(ph)window.mountPhStudio(count);
    window.jingceUI?.mount();
    schedule();
  };
  for(const el of [$('productionMode'),$('matchingStrategy'),count])el.addEventListener('change',schedule);
  const drop=$('dropSource');
  drop.ondragover=e=>{e.preventDefault();drop.classList.add('hover')};
  drop.ondragleave=()=>drop.classList.remove('hover');
  drop.ondrop=async event=>{
    event.preventDefault();drop.classList.remove('hover');
    if(renderJobActive||renderSubmitting||loading||$('selectBenchmark').disabled)return toast('请等待当前任务结束');
    if(window.hasUnsavedTranscriptEdit?.())return toast('请先保存整理稿');
    const files=event.dataTransfer.files;
    if(files.length!==1)return toast('请拖入一条对标视频。多个视频请使用补充爆款成片。');
    const file=files[0],original=$('originalLabel').textContent;
    loading=true;
    $('chooseOriginal').disabled=$('selectBenchmark').disabled=$('render').disabled=true;
    window.jcQuick?.upload(true);
    $('originalLabel').textContent='正在导入并识别 '+file.name;
    try{
      if(data.benchmark)await persistDraft();
      const res=await fetch('/api/benchmark/upload',{method:'POST',headers:{'X-Shotflow-Workspace':encodeURIComponent(currentWorkspaceId),
        'X-File-Name':encodeURIComponent(file.name)},body:file});
      const result=await res.json();
      if(!res.ok)throw Error(result.error||'导入失败');
      switchingProduct=true;location.reload();
    }catch(e){
      toast(e.message);$('originalLabel').textContent=original;
      $('chooseOriginal').disabled=$('selectBenchmark').disabled=loading=false;
      window.jcQuick?.upload(false);updateRenderButtons();
    }
  };
  function showSupply(rows){
    const el=$('supply');
    const gaps=rows||[];
    if(window.jingceUI?.enabled&&gaps.length)$('jcProcess').hidden=false;
    el.innerHTML=!gaps.length?'':'<details><summary>查看缺口和补料清单（'+gaps.length+'）</summary>'+
      '<p>按可增加的画面时长排序。补充后还需要复核，实际增加时长以最终选用为准。</p><ol>'+
      gaps.map(g=>'<li><b>'+storyTime(g.start)+'　'+esc(g.type)+'</b>　'+esc(g.text)+'<br>'+esc(g.goal)+
        (g.creator?' · 时长可不同，保留新段原声和字幕':g.count?' · 每段 ≥ '+g.minSeconds+' 秒 · 建议 '+g.count+' 段':g.pending?' · '+Number(g.pending)+' 个候选区间待审':'')+
        (g.sourceTarget?' · 完整区间已过审 '+Number(g.alternatives)+' 个来源，另有 '+Number(g.pendingSources||0)+' 个来源待审。若每条都用建议备足 '+Number(g.sourceTarget)+' 个来源':'')+
        ' · 最多增加 '+g.gainSeconds+' 秒<br>'+esc(g.reason)+'</li>').join('')+'</ol></details>';
  }
  const watchDialog=$('watchOutput'),player=watchDialog.querySelector('video');
  let watchId=0;
  $('closeWatch').onclick=()=>watchDialog.close();
  watchDialog.onclose=()=>{
    if(watchDialog.open)return;
    watchId++;
    player.pause();
    player.onplaying=player.onerror=null;
    player.removeAttribute('src');player.load();
    $('watchInfo').replaceChildren();
    $('watchRanges').replaceChildren();
    $('jcReviewBar')?.remove();
  };
  const grade=window.deliveryStatus;
  const versionOf=t=>Number.isSafeInteger(t.versionNumber)&&t.versionNumber>0?t.versionNumber:null;
  const pct=t=>t.replacementCoverage?.actualPercent??t.visualChange?.replacedPercent;
  function quality(row,t){
    const audit=t.continuity,links=row.querySelector('.studio-links');
    if(t.comparisonFile){
      const compare=document.createElement('a');
      compare.href=media(t.comparisonFile);compare.target='_blank';compare.rel='noopener';
      compare.textContent='原片对照';links.append(compare);
    }
    if(!audit)return;
    const badges=document.createElement('div');
    badges.className='studio-checks';
    const note=(label,pass)=>{
      const span=document.createElement('span');
      span.textContent=label;
      if(pass)span.className='verified';
      badges.append(span);
    };
    const flagged=!!t.captionIssues?.length;
    if(flagged)note('本地复查未通过 · 字幕或署名跳变',false);
    if(!flagged&&t.splice)note(t.splice.deferred?'切点待复核':t.splice.passed?'切点预审通过':'切点预审未通过',t.splice.passed);
    if(!flagged&&Number.isFinite(audit.score))note('成片复审 '+audit.score+' 分'+(audit.passed?' · 通过':audit.deferred?' · 待复核':' · 未通过'),audit.passed);
    if(!flagged&&audit.overall){
      const points=audit.overall.scores;
      note('口播画面 '+points[0]+'/25',audit.passed);
      note('衔接 '+points[1]+'/25',audit.passed);
      note('人物动作 '+points[2]+'/20',audit.passed);
      note('字幕 '+points[4]+'/10',audit.passed);
    }
    if(audit.technical&&audit.originalAudio)note('原声同步 ✓',true);
    if(audit.audioMode==='exclusive-creator-source'&&audit.audioVerified)note('人物原声同步 ✓',true);
    if(audit.duplicateCheck)note('片内查重 ✓',true);
    const disputes=[...audit.intervals||[],audit.overall,...t.splice?.intervals||[]]
      .filter(r=>r&&(r.dispute||window.auditConflict?.(r)));
    if(disputes.length)note('审核意见有矛盾 · 请看片核对',false);
    if(audit.deferred)note('待复核 · '+audit.reason,false);
    row.append(badges);
    const panel=document.createElement('details');
    panel.className='studio-audit';
    const summary=document.createElement('summary');
    summary.textContent=(Number.isFinite(audit.score)?'AI 连贯性 '+audit.score+' 分':audit.deferred?'豆包复审待重试':'未通过整片复审')+
      ' · '+audit.intervals.length+' 个区间 · 查看审核';
    panel.append(summary);
    const line=s=>{const p=document.createElement('p');p.textContent=s;panel.append(p)};
    if(flagged){
      summary.textContent='本地复查发现 '+t.captionIssues.length+' 处问题 · 查看详情';
      for(const issue of t.captionIssues)line(storyTime(issue.at)+' · '+issue.reason);
      line('以下为生成时的历史审核记录');
    }
    for(const x of t.creatorSwaps||[])line((x.kind==='star'?'明星口播':x.kind==='oneTake'?'一镜到底':x.kind==='speaker'?'独立口播':'KOC / KOL')+' · 原片 '+storyTime(x.start/30)+'–'+storyTime(x.end/30)+' → 成片 '+storyTime(x.from/30)+'–'+storyTime(x.to/30)+(x.kind==='oneTake'?' · 保留新段 BGM 和画面文字 · ':' · 整段保留新口播及字幕 · ')+x.reason);
    for(const e of t.reviewedExceptions||[])line(storyTime(e.start/30)+'–'+storyTime(e.end/30)+' · 防水展示按人工许可复用，可在成片库的待核对库查看原意见。');
    for(const fit of t.microFits||[])line(storyTime(fit.start/30)+'–'+storyTime(fit.end/30)+' · 静音画面 '+fit.speed.toFixed(3)+' 倍速 · '+fit.input+' 帧 → '+(fit.end-fit.start)+' 帧');
    for(const change of t.captionRepairs||[]){
      const at=(change.kind==='head'?change.from:change.to)/30;
      const btn=document.createElement('button');btn.type='button';
      btn.textContent='回看 '+storyTime(at)+' · '+(change.kind==='head'?
        '已去掉新画面开头 '+change.frames+' 帧旧字幕':'换画点已延后 '+change.frames+' 帧');
      btn.onclick=()=>watch(t,false,at-2);
      panel.append(btn);
    }
    for(const item of disputes){
      line(item.dispute||window.auditConflict(item));
      if(item.advisory)line(item.advisory.unavailable?'辅助复核不可用，保留原判':
        '辅助意见 · '+item.advisory.issue+' · '+item.advisory.reason);
      if(!Number.isInteger(item.issueFrame))continue;
      const at=item.issueFrame/30;
      const btn=document.createElement('button');btn.type='button';
      btn.textContent='从争议点前 2 秒播放 · '+storyTime(at);
      btn.onclick=()=>watch(t,false,at-2);
      panel.append(btn);
    }
    for(const change of audit.repairs||[]){
      if(t.versionNumber&&change.versionNumber!==t.versionNumber)continue;
      const place=Number.isFinite(change.start)&&Number.isFinite(change.end)?storyTime(change.start)+'–'+storyTime(change.end):'整片';
      line(place+' · '+(change.stage||'复审')+' · '+change.action+' · '+(change.veto?.join('、')||change.reason||'需复核'));
    }
    if(audit.technical)line('画面和时间戳已校验 · '+audit.frames+' 帧'+(audit.originalAudio?' · 原片音轨一致':''));
    if(audit.overall){
      const names=['口播与画面','前后衔接','人物与动作','产品','字幕','节奏'];
      const max=[25,25,20,15,10,5];
      line(audit.overall.scores.map((s,i)=>names[i]+' '+s+'/'+max[i]).join(' · '));
    }
    const point=window.reviewPoint?.(audit);
    if(point){
      const locate=document.createElement('button');locate.type='button';
      locate.textContent='播放 '+storyTime(point.time)+' 附近'+(point.original?' · 保留原画':'')+' · '+point.label;
      locate.onclick=()=>watch(t,false,point.time-1);
      panel.append(locate);
    }
    if(t.splice){
      if(t.reusedFrames)line('沿用已认可画面 '+(t.reusedFrames/30).toFixed(2)+' 秒 · 已纳入本次复审');
      line('预审 '+t.splice.intervals.length+' 个区间 · 请求 '+(t.splice.requests||0)+' 次 · 复用 '+(t.splice.hits||0)+' 次');
      if(t.splice.reason)line(t.splice.reason);
      for(const x of t.splice.intervals){
        line('预审 '+storyTime(x.start)+'–'+storyTime(x.end)+' · '+(Number.isFinite(x.score)?x.score+' 分 · ':'')+
          (x.passed?'通过':x.veto?.join('、')||'需复核')+(x.correction?.rule||x.local?' · '+x.reason:''));
      }
    }
    line(audit.reason||'审核记录待补充');
    for(const r of audit.intervals){
      const btn=document.createElement('button');
      btn.type='button';
      btn.textContent=storyTime(r.start)+'–'+storyTime(r.end)+(Number.isFinite(r.score)?' · '+r.score+' 分':'')+' · '+(r.passed?'通过':r.veto.join('、')||'需复核')+' · '+r.reason;
      btn.onclick=()=>watch(t,false,r.start);
      panel.append(btn);
    }
    for(const r of audit.repairs||[])line((Number.isFinite(r.start)?storyTime(r.start):'整片')+' · '+r.action+' · '+r.reason);
    line('豆包成片复审 · 本次请求 '+audit.requests+' 次 · 复用 '+audit.hits+' 次');
    row.append(panel);
    if(grade(t)==='待确认'&&t.approvalJobId){
      const ok=document.createElement('button');
      ok.className='primary approve-first';ok.type='button';
      ok.textContent='认可并继续生成剩余 '+t.remainingCount+' 条';
      ok.onclick=async()=>{
        ok.disabled=true;
        try{
          const result=await post('/api/production/resume',{jobId:t.approvalJobId,approveTaskId:t.id});
          if($('vault').open)$('vault').close();
          watchJob(result.job);
        }catch(e){ok.disabled=false;toast(e.message)}
      };
      row.append(ok);
    }
  }
  window.studioWatchAt=(task,at)=>watch(task,false,at);
  async function watch(t,diff,at=0){
    if(!t?.output)return toast('这条视频暂无可播放文件');
    const id=++watchId;
    pauseOriginalPlayers();
    const current=[...lastJob?.result?.tasks||[],...lastJob?.result?.previews||[]];
    const recent=current.find(item=>item.id===t.id);
    if(recent&&recent.id!==selectedBatchTaskId)showBatchItem(recent);
    $('watchTitle').textContent=(versionOf(t)?'视频 '+versionOf(t)+' · ':'')+grade(t)+' · '+fmt(t.duration);
    const ranges=$('watchRanges');
    ranges.replaceChildren();
    const hint=showVideoInfo($('watchInfo'),t,recent?current.filter(item=>grade(item)==='合格'):[]);
    if(window.jingceUI?.enabled)window.jcResults.preview($('watchInfo'),t);
    player.onerror=()=>{hint.textContent='无法播放，请刷新确认文件是否可用。'};
    trackPreview(player,t);
    player.src=media(t.output);
    window.jcFiles?.preview(player,t);
    if(!watchDialog.open)watchDialog.showModal();
    watchDialog.scrollTop=0;
    const active=()=>id===watchId&&watchDialog.open;
    const playAt=seconds=>{
      if(!active())return;
      player.currentTime=Math.max(0,seconds);
      player.play().catch(()=>{if(active())player.focus()});
    };
    if(!diff)return playAt(at);
    try{
      if(!t.manifest)throw Error('此历史输出未保存逐镜记录');
      const info=await api(media(t.manifest));
      if(!active())return;
      if(!info.timeline)throw Error('此历史输出没有时间线');
      const items=info.timeline.filter(x=>x.sourceId);
      if(!items.length)ranges.textContent='这条检查版保留了全部原画';
      for(const x of items){
        const btn=document.createElement('button');
        btn.textContent=storyTime(x.start)+' – '+storyTime(x.end)+'　'+(x.evidence?.action||x.source)+' · '+(x.evidence?.result||'点击查看');
        btn.onclick=()=>playAt(x.start-.2);
        ranges.append(btn);
      }
      if(info.pairChecks?.length){
        const note=document.createElement('p');
        note.textContent=info.pairChecks.map(d=>'与成片 '+d.left+' 相差 '+fmt(d.seconds)+'，涉及 '+d.actions+' 个动作，错开 '+d.shifted+' 个选区').join(' · ');
        ranges.prepend(note);
      }
      ranges.querySelector('button')?.click();
    }catch(e){if(active())ranges.textContent=e.message}
  }
  function showRows(el,items,history=false){
    const simple=window.jingceUI?.enabled;
    const expanded=simple?new Set([...el.querySelectorAll('.jc-item[open]')].map(d=>d.parentNode.dataset.taskId)):null;
    el.replaceChildren();
    if(!items.length){el.innerHTML='<p>'+(history?'没有符合条件的成片':'正在准备成片，完成后可逐条预览和下载。')+'</p>';return}
    const grouped=new Map(),numbers=new Map(),sizes=new Map();
    if(history)for(let i=library.length-1;i>=0;i--){
      const row=library[i],group=row.batchId;
      if(!row.batchId)continue;
      sizes.set(group,(sizes.get(group)||0)+1);
      numbers.set(row.id,sizes.get(group));
    }
    if(history)for(const task of items){
      if(!task.batchId||grade(task)!=='合格')continue;
      if(!grouped.has(task.batchId))grouped.set(task.batchId,[]);
      grouped.get(task.batchId).push(task);
    }
    items.forEach((t,i)=>{
      const row=document.createElement('div'),tag=grade(t);
      const number=history?(versionOf(t)??(sizes.get(t.batchId)>1?numbers.get(t.id):null)):null;
      row.className='studio-row';
      row.dataset.taskId=t.id;
      const label=history?t.benchmarkName||t.output.split(/[\\/]/).pop():(tag==='检查版'?'检查版 ':'成片 ')+(versionOf(t)??i+1);
      row.innerHTML='<strong>'+(number?(tag==='合格'?'成片 ':'版本 ')+number+' · ':'')+esc(label)+'<small>'+ (t.replacementCoverage?.targetPercent?(t.replacementCoverage.basis==='replaceable'?'占可替换画面 '+Number(t.replacementCoverage.actualOfReplaceablePercent)+'% · 目标 ':'整片目标 ')+Number(t.replacementCoverage.targetPercent)+'% · ':'')+(history?esc(new Date(t.createdAt).toLocaleString())+' · ':'')+fmt(t.duration)+
        (pct(t)!=null?' · 整片实际替换 '+esc(pct(t))+'%':'')+(t.replacementCoverage?.missingSeconds>0?' · 还差 '+fmt(t.replacementCoverage.missingSeconds):'')+
        '</small></strong><span class="'+(tag==='合格'?'pass':'')+'">'+tag+'</span>'+
        '<div class="studio-links"><button>▶ 预览</button><a></a><button>查看差异</button><button>文件夹</button></div>';
      const [preview,diff,folder]=row.querySelectorAll('button');
      const c=t.replacementCoverage;
      if(c?.repeatPolicy){
        row.querySelector('strong small').textContent=[history&&new Date(t.createdAt).toLocaleString(),fmt(t.duration),
          window.jcFramework.actual(c),window.jcFramework.limits(c.repeatPolicy),
          c.missingSeconds>0&&'还差 '+fmt(c.missingSeconds)].filter(Boolean).join(' · ');
      }
      setVideoExport(row.querySelector('.studio-links a'),t,simple&&!history);
      preview.onclick=()=>watch(t,false);
      diff.onclick=()=>watch(t,true);
      if(t.localMode)diff.remove();
      folder.onclick=()=>post('/api/outputs/open',{id:t.id}).catch(e=>toast(e.message));
      const set=grouped.get(t.batchId);
      if(set?.length>1&&set[0]===t){
        const link=document.createElement('a');
        setExport(link,set.slice().reverse(),'确认导出 '+set.length+' 条合格成片');
        row.querySelector('.studio-links').append(link);
      }
      window.jingceUI?.editButton(row,t);
      if(!t.localMode)quality(row,t);
      if(t.phSummary&&(!simple||history||!lastJob?.result?.stats?.pipeline||!lastJob.result.stats.phSearch))row.insertAdjacentHTML('beforeend',phDetails(t.phSummary,null,t.replacementCoverage?.passedSeconds));
      if(simple){
        window.jcResults.row(row,t,tag,versionOf(t)??i+1,history,at=>watch(t,false,at-1));
        window.jcFiles?.row(row,t,()=>watch(t,false));
        if(expanded.has(t.id))row.querySelector('.jc-item').open=true;
      }
      el.append(row);
    });
  }
  let library=[],vaultBatch='',readId=0,reading=false,vaultSnapshot,downloadJob;
  const refresh=$('vaultRefresh'),clearBatch=$('vaultClearBatch'),vault=$('vault'),vaultRows=$('vaultRows');
  const day=t=>{const d=new Date(t);return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')};
  function filter(){
    const text=$('vaultFind').value.trim().toLowerCase(),date=$('vaultDay').value,status=$('vaultType').value;
    clearBatch.hidden=!vaultBatch;
    const expanded=new Set([...vaultRows.querySelectorAll('details[open]')].map(d=>d.parentNode.dataset.taskId));
    const matches=library.filter(t=>(!vaultBatch||t.batchId===vaultBatch)&&(!text||(t.benchmarkName||t.output).toLowerCase().includes(text))&&
      (!date||day(t.createdAt)===date)&&(!status||grade(t)===status));
    showRows(vaultRows,matches,true);
    window.jcFiles?.batch('vaultRefresh',matches,undefined,lastJob);
    if(expanded.size)for(const d of vaultRows.querySelectorAll('details'))if(expanded.has(d.parentNode.dataset.taskId))d.open=true;
  }
  for(const id of ['vaultFind','vaultDay','vaultType'])$(id).oninput=filter;
  clearBatch.onclick=()=>{
    vaultBatch='';
    const url=new URL(location.href);
    url.searchParams.delete('batch');
    window.history.replaceState(window.history.state,'',url);
    filter();
  };
  function displayDecisions(rows){
    const panel=$('decisionVault'),box=$('decisionItems');
    panel.hidden=!rows.length;
    const remaining=rows.filter(r=>r.state==='provisional').length;
    panel.querySelector('summary').textContent='待核对库 · '+remaining+' 段待核对 · '+(rows.length-remaining)+' 段已处理';
    box.replaceChildren();
    for(const r of rows){
      const t=library.find(t=>t.id===r.taskId);
      if(!t)continue;
      const item=document.createElement('article'),pending=r.state==='provisional';
      const label=pending?'暂按通过 · 待核对':r.state==='confirmed'?'人工已确认':'已撤回复用';
      item.innerHTML='<strong>'+esc(r.title)+' · '+esc(storyTime(r.start/30))+' – '+esc(storyTime(r.end/30))+
        ' · '+label+'</strong><p>'+esc(t.benchmarkName||r.source)+'</p><p>原审核意见　'+esc(r.reason)+'</p><div class="studio-links"></div>';
      const actions=item.querySelector('.studio-links');
      const add=(label,action)=>{
        const b=document.createElement('button');b.type='button';b.className='ghost';b.textContent=label;b.onclick=action;actions.append(b);
      };
      const used=library.filter(o=>o.reviewedExceptions?.some(e=>e.id===r.id));
      if(used.length){
        const summary=document.createElement('p');
        summary.textContent='另有 '+used.filter(o=>grade(o)==='合格').length+' 条合格成片复用了此段，其他预览 '+used.filter(o=>grade(o)!=='合格').length+' 条';
        item.insertBefore(summary,actions);
      }
      add('▶ 看前后衔接',()=>watch(t,false,r.start/30-2));
      if(pending){
        const choose=async state=>{
          const tip=state==='confirmed'?'确认这段画面并结束待核对？':'撤回这段画面的临时许可？后续不再按此许可复用，已有文件保留。';
          if(!confirm(tip))return;
          try{
            await post('/api/cut-decisions',{id:r.id,state});
            await readLibrary();schedule();
          }catch(e){toast(e.message)}
        };
        add('确认通过',()=>choose('confirmed'));add('撤回复用',()=>choose('revoked'));
      }
      box.append(item);
    }
  }
  async function readLibrary(auto=false){
    const id=++readId;
    reading=true;
    try{
      const [{items},decisions]=await Promise.all([api('/api/outputs',{cache:'no-store'}),
        api('/api/cut-decisions',{cache:'no-store'}).catch(()=>null)]);
      if(id!==readId||!vault.open)return;
      const snapshot=JSON.stringify([items,decisions]);
      if(auto&&vaultSnapshot===snapshot){refresh.textContent='刷新';return}
      if(auto&&($('watchOutput').open||vaultRows.querySelector('details[open],.approve-first:disabled')||vaultRows.contains(document.activeElement))){
        refresh.textContent='有更新 · 点击刷新';
        return;
      }
      library=items;
      if(decisions)displayDecisions(decisions.items);
      else{
        $('decisionVault').hidden=false;
        $('decisionVault').querySelector('summary').textContent='待核对库读取失败，请刷新';
        $('decisionItems').replaceChildren();
      }
      vaultSnapshot=snapshot;
      refresh.textContent='刷新';
      filter();
      if(downloadJob){
        const requested=downloadJob;
        downloadJob=null;
        try{
          const {job}=await api('/api/job?id='+encodeURIComponent(requested));
          if(id!==readId||!vault.open)return;
          window.jcFiles.openRun(items,job);
        }catch(e){
          if(vault.open)window.alert('这批视频暂时无法打开，请在成片库重新选择。'+e.message);
        }
      }
    }catch(e){
      if(id!==readId||!vault.open)return;
      refresh.textContent='重试刷新';
      if(vaultSnapshot===undefined)vaultRows.textContent=e.message;
    }finally{if(id===readId)reading=false}
  }
  refresh.onclick=()=>readLibrary();
  setInterval(()=>{
    if(vault.open&&!reading&&!document.hidden)return readLibrary(true);
  },8000);
  $('openLibrary').onclick=()=>{
    $('vaultProduct').textContent=currentProductName;
    library=[];
    vaultSnapshot=undefined;
    clearBatch.hidden=!vaultBatch;
    window.jcFiles?.batch('vaultRefresh',[]);
    vaultRows.textContent='读取成片中…';vault.showModal();vault.scrollTop=0;
    return readLibrary();
  };
  $('closeVault').onclick=()=>$('vault').close();
  $('feedClips').onclick=()=>$('newFinished').click();
  let key='';
  window.studioResult=job=>{
    const r=job.result||{},running=['queued','running'].includes(job.status);
    lastJob=job;
    window.jingceUI?.progress(job,running);
    displayPipeline(job);
    const progress=$('batchProgress');
    progress.hidden=!running;
    const active=running&&r.stats?.activeRound;
    progress.max=active?.total||100;
    progress.value=active?.total?active.done:job.progress||0;
    progress.setAttribute('aria-label',active?'本轮已复核候选数':'本批任务进度');
    const items=[...r.tasks||[],...r.previews||[]];
    if(running&&!r.stats)$('capacity').textContent=job.progress>=58?'正在渲染和核对画面，成片验收后显示实际比例':'正在核对原片、锁定区间和素材';
    if(running&&r.stats?.totalFrames&&r.stats.verifiedFrames!=null){
      const s=r.stats,ready=(s.verifiedFrames/30).toFixed(2);
      const gap=s.missingSeconds>0?' · 离下限差 '+s.missingSeconds.toFixed(2)+' 秒':' · 待成片复审';
      $('capacity').textContent='动作复核可组合 '+ready+' 秒'+gap+' · 通过 '+s.passed+' 个候选'+
        (s.lastGainSeconds>0?' · 上轮增加 '+s.lastGainSeconds.toFixed(2)+' 秒':'');
    }
    const version=[job.id,job.status,...items.map(t=>t.id+grade(t)+(t.humanConfirmedAt||'')+(versionOf(t)||'')+(t.comparisonFile||'')+
      (t.overLimits?.join('|')||'')+
      (t.replacementCoverage?.maxPairRepeatPercent??''))].join('/');
    if(key===version)return;
    window.studioResume=null;
    if(window.jingceUI?.enabled){
      $('jcFollow').replaceChildren();
      $('jcResume').replaceChildren();
    }
    key=version;
    if(job.localMode)items.sort((a,b)=>Number(!!a.overLimits?.length)-Number(!!b.overLimits?.length));
    else if(items.some(t=>t.replacementCoverage?.repeatPolicy))items.sort((a,b)=>Number(grade(b)==='合格')-Number(grade(a)==='合格'));
    const expanded=$('jcOverLimit')?.open&&$('jcOverLimit').dataset.job===job.id;
    showRows($('batchRows'),items);
    if(job.localMode)window.jcResults?.group(job,items,expanded);
    const batch=(r.tasks||[]).filter(t=>grade(t)==='合格');
    const zip=$('zipBatch');
    zip.hidden=window.jingceUI?.enabled||!batch.length;
    window.jcFiles?.batch('feedClips',items,r.requestedCount);
    setExport(zip,batch,'批量导出');
    if(job.localMode){
      $('batchStages').replaceChildren();
      $('aiSummary').textContent=[window.jcFramework.timing(r.stats),Number.isInteger(r.stats?.aiRequests)?'自动模型请求 '+r.stats.aiRequests+' 次':'',r.stats?.stopReason].filter(Boolean).join(' · ');
      if(!running&&r.stats?.missing){
        const resume=document.createElement('button');
        resume.className='ghost';resume.textContent='补齐剩余 '+r.stats.missing+' 条';
        resume.onclick=async()=>{
          resume.disabled=true;
          try{watchJob((await post('/api/production/resume',{jobId:job.id})).job)}
          catch(e){toast(e.message)}finally{resume.disabled=false}
        };
        $('jcResume').append(resume);
      }
      if(!running)schedule();
      return;
    }
    const incomplete=!job.resumeDisabled&&!job.legacy&&job.recipe?.engine===9&&!items.some(t=>grade(t)==='待确认')&&batch.length<r.requestedCount;
    if(!running){
      if(!items.length)$('batchRows').textContent=window.jingceUI?.enabled?'暂无视频，请展开生成过程查看原因。':job.error||'当前没有可交付的画面，请查看缺口。';
      if(incomplete&&job.status==='completed'){
        const p=document.createElement('p');
        p.textContent=r.stats?.pipeline?.paused?'解决暂停原因后，可从已完成的版本继续。':(r.firstOnly?'首条通过复审并确认后，才会生成其余版本。':'还缺 '+(r.requestedCount-batch.length)+' 条。')+
          (expandsScope(job.recipe)?'上批使用了来源筛选。点击「继续本批」后使用当前产品全库。':'补充新素材入库后自动续做。')+
          '检查版不计入合格数量。 ';
        const resume=document.createElement('button');resume.className='ghost';resume.textContent='继续本批';
        let fill;
        const submitResume=async missingOnly=>{
          if(renderJobActive||renderSubmitting||lastJob?.id!==job.id)return;
          const button=missingOnly?fill:resume,label=button.textContent;
          renderSubmitting=true;
          updateRenderButtons();
          resume.disabled=true;
          if(fill)fill.disabled=true;
          button.textContent='正在提交…';
          if(window.jingceUI?.enabled)window.jcResults.status('正在核对上批设置和已有视频…','busy');
          try{
            const request=missingOnly?{jobId:job.id,missingOnly:true}:{jobId:job.id};
            watchJob((await post('/api/production/resume',request)).job);
          }catch(e){
            if(window.jingceUI?.enabled)window.jcResults.status(e.message,'check');
            toast(e.message);
          }finally{
            renderSubmitting=false;
            updateRenderButtons();
            button.textContent=label;
            resume.disabled=false;
            if(fill)fill.disabled=false;
          }
        };
        resume.onclick=()=>submitResume(false);
        window.studioResume=()=>resume.click();
        if(window.jingceUI?.enabled){
          $('jcFollow').append(p);
          const missing=Array.from({length:r.requestedCount},(_,i)=>i+1).filter(n=>!items.some(t=>versionOf(t)===n));
          if(!r.stats?.repeatPolicy&&!job.recipe.repeatPolicy&&job.recipe.previewPolicy==='joint'&&items.length&&missing.length&&missing.length+items.length===r.requestedCount&&
             items.every(t=>['检查版','合格'].includes(grade(t)))){
            fill=document.createElement('button');
            fill.textContent=missing.length===1?'只补第 '+missing[0]+' 条':'补齐剩余 '+missing.length+' 条';
            fill.title='保留已有视频，仅生成缺少的版本。使用豆包复审，不新增付费去字幕';
            fill.onclick=()=>submitResume(true);
            if(/整片合成已达上限/.test(r.stats?.pipeline?.paused))
              p.textContent='前面的版本和返工用完了本批 '+r.stats.pipeline.limit+' 次合成机会。补齐只做缺少的视频，保留现有文件。';
            if(window.jcResults.preferQualified(items,grade)){
              resume.textContent='继续生成合格成片';
              resume.title='按上批设置保留合格成片，重新编排未合格版本。检查版文件仍保留在成片库。豆包按调用计费';
              resume.className='primary';
              p.textContent='还差 '+(r.requestedCount-batch.length)+' 条合格成片。继续生成时保留已合格的版本，未采用的检查版不占名额。';
              fill.textContent='保留检查版，只补 '+missing.length+' 个空位';
              fill.className='ghost';
              $('jcFollow').append(fill);
              $('jcResume').append(resume);
            }else{
              resume.textContent='重新生成所有未合格版本';
              $('jcFollow').append(resume);
              $('jcResume').append(fill);
              window.studioResume=()=>fill.click();
            }
          }else $('jcResume').append(resume);
        }else{
          $('batchRows').append(p);
          p.append(resume);
        }
        appendResumeEstimate(job,p);
      }
      schedule();
    }
    showSupply(incomplete||!r.tasks?.length?r.supply:[]);
    const creators=r.stats?.creatorSegments;
    if(window.jingceUI?.enabled&&creators){
      const log=document.createElement('details');
      log.innerHTML='<summary>同类整段替换 · 找到 '+creators.found+' 段 · 通过匹配 '+creators.approved+' 个素材</summary>';
      if(creators.marksUnavailable)log.append('未读到画面标识，已改用镜头和口播信息判断。');
      for(const x of creators.checks){
        const p=document.createElement('p');
        p.textContent=storyTime(x.start)+'–'+storyTime(x.end)+' · '+(x.sourceRejected?'原片保留 · ':'')+x.reason;
        log.append(p);
        if(x.candidates?.length){
          const details=document.createElement('details'),label=document.createElement('summary');
          label.textContent=(x.creatorKind==='oneTake'?'一镜到底':x.creatorKind==='speaker'?'独立口播':'整段素材')+' · 匹配通过 '+x.approved+'/'+x.candidates.length+' · 查看依据';
          details.append(label);
          for(const c of x.candidates){
            const line=document.createElement('p');
            line.textContent=c.name+' · '+(c.passed?'可参与编排':'未采用')+' · '+c.score+' 分 · '+c.reason;
            details.append(line);
          }
          log.append(details);
        }
      }
      $('jcFollow').append(log);
    }
    const m=r.stats?.ai;
    const stages={creatorSource:'人物段边界识别',creatorMatch:'整段画面与原声匹配',takeComparison:'相似画面复核',splice:'切点预审',boundary:'独立对比核验',story:'原片连续段识别',continuity:'成片切点复审',sequence:'全片顺序复审',intent:'卖点提取',locate:'定位动作',intake:'成片拆解',action:'动作复核',dense:'加密抽帧',repair:'去字幕复核'};
    const breakdown=Object.entries(m?.byStage||{}).map(([stage,n])=>esc(stages[stage]||stage)+' '+Number(n)+' 次').join(' · ');
    const stage=m?.byStage||{};
    const added=(r.tasks||[]).slice(r.stats?.resumed||0).filter(t=>grade(t)==='合格').length;
    const effect='沿用 '+(r.stats?.resumed||0)+' 条 · 新增合格 '+added+' 条 · 检查版 '+(r.previews||[]).filter(t=>t.diagnosticPreview).length+' 条';
    const work='本批请求 · 找动作及定位 '+((stage.action||0)+(stage.locate||0)+(stage.dense||0))+' 次 · 切点预审 '+(stage.splice||0)+' 次 · 成片局部复审 '+(stage.continuity||0)+' 次 · 全片顺序复审 '+(stage.sequence||0)+' 次（不含缓存）';
    $('aiSummary').innerHTML=!m?'':'<details><summary>AI 复核与效率 · '+esc(effect)+'</summary><p>'+esc(work)+'</p><p>'+breakdown+'</p><p>方舟请求 '+m.requests+' 次 · 成功 '+m.ok+' 次 · 异常 '+m.errors+
      ' 次 · 复用审核 '+((r.stats.requests?.cacheHits||0)+(r.stats.cache?.reviewHits||0))+' 次</p><p>复核通过 '+
      r.stats.passed+' 个候选（含缓存） · 退回 '+r.stats.rejected+' 个 · 新增可覆盖 '+fmt(r.stats.newCoverageSeconds)+
      ' · 新入库素材实际换入 '+fmt(m.adoptedSeconds)+'（本批新增成片合计）</p><p>批次用时 '+fmt(m.elapsedMs/1000)+
      ' · AI 请求累计耗时 '+fmt(m.networkMs/1000)+' · 渲染及校验 '+fmt(r.stats.renderMs/1000)+'</p>'+
      (r.stats.pipeline?'<p>短试剪预审 '+r.stats.pipeline.prechecks+' 个区间 · 缓存命中 '+r.stats.pipeline.precheckHits+' 个 · 完整合成 '+r.stats.pipeline.fullAttempts+' 次 · 片段编码复用 '+r.stats.pipeline.cachePercent+'%</p>':'')+
      (r.stats.timing?'<p>'+esc(window.jcFramework?.timing(r.stats)||'')+'</p>':'')+
      (r.stats.search?'<p>共 '+r.stats.search.withChoices+' 个区间有候选，'+r.stats.search.approvedWindows+' 个通过动作复核 · 剩余 '+r.stats.search.unreviewed+' 个候选未复核</p>':'')+
      priorityDetails(r.stats.director)+
      (r.stats.stopReason?'<p>'+esc(r.stats.stopReason)+'</p>':'')+'</details>';
    if(!m&&r.stats?.timing)$('aiSummary').textContent=window.jcFramework?.timing(r.stats)||'';
  };
  function priorityDetails(d){
    if(!d)return '';
    const waves=(d.waves||[]).map(w=>'第 '+Number(w.round)+' 轮优先复核 '+Number(w.checked)+
      ' 个 · 可组合时长变化 '+(w.gainFrames/30).toFixed(2)+' 秒');
    return '<p>'+esc(d.recovery)+' · 标签与描述冲突 '+Number(d.conflicts||0)+' 个 · 审核矛盾 '+Number(d.disputes?.length||0)+
      ' 处</p>'+waves.map(w=>'<p>'+w+'</p>').join('')+
      '<p>GPT 辅助复核'+(d.advisory?.enabled?' · 请求 '+Number(d.advisory.requests)+' 次 · 失败 '+Number(d.advisory.errors)+' 次':'已关闭')+'</p>';
  }
  // Pick up an automatic continuation even when the import was started in another tab.
  setInterval(async()=>{
    if(!lastJob?.recipe||lastJob.benchmarkId!==data.benchmark?.id||renderJobActive||renderSubmitting||lastJob.status!=='completed'||lastJob.result.tasks.length>=lastJob.result.requestedCount||document.hidden)return;
    try{
      const j=(await api('/api/jobs')).jobs.find(j=>j.continuedFrom===lastJob.id);
      if(j)watchJob(j);
    }catch{}
  },6000);
})();
