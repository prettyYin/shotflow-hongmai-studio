(() => {
  const count=$('variantCount');
  count.max=500;
  $('generatePlan').textContent='自动匹配候选片段';
  $('runPreflight').textContent='检查当前组合';
  document.querySelector('#runPreflight').closest('.card').querySelector('h2').textContent='成片检查';
  const voice=$('voiceMode');
  const panel=$('generatePlan').closest('.script');
  panel.querySelector('h2').textContent='素材替换与输出';
  panel.querySelector('.card-head small').textContent='第二步 · 素材组合';
  panel.querySelector('.card-head p').textContent='先保留原声、原字幕和原节奏，再替换可替换的画面。';
  const modeBox=document.createElement('div');
  modeBox.innerHTML='<label>制作模式<select id="productionMode"><option value="original">原版换画面（保留原声、原字幕与节奏）</option><option value="rewrite">改稿裂变（可重新配音）</option></select></label><small id="originalSubtitleHint">替换处逐句沿用原时间、位置和强调词，使用统一字形与轻描边。原片字幕信息核不准时保留原画。</small><label id="replacementTargetSetting">可替换画面目标比例（%）<input id="replacementTarget" type="number" min="20" max="100" step="1" required><span id="replacementSeconds" aria-live="polite"></span><small id="replacementTargetHint"></small></label>';
  panel.querySelector('.card-head').after(modeBox);
  const mode=$('productionMode'),modeKey='shotflow-production-mode:'+currentWorkspaceId;
  const thresholdKey='shotflow-minimum-replacement:'+currentWorkspaceId;
  const target=$('replacementTarget'), targetHint=$('replacementTargetHint');
  const remembered=Number(localStorage.getItem(thresholdKey));
  target.value=Number.isInteger(remembered)&&remembered>=20&&remembered<=100?remembered:35;
  function updateTarget(){
    targetHint.textContent=target.checkValidity()
      ? '按可替换画面时长计算'
      : '请输入 20 到 100 之间的整数';
  }
  target.oninput=()=>{updateTarget();invalidate(true)};
  target.onchange=()=>{
    if(target.checkValidity())localStorage.setItem(thresholdKey,target.value);
  };
  updateTarget();
  mode.value=localStorage.getItem(modeKey)==='rewrite'?'rewrite':'original';
  const auth=document.createElement('label');
  auth.className='check';
  auth.innerHTML='<input type="checkbox" id="trialVoiceAuthorized">我已取得此参考声音的克隆和使用授权';
  voice.closest('.two').after(auth);
  const product=$('libraryProduct').closest('label');
  product.classList.add('production-product');
  const strategy=document.createElement('label');
  strategy.innerHTML='生成模式<select id="matchingStrategy"><option value="adaptive">AI 智能编排</option><option value="strict">严格逐镜</option></select>';
  const strategyKey='shotflow-strategy:'+currentWorkspaceId;
  const scope=document.createElement('label');
  scope.innerHTML='素材范围<select id="materialScope" disabled title="自动使用当前产品目录中全部已启用素材，入库后不限来源和标签"><option value="all">当前产品全库</option></select>';
  $('primarySettings').append(product,scope,$('replacementTargetSetting'),count.closest('label'),strategy);
  const select=$('matchingStrategy');
  select.value=localStorage.getItem(strategyKey)==='strict'?'strict':'adaptive';
  select.onchange=()=>{localStorage.setItem(strategyKey,select.value);invalidate(true);syncVoice()};
  
  const planDescription=document.querySelector('.timeline-card .card-head p');
  const timeline=$('timeline');
  const shotDetails=document.createElement('details');
  shotDetails.innerHTML='<summary>查看或调整逐镜画面</summary>';
  timeline.before(shotDetails);
  shotDetails.append(timeline);
  const syncVoice=()=>{
    const original=mode.value==='original';
    scope.hidden=!original||window.jingceUI?.enabled;
    strategy.style.display=original?'':'none';
    product.style.gridColumn=original?'auto':'1/-1';
    strategy.style.gridColumn='1/-1';
    $('originalSubtitleHint').textContent=select.value==='adaptive'?'同一卖点内可合并、拆分或局部替换画面。口播、总时长及锁定画面保持不变。':'逐镜复核原分镜与候选，沿用原画面节奏。';
    auth.style.display=!original&&voice.value==='clone'?'':'none';
    for(const id of ['voiceMode','coverOriginal','scriptText','productGlossary'])$(id).closest('label').style.display=original?'none':'';
    $('differencePolicy').hidden=!original||!!window.jcFramework?.enabled();
    $('originalSubtitleHint').style.display=original?'':'none';
    $('replacementTargetSetting').style.display=original?'':'none';
    if($('chatCutCandidates'))$('chatCutCandidates').hidden=!original;
    $('generatePlan').textContent=original?'按原片节奏匹配画面':'按改稿匹配素材';
    planDescription.textContent=original?'自动选择合适画面。锁定或找不到合适替换的镜头沿用原画。':'核对素材和新口播，字幕按各段配音时长呈现。';
    shotDetails.open=!original;
  };
  window.syncTrialVoice=syncVoice;
  voice.addEventListener('change',syncVoice);
  window.validateProductionMode=()=>{
    const benchmarkId=data.benchmark?.id;
    if(!data.modePlans||data.modePlans.benchmarkId!==benchmarkId)data.modePlans={benchmarkId};
    const previousMode=data.variants[0]&&(data.variants[0].productionMode||'rewrite');
    let changed=false;
    if(previousMode&&previousMode!==mode.value){
      data.modePlans[previousMode]={variants:data.variants,candidatesByScene:data.candidatesByScene,candidateTotals:data.candidateTotals};
      data.variants=[];data.plan=[];data.candidatesByScene=undefined;data.candidateTotals=undefined;data.activeVariant=0;
      changed=true;
    }
    if(!data.variants.length&&data.modePlans[mode.value]){
      Object.assign(data,data.modePlans[mode.value]);
      delete data.modePlans[mode.value];
      data.plan=data.variants[0]?.plan||[];
      data.activeVariant=0;
      changed=true;
    }
    if(changed){renderVariants();renderTimeline();invalidate(true);}
  };
  mode.onchange=()=>{localStorage.setItem(modeKey,mode.value);syncVoice();window.validateProductionMode();renderStory();};
  syncVoice();
  const summary=document.createElement('div');
  summary.className='trial-checks';
  shotDetails.before(summary);
  const log=document.createElement('details');
  log.className='production-check-log';
  const logTitle=document.createElement('summary');
  logTitle.textContent='查看批次复核记录';
  const results=document.createElement('div');
  results.className='trial-checks';
  log.append(logTitle,results);
  shotDetails.after(log);

  window.mountTrialRanges=()=>{
    for(const card of $('assetGrid').querySelectorAll('[data-asset]')){
      const asset=data.assets.find(item=>item.id===card.dataset.asset);
      const details=document.createElement('details');
      details.className='trial-range-editor';
      details.innerHTML=`<summary>可剪片段${asset.segments?.length?' · '+asset.segments.length:''}</summary>
        <textarea rows="2" aria-label="可剪片段" placeholder="每行一个片段，例如：11-17 搅拌软膜"></textarea><button class="ghost" type="button">保存片段</button>`;
      const input=details.querySelector('textarea');
      input.value=(asset.segments||[]).map(s=>`${s.start}-${s.end} ${s.description}`).join('\n');
      // This editor saves its own changes instead of triggering the asset-wide inputs.
      details.querySelector('button').onclick=async()=>{
        try{
          const {asset:saved}=await post('/api/library/update',{id:asset.id,segmentText:input.value});
          data.assets[data.assets.findIndex(item=>item.id===saved.id)]=saved;
          invalidate(true);
          details.querySelector('summary').textContent='可剪片段 · '+(saved.segments?.length||0);
          toast('已保存片段，请重新匹配');
        }catch(error){toast(error.message)}
      };
      card.querySelector('.asset-info').append(details);
    }
  };

  function fitText(candidate) {
    if(candidate.fit?.kind==='missing')return '缺 '+fmt(candidate.fit.shortfall);
    if(candidate.fit?.kind==='slow')return '轻微减速';
    return candidate.eligible?'可裁剪':'内容待确认';
  }
  window.mountTrialCandidates=()=>{
    const counts={blocked:0,pending:0,ready:0};
    const original=mode.value==='original';
    const rows=$('timeline').querySelectorAll('article.shot');
    rows.forEach(row=>{
      const i=Number(row.dataset.planIndex);
      const shot=data.plan[i];
      if(original&&shot.keepOriginal&&shot.locked)return;
      if(original&&shot.sourceRange){
        row.querySelector('.shot-time span').textContent=`${storyTime(shot.sourceRange.start)}–${storyTime(shot.sourceRange.end)}`;
        row.querySelector('.shot-time small').textContent='原片时间';
        const pick=row.querySelector('[data-pick]');
        pick.options[0].textContent='保留原片画面';
        if(shot.keepOriginal){
          row.classList.remove('needs-review');
          row.querySelector('.shot-choice>small').style.display='none';
          row.querySelector('.shot-actions').replaceChildren();
        }
        if(!shot.keepOriginal){
          row.querySelector('[data-lock]').textContent=shot.locked?'取消固定替代素材':'固定替代素材';
          const keep=document.createElement('button');
          keep.type='button';keep.textContent='本组用原画';
          keep.onclick=()=>{
            Object.assign(shot,{assetId:'',keepOriginal:true,sourceStart:0,sourceEnd:undefined,locked:false,
              needsReview:false,matchConfirmed:true,matchReason:'本组保留原片画面'});
            commitPlan();renderVariants();renderTimeline();
          };
          row.querySelector('.shot-actions').append(keep);
        }
      }
      const resolved=planAsset(shot.assetId);
      const asset=resolved?.enabled?resolved:null;
      const available=asset?(shot.sourceEnd??asset.usableEnd??asset.duration)-shot.sourceStart:0;
      const blocked=!shot.keepOriginal&&(!asset || available<=.1 || (shot.strictTiming&&shot.duration>available*(original?1:1.1)+.001));
      const status=blocked?'已拦截':shot.needsReview&&!shot.matchConfirmed?'待确认':'就绪';
      if(!shot.keepOriginal)counts[blocked?'blocked':status==='待确认'?'pending':'ready']++;
      row.querySelector('.reason').insertAdjacentHTML('afterend',`<small class="trial-duration">
        ${status} · 目标 ${fmt(shot.duration)}${asset?' · 可用 '+fmt(available):''}${blocked&&asset?' · 缺 '+fmt(shot.duration-available):''}</small>`);
      const candidates=(data.candidatesByScene?.[shot.sceneId]||shot.candidates||[])
        .filter(c=>c.sourceEnd!=null && data.assets.some(a=>a.id===c.id&&a.enabled))
        .sort((a,b)=>Number(isEligible(b))-Number(isEligible(a)));
      function isEligible(c){return window.ShotflowPlanPreview.eligible(c,original)}
      if(!candidates.length)return;
      const details=document.createElement('details');
      details.className='trial-candidates';
      const {limit}=window.ShotflowPlanPreview;
      const total=candidates.length===data.candidatesByScene?.[shot.sceneId]?.length?data.candidateTotals?.[shot.sceneId]:null;
      details.innerHTML=`<summary>候选片段（${total??candidates.filter(isEligible).length} 个可选，展示前 ${Math.min(limit,candidates.length)} 项）</summary>`+
        candidates.slice(0,limit).map((c,n)=>{
          const source=data.assets.find(a=>a.id===c.id);
          const eligible=isEligible(c);
          return `<div class="trial-candidate"><div><b>${esc(source.name)}</b><small>${storyTime(c.sourceStart)}–${storyTime(c.sourceEnd)} · ${original&&c.fit?.kind==='slow'?'不足原片时长':fitText(c)}${c.indexed?'':' · 素材范围'}</small><small>${esc(c.reasons.join(' · ')||'无明确内容匹配')}</small></div><button class="ghost" type="button" data-candidate-preview="${n}">预览</button>${eligible?`<button class="ghost" type="button" data-candidate-pick="${n}">使用</button>`:''}</div>`;
        }).join('');
      row.querySelector('.shot-choice').append(details);
      details.querySelectorAll('[data-candidate-preview]').forEach(button=>button.onclick=()=>{
        const c=candidates[+button.dataset.candidatePreview], asset=data.assets.find(a=>a.id===c.id);
        window.open(media(asset.path)+'#t='+c.sourceStart+','+c.sourceEnd,'_blank','noopener');
      });
      details.querySelectorAll('[data-candidate-pick]').forEach(button=>button.onclick=()=>{
        const c=candidates[+button.dataset.candidatePick];
        Object.assign(shot,{assetId:c.id,keepOriginal:false,sourceStart:c.sourceStart,sourceEnd:c.sourceEnd,fit:c.fit,
          matchReason:c.reasons.join(' · '),needsReview:!original,matchConfirmed:original,locked:false});
        commitPlan();
        renderVariants();
        renderTimeline();
      });
    });
    const automatic=original&&data.variants[data.activeVariant]?.autoMatched;
    const replaced=data.plan.filter(shot=>!shot.keepOriginal&&shotReady(shot)).length;
    summary.textContent=data.plan.length?(automatic?`方案预计替换 ${replaced} 镜 · 计划保留原画 ${data.plan.length-replaced} 镜`:original?'生成时将按最新锁定与素材重新自动匹配。':
      `当前组合 · ${counts.ready} 镜就绪 · ${counts.pending} 镜待确认 · ${counts.blocked} 镜已拦截`):'';
  };
  window.showTrialChecks=result=>{
    const grouped=new Map();
    for(const failure of result?.failures||[]){
      const key=failure.coverage?.pictureSignature||failure;
      if(!grouped.has(key))grouped.set(key,{failure,count:0});
      grouped.get(key).count++;
    }
    const checks=[...[...grouped.values()].flatMap(({failure:f,count})=>[
        `${count>1?`${count} 组复核后使用相同画面`:f.name||'组合未通过'} · ${f.message}`,
        ...(f.coverage?.reasons?.length?[f.coverage.reasons.map(([reason,seconds])=>`${reason} ${seconds.toFixed(1)} 秒`).join(' · ')]:[]),
      ]),
      ...(result?.tasks||[]).flatMap((task,i)=>(task.qualityWarnings||[]).map(w=>`成片 ${i+1}：${w}`))];
    results.replaceChildren(...checks.map(text=>{const p=document.createElement('p');p.textContent=text;return p;}));
    log.hidden=!checks.length;
  };
})();
