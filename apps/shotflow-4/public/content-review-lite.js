const $=id=>document.getElementById(id);
const pageParams=new URLSearchParams(window.location.search);
const currentWorkspaceId=pageParams.get('workspace')||'default';
function reviewFetch(url,options={}){
  const headers=new Headers(options.headers);
  headers.set('X-ShotFlow-Workspace',encodeURIComponent(currentWorkspaceId));
  return fetch(url,{...options,headers});
}
const eyeReview=pageParams.get('review')==='concealer';
const currentProductName=eyeReview?'眼部遮瑕液':pageParams.get('product')||'默认产品';
const resumeTask=pageParams.get('reviewTask')||'';
const reviewPreview=id=>'/api/content-review/preview?taskId='+encodeURIComponent(id);
function phase(text,error=''){document.dispatchEvent(new CustomEvent('review-step',{detail:{text,error}}))}
const upstreamId=pageParams.get('fromTask')||'';
const reviewDraftKey=resumeTask?'content-review-preview-'+resumeTask:upstreamId?'content-review-'+upstreamId:eyeReview?'content-review-concealer-check-v1':'content-review';
const reviewDraftUrl=`/api/draft?key=${encodeURIComponent(reviewDraftKey)}&workspace=${encodeURIComponent(currentWorkspaceId)}`;
const rules=[
  {level:'high',label:'绝对化效果承诺',replace:{'百分百':'在日常使用中','100%':'在实际使用中','立刻见效':'使用体验因人而异','立即见效':'使用体验因人而异','永久':'持续','彻底解决':'帮助改善','根治':'帮助改善','绝对有效':'实际感受因人而异'},suggestion:'避免绝对承诺，改为客观描述使用场景和可能感受。'},
  {level:'high',label:'医疗功效表达',replace:{'治疗':'日常护理','治愈':'帮助改善','消炎':'舒缓护理','抗癌':'健康护理','药到病除':'使用体验因人而异','修复疾病':'日常养护'},suggestion:'去除医疗功效暗示，使用经资料支持的产品功能描述。'},
  {level:'medium',label:'极限与排名表达',replace:{'第一':'更受关注','最好':'值得关注','最强':'表现突出','顶级':'高品质','全网最低':'当前优惠价','独家':'特色'},suggestion:'改为中性的产品特点表达；如保留排名，应补充可验证依据。'},
  {level:'medium',label:'收益或结果保证',replace:{'保证有效':'实际效果因人而异','保证赚钱':'收益情况因人而异','稳赚':'存在差异','无效退款':'具体以活动规则为准','一定可以':'可以尝试'},suggestion:'删除结果保证，并明确实际结果可能因人而异。'},
  {level:'medium',label:'紧迫性表达',replace:{'最后一天':'活动期间','仅限今天':'当前活动期间','马上抢':'按需选择','错过不再有':'具体以库存和活动规则为准'},suggestion:'仅保留真实、可核验的活动时间与库存信息。'}
];
let findings=[];let sourceName='手动输入';let videoUrl='';let selectedVideoFile=null;let currentTaskId='';let currentSourcePath='';let outputPath='';let draftTimer=null;let restoringDraft=false;
let sourceVersion = 0;
let renderVersion = 0;
let draftWrite = Promise.resolve();
let scannedText = '';

function discardOutput() {
  renderVersion++;
  outputPath = '';
  $('renderOutput').hidden = true;
  $('downloadVideo').removeAttribute('href');
  const preview = $('outputPreview');
  if (preview.hasAttribute('src')) {
    preview.pause();
    preview.removeAttribute('src');
    preview.load();
  }
  window.setReviewOutput?.('');
  $('renderVideo').textContent = '整片重新配音并导出 MP4';
  updateRenderAvailability();
}

function clearResults() {
  findings = [];
  scannedText = '';
  $('approvedText').value = '';
  $('findings').textContent = '等待扫描当前文案';
  $('resultSummary').textContent = '待扫描';
  for (const count of $('resultOverview').querySelectorAll('b')) count.textContent = '0';
  for (const id of ['exportReport', 'copyApproved', 'optimizeAll']) $(id).disabled = true;
  $('reportStatus').textContent = '待扫描';
  discardOutput();
}

function toast(text){$('toast').textContent=text;$('toast').classList.add('show');setTimeout(()=>$('toast').classList.remove('show'),2200)}
function escapeHtml(value){return String(value).replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]))}
function media(path){return `/api/media?path=${encodeURIComponent(path)}`}
function reviewDraft(){return {taskId:currentTaskId,sourcePath:currentSourcePath,sourceName,script:$('scriptInput').value,approved:$('approvedText').value,findings,voiceMode:$('voiceMode').value,cloneConsent:false,coverOriginalSubtitles:$('coverOriginalSubtitles').checked,outputPath,scannedText}}
function persistReviewDraft() {
  if (restoringDraft || (upstreamId&&selectedVideoFile)) return;
  const body = JSON.stringify({draft: reviewDraft()});
  draftWrite = draftWrite.then(async () => {
    const response = await reviewFetch(reviewDraftUrl, {method:'POST', headers:{'Content-Type':'application/json'}, body});
    if (!response.ok) throw new Error('草稿写入失败');
  }).catch(error => console.warn('预审草稿保存失败', error));
  return draftWrite;
}
function scheduleReviewDraft(){if(restoringDraft)return;clearTimeout(draftTimer);draftTimer=setTimeout(persistReviewDraft,450)}
async function restoreReviewDraft(){try{const response=await reviewFetch(reviewDraftUrl);const data=await response.json();const draft=data.draft;if(!draft || sourceVersion !== 0 || renderVersion !== 0)return;restoringDraft=true;currentTaskId=draft.taskId||'';if(currentTaskId)window.reviewTimelineUI.load(currentTaskId);currentSourcePath=draft.sourcePath||'';sourceName=draft.sourceName||'手动输入';findings=Array.isArray(draft.findings)?draft.findings:[];$('scriptInput').value=draft.script||'';$('approvedText').value=draft.approved||'';$('voiceMode').value=draft.voiceMode||'clone';$('cloneConsent').checked=false;$('coverOriginalSubtitles').checked=draft.coverOriginalSubtitles!==false;$('cloneConsent').closest('label').style.display=$('voiceMode').value==='clone'?'flex':'none';if(currentSourcePath){$('videoPreview').src=currentTaskId?reviewPreview(currentTaskId):media(currentSourcePath);$('videoPreview').style.display='block';$('videoName').textContent=sourceName;const box=$('recognitionStatus');box.className='recognition-status ready';box.querySelector('b').textContent='已恢复上次识别的视频';box.querySelector('small').textContent='识别稿、修改进度与成片设置已保留';$('retryTranscribe').disabled=true}scannedText=draft.scannedText ?? (draft.approved ? draft.script : '');if(scannedText && scannedText===$('scriptInput').value.trim()){render();$('exportReport').disabled=false;$('copyApproved').disabled=false;$('reportStatus').textContent=findings.some(item=>!item.resolved)?'已恢复上次待处理的卡审点':'已恢复上次确认稿'}updateRenderAvailability();outputPath=draft.outputPath||'';if(outputPath){$('outputPreview').src=media(outputPath);$('downloadVideo').href=`/api/download?path=${encodeURIComponent(outputPath)}`;$('renderOutput').hidden=false;$('renderStatus').className='render-status ready';$('renderStatus').innerHTML='<b>已恢复上次生成的修复成片</b><small>可继续预览或下载 MP4。</small>'}toast('已恢复上次未完成的预审修复')}catch(error){console.warn('预审草稿恢复失败',error)}finally{restoringDraft=false}}
function updateRenderAvailability(){const hasTask=Boolean(currentTaskId),hasText=Boolean($('approvedText').value.trim());$('renderVideo').disabled=!(hasTask&&hasText);if(!hasTask){$('renderStatus').className='render-status';$('renderStatus').innerHTML='<b>等待视频与确认稿</b><small>先选择视频并完成本地口播识别。</small>'}else if(!hasText){$('renderStatus').className='render-status';$('renderStatus').textContent='等待确认稿'}else if(hasText&&!$('renderVideo').disabled){$('renderStatus').className='render-status';$('renderStatus').innerHTML='<b>可以生成修复成片</b><small>建议逐句修改。只有高级整片重配会删除全部原音轨。</small>'}}
function scan() {
  const text = $('scriptInput').value.trim();
  if (!text) return toast('请先上传视频识别，或输入口播文本');
  const builtIn = new Map(rules.map(rule => [rule.label, rule.replace]));
  findings = ReviewRules.scan(text, 'voice', ReviewRules.load(currentWorkspaceId,currentProductName), rules).map(hit => ({
    ...hit, id: hit.ruleId + '-' + hit.start, replacement: hit.ruleId.startsWith('base:')?builtIn.get(hit.label)?.[hit.word]:null,
    resolved: false, action: '待处理'
  }));
  scannedText = text;
  $('approvedText').value = window.Quality?.format(text)||text;
  $('approvedText').dataset.collected=$('approvedText').value;
  discardOutput();
  render();
  $('exportReport').disabled = false;
  $('copyApproved').disabled = false;
  $('reportStatus').textContent = findings.length ? '发现 ' + findings.length + ' 个卡审点，等待修改' : '原稿未命中直接词条';
  scheduleReviewDraft();
  toast('规则扫描完成');
}

function applyFinding(item) {
  if(!item.replacement)return false;
  const accepted = findings.filter(hit => hit.resolved && hit.action.startsWith('已修改为'));
  let rebuilt = scannedText;
  for (const hit of [...accepted].sort((a,b) => b.start - a.start)) {
    rebuilt = rebuilt.slice(0,hit.start) + hit.replacement + rebuilt.slice(hit.end);
  }
  const formatted=window.Quality?.format(rebuilt)===$('approvedText').value;
  if (!formatted&&rebuilt !== $('approvedText').value) {
    toast('确认稿已手动编辑，请直接在确认稿中修改。');
    return false;
  }
  const offset = accepted.filter(hit => hit.end <= item.start)
    .reduce((total, hit) => total + hit.replacement.length - hit.word.length, 0);
  const at = item.start + offset;
  if (rebuilt.slice(at, at + item.word.length) !== item.word) return false;
  $('approvedText').value = rebuilt.slice(0,at) + item.replacement + rebuilt.slice(at + item.word.length);
  if(formatted)$('approvedText').value=window.Quality.format($('approvedText').value);
  item.action = '已修改为：' + item.replacement;
  item.resolved = true;
  discardOutput();
  return true;
}
function render(){window.refreshStudy?.();const pending=findings.filter(x=>!x.resolved).length,resolved=findings.length-pending;$('resultOverview').children[0].querySelector('b').textContent=findings.length;$('resultOverview').children[1].querySelector('b').textContent=pending;$('resultOverview').children[2].querySelector('b').textContent=resolved;$('resultSummary').textContent=findings.length?`发现 ${findings.length} 个卡审点 · ${pending} 项待修改`:'原稿未命中直接词条';$('optimizeAll').disabled=!findings.some(h=>!h.resolved&&h.replacement);if(!findings.length){$('findings').innerHTML='<div class="empty-state"><b>请查看上方上下文与字幕复核结果</b><p>仍建议结合产品资料进行人工复核。</p></div>';return}$('findings').innerHTML=findings.map((item,index)=>`<div class="finding ${item.level} ${item.resolved?'resolved':''}"><div class="finding-head"><b>${escapeHtml(item.label)}</b><span class="risk-badge">${item.resolved?'已处理':item.level==='high'?'高风险':'需复核'}</span></div><p>命中表达：<strong>${escapeHtml(item.word)}</strong></p><div class="suggestion">建议改为：<strong>${escapeHtml(item.replacement||'请逐句核实商品规则')}</strong><br><small>${escapeHtml(item.suggestion)}</small></div><div class="finding-actions"><button class="accept" ${item.replacement?"":"disabled"} data-action="accept" data-index="${index}">采纳修改</button><button data-action="keep" data-index="${index}">保留并标记</button></div></div>`).join('')}
$('findings').onclick=event=>{const button=event.target.closest('button[data-index]');if(!button)return;const item=findings[Number(button.dataset.index)];if(!item||item.resolved)return;if(button.dataset.action==='accept'){if(!applyFinding(item))return}else item.action='保留并标记';item.resolved=true;render();const pending=findings.filter(x=>!x.resolved).length;$('reportStatus').textContent=pending?`仍有 ${pending} 项待修改`:'全部卡审点已完成修改或确认';scheduleReviewDraft()};
async function transcribeVideo(file,fromTask){if(!file&&!fromTask)return;$('cloneConsent').checked=false;const version=++sourceVersion;window.reviewTimelineUI.clear();window.resetReviewRows?.();currentTaskId='';currentSourcePath='';$('scriptInput').value='';clearResults();phase('读取口播');scheduleReviewDraft();const box=$('recognitionStatus');box.className='recognition-status running';box.querySelector('b').textContent='正在提取音频并识别口播…';box.querySelector('small').textContent='视频越长，识别需要的时间越久';$('retryTranscribe').disabled=true;try{const response=fromTask?await reviewFetch('/api/content-review/handoff',{method:'POST',headers:{'Content-Type':'application/json','X-Review-Speed':$('sfFast').checked?'fast':'full','X-Review-Model':$('voiceEngine').value,'X-Review-Terms':encodeURIComponent($('speechTerms').value)},body:JSON.stringify({id:fromTask})}):await reviewFetch('/api/content-review/transcribe',{method:'POST',headers:{'Content-Type':file.type||'application/octet-stream','X-Review-Model':$('voiceEngine').value,'X-Review-Speed':$('sfFast').checked?'fast':'full','X-File-Name':encodeURIComponent(file.name),'X-Review-Terms':encodeURIComponent($('speechTerms').value)},body:file});const data=await response.json();if(version!==sourceVersion)return;if(!response.ok)throw new Error(data.error||'识别失败');currentTaskId=data.taskId;if(fromTask)selectedVideoFile=null;window.reviewTimelineUI.load(currentTaskId);window.quickVoice?.(data);currentSourcePath=data.sourcePath;$('videoPreview').src=reviewPreview(currentTaskId);if(fromTask){$('videoName').textContent=data.name;$('videoPreview').style.display='block'}$('scriptInput').value=data.transcript;sourceName=data.name;box.className='recognition-status ready';box.querySelector('b').textContent=data.segments.length?((data.modelName?.includes('small')?'Small':'Base')+' · '+data.segments.length+' 段口播'):'未识别到口播';box.querySelector('small').textContent=`${data.engine} · 已自动回填并扫描`;$('retryTranscribe').disabled=false;scan();updateRenderAvailability();scheduleReviewDraft()}catch(error){if(version!==sourceVersion)return;phase('',error.message);box.className='recognition-status error';box.querySelector('b').textContent='口播识别未完成';box.querySelector('small').textContent=error.message;$('retryTranscribe').disabled=false;toast(error.message)}}
$('videoInput').onchange=event=>{const file=event.target.files[0];if(!file)return;if(upstreamId){toast('当前是裂变交接页，另选视频不会覆盖原交接草稿')}selectedVideoFile=file;if(videoUrl)URL.revokeObjectURL(videoUrl);videoUrl=URL.createObjectURL(file);$('videoPreview').src=videoUrl;$('videoPreview').style.display='block';$('videoName').textContent=file.name;sourceName=file.name;transcribeVideo(file)};$('retryTranscribe').onclick=()=>transcribeVideo(selectedVideoFile,selectedVideoFile?null:upstreamId);
$('optimizeAll').onclick = () => {
  for (const item of findings.filter(hit => !hit.resolved&&hit.replacement)) {
    if (!applyFinding(item)) break;
  }
  render();
  const pending = findings.filter(item => !item.resolved).length;
  $('reportStatus').textContent = pending ? '仍有 ' + pending + ' 项待修改' : '自动优化稿已生成，请人工复核';
  scheduleReviewDraft();
};
$('importText').onclick = () => $('textFile').click();
$('textFile').onchange = async event => {
  const file = event.target.files[0];
  if (!file) return;
  const version = ++sourceVersion;
  const text = await file.text();
  if (version !== sourceVersion) return;
  $('scriptInput').value = text;
  if (!currentTaskId) sourceName = file.name;
  scriptChanged();
  toast('文本已导入，请重新扫描');
};
$('scanContent').onclick = ()=>{if($('approvedText').value&&$('approvedText').value!==window.Quality.format($('scriptInput').value.trim())&&$('approvedText').value!==$('scriptInput').value.trim()&&!confirm('重新扫描原稿会重置确认稿。要保留修改，请取消后选择复扫当前稿。'))return;scan()};
$('clearContent').onclick = () => {
  sourceVersion++;
  currentTaskId = '';
  currentSourcePath = '';
  sourceName = '手动输入';
  selectedVideoFile = null;
  window.reviewTimelineUI.clear();
  window.resetReviewRows?.();
  const video = $('videoPreview');
  video.pause();
  video.removeAttribute('src');
  video.load();
  video.style.display = 'none';
  if (videoUrl) URL.revokeObjectURL(videoUrl);
  videoUrl = '';
  $('videoInput').value = '';
  $('cloneConsent').checked=false;
  $('textFile').value = '';
  $('videoName').textContent = '尚未选择视频';
  const status = $('recognitionStatus');
  status.className = 'recognition-status';
  status.querySelector('b').textContent = '选择视频后自动转成口播文案';
  status.querySelector('small').textContent = 'Whisper 在本机运行';
  $('retryTranscribe').disabled = true;
  $('scriptInput').value = '';
  clearResults();
  scheduleReviewDraft();
};
function scriptChanged() {
  sourceVersion++;
  if (selectedVideoFile && !currentTaskId) {
    const status = $('recognitionStatus');
    status.className = 'recognition-status';
    status.querySelector('b').textContent = '当前使用手动文案';
    status.querySelector('small').textContent = '重新识别可恢复视频原稿';
    $('retryTranscribe').disabled = false;
  }
  clearResults();
  scheduleReviewDraft();
}
$('approvedText').addEventListener('input', () => {
  discardOutput();
  scheduleReviewDraft();
});
$('scriptInput').addEventListener('input', scriptChanged);
function renderOptionsChanged() {
  discardOutput();
  scheduleReviewDraft();
}
$('voiceMode').onchange = () => {
  $('cloneConsent').checked=false;
  $('cloneConsent').closest('label').style.display = $('voiceMode').value === 'clone' ? 'flex' : 'none';
  renderOptionsChanged();
};
$('cloneConsent').onchange = renderOptionsChanged;
$('coverOriginalSubtitles').onchange = renderOptionsChanged;
$('renderVideo').onclick=async()=>{if(!confirm('这会重配整条视频并替换原有声音。只改几句请取消并选择逐句修复。继续整片重配？'))return;const button=$('renderVideo'),status=$('renderStatus');if($('voiceMode').value==='clone'&&!$('cloneConsent').checked)return toast('请先确认已获得该声音的克隆与使用授权');const version=++renderVersion;button.disabled=true;button.textContent=$('voiceMode').value==='clone'?'正在克隆原声并生成成片…':'正在生成配音与成片…';status.className='render-status running';status.innerHTML='<b>修复成片生成中，请不要关闭页面</b><small>正在替换旧声音、生成新字幕并渲染 MP4。</small>';try{const response=await reviewFetch('/api/content-review/render',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({taskId:currentTaskId,referenceIndex:$('refClip').value,text:$('approvedText').value.trim(),voiceMode:$('voiceMode').value,cloneConsent:$('cloneConsent').checked,coverOriginalSubtitles:$('coverOriginalSubtitles').checked})});const data=await response.json();if(version!==renderVersion)return;if(!response.ok)throw new Error(data.error||'修复成片生成失败');$('cloneConsent').checked=false;outputPath=data.task.output;window.setReviewOutput?.(data.task.id,Math.max(data.task.duration,$('videoPreview').duration||0));const preview=`/api/media?path=${encodeURIComponent(outputPath)}`;$('outputPreview').src=preview;$('downloadVideo').href=`/api/download?path=${encodeURIComponent(outputPath)}`;$('renderOutput').hidden=false;status.className='render-status ready';status.innerHTML=`<b>修复成片已生成 · ${data.task.voiceMode==='clone'?'克隆原声':'系统配音'}</b><small>原音轨已完全替换，新字幕已压入 MP4。</small>`;scheduleReviewDraft();toast('修复成片 MP4 已生成')}catch(error){if(version!==renderVersion)return;status.className='render-status error';status.innerHTML=`<b>成片生成失败</b><small>${escapeHtml(error.message)}</small>`;toast(error.message)}finally{if(version===renderVersion){button.textContent='整片重新配音并导出 MP4';button.disabled=!(currentTaskId&&$('approvedText').value.trim())}}};
$('copyApproved').onclick=async()=>{await navigator.clipboard.writeText($('approvedText').value);toast('确认稿已复制')};
$('exportReport').onclick=()=>{const report={product:'镜策 ShotFlow 内容预审与修复',createdAt:new Date().toISOString(),source:sourceName,scope:'本地视频口播识别、文本卡审定位与文案修改；画面 OCR 和视频修复需完整组件',summary:{total:findings.length,pending:findings.filter(x=>!x.resolved).length,resolved:findings.filter(x=>x.resolved).length},findings,originalText:$('scriptInput').value,approvedText:$('approvedText').value,notice:'本报告为辅助预审结果，发布前需人工复核。'};const blob=new Blob([JSON.stringify(report,null,2)],{type:'application/json'});const link=document.createElement('a');link.href=URL.createObjectURL(blob);link.download=`内容预审修复报告-${new Date().toISOString().slice(0,10)}.json`;link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000);toast('报告已导出')};
async function initializeReview(){
  let cloneReady=false;
  try{
    const switched=await reviewFetch('/api/workspace/use',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:currentWorkspaceId})});
    if(!switched.ok)throw Error((await switched.json()).error||'无法打开商品工作区');
    const response=await reviewFetch('/api/status');
    const status=await response.json();
    if(!response.ok||status.workspaceId!==currentWorkspaceId)throw Error(status.error||'请切回成片所在商品');
    cloneReady=Boolean(status.cloneReady);
    if(!status.reviewSmallReady){
      $('voiceEngine').value='base';
      $('voiceEngine').querySelector('[value=small]').disabled=true;
    }
    document.title=`${currentProductName} · 内容预审修复 · 镜策 ShotFlow`;
  }catch(error){phase('预审初始化失败',error.message);toast(error.message);return}
  const fromTask=pageParams.get('fromTask');
  if(resumeTask){await loadReviewTest(resumeTask)}else if(fromTask){
    await restoreReviewDraft();
    if(!currentTaskId)await transcribeVideo(null,fromTask);
    $('retryTranscribe').disabled=false;
  }else await restoreReviewDraft();
  if(!cloneReady){
    const option=$('voiceMode').querySelector('option[value="clone"]');
    if(option){option.disabled=true;option.textContent='克隆原声 · 当前电脑未安装兼容引擎'}
    $('voiceMode').value='system';
    $('cloneConsent').closest('label').style.display='none';
    scheduleReviewDraft();
  }
}
async function loadReviewTest(id){
  const token=++sourceVersion;
  restoringDraft=true;
  try{
    const response=await reviewFetch('/api/content-review/resume?taskId='+encodeURIComponent(id)+'&output='+encodeURIComponent(pageParams.get('output')||''));
    const item=await response.json();if(!response.ok)throw Error(item.error);
    if(token!==sourceVersion)return;
    currentTaskId=item.taskId;sourceName=item.sourceName;currentSourcePath=item.sourcePath;
    const v=$('videoPreview');v.src=reviewPreview(currentTaskId);v.style.display='block';
    $('videoName').textContent=sourceName;$('scriptInput').value=item.script;
    $('cloneConsent').checked=false;$('voiceMode').value=item.voiceMode==='clone'?'clone':'system';
    $('cloneConsent').closest('label').style.display=$('voiceMode').value==='clone'?'flex':'none';
    $('recognitionStatus').querySelector('b').textContent='已加载本机识别结果';
    $('recognitionStatus').querySelector('small').textContent=item.output?'试听版 · 以导出记录为准':'原片 · 请结合画面核对';
    scan();await window.reviewTimelineUI.load(currentTaskId);
    if(token!==sourceVersion)return;
    if(!item.output){if(location.hash==='#reviewClips')$('reviewClips').scrollIntoView({block:'start'});return;}
    outputPath=item.output;
    $('outputPreview').src=media(outputPath);$('downloadVideo').href='/api/download?path='+encodeURIComponent(outputPath);
    $('renderOutput').hidden=false;
    window.showReviewTest(item);
    $('renderStatus').textContent='已载入局部修改试听版 · '+(item.voiceMode==='system'?'系统配音':'已导出配音')+'。请试听并人工核对。';
    if(location.hash==='#comparePanel')$('comparePanel').scrollIntoView({block:'center'});
  }catch(e){phase('',e.message);toast(e.message)}finally{restoringDraft=false}
}
initializeReview();
