const $=id=>document.getElementById(id), params=new URLSearchParams(location.search);
const currentWorkspaceId=params.get('workspace')||'default';
let currentProductName=params.get('product')||'默认产品';
const names={hook:'开场吸引',pain:'用户痛点',product:'产品展示',usage:'使用过程',proof:'特点说明',cta:'行动引导',general:'待分类'};
let data={assets:[],tasks:[],variants:[],plan:[],scenes:[],activeVariant:0,benchmark:null,preflightPassed:false};
let storyPage=0,assetPage=0,draftTimer,saveChain=Promise.resolve(),restoring=false,planStale=false,revision=0,legacyDraft=null;
const polling=new Set(), esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const media=p=>'/api/media?path='+encodeURIComponent(p),download=p=>'/api/download?path='+encodeURIComponent(p),fmt=n=>Number(n||0).toFixed(1)+'秒';
const draftUrl='/api/draft?key=benchmark-workflow&workspace='+encodeURIComponent(currentWorkspaceId);
async function api(url,options={}){const r=await fetch(url,{...options,headers:{'Content-Type':'application/json','X-Shotflow-Workspace':encodeURIComponent(currentWorkspaceId)}});const d=await r.json();if(!r.ok)throw Error(d.error||'操作失败');return d}
const post=(url,body={})=>api(url,{method:'POST',body:JSON.stringify(body)});
function toast(t){$('toast').textContent=t;$('toast').classList.add('show');setTimeout(()=>$('toast').classList.remove('show'),4200)}
function syncText(){const text=data.scenes.map(s=>s.text).join('\n');$('scriptText').value=text;if(window.refreshRecognitionOverview)window.refreshRecognitionOverview();else $('benchmarkTranscript').value=text}
function migrateDraft(d){
  if(!d||Array.isArray(d.scenes))return d;
  // Keep the complete legacy draft as a recoverable snapshot. Old scripts did
  // not have source timestamps, so never present estimated timing as ASR data.
  if(d.benchmarkPath!==data.benchmark?.path)return d;
  const script=String(d.scriptText||d.benchmarkTranscript||'').trim();
  const compact=t=>String(t||'').replace(/[\s，。！？；、,.!?;]/g,'');
  const oldPlan=d.plan||[];
  let parts=script.split(/\n+|(?<=[。！？!?；;])/u).filter(s=>s.trim());
  if(oldPlan.length&&compact(oldPlan.map(s=>s.text).join(''))===compact(script))parts=oldPlan.map(s=>s.text);
  if(!parts.length)return d;
  const total=parts.reduce((n,t)=>n+t.length,0);let cursor=0;
  const scenes=parts.map((text,i)=>{const start=Number(cursor.toFixed(3));cursor+=data.benchmark.duration*text.length/total;return {id:'legacy-'+i,text,originalText:text,start,end:Number(cursor.toFixed(3)),stage:oldPlan[i]?.stage||'general',visualIntent:'',timingSource:'legacy-estimated',needsReview:true}});
  $('optimizationNote').textContent='已恢复旧版文案和素材选择；旧稿没有逐句时间，时间暂为估算，请核对后重新匹配。旧草稿完整备份仍保留。';
  return {...d,benchmarkId:data.benchmark.id,scenes,referenceText:d.benchmarkReference,planStale:true,legacyDraft:d};
}
function draft(){
  return window.ShotflowPlanPreview.compact({
    schemaVersion:2,continuityVersion:data.benchmark?.preparation?.continuityVersion,
    benchmarkId:data.benchmark?.id,benchmarkPath:data.benchmark?.path,scenes:data.scenes,
    variants:data.variants,plan:data.plan,candidatesByScene:data.candidatesByScene,
    candidateTotals:data.candidateTotals,modePlans:data.modePlans,activeVariant:data.activeVariant,
    referenceText:$('benchmarkReference').value,glossary:$('productGlossary').value,
    variantCount:$('variantCount').value,voiceMode:$('voiceMode').value,
    coverOriginal:$('coverOriginal').checked,resolution:$('resolution').value,
    planStale,legacyDraft,recognitionReview:window.getRecognitionDraft?.()
  });
}
function persistDraft(){
  clearTimeout(draftTimer);
  draftTimer=null;
  if(restoring)return Promise.resolve();
  const snapshot=draft();
  $('saveState').textContent='保存中…';
  saveChain=saveChain.catch(()=>{}).then(()=>post(draftUrl,{draft:snapshot}))
    .then(()=>{$('saveState').textContent='已自动保存'})
    .catch(e=>{$('saveState').textContent='保存失败，请勿关闭';throw e});
  return saveChain;
}
function scheduleDraft(){clearTimeout(draftTimer);$('saveState').textContent='有修改待保存';draftTimer=setTimeout(()=>persistDraft().catch(e=>toast(e.message)),450)}
function updateRenderButtons(){
  const ready=(data.preflightPassed || productionMode()==='original'&&data.scenes.length>0) &&
    !renderSubmitting&&!renderJobActive&&!$('selectBenchmark').disabled&&!window.jcQuick?.empty();
  $('render').disabled=!ready;
  $('renderPreview').disabled=!ready;
  $('chooseOriginal').disabled=$('selectBenchmark').disabled||renderSubmitting||renderJobActive;
}
let renderSubmitting=false,renderJobActive=false;
function invalidate(stale=false){window.studioEstimate?.();revision++;data.preflightPassed=false;planStale=planStale||stale;updateRenderButtons();$('preflightChecks').innerHTML='<div class="empty">'+(productionMode()==='original'?'生成前自动检查画面与原声。':'内容已更新，请重新检查当前方案。')+'</div>';scheduleDraft()}
function commitPlan(){if(data.variants[data.activeVariant]){data.variants[data.activeVariant].plan=data.plan;data.variants[data.activeVariant].text=data.plan.map(s=>s.text).join('\n')}invalidate()}
function stats(){$('statAssets').textContent=data.assets.filter(a=>a.enabled).length;$('statTasks').textContent=data.tasks.length;$('taskCount').textContent=data.tasks.length;$('statDuration').textContent=fmt(data.plan.reduce((n,s)=>n+Number(s.duration||0),0));$('statScore').textContent=planStale?'待重新匹配':data.plan.length?data.plan.filter(s=>s.assetId&&(!s.needsReview||s.matchConfirmed)).length+'/'+data.plan.length:'—'}
function pageButtons(id,page,total,fn){$(id).innerHTML=total>1?'<button data-prev '+(!page?'disabled':'')+'>上一页</button><span>'+(page+1)+' / '+total+'</span><button data-next '+(page>=total-1?'disabled':'')+'>下一页</button>':'';$(id).querySelector('[data-prev]')?.addEventListener('click',()=>fn(page-1));$(id).querySelector('[data-next]')?.addEventListener('click',()=>fn(page+1))}
function renderBenchmark(){
  window.studioSource?.();
  const label=data.benchmark?.name||data.benchmark?.path?.split(/[\\/]/).pop();
  $('originalLabel').textContent=label||'尚未选择原片';
  $('originalLabel').title=label||'';
  $('chooseOriginal').textContent=label?'更换或拖入原片':'＋ 选择或拖入对标视频';
  const prep=data.benchmark?.preparation;$('continuitySummary').textContent=prep?.continuity==='fulfilled'?'已自动检查连续画面'+(prep.pending?' · '+prep.pending+'处待复核':''):prep?'连续画面待检查':'横向查看画面，拖动段号旁的把手换序。';const a=data.benchmark;$('benchmarkEmpty').classList.toggle('hidden',!!a);$('importFirstBenchmark').hidden=!!a;$('benchmarkResult').classList.toggle('hidden',!a);if(!a)return;$('benchmarkName').textContent=a.name;$('benchmarkMeta').textContent=fmt(a.duration)+' · '+a.width+'×'+a.height+' · '+a.sceneCuts+'个画面切点 · '+data.scenes.length+'段口播';if($('benchmarkVideo').dataset.path!==a.path){storyGroupId='';window.clearStoryGroupSelection?.();$('benchmarkVideo').src=media(a.path);$('benchmarkVideo').dataset.path=a.path}$('benchmarkReference').value=a.referenceText||'';syncText();window.loadMediaKitHistory?.()}
function playSource(s){const p=$('benchmarkVideo');p.currentTime=s.start;p.ontimeupdate=()=>{if(p.currentTime>=s.end){p.pause();p.ontimeupdate=null}};p.play().catch(()=>{});p.scrollIntoView({block:'center',behavior:'smooth'})}
function storyTime(seconds) {
  const tenths = Math.round(Math.max(0, Number(seconds) || 0) * 10);
  return String(Math.floor(tenths / 600)).padStart(2, '0') + ':' + ((tenths % 600) / 10).toFixed(1).padStart(4, '0');
}

const captionFor = scene => scene.captionText?.trim() ||
  (scene.recognitionSync?.text===scene.text ? scene.recognitionSync.caption : scene.text);
let draggedStory = null, storyScrollObserver, storyGroupId='', resetStoryScroll=false;

function showStoryGroup(id, open=false) {
  if(storyGroupId!==id){
    storyGroupId=id;
    storyPage=0;
    resetStoryScroll=true;
    renderStory();
  }
  if(open){
    const matrix=$('storyMatrixDetails');
    matrix.open=true;
    matrix.scrollIntoView({block:'start',behavior:'smooth'});
  }
}
function moveStory(from,to) {
  if (from===to || !data.scenes[from] || !data.scenes[to]) return;
  const [scene] = data.scenes.splice(from,1);
  data.scenes.splice(to,0,scene);
  storyPage = Math.floor(to/8);
  syncText();
  invalidate(true);
  renderStory();
  $('storyboard').querySelector(`[data-story-drag="${to}"]`)?.focus({preventScroll:true});
  toast(`已移动到第 ${to+1} 镜，字幕随镜头移动`);
}

function bindStoryScroll(scroller) {
  storyScrollObserver?.disconnect();
  if (!scroller) return;
  const slider = $('storyScroll');
  const handle = $('storyPan');
  const sync = () => {
    const max = Math.max(0,scroller.scrollWidth-scroller.clientWidth);
    slider.max = max;
    slider.value = scroller.scrollLeft;
    slider.disabled = !max;
  };
  slider.oninput = () => {scroller.scrollLeft = Number(slider.value);};
  scroller.onscroll = sync;
  storyScrollObserver = new ResizeObserver(sync);
  storyScrollObserver.observe(scroller);
  let pan;
  handle.onpointerdown = event => {
    if (event.button!==0 || slider.disabled) return;
    handle.setPointerCapture(event.pointerId);
    pan = {x:event.clientX,left:scroller.scrollLeft};
  };
  handle.onpointermove = event => {if(pan) scroller.scrollLeft=pan.left+pan.x-event.clientX;};
  handle.onlostpointercapture = () => {pan=null;};
  sync();
}

function storyFrames(scene, index) {
  const benchmark = data.benchmark;
  const start = Math.max(0, Number(scene.start));
  const end = Math.min(Number(scene.end), Number(benchmark?.duration));
  if (!benchmark || !(end > start)) return '<span class="story-no-frame">请检查片段时间</span>';
  const shots = window.ShotflowStoryGroups.frameSpans(scene,benchmark.cutTimes||[],benchmark.duration);
  const preview = shots.map(shot => {
    const time = (shot.start + shot.end) / 2;
    const url = '/api/benchmark/frame?id=' + encodeURIComponent(benchmark.id) + '&time=' + time.toFixed(2);
    return `<img loading="lazy" decoding="async" src="${url}" alt="原片 ${storyTime(time)} 截帧">`;
  }).join('');
  return `<button type="button" class="story-thumbnails" data-play="${index}" aria-label="播放分镜 ${index+1}">${preview}</button>
    <small>${storyTime(start)}–${storyTime(end)} · ${fmt(end-start)}${shots.length > 1 ? ' · ' + shots.length + '个画面' : ''}</small>`;
}

function renderStory(){
  if(data.benchmark)$('benchmarkMeta').textContent=fmt(data.benchmark.duration)+' · '+data.benchmark.width+'×'+data.benchmark.height+' · '+data.benchmark.sceneCuts+'个画面切点 · '+data.scenes.length+'段口播';
  const groups=window.ShotflowStoryGroups.groupScenes(data.scenes,data.benchmark?.cutTimes||[]);
  const groupNumber=groups.findIndex(group=>group.id===storyGroupId)+1;
  if(!groupNumber)storyGroupId='';
  const indices=groupNumber?groups[groupNumber-1].indices:data.scenes.map((_,i)=>i);
  const segmentByIndex=new Map(groups.flatMap((group,g)=>group.indices.map(i=>[i,g+1])));
  const total=Math.ceil(indices.length/8);storyPage=Math.min(storyPage,Math.max(0,total-1));
  $('storySummary').textContent=indices.length
    ? (groupNumber?`第 ${groupNumber} 段 · `:'全部段落 · ')+indices.length+' 镜 · '+indices.filter(i=>data.scenes[i].needsReview).length+' 镜待复核'
    : '导入对标视频后显示分镜。';
  $('storyShowAll').hidden=!groupNumber;
  $('storyShowAll').onclick=()=>{window.clearStoryGroupSelection?.();showStoryGroup('')};
  const columns = indices.slice(storyPage*8, storyPage*8+8).map(i=>({scene:data.scenes[i],i}));
  const note = (scene, i, field, label, placeholder) => `<textarea rows="2" data-note="${field}" data-index="${i}" aria-label="第 ${i+1} 镜${label}" placeholder="${placeholder}">${esc(scene[field] || '')}</textarea>`;
  const row = (label, cell, className = '') => `<tr class="${className}"><th scope="row">${label}</th>${columns.map(({scene,i}) => `<td>${cell(scene,i)}</td>`).join('')}</tr>`;
  const previousScroll = resetStoryScroll?0:$('storyboard').querySelector('.story-matrix-scroll')?.scrollLeft || 0;
  resetStoryScroll=false;
  $('storyboard').innerHTML = columns.length ? `<div class="story-scroll-bar"><span id="storyPan">↔ 拖动浏览</span><input id="storyScroll" type="range" min="0" aria-label="横向浏览分镜"></div><div class="story-matrix-scroll" tabindex="0" aria-label="横向滚动查看分镜">
    <table class="story-matrix">
      <thead><tr><th scope="col">原片分镜</th>${columns.map(({scene,i}) => `<th scope="col" data-story-drop="${i}">
        <div class="story-column-title"><button type="button" class="story-grip" draggable="true" data-story-drag="${i}" aria-label="移动第 ${i+1} 镜，左右方向键调整顺序">⠿</button><span>第 ${String(i+1).padStart(2,'0')} 镜<small class="story-parent-segment">第 ${segmentByIndex.get(i)} 段</small></span> ${scene.needsReview ? '<span class="review-label">待核对</span>' : ''}</div>
        ${storyFrames(scene,i)}
      </th>`).join('')}</tr></thead>
      <tbody>
        ${row('本镜字幕', (s,i) => `<textarea rows="3" aria-label="第 ${i+1} 镜字幕" data-caption="${i}">${esc(captionFor(s))}</textarea><small class="story-caption-mode">${s.captionText?.trim()?'独立字幕':'跟随本镜口播'}</small> <button type="button" class="ghost caption-reset" data-caption-reset="${i}">跟随口播</button>`)}
        ${row('镜头作用', (s,i) => `<select data-stage="${i}" aria-label="第 ${i+1} 镜作用">${Object.entries(names).map(([key,label]) => `<option value="${key}" ${s.stage===key?'selected':''}>${label}</option>`).join('')}</select>`, 'story-role-row')}
        ${row('画面描述', (s,i) => note(s,i,'visualDescription','画面描述','看原片补充人物、动作或产品'))}
        ${row('口播脚本', (s,i) => `<textarea rows="3" aria-label="第 ${i+1} 镜口播" data-text="${i}">${esc(s.text)}</textarea>`)}
        ${row('表达方式', (s,i) => note(s,i,'delivery','表达方式','如：直接提问、分享体验'))}
        ${row('场景', (s,i) => note(s,i,'setting','场景','如：室内近景、桌面特写'))}
        ${row('编辑', (s,i) => `<details><summary>时间、原稿与分段</summary>
          <p class="story-original">${esc(s.originalText || s.text)}</p>
          <label>需要匹配的画面<input data-intent="${i}" value="${esc(s.visualIntent || '')}" placeholder="如：搅拌软膜、包装特写"></label>
          <div class="story-time"><input type="number" aria-label="起点秒" step="0.1" min="0" data-time-start="${i}" value="${esc(s.start)}">—<input type="number" aria-label="终点秒" step="0.1" min="0" data-time-end="${i}" value="${esc(s.end)}"></div>
          <div class="story-tools"><button data-split="${i}">光标处分段</button><button data-merge="${i}" ${i===data.scenes.length-1?'disabled':''}>合并下一段</button></div>
        </details>${s.needsReview ? `<button class="ghost story-confirm" data-confirm="${i}">确认本段</button>` : ''}`)}
      </tbody>
    </table></div>` : '';
  const scroller = $('storyboard').querySelector('.story-matrix-scroll');
  if (scroller) scroller.scrollLeft = previousScroll;
  bindStoryScroll(scroller);
  const bind=(selector,event,fn)=>$('storyboard').querySelectorAll(selector).forEach(el=>el.addEventListener(event,()=>fn(el)));
  bind('[data-text]','input',el=>{
    const index=+el.dataset.text, scene=data.scenes[index];
    scene.text=el.value;
    scene.manualScriptEdit=true;
    if (!scene.captionText?.trim()) $('storyboard').querySelector(`[data-caption="${index}"]`).value=el.value;
    syncText();invalidate(true);
  });
  bind('[data-caption]','input',el=>{
    data.scenes[+el.dataset.caption].captionText=el.value;
    el.parentElement.querySelector('.story-caption-mode').textContent=el.value.trim()?'独立字幕':'跟随本镜口播';
    invalidate(true);
  });
  bind('[data-caption]','blur',el=>{
    if (!el.value.trim()) el.value=captionFor(data.scenes[+el.dataset.caption]);
  });
  bind('[data-caption-reset]','click',el=>{
    delete data.scenes[+el.dataset.captionReset].captionText;
    invalidate(true);renderStory();
  });
  $('storyboard').querySelectorAll('[data-story-drag]').forEach(handle=>{
    const index=+handle.dataset.storyDrag;
    handle.addEventListener('dragstart',event=>{
      draggedStory=index;
      event.dataTransfer.effectAllowed='move';
      event.dataTransfer.setData('text/plain',String(index));
    });
    handle.addEventListener('dragend',()=>{
      draggedStory=null;
      $('storyboard').querySelectorAll('.story-drop-active').forEach(el=>el.classList.remove('story-drop-active'));
    });
    handle.addEventListener('keydown',event=>{
      if (!['ArrowLeft','ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      const target=index+(event.key==='ArrowLeft'?-1:1);
      if(!groupNumber||indices.includes(target))moveStory(index,target);
    });
  });
  $('storyboard').querySelectorAll('[data-story-drop]').forEach(target=>{
    target.addEventListener('dragover',event=>{
      if (draggedStory===null) return;
      event.preventDefault();
      target.classList.add('story-drop-active');
      event.dataTransfer.dropEffect='move';
    });
    target.addEventListener('dragleave',event=>{if(!target.contains(event.relatedTarget)) target.classList.remove('story-drop-active');});
    target.addEventListener('drop',event=>{
      if (draggedStory===null) return;
      event.preventDefault();
      const from=draggedStory;
      draggedStory=null;
      target.classList.remove('story-drop-active');
      moveStory(from,+target.dataset.storyDrop);
    });
  });
  bind('[data-stage]','change',el=>{data.scenes[+el.dataset.stage].stage=el.value;invalidate(true)});
  bind('[data-intent]','input',el=>{data.scenes[+el.dataset.intent].visualIntent=el.value;invalidate(true)});
  bind('[data-note]', 'input', el => {
    data.scenes[+el.dataset.index][el.dataset.note] = el.value;
    scheduleDraft();
  });
  function changeTime(el, key, index) {
    const scene = data.scenes[index];
    const time = el.valueAsNumber;
    if (!Number.isFinite(time) || (key==='start' ? time<0 || time>=scene.end : time<=scene.start || time>data.benchmark.duration+.05)) {
      el.value = scene[key];
      return toast('请检查起止时间是否在原片范围内');
    }
    scene[key] = time;
    scene.needsReview = true;
    invalidate(true);
    renderStory();
  }
  bind('[data-time-start]','change',el=>changeTime(el,'start',+el.dataset.timeStart));
  bind('[data-time-end]','change',el=>changeTime(el,'end',+el.dataset.timeEnd));
  bind('[data-play]','click',el=>playSource(data.scenes[+el.dataset.play]));
  bind('[data-confirm]','click',el=>{data.scenes[+el.dataset.confirm].needsReview=false;invalidate(true);renderStory()});
  bind('[data-merge]','click',el=>{const i=+el.dataset.merge,a=data.scenes[i],b=data.scenes[i+1];if(!b)return;if(b.start<a.start||b.end<=a.end)return toast('这两镜的原片时间已重排，无法合并为连续原片');if(a.captionText?.trim()||b.captionText?.trim())a.captionText=captionFor(a)+'\n'+captionFor(b);a.text+=b.text;a.originalText=(a.originalText||'')+(b.originalText||'');a.end=b.end;a.retainOriginal=!!(a.retainOriginal||b.retainOriginal);a.sourceShots=[...(a.sourceShots||[]),...(b.sourceShots||[])];a.needsReview=true;data.scenes.splice(i+1,1);syncText();invalidate(true);renderStory()});
  bind('[data-split]','click',el=>{const i=+el.dataset.split,s=data.scenes[i],f=$('storyboard').querySelector('[data-text="'+i+'"]'),pos=f.selectionStart;if(s.captionText?.trim())return toast('本镜有独立字幕，请先保存字幕内容，再切回跟随口播后拆分');if(pos<=0||pos>=s.text.length)return toast('先把光标放在要分开的文字位置');const mid=Number((s.start+(s.end-s.start)*pos/s.text.length).toFixed(3)),b={...s,id:'scene-'+crypto.randomUUID(),start:mid,text:s.text.slice(pos),contentJoin:true,needsReview:true};s.end=mid;s.text=s.text.slice(0,pos);s.needsReview=true;data.scenes.splice(i+1,0,b);syncText();invalidate(true);renderStory();toast('分段时间为估算，请播放原片校正')});
  pageButtons('storyPages',storyPage,total,p=>{if(scroller)scroller.scrollLeft=0;storyPage=p;renderStory()});
  window.renderStoryGroups?.();
}
const assetPreviewUrl=(id,poster=false)=>'/api/library/preview?'+new URLSearchParams({
  id,workspace:currentWorkspaceId,poster:poster?'1':'0'
});
const assetPreviewDialog=document.createElement('dialog');
assetPreviewDialog.className='mediakit-dialog asset-preview-dialog';
assetPreviewDialog.setAttribute('aria-labelledby','assetPreviewTitle');
assetPreviewDialog.innerHTML=
  '<div class="group-detail-heading"><h3 id="assetPreviewTitle"></h3><button type="button" class="ghost">关闭</button></div>'+
  '<video controls playsinline></video><p role="status"></p>';
document.body.append(assetPreviewDialog);
const assetPreviewPlayer=assetPreviewDialog.querySelector('video');
const assetPreviewStatus=assetPreviewDialog.querySelector('[role="status"]');
assetPreviewDialog.querySelector('button').onclick=()=>assetPreviewDialog.close();
assetPreviewDialog.addEventListener('close',()=>{
  assetPreviewPlayer.removeAttribute('src');
  assetPreviewPlayer.removeAttribute('poster');
  assetPreviewPlayer.load();
});
assetPreviewPlayer.onloadeddata=()=>{assetPreviewStatus.textContent=''};
assetPreviewPlayer.onerror=()=>{if(assetPreviewDialog.open)assetPreviewStatus.textContent='无法播放这条素材，请检查源文件。'};
function openAssetPreview(asset){
  $('assetPreviewTitle').textContent=asset.name+' · '+fmt(asset.duration);
  assetPreviewStatus.textContent='正在载入预览…';
  assetPreviewPlayer.poster=assetPreviewUrl(asset.id,true);
  assetPreviewPlayer.muted=!asset.creatorAudio;
  assetPreviewPlayer.src=assetPreviewUrl(asset.id);
  assetPreviewDialog.showModal();
  assetPreviewPlayer.play().catch(()=>{});
}

function pendingVision(asset){
  return asset.enabled&&!asset.offline&&asset.duration>=.35&&!asset.vision&&!asset.segments?.length;
}
function renderAssets(){
  window.renderWholeLibrary?.();
  if($('wholeStock')){
    const stored=(data.creatorAssets||[]).filter(a=>a.wholeReady);
    const count=(...names)=>stored.filter(a=>names.includes(a.group)).length;
    $('wholeStock').textContent='整段候选 · 明星 '+count('明星素材')+' 组 · KOL / KOC '+count('KOC片段','KOL片段')+' 组 · 独立口播 '+count('独立口播')+' 组 · 一镜到底 '+count('一镜到底')+' 组';
  }
  $('analyzeLibrary').hidden=!data.assets.some(a=>pendingVision(a)&&(parseFloat(data.version)>=12.1||a.visionFailure));
  const wholeCount=(data.creatorAssets||[]).filter(a=>a.wholeReady).length;
  $('materialLabel').textContent=data.assets.filter(a=>a.enabled).length+' 个已启用'+(wholeCount?' · '+wholeCount+' 个整段候选':'');
  window.jcQuick?.stock();
  $('clearLibrary').disabled=!data.libraryRoot||data.libraryCleared;
  const empty=data.libraryUnavailable?'素材目录当前不可用。可以重新连接磁盘，或更换此产品的素材目录。':data.libraryCleared?'素材列表已清空，点击「重新扫描」读取当前文件夹。':'当前产品没有素材，请先导入。';
  $('libraryPath').textContent=data.libraryRoot||'尚未选择素材文件夹';const total=Math.ceil(data.assets.length/16);assetPage=Math.min(assetPage,Math.max(0,total-1));
  $('assetGrid').innerHTML=data.assets.slice(assetPage*16,assetPage*16+16).map(a=>'<article class="asset" data-asset="'+esc(a.id)+'"><button type="button" class="asset-preview-button" aria-label="预览 '+esc(a.name)+'"><img loading="lazy" decoding="async" alt="" src="'+esc(assetPreviewUrl(a.id,true))+'"><span aria-hidden="true">▶</span></button><div class="asset-info"><b title="'+esc(a.name)+'">'+esc(a.name)+'</b><small>'+esc(a.group)+' · '+fmt(a.duration)+'</small><input data-tags value="'+esc(a.tags.join(','))+'" title="分类标签，例如 hook、product、usage"><textarea class="asset-description" data-description placeholder="'+(a.vision&&!a.segments?.length?'未识别到可剪片段':a.visionFailure?'识别失败，可重试':'内容描述：实际拍到了什么')+'">'+esc(a.description||'')+'</textarea><div class="asset-range">可用 <input type="number" data-start step="0.1" value="'+(a.usableStart||0)+'">至<input type="number" data-end step="0.1" value="'+(a.usableEnd||a.duration)+'">秒</div><label><input type="checkbox" data-enabled '+(a.enabled?'checked':'')+'>参与匹配</label></div></article>').join('')||'<div class="empty">'+empty+'</div>';
  $('assetGrid').querySelectorAll('.asset-preview-button').forEach(button=>{
    const asset=data.assets.find(item=>item.id===button.closest('[data-asset]').dataset.asset);
    const image=button.querySelector('img');
    image.onerror=()=>{image.hidden=true};
    button.onclick=()=>openAssetPreview(asset);
  });
  $('assetGrid').querySelectorAll('[data-asset]').forEach(card=>card.querySelectorAll('input,textarea').forEach(el=>el.onchange=async()=>{try{const r=await post('/api/library/update',{id:card.dataset.asset,tags:card.querySelector('[data-tags]').value,description:card.querySelector('[data-description]').value,usableStart:card.querySelector('[data-start]').value,usableEnd:card.querySelector('[data-end]').value,enabled:card.querySelector('[data-enabled]').checked});data.assets[data.assets.findIndex(a=>a.id===r.asset.id)]=r.asset;invalidate(true);window.jcStock?.refresh();stats();toast('素材信息已保存')}catch(e){toast(e.message);renderAssets()}}));
  pageButtons('assetPages',assetPage,total,p=>{assetPage=p;renderAssets()});window.mountTrialRanges?.();stats();
}
function planAsset(id){return data.assets.find(asset=>asset.id===id)||(data.creatorAssets||[]).find(asset=>asset.id===id)}
function shotReady(shot) {
  if(shot.keepOriginal)return productionMode()==='original';
  const asset=planAsset(shot.assetId);
  if(!asset?.enabled || (shot.needsReview&&!shot.matchConfirmed))return false;
  const start=Number(shot.sourceStart || 0),limit=Math.min(asset.duration,asset.usableEnd||asset.duration);
  const end=Number(shot.sourceEnd ?? limit);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end>limit+.001 ||
      start<(asset.usableStart||0) || end-start<=.1) return false;
  return !shot.strictTiming || shot.duration<=(end-start)*(productionMode()==='original'?1:1.1)+.001;
}
function materialScope(){return 'all'}
function matchingStrategy(){return window.jcFramework?.enabled()?'adaptive':$('matchingStrategy')?.value||'adaptive'}
function productionMode(){return $('productionMode')?.value || 'original'}
function reconcileOriginalLocks(){
  const reconcile=plan=>ShotflowOriginalLocks.reconcileOriginalPlan(plan,data.scenes);
  for(const variant of data.variants)if((variant.productionMode||productionMode())==='original')reconcile(variant.plan);
  for(const variant of data.modePlans?.original?.variants||[])reconcile(variant.plan);
  if(productionMode()==='original')reconcile(data.plan);
}
function variantReady(variant){return variant?.plan.length && (variant.autoMatched || variant.plan.every(shotReady) && (productionMode()!=='original'||variant.plan.some(shot=>!shot.keepOriginal)));}
function renderVariants(){
  reconcileOriginalLocks();
  const ready=data.variants.filter(variantReady);
  $('variantTabs').innerHTML=data.variants.length?
    `<label>查看组合<select aria-label="查看组合">${data.variants.map((v,i)=>`<option value="${i}" ${i===data.activeVariant?'selected':''}>${esc(v.name)} · ${v.autoMatched?v.plan.filter(s=>!s.keepOriginal&&shotReady(s)).length+' 镜替换':v.plan.filter(s=>!shotReady(s)).length+' 项待检查'}</option>`).join('')}</select></label><small>${data.variants.length} 组方案 · ${ready.length} 组${productionMode()==='original'?'可生成':'已确认，可送成片检查'}</small>`:'';
  const picker=$('variantTabs').querySelector('select');
  if(picker)picker.onchange=()=>{data.activeVariant=+picker.value;data.plan=data.variants[data.activeVariant].plan;renderVariants();renderTimeline();invalidate()};
}
let showRetainedShots=false;
function renderTimeline(){
  reconcileOriginalLocks();
  const original=productionMode()==='original';
  const retained=original?data.plan.filter(shot=>shot.keepOriginal):[];
  const locked=retained.filter(shot=>shot.locked).length;
  const toggles=retained.length?`<p class="retained-timeline"><button class="ghost" type="button" id="toggleRetainedShots" aria-expanded="${showRetainedShots}">${showRetainedShots?'收起':'查看'}保留原画（${retained.length}）</button><small>${locked} 镜已锁定</small></p>`:'';
  let cursor=0;
  const rows=data.plan.map((s,i)=>{
    const start=cursor;
    cursor+=s.duration;
    if(original&&s.keepOriginal&&!showRetainedShots)return '';
    const time=original&&s.sourceRange?`${storyTime(s.sourceRange.start)}–${storyTime(s.sourceRange.end)}`:`${start.toFixed(1)}–${cursor.toFixed(1)}秒`;
    const heading=`<div class="shot-time"><b>镜头 ${i+1}</b><span>${time}</span><small>${original?'原片时间':'估算'}</small></div><div class="shot-copy"><b>${esc(names[s.stage]||s.stage)}</b><p>${esc(s.text)}</p></div>`;
    if(original&&s.keepOriginal&&s.locked&&s.pickMode!=='keep')return `<article class="shot" data-plan-index="${i}">${heading}<div class="shot-choice">已锁原画</div></article>`;
    const creator=original&&planAsset(s.assetId)?.creatorAudio?planAsset(s.assetId):null;
    const needs=!s.keepOriginal&&(!s.assetId||(s.needsReview&&!s.matchConfirmed));
    return `<article class="shot ${needs?'needs-review':''}" data-plan-index="${i}">${heading}<div class="shot-choice">
      <select data-pick="${i}"><option value="">${original?'保留原片画面':'请选择合适素材'}</option>${[...(creator?[creator]:[]),...data.assets.filter(asset=>asset.enabled)].map(asset=>`<option value="${esc(asset.id)}" ${asset.id===s.assetId?'selected':''}>${esc(asset.group+' · '+asset.name)}</option>`).join('')}</select>
      <div class="reason">${esc(s.matchReason||'请确认素材内容')}</div>
      <small>${creator?'整段画面与原声同步':'素材起点'} <input data-offset="${i}" type="number" min="0" step="0.1" value="${s.sourceStart}" ${creator?'disabled':''}> 秒</small></div>
      <div class="shot-actions"><button data-lock="${i}">${s.pickMode?'改回自动':s.locked?'取消锁定':window.jingceUI?.enabled&&original&&!s.keepOriginal?'指定这段素材':'锁定'}</button><button data-preview="${i}">看素材</button>${needs?`<button data-approve="${i}">${original?'确认替换画面':'确认画面与文案'}</button>`:'<span class="story-hint">已就绪</span>'}</div></article>`;
  }).join('');
  $('timeline').innerHTML=toggles+(rows||'<div class="empty">'+(data.plan.length?'当前组合全部保留原画。':'请先匹配素材。')+'</div>');
  if($('toggleRetainedShots'))$('toggleRetainedShots').onclick=()=>{showRetainedShots=!showRetainedShots;renderTimeline()};
  const bind=(sel,event,fn)=>$('timeline').querySelectorAll(sel).forEach(el=>el.addEventListener(event,()=>fn(el)));
  bind('[data-pick]','change',el=>{
    const s=data.plan[+el.dataset.pick],a=planAsset(el.value);
    const keep=productionMode()==='original'&&!a;
    Object.assign(s,{assetId:el.value,keepOriginal:keep,sourceStart:a?.usableStart||0,sourceEnd:undefined,
      matchReason:keep?'本组保留原片画面':'人工选择，请预览确认',matchConfirmed:keep,needsReview:!keep,locked:!!window.jingceUI?.enabled&&keep,
      pickMode:window.jingceUI?.enabled&&productionMode()==='original'?(keep?'keep':'pin'):undefined});
    commitPlan();renderTimeline();renderVariants();
  });
  bind('[data-offset]','change',el=>{const s=data.plan[+el.dataset.offset];s.sourceStart=Number(el.value);if(window.jingceUI?.enabled&&productionMode()==='original'&&s.assetId){s.pickMode='pin';s.locked=false}s.matchConfirmed=false;s.needsReview=true;commitPlan();renderTimeline();renderVariants()});
  bind('[data-lock]','click',el=>{const s=data.plan[+el.dataset.lock];if(window.jingceUI?.enabled&&productionMode()==='original'){
      if(s.pickMode){s.pickMode=undefined;s.locked=false;invalidate(true)}
      else if(s.keepOriginal){s.pickMode='keep';s.locked=true}
      else{s.pickMode='pin';s.locked=false}
    }else s.locked=!s.locked;commitPlan();renderTimeline()});
  bind('[data-approve]','click',el=>{const s=data.plan[+el.dataset.approve];if(!s.assetId)return toast('请先选择素材');for(const v of data.variants)for(const shot of v.plan){if(shot.sceneId===s.sceneId && shot.assetId===s.assetId && shot.sourceStart===s.sourceStart && shot.sourceEnd===s.sourceEnd && shot.text===s.text)shot.matchConfirmed=true;}s.matchConfirmed=true;commitPlan();renderTimeline();renderVariants()});
  bind('[data-preview]','click',el=>{const s=data.plan[+el.dataset.preview],a=planAsset(s.assetId);if(a)window.open(media(a.path)+'#t='+s.sourceStart+(s.sourceEnd?','+s.sourceEnd:''),'_blank')});
  window.mountTrialCandidates?.();
  stats();
}
function applyPreflight(r){
  data.preflightPassed=!!r.passed&&!planStale;
  const checks=r.checks||[];
  const card=c=>'<div class="check-item '+(c.pending?'pending':c.ok?'ok':'bad')+'"><b>'+esc(c.label)+'</b><span>'+esc(c.detail)+'</span></div>';
  if(productionMode()==='original'){
    const visible=checks.filter(c=>!c.ok||c.pending||c.key==='coverage');
    const technical=checks.filter(c=>c.ok&&!c.pending&&c.key!=='coverage');
    $('preflightChecks').innerHTML=visible.map(card).join('')+(technical.length?
      '<details class="technical-checks"><summary>查看已通过的技术检查</summary>'+technical.map(card).join('')+'</details>':'');
  }else $('preflightChecks').innerHTML=checks.map(card).join('');
  if(r.clonePreview)$('preflightChecks').insertAdjacentHTML('beforeend','<audio controls src="'+media(r.clonePreview)+'"></audio>');
  updateRenderButtons();
}
function renderReplacementCoverage(coverage){
  const error=Number.isFinite(coverage.differencePoints)?Number(coverage.differencePoints.toFixed(2)):coverage.differencePoints;
  const difference=error===0?'0':error>0?`+${error}`:String(error);
  const status=coverage.passed?'已达标':'预览未达标';
  const duration=Number.isFinite(coverage.passedSeconds)?`本条换画 ${coverage.passedSeconds.toFixed(2)} 秒 · `:'';
  if(coverage.repeatPolicy){
    return '<p class="finished-preview-hint">'+esc(duration+window.jcFramework.actual(coverage))+' · '+esc(window.jcFramework.limits(coverage.repeatPolicy))+'</p>';
  }
  if(coverage.basis==='replaceable'){
    const share=coverage.baseFrames?'占可替换画面 '+Number(coverage.actualOfReplaceablePercent)+'%':'无可替换画面';
    return `<p class="finished-preview-hint">${duration}${share} · 目标 ${Number(coverage.targetPercent)}% · ${coverage.wholeAction?'已保留完整动作 · ':''}${status}</p>`;
  }
  return `<p class="finished-preview-hint">${duration}整片目标 ${esc(coverage.targetPercent)}% · 偏差 ${esc(difference)} 个百分点 · ${status}</p>`;
}
function showCurrentGaps(task){
  const container=$('currentGaps');
  container.replaceChildren();
  const gaps=(task?.checkedGaps||[]).filter(gap=>Number.isFinite(gap.start)&&gap.end>gap.start);
  if(!gaps.length)return;
  const details=document.createElement('details'), summary=document.createElement('summary');
  summary.textContent='查看替换缺口';
  details.append(summary);
  const missing=task.replacementCoverage?.missingSeconds;
  if(missing>0){
    const intro=document.createElement('p');
    intro.className='production-gap-intro';
    intro.textContent=`距交付下限还差 ${missing.toFixed(1)} 秒，点击时间定位。`;
    details.append(intro);
  }
  const list=document.createElement('ul');
  list.className='production-gap-list';
  for(const gap of [...gaps].sort((a,b)=>a.start-b.start)){
    const row=document.createElement('li'), button=document.createElement('button');
    button.type='button';
    button.className='ghost';
    const time=document.createElement('b'), text=document.createElement('span');
    time.textContent=storyTime(gap.start);
    text.textContent=[gap.brief,gap.reason].filter(Boolean).join(' · ');
    button.append(time,text);
    button.onclick=()=>window.studioWatchAt(task,gap.start);
    row.append(button);
    list.append(row);
  }
  details.append(list);
  container.append(details);
}
function pauseOriginalPlayers(){
  $('referencePlayer').pause();
  $('benchmarkVideo').pause();
}
// Only enable a deliverable's export after the media really started.
// Each click is the user's export action. No automatic export on completion.
const seenPreviews=new Set(),exportActions=new WeakMap();
function trackPreview(video,t){
  video.onplaying=()=>{
    if(seenPreviews.has(t.id))return;
    seenPreviews.add(t.id);
    window.jcFiles?.played(t);
    document.querySelectorAll('[data-review-export]').forEach(updateExport);
  };
}
function updateExport(link){
  const entry=exportActions.get(link);
  if(!entry)return;
  const {items,url,label}=entry;
  const waiting=items.filter(t=>t.manualExport&&!seenPreviews.has(t.id));
  if(waiting.length){
    link.removeAttribute('href');
    link.setAttribute('aria-disabled','true');
    link.textContent=items.length>1?'还有 '+waiting.length+' 条待预览':'播放后可下载';
  }else{
    link.removeAttribute('aria-disabled');
    link.href=url;
    link.textContent=label;
  }
}
function setExport(link,items,label,url='/api/outputs.zip?'+new URLSearchParams(items.map(t=>['id',t.id]))){
  if(!link)return;
  link.dataset.reviewExport='';
  exportActions.set(link,{items,url,label});
  updateExport(link);
}
function setVideoExport(link,t,compact=false){
  const status=window.deliveryStatus(t);
  if(status==='待复核'||status==='待确认'){link.remove();return}
  const label=t.localMode?(compact?'下载':'下载 MP4'):status==='检查版'?'下载检查版':status==='合格'?'确认导出 MP4':'下载历史视频';
  setExport(link,[t],label,download(t.output));
}
function showSelectedCoverage(task){
  const metric=$('newCoverage'),seconds=task?.replacementCoverage?.passedSeconds;
  metric.textContent=Number.isFinite(seconds)?seconds.toFixed(2)+' 秒':'—';
  const detail=$('selectedSources'),values=[];
  const c=task?.replacementCoverage;
  if(c?.repeatPolicy)values.push(window.jcFramework.actual(c));
  else if(c?.basis==='replaceable')values.push('可替换共 '+Number(c.replaceableSeconds).toFixed(2)+' 秒 · 占整片 '+Number(c.actualPercent)+'%');
  if(Number.isFinite(task?.intakeSeconds))values.push('本批补料换入 '+task.intakeSeconds.toFixed(2)+' 秒');
  if(Number.isFinite(task?.recoveredSeconds))values.push('旧库回填片段换入 '+task.recoveredSeconds.toFixed(2)+' 秒');
  const delta=task?.coverageDelta?.netSeconds;
  if(Number.isFinite(delta))values.push('较上批首条 '+(delta>0?'+':'')+delta.toFixed(2)+' 秒');
  detail.textContent=values.join(' · ');detail.hidden=!values.length;
}
// Metrics belong to the current batch. Updating them never changes the source player.
let batchContentKey,selectedBatchTaskId;
function showBatchItem(task){
  selectedBatchTaskId=task?.id;
  const c=task?.replacementCoverage,relative=c?.basis==='replaceable';
  $('newCoverage').previousElementSibling.textContent=task?.versionNumber?'视频 '+task.versionNumber+' 换画时长':'本条换画时长';
  $('batchCoverageLabel').textContent=c?.repeatPolicy?'与原片重复度':relative?'占可替换画面':'占整片时长';
  const actual=c?.repeatPolicy?c.originalRepeatPercent:relative?(c.baseFrames?c.actualOfReplaceablePercent:null):c?.actualPercent??task?.visualChange?.replacedPercent;
  $('batchCoverage').textContent=Number.isFinite(actual)?`${actual}%`:'—';
  showSelectedCoverage(task);
  showCurrentGaps(task);
}
const previewPercent=n=>Number.isFinite(n)?Number(n.toFixed(2))+'%':'待核对';
function showVideoInfo(body,task,batch=[]){
  const change=task.visualChange,percent=previewPercent;
  body.innerHTML=`${change?`<p>已替换 ${esc(change.replacedClips)} / ${esc(change.totalClips)} 镜${Number.isFinite(change.replacedClipPercent)?'（'+percent(change.replacedClipPercent)+'）':''} · 按整片时长替换 ${percent(change.replacedPercent)} · 原画保留 ${percent(change.retainedPercent)}</p>`:''}
    ${task.replacementCoverage?renderReplacementCoverage(task.replacementCoverage):''}
    ${(task.qualityWarnings||[]).map(warning=>`<p class="finished-preview-hint">${esc(warning)}</p>`).join('')}
    <p class="finished-preview-hint" role="status"></p>
    <div class="finished-downloads"><a class="primary"></a>
    <button type="button" class="ghost">打开所在文件夹</button>
    ${task.subtitle?`<a href="${download(task.subtitle)}">下载字幕</a>`:''}
    ${task.manifest?`<a href="${download(task.manifest)}">分镜与生成记录</a>`:''}</div>`;
  const actions=body.querySelector('.finished-downloads');
  setVideoExport(actions.querySelector('a.primary'),task);
  if(task.id && task.output && task.type!=='content-review-repair'){
    const query=new URLSearchParams({workspace:task.workspaceId||currentWorkspaceId,
      product:currentProductName,fromTask:task.id});
    const link=document.createElement('a');
    link.className='send-review';
    link.textContent='送去预审';
    link.href='/content-review-lite.html?'+query;
    link.target='_blank';
    link.rel='noopener';
    actions.append(link);
    const repaired=data.tasks?.find(t=>t.type==='content-review-repair'&&t.sourceTaskId===task.id&&t.output);
    if(repaired){
      const result=document.createElement('a');
      result.textContent='查看修复版';
      result.href=media(repaired.output);
      result.target='_blank';
      result.rel='noopener';
      actions.append(result);
    }
  }
  if(batch.length>1){
    const link=document.createElement('a');
    link.className='ghost';
    setExport(link,batch,'确认导出 '+batch.length+' 条 ZIP');
    actions.append(link);
  }
  actions.querySelector('button').onclick=()=>post('/api/outputs/open',{id:task.id}).catch(error=>toast(error.message));
  return body.querySelector('[role="status"]');
}
function showHistoryOutputs(tasks){
  const output=$('historyOutput');
  const dateFormat=new Intl.DateTimeFormat('zh-CN',{dateStyle:'short',timeStyle:'short'});
  const percent=previewPercent;
  const options=tasks.map((task,index)=>{
    const created=Date.parse(task.createdAt);
    const date=Number.isFinite(created)?` · ${dateFormat.format(created)}`:'';
    const replacement=task.visualChange?` · 替换 ${esc(task.visualChange.replacedClips)} 镜（占整片 ${percent(task.visualChange.replacedPercent)}）`:'';
    return `<option value="${index}">${window.deliveryStatus(task)} ${index+1}${date} · ${fmt(task.duration)}${replacement}</option>`;
  }).join('');
  output.innerHTML=`<section class="finished-preview" aria-labelledby="history-preview-title">
    <div class="finished-preview-header"><h3 id="history-preview-title">历史成片预览</h3>
    <label>选择成片 <select>${options}</select></label></div>
    <div class="finished-preview-body"></div></section>`;
  const picker=output.querySelector('select'), body=output.querySelector('.finished-preview-body');
  const batch=tasks.filter(t=>window.deliveryStatus(t)==='合格');
  const selected=new Set();
  if(batch.length>1){
    const choices=document.createElement('details');
    choices.className='zip-picker';
    choices.innerHTML='<summary>批量下载历史成片</summary><div>'+batch.map(task=>{
      const index=tasks.indexOf(task);
      return '<label><input type="checkbox" value="'+index+'">'+esc(picker.options[index].text)+'</label>';
    }).join('')+'</div><a class="primary">请勾选成片</a>';
    const link=choices.querySelector('a');
    choices.onchange=event=>{
      const item=tasks[Number(event.target.value)];
      if(event.target.checked)selected.add(item);else selected.delete(item);
      if(selected.size)setExport(link,[...selected],'下载所选 '+selected.size+' 条 ZIP');
      else{exportActions.delete(link);link.removeAttribute('href');link.textContent='请勾选成片'}
    };
    body.before(choices);
  }
  function showPreview() {
    const task=tasks[Number(picker.value)];
    body.querySelector('video')?.pause();
    const hint=showVideoInfo(body,task);
    const video=document.createElement('video');
    video.controls=true;video.playsInline=true;video.preload='metadata';
    video.setAttribute('controlsList','nodownload');
    video.setAttribute('aria-label','成片播放器');
    body.prepend(body.querySelector('.finished-downloads'),video);
    trackPreview(video,task);
    if(task.diagnosticPreview)hint.textContent='检查版可下载，未计入合格成片。';
    video.onerror=()=>{hint.textContent='无法播放，请刷新确认文件是否可用。'};
    video.src=media(task.output);
  }
  picker.addEventListener('change',showPreview);
  showPreview();
}
function showBatchQuality(result){
  const box=$('batchQuality'),stats=result?.stats;
  box.replaceChildren();
  if(!stats||result.localMode)return;
  const note=text=>{const p=document.createElement('p');p.textContent=text;box.append(p)};

  if(stats.service){
    note('复核待重试 · '+stats.service+'。历史通过画面可供检查，缺少新证据的片段不计入交付。');
    const retry=document.createElement('button');
    retry.className='ghost';retry.type='button';retry.textContent='继续本批复核';
    retry.onclick=async()=>{
      if(renderJobActive||renderSubmitting)return;
      if(stats.repeatPolicy&&window.studioResume)return window.studioResume();
      const target=stats.targetPercent||result.previews?.[0]?.replacementCoverage?.targetPercent;
      if(!target||productionMode()!=='original')return toast('请先切换到原版换画面');
      $('replacementTarget').value=target;$('replacementTarget').dispatchEvent(new Event('input'));
      $('variantCount').value=result.requestedCount||1;
      if($('matchingStrategy'))$('matchingStrategy').value=result.matchingStrategy||'strict';
      if(window.studioResume&&result.stats?.ai)return window.studioResume();
      await renderBatch(false);
    };
    box.append(retry);
  }
  const files=result.tasks?.length?result.tasks:result.previews;
  if(files?.[0]?.comparisonFile){
    const a=document.createElement('a');
    a.href=media(files[0].comparisonFile);a.target='_blank';a.rel='noopener';
    a.textContent='原片与首条左右对照 · 含切点前后画面';
    box.append(a);
  }
  if(result.reportFile){
    const a=document.createElement('a');a.href=download(result.reportFile);a.textContent='下载本批核对汇总';
    a.style.display='block';box.append(a);
  }
  if(result.reportWarning)note(result.reportWarning);
  const check=result.previews?.[0],preview=check?.replacementCoverage;
  const failed=check?.continuity?.intervals?.filter(r=>r.passed===false)||[];
  if(check?.continuity?.passed===false&&!check.continuity.deferred&&preview?.passedSeconds>0){
    const text=failed.length?failed.length+' 个区间未通过复审':'整片连贯性未通过';
    note((preview.passed?'比例已达标 · ':'')+text+'，仅供检查。');
    const point=window.reviewPoint?.(check.continuity);
    if(point){
      const jump=document.createElement('button');jump.type='button';jump.className='ghost';
      jump.textContent='定位到 '+storyTime(point.time)+(point.original?' · 此处为原画':'')+' · '+point.label+' · '+point.score+' 分';
      jump.title=point.reason||'';
      jump.onclick=()=>window.studioWatchAt(check,point.time-1);
      box.append(jump);
    }
    for(const r of failed){
      const jump=document.createElement('button');
      jump.type='button';jump.className='ghost';
      jump.textContent=storyTime(r.start)+'–'+storyTime(r.end)+' · '+r.score+' 分 · '+(r.veto?.join('、')||(r.uncertain?'证据不足':'需达到 90 分'));
      jump.title=r.reason||'';
      jump.onclick=()=>window.studioWatchAt(check,Number.isFinite(r.at)?r.at-.6:r.start);
      box.append(jump);
    }
  }
  if(stats.previousCutsSkipped)note('已跳过 '+stats.previousCutsSkipped+' 个未通过复审的相同剪点');
  if(stats.stopReason&&stats.pending)note((stats.stopReason==='本轮复核额度已用完'?'本轮已查 '+stats.checked+' 个候选':stats.stopReason)+' · 仍有 '+stats.pending+' 个候选区间待复核');
  if(preview?.missingSeconds>0)
    note('检查版换画 '+preview.passedSeconds.toFixed(2)+' 秒 · 距比例下限还差 '+preview.missingSeconds.toFixed(2)+' 秒');
  else if(result.tasks?.length){
    const seconds=result.tasks.map(t=>t.replacementCoverage?.passedSeconds).filter(Number.isFinite);
    if(seconds.length)note('整片实际换画 '+Math.min(...seconds).toFixed(2)+(Math.min(...seconds)!==Math.max(...seconds)?'–'+Math.max(...seconds).toFixed(2):'')+' 秒');
  }else if(!check&&Number.isFinite(stats.verifiedFrames)&&Number.isFinite(stats.missingSeconds))note('已复核可组合 '+(stats.verifiedFrames/30).toFixed(2)+' 秒 · 距验收下限还差 '+stats.missingSeconds.toFixed(2)+' 秒');
  if(result.pairs?.length&&Number.isFinite(stats.minimumPairSeconds)){
    const details=document.createElement('details'),title=document.createElement('summary');
    title.textContent='查看版本差异 · '+result.pairs.length+' 对，最少 '+stats.minimumPairSeconds.toFixed(2)+' 秒';
    details.append(title);
    for(const pair of result.pairs){
      const row=document.createElement('p');
      row.textContent='第 '+pair.left+' 条与第 '+pair.right+' 条 · '+pair.seconds.toFixed(2)+' 秒 · '+pair.actions+' 个动作段 · '+pair.shifted+' 段错开';
      details.append(row);
      for(const range of pair.ranges||[]){
        const link=document.createElement('button');
        link.className='ghost';link.textContent=storyTime(range.start)+' · '+(range.shifted?'选区错开':'画面不同');
        const task=files?.find((t,i)=>(t.versionNumber??i+1)===pair.right);
        link.disabled=!task;
        link.onclick=()=>window.studioWatchAt(task,range.start);
        details.append(link);
      }
    }
    box.append(details);
  }
  if(!stats.service&&result.tasks?.length&&result.tasks.length<result.requestedCount)
    note('其余组合未达到比例、画面差异或渲染质检要求。已保留通过的版本。');
  const r=result.replenishment;
  if(r?.note)note(r.note);
  if(r?.scanned){
    const intake=(data.assets||[]).filter(a=>r.importedIds?.includes(a.id));
    const used=intake.filter(a=>a.enabled).length;
    const status=intake.length&&intake.length===r.imported&&used<r.imported?
      ' · 当前启用 '+used+' 段，已停用 '+(r.imported-used)+' 段':' · 跳过重复 '+r.duplicates+' 段';
    note('初检入库 '+r.imported+' 段'+(Number.isFinite(r.importedSeconds)?'，共 '+r.importedSeconds.toFixed(2)+' 秒':'')+status+
      (r.reusedFailures?' · 跳过已拦截 '+r.reusedFailures+' 段':''));
  }
  if(r?.awaitingFiles)note('待继续识别 '+r.awaitingFiles+' 条成片');
  if(r?.failures?.length){
    const waiting=r.failures.filter(f=>f.error?.includes('方舟待重试')).length;
    if(waiting)note('有 '+waiting+' 段去字幕结果待复核。');
  }
  if(r?.pending?.length){
    const details=document.createElement('details'),title=document.createElement('summary');
    title.textContent='待预检 '+r.pending.length+' 段 · 未提交收费去字幕';
    details.append(title);
    const selected=[];
    for(const clip of r.pending){
      const row=document.createElement('label'),input=document.createElement('input');
      input.type='checkbox';input.checked=false;
      row.append(input,document.createTextNode(clip.action+' · '+(clip.end-clip.start).toFixed(2)+' 秒 · '+clip.name+' · '+storyTime(clip.start)));
      row.title=clip.description||clip.action;details.append(row);selected.push({clip,input});
    }
    const button=document.createElement('button');button.className='ghost';button.textContent='预检所选片段';
    button.onclick=()=>window.confirmEraseBatch(r.analysisId,selected.filter(x=>x.input.checked).map(x=>x.clip));
    details.insertBefore(button,details.children[1]);box.append(details);
  }
}
function updateBatchOutput(job){
  window.studioResult?.(job);
  const tasks=job.result?.tasks||[],previews=job.result?.previews||[];
  const key=JSON.stringify([job.id,job.result?.reportFile,...tasks.map(task=>task.localMode?[task.id,task.overLimits,task.replacementCoverage?.maxPairRepeatPercent]:task.id),...previews.map(task=>task.id)]);
  const requested=job.result?.requestedCount||job.recipe?.count;
  $('batchDeliverables').previousElementSibling.textContent=job.localMode?'重复度达标':'合格成片';
  $('batchDeliverables').textContent=requested?tasks.filter(t=>job.localMode?!t.overLimits?.length:window.deliveryStatus(t)==='合格').length+' / '+requested:String(tasks.length);
  const label=$('batchGoal');
  const goal=job.result?.stats?.targetPercent??job.recipe?.target;
  const budget=job.result?.stats?.replacementBudget||job.recipe?.replacementBudget;
  const repeatPolicy=job.result?.stats?.repeatPolicy||budget?.repeatPolicy||job.recipe?.repeatPolicy;
  label.hidden=!Number.isFinite(goal);
  label.textContent=label.hidden?'':(job.legacy?'历史批次目标 ':job.status==='completed'?'最近一批目标 ':'本批目标 ')+(budget?.manual?'手选 '+(budget.goal/30).toFixed(2)+' 秒':goal+'%'+(budget||job.recipe?.replacementBasis==='replaceable'?'（可替换画面）':'（整片）'))+' · '+(job.result?.requestedCount||job.recipe?.count||1)+' 条';
  if(repeatPolicy){
    label.hidden=false;
    label.textContent=window.jcFramework.limits(repeatPolicy,requested)+' · '+(requested||1)+' 条';
  }
  if(batchContentKey!==key||job.status==='completed'){
    if(job.status==='running'&&!tasks.length&&!previews.length)$('batchQuality').replaceChildren();
    else showBatchQuality(job.result);
  }
  if(batchContentKey===key)return;
  batchContentKey=key;
  const items=[...tasks,...previews];
  const deliverables=items.filter(task=>!task.diagnosticPreview&&!task.replacementCoverage?.preview);
  if(deliverables.length){
    const ids=new Set(deliverables.map(t=>t.id));
    data.tasks=[...deliverables,...data.tasks.filter(t=>!ids.has(t.id))];
    stats();
  }
  showBatchItem(items.find(t=>t.id===selectedBatchTaskId)||items[0]);
}
function renderBatchResult(job){
  updateBatchOutput(job);
  const status=$('renderStatus');
  const requested=job.result?.requestedCount||0;
  if(window.jingceUI?.enabled){
    window.showTrialChecks?.(job.result);
    return;
  }
  if(job.result?.previews?.length&&!job.result?.tasks?.length){
    const task=job.result.previews[0];
    status.textContent=task.awaitingApproval?'首条已通过复审，请看原片对照并确认后续做':task.continuity?.deferred?'成片已保留，等待复核 · '+task.continuity.reason:task.diagnosticPreview
      ? `未达本批交付要求 · 检查预览可播放 · 目标 ${task.replacementCoverage?.targetPercent??'—'}%`
      : '当前组合预览可播放';
  }else status.textContent=job.status==='completed'
    ? `本批交付 ${job.result.tasks.filter(t=>window.deliveryStatus(t)==='合格').length}${requested?'/'+requested:''} 条`
    : '生成停止：'+job.error;
  window.showTrialChecks?.(job.result);
}
function watchJob(job){
  if (job.type==='library-vision') return watchLibraryVision(job);
  if (job.type==='storyboard-ai') return window.resumeStoryboardAI?.(job);
  if(polling.has(job.id))return;polling.add(job.id);const submittedRevision=revision;
  let shownResult;
  async function tick(j){
    const pre=j.type==='preflight';
    if(['queued','running'].includes(j.status)){
      if(pre){
        $('runPreflight').disabled=true;
        $('runPreflight').textContent=j.message||'检查中…';
      }else{
        updateBatchOutput(j);
        renderJobActive=true;
        $('renderStatus').classList.remove('hidden');
        const elapsed=Math.max(0,Math.floor((Date.now()-Date.parse(j.createdAt))/1000));
        const clock=Number.isFinite(elapsed)?Math.floor(elapsed/60)+' 分 '+elapsed%60+' 秒':'';
        const message=[j.message||'生成中',clock&&'用时 '+clock].filter(Boolean).join(' · ');
        if(window.jingceUI?.enabled){
          $('jcLog').hidden=false;$('jcLog').textContent=message;
        }else $('renderStatus').textContent=message;
        updateRenderButtons();
        const resultKey=JSON.stringify(j.result);
        if(resultKey!==shownResult){
          window.showTrialChecks?.(j.result);
          shownResult=resultKey;
        }
      }
      setTimeout(async()=>{try{tick((await api('/api/job?id='+encodeURIComponent(j.id))).job)}catch(e){
        if(/不存在|禁用|切换产品/.test(e.message)){
          polling.delete(job.id);renderJobActive=false;updateRenderButtons();$('runPreflight').disabled=false;toast(e.message);return;
        }
        $('renderStatus').textContent='后台状态暂时不可用，正在重新连接…';
        setTimeout(()=>tick(j),3000)
      }},1400);
      return;
    }
    polling.delete(job.id);
    if(pre){$('runPreflight').disabled=false;$('runPreflight').textContent='检查当前方案';if(j.status==='completed'&&submittedRevision===revision)applyPreflight(j.result);else if(j.status==='failed')toast(j.error)}
    else{const finishedLocal=renderJobActive&&j.localMode;
      renderBatchResult(j);renderJobActive=false;updateRenderButtons();
      if(finishedLocal)window.studioEstimate?.();
      if(j.result?.replenishment?.imported)api('/api/status').then(s=>{data.assets=s.assets;renderAssets();invalidate(true)}).catch(e=>toast(e.message));
    }
  }tick(job);
}
function showLibraryVisionResult(job){
  const status=$('libraryVisionStatus'), details=$('libraryVisionFailures');
  const failures=job.result?.failures||[], saved=job.result?.saved||[];
  const indexed=saved.filter(asset=>asset.segments>0).length;
  const empty=saved.filter(a=>a.segments===0);
  const unprocessed=data.assets.filter(pendingVision).length;
  const issues=[...failures,...empty.map(a=>({name:a.name,error:'没有识别出可剪片段'}))];
  status.textContent=job.status==='failed'?job.error:
    `${indexed} 个素材已生成镜头描述，共 ${saved.reduce((n,a)=>n+a.segments,0)} 段`+
    (empty.length?` · ${empty.length} 个未找到可剪片段`:'')+
    (unprocessed?` · ${unprocessed} 个未完成，可重试`:'');
  $('analyzeLibrary').hidden=!unprocessed;
  details.hidden=!issues.length;
  details.open=false;
  details.querySelector('summary').textContent=`查看识别明细（${issues.length} 个）`;
  details.querySelector('ul').replaceChildren(...issues.map(({name,error})=>{
    const row=document.createElement('li');
    row.textContent=`${name} · ${error}`;
    return row;
  }));
  return indexed;
}
async function watchLibraryVision(job){
  if(polling.has(job.id))return;
  polling.add(job.id);
  const button=$('analyzeLibrary'),status=$('libraryVisionStatus');
  button.disabled=true;
  try{
    while(['queued','running'].includes(job.status)){
      status.textContent=job.message;
      await new Promise(resolve=>setTimeout(resolve,1500));
      job=(await api('/api/job?id='+encodeURIComponent(job.id))).job;
    }
    const {assets,workspaceId}=await api('/api/status');
    if(workspaceId!==currentWorkspaceId)return;
    data.assets=assets;
    renderAssets();
    if(showLibraryVisionResult(job))invalidate(true);
    toast(status.textContent);
  }catch(error){status.textContent=error.message;button.hidden=false}
  finally{polling.delete(job.id);button.disabled=false}
}
$('analyzeLibrary').onclick=async()=>{
  const button=$('analyzeLibrary');
  button.disabled=true;
  try{
    const {assets,workspaceId}=await api('/api/status');
    if(workspaceId!==currentWorkspaceId)return toast('产品已切换，请重新打开当前产品');
    if(!assets.length)return toast('请先扫描当前产品素材库');
    const pending=assets.filter(pendingVision).length;
    if(!pending){$('libraryVisionStatus').textContent='没有待识别的新增素材';return;}
    if(!confirm(`将一次提交 ${pending} 条待识别素材，后台逐条向火山方舟发送关键帧，可能产生调用费用。继续？`))return;
    const result=await post('/api/library/analyze',{all:true});
    if(result.job)await watchLibraryVision(result.job);
    else $('libraryVisionStatus').textContent=result.message;
  }catch(error){toast(error.message)}
  finally{button.disabled=false}
};
async function chatCutRequest(action,result){
  if(!data.benchmark||!data.scenes.length)throw Error('请先分析对标成片');
  await persistDraft();
  return post('/api/storyboard/chatcut',{action,result});
}
$('exportChatCut').onclick=async()=>{
  try{
    const {task}=await chatCutRequest('export');
    if(!task.assets.length)throw Error('当前素材库没有已识别的干净片段');
    const url=URL.createObjectURL(new Blob([JSON.stringify(task,null,2)],{type:'application/json'}));
    const link=document.createElement('a');
    link.href=url;link.download='镜策-ChatCut-找素材任务.json';link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
    $('chatCutStatus').textContent=`已导出 ${task.shots.length} 镜和 ${task.assets.length} 条素材`;
  }catch(error){$('chatCutStatus').textContent=error.message}
};
$('importChatCut').onclick=()=>$('chatCutFile').click();
$('chatCutFile').onchange=async event=>{
  const file=event.currentTarget.files[0];
  if(!file)return;
  event.currentTarget.value='';
  try{
    if(file.size>1024*1024)throw Error('候选 JSON 过大');
    const result=JSON.parse(await file.text());
    const {accepted,rejected}=await chatCutRequest('import',result);
    if(accepted)invalidate(true);
    const detail=rejected[0]?.reason;
    $('chatCutStatus').textContent=`已导入 ${accepted} 条候选。`+
      (accepted?'下次匹配会使用这些候选。':'')+(detail?` 有 ${rejected.length} 条不合格，首条原因为：${detail}`:'');
  }catch(error){$('chatCutStatus').textContent=error.message}
};
$('clearChatCut').onclick=async()=>{
  try{
    await chatCutRequest('clear');
    invalidate(true);
    $('chatCutStatus').textContent='已清除导入的候选，重新匹配时会使用当前素材库。';
  }catch(error){$('chatCutStatus').textContent=error.message}
};
async function generate(keepLocks=false,previousPlan=data.plan){
  if(window.jcFramework?.local()){window.jingceUI.previewPlan();return false}
  if(window.jcFramework?.enabled()&&!window.jcFramework.valid(true))return false;
  if(productionMode()==='original'&&previousPlan.some(s=>s.pickMode))keepLocks=true;
  if(!data.benchmark||!data.scenes.length){toast('请先分析对标视频并完成分段');return false;}
  $('generatePlan').disabled=true;$('regenerate').disabled=true;
  try{const mode=productionMode();if(mode==='original')await persistDraft();const r=await post('/api/storyboard/plan',{sourceSelection:window.sourceUI?.request(previousPlan===data.plan),candidatePreview:true,repeatPolicy:window.jcFramework?.policy(),creatorSegments:window.jcFramework?.enabled()||!!$('creatorSegments')?.checked,replacementBasis:mode==='original'?'replaceable':undefined,matchingStrategy:matchingStrategy(),materialScope:materialScope(),productionMode:mode,benchmarkId:data.benchmark.id,scenes:data.scenes,glossary:$('productGlossary').value,count:$('variantCount').value,replacementTargetPercent:window.jcFramework?.enabled()?30:mode==='original'?$('replacementTarget').valueAsNumber:undefined,differencePolicy:data.differencePolicy,optimize:mode==='rewrite'&&!keepLocks,keepLocks,previousPlan,trial:true});if(mode==='rewrite')data.scenes=r.scenes;data.variants=r.variants;data.creatorAssets=r.creatorAssets||data.creatorAssets;data.candidatesByScene=r.candidatesByScene;data.candidateTotals=r.candidateTotals;data.activeVariant=0;data.plan=r.variants[0]?.plan||[];planStale=false;syncText();renderStory();renderVariants();renderTimeline();invalidate();$('optimizationNote').textContent=r.note;$('changesPanel').hidden=!r.changes.length;$('changesList').innerHTML=r.changes.map(c=>'<div><del>'+esc(c.before)+'</del><br>'+esc(c.after)+'</div>').join('');await persistDraft();toast(mode==='original'?'已自动匹配，可预览或批量生成':'方案已生成，请检查待确认镜头');return true;}catch(e){toast(e.message);return false;}finally{$('generatePlan').disabled=false;$('regenerate').disabled=false}
}
async function ensureAutomaticPlan(){
  if(!planStale&&data.variants.length&&data.variants.every(variant=>variant.autoMatched&&variant.replacementPolicy===9&&JSON.stringify(variant.replacementBudget?.repeatPolicy)===JSON.stringify(window.jcFramework?.policy())&&(!window.jingceUI?.enabled||variant.replacementBudget?.sourceRevision===window.sourceUI?.request(true)?.revision&&variant.replacementBudget?.version&&JSON.stringify(variant.replacementBudget.selection)===JSON.stringify(window.sourceUI.request()?.ids))&&!!variant.creatorSegments===(window.jcFramework?.enabled()||!!$('creatorSegments')?.checked)&&variant.replacementBasis==='replaceable'&&variant.matchingStrategy===matchingStrategy()&&variant.materialScope===materialScope()&&
    (window.jcFramework?.enabled()||variant.replacementTargetPercent===$('replacementTarget').valueAsNumber)&&variant.requestedOutputCount===$('variantCount').valueAsNumber))return true;
  return generate(Boolean(data.plan.length));
}
function preflightRequest(){
  return {plan:data.plan,sourceSelection:window.sourceUI?.request(true),repeatPolicy:window.jcFramework?.policy(),creatorSegments:window.jcFramework?.enabled()||!!$('creatorSegments')?.checked,matchingStrategy:matchingStrategy(),materialScope:materialScope(),productionMode:productionMode(),autoMatched:data.variants[data.activeVariant]?.autoMatched===true,benchmarkId:data.benchmark?.id,
    replacementBasis:productionMode()==='original'?'replaceable':undefined,
    replacementTargetPercent:window.jcFramework?.enabled()?30:productionMode()==='original'&&$('replacementTarget').checkValidity()?$('replacementTarget').valueAsNumber:undefined,
    script:$('scriptText').value,voiceMode:$('voiceMode').value,referenceText:$('benchmarkReference').value,deep:true};
}
async function renderBatch(preview){
  if(renderSubmitting||renderJobActive)return;
  const mode=productionMode();
  const framework=window.jcFramework?.enabled();
  if(preview&&window.jcFramework?.local())return window.jingceUI.previewPlan();
  const direct=framework&&!preview;
  const target=$('replacementTarget');
  if(mode==='original'&&matchingStrategy()==='adaptive'&&Number(data.version?.split('.')[0])<9)
    return toast('当前服务仍为旧版。等现有任务结束后重启镜策，再使用新版预审与素材范围。');
  if(mode==='original'&&(!(framework?window.jcFramework.valid(true):target.reportValidity())||window.sourceUI?.ready()===false))return;
  const replacementTargetPercent=framework?30:mode==='original'?target.valueAsNumber:undefined;
  renderSubmitting=true;
  if(window.jingceUI?.enabled)window.jcResults.status('正在检查原片和素材…','busy');
  else $('renderStatus').textContent='正在准备方案并核对原片、素材及锁定区间…';
  updateRenderButtons();
  try{
    if(direct){
      if(!data.benchmark?.id)return toast('请先上传一条对标视频');
    }else if(mode==='original'){
      if(!await ensureAutomaticPlan()){$('renderStatus').textContent='初选失败，请检查原片和素材';return}
      const checkedRevision=revision;
      const gate=await post('/api/preflight',{...preflightRequest(),replacementTargetPercent});
      if(checkedRevision!==revision)return toast('方案已更新，请重新生成');
      applyPreflight(gate);
      if(!gate.passed){$('renderStatus').textContent=gate.checks?.filter(c=>!c.ok).map(c=>c.detail||c.message).filter(Boolean).join(' · ')||'请展开高级设置查看未通过的检查';return toast('成片检查未通过，请查看检查结果')}
    }else{
      if(planStale)return toast('脚本或素材已变化，请重新匹配');
      if(!data.preflightPassed)return toast('请先检查当前方案');
    }
    const candidates=preview?[data.variants[data.activeVariant]]:data.variants;
    const variants=direct?[]:candidates.filter(variantReady);
    if(!direct&&!variants.length)return toast('没有可生成的方案');
    const voiceMode=mode==='original'?'original':$('voiceMode').value,voiceAuthorized=$('trialVoiceAuthorized')?.checked===true;
    if(voiceMode==='clone'&&!voiceAuthorized)return toast('请先确认参考声音使用授权');
    if(mode!=='original'&&!preview&&!confirm(`将生成已确认的 ${variants.length} 组，跳过未确认的 ${candidates.length-variants.length} 组。继续？`))return;
    const reviewConsentKey='shotflow-action-review-v5:'+currentWorkspaceId;
    if(!direct&&mode==='original'&&!(data.phStudio&&currentWorkspaceId==='遮瑕液')&&localStorage.getItem(reviewConsentKey)!=='1'){
      if(!confirm('通过方舟分析对标和素材关键帧及分镜文字，缺料时回查本产品素材，入库后自动续做。识别和复核会产生调用费用，新增付费去字幕按批确认。继续？')){$('renderStatus').textContent='已取消，尚未提交生成';return}
      localStorage.setItem(reviewConsentKey,'1');
    }
    const submitRevision=revision;
    const frozen=direct?window.jcFramework.current():null;
    await persistDraft();
    if(direct&&submitRevision!==revision)throw Error('设置已有变化，请重新生成');
    const plans=variants.map(v=>({...v,plan:v.plan.map(({candidates,...shot})=>shot)}));
    const r=await post('/api/jobs/render-batch',{sourceSelection:window.sourceUI?.request(true),creatorSegments:framework||!!$('creatorSegments')?.checked,repeatPolicy:window.jcFramework?.policy(),matchingStrategy:matchingStrategy(),materialScope:materialScope(),variants:direct?undefined:plans,productionMode:mode,benchmarkId:data.benchmark.id,
      actionReviewAuthorized:!direct&&mode==='original',replacementBasis:mode==='original'?'replaceable':undefined,replacementTargetPercent,differencePolicy:data.differencePolicy,autoRefill:!direct&&mode==='original'&&!preview,
      replacementPreview:mode==='original'&&preview,
      previewPolicy:data.phStudio&&currentWorkspaceId==='遮瑕液'?'joint':'first',
      phAutoIntake:!direct&&!!(data.phStudio&&currentWorkspaceId==='遮瑕液'&&$('phAutoIntake')?.checked&&!preview&&mode==='original'),
      originalCoverageRange:mode==='original'&&!preview,
      requestedOutputCount:mode==='original'&&!preview?$('variantCount').valueAsNumber:undefined,
      voiceMode,voiceAuthorized,referenceText:$('benchmarkReference').value,coverOriginalSubtitles:$('coverOriginal').checked,resolution:preview?'720':$('resolution').value,...frozen});
    if(direct&&!r.reused)window.jcFramework.submitted?.(r.job);
    if(!preview&&!r.reused&&$('phAutoIntake')){
      $('phAutoIntake').checked=false;
      $('phAutoIntake').dispatchEvent(new Event('change'));
    }
    watchJob(r.job);
    toast('已提交后台，可切换栏目');
  }catch(e){if(window.jingceUI?.enabled)window.jcResults.status(e.message,'check');else $('renderStatus').textContent=e.message;toast(e.message)}
  finally{renderSubmitting=false;updateRenderButtons()}
}
$('selectBenchmark').onclick=async()=>{
  if(window.hasUnsavedTranscriptEdit?.())return toast('请先保存整理稿修改');
  if(renderJobActive||renderSubmitting)return toast('生成完成后可以更换对标');
  const button=$('selectBenchmark');
  button.disabled=true;
  button.textContent='正在识别字幕和优化段落…';
  window.jcQuick?.upload(true);
  updateRenderButtons();
  try{
    if(data.benchmark)await persistDraft();
    const result=await post('/api/benchmark/select');
    if(result.cancelled)return;
    if(result.restored){
      switchingProduct=true;
      location.reload();
      return;
    }
    data.benchmark=result.analysis;
    window.refreshWholeLibrary?.().catch(()=>toast('整段信息刷新失败，请重新打开素材库'));
    data.scenes=result.analysis.scenes;
    data.variants=[];
    data.plan=[];
    data.candidatesByScene=null;data.candidateTotals=null;
    data.modePlans=null;
    legacyDraft=null;
    storyPage=0;
    planStale=false;
    renderBenchmark();
    renderStory();
    renderVariants();
    renderTimeline();
    invalidate();
    await window.loadRecognition?.();
    await persistDraft();
    if(parseFloat(data.version)<12.1)window.autoReviewStoryBoundaries?.();
    toast(window.jcFramework?.local()?'对标已导入，正在匹配素材':
      result.analysis.preparation.subtitles==='ready'?'已打开校准字幕稿与内容段落':'已拆解内容段落，字幕使用情况见整理稿');
  }catch(error){toast(error.message)}
  finally{
    button.disabled=false;button.textContent='选择并分析对标';
    window.jcQuick?.upload(false);
    updateRenderButtons();
  }
};
let libraryBusy=false, switchingProduct=false;

async function loadLibraryProducts() {
  const picker=$('libraryProduct');
  const {workspaces}=await api('/api/workspaces');
  picker.replaceChildren(...workspaces.map(product=>new Option(product.name,product.id)));
  picker.value=currentWorkspaceId;
  picker.disabled=false;
}

$('libraryProduct').onchange=async event=>{
  const picker=event.currentTarget;
  if(window.hasUnsavedTranscriptEdit?.()){
    picker.value=currentWorkspaceId;
    return toast('请先保存整理稿修改');
  }
  if(libraryBusy){picker.value=currentWorkspaceId;return;}
  const id=picker.value;
  if(!id||id===currentWorkspaceId)return;
  picker.disabled=true;
  try{
    if(data.benchmark)await persistDraft();
    const url=new URL(location.href);
    url.searchParams.set('workspace',id);
    url.searchParams.set('product',picker.selectedOptions[0].text);
    url.searchParams.delete('mediakit');
    switchingProduct=true;
    location.assign(url);
  }catch(error){
    picker.value=currentWorkspaceId;
    picker.disabled=false;
    toast('草稿保存失败，请重试。'+error.message);
  }
};
async function updateLibrary(route){
  if(libraryBusy)return;
  libraryBusy=true;
  const auto=route==='/api/library/rescan';
  const status=$('libraryVisionStatus');
  const buttons=['clearLibrary','rescan','rescanHere','selectFolder'].map($);
  buttons.forEach(button=>{button.disabled=true});
  const picker=$('libraryProduct'), pickerDisabled=picker.disabled;
  picker.disabled=true;
  try{
    if(auto)status.textContent='正在本机扫描素材目录和现有标签…';
    const result=await post(route,auto?{identifyNew:true}:{});
    if(result.cancelled)return;
    status.textContent='';
    $('libraryVisionFailures').hidden=true;
    data.creatorAssets=result.creatorAssets||[];
    data.wholeLibrary=result.wholeLibrary||[];
    data.assets=result.assets;data.libraryRoot=result.libraryRoot;data.libraryCleared=result.libraryCleared===true;data.libraryUnavailable=false;
    assetPage=0;
    invalidate(true);renderAssets();renderVariants();renderTimeline();
    window.jcStock?.refresh();
    if(auto){
      const vision=result.vision;
      if(vision?.job){
        toast(`已扫描，${vision.job.assetCount} 个素材进入识别队列`);
        status.textContent=vision.job.message;
        void watchLibraryVision(vision.job);
      }else{
        status.textContent=vision?.message||'本地扫描完成';
        if(vision?.retry||!vision)$('analyzeLibrary').hidden=!data.assets.some(pendingVision);
        toast(status.textContent);
      }
      return;
    }
    toast(data.libraryCleared?'素材列表已清空，等待重新扫描':'已读取 '+data.assets.length+' 个素材');
  }catch(error){if(auto)status.textContent=error.message;toast(error.message)}
  finally{
    libraryBusy=false;
    picker.disabled=pickerDisabled;
    buttons.forEach(button=>{button.disabled=false});
    $('clearLibrary').disabled=!data.libraryRoot||data.libraryCleared;
  }
}
$('selectFolder').onclick=()=>updateLibrary('/api/library/select');
$('rescan').onclick=()=>updateLibrary('/api/library/rescan');
$('clearLibrary').onclick=()=>updateLibrary('/api/library/clear-list');
$('restoreSourceScenes').onclick=()=>{const segments=data.benchmark?.segments?.filter(s=>s.text&&s.end>s.start);if(!segments?.length)return toast('没有原片识别记录，请重新分析对标');if(!confirm('按原片识别时间重建分段？当前稿会保留备份，重建后需重新校对与匹配。'))return;legacyDraft=legacyDraft||draft();data.scenes=segments.map((s,i)=>({id:'source-'+i,start:s.start,end:s.end,text:s.text,originalText:s.text,stage:'general',visualIntent:'',timingSource:'speech-recognition',needsReview:true}));data.plan=[];data.variants=[];storyPage=0;syncText();invalidate(true);renderStory();renderVariants();renderTimeline();window.checkStoryContinuity?.({quiet:true});toast('已恢复原片分段，正在检查连续画面')};
$('chooseOriginal').onclick=()=>$('selectBenchmark').click();
$('addMaterial').onclick=()=>{
  const menu=$('materialMenu');menu.hidden=!menu.hidden;
  $('addMaterial').setAttribute('aria-expanded',String(!menu.hidden));
};
$('newLibrary').onclick=()=>$('selectFolder').click();
$('rescanHere').onclick=()=>$('rescan').click();
$('newFinished').onclick=()=>window.openFinishedIntake(true);
$('seeLibrary').onclick=()=>{
  if(window.jingceUI?.enabled)return window.jingceUI.materials();
  $('productionDetails').open=true;
  document.querySelector('.card.library').scrollIntoView({block:'start',behavior:'smooth'});
};
$('importFirstBenchmark').onclick=()=>$('selectBenchmark').click();
$('openShotSettings').onclick=()=>{
  $('productionDetails').open=true;
  document.querySelector('.storyboard-card').scrollIntoView({block:'start',behavior:'smooth'});
};
$('generatePlan').onclick=()=>generate();$('regenerate').onclick=()=>generate(true);$('render').onclick=()=>renderBatch(false);$('renderPreview').onclick=()=>renderBatch(true);
$('runPreflight').onclick=async()=>{
  const mode=productionMode();
  if(mode==='original'&&!await ensureAutomaticPlan())return;
  if(planStale)return toast('脚本或素材已变化，请重新匹配');
  if(!data.plan.length)return toast('请先生成镜头方案');
  if(mode==='rewrite'&&$('voiceMode').value==='clone'&&!$('trialVoiceAuthorized')?.checked)return toast('请先确认参考声音使用授权');
  try{if(mode==='original')await persistDraft();watchJob((await post('/api/jobs/preflight',preflightRequest())).job)}catch(e){toast(e.message)}
};
for(const id of ['voiceMode','benchmarkReference','coverOriginal','resolution'])$(id).addEventListener('change',()=>invalidate());
$('productGlossary').addEventListener('input',()=>invalidate(true));$('variantCount').addEventListener('change',()=>invalidate(true));
$('clearWorkflowDraft').onclick=async()=>{if(!confirm('清空当前产品脚本编辑和方案？素材和历史成片会保留。'))return;try{await api(draftUrl,{method:'DELETE'});data.variants=[];data.plan=[];data.scenes=data.benchmark?.scenes||[];planStale=false;syncText();renderStory();renderVariants();renderTimeline();invalidate()}catch(e){toast(e.message)}};
async function load(){try{await post('/api/workspace/use',{id:currentWorkspaceId});const [status,saved,story]=await Promise.all([api('/api/status'),api(draftUrl),api('/api/storyboard')]);data={...data,...status,scenes:story.scenes};
  currentProductName=status.workspaceName;$('productGlossary').value=story.glossary||'';renderBenchmark();restoring=true;const d=window.ShotflowPlanPreview.compact(migrateDraft(saved.draft));legacyDraft=d?.legacyDraft||null;if(d&&d.benchmarkId===data.benchmark?.id&&Array.isArray(d.scenes)){data.scenes=d.scenes;data.variants=d.variants||[];data.candidatesByScene=d.candidatesByScene;data.candidateTotals=d.candidateTotals;data.modePlans=d.modePlans;data.activeVariant=Math.min(d.activeVariant||0,Math.max(0,data.variants.length-1));data.plan=d.plan||data.variants[data.activeVariant]?.plan||[];if(data.variants[data.activeVariant])data.variants[data.activeVariant].plan=data.plan;$('benchmarkReference').value=d.referenceText||'';$('productGlossary').value=d.glossary||'';$('voiceMode').value=d.voiceMode||'system';$('variantCount').value=d.variantCount||5;$('coverOriginal').checked=d.coverOriginal===true;$('resolution').value=d.resolution||'720';planStale=!!d.planStale||!!status.libraryCleared}else{$('voiceMode').value='system'}restoring=false;syncText();renderAssets();renderStory();renderVariants();renderTimeline();$('engineDot').classList.add('ready');$('engineStatus').textContent=currentProductName+' · 镜策 '+status.version;updateRenderButtons();const latestVision=status.jobs?.find(job=>job.type==='library-vision');if(latestVision&&['completed','failed'].includes(latestVision.status))showLibraryVisionResult(latestVision);
  const jobs=status.jobs||[];
  const latestRender=jobs.find(job=>job.type==='render-batch'&&(!job.benchmarkId||job.benchmarkId===data.benchmark?.id)&&
    [...job.result?.tasks||[],...job.result?.previews||[]].every(task=>!task.benchmarkId||task.benchmarkId===data.benchmark?.id));
  jobs.filter(job=>['preflight','storyboard-ai','library-vision'].includes(job.type)&&['queued','running'].includes(job.status)).forEach(watchJob);
  document.title=currentProductName+' · 对标拆解与成片';
  if(latestRender&&data.benchmark){
    // Restore saved results after the workbench has mounted its controls.
    if(document.readyState==='loading')await new Promise(done=>document.addEventListener('DOMContentLoaded',done,{once:true}));
    window.studioReady?.();
    watchJob(latestRender);
  }
  window.loadRecognition?.();void loadLibraryProducts().catch(error=>toast(error.message))}catch(e){restoring=false;$('engineStatus').textContent=e.message;toast(e.message)}}
window.addEventListener('pagehide',()=>{clearTimeout(draftTimer);if(!switchingProduct&&!restoring&&data.benchmark)fetch(draftUrl,{method:'POST',headers:{'Content-Type':'application/json','X-Shotflow-Workspace':encodeURIComponent(currentWorkspaceId)},body:JSON.stringify({draft:draft()}),keepalive:true}).catch(()=>{})});
function openShotflowHistory(){
  const dialog=$('shotflowHistory');
  $('shotflowHistoryTitle').textContent=`${currentProductName} · 历史任务（${data.tasks.length} 条）${data.blockedHistoryCount?' · 已隐藏 '+data.blockedHistoryCount+' 条含禁用素材的记录':''}`;
  pauseOriginalPlayers();
  if(data.tasks.length)showHistoryOutputs(data.tasks);
  else $('historyOutput').textContent='当前产品暂无历史任务。';
  dialog.showModal();
}
$('openShotflowHistory').onclick=openShotflowHistory;
$('closeShotflowHistory').onclick=()=>$('shotflowHistory').close();
$('shotflowHistory').addEventListener('close',()=>{
  $('historyOutput').querySelector('video')?.pause();
  $('historyOutput').replaceChildren();
});
for(const button of document.querySelectorAll('button[data-nav-target]')){
  button.onclick=async()=>{
    try {
      if(data.benchmark)await persistDraft();
      const url=new URL(button.dataset.navTarget,location.origin);
      url.searchParams.set('workspace',currentWorkspaceId);
      url.searchParams.set('product',currentProductName);
      location.href=url.href;
    }catch(error){toast('草稿未保存，暂未离开：'+error.message);}
  };
}
load().then(()=>{
  if(window.jingceUI)window.studioReady?.();else window.addEventListener('DOMContentLoaded',()=>window.studioReady?.(),{once:true});window.loadStoryboardAI?.();window.syncTrialVoice?.();window.validateProductionMode?.();
  $('openShotflowHistory').disabled=false;
  if(params.get('history')==='1'&&!$('shotflowHistory').open)openShotflowHistory();
});
