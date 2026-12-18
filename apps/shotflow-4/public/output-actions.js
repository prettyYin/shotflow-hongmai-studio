'use strict';
(()=>{
  const decisions=new Map(),busy=new Set();
  const accepted=t=>!window.deliveryFault?.(t)&&(decisions.has(t.id)?decisions.get(t.id):t.humanConfirmedAt);
  const grade=t=>window.deliveryStatus(t);
  const label=t=>accepted(t)&&grade(t)==='检查版'?'检查版 · 人工已确认':grade(t);
  function button(text,run){
    const el=document.createElement('button');
    el.type='button';el.className='ghost';el.textContent=text;el.onclick=run;
    return el;
  }
  function sync(t){
    for(const el of document.querySelectorAll('[data-confirm-id]')){
      if(el.dataset.confirmId!==t.id)continue;
      const ok=!!accepted(t),preview=el.closest('#jcReviewBar');
      el.disabled=busy.has(t.id)||!!(preview&&!ok&&!seenPreviews.has(t.id));
      el.textContent=ok?'撤销确认':preview&&!seenPreviews.has(t.id)?'请先播放':'确认采用';
      const badge=el.closest('.studio-row')?.querySelector('.jc-result-title>span');
      if(badge)badge.textContent=label(t);
      if(preview?.id==='jcReviewBar')preview.querySelector('small').textContent=ok?'人工已确认，已保留原审核记录':'确认采用仅记录你的选择，不改变自动审核结果';
    }
  }
  function control(t,open){
    const el=button('确认采用',async()=>{
      if(!accepted(t)&&!seenPreviews.has(t.id)){open?.();return}
      if(busy.has(t.id))return;
      busy.add(t.id);sync(t);
      try{
        const r=await post('/api/outputs/confirm',{id:t.id,confirmed:!accepted(t)});
        decisions.set(t.id,r.humanConfirmedAt);
      }catch(e){window.alert(e.message)}
      finally{busy.delete(t.id);sync(t)}
    });
    el.dataset.confirmId=t.id;
    return el;
  }
  function row(element,t,open){
    if(grade(t)!=='检查版'||t.continuity?.technical!==true||window.deliveryFault?.(t))return;
    element.querySelector('.studio-links').append(control(t,open));
    // showRows builds each row before inserting it.
    queueMicrotask(()=>sync(t));
  }
  function preview(video,t){
    $('jcReviewBar')?.remove();
    if(!window.jingceUI?.enabled||grade(t)!=='检查版')return;
    const bar=document.createElement('div');
    bar.id='jcReviewBar';
    video.after(bar);
    const {at}=window.jcResults.explain(t,'检查版');
    if(Number.isFinite(at)){
      bar.append(button('查看 '+storyTime(at),()=>{
        video.currentTime=Math.max(0,at-1);
        video.play().catch(()=>video.focus());
      }));
    }
    const info=document.createElement('small');
    bar.append(info);
    const fault=window.deliveryFault?.(t);
    if(fault)info.textContent=fault+'，请更换画面后重新审核';
    else if(t.continuity?.technical===true){
      bar.append(control(t));sync(t);
    }else info.textContent='技术检查未通过，仅供检查';
  }
  // Several retries can share a parent batch and version numbers. Match the
  // exact saved files for this run, including any reused qualified versions.
  function runItems(rows,job){
    if(job?.type!=='render-batch'||job.status!=='completed')return [];
    const r=job.result;
    const ids=new Set([...(r?.tasks||[]),...(r?.previews||[])].map(t=>t.id));
    return rows.filter(t=>ids.has(t.id)&&['合格','检查版','重复度达标','重复度超限'].includes(grade(t)))
      .sort((a,b)=>a.versionNumber-b.versionNumber);
  }
  function openRun(rows,job){
    const items=runItems(rows,job);
    if(!items.length)throw Error('未找到这批可下载的视频。');
    picker(items,job.result.requestedCount,[],!job.localMode);
  }
  function picker(items,total,recent=[],selectAll=false){
    if($('jcSave'))return;
    const box=document.createElement('dialog');
    box.className='studio-modal';box.id='jcSave';
    box.setAttribute('aria-labelledby','jcSaveTitle');
    box.innerHTML='<div class="studio-head"><h2 id="jcSaveTitle">批量下载视频</h2><button class="ghost" type="button">关闭</button></div>'+
      '<div class="jc-select"></div><div class="jc-list"></div><p role="status"></p><button class="primary" type="button"></button>';
    document.body.append(box);
    const close=box.querySelector('.ghost'),submit=box.querySelector('.primary'),hint=box.querySelector('p');
    const list=box.querySelector('.jc-list'),select=box.querySelector('.jc-select');
    const checks=items.map((t,i)=>{
      const entry=document.createElement('label'),input=document.createElement('input'),detail=document.createElement('span');
      input.type='checkbox';
      input.checked=approved(t)||(selectAll&&!t.localMode);
      input.onchange=update;
      detail.textContent=label(t);
      const name=document.createElement('strong');
      name.textContent='视频 '+(t.versionNumber||i+1);
      if(!total){
        const small=document.createElement('small');
        small.textContent=(t.benchmarkName||'')+' · '+new Date(t.createdAt).toLocaleString();
        name.append(small);
      }
      entry.append(input,name,detail);list.append(entry);
      return {input,t};
    });
    const selection=()=>checks.filter(c=>c.input.checked).map(c=>c.t);
    function approved(t){
      return t.localMode?grade(t)==='重复度达标':grade(t)==='合格'||!!accepted(t);
    }
    function update(){
      const n=selection().length;
      submit.disabled=!n||n>500;
      submit.textContent='选择文件夹并保存（'+n+' 条）';
      hint.textContent=n>500?'一次最多保存 500 条':(total>items.length?'本批可保存 '+items.length+' / '+total+' 条。':'')+
        (!n&&items.every(t=>grade(t)==='重复度超限')?'本批全部超限，勾选需要的视频即可下载。':'将新建文件夹，保留各自的审核状态。');
    }
    function mark(test){for(const {input,t} of checks)input.checked=test(t);update()}
    if(recent.length&&recent.length<items.length){
      const ids=new Set(recent.map(t=>t.id));
      select.append(button('只选最近一批（'+recent.length+' 条）',()=>mark(t=>ids.has(t.id))));
    }
    select.append(button(total?'全选':'全选列表（'+items.length+' 条）',()=>mark(()=>true)),button(items.every(t=>t.localMode)?'只选达标':'只选达标和已确认',()=>mark(approved)),button('清空',()=>mark(()=>false)));
    close.onclick=()=>box.close();box.onclose=()=>box.remove();
    update();box.showModal();
    submit.onclick=async()=>{
      const ids=selection().map(t=>t.id);
      box.oncancel=e=>e.preventDefault();
      for(const el of box.querySelectorAll('input,button'))el.disabled=true;
      hint.textContent='请在系统窗口中选择保存文件夹…';
      try{
        const result=await post('/api/outputs/save',{ids});
        if(result.cancelled){hint.textContent='已取消，未保存文件';return}
        hint.textContent='已保存 '+result.count+' 条视频到 '+result.folder;
        submit.hidden=list.hidden=select.hidden=true;
        close.textContent='完成';close.focus();
      }catch(e){hint.textContent=e.message}
      finally{
        box.oncancel=null;
        for(const el of box.querySelectorAll('input,button'))el.disabled=false;
        close.focus();
      }
    };
  }
  function batch(anchor,rows,total,lastJob){
    if(!window.jingceUI?.enabled)return;
    const id=anchor+'Save';
    let el=$(id);
    if(!el){el=button('批量下载');el.id=id;$(anchor).before(el)}
    const items=rows.filter(t=>['合格','检查版','重复度达标','重复度超限'].includes(grade(t)));
    if(total)items.sort((a,b)=>a.versionNumber-b.versionNumber);
    el.hidden=anchor!=='vaultRefresh'&&!items.length;
    el.disabled=!items.length;
    el.textContent=total&&!items.every(t=>t.localMode)?'批量下载（'+items.length+'）':'批量下载';
    el.onclick=()=>{
      const recent=runItems(items,lastJob);
      picker(items,total,recent.length===lastJob?.result?.requestedCount?recent:[]);
    };
  }
  window.jcFiles={row,batch,preview,openRun,runItems,played:sync};
})();
