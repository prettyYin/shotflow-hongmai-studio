(() => {
 const el=id=>document.getElementById(id), add=(p,t,text='')=>{const n=document.createElement(t);n.textContent=text;p.append(n);return n};
 const storage='shotflow.feedback.v1:'+JSON.stringify([currentWorkspaceId,currentProductName]);
 function read(){return JSON.parse(localStorage.getItem(storage))||{versions:[],candidates:[]}}
 function save(value){try{localStorage.setItem(storage,JSON.stringify(value));return true}catch{toast('浏览器空间不足，未保存');return false}}
 let token=0,last=null;
 const display=x=>x||'未提供';
 function button(host,title,fn){const b=add(host,'button',title);b.type='button';b.onclick=fn;return b}
 function showVersion(host,rec){
   if(!rec.input)return;
   const url=new URL(location.pathname,location.origin);
   url.searchParams.set('workspace',currentWorkspaceId);
   url.searchParams.set('product',currentProductName);
   url.searchParams.set('reviewTask',rec.input);
   if(rec.task!==rec.input)url.searchParams.set('output',rec.task);
   url.hash=rec.task===rec.input?'reviewClips':'comparePanel';
   const link=add(host,'a','打开该版本');link.href=url.href;link.target='_blank';link.rel='noopener';link.style.marginRight='12px';
 }
 function renderSaved(){
   const store=read(),v=el('versionList'),c=el('candidateList');v.replaceChildren();c.replaceChildren();
   el('candidateCount').textContent=store.candidates.length+' 条';
   for(const rec of store.versions){
     const line=add(v,'div');add(line,'strong',rec.id+' · '+rec.version+' · '+rec.name);
     add(line,'small','本机任务 '+rec.task+' · '+rec.saved);
     showVersion(line,rec);
     button(line,'查本次反馈',()=>lookup(rec.id));
     if(rec.parent)button(line,'查上次 '+rec.parent,()=>lookup(rec.parent));
     button(line,'取消关联',()=>{const s=read();s.versions=s.versions.filter(x=>x.id!==rec.id);save(s);renderSaved();resetResult()});
   }
   for(const rec of store.candidates){
     const line=add(c,'div');add(line,'strong',rec.word+' · '+rec.label);
     add(line,'small',rec.evidence);
     button(line,'带入商品规则，人工确认',()=>{window.deskTab('risk');window.fillReviewCandidate(rec)});
     button(line,'移出候选',()=>{const s=read();s.candidates=s.candidates.filter(x=>x.id!==rec.id);save(s);renderSaved()});
   }
   if(!v.children.length)add(v,'p','暂无版本关联。');
   if(!c.children.length)add(c,'p','在查询结果下提炼候选表达。');
 }
 function resetResult(){token++;last=null;el('feedbackStatus').textContent='';el('feedbackItems').replaceChildren();el('bindStatus').textContent=''}
 function versionTarget(){
   const task=window.reviewOutputId?.()||currentTaskId;
   el('bindTarget').textContent=task?'当前'+(task===currentTaskId?'导入原片':'修复成片')+' · '+sourceName+' · '+task:'请先导入对应视频，或恢复修复成片。';
   return task;
 }
 el('versionBox').ontoggle=versionTarget;
 el('bindVersion').onclick=()=>{
   const id=el('companyId').value.trim(),task=versionTarget(),version=el('versionName').value.trim(),parent=el('parentId').value.trim(),s=read();
   const msg=t=>el('bindStatus').textContent=t;
   if(!task||!version||!/^[\w-]{1,64}$/.test(id))return msg('需要当前视频、完整成片编号和版本名。');
   if(parent&&(!/^[\w-]{1,64}$/.test(parent)||parent===id))return msg('上次编号格式有误或与本次相同。');
   if(s.versions.some(x=>x.id===id))return msg('编号已登记。如有误请先取消原关联。');
   let ptr=parent;const seen=new Set();
   while(ptr){if(ptr===id||seen.has(ptr))return msg('复投关系不能循环。');seen.add(ptr);ptr=s.versions.find(x=>x.id===ptr)?.parent}
   if(!save({...s,versions:[{id,task,input:currentTaskId,version,parent,name:sourceName,saved:new Date().toLocaleString()},...s.versions]}))return;
   renderSaved();msg('已登记编号 '+id+'。');el('versionName').value='';el('parentId').value='';
   if(last)render(last);
 };
 function render(result){
   const host=el('feedbackItems');host.replaceChildren();
   const local=read().versions.find(x=>x.id===result.id);
   el('feedbackStatus').textContent=result.source+' · '+result.count+' 条 / '+result.unique+' 个编号 · '+result.id+' 匹配 '+result.items.length+' 条。'+(result.items.length?'按反馈时间倒序。':'本表无记录，无法判断审核结果。');
   if(local){add(host,'p','本机人工关联版本 '+local.version+' · '+local.task);showVersion(host,local)}
   if(Array.from(el('softmaskCase').options).some(o=>o.dataset.caseId===result.id))button(host,'打开该编号历史时间线',()=>{
     window.deskReveal('#softmaskReview');el('softmaskCase').value=result.id;el('softmaskCase').dispatchEvent(new Event('change'));el('softmaskReview').scrollIntoView({block:'start'});
   });
   for(const rec of result.items){
     const d=add(host,'details');
     add(d,'summary',display(rec.date)+'　'+rec.status+' · 第 '+rec.row+' 行');
     add(d,'p','商品 '+display(rec.product)+'　成片 '+display(rec.title)+'　表内版本 '+display(rec.version));
     add(d,'p','账户 '+display(rec.account)+'　计划 '+display(rec.plan)+'　素材 ID '+display(rec.material));
     add(d,'p','来源 '+display(rec.source)+'　上传时间 '+display(rec.uploaded)+'　添加 / 反馈时间 '+display(rec.date));
     add(d,'pre',rec.reason||'未提供反馈原文。');
     if(!rec.reason)continue;
     const tools=add(d,'div');tools.className='tools';
     const word=add(tools,'input'),label=add(tools,'input');word.placeholder='提炼触发表达';word.maxLength=80;label.placeholder='填写需复核的原因';label.maxLength=150;
     button(tools,'存为候选规则',()=>{
       const w=word.value.trim(),l=label.value.trim(),s=read();
       if(!w||!l)return toast('请填入表达和原因。');
       const id=[result.digest,rec.row,w].join(':');
       if(s.candidates.some(r=>r.id===id))return toast('该来源行和表达已在候选库。');
       const evidence='成片 '+rec.id+' · '+result.source+' 第 '+rec.row+' 行 · '+display(rec.date)+' · 表摘要 '+result.digest.slice(0,12);
       s.candidates.unshift({id,word:w,label:l,evidence});if(!save(s))return;renderSaved();word.value='';label.value='';toast('已加入候选，尚未启用');
     });
   }
 }
 async function lookup(id){
   el('companyId').value=id;resetResult();const my=token;
   if(!/^[\w-]{1,64}$/.test(id)){el('feedbackStatus').textContent='请填写完整成片编号。';return}
   const file=el('feedbackFile').files[0];
   if(!file){el('feedbackFile').closest('details').open=true;el('feedbackStatus').textContent='请选择已授权的 XLSX 或 CSV 后再查询。';return}
   el('feedbackStatus').textContent='正在读取本机导出表…';
   try{
     if(file&&file.size>12582912)throw Error('请选择 12 MB 以内的审核表。');
     const r=await reviewFetch('/api/content-review/feedback?id='+encodeURIComponent(id)+(file?'&file=selected':''),{method:'POST',headers:{'X-ShotFlow-Local':'review','X-ShotFlow-Workspace':encodeURIComponent(currentWorkspaceId)},body:file||null});
     const data=await r.json();if(my!==token)return;
     if(!r.ok)throw Error(data.error);
     if(file)data.source=file.name;
     last=data;render(last);
   }catch(e){if(my===token)el('feedbackStatus').textContent='未完成查询 · '+e.message}
 }
 el('feedbackForm').onsubmit=e=>{e.preventDefault();lookup(el('companyId').value.trim())};
 el('companyId').oninput=resetResult;el('feedbackFile').onchange=resetResult;
 el('resetSheet').onclick=()=>{el('feedbackFile').value='';resetResult()};
 document.querySelectorAll('[data-query]').forEach(b=>b.onclick=()=>lookup(b.dataset.query));
 document.addEventListener('review-output-changed',versionTarget);
 document.addEventListener('review-timeline-ready',versionTarget);
 document.addEventListener('review-timeline-cleared',versionTarget);
 renderSaved();
})();