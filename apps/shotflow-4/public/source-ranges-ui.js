'use strict';
(()=>{
  const seconds=frames=>(frames/30).toFixed(2)+' 秒';
  const time=f=>storyTime(f/30);
  let key,options={},source,estimate,choose,preview,draft,reviewing=false;
  const busy=()=>renderSubmitting||renderJobActive||reviewing;
  const framework=()=>window.jcFramework?.enabled();
  const rows=()=>framework()?window.jcFramework.blocks(source):[...source.rows,...source.held];
  function sync(){
    if(!$('sourceSummary'))return;
    const next=data.benchmark&&productionMode()==='original'?(framework()?'jingce:blocks-v1:':'jingce:source-v1:')+currentWorkspaceId+':'+data.benchmark.id:'';
    if(next!==key){
      key=next;options={};source=estimate=null;
      if(key)try{
        const saved=JSON.parse(localStorage.getItem(key));
        if(Array.isArray(saved?.ids)&&saved.ids.length)options.ids=saved.ids;
        if(Array.isArray(saved?.music))options.music=saved.music;
      }catch{}
      $('sourcePicker').close();
      $('sourceHeading').textContent=framework()?'视频框架':'原片可替换画面';
      $('sourceTip').textContent=framework()?'勾选可参与替换的片段，取消勾选会保留原画。锁定的镜头始终保留。':'按比例生成，或勾选要完整替换的片段。缺素材时保留原画。';
      $('sourceApply').textContent=framework()?'保存可替换范围':'应用所选区间';
      $('sourceAuto').textContent=$('sourceAutomatic').textContent=framework()?'恢复自动选择':'恢复按比例';
      $('sourceOpen').textContent=framework()?'查看与调整视频框架':'查看全部可替换画面';
      $('sourceReasons').hidden=!!framework();
    }
    $('sourceSummary').hidden=!key;
    $('replacementTarget').disabled=$('targetSlider').disabled=!!options.ids;
    $('replacementTarget').hidden=$('targetSlider').hidden=!!options.ids;
    $('replacementTargetSetting').firstChild.textContent=options.ids?'手动选择画面':'可替换画面目标比例（%）';
    $('sourceAutomatic').hidden=!options.ids;
  }
  function request(strict=false){
    sync();
    if(!key)return;
    const value={...options};
    if(strict&&source&&!(framework()&&source.pending&&!options.ids))value.revision=source.revision;
    return value;
  }
  function save(next){
    if(busy())return;
    if(next.ids&&!$('replacementTarget').checkValidity())$('replacementTarget').value='35';
    options=next;
    localStorage.setItem(key,JSON.stringify(options));
    $('sourcePicker').close();
    invalidate(true);
  }
  function reset(keep,updateMenu){
    sync();
    if(!key)return;
    if(keep){
      if(updateMenu)$('sourceCount').textContent='正在更新本品素材匹配…';
      return;
    }
    source=estimate=null;
    $('sourceCount').textContent='正在读取原片区间…';
    $('sourceOpen').disabled=true;
    $('sourceAnalyze').hidden=true;
    $('sourcePicker').close();
  }
  const stale=()=>options.ids&&(!estimate?.replacementBudget||options.ids.some(id=>!source.rows.some(r=>r.id===id)));
  function status(){
    if(!source)return '正在核对原片，请稍候';
    if(framework()){
      if(stale())return '框架有变化，请重新勾选范围';
      if(source.pending)return '还有 '+source.pending+' 镜待判，生成时自动核对';
      if(!source.baseFrames)return '当前没有可替换画面，请查看锁定和边界';
      return '';
    }
    if(source.pending)return '还有 '+source.pending+' 个镜头待分析';
    if(!source.baseFrames)return '暂无可选画面，查看原画保护原因';
    if(options.ids&&!estimate?.replacementBudget)return '所选区间有变化，请重新勾选';
    return '';
  }
  function receive(result,fast){
    if(!key||!result.source)return;
    source=result.source;estimate=result;
    $('sourceOpen').disabled=false;
    if(framework()){
      const blocks=rows(),locked=blocks.filter(r=>r.locked).length;
      $('sourceOpen').textContent='查看与调整视频框架（'+blocks.length+'）';
      $('sourceAnalyze').hidden=!result.localMode;
      if(result.localMode)$('sourceAnalyze').textContent='AI 识别分段';
      $('sourceCount').textContent=status()||[locked?'锁定覆盖 '+locked+' 段':'',
        options.ids?'已选 '+options.ids.length+' 段':'','候选覆盖 '+seconds(result.matchedFrames??result.potentialFrames??0)].filter(Boolean).join(' · ');
      if($('sourcePicker').open)draw();
      return;
    }
    $('sourceOpen').textContent='查看全部可替换画面（'+source.rows.length+'）';
    $('sourceAnalyze').hidden=!source.pending;
    $('sourceCount').textContent=status()||(fast?'正在匹配本品素材…':
      (options.ids?'所选范围 · ':'')+'素材已匹配 '+seconds(result.matchedFrames??result.potentialFrames)+' · 已复核可用 '+seconds(result.verifiedFrames));
    if($('sourcePicker').open)draw();
  }
  function ready(){
    if(!key)return true;
    if(reviewing){toast('正在分析原片，请稍候');return false}
    if(framework()){
      // Missing local classifications can be completed inside the single production job.
      if(!source||source.pending&&!stale())return true;
      if(status()){toast(status());open();return false}
      if(estimate.noAssets){toast('请先添加或启用本品素材');window.jingceUI.materials();return false}
      return true;
    }
    if(status()){toast(status());if(source)open();return false}
    const available=estimate.reviewableFrames??estimate.phSearch?.ceilingFrames??estimate.matchedFrames;
    if(estimate.noAssets){
      toast('原片范围已保留，请先添加或启用本品素材');
      window.jingceUI.materials();return false;
    }
    if(available!=null&&available<estimate.replacementBudget.lo){
      return confirm('当前可用候选距离验收下限还差 '+seconds(estimate.replacementBudget.lo-available)+'。可以先补素材，或继续检查库内备选。没有安全替换时将保留原画，不交付空成片。继续检查吗？');
    }
    return true;
  }
  function button(title,click){
    const b=document.createElement('button');
    b.type='button';b.className='ghost';b.textContent=title;b.onclick=click;
    return b;
  }
  function selected(){
    const list=source.rows.filter(r=>draft.has(r.id));
    $('sourceSelected').textContent='已选 '+list.length+' 段 · '+seconds(list.reduce((n,r)=>n+r.end-r.start,0));
    $('sourceApply').disabled=!list.length||!framework()&&!!source.pending||busy();
    $('sourceAll').checked=!!list.length&&list.length===source.rows.length;
    $('sourceAll').indeterminate=!!list.length&&!$('sourceAll').checked;
  }
  function playRow(row){
    for(const el of $('sourceRows').children)el.classList.toggle('sourcePlaying',el.dataset.range===row.id);
    const v=$('sourceVideo');v.hidden=false;
    preview(v,data.benchmark.path,row.start/30,row.end/30);
    v.play().catch(()=>{});
  }
  function editScenes(row){
    $('sourcePicker').close();
    $('openShotSettings').click();
    const index=data.scenes.findIndex(s=>Math.round(s.start*30)<row.end&&Math.round(s.end*30)>row.start);
    if(index<0)return;
    showStoryGroup('');
    storyPage=Math.floor(index/8);
    renderStory();
    $('storyMatrixDetails').open=true;
    const field=$('storyboard').querySelector('[data-text="'+index+'"]');
    field?.scrollIntoView({block:'center',inline:'center'});
    field?.focus({preventScroll:true});
  }
  function draw(){
    const list=$('sourceRows'),held=$('sourceHeld');
    list.replaceChildren();held.replaceChildren();
    $('sourceProtected').textContent='保留原画与待确认（'+source.held.length+'）';
    $('sourceReasons').open=!source.rows.length||source.held.some(r=>r.note==='confirm');
    $('sourceAll').disabled=!source.rows.length;
    const selectable=new Set(source.rows.map(r=>r.id));
    let i=0;
    for(const row of rows()){
      i++;
      const item=document.createElement('section'),desc=document.createElement('div'),title=document.createElement('b');
      const label=document.createElement('label'),note=document.createElement('small'),words=document.createElement('span');
      const available=selectable.has(row.id)&&!row.locked;
      const role=row.role==='opening'?'开头':row.role==='ending'?'结尾':'';
      const whole=row.narration?'':row.recommendation&&(row.locked||row.pending||row.status==='未勾选'||row.available===0)?
        (row.locked?'整段保留 · 含已锁定画面':'整段保留'):row.mode==='whole'?'整段替换':'';
      const head=framework()?[String(i).padStart(2,'0'),role&&!row.label?.startsWith(role)?role:'',row.label,whole].filter(Boolean).join(' · '):row.label;
      title.textContent=framework()?head:time(row.start)+' – '+time(row.end)+' · '+head+' · '+seconds(row.end-row.start);
      if(available){
        const box=document.createElement('input');
        box.type='checkbox';box.checked=draft.has(row.id);
        box.onchange=()=>{if(box.checked)draft.add(row.id);else draft.delete(row.id);selected()};
        label.append(box);
      }
      label.append(title);words.textContent=row.text||row.brief||'原片画面';
      if((row.recommendation||row.narration)&&row.text?.length>72){
        const details=document.createElement('details'),summary=document.createElement('summary');
        summary.textContent='查看完整口播';details.append(summary,document.createTextNode(row.text));
        words.replaceChildren(row.text.slice(0,24)+'…'+row.text.slice(-22),details);
      }
      if(row.brief&&row.text&&row.brief!==row.text){
        const details=document.createElement('details'),heading=document.createElement('summary');
        heading.textContent='画面描述';details.append(heading,document.createTextNode(row.brief));words.append(details);
      }
      const status=framework()?window.jcFramework.blockStatus(row):row.status;
      const reason=row.reason&&row.reason!==status&&!(row.locked&&row.reason==='已锁定原画')?row.reason:'';
      const long=framework()&&reason.length>64;
      note.textContent=row.recommendation&&row.locked?'':[status,row.count&&!row.narration?row.count+' 个候选':'',!long&&reason].filter(Boolean).join(' · ');
      if(long){
        const details=document.createElement('details'),heading=document.createElement('summary');
        heading.textContent='查看原因';details.append(heading,document.createTextNode(reason));note.append(details);
      }
      desc.append(label);
      if(framework()){
        const when=document.createElement('small');
        when.textContent=time(row.start)+' – '+time(row.end)+' · '+seconds(row.end-row.start);
        desc.append(when);
      }
      desc.append(words,note);item.append(desc);
      if(row.narration&&row.inserts?.length&&row.status!=='未勾选'){
        const detail=document.createElement('details'),summary=document.createElement('summary');
        summary.textContent='查看可换画面';detail.append(summary);
        for(const s of row.inserts){
          const line=document.createElement('div');
          line.append(button(time(s.start)+' – '+time(s.end)+' · '+s.label,()=>{
            $('sourcePicker').close();choose(s.id);
          }),document.createTextNode(s.available?' '+s.available+' 个候选':' 暂无匹配'));
          detail.append(line);
        }
        desc.append(detail);
      }
      const actions=document.createElement('div');
      item.dataset.range=row.id;
      actions.append(button('看原片',()=>playRow(row)));
      const go=fn=>()=>{$('sourcePicker').close();fn()};
      if(framework())actions.append(button('编辑分镜',()=>editScenes(row)));
      if(available){
        if((estimate.localMode||row.kind!=='creator')&&(!options.ids||options.ids.includes(row.id)))actions.append(button('更换 / 保留',go(()=>choose(row.id))));
        if(['kol','speaker','oneTake'].includes(row.creatorKind)&&row.count)actions.append(button('查看整段',go(()=>window.jingceUI.materials(row.creatorKind))));
        if(row.status==='待校准字幕')actions.append(button('检查分镜',go(()=>$('openShotSettings').click())));
        else if(!row.count&&!['未勾选','保留原段'].includes(row.status))actions.append(button(row.kind==='creator'?'补整段':'补素材',go(()=>window.jingceUI.materials(row.kind==='creator'))));
      }
      if(row.note==='confirm')actions.append(button(available?'撤回确认':'确认纯音乐',()=>{
        const music=new Set(options.music);
        if(!music.has(row.id)&&!confirm('请先看原片，确认这段没有口播或需要保留的文字。替换时保留原声，不添加字幕。'))return;
        if(music.has(row.id))music.delete(row.id);else music.add(row.id);
        save({...options,music:[...music].sort()});
      }));
      item.append(actions);
      (framework()||available?list:held).append(item);
    }
    selected();
  }
  function open(){
    if(!source||busy())return;
    draft=new Set(options.ids||(framework()?source.rows.map(r=>r.id):[]));
    draw();$('sourcePicker').showModal();
  }
  function previewRange(id){
    const row=source&&rows().find(r=>r.id===id);
    if(!row||busy())return;
    open();
    playRow(row);
    const item=[...$('sourceRows').children].find(el=>el.dataset.range===id);
    item?.scrollIntoView({block:'nearest'});
  }
  async function analyze(){
    if(busy()||!source?.pending&&!estimate?.localMode||!confirm('将调用豆包分析未完成的原片镜头，按现有配置计费。不会提交付费去字幕。继续吗？'))return;
    reviewing=true;
    const btn=$('sourceAnalyze');btn.disabled=true;btn.textContent='分析中…';
    try{
      await persistDraft();
      const result=await post('/api/production/source-review',{authorized:true,repeatPolicy:window.jcFramework?.policy(),benchmarkId:data.benchmark.id,creatorSegments:$('creatorSegments').checked});
      toast(result.pending?result.reason||'部分镜头待分析，稍后可继续':'分析完成，正在更新区间');
      invalidate(true);
    }catch(e){toast(e.message)}
    finally{reviewing=false;btn.disabled=false;btn.textContent=framework()?'AI 识别分段':'完成原片分析'}
  }
  function mount(pick,video){
    choose=pick;preview=video;
    $('jcDetails').insertAdjacentHTML('beforebegin',
      '<div id="sourceSummary" hidden><span id="sourceCount" role="status"></span><div><button type="button" id="sourceOpen" disabled>查看全部可替换画面</button><button type="button" id="sourceAutomatic" hidden>恢复按比例</button><button type="button" id="sourceAnalyze" hidden>完成原片分析</button></div></div>');
    document.body.insertAdjacentHTML('beforeend',
      '<dialog id="sourcePicker" class="studio-modal" aria-labelledby="sourceHeading"><div class="studio-head"><h2 id="sourceHeading">原片可替换画面</h2><button type="button" class="ghost" id="sourceClose">关闭</button></div>'+
      '<p id="sourceTip">按比例生成，或勾选要完整替换的片段。缺素材时保留原画。</p><div class="sourceBody"><video id="sourceVideo" hidden controls playsinline></video>'+
      '<div class="sourceScroll"><label><input id="sourceAll" type="checkbox"> 全选可替换画面</label><div id="sourceRows"></div>'+
      '<details id="sourceReasons"><summary id="sourceProtected"></summary><div id="sourceHeld"></div></details></div></div>'+
      '<div class="sourceActions"><span id="sourceSelected"></span><button class="ghost" id="sourceLocks">查看与锁定镜头</button><button class="ghost" id="sourceAuto">恢复按比例</button><button class="primary" id="sourceApply">应用所选区间</button></div></dialog>');
    $('sourceOpen').onclick=open;
    $('sourceAnalyze').onclick=analyze;
    $('sourcePicker').onclose=()=>{const v=$('sourceVideo');v.hidden=true;preview(v)};
    $('sourceClose').onclick=()=>$('sourcePicker').close();
    $('sourceLocks').onclick=()=>{$('sourcePicker').close();$('openShotSettings').click()};
    $('sourceAll').onchange=()=>{draft=new Set($('sourceAll').checked?source.rows.map(r=>r.id):[]);draw()};
    $('sourceApply').onclick=()=>save({...options,ids:framework()&&source.rows.every(r=>draft.has(r.id))?undefined:source.rows.filter(r=>draft.has(r.id)).map(r=>r.id)});
    $('sourceAuto').onclick=$('sourceAutomatic').onclick=()=>save({...options,ids:undefined});
    sync();
  }
  window.sourceUI={mount,reset,request,receive,ready,status,previewRange,rows:()=>source?.rows||[],error:message=>{
    if($('sourceCount'))$('sourceCount').textContent='暂时无法核对 · '+message;
  }};
})();
