(()=>{
 const by=id=>document.getElementById(id),host=by('qcRecords');
 let seq=0;
 function add(t,v){const n=document.createElement(t);n.textContent=v;host.append(n);return n}
 async function lookup(id,task=false){
   const k=++seq;host.replaceChildren();
   if(!task&&!/^\d{1,24}$/.test(id)){add('p','请输入完整数字编号');return}
   try{
     const r=await reviewFetch('/api/content-review/platform?'+(task?'taskId':'id')+'='+encodeURIComponent(id),{headers:{'X-ShotFlow-Local':'review'}});
     const data=await r.json();if(k!==seq)return;if(!r.ok)throw Error();
     if(!data.items.length)return add('p','暂无对应的千川本机记录，不能据此判断审核状态。');
     add('p','共 '+data.items.length+' 条 · 按来源分列，读取时间不代表平台审核时间');
     for(const v of data.items){
       add('h3',v.status+' · '+v.category);
       add('p',v.source+' · '+v.readDate+' 读取 · 非实时同步');
       add('p','成片 '+(v.id||'待关联')+'　素材 '+v.material+'　计划 '+v.plan+'　账户 '+v.account);
       add('pre',v.reason||'未返回审核原文，无法据此确定拒审原因。');
       if(v.official){
         add('p','官方接口快照 · 暂无已核实时间点。'+(v.warnings||[]).join(' '));
         if(v.matchNote)add('p',v.matchNote);
         if(!v.taskId&&!v.candidateTask)continue;
       }else
       add('p','平台未给秒数 · 镜策推测 '+v.start+'–'+v.end+' 秒。字幕命中帧 '+v.frames.join('、')+' 秒，需人工复核。');
       const u=new URL(location.pathname,location.origin);u.searchParams.set('reviewTask',v.taskId||v.candidateTask);u.searchParams.set('workspace',currentWorkspaceId);u.searchParams.set('product',currentProductName);u.hash='reviewClips';
       add('a',v.official?(v.taskId?'打开关联原片':'核对候选原片'):'打开对应原片并定位复核卡片').href=u.href;
     }
   }catch{if(k===seq)add('p','读取失败，请检查镜策服务')}
 }
 by('qcLookup').onsubmit=e=>{e.preventDefault();lookup(by('qcNumber').value.trim())};
 document.addEventListener('review-timeline-ready',e=>lookup(e.detail.taskId,true));
 document.addEventListener('review-timeline-cleared',()=>{seq++;host.replaceChildren()});
})();