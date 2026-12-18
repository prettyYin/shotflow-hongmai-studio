'use strict';
// Keep the reference and pair limits together throughout estimate, preview and render.
(()=>{
  const defaults={original:70,pair:80,count:10};
  const isPercent=n=>Number.isInteger(n)&&n>=0&&n<=100;
  function settings(saved,max=10){
    return {original:isPercent(saved?.original)?saved.original:defaults.original,
      pair:isPercent(saved?.pair)?saved.pair:defaults.pair,
      count:Number.isInteger(saved?.count)&&saved.count>=1&&saved.count<=max?saved.count:Math.min(max,defaults.count)};
  }
  // Only the three generation parameters are portable. A reference's edits,
  // locks and selected ranges live in their existing, separate storage slots.
  function generationSettings(saved,jobs,workspace,reference,last){
    const batches=jobs.filter(j=>j.type==='render-batch'&&j.localMode&&!j.legacy&&!j.previewOnly&&
      j.workspaceId===workspace&&['queued','running','completed'].includes(j.status)&&
      isPercent(j.recipe?.repeatPolicy?.original)&&isPercent(j.recipe.repeatPolicy.pair)&&
      Number.isInteger(j.recipe.count)&&j.recipe.count>=1&&j.recipe.count<=10);
    const same=reference&&batches.find(j=>j.benchmarkId===reference);
    const recipe=(same||batches[0])?.recipe;
    const base=settings(recipe?{...recipe.repeatPolicy,count:recipe.count}:last);
    return settings({...base,...saved});
  }
  function limits(policy,quantity){
    if(!policy)return '';
    return '与原片重复 ≤ '+policy.original+'%'+(quantity===1?'':' · 成片间重复 ≤ '+policy.pair+'%');
  }
  function actual(c){
    if(!c?.repeatPolicy)return '';
    const percentage=n=>Number.isFinite(n)?Number(n.toFixed(2))+'%':'待核对';
    return '与原片重复 '+percentage(c.originalRepeatPercent)+
      (Number.isFinite(c.maxPairRepeatPercent)?(c.pairScope==='batch-within-limits'?' · 与本批达标版最高 ':c.pairScope?' · 与此前达标版最高 ':' · 与其他成片最高 ')+percentage(c.maxPairRepeatPercent):'');
  }
  function fields({policy,selection,count,resolution,benchmarkId,plan,planId}){
    if(!isPercent(policy?.original)||!isPercent(policy?.pair))throw Error('重复度上限请填 0 到 100 之间的整数');
    return {benchmarkId,matchingStrategy:'adaptive',creatorSegments:true,materialScope:'all',
      replacementBasis:'replaceable',replacementTargetPercent:30,repeatPolicy:policy,
      requestedOutputCount:count,resolution,sourceSelection:selection,
      locks:plan.filter(s=>s.locked&&s.sourceRange).map(({sourceRange})=>({locked:true,sourceRange})),
      manual:plan.filter(s=>s.pickMode).map(({sourceRange,pickMode,assetId,sourceStart})=>({sourceRange,pickMode,assetId,sourceStart})),
      ...(planId?{planId}:{})};
  }
  function timing(stats){
    const t=stats?.timing||{};
    return [['准备',t.prepareMs],['匹配与动作复核',t.localAndActionMs],['补料',t.recoveryMs],
      ['切点预审',t.precheckMs],['合成及校验',stats?.renderMs],['成片复审',t.finalReviewMs],
      [stats?.localMode?'首条重复度达标':'首条合格用时',t.firstQualifiedMs],[stats?.localMode?'全部重复度达标':'全部合格用时',t.allQualifiedMs]].filter(([,n])=>Number.isFinite(n)&&n>=0)
      .map(([label,n])=>label+' '+(n<60000?(n/1000).toFixed(1)+' 秒':Math.floor(n/60000)+' 分 '+Math.floor(n%60000/1000)+' 秒')).join(' · ');
  }
  function blocks(source){
    const byId=new Map([...source.rows,...source.held].map(row=>[row.id,row]));
    return (source.blocks?.length?source.blocks:[...source.rows,...source.held])
      .map(b=>({...b,...byId.get(b.id)})).sort((a,b)=>a.start-b.start);
  }
  function selectedFrames(source,selection){
    if(!source)return;
    if(!Array.isArray(selection)&&!source.rows.some(r=>r.status==='未勾选'))return source.baseFrames;
    return source.rows.filter(r=>r.status!=='未勾选'&&(!selection||selection.includes(r.id)))
      .reduce((n,r)=>n+r.end-r.start,0);
  }
  function blockStatus(row){
    if(row.locked)return '已锁定';
    if(row.status==='保留原段'||/不安全|截断|断句|切口|切点跨过|不足 \d+ 秒/.test(row.reason))return '边界不安全';
    if(row.pending||/待分析|待识别|待判/.test(row.reason))return '识别待判';
    if(/边界/.test(row.reason))return '边界不安全';
    if(row.status==='未勾选')return '保留原画';
    if(row.count===0&&!row.reason)return '待补素材';
    return row.status||row.reason||'等待匹配';
  }
  if(typeof module!=='undefined'&&module.exports){
    module.exports={settings,generationSettings,limits,actual,fields,timing,blocks,selectedFrames,blockStatus};return;
  }
  let slot='',planId,edits={},manual=[];
  const local=()=>enabled()&&parseFloat(data.version)>=12.1;
  function storeEdits(next,rows){
    edits=next;manual=rows;planId=undefined;
    localStorage.setItem(slot+':local',JSON.stringify({edits,manual}));
  }
  const controls=()=>[$('repeatOriginal'),$('repeatPair')];
  const enabled=()=>$('jcWorkflow')?.value==='framework'&&productionMode()==='original';
  function policy(){
    if(!enabled())return;
    const [original,pair]=controls();
    return {original:original.valueAsNumber,pair:pair.valueAsNumber};
  }
  function valid(report=false){
    if(!enabled())return true;
    return [...controls(),$('variantCount')].every(el=>report?el.reportValidity():el.checkValidity());
  }
  function current(forEstimate=false){
    const body=fields({policy:policy(),count:$('variantCount').valueAsNumber,resolution:$('resolution').value,
      selection:window.sourceUI?.request(!forEstimate),benchmarkId:data.benchmark.id,
      plan:data.plan,planId:forEstimate?undefined:planId});
    if(local())Object.assign(body,{edits,manual});
    return body;
  }
  function paint(totalFrames){
    window.jcQuick?.summary();
    if(!enabled())return;
    const note=$('jcRepeatNote'),one=$('variantCount').valueAsNumber===1;
    if(!valid()){note.textContent='请检查数量，重复度请填 0 到 100 的整数。';return}
    const frames=totalFrames||Math.round((data.benchmark?.videoDuration||data.benchmark?.duration||0)*30);
    if(!frames){note.textContent='按整条原片的画面时长计算，锁定片段也计入重复。';return}
    const b=window.replacementBudget.framework(policy(),frames);
    const seconds=n=>(n/30).toFixed(2)+' 秒';
    if(local()){
      note.textContent='目标换画约 '+seconds(b.lo)+(one?'':' · 版本间相差至少 '+seconds(b.pairLo))+'。超限版本会单独标出，可下载。';
      return;
    }
    note.textContent='原片 '+seconds(frames)+'（含锁定） · 每条至少换 '+seconds(b.lo)+
      (one?' · 单条不比成片间重复度':' · 两两至少相差 '+seconds(b.pairLo));
  }
  function save(){
    if(!enabled()||!valid()||!slot)return;
    try{localStorage.setItem(slot,JSON.stringify({...policy(),count:$('variantCount').valueAsNumber}))}catch{}
  }
  const productKey=workspace=>'jingce:last-local-settings:'+workspace;
  function submitted(job){
    if(!job?.localMode||job.workspaceId!==currentWorkspaceId||!job.recipe?.repeatPolicy)return;
    const value=settings({...job.recipe.repeatPolicy,count:job.recipe.count});
    // The current tab may upload another reference without reloading /api/status.
    data.jobs=[job,...(data.jobs||[]).filter(j=>j.id!==job.id)];
    try{localStorage.setItem(productKey(job.workspaceId),JSON.stringify(value))}catch{}
    if(job.benchmarkId===data.benchmark?.id)save();
  }
  function reset(){
    planId=undefined;
    if(!enabled())return;
    const next='jingce:framework-v1:'+currentWorkspaceId+':'+(data.benchmark?.id||'new');
    if(next!==slot){
      slot=next;
      let localSettings;
      try{localSettings=JSON.parse(localStorage.getItem(slot+':local'))}catch{}
      edits=localSettings?.edits||{};
      manual=Array.isArray(localSettings?.manual)?localSettings.manual:data.plan.filter(s=>s.pickMode);
      let saved;
      try{saved=JSON.parse(localStorage.getItem(slot))}catch{}
      let last;
      try{last=JSON.parse(localStorage.getItem(productKey(currentWorkspaceId)))}catch{}
      const s=local()?generationSettings(saved,data.jobs||[],currentWorkspaceId,data.benchmark?.id,last):
        settings(saved,Number($('variantCount').max)||10);
      $('variantCount').value=s.count;
      $('repeatOriginal').value=s.original;
      $('repeatPair').value=s.pair;
      for(const b of $('jcCounts').children)b.setAttribute('aria-pressed',parseInt(b.textContent)===s.count);
    }
    for(const el of controls())if(el.checkValidity())$(el.id+'Slider').value=el.value;
    paint();
  }
  function sync(){
    if(!$('jcWorkflow'))return;
    const active=enabled();
    document.body.classList.toggle('jc-local',local());
    if($('jcFeeText'))$('jcFeeText').textContent=local()?'本机切分、匹配和生成。仅手动点 AI 识别或检查时调用模型。':'旧版生成可能调用豆包，按量计费。';
    const count=$('variantCount');
    count.max=active?'10':count.dataset.legacyMax;
    document.body.classList.toggle('jc-framework',active);
    $('jcRepeat').hidden=!active;
    $('replacementTargetSetting').hidden=active;
    $('matchingStrategy').closest('label').hidden=active;
    $('differencePolicy').hidden=active||productionMode()!=='original';
    $('creatorSegments').closest('label').hidden=active;
    $('creatorSegments').closest('label').nextElementSibling.hidden=active;
    $('jcWorkflow').closest('label').hidden=productionMode()!=='original';
    window.jcQuick?.sync();
    reset();
  }
  function mount(){
    if(Number.parseInt(data.version,10)<12)return;
    $('jcOptions').querySelector('summary').insertAdjacentHTML('afterend',
      '<label>生成方式<select id="jcWorkflow"><option value="framework">按视频框架裂变</option><option value="legacy">旧版替换比例</option></select></label>');
    const inputs=(id,label)=>'<div><label for="'+id+'">'+label+'</label>'+
      '<span><input type="number" id="'+id+'" min="0" max="100" step="1" required aria-describedby="jcRepeatNote">%</span>'+
      '<input type="range" id="'+id+'Slider" aria-label="'+label+'" min="0" max="100" step="1"></div>';
    $('primarySettings').insertAdjacentHTML('beforeend','<div id="jcRepeat" hidden>'+
      inputs('repeatOriginal','与原片重复度上限')+inputs('repeatPair','成片间重复度上限')+
      '<small id="jcRepeatNote" aria-live="polite"></small></div>');
    const count=$('variantCount'),legacyCount=count.value;
    count.dataset.legacyMax=count.max||'500';
    $('jcWorkflow').onchange=()=>{
      if(!enabled()){slot='';count.value=legacyCount}
      sync();count.dispatchEvent(new Event('input'));invalidate(true);
    };
    for(const el of controls()){
      const slider=$(el.id+'Slider');
      slider.oninput=()=>{el.value=slider.value;el.dispatchEvent(new Event('input'))};
      el.oninput=()=>{save();invalidate(true)};
    }
    count.addEventListener('input',()=>{if(enabled()){save();window.studioEstimate?.()}});
    count.addEventListener('change',save);
    $('productionMode').addEventListener('change',sync);
    sync();
  }
  window.jcFramework={mount,enabled,local,submitted,manual:()=>manual,edits:()=>edits,storeEdits,sync,reset,paint,valid,current,policy,limits,actual,timing,blocks,selectedFrames,blockStatus,
    received(result){planId=result.planId;paint(result.total||result.source?.total)}};
})();
