'use strict';
(()=>{
  const ui=window.jingceUI={enabled:false,mount,reset,estimate,error,editButton,materials,progress,previewPlan,video};
  const local=()=>!!window.jcFramework?.local();
  let latest,changeNo=0;
  const busy=()=>renderSubmitting||renderJobActive;
  const manual=()=>local()?window.jcFramework.manual():data.plan.filter(s=>s.pickMode);
  const frame=t=>Math.round(t*30);
  const key=r=>frame(r.start)+'-'+frame(r.end);
  const span=r=>storyTime(r.start)+' – '+storyTime(r.end);
  const text=(id,value)=>{$(id).textContent=value};
  const pathName=s=>String(s||'').split(/[\\/]/).pop();
  const sec=f=>(f/30).toFixed(2);
  let menu=[],visible=[],loading=false,editing=false;
  const current=()=>visible[+$('cutRange').value];
  const active=()=>current()?.choices[+$('cutChoice').value];
  const setting=r=>manual().find(s=>key(s.sourceRange)===key(r));
  function mount(){
    if(ui.enabled||!(Number.parseInt(data.version,10)>=11))return;
    ui.enabled=true;
    document.body.classList.add('jingce');
    const header=document.querySelector('.production-header');
    header.querySelector('div').innerHTML='<div style="font-size:11px;font-weight:600;letter-spacing:0.08em;color:#94a3b8;text-transform:uppercase;margin-bottom:4px;">BENCHMARK FISSION · V3.0</div><h1 style="font-size:24px;font-weight:700;color:#0f172a;margin:0;letter-spacing:0;">对标智能裂变</h1>';
    header.querySelector('.status').before(Object.assign(document.createElement('div'),{id:'jcTabs',
      innerHTML:'<button type="button" aria-current="page">生成视频</button><button id="jcVideos">我的成片</button><button id="jcMedia">素材库</button><details id="jcMore" hidden><summary>更多</summary></details>'}));
    $('jcMore').append(document.querySelector('aside nav'));
    $('jcVideos').onclick=()=>$('openLibrary').click();
    $('jcMedia').onclick=materials;
    document.addEventListener('click',e=>{if(!$('jcMore').contains(e.target))$('jcMore').open=false});
    $('originalLabel').insertAdjacentHTML('afterend','<select aria-label="切换对标视频" id="jcRefs" hidden></select>');
    $('jcRefs').onchange=switchReference;
    references();
    $('materialScope').closest('label').hidden=true;
    text('productionTitle','生成设置');
    const card=$('capacity');
    card.insertAdjacentHTML('beforebegin','<details id="jcDetails" class="jc-fold"><summary><span id="jcForecast" role="status">正在检查素材…</span>预估明细</summary><div id="jcPanel"></div></details>');
    $('jcDetails').append(card);
    $('autoChecks').insertAdjacentHTML('beforebegin','<details id="jcOptions" class="jc-fold"><summary>更多设置</summary></details>');
    for(const el of [$('matchingStrategy').closest('label'),$('phIntake'),$('differencePolicy'),$('autoChecks')])if(el)$('jcOptions').append(el);
    $('jcOptions').querySelector('summary').insertAdjacentHTML('afterend','<label class="jc-creator"><input type="checkbox" id="creatorSegments" checked>明星、KOL / KOC、一镜到底整段替换</label><p>同类整段替换，保留新段原声、字幕和 BGM。按原片区间计比例，成片时长可变。</p>');
    $('creatorSegments').onchange=()=>$('variantCount').dispatchEvent(new Event('change'));
    $('jcOptions').insertAdjacentHTML('beforeend','<p id="jcFeeText">先匹配本品素材库，缺口再用 AI 复核。AI 复核和成片质检按量计费，付费去字幕需按批确认。</p>');
    $('jcOptions').insertAdjacentHTML('afterend','<p id="jcNote" hidden>本批已允许付费去字幕，可在更多设置中关闭。</p>');
    const paid=$('phAutoIntake');
    if(paid){
      const showFee=()=>{$('jcNote').hidden=!paid.checked};
      paid.addEventListener('change',showFee);showFee();
    }
    window.jcResults.mount();
    $('renderPreview').insertAdjacentHTML('afterend','<button type="button" class="ghost" id="jcEdit">更换画面</button>');
    $('jcEdit').onclick=()=>pick();
    const count=$('variantCount');
    const ref=data.benchmark?.id;
    const settings=ref&&'jingce:11:'+currentWorkspaceId+':'+ref;
    const last=data.jobs?.find(j=>j.benchmarkId===ref&&j.recipe&&!j.legacy&&!j.previewOnly)?.recipe;
    const target=$('replacementTarget');
    if(settings){
      const savedTarget=Number(localStorage.getItem(settings+':target')||last?.target);
      const savedCount=Number(localStorage.getItem(settings+':count')||last?.count);
      if(Number.isInteger(savedTarget)&&savedTarget>=20&&savedTarget<=100&&target.valueAsNumber!==savedTarget){
        target.value=savedTarget;target.dispatchEvent(new Event('input'));
      }
      if(Number.isInteger(savedCount)&&savedCount>=1&&savedCount<=Number(count.max||500))count.value=savedCount;
      for(const [field,element] of [['target',target],['count',count]])element.addEventListener('change',()=>{
        if(data.benchmark?.id===ref&&element.checkValidity())localStorage.setItem(settings+':'+field,element.value);
      });
    }
    count.insertAdjacentHTML('afterend','<span id="jcCounts"><button type="button">1 条</button><button type="button">5 条</button><button type="button">10 条</button></span>');
    function counts(){
      for(const b of $('jcCounts').children)b.setAttribute('aria-pressed',parseInt(b.textContent)===count.valueAsNumber);
    }
    for(const b of $('jcCounts').children)b.onclick=e=>{
      e.preventDefault();if(busy()||count.disabled)return;
      count.value=parseInt(b.textContent);for(const name of ['input','change'])count.dispatchEvent(new Event(name,{bubbles:true}));
    };
    count.addEventListener('input',counts);counts();
    window.jcFramework?.mount();
    window.sourceUI?.mount(pick,video);
    document.body.insertAdjacentHTML('beforeend',
      '<dialog id="jcAssets" class="studio-modal"><div class="studio-head"><h2>素材库</h2><button class="ghost">关闭</button></div></dialog>'+
      '<dialog id="jcChooser" class="studio-modal"><div class="studio-head"><h2>更换画面</h2><button class="ghost">关闭</button></div>'+
      '<p id="jcInfo"></p><label>原片时间段<select id="cutRange"></select></label><p id="jcQuote"></p>'+
      '<div id="jcLocalEdit" hidden><label>内容类型<select id="jcKind"></select></label><label>声音<select id="jcSound"><option value="auto">自动</option><option value="original">对标原声</option><option value="material">素材原声 · 保留整段</option></select></label></div>'+
      '<div id="jcInserts" hidden></div>'+
      '<div class="jcFilms"><div>原片<video id="cutOriginal" preload="metadata" controls playsinline></video></div><div><span id="jcCandidateHeading">候选画面</span><video id="cutReplacement" preload="metadata" muted controls playsinline></video></div></div>'+
      '<label>本品素材<select id="cutChoice"></select></label><p id="jcReason"></p><div class="jcButtons">'+
      '<button id="jcAuto" class="ghost">自动选择</button><button id="jcKeep" class="ghost">保留原画</button><button id="jcPin" class="primary">指定这段素材</button></div></dialog>');
    for(const id of ['jcAssets','jcChooser']){
      const dialog=$(id);dialog.querySelector('button').onclick=()=>dialog.close();
      dialog.addEventListener('close',()=>dialog.querySelectorAll('video').forEach(v=>v.pause()));
    }
    $('jcChooser').addEventListener('cancel',e=>{if(editing)e.preventDefault()});
    $('jcKind').onchange=$('jcSound').onchange=changeMatch;
    $('cutRange').onchange=selectRow;$('cutChoice').onchange=selectVideo;
    for(const [id,mode] of [['jcAuto','auto'],['jcKeep','keep'],['jcPin','pin']])$(id).onclick=()=>apply(mode);
    const open=window.openFinishedIntake;
    if(open)window.openFinishedIntake=(...args)=>{materials();open(...args)};
    window.jcQuick?.mount();
    updateEdit();
  }
  function materials(whole=false,filter){
    const dialog=$('jcAssets');
    if(!dialog||dialog.open)return;
    const pane=document.querySelector('.card.library'),place=document.createComment('产品素材库');
    pane.before(place);dialog.append(pane);
    dialog.onclose=()=>place.replaceWith(pane);
    dialog.showModal();
    if(local())window.jcStock?.open(kinds,filter);
    const archive=$('wholeArchive');
    const takes=whole==='oneTake'?$('singleTakeLibrary'):whole==='kol'?$('takeLibrary'):whole==='speaker'?$('speakerLibrary'):null;
    if(takes){takes.open=true;takes.scrollIntoView({block:'nearest'})}
    else if((whole===true||['kol','speaker','oneTake'].includes(whole))&&archive){archive.open=true;archive.scrollIntoView({block:'nearest'})}
  }
  async function references(){
    try{
      const {items}=await api('/api/studio/references');
      const picker=$('jcRefs');
      picker.replaceChildren(...items.map(r=>{
        const o=new Option(r.name+'  ·  '+fmt(r.seconds)+'  ·  锁定 '+r.locked+' 处',r.id,false,r.current);
        o.disabled=!r.available;return o;
      }));
      picker.hidden=!items.length||(items.length===1&&items[0].current);
      if(items.length&&!items.some(r=>r.current)){
        const option=new Option(data.benchmark?.name||'选择已有对标',data.benchmark?.id||'',true,true);
        option.disabled=true;picker.prepend(option);picker.selectedIndex=0;
      }
      $('originalLabel').hidden=!picker.hidden;
    }catch(e){toast('对标列表读取失败 · '+e.message)}
  }
  async function switchReference(){
    const picker=$('jcRefs'),id=picker.value;
    picker.value=data.benchmark?.id||'';
    if(!id||id===data.benchmark?.id)return;
    if(busy()||editing)return toast('任务结束后可切换对标');
    if(window.hasUnsavedTranscriptEdit?.())return toast('请先保存整理稿');
    picker.disabled=true;
    try{
      if(data.benchmark)await persistDraft();
      switchingProduct=true;
      await post('/api/studio/references',{id,current:data.benchmark?.id,workspace:currentWorkspaceId});
      const url=new URL(location.href);url.search='';url.searchParams.set('workspace',currentWorkspaceId);url.searchParams.set('product',currentProductName);
      location.replace(url);
    }catch(e){switchingProduct=false;picker.disabled=false;toast(e.message)}
  }
  function progress(job,running){
    if(!ui.enabled)return;
    const s=job.result?.stats;
    window.jcResults.update(job,running);
    $('jcRefs').disabled=running;
    $('jcEdit').disabled=running;
    if(!running)return;
    if(job.localMode){
      text('jcForecast','正在本机生成');
      text('jcPanel',job.message||'准备中');return;
    }
    text('jcForecast','正在检查素材');
    const panel=$('jcPanel');panel.hidden=false;
    const limit=s?.replacementBudget?.lo??s?.phSearch?.minimumFrames;
    const count=s?.ai?.requests??s?.requests?.calls;
    const frames=s?.verifiedFrames;
    const note=limit&&Number.isFinite(frames)?
      '已审可排 '+sec(frames)+' 秒 / 验收下限 '+sec(limit)+' 秒'+(frames>=limit?' · 等待成片复核':' · 还差 '+sec(limit-frames)+' 秒'):'正在核对当前原片和素材…';
    panel.textContent=note;
    if(count!=null){
      const status=document.createElement('small');
      status.textContent='本批模型请求 '+count+' 次 · 动作通过 '+Number(s.passed||0)+' 个 · 以成片复审结果为准';
      panel.append(status);
    }
  }
  function updateEdit(){
    if(!ui.enabled)return;
    text('jcEdit',manual().length?'更换画面 · 已指定 '+manual().length:'更换画面');
  }
  function reset(keepMenu=false){
    if(!ui.enabled)return;
    if($('jcRefs').value!==(data.benchmark?.id||''))references();
    updateEdit();
    if(!keepMenu){menu=[];latest=null}
    loading=!keepMenu;
    const smart=data.benchmark&&productionMode()==='original'&&matchingStrategy()==='adaptive';
    $('jcPanel').hidden=!smart;
    $('jcForecast').classList.remove('short');
    text('jcForecast',busy()?'正在处理视频…':'正在检查素材…');
    $('jcDetails').hidden=!data.benchmark||productionMode()!=='original';
    text('jcPanel',busy()?'生成中，进度见下方':'正在核对画面、锁定区间与目标时长…');
    if(!smart)loading=false;
  }
  function error(message){
    if(!ui.enabled)return;
    $('jcForecast').classList.add('short');
    $('jcPanel').classList.add('short');
    loading=false;text('jcForecast','暂时无法预估');text('jcPanel','预估暂不可用 · '+message);
  }
  function add(parent,tag,content){
    const el=document.createElement(tag);
    el.textContent=content;parent.append(el);return el;
  }
  function showNeeds(info,band){
    const panel=$('jcPanel');
    function row(parent,r){
      const section=add(parent,'section','');
      section.className='jcNeed';
      const play=add(section,'button','看原片');
      play.type='button';play.className='ghost';
      play.setAttribute('aria-label','看原片 '+storyTime(r.start/30)+' '+r.title);
      play.onclick=()=>window.sourceUI.previewRange(r.id);
      if(['kol','oneTake'].includes(r.creatorKind)&&r.count){
        const view=add(section,'button','查看整段');
        view.type='button';view.className='ghost';view.onclick=()=>materials(r.creatorKind);
      }else if(r.kind==='creator'&&!r.count){
        const supply=add(section,'button','补整段');
        supply.type='button';supply.className='ghost';supply.onclick=()=>materials(true);
      }
      add(section,'strong',(r.essential?'必须整换 · ':'')+r.title+' · '+(r.kind==='creator'?'原片 ':'')+sec(r.frames)+' 秒');
      add(section,'small',span({start:r.start/30,end:r.end/30})+(r.joined?' · 手动合并':'')+(r.action?' · '+r.action:''));
      const status=r.status==='待校准字幕'?'先校准原片字幕':r.status;
      const matches=r.count?'有 '+r.count+' 个候选，需复核':
        r.whole?'暂无匹配，需 1 组可连续使用 '+sec(r.frames)+' 秒的完整素材':'暂无匹配，按原片动作查找素材';
      add(section,'small',r.kind==='creator'?(r.count?'有 '+r.count+' 组候选，生成时复核前后衔接':'需补 1 组完整的 '+r.title+' 素材')+'，时长可不同。':status+' · '+matches);
      if(r.essential){
        add(section,'small','跳过这段，其他画面最多只能换 '+sec(r.other)+' 秒，达不到下限。'+
          (r.alone?'若只换这段，比例为 '+(r.frames*100/band.baseFrames).toFixed(2)+'%'+
            (r.frames>band.hi?'，需按完整动作复审。':'，仍需成片复审。'):
            r.frames>band.wholeHi?'整段超出允许范围，需先检查分段。':''));
      }
    }
    const [first,...rest]=info.pending;
    if(!first)return;
    row(panel,first);
    if(rest.length){
      const more=add(panel,'details','');
      add(more,'summary','其他待核对画面（'+rest.length+'）');
      for(const r of rest)row(more,r);
    }
  }
  function estimate(result,fast){
    if(!ui.enabled)return;
    loading=false;
    if(result.editMenu)menu=result.editMenu;
    if(result.localMode){
      latest=result;
      text('jcForecast',window.jcQuick.forecast(result));
      $('jcForecast').classList.toggle('short',result.qualified<result.requested);
      const panel=$('jcPanel');panel.replaceChildren();
      const selected=result.source.rows.filter(r=>r.status!=='未勾选');
      const n=selected.filter(r=>r.available>0).length;
      add(panel,'strong','已匹配 '+n+' / '+selected.length+' 段 · 本机处理');
      if(result.diagnostics&&window.jcStock){
        window.jcStock.forecast(panel,result,pick,kind=>materials(false,kind));
      }else add(panel,'p','预排按素材来源与位置估算，下载前以成片抽帧比对为准。');
      if(data.benchmark?.preparation?.localCutsOnly&&data.benchmark.preparation.subtitles==='audio')
        add(panel,'p','换画字幕沿用本机口播识别稿，可在「字幕辅助校对」中读取原片字幕。');
      if(result.count<result.requested)add(panel,'p','还差 '+(result.requested-result.count)+' 条，可调整类型、选用范围或添加同类素材。');
      if(result.count<result.requested||result.extra){
        const supply=add(panel,'button','补充素材');
        supply.type='button';supply.className='ghost';supply.onclick=()=>materials();
      }
      if(!result.diagnostics)for(const r of result.source.rows.filter(r=>!r.available&&r.status!=='未勾选')){
        const btn=add(panel,'button',storyTime(r.start/30)+' · '+r.label+' · '+r.status);
        btn.type='button';btn.className='ghost';btn.onclick=()=>pick(r.id);
      }
      return;
    }
    if(window.jcFramework?.enabled()){
      const panel=$('jcPanel'),source=result.source;
      const target=Number($('variantCount').value),projected=result.projectedCount||0;
      const pending=source?.pending||result.pendingStoryCount||0;
      const floor=result.minimumFrames??result.replacementBudget?.lo;
      const coverage=result.reviewableFrames??result.phSearch?.ceilingFrames??result.matchedFrames??result.potentialFrames;
      const gap=Number.isFinite(floor)&&Number.isFinite(coverage)?Math.max(0,floor-coverage):0;
      const available=window.jcFramework.selectedFrames(source,result.replacementBudget?.selection);
      const impossible=!pending&&Number.isFinite(available)&&available<floor;
      const needReview=Number.isFinite(result.verifiedFrames)&&Number.isFinite(floor)?Math.max(0,floor-result.verifiedFrames):0;
      const reason=result.disk?.ok===false?'磁盘空间不足':result.noAssets?'请先添加本品素材':
        result.stopReason?result.stopReason.split(/[，。]/)[0]:!result.replacementBudget&&source?window.sourceUI.status():
        pending?'生成时补判 '+pending+' 个镜头':impossible?'可选范围不足，请检查分段或锁定':
        gap?'还缺 '+sec(gap)+' 秒可用画面':projected?'已预排 '+projected+' / '+target+' 条':
        needReview?'还有 '+sec(needReview)+' 秒候选需通过复核':'还需核对可用组合';
      text('jcForecast',reason);
      $('jcForecast').classList.toggle('short',!fast&&projected<target);
      panel.classList.toggle('short',Boolean(gap||impossible||result.stopReason||needReview));
      panel.replaceChildren();
      if(!source)return;
      if(Number.isFinite(floor)){
        const list=add(panel,'div','');
        for(const [name,n] of [['每条至少换',floor],['可选范围',available],['已审可组合',result.verifiedFrames]]){
          const item=add(list,'span',name);add(item,'b',Number.isFinite(n)?sec(n)+' 秒':'待核对');
        }
      }
      const label=result.stopReason||(impossible?'即使全部替换也差 '+sec(floor-available)+' 秒，可解锁更多画面或提高重复度上限。':
        pending?'先按已识别画面预估，生成时再核对待判片段。':
        projected<target?'优先用本地素材，缺少可用组合时再审候选。':'预排结果仍需通过成片检查。');
      add(panel,'p',label);
      const scarce=target>1?result.scarceWindows||[]:[];
      const shortages=new Map(scarce.map(r=>[r.start+'-'+r.end,r]));
      const missing=window.jcFramework.blocks(source).filter(r=>!r.locked&&r.status!=='未勾选'&&
        (shortages.has(r.id)||r.pending||r.count===0||r.reason&&/不安全|缺|待判|边界/.test(r.reason)));
      const rank=r=>shortages.has(r.id)?0:r.count===0&&r.status!=='保留原段'?1:r.pending?3:2;
      missing.sort((a,b)=>rank(a)-rank(b)||b.end-b.start-(a.end-a.start));
      for(const r of missing.slice(0,3)){
        const item=add(panel,'section','');item.className='jcNeed';
        const play=add(item,'button','看原片');play.type='button';play.className='ghost';
        play.onclick=()=>window.sourceUI.previewRange(r.id);
        add(item,'strong',storyTime(r.start/30)+'–'+storyTime(r.end/30)+' · '+r.label);
        const shortage=shortages.get(r.id);
        if(shortage){
          add(item,'small','当前有 '+shortage.origins+' 个来源，建议补充'+(r.mode==='whole'?'同类完整片段，时长可不同':'不同画面')+'。');
          continue;
        }
        const status=window.jcFramework.blockStatus(r);
        const note=r.reason||r.brief||r.text||'';
        add(item,'small',[status,note.length>58?note.slice(0,58)+'…':note,
          r.mode==='whole'&&status==='待补素材'?'同类完整段，时长可不同':''].filter(Boolean).join(' · '));
      }
      return;
    }
    if(result.source&&!result.replacementBudget){
      const message=window.sourceUI.status();
      text('jcForecast',message);text('jcPanel','可展开全部区间查看镜头与保护原因。');
      $('jcForecast').classList.add('short');return;
    }
    if(fast){
      text('jcForecast','正在核对可用素材…');
      text('jcPanel',result.replacementBudget?'正在核对已复核可用时长与成片数量…':
        '初筛可换 '+sec(result.potentialFrames)+' 秒，正在扣除重复和退回片段…');return;
    }
    if(result.replacementBudget?.baseFrames===0){
      text('jcForecast','还没有可替换的画面');
      $('jcPanel').classList.add('short');
      text('jcPanel','当前没有可替换画面，检查锁定区间或补充匹配素材后再生成。');return;
    }
    const ceiling=result.reviewableFrames??result.phSearch?.ceilingFrames??result.matchedFrames??result.potentialFrames;
    const gap=Math.max(0,result.minimumFrames-ceiling);
    const partial=result.pendingStoryCount>0;
    const missing=Math.max(0,result.minimumFrames-result.verifiedFrames);
    const info=!partial&&gap&&window.explainShortfall?.(result,data.scenes);
    const band=result.replacementBudget;
    const label=band?.manual?'所选画面':' '+band?.target+'% 目标';
    const note=partial?'还有 '+result.pendingStoryCount+' 镜等待分析':info?
      '距'+label+'还差 '+sec(info.need)+' 秒'+
        (band.manual?'':'，距验收下限还差 '+sec(info.minimum)+' 秒')+'。'+
        (ceiling>result.verifiedFrames?'计入待审候选后，距下限仍差 '+sec(gap)+' 秒。':''):gap?
      '计入候选后，距验收下限还差 '+sec(gap)+' 秒':missing?
      '还需通过 '+sec(missing)+' 秒复核，生成时优先检查':'已预排 '+result.projectedCount+' 条，最终以成片复审为准';
    const blocked=result.disk?.ok===false;
    $('jcForecast').classList.toggle('short',blocked||!!gap||!!missing);
    text('jcForecast',blocked?'磁盘空间不足':info?'距'+label+'还差 '+sec(info.need)+' 秒':gap?'距验收下限还差 '+sec(gap)+' 秒':
      missing?'还有 '+sec(missing)+' 秒画面待检查':result.projectedCount?'预计可试剪 '+Number(result.projectedCount)+' 条，生成后复审':'需要再检查素材');
    $('jcPanel').classList.toggle('short',!!gap);
    $('jcPanel').innerHTML='<div><span>验收下限<b>'+sec(result.minimumFrames)+' 秒</b></span><span>可替换共<b>'+sec(result.replacementBudget?.baseFrames??ceiling)+' 秒</b></span><span>已复核可用<b>'+sec(result.verifiedFrames)+' 秒</b></span></div><p>'+esc(note)+'</p>';
    if(!result.phSearch&&!result.replacementBudget)$('jcPanel').children[0].children[1].firstChild.textContent='初筛覆盖';
    const stock=result.batchSupply;
    const bottlenecks=result.scarceWindows||[];
    if(bottlenecks.length){
      const time=f=>Math.floor(f/1800)+':'+String(Math.floor(f/30)%60).padStart(2,'0');
      const min=bottlenecks[0].required==='minimum';
      const times=bottlenecks.filter(p=>p.required===bottlenecks[0].required&&p.capacity===bottlenecks[0].capacity)
        .slice(0,3).map(p=>time(p.start)+'–'+time(p.end)+'（'+p.origins+' 个来源）');
      add($('jcPanel'),'small','按当前候选和复用限制，'+(min?'达到验收下限':'换满目标 '+band.target+'%')+
        '最多 '+bottlenecks[0].capacity+' 条。优先补 '+times.join('、')+'。'+(min?'':'允许浮动时可另排。'));
    }else if(stock?.shortTakes>0){
      const shots=stock.uniqueTakes;
      add($('jcPanel'),'small','只算已复核的普通画面，最多 '+sec(stock.ordinaryFrames)+' 秒，每条还差至少 '+sec(stock.additionalFrames)+
        ' 秒。可先复核其他普通镜头。若只靠整段补足，同一整段每批只用一次，目前有 '+shots+' 段，至少还需 '+stock.shortTakes+' 段通过复核。');
    }
    const q=result.phSearch;
    if(q?.picturePlan){
      const info=document.createElement('small');
      const next=result.priority?.targets||[];
      info.textContent='已用实际素材抽帧查重 · 复用 '+Number(q.reused||0)+' 条审核记录'+
        (q.restoredCuts?' · 找回 '+Number(q.restoredCuts)+' 个已审剪点':'')+
        (q.collapsedCuts?' · 合并 '+Number(q.collapsedCuts)+' 个相近剪点':'')+
        (next.length?' · 下一轮优先检查 '+next.length+' 段':'');
      $('jcPanel').append(info);
    }
    if(Number($('variantCount').value)>1&&band&&result.source?.rows?.some(r=>
      r.kind==='creator'&&r.status!=='未勾选'&&r.end-r.start>=band.lo&&band.baseFrames-(r.end-r.start)<band.lo)){
      add($('jcPanel'),'small','一组整段只算 1 处差异。批量成片两两至少要有 3 处动作不同，差异时长至少 12 秒。建议再准备其他位置的素材。');
    }
    if(info&&info.pending.length)showNeeds(info,band);
    else if(gap&&result.gaps?.length){
      const g=result.gaps.find(g=>g.type!=='复核库内备选'&&!g.alternatives);
      if(g){
        const line=document.createElement('small');
        const joined=data.scenes.some(s=>s.contentJoinSource==='manual'&&s.contentJoin&&frame(s.start)>frame(g.start)&&frame(s.start)<frame(g.end));
        line.textContent=g.creator?span(g)+' · '+g.type+' · 时长可不同':span(g)+' · '+(joined?'手动合并，需连续 ':'需完整 ')+g.minSeconds+' 秒 · '+(g.goal||g.text||g.type).slice(0,36);
        $('jcPanel').append(line);
      }
    }
  }
  function editButton(row,t){
    if(!ui.enabled||!t.benchmarkId)return;
    if(t.benchmarkId!==data.benchmark?.id){
      const button=document.createElement('button');
      button.textContent='打开对标';
      button.onclick=async()=>{
        await references();
        const option=Array.from($('jcRefs').options).find(o=>o.value===t.benchmarkId&&!o.disabled);
        if(!option){button.textContent='对标已移走';return}
        if($('vault').open)$('vault').close();
        $('jcRefs').value=t.benchmarkId;
        await switchReference();
      };
      row.querySelector('.studio-links').append(button);return;
    }
    const button=document.createElement('button');button.textContent='更换画面';
    button.onclick=()=>{if($('vault').open)$('vault').close();pick()};
    row.querySelector('.studio-links').append(button);
  }
  function previewPlan(){
    if(!local()||!latest?.variants.length)return toast('暂无可预览的本地方案，请查看预估明细');
    let dialog=$('jcPlan');
    if(!dialog){
      dialog=document.createElement('dialog');dialog.id='jcPlan';dialog.className='studio-modal';
      dialog.innerHTML='<div class="studio-head"><h2>本地预排</h2><button class="ghost">关闭</button></div><select aria-label="选择预排版本"></select><div class="jc-plan-rows"></div>';
      dialog.querySelector('button').onclick=()=>dialog.close();document.body.append(dialog);
    }
    const list=dialog.lastElementChild,select=dialog.querySelector('select');
    select.replaceChildren(...latest.variants.map((v,i)=>new Option('视频 '+(i+1)+' · 换画 '+sec(v.changed)+' 秒'+
      (v.fresh!=null?' · 预计不同 '+sec(v.fresh)+' 秒 · 重复 '+(100-v.fresh*100/latest.source.total).toFixed(2)+'%':'')+
      ' · '+(v.met?'预估达标':'预估超限'),i)));
    select.onchange=()=>{
      list.replaceChildren();
      for(const p of latest.variants[+select.value].choices){
        const row=menu.find(r=>r.id===p.block),c=row?.choices.find(x=>x.id===p.asset&&frame(x.start)===frame(p.start))||
          row?.choices.find(x=>x.id===p.asset&&x.min<=p.start&&x.max>=p.start);
        if(!c)continue;
        const b=add(list,'button',storyTime(row.start)+' · '+row.label+' · '+(row.audioSource==='material'?'素材原声':'对标原声')+
          (p.fresh!=null?' · 预计不同 '+sec(p.fresh)+' 秒':'')+' · '+c.name);
        b.className='ghost';b.onclick=()=>{dialog.close();pick(row.id,c)};
      }
    };
    select.onchange();dialog.showModal();
  }
  function pick(wanted,suggested){
    if(busy()||editing)return toast('本批完成后可以换画面');
    if(!data.benchmark)return toast('请先选择原片');
    if(productionMode()!=='original'||matchingStrategy()!=='adaptive'){
      $('jcOptions').open=true;return toast('请在原片模式下选择 AI 智能编排');
    }
    const map=new Map(menu.map(r=>[key(r),r]));
    for(const row of window.sourceUI?.rows()||[]){
      if(row.status==='未勾选')continue;
      if(!map.has(row.id))map.set(row.id,{start:row.start/30,end:row.end/30,brief:row.text||row.brief||row.label,
        reason:row.reason||'暂无可手动指定的素材，可先保留原画或补素材。',choices:[]});
    }
    for(const s of manual()){
      if(!map.has(key(s.sourceRange)))map.set(key(s.sourceRange),{...s.sourceRange,brief:s.text||'已手动设置',choices:[]});
    }
    visible=[...map.values()].sort((a,b)=>a.start-b.start);
    if(!visible.length){
      if(loading)return toast('正在读取可选画面，请稍后再试');
      $('jcDetails').open=true;
      return toast('没有可安全替换的候选，请查看素材缺口和锁定区间');
    }
    $('cutRange').replaceChildren(...visible.map((r,i)=>new Option(span(r)+' · '+(setting(r)?setting(r).pickMode==='keep'?'保留原画':'已指定':
      r.narration?'达人推荐整段':r.parentId?'仅换画面 · '+r.label:r.choices.length+' 个候选')+'　'+String(r.brief||'').slice(0,28),i)));
    text('jcInfo','调整当前对标的下一次生成。已导出的文件保持不变。');
    const index=visible.findIndex(r=>key(r)===wanted);
    if(index>=0)$('cutRange').selectedIndex=index;
    selectRow();
    if(suggested){
      $('cutChoice').selectedIndex=current().choices.indexOf(suggested);
      selectVideo();
    }
    $('jcChooser').showModal();
  }
  function video(el,file,start,end){
    el.pause();el.removeAttribute('src');el.onloadedmetadata=null;el.ontimeupdate=null;
    if(file){
      el.src=media(file);
      el.onloadedmetadata=()=>{el.currentTime=start};
      el.ontimeupdate=()=>{if(el.currentTime>=end&&!el.paused)el.pause()};
      el.onplay=()=>{if(el.currentTime>=end||el.currentTime<start-.02)el.currentTime=start};
    }
    el.load();
  }
  const kinds={unknown:'待标类型',hook:'开头',pain:'痛点',product:'产品展示',demo:'使用演示',proof:'功能测试',result:'妆效展示',compare:'前后对比',cta:'转化',star:'明星推荐',kol:'KOL / KOC',oneTake:'一镜到底',speaker:'独立口播',music:'配乐画面'};
  function editFor(r){
    const edits={...window.jcFramework.edits()};
    if(r.parentId){
      delete edits[key(r)];
      if(edits[r.parentId]?.audio==='material')delete edits[r.parentId];
    }else edits[key(r)]={type:r.narration?undefined:$('jcKind').value||undefined,audio:$('jcSound').value};
    return edits;
  }
  function otherPicks(r,whole){
    return manual().filter(s=>{
      const k=key(s.sourceRange);
      if(k===key(r)||r.parentId===k&&s.pickMode==='pin')return false;
      return !(whole&&s.pickMode==='pin'&&frame(s.sourceRange.start)>=frame(r.start)&&frame(s.sourceRange.end)<=frame(r.end));
    });
  }
  async function changeMatch(){
    const r=current(),k=key(r),seq=++changeNo;
    const body=window.jcFramework.current(true);
    body.edits=editFor(r);body.manual=otherPicks(r,r.narration&&$('jcSound').value==='material');
    $('jcPin').disabled=$('jcAuto').disabled=$('cutChoice').disabled=true;
    text('jcReason','正在本机重新匹配…');
    try{
      const result=await post('/api/production/estimate',body);
      if(seq!==changeNo)return;
      const updated=result.editMenu.find(m=>m.id===k);
      if(!updated)throw Error('当前镜头已锁定，请先恢复自动选择');
      visible[+$('cutRange').value]=updated;
      related(updated);
      fillChoices(updated,setting(r));$('jcAuto').disabled=false;
    }catch(e){if(seq===changeNo)text('jcReason',e.message)}
  }
  function related(r){
    const list=$('jcInserts');list.replaceChildren();
    list.hidden=!(r.narration||r.parentId);
    if(list.hidden)return;
    const jump=(i,label)=>{
      const b=add(list,'button',label);b.type='button';b.className='ghost';
      b.onclick=()=>{$('cutRange').selectedIndex=i;selectRow()};
    };
    if(r.parentId){
      add(list,'span','仅更换画面，保留整段原声和字幕。');
      const i=visible.findIndex(v=>v.id===r.parentId);
      if(i>=0)jump(i,'返回达人整段');
    }else{
      add(list,'span',r.treatment==='inserts'?'已保留完整口播。可单独更换以下画面。':
        r.treatment==='whole'?'本段会使用新素材的完整画面、口播和字幕。':'本段保留原画和原声。');
      for(const [i,v] of visible.entries())if(v.parentId===r.id&&v.choices.length)jump(i,span(v)+' · '+v.label);
    }
  }
  function selectRow(){
    changeNo++;
    const sel=$('jcLocalEdit');sel.hidden=!local();
    if(local()){
      // Only saved edits carry over when switching back to a segment.
      const saved=menu.find(m=>key(m)===key(current()));
      if(saved)visible[+$('cutRange').value]=saved;
      const edit=window.jcFramework.edits()[key(current())];
      const star=!!current().recommendation,parent=!!current().narration,slot=!!current().parentId;
      $('jcKind').disabled=star||parent||slot;
      $('jcSound').disabled=star||slot;
      $('jcSound').replaceChildren(...(parent?['自动 · 优先保留口播','保留口播，只换插入画面','整段更换画面和声音']:
        ['自动','对标原声','素材原声 · 保留整段']).map((label,i)=>new Option(label,['auto','original','material'][i])));
      $('jcKind').replaceChildren(new Option('自动 · '+(current().label||'按现有标签'),''),...Object.entries(kinds).map(([k,v])=>new Option(v,k)));
      $('jcKind').value=star?'star':parent?'kol':slot?current().kind:edit?.type||'';
      $('jcSound').value=star?'material':slot?'original':edit?.audio||'auto';
    }
    const r=current(),s=setting(r);
    related(r);
    const quote=r.quote?.trim();
    text('jcQuote',r.narration&&quote?(quote.length>48?quote.slice(0,26)+' … '+quote.slice(-18):quote):r.brief);
    video($('cutOriginal'),data.benchmark.path,r.start,r.end);
    fillChoices(r,s);
  }
  function fillChoices(r,s){
    $('cutChoice').disabled=false;
    $('cutChoice').replaceChildren(...r.choices.map((c,i)=>{
      const a=c.path?c:planAsset(c.id);
      const label=a?.source?.name||a?.name||pathName(a?.path)||'素材已移走';
      const o=new Option((i+1)+' · '+storyTime(c.start)+' 起 · '+(c.seconds?c.seconds.toFixed(2)+' 秒 · '+(!c.hasAudio?'静音 · ':''):'')+label,i,false,!!s&&s.assetId===c.id&&frame(s.sourceStart)===frame(c.start));
      if(c.risk)o.text='['+c.risk+'] '+o.text;
      o.disabled=!a?.path||!!c.unreadable;return o;
    }));
    $('jcAuto').disabled=!s;
    $('jcKeep').disabled=s?.pickMode==='keep';
    selectVideo();
  }
  function selectVideo(){
    const r=current(),c=active(),a=c?.path?c:c&&planAsset(c.id);
    text('jcCandidateHeading',r.narration?'整段备选':'候选画面');
    $('cutReplacement').parentElement.hidden=$('cutChoice').parentElement.hidden=!!r.narration&&!c;
    if(local()){
      $('jcPin').disabled=!a?.path||!!c.reason||!!c.unreadable||!!r.narration&&r.audio==='original';
      text('jcPin',r.narration?'指定整段替换':'指定这段素材');
      text('jcKeep',r.narration||r.parentId?'保留整段原画':'保留原画');
      $('cutReplacement').muted=r.audioSource!=='material';
      video($('cutReplacement'),a?.path,c?.start,c?.end);
      const reason=!c?r.reason||'暂无同类素材，可换类型或保留原画。':[
        c.reason,c.explain,c.copies>1&&'同画面 '+c.copies+' 份',c.fresh!=null&&'预计不同 '+sec(c.fresh)+' 秒',
        r.audioSource==='material'?'整段保留素材原声和字幕':'保留对标原声',
        c.speed!==1&&'画面 '+c.speed.toFixed(2)+' 倍',c.tempo!==1&&'声音 '+c.tempo.toFixed(3)+' 倍',c.description].filter(Boolean).join(' · ');
      text('jcReason',r.narration?(c?'指定整段替换会一并更换声音和字幕。':
        r.audio==='original'?'已保留完整口播和字幕。':r.reason||'暂无可替换的完整达人推荐'):reason);
      $('jcAuto').textContent=r.narration?'保存选择':'保存并自动选材';
      return;
    }
    $('jcAuto').textContent='自动选择';
    $('jcPin').disabled=!a?.path;
    video($('cutReplacement'),a?.path,c?.start,c?.start+r.end-r.start);
    text('jcReason',!c?r.reason||'切回自动选择后可重新匹配。':!a?.path?'素材已移动，请重新扫描。':'指定后仍需通过动作、字幕、重复与衔接检查。');
  }
  async function apply(mode){
    if(busy()||editing)return;
    const r=current(),c=active(),prev=data.plan.filter(s=>!(s.pickMode&&key(s.sourceRange)===key(r)));
    if(mode==='pin'&&!c)return;
    if(local()){
      if(mode==='pin'&&c.reason)return toast(c.reason);
      const target=mode==='keep'&&r.parentId?visible.find(v=>v.id===r.parentId)||r:r;
      const picks=otherPicks(target,target.narration&&(mode!=='auto'||$('jcSound').value==='material'));
      if(mode!=='auto')picks.push({sourceRange:{start:target.start,end:target.end},pickMode:mode,
        ...(mode==='pin'?{assetId:c.id,sourceStart:c.start}:{keepOriginal:true,locked:true})});
      const edits=editFor(r);
      if(mode==='pin'&&r.narration)edits[key(r)]={audio:'material'};
      if(!edits[key(r)]?.type&&edits[key(r)]?.audio==='auto')delete edits[key(r)];
      window.jcFramework.storeEdits(edits,picks);
      $('jcChooser').close();invalidate(true);updateEdit();
      toast('分段设置已保存，正在本机重新匹配');return;
    }
    if(mode!=='auto'&&prev.some(s=>(s.pickMode||s.locked)&&frame(s.sourceRange.start)<frame(r.end)&&frame(s.sourceRange.end)>frame(r.start))){
      return text('jcReason','与已指定或锁定区间重叠，请先检查锁定或切回自动选择。');
    }
    if(mode!=='auto')prev.push({sourceRange:{start:r.start,end:r.end},pickMode:mode,
      ...mode==='pin'?{assetId:c.id,sourceStart:c.start}:{keepOriginal:true,locked:true}});
    editing=true;$('jcChooser').querySelectorAll('button,select').forEach(el=>el.disabled=true);
    text('jcReason','正在核对并保存…');
    try{
      if(await generate(true,prev)){
        $('jcChooser').close();toast('已保存，可先预览当前组合');
      }else text('jcReason',$('toast').textContent||'请检查所选素材');
    }finally{
      editing=false;$('jcChooser').querySelectorAll('button,select').forEach(el=>el.disabled=false);
      if($('jcChooser').open){$('jcPin').disabled=!active();$('jcAuto').disabled=!setting(r)}
      updateEdit();
    }
  }
})();
