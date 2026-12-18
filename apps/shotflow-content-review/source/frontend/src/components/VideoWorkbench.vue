<script setup>
import { onMounted, onUnmounted, ref } from 'vue'

const environment = ref(null)
const file = ref(null)
const fps = ref(2)
const ocrRegion = ref('lower_third')
const busy = ref(false)
const error = ref('')
const result = ref(null)
const textEnvironment = ref(null)
const textResult = ref(null)
const afterResult = ref(null)
const repairedUrl = ref('')
const originalUrl = ref('')
const repairInfo = ref(null)
const repairId = ref('')
const sourceFilter = ref('all')
const thumbnailsOpen = ref(false)
const humanConfirmed = ref(false)
const reviewer = ref('')
const ignoreConfig = ref({version:'local-ignore-v1',ignoreShortNumbers:false,keywords:[]})
const ignoreKeywordsText = ref('')
const visualCategory = ref('其他画面风险')
const visualNote = ref('')
const manualMarks = ref([])
const originalPlayer = ref(null)
const repairedPlayer = ref(null)
const repairedFileRef = ref(null)
const repairActions = ref({})
const maskStyles = ref({})
const subtitleStyle = ref({fontSize:28,color:'white',font:'msyh'})
const advancedSettingsOpen = ref(false)
const retestMode = ref('full')
const retestComparison = ref({ partialMs: null, fullMs: null })
const includeTestRules = ref(true)
const replacements = ref({})
const severityRank = {高:3,中:2,低:1}

async function loadEnvironment(clearError = true) {
  if (clearError) error.value = ''
  try { environment.value = await request('/api/video/environment') }
  catch (e) { if (clearError) error.value = e.message }
  try { textEnvironment.value = await request('/api/video/text-environment') }
  catch (e) { textEnvironment.value = null }
  try { ignoreConfig.value = await request('/api/video/ignore-rules'); ignoreKeywordsText.value = (ignoreConfig.value.keywords||[]).join('\n') }
  catch {}
}
onMounted(() => { loadEnvironment(); request('/api/auth/me').then(me => { reviewer.value = me.username || '' }).catch(() => {}) })
onUnmounted(() => { if (originalUrl.value) URL.revokeObjectURL(originalUrl.value); cleanupRepair(true) })

function chooseFile(event) {
  cleanupRepair(true)
  if (originalUrl.value) URL.revokeObjectURL(originalUrl.value)
  file.value = event.target.files?.[0] || null
  originalUrl.value = file.value ? URL.createObjectURL(file.value) : ''
  result.value = null
  textResult.value = null
  afterResult.value = null
  repairInfo.value = null
  manualMarks.value = []
  error.value = ''
}

async function request(url, options = {}) {
  const headers = { Accept: 'application/json', ...(options.headers || {}) }
  if (options.method && options.method !== 'GET') {
    const csrfRes = await fetch('/api/auth/csrf', { credentials: 'same-origin', cache: 'no-store' })
    if (!csrfRes.ok) throw new Error('无法读取本机安全校验信息，请重新登录后再试。')
    const csrf = await csrfRes.json()
    headers[csrf.headerName] = csrf.token
  }
  const response = await fetch(url, { ...options, headers, credentials: 'same-origin', cache: 'no-store' })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.message || `处理失败（${response.status}）`)
  return data
}

async function analyze() {
  error.value = ''; result.value = null
  if (!file.value) { error.value = '请先选择 MP4 文件。'; return }
  if (!file.value.name.toLowerCase().endsWith('.mp4')) { error.value = '目前只支持 MP4 文件。'; return }
  if (file.value.size > 200 * 1024 * 1024) { error.value = '文件超过 200MB 限制，请先压缩。'; return }
  const form = new FormData(); form.append('file', file.value)
  busy.value = true
  try {
    result.value = await request(`/api/video/analyze?fps=${encodeURIComponent(fps.value)}`, { method: 'POST', body: form })
  } catch (e) { error.value = e.message }
  finally { busy.value = false }
}

function clearResults() { cleanupRepair(true); if (originalUrl.value) URL.revokeObjectURL(originalUrl.value); originalUrl.value = ''; result.value = null; textResult.value = null; afterResult.value = null; file.value = null; error.value = ''; if (document.querySelector('#video-file')) document.querySelector('#video-file').value = '' }

async function runTextPrecheck(sourceFile = file.value, windows = null, ownsBusy = true) {
  // Vue passes the click Event to a directly bound handler; never treat it as the MP4.
  if (sourceFile instanceof Event) sourceFile = file.value
  error.value = ''; if (sourceFile === file.value) textResult.value = null
  if (!sourceFile) { error.value = '请先选择 MP4 文件。'; return null }
  if (!(sourceFile instanceof File)) { error.value = '请重新选择视频文件，再重新抽帧。'; return null }
  const form = new FormData(); form.append('file', sourceFile, sourceFile.name)
  if (ownsBusy) busy.value = true
  try {
    const route = windows?.length ? '/api/video/text-precheck-partial' : '/api/video/text-precheck'
    if (windows?.length) form.append('windows', JSON.stringify(windows))
    const checked = await request(`${route}?fps=${encodeURIComponent(fps.value)}&ocrRegion=${encodeURIComponent(ocrRegion.value)}&includeTestRules=${includeTestRules.value}`, { method: 'POST', body: form })
    if (sourceFile === file.value) { textResult.value = checked; await loadManualMarks() }
    return checked
  } catch (e) { error.value = e.message; return null }
  finally { if (ownsBusy) busy.value = false; await loadEnvironment(false) }
}

async function saveIgnoreRules(){
  busy.value=true;error.value=''
  try{ignoreConfig.value=await request('/api/video/ignore-rules',{method:'POST',body:JSON.stringify({ignoreShortNumbers:ignoreConfig.value.ignoreShortNumbers,keywords:ignoreKeywordsText.value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean)})});ignoreKeywordsText.value=(ignoreConfig.value.keywords||[]).join('\n')}
  catch(e){error.value=e.message}finally{busy.value=false}
}
function riskLevel(event){if(event.sourceLayer==='visual_manual')return '需人工判断';return (event.findings||[]).reduce((best,x)=>(severityRank[x.level]||0)>(severityRank[best]||0)?x.level:best,'低')}
function sourceName(layer){return layer==='voice'?'口播':layer==='onscreen_text'?'字幕 / 画面文字':layer==='visual_manual'?'人工画面标记':layer||'未知'}
function eventsFor(events){return [...(events||[])].filter(e=>(e.findings||[]).length||e.sourceLayer==='visual_manual').filter(e=>sourceFilter.value==='all'||e.sourceLayer===sourceFilter.value).sort((a,b)=>(severityRank[riskLevel(b)]||0)-(severityRank[riskLevel(a)]||0)||a.startMs-b.startMs)}
function summary(events){const rows=(events||[]).flatMap(e=>(e.findings||[]).map(f=>({level:f.level,source:e.sourceLayer})));return{total:rows.length,high:rows.filter(x=>x.level==='高').length,medium:rows.filter(x=>x.level==='中').length,low:rows.filter(x=>x.level==='低').length,voice:rows.filter(x=>x.source==='voice').length,screen:rows.filter(x=>x.source==='onscreen_text').length,visual:(events||[]).filter(x=>x.sourceLayer==='visual_manual').length}}
function jumpTo(player,timeMs){if(!player)return;player.currentTime=Math.max(0,timeMs/1000);player.scrollIntoView({behavior:'smooth',block:'center'});player.play().catch(()=>{})}
async function loadManualMarks(){if(!textResult.value?.videoFingerprint)return;try{manualMarks.value=await request(`/api/video/manual-marks?videoFingerprint=${encodeURIComponent(textResult.value.videoFingerprint)}`);for(const mark of manualMarks.value){const exists=textResult.value.events.some(e=>e.markId===mark.markId);if(!exists)textResult.value.events.push({...mark,eventId:mark.markId,sourceLayer:'visual_manual',startMs:mark.timestampMs,endMs:mark.timestampMs+1000,text:mark.category+(mark.note?'：'+mark.note:''),findings:[],manualReviewRequired:true,riskLevel:'需人工判断'})}}catch(e){error.value=e.message}}
async function addVisualMark(){if(!textResult.value?.videoFingerprint||!originalPlayer.value)return;const timestampMs=Math.round(originalPlayer.value.currentTime*1000);busy.value=true;error.value='';try{const mark=await request('/api/video/manual-mark',{method:'POST',body:JSON.stringify({videoFingerprint:textResult.value.videoFingerprint,timestampMs,category:visualCategory.value,note:visualNote.value})});manualMarks.value.push(mark);textResult.value.events.push({...mark,eventId:mark.markId,sourceLayer:'visual_manual',startMs:mark.timestampMs,endMs:mark.timestampMs+1000,text:mark.category+(mark.note?'：'+mark.note:''),findings:[],manualReviewRequired:true,riskLevel:'需人工判断'});visualNote.value=''}catch(e){error.value=e.message}finally{busy.value=false}}
function syncGroupActions(event){const action=repairActions.value[event.eventId];const related=event.groupId?textResult.value.events.filter(item=>item.groupId===event.groupId):[event];for(const item of related){if(!action){repairActions.value[item.eventId]='';continue}if(item.eventId===event.eventId)continue;if(item.sourceLayer==='voice')repairActions.value[item.eventId]=action==='mask'?'mute_subtitle':action;else if(item.sourceLayer==='onscreen_text')repairActions.value[item.eventId]=action==='voice_replace'?'':action==='mute_subtitle'?(item.box?'mask':''):action==='skip_cut'?'':action==='mark_only'?'mark_only':action}}
function selectedActions(){return Object.entries(repairActions.value).filter(([,action])=>action).map(([eventId,action])=>{const event=textResult.value?.events.find(x=>x.eventId===eventId);if(!event)return null;const peer=event.groupId?textResult.value.events.find(x=>x.groupId===event.groupId&&x.sourceLayer==='onscreen_text'):null;const replacement=(replacements.value[eventId]||'').trim();if(event.sourceLayer==='voice'&&['mute_subtitle','voice_replace'].includes(action)&&!replacement)return null;return{eventId,groupId:event.groupId||null,sourceLayer:event.sourceLayer,action,maskStyle:maskStyles.value[eventId]||'gaussian',subtitleStyle:{...subtitleStyle.value},startMs:event.startMs,endMs:event.endMs,text:event.text,box:event.box||peer?.box||null,replacement}}).filter(Boolean)}
function normalizeSpeech(text){return (text||'').normalize('NFKC').toLocaleLowerCase().replace(/[\p{P}\p{Z}\s]/gu,'')}
function validateGeneratedSpeech(actions, checked){for(const action of actions.filter(x=>x.action==='voice_replace')){const heard=(checked?.events||[]).filter(e=>e.sourceLayer==='voice'&&e.startMs<=action.endMs+500&&e.endMs>=action.startMs-500).map(e=>e.text||'').join('');const matches=!!heard&&normalizeSpeech(heard)===normalizeSpeech(action.replacement);const result=repairInfo.value?.actions?.find(x=>x.eventId===action.eventId);if(result){result.contentCheck={status:matches?'ASR 转写与替代文案归一化后相同':'ASR 转写未能确认与替代文案一致',expected:action.replacement,recognized:heard||'未识别到口播'};result.manualReviewRequired=true}}}
async function runRepair(){const actions=selectedActions();if(!file.value||!actions.length){error.value='请至少选择一条可执行修复方式；静音或配音方案需先填写人工确认的替代文案。';return}if(actions.some(a=>a.action==='skip_cut')&&actions.length>1){error.value='跳剪当前一次处理一条口播风险，请先取消其他风险的动作。';return}busy.value=true;error.value='';afterResult.value=null;humanConfirmed.value=false;retestComparison.value={partialMs:null,fullMs:null};try{const form=new FormData();form.append('file',file.value);form.append('actions',JSON.stringify(actions));repairInfo.value=await request('/api/video/repair',{method:'POST',body:form});repairId.value=repairInfo.value.repairId;const response=await fetch(repairInfo.value.playUrl,{credentials:'same-origin',cache:'no-store'});if(!response.ok)throw new Error('修复成片暂时无法读取。');const blob=await response.blob();repairedUrl.value=URL.createObjectURL(blob);repairedFileRef.value=new File([blob],`reviewed-${file.value.name}`,{type:'video/mp4'});let checked;if(actions.some(a=>a.action==='skip_cut')){checked=await runTextPrecheck(repairedFileRef.value);if(checked)retestComparison.value.fullMs=checked.elapsedMs}else{const windows=actions.map(a=>({startMs:Math.max(0,a.startMs-1000),endMs:a.endMs+1000}));const partial=await runTextPrecheck(repairedFileRef.value,windows);if(partial){retestComparison.value.partialMs=partial.elapsedMs;checked={...partial,video:textResult.value.video,events:mergePartialEvents(textResult.value.events||[],partial.events||[],partial.retestedWindows||windows),retestMode:'partial'}}}afterResult.value=checked;if(!afterResult.value)throw new Error('修复视频已生成，但复检未完成；请查看页面错误后重试。');validateGeneratedSpeech(actions,checked)}catch(e){error.value=e.message}finally{busy.value=false}}
function mergePartialEvents(before,partial,windows){const untouched=before.filter(event=>!windows.some(w=>event.startMs<=w.endMs&&event.endMs>=w.startMs));return [...untouched,...partial].sort((a,b)=>a.startMs-b.startMs)}
async function retestWholeRepair(){if(!repairedFileRef.value)return;busy.value=true;error.value='';try{const checked=await runTextPrecheck(repairedFileRef.value,null,false);if(checked){retestComparison.value.fullMs=checked.elapsedMs;afterResult.value={...checked,retestMode:'full'}}}catch(e){error.value=e.message}finally{busy.value=false}}
async function clearRepair(){await cleanupRepair(true);afterResult.value=null;repairInfo.value=null;repairedUrl.value='';humanConfirmed.value=false}
async function cleanupRepair(removeServer){if(removeServer&&repairId.value){try{await request(`/api/video/repairs/${repairId.value}/clear`,{method:'POST'})}catch{}}if(repairedUrl.value)URL.revokeObjectURL(repairedUrl.value);repairedUrl.value='';repairId.value=''}
function downloadReport(){const report={title:'本机视频修复复核记录',createdAt:new Date().toISOString(),inputAt:textResult.value?.analyzedAt,reviewer:reviewer.value||'未识别，请补充人工复核人',ruleVersion:textResult.value?.ruleVersion,ignoreRulesVersion:textResult.value?.ignoreRulesVersion,normalizationVersion:'local-normalize-v2',tools:textResult.value?.tools,repairActions:repairInfo.value?.actions||[],syncCheck:repairInfo.value?.syncCheck,before:{riskCount:summary(textResult.value?.events).total,events:textResult.value?.events||[],timings:textResult.value?.timings},after:{riskCount:summary(afterResult.value?.events).total,events:afterResult.value?.events||[],timings:afterResult.value?.timings},repairElapsedMs:repairInfo.value?.elapsedMs,ttsElapsedMs:repairInfo.value?.ttsElapsedMs,audioMixElapsedMs:repairInfo.value?.audioMixElapsedMs,encodeElapsedMs:repairInfo.value?.encodeElapsedMs,audioFallback:repairInfo.value?.audioFallback,retestMode:afterResult.value?.retestMode,partialRetestElapsedMs:retestComparison.value.partialMs,fullRetestElapsedMs:retestComparison.value.fullMs,manualReviewRequired:true,humanConfirmed:humanConfirmed.value,containsAiGeneratedVoice:(repairInfo.value?.actions||[]).some(a=>a.action==='voice_replace'),model:'whisper.cpp + RapidOCR + MeloTTS（使用替代配音时）；仅本机运行，未调用外部服务'};const blob=new Blob([JSON.stringify(report,null,2)],{type:'application/json;charset=utf-8'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='视频修复复核报告.json';a.click();URL.revokeObjectURL(url)}
</script>

<template>
  <section class="card intro"><div><div class="eyebrow">本机视频处理 · 仅做抽帧预览</div><h1>短视频预审 · 2A 上传与抽帧</h1><p>抽帧和探测在本机完成；视频、音频和帧图不会上传外部服务。</p></div><span class="tag tag-warning">抽帧不等于完整检查</span></section>
  <div v-if="error" class="message error" role="alert">{{ error }}</div>

  <section class="card"><div class="section-heading"><h2>环境自检</h2><button class="weak" @click="loadEnvironment">重新检查</button></div>
    <p v-if="!environment" class="muted">正在检查本机 FFmpeg 组件…</p>
    <div v-else class="components"><div v-for="item in environment.components" :key="item.name" class="component"><b>{{ item.name }}</b><span :class="item.callable ? 'ok' : 'bad'">{{ item.callable ? '可调用' : item.installed ? '无法启动' : '未找到' }}</span><small>{{ item.version || item.message }}</small></div></div>
    <p class="small muted">{{ environment?.offlineRuntime ? '运行阶段不需要联网。' : '' }} 如自检未通过，页面不会尝试联网下载组件。</p>
  </section>

  <section class="card"><div class="section-heading"><div><h2>上传视频</h2><span class="small muted">MP4 · 最长 60 秒 · 最大 200MB · 最大分辨率 1080×1920</span></div></div>
    <div class="upload-row"><label class="file-control">选择 MP4<input id="video-file" type="file" accept="video/mp4,.mp4" @change="chooseFile"></label><span v-if="file" class="muted">{{ file.name }} · {{ (file.size / 1048576).toFixed(1) }} MB</span></div>
    <div class="controls"><label>抽帧频率 <select v-model.number="fps"><option :value="0.5">每 2 秒 1 帧</option><option :value="1">每秒 1 帧</option><option :value="2">每秒 2 帧（默认）</option><option :value="3">每秒 3 帧</option><option :value="4">每秒 4 帧</option></select></label><button class="primary" :disabled="busy || !file" @click="analyze">{{ busy ? '正在本机读取并抽帧…' : '读取视频并抽帧' }}</button></div>
    <p class="small muted">会按频率抽帧，并尝试补充明显场景变化帧、过滤相邻相似帧；短暂闪现仍可能漏检。</p>
  </section>

  <section class="card"><div class="section-heading"><div><h2>2B 口播与屏幕文字检测</h2><span class="small muted">本机规则库检测 · 不会生成模拟识别结果</span></div></div>
    <div v-if="textEnvironment" class="components"><div v-for="item in [textEnvironment.asr, textEnvironment.ocr, textEnvironment.tts]" :key="item.name" class="component"><b>{{ item.name }}</b><span :class="item.callable ? 'ok' : 'bad'">{{ item.callable ? '可调用' : item.installed ? '自检失败' : '未安装' }}</span><small>{{ item.message }}</small></div></div>
    <label class="region-control">字幕识别区域
      <select v-model="ocrRegion"><option value="lower_third">画面下方三分之一（默认）</option><option value="lower_half">画面下半屏</option><option value="full">全画面</option></select>
    </label>
    <label class="small muted"><input type="checkbox" v-model="includeTestRules"> 检测时包含已标记的测试规则</label>
    <button class="primary" :disabled="busy || !file || !textEnvironment?.asr?.callable || !textEnvironment?.ocr?.callable" @click="runTextPrecheck()">{{ busy ? '正在本机预审…' : '运行 2B 文字预审' }}</button>
    <p class="small muted">{{ textEnvironment?.asr?.callable && textEnvironment?.ocr?.callable ? '组件通过基础自检，可以运行。花字、顶部贴片或字幕位置不固定时，可切换全画面。' : '识别组件需先放入项目目录并通过自检；当前按钮保持禁用。' }}</p>
  </section>
  <template v-if="result">
    <section class="card"><div class="section-heading"><div><h2>视频信息与本次耗时</h2><span class="small muted">本轮只完成 2A，不含语音和 OCR 识别</span></div><button class="weak" @click="clearResults">清除本次结果</button></div>
      <div class="stats"><span>{{ result.video.filename }}</span><span>{{ (result.video.durationMs / 1000).toFixed(2) }} 秒</span><span>{{ result.video.width }}×{{ result.video.height }}</span><span>{{ result.frames.length }} 帧</span><strong>本次预审用时 {{ (result.elapsedMs / 1000).toFixed(2) }} 秒</strong></div>
      <button class="weak" @click="thumbnailsOpen=!thumbnailsOpen">{{ thumbnailsOpen ? '收起缩略图' : '展开缩略图' }}</button><div v-if="thumbnailsOpen" class="frames"><article v-for="(frame, i) in result.frames" :key="i" class="frame"><img :src="frame.imageData" :alt="`抽取帧 ${i + 1}`"><b>{{ (frame.timestampMs / 1000).toFixed(2) }} 秒</b><small>{{ frame.reason }}</small></article></div>
      <p class="small muted">{{ result.cleanup }} {{ result.duplicateNote }}</p>
    </section>
  </template>

  <template v-if="textResult">
  <section class="card legacy-results"><div class="section-heading"><div><h2>文字风险时间轴</h2><span class="small muted">规则库版本 {{ textResult.ruleVersion }} · 本次预审 {{ (textResult.elapsedMs / 1000).toFixed(2) }} 秒</span></div><button class="weak" @click="textResult = null">清除预审结果</button></div>
    <div class="timings"><span>音频准备 {{ (textResult.timings.audioPrepMs / 1000).toFixed(2) }} 秒</span><span>模型准备 {{ (textResult.timings.modelPrepMs / 1000).toFixed(2) }} 秒</span><span>口播识别 {{ (textResult.timings.asrMs / 1000).toFixed(2) }} 秒</span><span>OCR 总耗时 {{ (textResult.timings.ocrMs / 1000).toFixed(2) }} 秒</span><span>帧提取 {{ (textResult.timings.ocrFrameExtractionMs / 1000).toFixed(2) }} 秒</span><span>裁剪 {{ (textResult.timings.ocrCropMs / 1000).toFixed(2) }} 秒</span><span>相似帧筛除 {{ (textResult.timings.ocrDedupMs / 1000).toFixed(2) }} 秒</span><span>模型识别 {{ (textResult.timings.ocrInferenceMs / 1000).toFixed(2) }} 秒</span><span>模型加载 {{ (textResult.timings.ocrModelLoadMs / 1000).toFixed(2) }} 秒</span><span>流程开销 {{ (textResult.timings.ocrWorkerOverheadMs / 1000).toFixed(2) }} 秒</span></div>
    <p v-if="textResult.ocrStats" class="small muted">识别区域：{{ textResult.ocrRegion === 'lower_third' ? '画面下方三分之一' : textResult.ocrRegion === 'lower_half' ? '画面下半屏' : '全画面' }}；送入 {{ textResult.ocrStats.inputFrames }} 帧，OCR 实际处理 {{ textResult.ocrStats.ocrFrames }} 帧，相似帧跳过 {{ textResult.ocrStats.duplicateFramesSkipped }} 帧。</p>
    <p class="message warning">{{ textResult.voiceActivityDetection }} 所有命中仍需人工复核。</p>
    <div v-if="!textResult.events.length" class="empty-state">当前规则库未发现文字命中。未命中不代表无风险，请结合视频和产品资料人工复核。</div>
    <div v-for="event in textResult.events" :key="event.eventId" class="timeline-event">
      <div class="event-time">{{ (event.startMs / 1000).toFixed(2) }}–{{ (event.endMs / 1000).toFixed(2) }} 秒</div>
      <div class="event-body"><div class="event-meta"><span class="tag">{{ event.sourceLayer === 'voice' ? '口播' : '字幕 / 画面文字' }}</span><span v-if="event.groupId" class="small">已关联同文内容</span><span class="small">置信度：{{ event.confidence == null ? '无' : event.confidence }}</span></div>
        <p v-if="event.sourceFrameIndices?.length" class="small muted">来源帧：{{ event.sourceFrameIndices.join('、') }}（{{ event.sourceFrameTimesMs.map(t => (t / 1000).toFixed(2) + '秒').join('、') }}）</p>
        <p class="event-text">{{ event.text }}</p><p v-if="!event.findings.length" class="small muted">未命中当前本地规则。仍需人工判断。</p>
        <div v-for="finding in event.findings" :key="`${finding.ruleId}-${finding.start}`" class="finding"><b>{{ finding.ruleId }} · {{ finding.category }} · {{ finding.level }}风险</b><span>{{ finding.reason }}</span><small>规则库版本 {{ event.ruleVersion }}；需人工复核</small></div>
      </div>
    </div>
    <p class="small muted">{{ textResult.cleanup }}</p>
  </section>
  </template>
  <template v-if="textResult">
    <section class="card result-dashboard">
      <div class="section-heading"><div><h2>风险结果工作台</h2><span class="small muted">总用时 {{ (textResult.elapsedMs/1000).toFixed(2) }} 秒 · 规则版本 {{ textResult.ruleVersion }}</span></div><div class="controls"><label>来源筛选 <select v-model="sourceFilter"><option value="all">全部</option><option value="voice">口播</option><option value="onscreen_text">屏幕文字</option><option value="visual_manual">人工画面标记</option></select></label><button class="weak" :disabled="busy" @click="runTextPrecheck(file)">整条视频重测</button></div></div>
      <div class="risk-summary"><b>总数 {{ summary(textResult.events).total }}</b><span>高 {{ summary(textResult.events).high }}</span><span>中 {{ summary(textResult.events).medium }}</span><span>低 {{ summary(textResult.events).low }}</span><span>口播 {{ summary(textResult.events).voice }}</span><span>屏幕文字 {{ summary(textResult.events).screen }}</span><span>人工画面 {{ summary(textResult.events).visual }}</span></div><p class="small muted">本次耗时：抽帧 {{ ((textResult.timings?.ocrFrameExtractionMs||0)/1000).toFixed(2) }} 秒 · 口播 {{ ((textResult.timings?.asrMs||0)/1000).toFixed(2) }} 秒 · OCR {{ ((textResult.timings?.ocrMs||0)/1000).toFixed(2) }} 秒 · 规则匹配 {{ ((textResult.timings?.ruleMatchMs||0)/1000).toFixed(2) }} 秒</p>
      <div class="dashboard-grid"><div><h3>原视频</h3><video v-if="originalUrl" ref="originalPlayer" :src="originalUrl" controls class="player"></video><p class="small muted">置信度无可靠值时显示“无”。检测只依据本地规则库。</p></div><div class="risk-list"><div v-if="!eventsFor(textResult.events).length" class="empty-state">当前规则库未发现命中；未命中不代表无风险，仍需人工复核。</div>
        <article v-for="event in eventsFor(textResult.events)" :key="event.eventId" class="risk-item"><button class="event-time" @click="jumpTo(originalPlayer,event.startMs||0)">{{ (event.startMs/1000).toFixed(2) }}–{{ (event.endMs/1000).toFixed(2) }} 秒 · 跳转</button><div class="event-meta"><span class="tag">{{ sourceName(event.sourceLayer) }}</span><span class="tag">{{ riskLevel(event) }}</span><span v-if="event.groupId" class="tag risk-group">口播＋字幕组</span><span class="small">置信度 {{ event.confidence==null?'无':event.confidence }}</span></div><p class="event-text">{{ event.text }}</p><div v-for="finding in event.findings" :key="finding.ruleId" class="finding"><b>{{ finding.ruleId }} · {{ finding.category }} · {{ finding.level }}风险</b><span>{{ finding.reason }}</span><small>规则版本 {{ event.ruleVersion }} · 人工复核</small></div><p v-if="event.manualReviewRequired" class="small warning-text">需人工判断/确认</p>
          <div v-if="event.sourceLayer==='onscreen_text'&&event.findings?.length" class="action-row"><label><input type="checkbox" v-model="repairActions[event.eventId]" true-value="mask" false-value="" :disabled="!event.box" @change="syncGroupActions(event)"> 遮盖屏幕文字</label><select v-model="maskStyles[event.eventId]" aria-label="遮盖样式"><option value="gaussian">高斯模糊（默认）</option><option value="mosaic">马赛克</option></select><span v-if="!event.box" class="warning-text">无可靠区域坐标，需人工处理</span></div>
          <div v-if="event.sourceLayer==='voice'&&event.findings?.length" class="action-row voice-actions"><label>口播处理<select v-model="repairActions[event.eventId]" @change="syncGroupActions(event)"><option value="">暂不处理</option><option value="skip_cut">跳剪该句（真人出镜建议）</option><option value="mute_subtitle">静音并补替代字幕</option><option value="mark_only">仅标记，不修改内容</option><option value="voice_replace" :disabled="!textEnvironment?.tts?.callable">生成替代配音（本机 MeloTTS）</option></select></label><input v-if="['mute_subtitle','voice_replace'].includes(repairActions[event.eventId])" v-model="replacements[event.eventId]" maxlength="100" :placeholder="repairActions[event.eventId]==='voice_replace'?'填写人工确认的替代口播文案':'填写人工确认的替代字幕'"><span v-if="repairActions[event.eventId]==='mute_subtitle'" class="subtitle-style"><label>字幕位置<select v-model="subtitleStyle.position"><option value="near_original">尽量贴近原字幕</option><option value="lower">画面下方</option></select></label><label>字号<select v-model.number="subtitleStyle.fontSize"><option :value="24">小</option><option :value="28">中</option><option :value="34">大</option></select></label><label>颜色<select v-model="subtitleStyle.color"><option value="white">白色</option><option value="yellow">浅黄色</option></select></label><label>字体<select v-model="subtitleStyle.font"><option value="msyh">微软雅黑</option><option value="simhei">黑体</option></select></label></span><span v-if="repairActions[event.eventId]==='voice_replace'" class="small muted">AI 合成通用音色不会改变人物口型。当前会把该时段原声和背景音乐一起静音，再混入替代配音；真人出镜建议优先跳剪。</span></div>
          <small v-if="event.sourceLayer==='visual_manual'">人工画面标记，不做自动画面识别或修复。</small>
        </article>
      </div></div>
      <div class="repair-controls"><button class="primary" :disabled="busy||!selectedActions().length" @click="runRepair">{{ busy?'正在本机修复和复检…':'修复所选项目并重新检测' }}</button><span class="small muted">无可靠 OCR 坐标、音画对齐异常或口播处理项目会标记需人工处理。</span></div>
    </section>
    <details class="card advanced-settings"><summary>高级设置：人工画面标记与 OCR 忽略规则</summary><section class="advanced-panel"><h2>人工画面风险标记</h2><p class="small muted">将原视频暂停到目标位置，再保存标记；视觉模型接口仅预留，未接外部服务。</p><div class="controls"><label>类别 <select v-model="visualCategory"><option>其他画面风险</option><option>产品画面证据不足</option><option>画面与口播不一致</option><option>可能造成误解的画面表达</option></select></label><input v-model="visualNote" maxlength="500" placeholder="填写观察到的画面及需复核依据"><button class="weak" :disabled="busy||!textResult.videoFingerprint" @click="addVisualMark">保存当前秒标记</button></div><p class="small muted">视觉模型接口状态：预留、离线、未接入。</p><hr><h2>OCR 忽略规则</h2><p class="small muted">只过滤明确配置的无关文字；被过滤内容会记录在本次结果中，不参与规则判定。规则保存在本机。</p><label><input type="checkbox" v-model="ignoreConfig.ignoreShortNumbers"> 忽略 1–4 位纯数字</label><label class="ignore-input">指定忽略词（每行一条）<textarea v-model="ignoreKeywordsText" rows="3" placeholder="例如：品牌角标名称"></textarea></label><button class="weak" :disabled="busy" @click="saveIgnoreRules">保存忽略规则</button><span class="small muted">当前版本 {{ ignoreConfig.version }}</span><div v-if="textResult.ignoredTextItems?.length" class="small muted">本次过滤 {{ textResult.ignoredTextItems.length }} 条：{{ textResult.ignoredTextItems.map(x=>x.text).join('、') }}</div></section></details>
  </template>
  <section v-if="repairInfo&&afterResult" class="card"><div class="section-heading"><div><h2>修复前后对比与自动复检</h2><span class="small muted">修复用时 {{ (repairInfo.elapsedMs/1000).toFixed(2) }} 秒 · {{ afterResult.retestMode==='partial'?'局部':'整条' }}复检 {{ (afterResult.elapsedMs/1000).toFixed(2) }} 秒</span></div><button v-if="afterResult.retestMode==='partial'" class="weak" :disabled="busy" @click="retestWholeRepair">整条视频复检（完整）</button></div><div class="risk-summary"><b>修复前 {{ summary(textResult.events).total }} 条</b><b>复检后 {{ summary(afterResult.events).total }} 条</b><span>{{ repairInfo.syncCheck?.status }}</span></div><p v-if="retestComparison.partialMs!==null||retestComparison.fullMs!==null" class="small muted">复检耗时对比?{{ retestComparison.partialMs===null?'?':(retestComparison.partialMs/1000).toFixed(2)+'s' }} ? 整条 {{ retestComparison.fullMs===null?'点“整条视频重测”后显示':(retestComparison.fullMs/1000).toFixed(2)+'s' }}</p><p class="small muted">抽帧 {{ ((afterResult.timings?.ocrFrameExtractionMs||0)/1000).toFixed(2) }}秒 · 口播 {{ ((afterResult.timings?.asrMs||0)/1000).toFixed(2) }}秒 · OCR {{ ((afterResult.timings?.ocrMs||0)/1000).toFixed(2) }}秒 · 规则匹配 {{ ((afterResult.timings?.ruleMatchMs||0)/1000).toFixed(2) }}秒</p><div class="dashboard-grid"><div><h3>修复前</h3><video :src="originalUrl" controls class="player"></video></div><div><h3>修复后</h3><video ref="repairedPlayer" :src="repairedUrl" controls class="player"></video><a :href="repairInfo.downloadUrl" class="weak-link">下载修复后视频</a></div></div><div v-for="action in repairInfo.actions" :key="action.eventId" class="finding"><b>{{ action.result }}</b><span v-if="action.contentCheck" :class="action.contentCheck.status.startsWith('ASR 转写与')?'ok':'warning-text'">{{ action.contentCheck.status }}；识别内容：{{ action.contentCheck.recognized }}</span><span v-if="action.manualReviewRequired" class="warning-text">需人工处理/确认</span></div><p v-if="repairInfo.audioFallback&&repairInfo.audioFallback!=='未使用替代配音'" class="message warning">{{ repairInfo.audioFallback }}</p><p>剩余规则命中：{{ summary(afterResult.events).total }} 条 · {{ afterResult.ruleVersion }} · {{ afterResult.retestMode==='partial'?'局部范围，未变化时间段沿用修复前结果':'整条复检' }}</p><label class="confirm"><input type="checkbox" v-model="humanConfirmed"> 我已检查修复前后视频、复检风险和人工处理提示</label><div class="controls"><button class="primary" :disabled="!humanConfirmed" @click="downloadReport">导出人工确认报告</button><button class="weak" @click="clearRepair">清除修复文件和结果</button></div><p class="small muted">局部复检仅针对修复窗口前后约 1 秒；跳剪默认整条复检。局部复检未命中不代表符合平台要求，最终使用前请人工复核。</p></section>
</template>

<style scoped>
.intro{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:20px}.intro h1{font-size:25px;margin:6px 0}.intro p{color:#777}.eyebrow{color:#ec2787;font-size:13px}.card{margin-bottom:20px}.section-heading{margin-bottom:18px}.components{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px}.component{border:1px solid #e7ebe9;border-radius:12px;padding:12px;display:grid;grid-template-columns:1fr auto;gap:4px}.component small{grid-column:1/-1;color:#7c8581}.ok{color:#16824f}.bad,.error{color:#b63f35}.upload-row,.controls{display:flex;align-items:center;gap:14px;margin:14px 0}.file-control{position:relative;border:1px solid #d7e2dd;border-radius:8px;padding:9px 14px;cursor:pointer}.file-control input{position:absolute;inset:0;width:100%;opacity:0;cursor:pointer}.controls{justify-content:space-between}.controls select{margin-left:8px;padding:8px;border:1px solid #ddd;border-radius:8px}.region-control{display:flex;align-items:center;gap:10px;margin:12px 0}.region-control select{padding:8px;border:1px solid #ddd;border-radius:8px}.message{padding:12px;background:#fff3f1;border-radius:10px;margin-bottom:14px}.warning{background:#fff7e9;color:#805b20}.stats,.timings{display:flex;gap:20px;flex-wrap:wrap;margin-bottom:16px;color:#4f6058}.frames{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px}.frame{border:1px solid #e7ebe9;border-radius:10px;overflow:hidden;display:grid;gap:5px;padding-bottom:9px}.frame img{width:100%;aspect-ratio:9/16;object-fit:cover;background:#edf2ef}.frame b,.frame small{padding:0 9px}.frame small{color:#748079}.small{font-size:12px}.muted{color:#818b86}.timeline-event{display:grid;grid-template-columns:145px 1fr;gap:14px;border-top:1px solid #edf0ee;padding:16px 0}.event-time{font-weight:600;color:#315f50}.event-meta{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.event-text{font-size:17px;margin:10px 0}.finding{display:grid;gap:4px;padding:10px 12px;margin:8px 0;border-left:3px solid #ef7a39;background:#fff9f3}.finding small{color:#79817d}.empty-state{padding:24px;color:#6e7974;background:#f7faf8;border-radius:10px}
.timeline-event,.timings{display:none}.risk-summary{display:flex;gap:12px;flex-wrap:wrap;margin:12px 0 20px}.risk-summary>*{padding:9px 13px;border-radius:9px;background:#f5f8f7}.dashboard-grid{display:grid;grid-template-columns:minmax(320px,.95fr) minmax(380px,1.05fr);gap:20px;align-items:start}.player{width:100%;max-height:520px;background:#111;border-radius:12px}.risk-list{max-height:700px;overflow:auto;padding-right:4px}.risk-item{border:1px solid #e7ebe9;border-radius:12px;padding:13px;margin-bottom:10px}.risk-item .event-time{border:0;background:#f3f7f5;border-radius:7px;padding:7px 10px;cursor:pointer}.action-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:10px 0;padding:10px;background:#f7faf8;border-radius:8px}.action-row input:not([type=checkbox]),.controls>input,.ignore-input textarea{flex:1;min-width:180px;padding:9px;border:1px solid #dce3df;border-radius:8px}.repair-controls{display:flex;gap:15px;align-items:center;margin-top:18px}.warning-text{color:#a45a12}.confirm{display:block;padding:14px;background:#f3f7f5;border-radius:9px;margin:16px 0}.weak-link{display:inline-block;padding:8px 12px;color:#285d4e;border:1px solid #cbdad3;border-radius:8px;text-decoration:none;margin-top:10px}.ignore-input{display:grid;gap:7px;margin:14px 0}.ignore-input textarea{width:100%;box-sizing:border-box}@media(max-width:900px){.dashboard-grid{grid-template-columns:1fr}.risk-list{max-height:none}.repair-controls{align-items:flex-start;flex-direction:column}}
.legacy-results{display:none}
.risk-summary{position:sticky;top:8px;z-index:5;background:#fff;border:1px solid #e8edea;border-radius:12px;padding:8px;box-shadow:0 4px 16px #21352b12}.risk-group{background:#e9f4ef;color:#235d4c}.advanced-settings>summary{cursor:pointer;font-weight:600;padding:5px}.advanced-panel{padding-top:16px}.advanced-panel hr{border:0;border-top:1px solid #e8edea;margin:20px 0}.voice-actions select{margin-left:8px;padding:8px;border:1px solid #ddd;border-radius:8px}.test-rule-tag{display:inline-block;background:#fff2df;color:#8f5a00;border-radius:8px;padding:2px 7px;margin-left:6px;font-weight:500}
</style>



