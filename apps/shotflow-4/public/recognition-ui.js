/* Import supplies the initial draft. Later calibration keeps manual edits. */
(()=>{
let review=null,page=0,activeJob='',loadedBenchmark='',loading='';
let regionSave=Promise.resolve();
let transcriptRows=[],editing=false;
const recognitionSync=()=>window.ShotflowRecognitionSync;
const block=document.createElement('section');block.className='card recognition-card';
block.innerHTML=`<div class="card-head"><div><small>字幕优先 · 声音兜底</small><h2>字幕辅助校对</h2><p>核对稿优先采用对应画面字幕；没有可用字幕时采用声音。差异仍需确认，已编辑或确认的内容不覆盖。</p></div><button id="runRecognition" class="primary">结合字幕重新校对</button></div>
<details id="recognitionSettings"><summary>字幕选区、产品词库与已校对原稿</summary><div class="recognition-settings-grid"><div><div class="ocr-preview"><img id="ocrFrame" alt="字幕识别区域预览"><div id="ocrRegion"></div></div><button id="ocrPreview" class="ghost">用当前播放位置查看选区</button><p>只框口播字幕，避开顶部说明、包装字和底部资质。选区不是遮罩，不会修改视频。</p></div><div><div class="two"><label>左侧 %<input id="roiX" type="number" value="4" min="0" max="90"></label><label>顶部 %<input id="roiY" type="number" value="70" min="0" max="97"></label><label>宽度 %<input id="roiW" type="number" value="92" min="10" max="100"></label><label>高度 %<input id="roiH" type="number" value="24" min="3" max="100"></label></div><label>当前产品术语与纠错词<textarea id="recognitionGlossary" rows="4" placeholder="一行一个正确术语；纠错写法：错词=正确词"></textarea></label><div class="two"><label>识别错词<input id="termWrong" maxlength="80" placeholder="例如：软魔"></label><label>确认正确词<input id="termRight" maxlength="80" placeholder="例如：软膜"></label></div><button id="rememberTerm" class="ghost">记入当前产品词库</button> <button id="saveRecognitionSettings" class="ghost">保存词库与选区</button><label class="check"><input id="useConfirmedScript" type="checkbox" checked>同一视频优先复用人工确认稿</label><div id="knownScripts"></div></div></div></details>
<div id="recognitionProgress" role="status">选择对标后可进行字幕交叉校对。结果只作为候选，不会直接覆盖原稿。</div><div id="recognitionReview" hidden><p id="recognitionSummary"></p><div id="recognitionRows"></div><div id="recognitionPages" class="story-pages"></div><details><summary>未对应到口播的画面文字（不自动写入口播）</summary><div id="unmatchedSubtitles"></div></details><div class="recognition-bottom"><button id="applyRecognition" class="primary">应用核对稿到分段脚本</button><label class="check"><input id="reviewedTranscript" type="checkbox">我已对照原片核对全文与分段时间</label><button id="saveConfirmedScript" class="ghost">保存为本产品已校对原稿</button></div></div>`;
const dialog=document.createElement('dialog');dialog.className='recognition-dialog';dialog.setAttribute('aria-label','字幕校准');
const close=document.createElement('button');close.className='ghost recognition-close';close.textContent='完成校准 · 返回';close.onclick=()=>dialog.close();
dialog.append(close,block);document.body.append(dialog);
const transcript=$('benchmarkTranscript'),transcriptLabel=transcript.closest('label');
transcriptLabel.firstChild.textContent='整理稿';
const toolbar=document.createElement('div');toolbar.className='transcript-toolbar';
toolbar.innerHTML='<span id="transcriptState">字幕优先 · 声音兜底</span><button id="saveTranscriptEdit" class="primary" hidden>保存修改</button><button id="quickRecognition" class="ghost">生成字幕整理稿</button><button id="openCalibration" class="ghost">校准</button><button id="useOrganizedScript" class="primary" hidden>使用此稿</button>';
transcriptLabel.before(toolbar);
transcriptLabel.after($('recognitionProgress'));
$('recognitionProgress').textContent='可直接改字，保存后同步到分镜。请保留每行对应的字幕时间。';
$('openCalibration').onclick=()=>{if(editing)return toast('请先保存整理稿修改');dialog.showModal()};
$('quickRecognition').onclick=()=>$('runRecognition').click();
$('useOrganizedScript').onclick=()=>$('applyRecognition').click();
function sceneRows(){
  return data.scenes.flatMap((scene,index)=>String(captionFor(scene)).split('\n')
    .filter(text=>text.trim()).map((text,line)=>({text,index,line})));
}
function updateEditor(){
  syncText();
  invalidate(true);
  renderStory();
  renderVariants();
  renderTimeline();
}
function editReviewedUnit(unit,text){
  const before=unit.text;
  unit.text=text;
  unit.manualText=true;
  unit.confirmed=false;
  unit.needsReview=true;
  return {unit,before};
}
function synchronizeEdits(edits,manual=true){
  if(!edits.length||!recognitionSync())return 0;
  const {scenes,linked}=recognitionSync().syncUnitEdits(data.scenes,edits,{manual});
  if(scenes.some((scene,i)=>scene!==data.scenes[i])){
    data.scenes=scenes;
    updateEditor();
  }
  return linked.size;
}
transcript.oninput=()=>{
  editing=true;
  $('saveTranscriptEdit').hidden=false;
  $('recognitionProgress').textContent='改完后点「保存修改」，保留原有行数可沿用逐句时间。';
};
window.hasUnsavedTranscriptEdit=()=>editing;
transcript.onkeydown=event=>{
  if(event.key==='Enter'&&(event.metaKey||event.ctrlKey)){event.preventDefault();$('saveTranscriptEdit').click()}
};
$('saveTranscriptEdit').onclick=async()=>{
  if(!editing||!data.benchmark||!recognitionSync())return;
  const lines=transcript.value.split(/\r?\n/).map(line=>line.trim());
  if(lines.length!==transcriptRows.length||lines.some(line=>!line||line.length>1000)){
    $('recognitionProgress').textContent='请保留原有行数，每行填写一条字幕。调整分段和时间可进入「校准」。';
    return;
  }
  const edits=[];
  const sceneLines=new Map();
  transcriptRows.forEach((row,i)=>{
    if(row.text.trim()===lines[i])return;
    if(row.unit){edits.push(editReviewedUnit(row.unit,lines[i]));return}
    const scene=data.scenes[row.index];
    const revised=sceneLines.get(row.index)||transcriptRows.filter(part=>part.index===row.index).map(part=>part.text);
    revised[row.line]=lines[i];
    sceneLines.set(row.index,revised);
    const cue=scene.recognitionSync?.text===scene.text?scene.recognitionSync?.cues?.[row.line]:null;
    const unit=cue&&!scene.captionText?.trim()&&review?.units.find(unit=>
      recognitionSync().unitMatchesCue(unit,scene,cue)&&unit.text===cue.text);
    if(unit)editReviewedUnit(unit,lines[i]);
  });
  editing=false;
  let pending=0;
  if(edits.length)pending=edits.length-synchronizeEdits(edits);
  if(sceneLines.size){
    data.scenes=data.scenes.map((scene,i)=>sceneLines.has(i)?recognitionSync().editSceneLines(scene,sceneLines.get(i)):scene);
    updateEditor();
  }
  render();
  try{
    await persistDraft();
    $('recognitionProgress').textContent=pending
      ?`已保存修改。还有 ${pending} 条需在「校准」确认对应分镜。`
      :'整理稿已保存，分镜文字与字幕已同步。';
  }catch(error){toast(error.message)}
};
// Keep the long evidence list out of the main page. The overview is explicit
// about whether it is a candidate or the script currently used for production.
window.refreshRecognitionOverview=()=>{
  const current=review?.benchmarkId===data.benchmark?.id?review:null;
  const candidate=current&&!current.applied;
  if(!editing){
    transcriptRows=candidate?current.units.map(unit=>({text:unit.text,unit})):sceneRows();
    transcript.value=transcriptRows.map(row=>row.text).join('\n');
    $('saveTranscriptEdit').hidden=true;
  }
  const pending=current?.units.filter(unit=>!unit.confirmed).length||0;
  $('transcriptState').textContent=current?.applied&&current.automatic
    ?(data.benchmark.preparation?.subtitles==='audio'?'声音稿 · 可调整字幕选区':'已自动校准'+(current.matched?' · 已对齐 '+current.matched+' 镜':'')+(pending?' · '+pending+' 处待复核':''))
    :candidate?'字幕优先整理稿 · '+pending+'处待校准'+(current.matched?' · 已对齐 '+current.matched+' 镜':' · 待同步'):'当前使用稿 · 可直接编辑';
  $('useOrganizedScript').hidden=!candidate;
  $('quickRecognition').disabled=!!activeJob;
  $('quickRecognition').textContent=activeJob?'字幕整理中…':review?'重新整理':'生成字幕整理稿';
};
const video=$('benchmarkVideo'),mediaColumn=document.createElement('div'),stage=document.createElement('div');
mediaColumn.className='recognition-media-column';stage.className='recognition-video-stage';video.before(mediaColumn);mediaColumn.append(stage);stage.append(video);
const overlay=document.createElement('div');overlay.className='recognition-roi-layer';overlay.hidden=true;
overlay.innerHTML='<div id="dragSubtitleRegion" tabindex="0" role="group" aria-label="字幕识别区域，方向键移动，Shift加方向键调整大小"><span>字幕识别区</span><button type="button" data-roi-resize aria-label="拖动调整识别区域大小">↘</button></div>';
stage.append(overlay);
const roiTools=document.createElement('div');roiTools.className='recognition-roi-tools';roiTools.innerHTML='<button id="toggleSubtitleRegion" class="ghost" aria-pressed="false">调整字幕选区</button><small id="roiSaveState">选区按产品保存</small>';
mediaColumn.append(roiTools);
$('toggleSubtitleRegion').onclick=()=>{overlay.hidden=!overlay.hidden;$('toggleSubtitleRegion').setAttribute('aria-pressed',String(!overlay.hidden));$('toggleSubtitleRegion').textContent=overlay.hidden?'调整字幕选区':'收起选区';if(!overlay.hidden){video.pause();previewRegion();$('roiSaveState').textContent='拖动框体移动 · 右下角缩放 · 松手保存'}};
function fitOverlay(){const w=video.clientWidth,h=video.clientHeight,vw=video.videoWidth||w,vh=video.videoHeight||h,scale=Math.min(w/vw,h/vh);Object.assign(overlay.style,{left:(w-vw*scale)/2+'px',top:(h-vh*scale)/2+'px',width:vw*scale+'px',height:vh*scale+'px'})}
new ResizeObserver(fitOverlay).observe(video);video.addEventListener('loadedmetadata',fitOverlay);
function setRegion(r){for(const [key,id]of [['x','roiX'],['y','roiY'],['width','roiW'],['height','roiH']])$(id).value=+(r[key]*100).toFixed(2);previewRegion()}
function saveRegion(){const snapshot=region();$('roiSaveState').textContent='选区保存中…';regionSave=regionSave.catch(()=>{}).then(()=>post('/api/recognition/settings',{region:snapshot})).then(()=>{$('roiSaveState').textContent='选区已保存 · 下次自动沿用'}).catch(e=>{$('roiSaveState').textContent='保存失败，请重试';toast(e.message)});return regionSave}
const dragBox=$('dragSubtitleRegion');let drag=null;
dragBox.onpointerdown=e=>{if(e.button!==0)return;e.preventDefault();drag={pointer:e.pointerId,x:e.clientX,y:e.clientY,region:region(),rect:overlay.getBoundingClientRect(),resize:!!e.target.closest('[data-roi-resize]')};dragBox.setPointerCapture(e.pointerId)};
dragBox.onpointermove=e=>{if(!drag||drag.pointer!==e.pointerId||!drag.rect.width||!drag.rect.height)return;const dx=(e.clientX-drag.x)/drag.rect.width,dy=(e.clientY-drag.y)/drag.rect.height;setRegion(ShotflowROI.adjust(drag.region,dx,dy,drag.resize))};
function finishDrag(e){if(!drag||drag.pointer!==e.pointerId)return;drag=null;if(dragBox.hasPointerCapture(e.pointerId))dragBox.releasePointerCapture(e.pointerId);saveRegion()}
dragBox.onpointerup=finishDrag;dragBox.onpointercancel=finishDrag;
dragBox.onkeydown=e=>{const delta={ArrowLeft:[-.005,0],ArrowRight:[.005,0],ArrowUp:[0,-.005],ArrowDown:[0,.005]}[e.key];if(!delta)return;e.preventDefault();setRegion(ShotflowROI.adjust(region(),...delta,e.shiftKey));saveRegion()};
const region=()=>({x:Number($('roiX').value)/100,y:Number($('roiY').value)/100,width:Number($('roiW').value)/100,height:Number($('roiH').value)/100});
function previewRegion(){const r=region(),style={left:r.x*100+'%',top:r.y*100+'%',width:r.width*100+'%',height:r.height*100+'%'};Object.assign($('ocrRegion').style,style);Object.assign(dragBox.style,style);fitOverlay()}
function paintLibrary(scripts){$('knownScripts').textContent=scripts?.length?'当前产品已保存 '+scripts.length+' 份原稿：'+scripts.map(s=>s.name).slice(0,5).join('、'):'当前产品尚无已校对原稿。保存后，同一视频可直接复用，不套用到其他视频。'}
function touch(resetApplied=false){if(review){if(resetApplied)review.applied=false;window.refreshRecognitionOverview();$('reviewedTranscript').checked=false;$('recognitionSummary').textContent=review.units.length+'条 · '+review.units.filter(u=>!u.confirmed).length+'条待核对。'+(review.timingNote||'');$('recognitionRows').querySelectorAll('[data-rconfirm]').forEach(el=>{const pending=!review.units[+el.dataset.rconfirm].confirmed;el.textContent=pending?'确认本条':'已确认';el.closest('.recognition-row').classList.toggle('pending',pending)});scheduleDraft()}}
window.getRecognitionDraft=()=>review?{id:review.id,benchmarkId:review.benchmarkId,units:review.units,applied:!!review.applied}:null;
function render(){
  preferSubtitles();
  syncExistingScenes();
  window.refreshRecognitionOverview();
  $('recognitionReview').hidden=!review;if(!review)return;
  const total=Math.ceil(review.units.length/6);page=Math.min(page,Math.max(0,total-1));
  $('recognitionSummary').textContent=(review.fromLibrary?'已复用人工确认稿。':review.cacheHit?'已复用字幕缓存。':'')+review.units.length+'条 · '+review.units.filter(u=>!u.confirmed).length+'条待核对。'+(review.timingNote||'')+(review.warning||'');
  $('recognitionRows').innerHTML=review.units.slice(page*6,page*6+6).map((u,n)=>{const i=page*6+n;return '<article class="recognition-row '+(!u.confirmed?'pending':'')+'"><div class="recognition-row-head"><b>第 '+(i+1)+' 条 · '+esc(u.status)+'</b><button class="ghost" data-rplay="'+i+'">播放对应片段</button></div><div class="recognition-evidence"><div><small>声音识别</small><p>'+esc(u.audioText)+'</p></div><div><small>画面字幕'+(u.ocrConfidence?' · OCR '+Math.round(u.ocrConfidence*100)+'%（非正确率）':'')+'</small><p>'+esc(u.subtitleText||'未对应到清晰字幕')+'</p></div></div><label>核对稿<textarea data-rtext="'+i+'" rows="2">'+esc(u.text)+'</textarea></label><div class="recognition-row-actions"><button class="ghost" data-raudio="'+i+'">用声音稿</button><button class="ghost" data-rsubtitle="'+i+'" '+(!u.subtitleText?'disabled':'')+'>用画面字幕</button><label>起点秒<input type="number" step="0.05" min="0" data-rstart="'+i+'" value="'+u.start+'"></label><label>终点秒<input type="number" step="0.05" min="0" data-rend="'+i+'" value="'+u.end+'"></label><button class="ghost" data-rconfirm="'+i+'">'+(u.confirmed?'已确认':'确认本条')+'</button></div>'+(u.glossaryChanges?.length?'<small>采用词库规则：'+esc(u.glossaryChanges.map(c=>c.from+' → '+c.to).join('；'))+'</small>':'')+'</article>'}).join('');
  const bind=(sel,event,fn)=>$('recognitionRows').querySelectorAll(sel).forEach(el=>el.addEventListener(event,()=>fn(el)));
  function chooseText(unit,text){
    if(!text||text.length>1000||text.includes('\n'))return toast('每条字幕请输入一行有效文字');
    if(unit.text===text)return;
    const applied=synchronizeEdits([editReviewedUnit(unit,text)]);
    if(!applied)$('recognitionProgress').textContent='这条已保存在校准稿。对应分镜仍待确认。';
    touch(!applied);
  }
  bind('[data-rtext]','change',el=>chooseText(review.units[+el.dataset.rtext],el.value.trim()));
  bind('[data-rplay]','click',el=>{dialog.close();playSource(review.units[+el.dataset.rplay])});
  for(const [kind,field] of [['audio','audioText'],['subtitle','subtitleText']])bind('[data-r'+kind+']','click',el=>{const u=review.units[+el.dataset['r'+kind]];chooseText(u,u[field]);render()});
  for(const key of ['start','end'])bind('[data-r'+key+']','change',el=>{const u=review.units[+el.dataset['r'+key]];u[key]=Number(el.value);u.confirmed=false;u.needsReview=true;touch(true)});
  bind('[data-rconfirm]','click',el=>{const u=review.units[+el.dataset.rconfirm];if(!u.text.trim()||u.start<0||u.end<=u.start||u.end>data.benchmark.duration+.1)return toast('请检查文字和起止时间');u.confirmed=true;u.needsReview=false;touch();render()});
  pageButtons('recognitionPages',page,total,n=>{page=n;render()});
  $('unmatchedSubtitles').innerHTML=(review.unmatchedSubtitles||[]).map((c,i)=>'<p>'+fmt(c.start)+'–'+fmt(c.end)+'　'+esc(c.text)+' <button class="ghost" data-unmatched-play="'+i+'">播放</button> <button class="ghost" data-unmatched-add="'+i+'" '+(review.units.some(u=>u.id==='ocr-only-'+c.id)?'disabled':'')+'>确有口播，补入核对稿</button></p>').join('')||'<p>无</p>';
  $('unmatchedSubtitles').querySelectorAll('[data-unmatched-play]').forEach(el=>el.onclick=()=>{dialog.close();playSource(review.unmatchedSubtitles[+el.dataset.unmatchedPlay])});
  $('unmatchedSubtitles').querySelectorAll('[data-unmatched-add]').forEach(el=>el.onclick=()=>{const c=review.unmatchedSubtitles[+el.dataset.unmatchedAdd];if(!confirm('这可能是包装字或提示文字。请先听原片，确认确有这句口播且未重复，再补入。继续？'))return;review.units.push({id:'ocr-only-'+c.id,start:c.start,end:c.end,text:c.text,audioText:'',subtitleText:c.text,subtitleCues:[c],glossaryChanges:[],ocrConfidence:c.confidence,status:'人工补入口播，请核对时间',confirmed:false,needsReview:true,timingSource:'subtitle-sampling'});review.units.sort((a,b)=>a.start-b.start);touch();render()});
}
async function saveSettings(){await regionSave;const result=await post('/api/recognition/settings',{region:region(),glossary:$('recognitionGlossary').value});$('productGlossary').value=result.glossary;await persistDraft();return result}
$('saveRecognitionSettings').onclick=()=>saveSettings().then(()=>toast('当前产品的词库与选区已保存')).catch(e=>toast(e.message));
$('rememberTerm').onclick=async()=>{const from=$('termWrong').value.trim(),to=$('termRight').value.trim();if(!to||/[\n=→]/.test(from+to))return toast('请填写单个正确术语，不要含换行或等号');const line=from&&from!==to?from+'='+to:to;const lines=$('recognitionGlossary').value.split('\n');if(!lines.includes(line))$('recognitionGlossary').value=lines.filter(Boolean).concat(line).join('\n');try{await saveSettings();$('termWrong').value='';$('termRight').value='';toast('已记入词库；重新校对会复用OCR缓存')}catch(e){toast(e.message)}};
$('recognitionGlossary').oninput=()=>{$('productGlossary').value=$('recognitionGlossary').value;scheduleDraft()};
$('productGlossary').addEventListener('input',()=>{$('recognitionGlossary').value=$('productGlossary').value});
for(const id of ['roiX','roiY','roiW','roiH'])$(id).addEventListener('input',previewRegion);
for(const id of ['roiX','roiY','roiW','roiH'])$(id).addEventListener('change',saveRegion);
$('ocrPreview').onclick=()=>{if(!data.benchmark)return toast('请先选择对标');$('ocrFrame').src='/api/benchmark/frame?id='+encodeURIComponent(data.benchmark.id)+'&time='+Number($('benchmarkVideo').currentTime||0).toFixed(2);previewRegion()};
function preferSubtitles(){
  if(!review||review.fromLibrary)return;
  const edits=[];
  for(const u of review.units){
    // Only upgrade untouched automatic candidates. Never replace manual edits,
    // confirmed entries, or merged fragments that may contain audio-only words.
    if(u.confirmed||u.manualText||u.text!==u.suggestedText||!u.subtitleText||u.subtitleCues?.length!==1||u.status?.includes('合并'))continue;
    const before=u.text;
    const checked=recognitionSync()?.crossCheckSubtitle(u.subtitleText,u.audioText,u.subtitleCues[0].alternatives);
    let text=checked?.text||u.subtitleText;
    for(const line of $('recognitionGlossary').value.split('\n')){const parts=line.trim().split(/=>|→|=/).map(s=>s.trim());if(parts.length===2&&parts.every(Boolean))text=text.split(parts[0]).join(parts[1])}
    u.text=text;u.suggestedText=text;u.crossChecks=checked?.changes||[];
    u.status=u.crossChecks.length?'已用口播交叉修正':'字幕优先 · 与声音有差异';u.needsReview=true;
    if(before!==text)edits.push({unit:u,before});
  }
  synchronizeEdits(edits,false);
}
function syncExistingScenes() {
  if (!review || review.applied || review.benchmarkId!==data.benchmark?.id || !window.ShotflowRecognitionSync) return;
  const result=window.ShotflowRecognitionSync.syncScenes(data.scenes,review.units,{useAudioAnchors:!review.fromLibrary});
  review.matched=result.matched;
  if (!result.changed) return;
  legacyDraft=legacyDraft||draft();
  data.scenes=result.scenes;
  syncText();
  invalidate(true);
  renderStory();
  $('recognitionProgress').textContent=`已同步 ${result.changed} 镜的文字或字幕分行。人工修改及无法对齐的镜头保留，可继续校准。`;
}
function receive(result){if(result.benchmarkId!==data.benchmark?.id)return toast('旧对标的字幕校对已完成；当前视频未被改动');review=result;page=0;$('recognitionProgress').textContent='整理完成，可在分镜中检查对应口播和字幕。';render();scheduleDraft()}
async function poll(job){if(activeJob===job.id)return;activeJob=job.id;$('runRecognition').disabled=true;window.refreshRecognitionOverview();async function tick(j){if(j.benchmarkId&&j.benchmarkId!==data.benchmark?.id){if(activeJob===j.id){activeJob='';$('runRecognition').disabled=false;window.refreshRecognitionOverview()}return}$('recognitionProgress').textContent=(j.message||'处理中')+' · '+Math.round(j.progress||0)+'% · 可切换栏目';if(['queued','running'].includes(j.status)){setTimeout(async()=>{try{await tick((await api('/api/job?id='+j.id)).job)}catch(e){activeJob='';$('runRecognition').disabled=false;window.refreshRecognitionOverview();$('recognitionProgress').textContent=e.message}},1500);return}activeJob='';$('runRecognition').disabled=false;window.refreshRecognitionOverview();if(j.status==='completed'){receive(j.result)}else{$('recognitionProgress').textContent='校对未完成，原稿保留：'+j.error}}await tick(job)}
$('runRecognition').onclick=async()=>{if(!data.benchmark)return toast('请先分析对标');if(review&&!confirm('重新校对将替换本面板的候选结果，已应用的主脚本不受影响。继续？'))return;try{await saveSettings();const r=await post('/api/jobs/recognition',{benchmarkId:data.benchmark.id,region:region(),glossary:$('recognitionGlossary').value,useConfirmed:$('useConfirmedScript').checked});poll(r.job)}catch(e){toast(e.message)}};
$('applyRecognition').onclick=async()=>{
  if(!review||review.benchmarkId!==data.benchmark?.id)return toast('校对结果不属于当前视频');
  if(review.units.some(u=>!u.text.trim()||!Number.isFinite(u.start)||!Number.isFinite(u.end)||u.start<0||u.end<=u.start||u.end>data.benchmark.duration+.1))return toast('请修正空白文字或无效起止时间');
  const {scenes,changed,unmatched}=window.ShotflowRecognitionSync.applyToExistingScenes(data.scenes,review.units);
  if(!changed)return toast('这次校对没有可直接应用的镜头，请查看校准里的时间和手动修改项');
  if(!confirm(`将更新 ${changed} 镜的文字，保留画面分组和镜头时间${unmatched.length?`。${unmatched.length} 条仍需在校准中查看`:''}。继续？`))return;
  legacyDraft=legacyDraft||draft();
  review.applied=true;
  data.scenes=scenes;
  syncText();invalidate(true);renderStory();renderVariants();renderTimeline();
  try{
    await persistDraft();
    window.refreshRecognitionOverview();dialog.close();
    const summary=`已应用 ${changed} 镜；${unmatched.length?`${unmatched.length} 条留待校准`:'画面分组已保留'}`;
    $('recognitionProgress').textContent=summary;toast(summary);
  }catch(error){toast(error.message)}
};
$('saveConfirmedScript').onclick=async()=>{if(!review)return;if(!$('reviewedTranscript').checked)return toast('请先对照原片核对全文与时间，再勾选确认');try{const units=review.units.map(u=>({...u,confirmed:true,needsReview:false}));const r=await post('/api/recognition/library',{reportId:review.id,units,reviewed:true});review.units=units;paintLibrary(r.scripts);render();await persistDraft();toast('已保存。同一视频下次会直接复用确认稿')}catch(e){toast(e.message)}};
window.loadRecognition=async()=>{
  const benchmark=data.benchmark;
  if(!benchmark||loading===benchmark.id||loadedBenchmark===benchmark.id)return;
  loading=benchmark.id;
  try{
    const [settings,saved]=await Promise.all([api('/api/recognition/settings'),api(draftUrl)]);
    if(data.benchmark?.id!==benchmark.id)return;
    loadedBenchmark=benchmark.id;
    setRegion(settings.region);
    $('recognitionGlossary').value=$('productGlossary').value||settings.glossary||'';
    $('productGlossary').value=$('recognitionGlossary').value;
    paintLibrary(settings.scripts);
    review=settings.report?.benchmarkId===benchmark.id?settings.report:null;
    const savedReview=saved.draft?.recognitionReview;
    if(review&&savedReview?.id===review.id&&savedReview.benchmarkId===review.benchmarkId){
      review.units=savedReview.units;
      review.applied=!!savedReview.applied;
    }
    $('reviewedTranscript').checked=false;
    render();
    if(!review&&benchmark.preparation?.subtitles==='failed'){
      $('recognitionProgress').textContent='字幕校准未完成，已保留声音稿。'+(benchmark.preparation.subtitleError||'');
    }else if(review?.automatic){
      $('recognitionProgress').textContent=review.warning||
        '已将可对齐的字幕同步到段落。仍有疑问时，可打开「校准」核对。';
    }else if(!settings.ready){
      $('recognitionProgress').textContent='本机OCR环境未就绪，可先手工校对。';
    }
    (data.jobs||[]).filter(job=>job.type==='recognition'&&job.benchmarkId===benchmark.id&&['queued','running'].includes(job.status)).forEach(poll);
  }catch(error){
    if(data.benchmark?.id===benchmark.id)$('recognitionProgress').textContent=error.message;
  }finally{
    if(loading===benchmark.id)loading='';
  }
};
window.loadRecognition();
})();
