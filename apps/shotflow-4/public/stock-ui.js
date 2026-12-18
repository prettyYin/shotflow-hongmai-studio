'use strict';
(()=>{
  let current,request=0,scope,page=0,types;
  const add=(parent,tag,text,css)=>{
    const e=document.createElement(tag);
    if(css)e.className=css;
    if(text)e.textContent=text;
    parent.append(e);return e;
  };
  const seconds=frames=>(frames/30).toFixed(2)+' 秒';
  const key=()=>JSON.stringify([currentWorkspaceId,data.benchmark?.id,data.libraryRoot]);
  const matches=info=>info.workspaceId===currentWorkspaceId&&info.benchmarkId===data.benchmark?.id;
  function button(parent,label,action){
    const b=add(parent,'button',label,'ghost');
    b.type='button';b.onclick=action;return b;
  }
  function receive(info){
    if(!info||!matches(info))return;
    current=info;
    window.jcQuick?.stock(info.files);
    if($('jcAssets')?.open&&$('jcStock')&&scope===key())paint();
  }
  function preview(file,s){
    const d=add(document.body,'dialog',null,'studio-modal jc-clip');
    const header=add(d,'div',null,'studio-head');
    add(header,'strong',file.name+' · '+seconds(s.end-s.start));
    button(header,'关闭',()=>d.close());
    const player=add(d,'video');player.controls=true;player.muted=!file.hasAudio;
    window.jingceUI.video(player,file.path,s.start/30,s.end/30);
    player.onerror=()=>add(d,'p','预览不可用，请检查文件位置并重新扫描。');
    d.onclose=()=>{player.pause();player.onerror=null;player.removeAttribute('src');player.load();d.remove()};
    d.showModal();
    player.play().catch(()=>{});
  }
  function paint(){
    const info=current;
    if(!info||!matches(info)||!$('jcStock'))return;
    const search=$('jcStockSearch').value.trim().toLowerCase().split(/\s+/);
    const type=$('jcStockType').value,mode=$('jcStockFilter').value;
    const list=$('jcStockList'),seen=new Set(),rows=[];
    for(const file of info.items)for(const s of file.segments){
      if(type&&!s.types.includes(type))continue;
      const repeat=s.fresh!==null&&s.fresh<(s.end-s.start)*.2;
      if(mode==='unique'&&(s.unreadable||repeat||seen.has(s.group))||
         mode==='repeat'&&!repeat||mode==='copies'&&s.copies<2||mode==='generated'&&!file.generated||
         mode==='whole'&&!s.whole||mode==='cut'&&s.whole||mode==='clean'&&s.overlay)continue;
      const text=[file.name,file.source,...s.tags,s.text,s.action].join(' ').toLowerCase();
      if(!search.every(t=>text.includes(t)))continue;
      seen.add(s.group);rows.push({file,s,repeat});
    }
    const count=Math.ceil(rows.length/8);
    page=Math.max(0,Math.min(count-1,page));
    $('jcStockTitle').textContent='按画面找素材 · '+info.files+' 个文件 · '+info.groups+' 组画面';
    $('jcStockCount').textContent=info.clips+' 段中有 '+info.copies+' 段库内重复'+
      (info.benchmarkId?'，'+info.overlaps+' 段与当前对标高度重复':'')+
      (info.failed?'，'+info.failed+' 个文件读取失败':'')+'。保留所有原文件。';
    list.replaceChildren();
    const nav=add(list,'div',null,'jc-stock-nav');
    add(nav,'span',rows.length?'找到 '+rows.length+' 段 · 第 '+(page+1)+' / '+count+' 页':'没找到对应画面，可更换筛选条件或添加素材。');
    if(count>1){
      button(nav,'上一页',()=>{page--;paint()}).disabled=page===0;
      button(nav,'下一页',()=>{page++;paint()}).disabled=page===count-1;
    }
    for(const {file,s,repeat} of rows.slice(page*8,page*8+8)){
      const row=add(list,'article',null,'jc-stock-row'),body=add(row,'div');
      const name=add(body,'strong',s.action||s.tags[0]||file.name);
      name.title=file.name;
      add(body,'span',' · '+seconds(s.end-s.start)+' · '+(s.whole?'整段':'画面')+' · '+(file.hasAudio?'有声':'静音'));
      const flags=[s.unreadable&&'读取失败',repeat?'与对标高度重复':s.fresh!==null&&s.fresh<s.end-s.start?'预计不同 '+seconds(s.fresh):'',
        s.copies>1&&'库中同画面 '+s.copies+' 份',file.generated&&'历史成片拆出',s.visualOnly&&'独立演示',s.overlay&&'带字',s.complete===false&&'动作待确认'];
      if(flags.some(Boolean))add(body,'small',flags.filter(Boolean).join(' · '),'jc-stock-warn');
      const detail=add(body,'details');
      add(detail,'summary',file.name+' · '+storyTime(s.start/30)+' 起');
      add(detail,'p',s.text||'暂无画面描述');
      if(s.tags.length)add(detail,'p',s.tags.join(' · '));
      add(detail,'p','来源 '+file.source+' · '+storyTime(s.sourceStart/30)+' 起');
      button(row,'预览',()=>preview(file,s)).disabled=s.unreadable;
    }
  }
  function mount(kinds){
    if($('jcStock'))return;
    const block=document.createElement('details');block.id='jcStock';
    $('libraryPath').after(block);
    add(block,'summary','按画面找素材').id='jcStockTitle';
    const status=add(block,'small');status.id='jcStockCount';status.setAttribute('role','status');
    const bar=add(block,'div',null,'jc-stock-bar');
    const search=add(bar,'input');search.id='jcStockSearch';search.type='search';
    search.placeholder='搜索动作、部位或来源';search.setAttribute('aria-label',search.placeholder);
    function filter(id,title,values){
      const sel=add(bar,'select');sel.id=id;sel.setAttribute('aria-label',title);
      for(const [value,name] of Object.entries(values))sel.add(new Option(name,value));
    }
    filter('jcStockType','内容类型',{'':'全部类型',...kinds});
    filter('jcStockFilter','画面筛选',{'':'全部片段',unique:'去重看新画面',whole:'完整段落',cut:'普通画面',clean:'无带字标记',
      generated:'历史成片拆出',copies:'库内重复',repeat:'与对标高度重复'});
    bar.oninput=()=>{page=0;paint()};
    add(block,'section').id='jcStockList';
  }
  async function open(kinds,type){
    types=kinds;
    mount(kinds);
    const id=++request;
    if(scope!==key()||type){
      scope=key();page=0;
      $('jcStockSearch').value='';$('jcStockType').value=type||'';$('jcStockFilter').value='';
      $('jcStockList').replaceChildren();
    }
    if(type){$('jcStock').open=true;$('jcStock').scrollIntoView({block:'nearest'})}
    if(current&&matches(current))paint();
    else{
      $('jcStockTitle').textContent='按画面找素材';
      $('jcStockCount').textContent='正在本机整理素材，首次整理需要一些时间。';
    }
    try{
      const info=await api('/api/library/stock');
      if(id===request&&scope===key())receive(info);
    }catch(e){if(id===request)$('jcStockCount').textContent='画面索引暂不可用。'+e.message}
  }
  function forecast(panel,result,pick,find){
    const d=result.diagnostics;
    if(!d)return;
    receive(result.inventory);
    panel.classList.toggle('short',result.qualified<result.requested);
    const metrics=add(panel,'div');
    for(const [title,value] of [['保留锁定',seconds(d.lockedFrames)],['首条预计不同',seconds(result.variants[0]?.fresh||0)],
      ['首条预计重复',d.estimate===null?'—':d.estimate.toFixed(2)+'%']])add(add(metrics,'span',title),'b',value);
    const promoted=d.rows.filter(r=>r.reason?.includes('局部换画未达标'));
    if(promoted.length){
      const before=d.withNarration;
      const reason=before&&before.maxFresh<result.replacementBudget.lo?'保留达人原声时最多换 '+seconds(before.maxFresh)+'，达不到目标':'只换插入画面无法满足本批要求';
      add(panel,'p',reason+'。已改用完整达人推荐，声音和字幕一起换。');
    }
    if(d.shortage){
      add(panel,'p','按现有选择，最多有 '+seconds(d.maxFresh)+' 不同，距目标至少差 '+seconds(d.shortage)+'。');
      if(result.replacementBudget.lo>result.source.total-d.lockedFrames)
        add(panel,'small','锁定部分已占 '+d.lockedRepeat.toFixed(2)+'%，仅补素材无法达到当前上限。');
    }else if(d.plannedShortage)add(panel,'p','首条离目标还差 '+seconds(d.plannedShortage)+'，可检查指定素材或补充新的画面。');
    if(result.extra)add(panel,'small','超限版本会单独列出，仍可预览和下载。');
    if(result.requested>1&&result.qualified<result.requested){
      for(const r of d.rows.filter(r=>r.forBatch))add(panel,'small',r.label+'有 '+r.available+' 组候选'+
        (r.eligible<r.available?'，其中最多 '+r.eligible+' 组有望达标':'')+'。如每条都要用不同的完整段，还需 '+r.forBatch+' 组。');
    }
    const fold=add(panel,'details');
    add(fold,'summary','查看各段匹配和缺口');
    for(const r of d.rows){
      const box=add(fold,'section',null,'jc-gap');
      add(box,'strong',storyTime(r.start/30)+' – '+storyTime(r.end/30)+' · '+r.label);
      const info=[r.reason,r.available&&r.available+' 组候选',r.repeated&&'已避开 '+r.repeated+' 个高重复候选',
        r.selected>0&&'首条预计不同 '+seconds(r.selected),r.need].filter(Boolean);
      add(box,'small',info.join(' · '));
      if(!r.locked&&r.available)button(box,'查看候选',()=>pick(r.id));
      if(r.need||r.forBatch)button(box,'在库里找',()=>find(r.kind));
    }
    add(panel,'small','已按画面去重，重复度以合成后的抽帧比对为准。');
  }
  function refresh(){
    current=null;
    if(types&&$('jcAssets')?.open)open(types);
  }
  window.jcStock={open,receive,forecast,refresh};
})();
