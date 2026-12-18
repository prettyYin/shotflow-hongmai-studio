(() => {
  const bar=document.getElementById('recentReview');
  async function refresh(){
    try{
      const r=await reviewFetch('/api/content-review/recent');const data=await r.json();
      if((data.workspaceId||'default')!==currentWorkspaceId)return;
      const results=data.tasks||[];
      if(!results.length)return;
      bar.replaceChildren();
      const title=document.createElement('summary');title.textContent='最近的局部修复 · '+results.length+' 个版本';bar.append(title);
      for(const t of results){
        const link=document.createElement('a'),url=new URL(location.pathname,location.origin);
        url.searchParams.set('workspace',currentWorkspaceId);url.searchParams.set('product',currentProductName);
        if(eyeReview)url.searchParams.set('review','concealer');
        url.searchParams.set('reviewTask',t.reviewTaskId);url.searchParams.set('output',t.id);url.hash='comparePanel';
        link.href=url.href;link.target='_blank';link.rel='noopener';
        const engine={clone:'克隆原声',system:'系统配音',pickup:'补录',original:'原音'}[t.voiceMode]||'局部配音';
        const speed=t.rate>1?' · 加速 '+((t.rate-1)*100).toFixed(1)+'%':'';
        link.textContent='「'+(t.excerpt||t.sourceName)+'」 · '+engine+speed+(t.rate>1.10?' · 语速过快，需人工处理':'')+' · 试听前后';
        link.title=new Date(t.createdAt).toLocaleString('zh-CN')+' · '+t.sourceName;
        bar.append(link);
      }
      bar.hidden=false;
    }catch{}
  }
  document.addEventListener('review-output-changed',()=>{if(window.reviewOutputId?.())refresh()});
  window.addEventListener('load',refresh);
})();