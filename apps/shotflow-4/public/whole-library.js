(() => {
  let poll, pending=0;
  const time=seconds=>String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(Math.floor(seconds%60)).padStart(2,'0');
  function receive(r){
    if(r.workspaceId!==currentWorkspaceId||r.benchmarkId!==data.benchmark?.id||data.libraryCleared)return;
    data.wholeLibrary=r.wholeLibrary;
    data.creatorAssets=r.creatorAssets;
    renderAssets();
    window.jcStock?.refresh();
    invalidate(true);
  }
  function card(a){
    const article=document.createElement('article');
    const music=a.group==='一镜到底',speaker=a.group==='独立口播';
    const at=a.duplicate?.referenceStart;
    const review=speaker?'':music?
      (a.canCheckMusic?'<label>原声判断<select aria-label="原声判断">'+
        [['auto','自动识别'],['bgm','已听过，只有配乐无口播'],['speech','含口播，不作一镜到底']].map(([value,title])=>
          '<option value="'+value+'" '+(a.audioReview===value?'selected':'')+'>'+title+'</option>').join('')+'</select></label>':''):
      '<select aria-label="口播类型">'+['KOL / KOC','KOL','KOC'].map(x=>'<option '+(a.role===x?'selected':'')+'>'+x+'</option>').join('')+'</select>';
    const reason=a.wholeReason+(Number.isFinite(at)?' · 约 '+time(at):'');
    article.className='take-card';
    article.innerHTML='<button type="button" class="take-play" aria-label="预览原声">'+
      '<img alt="" loading="lazy" src="'+esc(assetPreviewUrl(a.id,true))+'"><span>▶ 原声预览</span></button>'+
      '<div class="take-copy"><div class="take-head"><b>'+esc(a.role)+'</b> · '+(a.duration?a.duration.toFixed(2)+' 秒':'时长待识别')+'</div>'+
      '<strong class="'+(a.wholeReady?'take-good':'take-warn')+'">'+esc(reason||'整段候选')+'</strong>'+
      (music&&a.musicVerified?' <span class="take-bgm">配乐无口播</span>':'')+
      '<p>'+esc(a.description||(music?'可在下方添加动作描述':'暂无可读描述'))+'</p>'+
      '<small title="'+esc(a.name)+'">'+esc(a.name)+'</small>'+
      '<details><summary>'+(music&&a.canCheckMusic&&!a.musicVerified?'核对原声':'修改信息')+'</summary>'+review+
      '<textarea aria-label="整段内容描述" maxlength="500" rows="3">'+esc(a.description)+'</textarea>'+
      '<div><label><input type="checkbox" '+(a.enabled?'checked':'')+'> 参与整段匹配</label> <button type="button" class="ghost">保存</button></div></details></div>';
    article.querySelector('.take-play').onclick=()=>openAssetPreview(a);
    const save=article.querySelector('details button');
    save.onclick=async()=>{
      save.disabled=true;
      try{
        const r=await post('/api/library/whole',{id:a.id,signature:a.signature,workspaceId:currentWorkspaceId,
          role:music||speaker?a.group:article.querySelector('select').value,
          audioReview:music?article.querySelector('select')?.value:undefined,description:article.querySelector('textarea').value,
          enabled:article.querySelector('input').checked});
        article.querySelector('details').open=false;
        receive(r);toast('已保存整段信息');
      }catch(error){toast(error.message)}finally{save.disabled=false}
    };
    return article;
  }
  window.refreshWholeLibrary=async()=>receive(await api('/api/library/whole'));
  function section(id,list,music){
    let box=$(id);
    if(!list.length||data.libraryCleared){box?.remove();return}
    if(!box){
      box=document.createElement('details');box.id=id;box.open=true;
      const caption=window.jcFramework?.local()?'按文件夹标签匹配。默认保留整段原声和字幕，静音素材可手动改用对标原声。':music?'只匹配无口播的连续演示，整段保留原配乐和画面文字。':'整段保留原声、字幕和 BGM，生成时检查与前后画面的衔接。';
      box.innerHTML='<summary></summary><p>'+caption+'</p><div class="take-grid"></div>';
      const controls=document.querySelector('.card.library .product-library-controls');
      if(controls)controls.after(box);else $('assetPages').before(box);
    }
    box.querySelector('summary').textContent=(music?'一镜到底':id==='speakerLibrary'?'独立口播':'KOL / KOC 整段口播')+' · '+list.filter(a=>a.wholeReady).length+' / '+list.length+' 条可参与匹配';
    const grid=box.querySelector('.take-grid');
    const cards=new Map([...grid.children].map(node=>[node.dataset.take,node]));
    const ordered=[...list].sort((a,b)=>Number(b.wholeReady)-Number(a.wholeReady)||Number(b.duration>=3)-Number(a.duration>=3));
    const nodes=ordered.map(a=>{
      const previous=cards.get(a.id),version=JSON.stringify([a.signature,a.description,a.role,a.wholeReason,a.duration,a.enabled,a.duplicate,a.audioReview,a.musicVerified,a.canCheckMusic]);
      if(previous?.dataset.version===version)return previous;
      const node=card(a);
      node.dataset.take=a.id;
      node.dataset.version=version;
      return node;
    });
    if(nodes.length!==grid.children.length||nodes.some((node,i)=>grid.children[i]!==node))grid.replaceChildren(...nodes);
  }
  window.renderWholeLibrary=()=>{
    clearTimeout(poll);
    const list=data.wholeLibrary||[];
    section('takeLibrary',list.filter(a=>!['一镜到底','独立口播'].includes(a.group)),false);
    section('speakerLibrary',list.filter(a=>a.group==='独立口播'),false);
    section('singleTakeLibrary',list.filter(a=>a.group==='一镜到底'),true);
    if(list.some(a=>a.wholeReason==='正在识别')&&pending++<80){
      poll=setTimeout(async()=>{
        try{
          const r=await api('/api/library/whole');
          if(JSON.stringify(r.wholeLibrary)===JSON.stringify(data.wholeLibrary))window.renderWholeLibrary();
          else receive(r);
        }catch{window.renderWholeLibrary()}
      },3500);
    }else pending=0;
  };
})();
