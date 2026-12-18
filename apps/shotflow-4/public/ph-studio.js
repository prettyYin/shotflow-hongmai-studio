'use strict';
// Loaded only in the dedicated PH studio. Keep benchmark work and stock independent.
window.mountPhStudio=async function(count){
  if(!data.phStudio||currentWorkspaceId!=='遮瑕液'||$('phIntake'))return;
  document.title='镜策 '+data.version+' · 遮瑕液全库';
  $('productionTitle').textContent='生成成片 · 遮瑕液全库';
  const policy=data.differencePolicy;
  if(policy?.shifted)$('differencePolicy').textContent='任意两条画面差 ≥ '+policy.seconds+' 秒 · ≥ '+policy.actions+' 个动作段 · ≥ '+policy.shifted+' 处选区错开';
  count.max='10';
  const hint=count.parentElement.querySelector('small');
  const schedule=()=>{
    if(hint&&parseFloat(data.version)>=12.1){hint.textContent='';return}
    if(hint)hint.textContent=count.valueAsNumber>5?'先交通过的 5 条，自动续至 '+count.value+' 条':'通过一条交一条，按实际画面去重';
  };
  schedule();count.addEventListener('input',schedule);
  const box=document.createElement('section');
  box.id='phIntake';
  box.innerHTML='<details><summary id="phSummary">正在核对遮瑕液全库</summary>'+
    '<div id="phSlots"></div><small id="phEvidence"></small><small>每段只计一次。具体可剪条数以当前对标的预审为准。</small>'+
    '<div class="ph-row"><button type="button" class="ghost" id="phScan">复核新增素材</button>'+
    '<button type="button" class="ghost" id="phPrepare">按缺口备料</button></div></details>'+
    '<label><input type="checkbox" id="phAutoIntake"> 本批允许付费去字幕</label>'+
    '<small>豆包识别和复核按调用计费。开启后，新增火山去字幕也会计费。</small>'+
    '<div id="phProgress" role="status"></div>';
  $('autoChecks').before(box);
  const allow=$('phAutoIntake'),msg=$('phProgress');
  // A previous PH-only session cannot authorize spending for the expanded library.
  allow.checked=false;
  const refresh=async()=>{
    const stock=await api('/api/ph-stock');
    $('phSummary').textContent='全库重点动作 '+stock.coreReady+'/'+stock.coreGoal+' 段 · 已复核 '+stock.reviewed+'/'+stock.total;
    $('phEvidence').textContent='这里统计动作复核进度，未复核的本地镜头仍可参与选片。去重后初筛可用 '+stock.unique+' 段，含从口播中找回的 '+stock.recovered+' 段。辅助动作已备 '+(stock.ready-stock.coreReady)+'/'+(stock.goal-stock.coreGoal)+' 段。';
    $('phSlots').replaceChildren(...stock.groups.map(g=>{
      const line=document.createElement('div'),status=document.createElement('b');
      line.textContent=(g.priority?'':'辅助 · ')+g.name+' ≥ '+(g.frames/30).toFixed(2)+' 秒';
      status.textContent=g.ready+'/'+g.goal+(g.missing?' · 缺 '+g.missing:' · 已备');
      line.className=g.missing?'low':'full';line.append(status);return line;
    }));
  };
  let current='';
  const buttons=[$('phScan'),$('phPrepare')];
  const lock=val=>buttons.forEach(b=>b.disabled=val);
  const finish=async(j)=>{
    const r=j.result||{},runs=(r.receipts||[]).filter(x=>!x.resumed);
    const seconds=runs.reduce((n,x)=>n+(Number(x.billedSeconds)||0),0);
    msg.textContent=j.error||(j.type==='ph-stock'?'复核完成 · 命中初审缓存 '+(r.hits||0)+' 段 · 本次模型调用 '+(r.requests||0)+' 次'+(r.paused?' · '+r.paused:''):
      '入库 '+(r.saved?.length||0)+' 段 · 去重 '+(r.duplicates?.length||0)+' 段 · 待检查 '+(r.failures?.length||0)+' 段 · 去字幕回执 '+runs.length+' 笔'+(seconds?' · 计费 '+seconds.toFixed(2)+' 秒':''));
    await refresh();
    if(r.saved?.length)window.studioEstimate?.();
  };
  async function watch(j){
    if(!j||current===j.id)return;
    current=j.id;lock(true);
    try{
      while(['running','queued'].includes(j.status)){
        msg.textContent=j.message||'正在备料';
        await new Promise(r=>setTimeout(r,4000));
        j=(await api('/api/job?id='+encodeURIComponent(j.id))).job;
      }
      await finish(j);
    }catch(e){msg.textContent='进度查询中断，刷新可恢复查看 · '+e.message}
    finally{current='';lock(false)}
  }
  buttons.forEach((button,index)=>button.onclick=async()=>{
    lock(true);msg.textContent='正在检查现有缓存和任务';
    try{
      const r=await post('/api/ph-stock'+(index?'/prepare':''),{confirmed:true,benchmarkId:data.benchmark?.id,phAutoIntake:allow.checked});
      if(r.job){if(index)allow.checked=false;await watch(r.job)}
      else msg.textContent=r.message;
    }catch(e){msg.textContent=e.message}finally{lock(false)}
  });
  window.refreshPhStock=()=>refresh().catch(e=>{msg.textContent=e.message});
  if(parseFloat(data.version)<12.1)await window.refreshPhStock();
  const j=data.jobs?.find(j=>['running','queued'].includes(j.status)&&(j.type==='ph-stock'||j.type==='finished-materials-import'));
  if(j)watch(j);
};
