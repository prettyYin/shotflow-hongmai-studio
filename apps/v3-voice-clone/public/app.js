const $ = id => document.getElementById(id);
let library = null;
let viralLibrary = null;
let viralLibraries = [];
let normalSelection = new Set();
let viralSelection = new Set();
let normalEnabledGroups = new Set();
let viralEnabledGroups = new Set();
let normalDisabledGroups = new Set();
let viralDisabledGroups = new Set();
let normalMode = 'folder';
let viralMode = 'folder';
let statusTimer = null;
let activeView = 'composer';
let activeRenderView = 'composer';
let viralUploadGroup = '';
let normalUploadGroup = '';
let draggedNormalGroupIndex = null;
let normalPlanState = null;
let viralPlanState = null;
let historyTasks = [];
let demoStep = 0;
let demoTimer = null;
let demoProgress = 24;
let demoPaused = false;
let demoResetDone = false;
let dockMinimized = false;
let dockDismissed = false;
let lastDockStatus = null;
let workspaces = [];
let activeWorkspaceId = 'default';
let cacheTimer = null;
let voiceMaterialsCache = [];
let voiceCapabilitiesCache = null;
let voiceRecognizedSegments = [];
let voiceSceneSegments = [];
let voiceRewriteVariantsCache = [];
let voiceDraftSaveTimer = null;
let restoringVoiceDraft = false;
let loadedVoiceWorkspaceId = '';
let appInitialized = false;
const PLAN_PAGE_SIZE = 20;
const planPages = { normal: 0, viral: 0 };
const DOCK_DISMISSED_KEY = 'video-fission-dismissed-task-dock';
const SETTINGS_KEY = 'video-fission-v3-settings';
const VOICE_DRAFT_KEY = 'shotflow-voice-draft-v3';
const LAST_VIEW_KEY = 'shotflow-last-view';
const PERFORMANCE_MIGRATION_KEY = 'video-fission-v3-balanced-default-20261124';
const rememberedFields = ['count', 'size', 'fps', 'transition', 'transitionDuration', 'resourceMode', 'normalOwner', 'normalProduct', 'differenceLevel', 'maxUsagePerClip', 'groupOrderMode', 'viralCount', 'viralSize', 'viralFps', 'viralTransition', 'viralTransitionDuration', 'viralResourceMode', 'viralOwner', 'viralProduct', 'viralDifferenceLevel', 'viralMaxUsagePerClip'];

function escapeHtml(value) {
  return String(value).replace(/[&<>'\"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[char]);
}

function toast(message) {
  $('toast').textContent = message;
  $('toast').classList.add('show');
  setTimeout(() => $('toast').classList.remove('show'), 2400);
}

const demoStepNames = ['产品工作区', '素材优化', '多任务队列', '历史复制'];

function stopDemoTimer() {
  clearInterval(demoTimer);
  demoTimer = null;
}

function startDemoProgress() {
  stopDemoTimer();
  if (demoStep !== 0 || demoPaused) return;
  demoTimer = setInterval(() => {
    demoProgress = demoProgress >= 92 ? 24 : demoProgress + 4;
    const bar = $('demoProgressBar');
    const number = $('demoProgressNumber');
    const detail = $('demoProgressDetail');
    if (bar) bar.style.width = `${demoProgress}%`;
    if (number) number.textContent = `${demoProgress}%`;
    if (detail) detail.textContent = `正在生成第 ${Math.max(1, Math.ceil(demoProgress / 20))} 条 · 已完成 ${Math.floor(demoProgress / 20)}/5`;
  }, 650);
}

function renderDemoStep() {
  stopDemoTimer();
  $('demoSteps').innerHTML = demoStepNames.map((name, index) => `<div class="demo-step ${index === demoStep ? 'active' : ''}">${index + 1}. ${name}</div>`).join('');
  $('demoStepLabel').textContent = `${demoStep + 1} / ${demoStepNames.length}`;
  $('demoPrevious').disabled = demoStep === 0;
  $('demoNext').textContent = demoStep === demoStepNames.length - 1 ? '完成演示' : '下一步';
  if (demoStep === 0) {
    $('demoStage').innerHTML = `<h3>一个产品，一个独立工作区</h3><p>小蛮腰、面膜、按摩仪分别保存素材、模块和参数，切换产品不需要清空文件。</p><div class="demo-history-list"><div class="demo-history-item"><div><b>小蛮腰</b><small>56条素材 · 4个模块</small></div><span>当前工作区</span></div><div class="demo-history-item"><div><b>补水面膜</b><small>82条素材 · 5个模块</small></div><span>点击切换</span></div><div class="demo-history-item"><div><b>颈部按摩仪</b><small>41条素材 · 4个模块</small></div><span>点击切换</span></div></div>`;
    startDemoProgress();
  } else if (demoStep === 1) {
    $('demoStage').innerHTML = `<h3>素材只优化一次，后面快速复用</h3><p>把当前画幅、帧率和编码提前统一，批量生成时优先无损直拼，原始素材不会修改。</p><div class="demo-task-card"><div class="demo-task-top"><span>正在优化当前产品素材</span><b>72%</b></div><div class="demo-track"><i style="width:72%"></i></div><small>已完成 40/56 · 缓存可随时清理</small></div>`;
  } else if (demoStep === 2) {
    $('demoStage').innerHTML = `<h3>生成中也能继续安排下一个产品</h3><p>任务按顺序自动执行，可删除等待任务，并显示预计剩余时间。</p><div class="demo-history-list"><div class="demo-history-item"><div><b>进行中 · 小蛮腰</b><small>8/20条 · 预计剩余6分钟</small></div><span>生成中</span></div><div class="demo-history-item"><div><b>等待1 · 补水面膜</b><small>计划36条 · 预计12分钟</small></div><span>可删除</span></div><div class="demo-history-item"><div><b>等待2 · 按摩仪</b><small>计划18条 · 预计7分钟</small></div><span>可删除</span></div></div>`;
  } else {
    $('demoStage').innerHTML = `<h3>旧任务一键复制再生成</h3><p>复制后自动恢复产品、人员、画幅、帧率、数量和差异化参数，再预览即可加入队列。</p><div class="demo-history-list"><div class="demo-history-item"><div><b>小蛮腰 · 许</b><small>20条 · 1080×1920 · 均衡差异</small></div><span>复制任务</span></div><div class="demo-history-item"><div><b>补水面膜 · 林</b><small>36条 · 1080×1920 · 高差异</small></div><span>复制任务</span></div></div>`;
  }
}

function openUpdateDemo() {
  demoStep = 0;
  demoProgress = 24;
  demoPaused = false;
  demoResetDone = false;
  $('updateDemo').classList.remove('hidden');
  renderDemoStep();
}

function closeUpdateDemo() {
  stopDemoTimer();
  $('updateDemo').classList.add('hidden');
}

function saveSettings() {
  const value = {};
  rememberedFields.forEach(id => { if ($(id)) value[id] = $(id).value; });
  localStorage.setItem(`${SETTINGS_KEY}-${activeWorkspaceId}`, JSON.stringify(value));
}

function restoreSettings() {
  try {
    const defaults = { count: '3', size: '1080x1920', fps: '30', transition: 'none', transitionDuration: '0.5', resourceMode: 'balanced', normalOwner: '', normalProduct: '', differenceLevel: 'balanced', maxUsagePerClip: '0', groupOrderMode: 'fixed', viralCount: '10', viralSize: '1080x1920', viralFps: '30', viralTransition: 'none', viralTransitionDuration: '0.5', viralResourceMode: 'balanced', viralOwner: '', viralProduct: '', viralDifferenceLevel: 'balanced', viralMaxUsagePerClip: '0' };
    rememberedFields.forEach(id => { if ($(id) && defaults[id] !== undefined) $(id).value = defaults[id]; });
    const value = JSON.parse(localStorage.getItem(`${SETTINGS_KEY}-${activeWorkspaceId}`) || '{}');
    rememberedFields.forEach(id => { if ($(id) && value[id] !== undefined) $(id).value = value[id]; });
    if (!localStorage.getItem(PERFORMANCE_MIGRATION_KEY)) {
      $('resourceMode').value = 'balanced';
      $('viralResourceMode').value = 'balanced';
      localStorage.setItem(PERFORMANCE_MIGRATION_KEY, '1');
      saveSettings();
    }
  } catch {}
}

async function loadNetworkInfo() {
  try {
    const data = await api('/api/network');
    const url = ['127.0.0.1', 'localhost'].includes(location.hostname) ? data.local : location.origin;
    $('networkUrl').textContent = url;
    $('sideNetworkUrl').textContent = url.replace(/^https?:\/\//, '');
    $('copyNetworkUrl').onclick = async () => {
      try { await navigator.clipboard.writeText(url); toast('本机地址已复制'); }
      catch { window.prompt('复制本机地址', url); }
    };
  } catch { $('networkUrl').textContent = '未获取到局域网地址'; }
}

function renderOutputLocation(data) {
  $('outputLocationPath').textContent = data.path || '未获取到保存位置';
  $('outputLocationPath').title = data.path || '';
  $('outputLocationNote').textContent = data.warning || (data.isDefault
    ? '当前使用默认位置。只影响之后生成的成片，原有文件不会移动或删除。'
    : '已使用自选位置。只影响之后生成的成片，原有文件不会移动或删除。');
  $('outputLocationNote').classList.toggle('warning', Boolean(data.warning));
  $('resetOutputLocation').disabled = Boolean(data.isDefault && data.available);
}

async function loadOutputLocation() {
  try { renderOutputLocation(await api('/api/output-location')); }
  catch (error) { $('outputLocationNote').textContent = error.message; }
}

async function updateOutputLocation(payload) {
  const button = $('chooseOutputLocation');
  const original = button.textContent;
  button.disabled = true;
  button.textContent = '等待选择…';
  try {
    const data = await api('/api/output-location', { method: 'POST', body: JSON.stringify(payload) });
    if (data.cancelled) return toast('已取消更换保存位置');
    renderOutputLocation(data);
    await loadOutputs(false);
    toast('成片保存位置已更新，之后生成的视频会保存到这里');
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; button.textContent = original; }
}

async function api(url, options = {}) {
  const response = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...options });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '操作失败');
  return data;
}

function activeWorkspace() {
  return workspaces.find(item => item.id === activeWorkspaceId) || { id: activeWorkspaceId, name: activeWorkspaceId === 'default' ? '默认产品' : activeWorkspaceId };
}

function renderWorkspaceSelect() {
  $('workspaceSelect').innerHTML = workspaces.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}${item.active ? ' · 当前' : ''}</option>`).join('');
  $('workspaceSelect').value = activeWorkspaceId;
}

async function loadWorkspaces() {
  const data = await api('/api/workspaces');
  workspaces = data.workspaces || [];
  activeWorkspaceId = data.activeId || 'default';
  renderWorkspaceSelect();
  return activeWorkspace();
}

async function switchWorkspace(id) {
  if (activeView === 'voice') saveVoiceDraft();
  saveSettings();
  const data = await api('/api/workspaces/activate', { method: 'POST', body: JSON.stringify({ id }) });
  workspaces = data.workspaces || [];
  activeWorkspaceId = data.workspace.id;
  renderWorkspaceSelect();
  const workspaceUrl = new URL(window.location.href);
  workspaceUrl.searchParams.set('workspace', activeWorkspaceId);
  window.history.replaceState({}, '', workspaceUrl);
  normalSelection = new Set();
  viralSelection = new Set();
  normalPlanState = null;
  viralPlanState = null;
  restoreSettings();
  const current = activeWorkspace();
  if (!$('normalProduct').value) $('normalProduct').value = current.name;
  if (!$('viralProduct').value) $('viralProduct').value = current.name;
  updateNormalNamePreview();
  updateViralNamePreview();
  await Promise.all([loadLibrary(), loadViralLibraries().then(() => loadViralLibrary(true))]);
  if (activeView === 'voice') await loadVoiceMaterials();
  toast(`已切换产品：${current.name}`);
}

function openWorkspaceModule(target) {
  const url = new URL(target);
  url.searchParams.set('workspace', activeWorkspaceId);
  url.searchParams.set('product', activeWorkspace().name);
  window.location.href = url.toString();
}

function releaseVoiceOutputPlayers() {
  document.querySelectorAll('#voiceOutputs video').forEach(video => {
    const reloadButton = document.createElement('button');
    reloadButton.type = 'button';
    reloadButton.className = 'voice-load-preview';
    reloadButton.textContent = '▶ 加载本条成片预览';
    reloadButton.dataset.loadVoicePreview = video.dataset.previewUrl || video.currentSrc || '';
    video.pause();
    video.removeAttribute('src');
    video.load();
    video.replaceWith(reloadButton);
  });
}

function switchView(view) {
  if (activeView === 'voice' && view !== 'voice') {
    saveVoiceDraft();
    $('voiceSourcePreview')?.pause();
    $('voiceRemovalPreview')?.pause();
    $('voiceAudioPreview')?.pause();
    releaseVoiceOutputPlayers();
  }
  activeView = view;
  localStorage.setItem(LAST_VIEW_KEY, view);
  const currentUrl = new URL(window.location.href);
  currentUrl.searchParams.set('view', view);
  window.history.replaceState({}, '', currentUrl);
  const viral = view === 'viral';
  const voice = view === 'voice';
  const history = view === 'history';
  $('composerView').classList.toggle('hidden', viral || voice || history);
  $('viralView').classList.toggle('hidden', !viral);
  $('voiceView').classList.toggle('hidden', !voice);
  $('historyView').classList.toggle('hidden', !history);
  $('navComposer').classList.toggle('active', view === 'composer');
  $('navViral').classList.toggle('active', viral);
  $('navVoice').classList.toggle('active', voice);
  $('navHistory').classList.toggle('active', history);
  $('topNavComposer')?.classList.toggle('active', view === 'composer');
  $('topNavViral')?.classList.toggle('active', viral);
  $('topNavVoice')?.classList.toggle('active', voice);
  $('mobileComposer').classList.toggle('active', view === 'composer');
  $('mobileViral').classList.toggle('active', viral);
  $('mobileVoice').classList.toggle('active', voice);
  $('mobileHistory').classList.toggle('active', history);
  if (viral) loadViralLibrary(false);
  if (voice) loadVoiceLab();
  if (history) loadHistory();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function loadLibrary() {
  try {
    const previous = new Set(normalSelection);
    library = await api('/api/library');
    const allPaths = library.groups.flatMap(group => group.files.map(file => file.path));
    normalSelection = new Set(allPaths.filter(item => previous.has(item)));
    const names = new Set(library.groups.map(group => group.name));
    normalDisabledGroups = new Set([...normalDisabledGroups].filter(name => names.has(name)));
    normalEnabledGroups = new Set(library.groups.filter(group => group.files.length && !normalDisabledGroups.has(group.name)).map(group => group.name));
    renderNormalLibrary();
  } catch (error) { toast(error.message); }
}

function renderNormalLibrary() {
  const groups = library?.groups || [];
  $('groups').innerHTML = groups.map((group, groupIndex) => {
    const selectedInGroup = group.files.filter(file => normalSelection.has(file.path)).length;
    const enabled = normalEnabledGroups.has(group.name);
    return `<section class="viral-group normal-group" draggable="true" data-normal-drag-group="${groupIndex}">
      <div class="viral-group-head"><div class="group-title"><span class="drag-handle" title="拖动调整顺序">⠿</span><div><b>${escapeHtml(group.name)}</b><span>${normalMode === 'folder' ? `${group.files.length} 条本地素材` : `${selectedInGroup}/${group.files.length} 已选`}</span></div></div><div class="group-head-actions"><button class="group-manage" data-normal-move-up="${groupIndex}" ${groupIndex === 0 ? 'disabled' : ''}>上移</button><button class="group-manage" data-normal-move-down="${groupIndex}" ${groupIndex === groups.length - 1 ? 'disabled' : ''}>下移</button><button class="group-manage" data-normal-rename-group="${groupIndex}">重命名</button><button class="group-manage danger" data-normal-delete-module="${groupIndex}">删除模块</button>${normalMode === 'folder' ? `<button class="folder-toggle ${enabled ? 'enabled' : ''}" data-normal-toggle-group="${groupIndex}" ${group.files.length ? '' : 'disabled'}>${enabled ? '✓ 已启用' : '不参与'}</button>` : `<button class="group-select" data-normal-select-group="${groupIndex}">${group.files.length && selectedInGroup === group.files.length ? '清空本组' : '选中本组'}</button>`}</div></div>
      ${normalMode === 'folder' ? `<div class="folder-summary ${enabled ? 'enabled' : ''}"><b>${enabled ? '本次自动调用整个文件夹' : '本次跳过这个文件夹'}</b><span>${group.files.length ? `将从 ${group.files.length} 条视频中随机抽取` : '文件夹为空，请先放入视频'}</span></div>` : `<button class="group-upload" data-normal-upload="${escapeHtml(group.name)}">＋ 网页补充到该分类</button>
      ${group.files.length ? `<div class="material-items">${group.files.map((file, fileIndex) => {
        const checked = normalSelection.has(file.path);
        return `<div class="material-row ${checked ? 'selected' : ''}"><label><input type="checkbox" data-normal-group="${groupIndex}" data-normal-file="${fileIndex}" ${checked ? 'checked' : ''}><span title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</span></label><button class="file-delete" data-normal-delete-group="${groupIndex}" data-normal-delete-file="${fileIndex}">删除</button></div>`;
      }).join('')}</div>` : '<div class="viral-empty">这个分类还没有素材</div>'}`}
    </section>`;
  }).join('') || '<div class="empty">素材库暂无模块，点击“新增模块”开始创建</div>';

  renderNormalUploadOptions();

  document.querySelectorAll('[data-normal-upload]').forEach(button => button.addEventListener('click', () => {
    normalUploadGroup = button.dataset.normalUpload;
    $('normalUploadInput').click();
  }));
  document.querySelectorAll('[data-normal-toggle-group]').forEach(button => button.addEventListener('click', () => {
    const group = groups[Number(button.dataset.normalToggleGroup)];
    if (normalEnabledGroups.has(group.name)) {
      normalEnabledGroups.delete(group.name);
      normalDisabledGroups.add(group.name);
    } else {
      normalEnabledGroups.add(group.name);
      normalDisabledGroups.delete(group.name);
    }
    renderNormalLibrary();
  }));
  document.querySelectorAll('[data-normal-group]').forEach(input => input.addEventListener('change', event => {
    const file = groups[Number(event.target.dataset.normalGroup)].files[Number(event.target.dataset.normalFile)];
    if (event.target.checked) normalSelection.add(file.path); else normalSelection.delete(file.path);
    renderNormalLibrary();
  }));
  document.querySelectorAll('[data-normal-select-group]').forEach(button => button.addEventListener('click', () => {
    const group = groups[Number(button.dataset.normalSelectGroup)];
    const allSelected = group.files.length && group.files.every(file => normalSelection.has(file.path));
    group.files.forEach(file => allSelected ? normalSelection.delete(file.path) : normalSelection.add(file.path));
    renderNormalLibrary();
  }));
  document.querySelectorAll('[data-normal-delete-group]').forEach(button => button.addEventListener('click', () => {
    const file = groups[Number(button.dataset.normalDeleteGroup)].files[Number(button.dataset.normalDeleteFile)];
    deleteMaterials('normal', [file.path], file.name);
  }));
  document.querySelectorAll('[data-normal-rename-group]').forEach(button => button.addEventListener('click', () => renameNormalGroup(groups[Number(button.dataset.normalRenameGroup)])));
  document.querySelectorAll('[data-normal-delete-module]').forEach(button => button.addEventListener('click', () => removeNormalGroup(groups[Number(button.dataset.normalDeleteModule)])));
  document.querySelectorAll('[data-normal-move-up]').forEach(button => button.addEventListener('click', () => moveNormalGroup(Number(button.dataset.normalMoveUp), Number(button.dataset.normalMoveUp) - 1)));
  document.querySelectorAll('[data-normal-move-down]').forEach(button => button.addEventListener('click', () => moveNormalGroup(Number(button.dataset.normalMoveDown), Number(button.dataset.normalMoveDown) + 1)));
  document.querySelectorAll('[data-normal-drag-group]').forEach(card => {
    card.addEventListener('dragstart', event => {
      draggedNormalGroupIndex = Number(card.dataset.normalDragGroup);
      card.classList.add('dragging');
      event.dataTransfer.effectAllowed = 'move';
    });
    card.addEventListener('dragover', event => { event.preventDefault(); card.classList.add('drag-target'); });
    card.addEventListener('dragleave', () => card.classList.remove('drag-target'));
    card.addEventListener('drop', event => {
      event.preventDefault();
      card.classList.remove('drag-target');
      const target = Number(card.dataset.normalDragGroup);
      if (draggedNormalGroupIndex !== null && draggedNormalGroupIndex !== target) moveNormalGroup(draggedNormalGroupIndex, target);
    });
    card.addEventListener('dragend', () => {
      draggedNormalGroupIndex = null;
      document.querySelectorAll('[data-normal-drag-group]').forEach(item => item.classList.remove('dragging', 'drag-target'));
    });
  });
  updateNormalStats();
}

function renderNormalUploadOptions() {
  const groups = library?.groups || [];
  $('normalUploadGroupOptions').innerHTML = groups.length ? groups.map((group, index) => {
    const parts = group.name.match(/^(\d+)_?(.*)$/);
    const order = parts ? parts[1] : String(index + 1).padStart(2, '0');
    const label = parts && parts[2] ? parts[2] : group.name;
    return `<button data-quick-normal-index="${index}"><b>${escapeHtml(order)}</b><span>${escapeHtml(label)}<small>${group.files.length} 条素材 · 上传到这个模块</small></span></button>`;
  }).join('') : '<div class="empty">请先新增一个素材模块</div>';
  document.querySelectorAll('[data-quick-normal-index]').forEach(button => button.addEventListener('click', () => {
    const group = groups[Number(button.dataset.quickNormalIndex)];
    if (!group) return;
    normalUploadGroup = group.name;
    $('normalUploadDialog').classList.add('hidden');
    $('normalUploadInput').click();
  }));
}

async function createNormalGroup() {
  const name = window.prompt('请输入新模块名称，例如：口播、场景、效果展示\n系统会自动添加顺序编号。');
  if (!name || !name.trim()) return;
  try {
    const data = await api('/api/groups', { method: 'POST', body: JSON.stringify({ name: name.trim() }) });
    await loadLibrary();
    toast(`已新增模块：${data.group.name}`);
  } catch (error) { toast(error.message); }
}

async function renameNormalGroup(group) {
  const currentLabel = group.name.replace(/^\d+_/, '');
  const name = window.prompt('请输入新的模块名称，顺序编号会自动保留：', currentLabel);
  if (!name || !name.trim()) return;
  try {
    const data = await api('/api/groups', { method: 'PATCH', body: JSON.stringify({ name: group.name, newName: name.trim() }) });
    await loadLibrary();
    toast(`已重命名为：${data.group.name}`);
  } catch (error) { toast(error.message); }
}

async function removeNormalGroup(group) {
  const detail = group.files.length ? `\n该模块内的 ${group.files.length} 条素材也会永久删除。` : '';
  if (!window.confirm(`确定删除模块“${group.name}”吗？${detail}\n此操作无法撤销。`)) return;
  try {
    const data = await api('/api/groups', { method: 'DELETE', body: JSON.stringify({ name: group.name }) });
    await loadLibrary();
    toast(`已删除模块${data.deletedFiles ? `及 ${data.deletedFiles} 条素材` : ''}`);
  } catch (error) { toast(error.message); }
}

async function moveNormalGroup(fromIndex, toIndex) {
  const groups = library?.groups || [];
  if (fromIndex < 0 || toIndex < 0 || fromIndex >= groups.length || toIndex >= groups.length || fromIndex === toIndex) return;
  const names = groups.map(group => group.name);
  const [moved] = names.splice(fromIndex, 1);
  names.splice(toIndex, 0, moved);
  try {
    await api('/api/groups/order', { method: 'PUT', body: JSON.stringify({ names }) });
    await loadLibrary();
    toast(`已调整顺序：${moved}`);
  } catch (error) { toast(error.message); }
}

function updateNormalStats() {
  const groups = library?.groups || [];
  const total = groups.reduce((sum, group) => sum + group.files.length, 0);
  const activePaths = normalActivePaths();
  const selectedCounts = groups.map(group => normalMode === 'folder'
    ? (normalEnabledGroups.has(group.name) ? group.files.length : 0)
    : group.files.filter(file => normalSelection.has(file.path)).length).filter(Boolean);
  const orderVariants = $('groupOrderMode')?.value === 'random' ? selectedCounts.reduce((value, _, index) => value * (index + 1), 1) : 1;
  const combinations = selectedCounts.length ? selectedCounts.reduce((value, count) => value * count, orderVariants) : 0;
  $('groupStat').textContent = groups.length;
  $('clipStat').textContent = `${activePaths.length}/${total}`;
  $('comboStat').textContent = combinations > 9999 ? '9999+' : combinations;
  $('selectAllNormal').textContent = total && normalSelection.size === total ? '清空选择' : '全部选择';
  $('deleteSelectedNormal').disabled = !normalSelection.size;
}

async function loadViralLibrary(resetSelection = false) {
  try {
    const previous = new Set(viralSelection);
    const libraryId = $('viralLibrarySelect').value || 'default';
    viralLibrary = await api(`/api/viral-library?library=${encodeURIComponent(libraryId)}`);
    const allPaths = viralLibrary.groups.flatMap(group => group.files.map(file => file.path));
    if (resetSelection) viralSelection = new Set();
    else viralSelection = new Set(allPaths.filter(item => previous.has(item)));
    const names = new Set(viralLibrary.groups.map(group => group.name));
    if (resetSelection) viralDisabledGroups = new Set();
    viralDisabledGroups = new Set([...viralDisabledGroups].filter(name => names.has(name)));
    viralEnabledGroups = new Set(viralLibrary.groups.filter(group => group.files.length && !viralDisabledGroups.has(group.name)).map(group => group.name));
    renderViralLibrary();
  } catch (error) { toast(error.message); }
}

async function loadViralLibraries(preferredId) {
  const data = await api('/api/viral-libraries');
  viralLibraries = data.libraries;
  const current = preferredId || $('viralLibrarySelect').value || 'default';
  $('viralLibrarySelect').innerHTML = viralLibraries.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`).join('');
  $('viralLibrarySelect').value = viralLibraries.some(item => item.id === current) ? current : 'default';
  syncProductFromLibrary();
}

function syncProductFromLibrary() {
  const selected = viralLibraries.find(item => item.id === $('viralLibrarySelect').value);
  if (selected && selected.id !== 'default') $('viralProduct').value = selected.name;
  updateViralNamePreview();
}

function renderViralLibrary() {
  const groups = viralLibrary?.groups || [];
  $('viralGroups').innerHTML = groups.map((group, groupIndex) => {
    const selectedInGroup = group.files.filter(file => viralSelection.has(file.path)).length;
    const enabled = viralEnabledGroups.has(group.name);
    return `<section class="viral-group">
      <div class="viral-group-head"><div><b>${escapeHtml(group.name)}</b><span>${viralMode === 'folder' ? `${group.files.length} 条本地素材` : `${selectedInGroup}/${group.files.length} 已选`}</span></div>${viralMode === 'folder' ? `<button class="folder-toggle ${enabled ? 'enabled' : ''}" data-viral-toggle-group="${groupIndex}" ${group.files.length ? '' : 'disabled'}>${enabled ? '✓ 已启用' : '不参与'}</button>` : `<button class="group-select" data-viral-select-group="${groupIndex}">${group.files.length && selectedInGroup === group.files.length ? '清空本组' : '选中本组'}</button>`}</div>
      ${viralMode === 'folder' ? `<div class="folder-summary ${enabled ? 'enabled' : ''}"><b>${enabled ? '本次自动调用整个文件夹' : '本次跳过这个文件夹'}</b><span>${group.files.length ? `将从 ${group.files.length} 条视频中随机抽取` : '文件夹为空，请先放入视频'}</span></div>` : `<button class="group-upload" data-upload-group="${escapeHtml(group.name)}">＋ 网页补充到该分类</button>
      ${group.files.length ? `<div class="material-items">${group.files.map((file, fileIndex) => {
        const checked = viralSelection.has(file.path);
        return `<div class="material-row ${checked ? 'selected' : ''}"><label><input type="checkbox" data-group="${groupIndex}" data-file="${fileIndex}" ${checked ? 'checked' : ''}><span title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</span></label><button class="file-delete" data-viral-delete-group="${groupIndex}" data-viral-delete-file="${fileIndex}">删除</button></div>`;
      }).join('')}</div>` : '<div class="viral-empty">把视频放入这个分类后，点击右上角刷新</div>'}`}
    </section>`;
  }).join('') || '<div class="empty">爆款素材库暂无分类</div>';

  document.querySelectorAll('#viralGroups input[type="checkbox"]').forEach(input => {
    input.addEventListener('change', event => {
      const group = viralLibrary.groups[Number(event.target.dataset.group)];
      const file = group.files[Number(event.target.dataset.file)];
      if (event.target.checked) viralSelection.add(file.path); else viralSelection.delete(file.path);
      renderViralLibrary();
    });
  });
  document.querySelectorAll('[data-viral-toggle-group]').forEach(button => button.addEventListener('click', () => {
    const group = groups[Number(button.dataset.viralToggleGroup)];
    if (viralEnabledGroups.has(group.name)) {
      viralEnabledGroups.delete(group.name);
      viralDisabledGroups.add(group.name);
    } else {
      viralEnabledGroups.add(group.name);
      viralDisabledGroups.delete(group.name);
    }
    renderViralLibrary();
  }));
  document.querySelectorAll('[data-viral-select-group]').forEach(button => button.addEventListener('click', () => {
    const group = groups[Number(button.dataset.viralSelectGroup)];
    const allSelected = group.files.length && group.files.every(file => viralSelection.has(file.path));
    group.files.forEach(file => allSelected ? viralSelection.delete(file.path) : viralSelection.add(file.path));
    renderViralLibrary();
  }));
  document.querySelectorAll('[data-viral-delete-group]').forEach(button => button.addEventListener('click', () => {
    const file = groups[Number(button.dataset.viralDeleteGroup)].files[Number(button.dataset.viralDeleteFile)];
    deleteMaterials('viral', [file.path], file.name);
  }));
  document.querySelectorAll('[data-upload-group]').forEach(button => {
    button.addEventListener('click', () => {
      viralUploadGroup = button.dataset.uploadGroup;
      $('viralUploadInput').click();
    });
  });
  updateViralStats();
}

async function deleteMaterials(source, paths, label = '') {
  const message = paths.length === 1 ? `确定永久删除“${label}”吗？` : `确定永久删除已选的 ${paths.length} 条素材吗？`;
  if (!window.confirm(`${message}\n删除后无法恢复。`)) return;
  try {
    const data = await api('/api/files/delete', {
      method: 'POST',
      body: JSON.stringify({ source, libraryId: $('viralLibrarySelect').value || 'default', paths })
    });
    if (source === 'viral') {
      paths.forEach(item => viralSelection.delete(item));
      await loadViralLibrary(false);
    } else {
      paths.forEach(item => normalSelection.delete(item));
      await loadLibrary();
    }
    toast(`已删除 ${data.deleted} 条素材`);
  } catch (error) { toast(error.message); }
}

async function uploadViralFiles(files) {
  if (!files.length || !viralUploadGroup) return;
  const libraryId = $('viralLibrarySelect').value || 'default';
  let done = 0;
  for (const file of files) {
    toast(`正在上传 ${done + 1}/${files.length}：${file.name}`);
    const url = `/api/upload?source=viral&library=${encodeURIComponent(libraryId)}&group=${encodeURIComponent(viralUploadGroup)}&name=${encodeURIComponent(file.name)}`;
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `上传失败：${file.name}`);
    done++;
  }
  await loadViralLibrary(false);
  toast(`已上传 ${done} 条视频到${viralUploadGroup}`);
}

async function uploadNormalFiles(files) {
  if (!files.length || !normalUploadGroup) return;
  let done = 0;
  for (const file of files) {
    toast(`正在上传 ${done + 1}/${files.length}：${file.name}`);
    const url = `/api/upload?source=normal&group=${encodeURIComponent(normalUploadGroup)}&name=${encodeURIComponent(file.name)}`;
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `上传失败：${file.name}`);
    done++;
  }
  await loadLibrary();
  toast(`已上传 ${done} 条视频到${normalUploadGroup}`);
}

function formatBytes(value) {
  if (value < 1024 * 1024) return `${Math.max(1, Math.round(value / 1024))} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

async function loadOutputs(show = true) {
  try {
    const data = await api('/api/outputs');
    if (show) $('outputsPanel').classList.remove('hidden');
    $('outputsList').innerHTML = data.files.length ? data.files.map(file => `
      <div class="output-item"><div><b>${escapeHtml(file.name)}</b><small>${escapeHtml(file.folder || '')} · ${formatBytes(file.size)} · ${new Date(file.modified).toLocaleString()}</small></div><a href="${file.url}" download>下载 MP4</a></div>
    `).join('') : '<div class="empty">还没有生成成片</div>';
    $('downloadAllOutputs').disabled = !data.files.length;
    $('downloadAllOutputs').textContent = data.files.length ? `一键下载全部（${data.files.length}条）` : '一键下载全部 ZIP';
    if (show) $('outputsPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) { toast(error.message); }
}

function renderHistoryList() {
  const query = String($('historySearch')?.value || '').trim().toLowerCase();
  const tasks = historyTasks.filter(task => {
    const naming = task.naming || {};
    return !query || `${naming.product || ''} ${naming.owner || ''} ${task.libraryId || ''}`.toLowerCase().includes(query);
  });
  $('historyList').innerHTML = tasks.length ? tasks.map(task => {
    const naming = task.naming || {};
    const level = { basic: '基础', balanced: '均衡', high: '高差异' }[task.differenceLevel] || '均衡';
    const status = task.cancelled ? '已终止' : task.failed ? '部分失败' : '已完成';
    const source = task.source === 'viral' ? '一键爆款' : '批量成片';
    return `<article class="history-item ${task.cancelled ? 'cancelled' : ''}"><div><div class="history-title-row"><b>${escapeHtml(naming.product || '未分类产品')}</b><span class="history-status ${task.cancelled ? 'cancelled' : ''}">${status}</span></div><span>${escapeHtml(naming.owner || '未命名')} · ${source} · ${new Date(task.startedAt).toLocaleString()}</span></div><div class="history-metrics"><span>计划 <b>${task.total || 0}</b></span><span>成功 <b>${task.done || 0}</b></span><span>失败 <b>${task.failed || 0}</b></span><span>重复度 <b>${task.similarityAverage || 0}%</b></span><span>${level}</span><button class="history-copy" data-history-copy="${escapeHtml(task.id)}">复制任务</button><button class="history-open" data-history-open="${escapeHtml(task.id)}">打开本批成片</button></div></article>`;
  }).join('') : `<div class="empty">${query ? '没有匹配的历史任务' : '还没有历史任务，完成或终止一次生成后会自动记录'}</div>`;
}

async function loadHistory() {
  try {
    const data = await api('/api/history');
    const tasks = data.tasks || [];
    historyTasks = tasks;
    const outputs = tasks.reduce((sum, task) => sum + Number(task.done || 0), 0);
    const similarity = tasks.length ? Math.round(tasks.reduce((sum, task) => sum + Number(task.similarityAverage || 0), 0) / tasks.length) : 0;
    $('historyTaskCount').textContent = tasks.length;
    const navHistoryCount = $('navHistoryCount');
    if (navHistoryCount) navHistoryCount.textContent = tasks.length;
    $('historyOutputCount').textContent = outputs;
    $('historySimilarity').textContent = `${similarity}%`;
    renderHistoryList();
  } catch (error) { toast(error.message); }
}

function voiceDraftStorageKey() {
  return `${VOICE_DRAFT_KEY}-${activeWorkspaceId}`;
}

const voiceDraftFieldIds = [
  'voiceTranscript', 'voiceSubtitleText', 'syncVoiceSubtitle', 'voiceReferenceText', 'voiceReferenceStart',
  'voiceReferenceDuration', 'voiceAudioMode', 'voiceOriginalVolume', 'voiceSpeed', 'voiceOriginalSubtitleMode',
  'voiceOriginalCoverEnabled', 'voiceCoverY', 'voiceCoverHeight', 'voiceCoverWidth', 'voiceCoverColor',
  'voiceCoverOpacity', 'voiceSubtitleRemoveEngine', 'voiceSubtitleRemoveStrength', 'voiceRecognitionGlossary', 'voiceRecognitionCorrections', 'voiceSubtitlePosition', 'voiceSubtitleX', 'voiceSubtitleY',
  'voiceSubtitleFont', 'voiceSubtitleFontSize', 'voiceSubtitleColor', 'voiceSubtitleOutlineColor',
  'voiceSubtitleOutline', 'voiceSubtitleMaskEnabled', 'voiceSubtitleMaskColor', 'voiceSubtitleMaskOpacity',
  'voiceSubtitleMaskPadding', 'voiceBurnSubtitles'
];

function collectVoiceDraft() {
  const fields = {};
  voiceDraftFieldIds.forEach(id => {
    const control = $(id);
    if (!control) return;
    fields[id] = control.type === 'checkbox' ? control.checked : control.value;
  });
  return {
    version: 3,
    updatedAt: new Date().toISOString(),
    materialPath: selectedVoiceMaterial()?.path || '',
    fields,
    recognizedSegments: voiceRecognizedSegments,
    sceneSegments: voiceSceneSegments
  };
}

function saveVoiceDraft() {
  if (restoringVoiceDraft) return;
  try { localStorage.setItem(voiceDraftStorageKey(), JSON.stringify(collectVoiceDraft())); } catch {}
}

function scheduleVoiceDraftSave() {
  if (restoringVoiceDraft || !appInitialized) return;
  clearTimeout(voiceDraftSaveTimer);
  voiceDraftSaveTimer = setTimeout(saveVoiceDraft, 180);
  const hint = $('voiceStyleSavedHint');
  if (hint) hint.textContent = '已自动保存 · 切换栏目或刷新后仍会恢复';
}

function readVoiceDraft() {
  try { return JSON.parse(localStorage.getItem(voiceDraftStorageKey()) || 'null'); } catch { return null; }
}

function restoreVoiceDraft() {
  const draft = readVoiceDraft();
  if (!draft) return false;
  restoringVoiceDraft = true;
  try {
    Object.entries(draft.fields || {}).forEach(([id, value]) => {
      const control = $(id);
      if (!control || value === undefined) return;
      if (control.type === 'checkbox') control.checked = Boolean(value);
      else if ([...control.options || []].length && ![...control.options].some(option => option.value === String(value))) return;
      else control.value = value;
    });
    voiceRecognizedSegments = Array.isArray(draft.recognizedSegments) ? draft.recognizedSegments : [];
    voiceSceneSegments = Array.isArray(draft.sceneSegments) ? draft.sceneSegments : voiceRecognizedSegments.map(item => ({ ...item }));
    if (draft.materialPath) {
      const index = voiceMaterialsCache.findIndex(item => item.path === draft.materialPath);
      if (index >= 0) $('voiceMaterialSelect').value = String(index);
    }
    updateVoiceSourcePreview();
    updateVoiceTextStats();
    updateVoiceAudioMode();
    updateVoiceCoverPreview();
    renderVoiceSegments(voiceSceneSegments, false);
    return true;
  } finally { restoringVoiceDraft = false; }
}

function splitVoiceScript(text) {
  const source = String(text || '').trim();
  if (!source) return [];
  let parts = source.split(/\n+/u).map(item => item.trim()).filter(Boolean);
  if (parts.length <= 1) parts = source.match(/[^。！？!?；;，,]+[。！？!?；;，,]?/gu)?.map(item => item.trim()).filter(Boolean) || [source];
  if (parts.length === 1 && parts[0].length > 24) {
    const value = parts[0];
    parts = [];
    for (let index = 0; index < value.length; index += 18) parts.push(value.slice(index, index + 18));
  }
  return parts;
}

function remapVoiceScenesFromText() {
  const parts = splitVoiceScript($('voiceTranscript').value);
  if (!parts.length) {
    voiceSceneSegments = [];
    renderVoiceSegments([], false);
    return;
  }
  const sourceDuration = Math.max(1, Number($('voiceSourcePreview')?.duration) || 0, ...voiceRecognizedSegments.map(item => Number(item.end) || 0), ...voiceSceneSegments.map(item => Number(item.end) || 0));
  const weights = parts.map(item => Math.max(1, item.replace(/\s+/g, '').length));
  const totalWeight = weights.reduce((sum, value) => sum + value, 0);
  let cursor = 0;
  voiceSceneSegments = parts.map((text, index) => {
    const start = cursor;
    cursor = index === parts.length - 1 ? sourceDuration : cursor + sourceDuration * weights[index] / totalWeight;
    return { start: Number(start.toFixed(2)), end: Number(cursor.toFixed(2)), text };
  });
  $('voiceTranscript').value = voiceSceneSegments.map(item => item.text).join('\n');
  syncVoiceSubtitle(true);
  updateVoiceTextStats();
  renderVoiceSegments(voiceSceneSegments, false);
  scheduleVoiceDraftSave();
}

function subtitleSegmentsForRender() {
  const parts = splitVoiceScript($('voiceSubtitleText').value);
  if (!parts.length) return [];
  if (parts.length === voiceSceneSegments.length) return voiceSceneSegments.map((item, index) => ({ start: item.start, end: item.end, text: parts[index] }));
  const duration = Math.max(1, Number($('voiceSourcePreview')?.duration) || 0, ...voiceSceneSegments.map(item => Number(item.end) || 0));
  const weights = parts.map(item => Math.max(1, item.replace(/\s+/g, '').length));
  const total = weights.reduce((sum, value) => sum + value, 0);
  let cursor = 0;
  return parts.map((text, index) => {
    const start = cursor;
    cursor = index === parts.length - 1 ? duration : cursor + duration * weights[index] / total;
    return { start, end: cursor, text };
  });
}

function formatVoiceTime(seconds) {
  const value = Math.max(0, Number(seconds) || 0);
  return `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, '0')}`;
}

async function loadVoiceCapabilities() {
  try {
    const data = await api('/api/voice/capabilities');
    voiceCapabilitiesCache = data;
    $('voiceEngineBadge').textContent = `${data.asrLabel} · ${data.cloneLabel} · ${data.subtitleRemovalLabel || ''}`;
    $('voiceEngineBadge').classList.toggle('demo', !data.asrReady);
    $('voiceCapabilityNote').textContent = data.note;
    $('recognizeVoice').disabled = !data.asrReady;
    $('recognizeVoice').title = data.asrReady ? '按短时间段逐句识别所选视频中的真实口播' : '未安装 Whisper，请粘贴或导入文案';
    $('voiceCloneNote').textContent = data.cloneReady
      ? '克隆引擎已就绪。首次生成会下载本地模型，后续不重复下载。'
      : '当前电脑未准备好本地克隆引擎，可先使用“保留原声”成片。';
    const removalEngine = $('voiceSubtitleRemoveEngine');
    const sttnOption = [...removalEngine.options].find(option => option.value === 'sttn');
    if (sttnOption) {
      sttnOption.disabled = !data.subtitleSttnReady || !data.sttnRecommended;
      sttnOption.textContent = !data.subtitleSttnReady
        ? 'STTN 精细时序 · 组件未安装'
        : !data.sttnRecommended
          ? 'STTN 精细时序 · 当前内存不足'
          : 'STTN 精细时序 · 高配电脑';
    }
    if (removalEngine.value === 'sttn' && sttnOption?.disabled) removalEngine.value = 'fast';
    updateVoiceCoverPreview();
    updateVoiceAudioMode();
  } catch (error) { $('voiceCapabilityNote').textContent = error.message; }
}

async function loadVoiceMaterials() {
  try {
    const data = await api('/api/voice/materials');
    const previousPath = selectedVoiceMaterial()?.path || readVoiceDraft()?.materialPath || '';
    voiceMaterialsCache = data.files || [];
    $('voiceMaterialSelect').innerHTML = voiceMaterialsCache.length
      ? `<option value="">选择一条要处理的视频…</option>${voiceMaterialsCache.map((item, index) => `<option value="${index}">${item.isDemo ? '【测试素材】' : ''}${escapeHtml(item.group)} · ${escapeHtml(item.name)}</option>`).join('')}`
      : '<option value="">当前产品还没有视频素材</option>';
    const previousIndex = voiceMaterialsCache.findIndex(item => item.path === previousPath);
    if (previousIndex >= 0) {
      $('voiceMaterialSelect').value = String(previousIndex);
      updateVoiceSourcePreview();
    }
    $('voiceMaterialSummary').textContent = voiceMaterialsCache.length
      ? `已读取 ${voiceMaterialsCache.length} 条素材，请选择其中一条。`
      : '请先回到“素材重组”，向当前产品工作区放入视频。';
  } catch (error) { toast(error.message); }
}

function selectedVoiceMaterial() {
  if ($('voiceMaterialSelect').value === '') return null;
  const index = Number($('voiceMaterialSelect').value);
  return Number.isInteger(index) && voiceMaterialsCache[index] ? voiceMaterialsCache[index] : null;
}

function updateVoiceSourcePreview() {
  const material = selectedVoiceMaterial();
  const wrap = $('voiceSourcePreviewWrap');
  const player = $('voiceSourcePreview');
  if (!material) {
    player.pause();
    player.removeAttribute('src');
    player.load();
    wrap.classList.add('hidden');
    $('voiceMaterialSummary').textContent = '选择后可识别口播或直接粘贴文案。';
    return;
  }
  player.src = material.previewUrl;
  wrap.classList.remove('hidden');
  wrap.classList.toggle('demo-warning', Boolean(material.isDemo));
  $('voiceSourceWarning').textContent = material.isDemo
    ? '这是测试彩条素材，只用于验证流程。正式生成请重新选择你自己的产品视频。'
    : '源片预览：请确认画面和产品正确，再识别口播或生成成片。';
  $('voiceMaterialSummary').textContent = `${material.group} · ${material.name}${material.isDemo ? ' · 测试素材，不建议正式生成' : ''}`;
  scheduleVoiceDraftSave();
}

function updateVoiceAudioMode() {
  const mode = $('voiceAudioMode').value;
  const clone = mode === 'clone';
  $('voiceCloneSettings').classList.toggle('hidden', !clone);
  $('voiceOriginalVolumeField').classList.toggle('hidden', mode !== 'mix');
  $('voiceSpeedField').classList.toggle('hidden', mode === 'keep');
  $('previewVoiceAudio').classList.toggle('hidden', mode === 'keep');
  $('previewVoiceAudio').disabled = clone && !voiceCapabilitiesCache?.cloneReady;
  $('previewVoiceAudio').textContent = clone ? '先试听克隆原声' : '先试听系统配音';
  if (clone && !voiceCapabilitiesCache?.cloneReady) $('voiceRenderStatus').textContent = '原声克隆环境尚未就绪，可切换为“保留原声”。';
  else if (clone) $('voiceRenderStatus').textContent = '将删除原视频音轨，只保留新克隆口播和新字幕，不会与旧声音叠加。';
  else if (mode === 'keep') $('voiceRenderStatus').textContent = '保留原片声音，只覆盖旧字幕并压入新字幕，画音质量最稳定。';
}

function updateVoiceCoverPreview() {
  const coverEnabled = $('voiceOriginalCoverEnabled').checked;
  const mode = $('voiceOriginalSubtitleMode').value;
  const presets = { middle: [59, 12, 84], bottom: [82, 13, 92] };
  if (presets[mode]) {
    [$('voiceCoverY').value, $('voiceCoverHeight').value, $('voiceCoverWidth').value] = presets[mode].map(String);
  }
  const y = Number($('voiceCoverY').value);
  const height = Number($('voiceCoverHeight').value);
  const width = Number($('voiceCoverWidth').value);
  $('voiceCoverYValue').textContent = `${y}%`;
  $('voiceCoverHeightValue').textContent = `${height}%`;
  $('voiceCoverWidthValue').textContent = `${width}%`;
  const coverOpacity = Number($('voiceCoverOpacity').value);
  $('voiceCoverOpacityValue').textContent = `${coverOpacity}%`;
  $('voiceOriginalSubtitleMode').disabled = !coverEnabled;
  $('voiceCoverControls').classList.toggle('hidden', !coverEnabled || !['custom', 'remove'].includes(mode));
  $('voiceRemoveControls').classList.toggle('hidden', !coverEnabled || mode !== 'remove');
  const cover = $('voiceCoverPreview');
  cover.classList.toggle('hidden', !coverEnabled);
  cover.style.left = `${(100 - width) / 2}%`;
  cover.style.top = `${y}%`;
  cover.style.width = `${width}%`;
  cover.style.height = `${height}%`;
  const coverHex = $('voiceCoverColor').value.replace('#', '');
  const coverRgb = [0, 2, 4].map(index => parseInt(coverHex.slice(index, index + 2), 16));
  const removing = mode === 'remove';
  cover.style.background = removing ? 'rgba(232,168,73,.08)' : `rgba(${coverRgb[0]},${coverRgb[1]},${coverRgb[2]},${coverOpacity / 100})`;
  cover.style.backdropFilter = 'none';
  cover.style.webkitBackdropFilter = 'none';
  cover.querySelector('span').textContent = removing ? 'OCR 字幕检测范围 · 只处理识别到的文字' : '原字幕遮盖区';
  ['voiceCoverColor', 'voiceCoverOpacity'].forEach(id => $(id).closest('label').classList.toggle('hidden', removing));
  const removeEngine = $('voiceSubtitleRemoveEngine')?.value || 'fast';
  $('voiceCoverResultNote').textContent = coverEnabled
    ? removing
      ? removeEngine === 'sttn'
        ? 'STTN 精细时序已开启：适合复杂运动，但耗时和内存占用很高。请先看 1 秒预览。'
        : '极速字幕消除已开启：只处理识别到的字形并跟踪前后帧，不再生成大块遮盖。请先看 1 秒预览。'
      : '原字幕色块遮盖已开启：成片会按左侧预览的颜色、透明度和范围覆盖旧字，再叠加新字幕。'
    : '原字幕遮盖已关闭：最终成片不会绘制遮盖块；若开启新字幕蒙版，只会显示在新字幕文字周围。';
  const subtitle = $('voiceSubtitlePreview');
  const position = $('voiceSubtitlePosition').value;
  let subtitleX = Number($('voiceSubtitleX').value) || 50;
  let subtitleY = Number($('voiceSubtitleY').value) || 66;
  if (position === 'bottom') { subtitleX = 50; subtitleY = 88; }
  if (position === 'middle') { subtitleX = 50; subtitleY = Math.min(94, y + height / 2); }
  if (position === 'top') { subtitleX = 50; subtitleY = 12; }
  $('voiceSubtitleX').value = String(subtitleX);
  $('voiceSubtitleY').value = String(subtitleY);
  $('voiceSubtitleXValue').textContent = `${Math.round(subtitleX)}%`;
  $('voiceSubtitleYValue').textContent = `${Math.round(subtitleY)}%`;
  subtitle.className = 'voice-subtitle-preview';
  subtitle.style.left = `${subtitleX}%`;
  subtitle.style.top = `${subtitleY}%`;
  subtitle.style.bottom = 'auto';
  subtitle.style.transform = 'translate(-50%, -50%)';
  subtitle.style.fontFamily = `'${$('voiceSubtitleFont').value}', sans-serif`;
  subtitle.style.fontSize = `${Math.max(12, Number($('voiceSubtitleFontSize').value) * 0.48)}px`;
  subtitle.style.color = $('voiceSubtitleColor').value;
  const outlineColor = $('voiceSubtitleOutlineColor').value;
  const outline = Math.max(0, Number($('voiceSubtitleOutline').value) || 0);
  subtitle.style.webkitTextStroke = `${Math.min(3, outline * 0.55)}px ${outlineColor}`;
  subtitle.style.textShadow = outline ? `0 1px 2px ${outlineColor}, 0 0 ${Math.max(1, outline)}px ${outlineColor}` : 'none';
  const maskEnabled = $('voiceSubtitleMaskEnabled').checked;
  const maskOpacity = Number($('voiceSubtitleMaskOpacity').value) || 0;
  const maskHex = $('voiceSubtitleMaskColor').value.replace('#', '');
  const rgb = [0, 2, 4].map(index => parseInt(maskHex.slice(index, index + 2), 16));
  subtitle.style.background = maskEnabled ? `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${maskOpacity / 100})` : 'transparent';
  subtitle.style.padding = maskEnabled ? `${Math.max(2, Number($('voiceSubtitleMaskPadding').value) || 8) * 0.55}px 10px` : '4px 8px';
  updateVoicePreviewSubtitleAtTime();
  $('voiceSubtitleMaskControls').classList.toggle('hidden', !maskEnabled);
  $('voiceSubtitleMaskOpacityValue').textContent = `${maskOpacity}%`;
  $('voiceSubtitleMaskPaddingValue').textContent = $('voiceSubtitleMaskPadding').value;
  scheduleVoiceDraftSave();
}

function updateVoicePreviewSubtitleAtTime() {
  const subtitle = $('voiceSubtitlePreview');
  const currentTime = Number($('voiceSourcePreview')?.currentTime) || 0;
  const current = voiceSceneSegments.find(item => currentTime >= Number(item.start || 0) && currentTime < Number(item.end || 0))
    || voiceSceneSegments.find(item => String(item.text || '').trim());
  subtitle.textContent = current?.text || splitVoiceScript($('voiceSubtitleText').value)[0] || '拖动我设置新字幕位置';
}

function renderVoiceSegments(segments, demo) {
  voiceSceneSegments = Array.isArray(segments) ? segments.map(item => ({ ...item })) : [];
  $('voiceSegments').innerHTML = voiceSceneSegments.length ? voiceSceneSegments.map((item, index) => `<div class="voice-segment ${demo || item.demo ? 'demo' : ''}"><span>第${index + 1}幕<br>${formatVoiceTime(item.start)}–${formatVoiceTime(item.end)}</span><textarea data-voice-scene="${index}" aria-label="第${index + 1}幕字幕">${escapeHtml(item.text)}</textarea><button type="button" data-seek-voice-scene="${index}">播放</button></div>`).join('') : '<div class="empty">未识别到口播，可以直接手动输入文案。</div>';
}

function renderVoiceVariants(variants, note = '') {
  voiceRewriteVariantsCache = Array.isArray(variants) ? variants : [];
  $('voiceVariants').innerHTML = `${voiceRewriteVariantsCache.map((item, variantIndex) => {
    const segments = Array.isArray(item.segments) && item.segments.length
      ? item.segments
      : splitVoiceScript(item.text).map((text, index) => ({ index, text }));
    const preview = segments.map(segment => String(segment.text || '').trim()).filter(Boolean).join(' ');
    return `<div class="voice-variant" data-voice-variant-card="${item.id}"><div class="voice-variant-head"><div><b>版本 ${variantIndex + 1}</b><span>语义整理后 ${segments.length} 幕</span></div><div class="voice-variant-actions"><button type="button" class="voice-secondary" data-toggle-voice-variant="${item.id}">查看分幕</button><button type="button" data-use-voice-variant="${item.id}">使用版本</button></div></div><p class="voice-variant-preview">${escapeHtml(preview)}</p><div class="voice-variant-scenes">${segments.map((segment, index) => {
      const source = voiceSceneSegments[index] || segment;
      return `<div><span>第${index + 1}幕<br>${formatVoiceTime(source.start)}–${formatVoiceTime(source.end)}</span><p>${escapeHtml(segment.text)}</p></div>`;
    }).join('')}</div></div>`;
  }).join('')}${note ? `<small class="voice-help">${escapeHtml(note)}</small>` : ''}`;
}

function cleanImportedVoiceText(content, name = '') {
  const text = String(content || '').replace(/^\uFEFF/, '');
  if (!/\.srt$/i.test(name)) return text.trim();
  return text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !/^\d+$/.test(line) && !/^\d{2}:\d{2}:\d{2}[,.]\d{3}\s+-->/.test(line))
    .join('\n')
    .trim();
}

function updateVoiceTextStats() {
  const text = $('voiceTranscript').value.trim();
  const count = text.replace(/\s+/g, '').length;
  const speed = Number($('voiceSpeed')?.value) || 1;
  const seconds = count ? Math.max(1, Math.round(count / (4.2 * speed))) : 0;
  $('voiceTextStats').innerHTML = `<span>${count} 字</span><span>预计口播 ${seconds} 秒</span>`;
}

function syncVoiceSubtitle(force = false) {
  if (force || $('syncVoiceSubtitle').checked) $('voiceSubtitleText').value = $('voiceTranscript').value;
}

async function loadVoiceOutputs() {
  try {
    const data = await api('/api/voice/outputs');
    const groups = new Map();
    for (const file of data.files || []) {
      const key = file.path.replace(/[\\/][^\\/]+$/, '');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(file);
    }
    const completedGroups = [...groups.entries()].filter(([, files]) => files.some(file => file.name.endsWith('.mp4')));
    $('voiceOutputs').innerHTML = completedGroups.length ? completedGroups.slice(0, 8).map(([key, files]) => {
      const video = files.find(file => file.name.endsWith('.mp4'));
      const voice = files.find(file => file.name.endsWith('.wav'));
      const subtitle = files.find(file => file.name.endsWith('.srt'));
      const time = files[0]?.modified ? new Date(files[0].modified).toLocaleString() : '';
      return `<div class="voice-output"><div class="voice-output-head"><div><b>新口播字幕成片</b><small>${escapeHtml(time)} · ${escapeHtml(key.split(/[\\/]/).pop())}</small></div>${video ? '<span class="voice-ready">已生成</span>' : ''}</div>${video ? `<button type="button" class="voice-load-preview" data-load-voice-preview="${escapeHtml(video.previewUrl)}">▶ 加载本条成片预览</button><div class="voice-output-actions"><a class="primary" href="${video.url}" download>下载成片 MP4</a><button type="button" data-open-voice-output="${escapeHtml(video.relative)}">打开成片文件夹</button></div>` : ''}<div class="voice-output-assets">${voice ? `<a href="${voice.url}" download>下载配音</a>` : ''}${subtitle ? `<a href="${subtitle.url}" download>下载字幕 SRT</a>` : ''}</div></div>`;
    }).join('') : '<div class="empty">还没有口播输出</div>';
  } catch (error) { toast(error.message); }
}

async function loadVoiceLab() {
  const workspaceChanged = loadedVoiceWorkspaceId !== activeWorkspaceId;
  await Promise.all([loadVoiceCapabilities(), loadVoiceMaterials(), loadVoiceOutputs()]);
  const restored = restoreVoiceDraft();
  if (!restored && workspaceChanged) {
    voiceRecognizedSegments = [];
    voiceSceneSegments = [];
    $('voiceMaterialSelect').value = '';
    ['voiceTranscript', 'voiceSubtitleText', 'voiceReferenceText'].forEach(id => { $(id).value = ''; });
    renderVoiceSegments([], false);
    updateVoiceSourcePreview();
    updateVoiceTextStats();
  }
  loadedVoiceWorkspaceId = activeWorkspaceId;
}

async function pollCacheStatus() {
  try {
    const status = await api('/api/cache/status');
    if (status.workspaceId && status.workspaceId !== activeWorkspaceId) {
      $('cacheProgress').classList.add('hidden');
      return;
    }
    const percent = status.total ? Math.round((status.done + status.failed) / status.total * 100) : 0;
    $('cacheProgress').classList.toggle('hidden', !status.running && !status.total);
    $('cacheProgressText').textContent = status.running
      ? `正在优化：${status.current || '准备中'} · 完成 ${status.done}/${status.total}`
      : status.total ? `优化完成：成功 ${status.done}，复用 ${status.skipped}，失败 ${status.failed}` : '尚未优化素材';
    $('cacheProgressPercent').textContent = `${percent}%`;
    $('cacheProgressBar').style.width = `${percent}%`;
    $('optimizeLibrary').disabled = status.running;
    if (status.running && !cacheTimer) cacheTimer = setInterval(pollCacheStatus, 1200);
    if (!status.running && cacheTimer) { clearInterval(cacheTimer); cacheTimer = null; }
  } catch (error) { if (cacheTimer) { clearInterval(cacheTimer); cacheTimer = null; } }
}

function formatEta(seconds) {
  const value = Math.max(0, Math.round(Number(seconds) || 0));
  if (value < 60) return `${value}秒`;
  const minutes = Math.floor(value / 60);
  return value >= 3600 ? `${Math.floor(value / 3600)}小时${Math.floor(value % 3600 / 60)}分` : `${minutes}分钟`;
}

function renderTaskQueue(status) {
  const pending = Array.isArray(status.pendingTasks) ? status.pendingTasks : [];
  const active = status.running ? { id: status.taskId, name: status.taskName || '当前任务', total: status.total, done: status.done, etaSeconds: status.etaSeconds } : null;
  $('taskQueueSummary').textContent = active
    ? `正在执行 1 项，等待 ${pending.length} 项 · 当前预计剩余 ${formatEta(active.etaSeconds)}`
    : pending.length ? `等待执行 ${pending.length} 项` : '当前没有运行或排队任务';
  $('taskQueueList').innerHTML = `${active ? `<div class="queue-task active"><b>进行中</b><span>${escapeHtml(active.name)} · ${active.done}/${active.total} · 约${formatEta(active.etaSeconds)}</span></div>` : ''}${pending.map(task => `<div class="queue-task"><b>等待${task.position}</b><span>${escapeHtml(task.name)} · ${task.total}条 · 约${formatEta(task.estimatedSeconds)}</span><button data-queue-delete="${escapeHtml(task.id)}">删除</button></div>`).join('')}`;
  $('taskQueuePanel').classList.toggle('queue-idle', !active && !pending.length);
}

function updateViralStats() {
  const groups = viralLibrary?.groups || [];
  const total = groups.reduce((sum, group) => sum + group.files.length, 0);
  const activePaths = viralActivePaths();
  const selectedCounts = groups.map(group => viralMode === 'folder'
    ? (viralEnabledGroups.has(group.name) ? group.files.length : 0)
    : group.files.filter(file => viralSelection.has(file.path)).length).filter(Boolean);
  const combinations = selectedCounts.length ? selectedCounts.reduce((value, count) => value * count, 1) : 0;
  $('viralClipStat').textContent = total;
  $('selectedClipStat').textContent = activePaths.length;
  $('viralComboStat').textContent = combinations > 9999 ? '9999+' : combinations;
  $('selectAllViral').textContent = total && viralSelection.size === total ? '取消全选' : '全部选择';
  $('deleteSelectedViral').disabled = !viralSelection.size;
}

function normalActivePaths() {
  const groups = library?.groups || [];
  return normalMode === 'folder'
    ? groups.filter(group => normalEnabledGroups.has(group.name)).flatMap(group => group.files.map(file => file.path))
    : [...normalSelection];
}

function viralActivePaths() {
  const groups = viralLibrary?.groups || [];
  return viralMode === 'folder'
    ? groups.filter(group => viralEnabledGroups.has(group.name)).flatMap(group => group.files.map(file => file.path))
    : [...viralSelection];
}

function setNormalMode(mode) {
  normalMode = mode;
  $('normalModeFolder').classList.toggle('active', mode === 'folder');
  $('normalModeFine').classList.toggle('active', mode === 'fine');
  document.querySelectorAll('.fine-only:not(.viral-fine-only)').forEach(item => item.classList.toggle('hidden', mode !== 'fine'));
  renderNormalLibrary();
}

function setViralMode(mode) {
  viralMode = mode;
  $('viralModeFolder').classList.toggle('active', mode === 'folder');
  $('viralModeFine').classList.toggle('active', mode === 'fine');
  document.querySelectorAll('.viral-fine-only').forEach(item => item.classList.toggle('hidden', mode !== 'fine'));
  renderViralLibrary();
}

function outputSettings(prefix = '') {
  const sizeId = prefix ? `${prefix}Size` : 'size';
  const fpsId = prefix ? `${prefix}Fps` : 'fps';
  const transitionId = prefix ? `${prefix}Transition` : 'transition';
  const transitionDurationId = prefix ? `${prefix}TransitionDuration` : 'transitionDuration';
  const resourceModeId = prefix ? `${prefix}ResourceMode` : 'resourceMode';
  const [width, height] = $(sizeId).value.split('x').map(Number);
  return { width, height, fps: Number($(fpsId).value), transition: $(transitionId).value, transitionDuration: Number($(transitionDurationId).value), resourceMode: $(resourceModeId).value, crf: 20 };
}

function showPlan(jobs, viral = false, meta = {}) {
  const normalizedJobs = jobs.map((job, index) => ({ ...job, index: index + 1, clips: job.clips.map(clip => ({ ...clip })) }));
  if (viral) viralPlanState = { jobs: normalizedJobs, meta: { ...meta } };
  else normalPlanState = { jobs: normalizedJobs, meta: { ...meta } };
  planPages[viral ? 'viral' : 'normal'] = 0;
  renderPlanEditor(viral);
}

function planLibrary(viral) {
  return viral ? viralLibrary : library;
}

function activePlanPaths(viral) {
  return new Set(viral ? viralActivePaths() : normalActivePaths());
}

function renderPlanEditor(viral = false) {
  const state = viral ? viralPlanState : normalPlanState;
  if (!state) return;
  const planId = viral ? 'viralPlan' : 'plan';
  const summaryId = viral ? 'viralPlanSummary' : 'planSummary';
  const activePaths = activePlanPaths(viral);
  const groups = planLibrary(viral)?.groups || [];
  const filesByGroup = new Map(groups.map(group => [group.name, group.files.filter(file => activePaths.has(file.path))]));
  const pageKey = viral ? 'viral' : 'normal';
  const pageCount = Math.max(1, Math.ceil(state.jobs.length / PLAN_PAGE_SIZE));
  planPages[pageKey] = Math.min(Math.max(0, planPages[pageKey] || 0), pageCount - 1);
  const page = planPages[pageKey];
  const pageStart = page * PLAN_PAGE_SIZE;
  const visibleJobs = state.jobs.slice(pageStart, pageStart + PLAN_PAGE_SIZE);
  $(summaryId).textContent = `共 ${state.jobs.length} 个组合 · 当前显示 ${pageStart + 1}–${Math.min(pageStart + PLAN_PAGE_SIZE, state.jobs.length)} · 历史对比 ${state.meta.historyCompared || 0} 条`;
  $(planId).classList.remove('hidden');
  $(planId).innerHTML = `<div class="plan-pagination"><button data-plan-page="prev" ${page === 0 ? 'disabled' : ''}>上一页</button><span>第 ${page + 1} / ${pageCount} 页</span><button data-plan-page="next" ${page >= pageCount - 1 ? 'disabled' : ''}>下一页</button></div>${visibleJobs.map((job, localJobIndex) => {
    const jobIndex = pageStart + localJobIndex;
    return `<div class="job editable-job"><div class="job-label"><b>成片 ${String(jobIndex + 1).padStart(2, '0')}</b><small class="similarity ${job.similarity > (state.meta.threshold || 65) ? 'high' : ''}">${job.manual ? '已手动调整' : `${job.similarity || 0}%重复`}</small><button data-plan-delete="${jobIndex}">删除组合</button></div><div class="clips editable-clips">${job.clips.map((clip, clipIndex) => {
    const candidates = filesByGroup.get(clip.group) || [];
    return `${clipIndex ? '<span class="clip-separator">→</span>' : ''}<label class="clip-editor"><small>${escapeHtml(clip.group || `模块${clipIndex + 1}`)}</small><select data-plan-replace="${jobIndex}:${clipIndex}">${candidates.map(file => `<option value="${escapeHtml(file.path)}" ${file.path === clip.path ? 'selected' : ''}>${escapeHtml(file.name)}</option>`).join('')}</select></label>`;
  }).join('')}</div></div>`;
  }).join('')}<div class="plan-pagination bottom"><button data-plan-page="prev" ${page === 0 ? 'disabled' : ''}>上一页</button><span>每页 ${PLAN_PAGE_SIZE} 个，避免页面卡顿</span><button data-plan-page="next" ${page >= pageCount - 1 ? 'disabled' : ''}>下一页</button></div><div class="plan-editor-actions"><button id="${viral ? 'addViralPlanJob' : 'addNormalPlanJob'}">＋ 增加一个新组合</button><small>调整后的组合会原样进入任务，不会再次随机。</small></div>`;
  $(planId).querySelectorAll('[data-plan-page]').forEach(button => button.onclick = () => {
    if (button.dataset.planPage === 'prev') planPages[pageKey] = Math.max(0, page - 1);
    else planPages[pageKey] = Math.min(pageCount - 1, page + 1);
    renderPlanEditor(viral);
    $(planId).scrollIntoView({ block: 'start' });
  });
  $(planId).querySelectorAll('[data-plan-delete]').forEach(button => button.onclick = () => {
    if (state.jobs.length <= 1) return toast('至少保留一个组合');
    state.jobs.splice(Number(button.dataset.planDelete), 1);
    state.jobs.forEach((job, index) => { job.index = index + 1; });
    renderPlanEditor(viral);
  });
  $(planId).querySelectorAll('[data-plan-replace]').forEach(select => select.onchange = () => {
    const [jobIndex, clipIndex] = select.dataset.planReplace.split(':').map(Number);
    const current = state.jobs[jobIndex]?.clips[clipIndex];
    const replacement = (filesByGroup.get(current.group) || []).find(file => file.path === select.value);
    if (!replacement) return toast('没有找到这条替换素材，请刷新素材库');
    state.jobs[jobIndex].clips[clipIndex] = { ...replacement, group: current.group };
    state.jobs[jobIndex].manual = true;
    renderPlanEditor(viral);
  });
  $(`${viral ? 'addViralPlanJob' : 'addNormalPlanJob'}`).onclick = () => addPlanCombination(viral);
}

async function addPlanCombination(viral = false) {
  const state = viral ? viralPlanState : normalPlanState;
  if (!state || state.jobs.length >= 200) return toast('单次最多保留200个组合');
  const button = $(viral ? 'addViralPlanJob' : 'addNormalPlanJob');
  button.disabled = true;
  try {
    const payload = viral ? viralPayload(false, false) : normalPayload(false, false);
    payload.count = Math.min(200, state.jobs.length + 12);
    const data = await api('/api/plan', { method: 'POST', body: JSON.stringify(payload) });
    const existing = new Set(state.jobs.map(job => job.clips.map(clip => clip.path).join('|')));
    const candidate = data.jobs.find(job => !existing.has(job.clips.map(clip => clip.path).join('|')));
    if (!candidate) return toast('当前素材暂时没有新的组合，请增加素材或调整规则');
    state.jobs.push({ ...candidate, index: state.jobs.length + 1, clips: candidate.clips.map(clip => ({ ...clip })) });
    renderPlanEditor(viral);
  } catch (error) { toast(error.message); }
}

function generationOptions(viral = false) {
  return {
    differenceLevel: $(viral ? 'viralDifferenceLevel' : 'differenceLevel').value,
    maxUsagePerClip: Number($(viral ? 'viralMaxUsagePerClip' : 'maxUsagePerClip').value) || 0,
    randomizeGroupOrder: viral ? false : $('groupOrderMode').value === 'random'
  };
}

function serializedPlanJobs(state) {
  return state?.jobs?.length ? state.jobs.map(job => ({ clips: job.clips.map(clip => ({ path: clip.path })) })) : undefined;
}

function viralPayload(requireNaming = false, includePlan = true) {
  const selectedPaths = viralActivePaths();
  if (!selectedPaths.length) throw new Error(viralMode === 'folder' ? '请至少启用一个有素材的文件夹' : '请至少选择一条爆款素材');
  const payload = {
    source: 'viral',
    libraryId: $('viralLibrarySelect').value || 'default',
    selectedPaths,
    count: $('viralCount').value,
    settings: { ...outputSettings('viral'), naming: viralNamingSettings(requireNaming) },
    options: generationOptions(true)
  };
  if (includePlan) payload.jobs = serializedPlanJobs(viralPlanState);
  return payload;
}

function normalPayload(requireNaming = false, includePlan = true) {
  const selectedPaths = normalActivePaths();
  if (!selectedPaths.length) throw new Error(normalMode === 'folder' ? '请至少启用一个有素材的文件夹' : '请先勾选本次要使用的素材');
  const payload = {
    selectedPaths,
    count: $('count').value,
    settings: { ...outputSettings(''), naming: normalNamingSettings(requireNaming) },
    options: generationOptions(false)
  };
  if (includePlan) payload.jobs = serializedPlanJobs(normalPlanState);
  return payload;
}

function readNaming(ownerId, productId, requireComplete = false) {
  const naming = { owner: $(ownerId).value.trim(), product: $(productId).value.trim() };
  if (requireComplete && (!naming.owner || !naming.product)) throw new Error('请填写个人标识和产品名称后再生成');
  return naming;
}

function normalNamingSettings(requireComplete = false) {
  return readNaming('normalOwner', 'normalProduct', requireComplete);
}

function viralNamingSettings(requireComplete = false) {
  return readNaming('viralOwner', 'viralProduct', requireComplete);
}

function formattedDate() {
  const now = new Date();
  return `${String(now.getMonth() + 1).padStart(2, '0')}.${String(now.getDate()).padStart(2, '0')}`;
}

function updateNormalNamePreview() {
  const naming = normalNamingSettings(false);
  $('normalNamePreview').textContent = `示例：${formattedDate()}-${naming.owner || '个人标识'}-${naming.product || '产品'}-裂变-001.mp4；再次生成会自动接续 002、003，不再出现 001-2。`;
}

function updateViralNamePreview() {
  const naming = viralNamingSettings(false);
  $('viralNamePreview').textContent = `示例：${formattedDate()}-${naming.owner || '个人标识'}-${naming.product || '产品'}-裂变-001.mp4；再次生成会自动接续 002、003。`;
}

async function startRender(payload, view) {
  const viral = view === 'viral';
  const preflight = await api('/api/preflight', { method: 'POST', body: JSON.stringify(payload) });
  const preflightBox = $(viral ? 'viralPreflightResult' : 'preflightResult');
  preflightBox.className = `preflight-result ${preflight.ok ? 'ok' : 'error'}`;
  preflightBox.textContent = preflight.ok
    ? `检查通过：${preflight.usableGroups} 个分组、${preflight.clips} 条素材${preflight.warnings.length ? `；${preflight.warnings.join('；')}` : ''}`
    : preflight.blockers.join('；');
  if (!preflight.ok) throw new Error(preflight.blockers.join('；'));
  const data = await api('/api/render', { method: 'POST', body: JSON.stringify(payload) });
  if (viral) viralPlanState = null;
  else normalPlanState = null;
  if (!data.queued) {
    activeRenderView = view;
    dockDismissed = false;
    dockMinimized = false;
    $('taskDock').classList.remove('minimized');
    $('taskDockChip').classList.add('hidden');
    $('taskDock').classList.remove('hidden');
  }
  $('progress').classList.add('hidden');
  $('viralProgress').classList.add('hidden');
  $(viral ? 'viralPlan' : 'plan').classList.add('hidden');
  $(viral ? 'renderViral' : 'render').disabled = false;
  toast(data.queued ? `已加入等待队列：第 ${data.position} 位 · ${data.total} 条` : `任务已开始：${data.total} 条，预计平均重复度 ${data.meta?.averageSimilarity || 0}%`);
  clearInterval(statusTimer);
  statusTimer = setInterval(pollStatus, 1000);
  pollStatus();
}

$('navComposer').onclick = () => switchView('composer');
$('navViral').onclick = () => switchView('viral');
$('navVoice').onclick = () => switchView('voice');
$('navHistory').onclick = () => switchView('history');
$('navBenchmark').onclick = () => openWorkspaceModule('http://127.0.0.1:3260/?v=12.3.0');
$('navReview').onclick = () => openWorkspaceModule('http://127.0.0.1:3260/content-review-lite.html');
if ($('topNavBenchmark')) $('topNavBenchmark').onclick = () => $('navBenchmark').click();
if ($('topNavReview')) $('topNavReview').onclick = () => $('navReview').click();
$('mobileComposer').onclick = () => switchView('composer');
$('mobileViral').onclick = () => switchView('viral');
$('mobileVoice').onclick = () => switchView('voice');
$('mobileHistory').onclick = () => switchView('history');
$('mobileBenchmark').onclick = () => $('navBenchmark').click();
$('mobileReview').onclick = () => $('navReview').click();
$('openUpdateDemo').onclick = openUpdateDemo;
$('closeUpdateDemo').onclick = closeUpdateDemo;
$('updateDemo').addEventListener('click', event => {
  if (event.target === $('updateDemo')) closeUpdateDemo();
});
$('demoPrevious').onclick = () => {
  demoStep = Math.max(0, demoStep - 1);
  renderDemoStep();
};
$('demoNext').onclick = () => {
  if (demoStep >= demoStepNames.length - 1) return closeUpdateDemo();
  demoStep++;
  renderDemoStep();
};
$('demoStage').addEventListener('click', event => {
  const action = event.target.closest('[data-demo-action]')?.dataset.demoAction;
  if (action === 'pause') {
    demoPaused = !demoPaused;
    renderDemoStep();
  }
  if (action === 'stop') {
    stopDemoTimer();
    demoPaused = true;
    $('demoProgressDetail').textContent = '演示任务已终止 · 已完成成片会保留';
    event.target.disabled = true;
    const pause = $('demoStage').querySelector('[data-demo-action="pause"]');
    if (pause) pause.disabled = true;
  }
  if (action === 'reset') {
    demoResetDone = !demoResetDone;
    renderDemoStep();
  }
});
$('refreshHistory').onclick = loadHistory;
$('historySearch').addEventListener('input', renderHistoryList);
$('historyList').addEventListener('click', async event => {
  const openButton = event.target.closest('[data-history-open]');
  const copyButton = event.target.closest('[data-history-copy]');
  if (openButton) {
    try {
      await api('/api/history/open', { method: 'POST', body: JSON.stringify({ id: openButton.dataset.historyOpen }) });
      toast('已打开这批任务的成片文件夹');
    } catch (error) { toast(error.message); }
  }
  if (copyButton) {
    const task = historyTasks.find(item => item.id === copyButton.dataset.historyCopy);
    if (!task) return;
    try {
      if (task.workspaceId && workspaces.some(item => item.id === task.workspaceId) && task.workspaceId !== activeWorkspaceId) await switchWorkspace(task.workspaceId);
      const viral = task.source === 'viral';
      const prefix = viral ? 'viral' : '';
      const settings = task.settings || {};
      const naming = task.naming || {};
      $(viral ? 'viralCount' : 'count').value = Math.max(1, Number(task.total) || 1);
      const sizeValue = `${settings.width || 1080}x${settings.height || 1920}`;
      const sizeControl = $(viral ? 'viralSize' : 'size');
      if ([...sizeControl.options].some(option => option.value === sizeValue)) sizeControl.value = sizeValue;
      $(viral ? 'viralFps' : 'fps').value = String(settings.fps || 30);
      $(viral ? 'viralResourceMode' : 'resourceMode').value = settings.resourceMode || 'balanced';
      $(viral ? 'viralOwner' : 'normalOwner').value = naming.owner || '';
      $(viral ? 'viralProduct' : 'normalProduct').value = naming.product || activeWorkspace().name;
      $(viral ? 'viralDifferenceLevel' : 'differenceLevel').value = task.differenceLevel || 'balanced';
      $(viral ? 'viralMaxUsagePerClip' : 'maxUsagePerClip').value = String(task.options?.maxUsagePerClip || 0);
      saveSettings();
      updateNormalNamePreview();
      updateViralNamePreview();
      switchView(viral ? 'viral' : 'composer');
      toast('任务参数已复制，请预览组合后加入队列');
      setTimeout(() => $(viral ? 'previewViral' : 'preview').click(), 120);
    } catch (error) { toast(error.message); }
  }
});
$('importV1').onclick = async () => {
  if (!window.confirm('只会把旧版素材复制到当前V3产品工作区，不会删除或修改旧版。继续吗？')) return;
  try {
    await api('/api/import-v1', { method: 'POST', body: '{}' });
    await Promise.all([loadLibrary(), loadViralLibraries().then(() => loadViralLibrary(true))]);
    toast('旧版素材已安全复制到当前V3产品工作区');
  } catch (error) { toast(error.message); }
};
$('resetLibrary').onclick = async () => {
  if (!window.confirm('确定重置当前产品吗？\n\n当前全部素材模块会一次清空，原素材将移动到“已重置素材备份”，不会永久删除；历史任务和已生成成片不受影响。')) return;
  try {
    const data = await api('/api/library/reset', { method: 'POST', body: '{}' });
    normalSelection = new Set();
    normalDisabledGroups = new Set();
    normalPlanState = null;
    $('plan').innerHTML = '<div class="empty">素材库已重置，请放入新产品素材后重新预览</div>';
    $('plan').classList.remove('hidden');
    await loadLibrary();
    toast(`已重置：${data.movedGroups} 个模块、${data.movedFiles} 条素材已安全备份`);
  } catch (error) { toast(error.message); }
};
$('optimizeLibrary').onclick = async () => {
  if (!window.confirm('优化会为当前画幅和帧率生成一次缓存，之后批量成片可直接快速拼接。原素材不会修改，继续吗？')) return;
  try {
    await api('/api/cache/optimize', { method: 'POST', body: JSON.stringify({ settings: outputSettings() }) });
    $('cacheProgress').classList.remove('hidden');
    toast('素材优化已开始，可在页面继续查看进度');
    pollCacheStatus();
  } catch (error) { toast(error.message); }
};
$('clearCache').onclick = async () => {
  if (!window.confirm('清理当前产品的优化缓存？原始素材和成片不会删除。')) return;
  try {
    await api('/api/cache/clear', { method: 'POST', body: '{}' });
    $('cacheProgress').classList.add('hidden');
    toast('当前产品优化缓存已清理');
  } catch (error) { toast(error.message); }
};
$('taskQueueList').addEventListener('click', async event => {
  const button = event.target.closest('[data-queue-delete]');
  if (!button || !window.confirm('删除这条等待中的任务？素材和已生成成片不会删除。')) return;
  try {
    await api('/api/tasks/delete', { method: 'POST', body: JSON.stringify({ id: button.dataset.queueDelete }) });
    await pollStatus();
    toast('等待任务已删除');
  } catch (error) { toast(error.message); }
});
$('refreshVoiceMaterials').onclick = () => loadVoiceMaterials().then(() => toast('口播素材已刷新'));
$('voiceMaterialSelect').onchange = () => {
  const savedPath = readVoiceDraft()?.materialPath || '';
  const nextPath = selectedVoiceMaterial()?.path || '';
  if (savedPath && nextPath && savedPath !== nextPath) {
    voiceRecognizedSegments = [];
    voiceSceneSegments = [];
    renderVoiceSegments([], false);
    $('voiceReferenceText').value = '';
    $('voiceMaterialSummary').textContent = '已切换原片，请重新识别口播；当前新文案暂时保留。';
  }
  updateVoiceSourcePreview();
  scheduleVoiceDraftSave();
};
$('importVoiceText').onclick = () => $('voiceTextFile').click();
$('voiceTextFile').onchange = async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const text = cleanImportedVoiceText(await file.text(), file.name);
    if (!text) throw new Error('文件中没有可用文案');
    $('voiceTranscript').value = text;
    syncVoiceSubtitle(true);
    updateVoiceTextStats();
    voiceRecognizedSegments = [];
    remapVoiceScenesFromText();
    toast(`已导入文案：${file.name}`);
  } catch (error) { toast(error.message); }
  finally { event.target.value = ''; }
};
$('voiceTranscript').addEventListener('input', () => { updateVoiceTextStats(); syncVoiceSubtitle(); scheduleVoiceDraftSave(); });
$('voiceSourcePreview').addEventListener('timeupdate', updateVoicePreviewSubtitleAtTime);
$('voiceSourcePreview').addEventListener('seeked', updateVoicePreviewSubtitleAtTime);
$('voiceSubtitleText').addEventListener('input', scheduleVoiceDraftSave);
$('voiceSpeed').addEventListener('change', () => { updateVoiceTextStats(); scheduleVoiceDraftSave(); });
$('voiceAudioMode').addEventListener('change', () => { updateVoiceAudioMode(); scheduleVoiceDraftSave(); });
$('voiceOriginalSubtitleMode').addEventListener('change', updateVoiceCoverPreview);
$('voiceOriginalCoverEnabled').addEventListener('change', updateVoiceCoverPreview);
$('voiceSubtitleRemoveEngine').addEventListener('change', () => { updateVoiceCoverPreview(); scheduleVoiceDraftSave(); });
$('voiceSubtitleRemoveStrength').addEventListener('change', () => { updateVoiceCoverPreview(); scheduleVoiceDraftSave(); });
$('voiceSubtitlePosition').addEventListener('change', updateVoiceCoverPreview);
['voiceCoverY', 'voiceCoverHeight', 'voiceCoverWidth', 'voiceCoverColor', 'voiceCoverOpacity', 'voiceSubtitleX', 'voiceSubtitleY', 'voiceSubtitleFontSize', 'voiceSubtitleColor', 'voiceSubtitleOutlineColor', 'voiceSubtitleOutline', 'voiceSubtitleMaskColor', 'voiceSubtitleMaskOpacity', 'voiceSubtitleMaskPadding'].forEach(id => $(id).addEventListener('input', updateVoiceCoverPreview));
['voiceSubtitleFont', 'voiceSubtitleMaskEnabled', 'voiceBurnSubtitles', 'voiceOriginalVolume', 'voiceReferenceDuration'].forEach(id => $(id).addEventListener('change', () => { updateVoiceCoverPreview(); scheduleVoiceDraftSave(); }));
['voiceReferenceText', 'voiceReferenceStart'].forEach(id => $(id).addEventListener('input', scheduleVoiceDraftSave));
$('syncVoiceSubtitle').addEventListener('change', () => { if ($('syncVoiceSubtitle').checked) syncVoiceSubtitle(true); scheduleVoiceDraftSave(); });
$('copyVoiceToSubtitle').onclick = () => { syncVoiceSubtitle(true); scheduleVoiceDraftSave(); toast('字幕已重新同步为当前逐幕口播文案'); };
$('disableVoiceCover').onclick = () => {
  $('voiceOriginalCoverEnabled').checked = false;
  updateVoiceCoverPreview();
  saveVoiceDraft();
  toast('已关闭原字幕遮盖，最终成片将保留原画面');
};
$('rebuildVoiceScenes').onclick = () => { remapVoiceScenesFromText(); toast(`已拆分为 ${voiceSceneSegments.length} 幕，可逐条修改`); };
$('saveVoiceStyleDefaults').onclick = () => {
  saveVoiceDraft();
  $('voiceStyleSavedHint').textContent = '当前产品默认样式已保存';
  toast('字幕位置、字体和蒙版已保存，后续自动沿用');
};
$('previewVoiceRemoval').onclick = async () => {
  const material = selectedVoiceMaterial();
  if (!material) return toast('请先选择一条视频素材');
  if (!$('voiceOriginalCoverEnabled').checked || $('voiceOriginalSubtitleMode').value !== 'remove') return toast('请先把原字幕处理方式设为“字幕消除”');
  const button = $('previewVoiceRemoval');
  button.disabled = true;
  button.textContent = '正在生成 1 秒预览…';
  try {
    const player = $('voiceSourcePreview');
    const data = await api('/api/voice/remove-preview', { method: 'POST', body: JSON.stringify({
      path: material.path,
      options: {
        previewStart: Number(player.currentTime) || 0,
        coverY: Number($('voiceCoverY').value), coverHeight: Number($('voiceCoverHeight').value), coverWidth: Number($('voiceCoverWidth').value),
        removeEngine: $('voiceSubtitleRemoveEngine').value,
        removeStrength: $('voiceSubtitleRemoveStrength').value
      }
    }) });
    const preview = $('voiceRemovalPreview');
    preview.src = `${data.preview.previewUrl}&t=${Date.now()}`;
    preview.classList.remove('hidden');
    await preview.play().catch(() => {});
    const count = Number(data.detection?.detectedFrames) || 0;
    toast(data.warning || `已在 ${count} 个检测帧中识别到字幕，请检查补画效果`);
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; button.textContent = '生成 1 秒消除预览'; }
};
$('voiceSegments').addEventListener('input', event => {
  const editor = event.target.closest('[data-voice-scene]');
  if (!editor) return;
  const index = Number(editor.dataset.voiceScene);
  if (!voiceSceneSegments[index]) return;
  voiceSceneSegments[index].text = editor.value;
  $('voiceTranscript').value = voiceSceneSegments.map(item => item.text.trim()).filter(Boolean).join('\n');
  syncVoiceSubtitle();
  updateVoiceTextStats();
  scheduleVoiceDraftSave();
});
$('voiceSegments').addEventListener('click', event => {
  const button = event.target.closest('[data-seek-voice-scene]');
  if (!button) return;
  const segment = voiceSceneSegments[Number(button.dataset.seekVoiceScene)];
  const player = $('voiceSourcePreview');
  if (!segment || !player.src) return;
  player.currentTime = Math.max(0, Number(segment.start) || 0);
  player.play().catch(() => {});
});

(() => {
  const subtitle = $('voiceSubtitlePreview');
  const stage = subtitle.closest('.voice-source-stage');
  let dragging = false;
  const move = event => {
    if (!dragging) return;
    const rect = stage.getBoundingClientRect();
    const x = Math.max(8, Math.min(92, (event.clientX - rect.left) / rect.width * 100));
    const y = Math.max(8, Math.min(92, (event.clientY - rect.top) / rect.height * 100));
    $('voiceSubtitlePosition').value = 'custom';
    $('voiceSubtitleX').value = String(Math.round(x));
    $('voiceSubtitleY').value = String(Math.round(y));
    updateVoiceCoverPreview();
  };
  subtitle.addEventListener('pointerdown', event => {
    dragging = true;
    subtitle.classList.add('dragging');
    subtitle.setPointerCapture?.(event.pointerId);
    move(event);
  });
  subtitle.addEventListener('pointermove', move);
  subtitle.addEventListener('pointerup', event => {
    dragging = false;
    subtitle.classList.remove('dragging');
    subtitle.releasePointerCapture?.(event.pointerId);
    saveVoiceDraft();
  });
  subtitle.addEventListener('pointercancel', () => { dragging = false; subtitle.classList.remove('dragging'); });
})();
$('recognizeVoice').onclick = async () => {
  const material = selectedVoiceMaterial();
  if (!material) return toast('请先选择一条视频素材');
  if (material.isDemo && !window.confirm('当前选中的是测试彩条素材，生成后仍会是彩条画面。确定只用于测试并继续吗？')) return;
  const button = $('recognizeVoice');
  button.disabled = true;
  button.textContent = '正在提取并识别口播…';
  try {
    const data = await api('/api/voice/transcribe', { method: 'POST', body: JSON.stringify({ path: material.path, glossary: $('voiceRecognitionGlossary').value, corrections: $('voiceRecognitionCorrections').value }) });
    voiceRecognizedSegments = data.segments || [];
    voiceSceneSegments = voiceRecognizedSegments.map(item => ({ ...item }));
    $('voiceTranscript').value = voiceSceneSegments.map(item => item.text).join('\n');
    const referenceDuration = Number($('voiceReferenceDuration').value) || 8;
    $('voiceReferenceText').value = voiceRecognizedSegments.filter(item => Number(item.start) < referenceDuration).map(item => item.text).join('').trim();
    syncVoiceSubtitle(true);
    updateVoiceTextStats();
    renderVoiceSegments(voiceSceneSegments, data.demo);
    $('voiceMaterialSummary').textContent = `${material.name} · ${data.duration.toFixed(1)}秒 · ${data.engine}`;
    scheduleVoiceDraftSave();
    toast(`真实口播识别完成，已按时间切成 ${voiceSceneSegments.length} 幕`);
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; button.textContent = '识别素材口播（逐句）'; }
};
$('polishVoiceText').onclick = async () => {
  const text = $('voiceTranscript').value.trim();
  if (!text) return toast('请先识别、导入或填写口播文案');
  const button = $('polishVoiceText');
  const parts = splitVoiceScript(text);
  if (parts.length === voiceSceneSegments.length && parts.length) {
    voiceSceneSegments = voiceSceneSegments.map((item, index) => ({ ...item, text: parts[index] }));
  } else if (!voiceSceneSegments.length || text !== voiceSceneSegments.map(item => item.text).join('\n')) {
    remapVoiceScenesFromText();
  }
  button.disabled = true;
  button.textContent = '正在智能整理…';
  try {
    const data = await api('/api/voice/polish', { method: 'POST', body: JSON.stringify({
      text,
      duration: Number($('voiceSourcePreview')?.duration) || 0,
      corrections: $('voiceRecognitionCorrections').value,
      segments: voiceSceneSegments.map(item => ({ start: item.start, end: item.end, text: item.text }))
    }) });
    voiceRecognizedSegments = data.segments || [];
    voiceSceneSegments = voiceRecognizedSegments.map(item => ({ ...item }));
    $('voiceTranscript').value = data.text || voiceSceneSegments.map(item => item.text).join('\n');
    syncVoiceSubtitle(true);
    updateVoiceTextStats();
    renderVoiceSegments(voiceSceneSegments, false);
    renderVoiceVariants([], '文案已重新整理，请按需生成新的逐幕版本。');
    updateVoiceCoverPreview();
    scheduleVoiceDraftSave();
    toast(`智能整理完成：已纠错并合并为 ${voiceSceneSegments.length} 幕`);
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; button.textContent = '自动纠错并重新断句'; }
};
$('rewriteVoice').onclick = async () => {
  try {
    if (!voiceSceneSegments.length) remapVoiceScenesFromText();
    if (!voiceSceneSegments.length) return toast('请先识别口播或输入逐幕文案');
    const data = await api('/api/voice/rewrite', { method: 'POST', body: JSON.stringify({
      text: $('voiceTranscript').value,
      style: $('voiceRewriteStyle').value,
      segments: voiceSceneSegments.map((item, index) => ({ index, start: item.start, end: item.end, text: item.text }))
    }) });
    renderVoiceVariants(data.variants || [], data.note);
  } catch (error) { toast(error.message); }
};
$('voiceVariants').addEventListener('click', event => {
  const toggle = event.target.closest('[data-toggle-voice-variant]');
  if (toggle) {
    const card = toggle.closest('[data-voice-variant-card]');
    card?.classList.toggle('expanded');
    toggle.textContent = card?.classList.contains('expanded') ? '收起分幕' : '查看分幕';
    return;
  }
  const button = event.target.closest('[data-use-voice-variant]');
  if (!button) return;
  const variant = voiceRewriteVariantsCache.find(item => String(item.id) === String(button.dataset.useVoiceVariant));
  const segments = Array.isArray(variant?.segments) ? variant.segments : [];
  if (segments.length === voiceSceneSegments.length && segments.length) {
    voiceSceneSegments = voiceSceneSegments.map((source, index) => ({ ...source, text: String(segments[index].text || '').trim() }));
    $('voiceTranscript').value = voiceSceneSegments.map(item => item.text).join('\n');
    syncVoiceSubtitle(true);
    updateVoiceTextStats();
    renderVoiceSegments(voiceSceneSegments, false);
    updateVoiceCoverPreview();
    saveVoiceDraft();
    toast(`已逐幕替换 ${segments.length} 幕，原时间段和顺序保持不变`);
  } else {
    toast('该版本幕数与原片不一致，已拦截，避免字幕串幕');
  }
});
$('previewVoiceAudio').onclick = async () => {
  const text = $('voiceTranscript').value.trim();
  const material = selectedVoiceMaterial();
  const audioMode = $('voiceAudioMode').value;
  if (!text) return toast('请先输入、导入或识别口播文案');
  if (audioMode === 'clone' && !material) return toast('请先选择原声素材');
  if (audioMode === 'clone' && !$('voiceCloneConsent').checked) return toast('请先确认已获得该声音的使用授权');
  const button = $('previewVoiceAudio');
  button.disabled = true;
  button.textContent = '正在生成试听…';
  try {
    const data = await api('/api/voice/synthesize', { method: 'POST', body: JSON.stringify({
      text, path: material?.path, audioMode, speed: Number($('voiceSpeed').value),
      options: { referenceText: $('voiceReferenceText').value, referenceStart: Number($('voiceReferenceStart').value), referenceDuration: Number($('voiceReferenceDuration').value), cloneConsent: $('voiceCloneConsent').checked }
    }) });
    const player = $('voiceAudioPreview');
    player.src = `${data.audio.url}&t=${Date.now()}`;
    player.classList.remove('hidden');
    await player.play().catch(() => {});
    toast(`配音试听已生成，时长约 ${data.duration.toFixed(1)} 秒`);
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; updateVoiceAudioMode(); }
};
$('renderVoiceTest').onclick = async () => {
  const material = selectedVoiceMaterial();
  const text = $('voiceTranscript').value.trim();
  const subtitleText = $('voiceSubtitleText').value.trim();
  const originalSubtitleMode = $('voiceOriginalCoverEnabled').checked ? $('voiceOriginalSubtitleMode').value : 'keep';
  const audioMode = $('voiceAudioMode').value;
  const sceneText = voiceSceneSegments.map(item => String(item.text || '').trim()).filter(Boolean).join('\n');
  if (!voiceSceneSegments.length || sceneText !== text) remapVoiceScenesFromText();
  if (!material) return toast('请先选择一条视频素材');
  if (material.isDemo) {
    toast('当前选中的是测试彩条，不能作为最终成片。请先选择或上传你的原视频');
    $('voiceRenderStatus').className = 'voice-render-status error';
    $('voiceRenderStatus').textContent = '未生成：测试彩条仅用于检查流程。请选择真实产品视频后，再生成最终 MP4。';
    return;
  }
  if (!text && audioMode !== 'keep') return toast('请先输入或识别新口播文案');
  if (audioMode === 'clone' && !voiceCapabilitiesCache?.cloneReady) return toast('当前电脑的本地原声克隆引擎尚未就绪');
  if (audioMode === 'clone' && !$('voiceReferenceText').value.trim()) return toast('请填写与参考片段完全对应的参考文字');
  if (audioMode === 'clone' && !$('voiceCloneConsent').checked) return toast('请先确认已获得该声音的使用授权');
  if ($('voiceBurnSubtitles').checked && !subtitleText) return toast('请填写成片字幕文案，或关闭字幕烧录');
  if (['custom', 'middle', 'bottom'].includes(originalSubtitleMode) && !$('voiceBurnSubtitles').checked) return toast('使用色块遮盖时请同时开启“把新字幕烧录到画面”');
  const button = $('renderVoiceTest');
  button.disabled = true;
  button.textContent = audioMode === 'clone' ? '正在克隆原声并生成成片…' : '正在生成最终成片…';
  $('voiceRenderStatus').className = 'voice-render-status running';
  $('voiceRenderStatus').textContent = audioMode === 'clone' ? '首次克隆可能需要下载模型，后续会快很多。' : '正在保留原片声音并生成新字幕成片。';
  try {
    const data = await api('/api/voice/render', { method: 'POST', body: JSON.stringify({ path: material.path, text, options: {
      subtitleText, audioMode, originalVolume: Number($('voiceOriginalVolume').value), speed: Number($('voiceSpeed').value), burnSubtitles: $('voiceBurnSubtitles').checked,
      originalSubtitleMode, subtitlePosition: $('voiceSubtitlePosition').value, coverY: Number($('voiceCoverY').value), coverHeight: Number($('voiceCoverHeight').value), coverWidth: Number($('voiceCoverWidth').value),
      removeEngine: $('voiceSubtitleRemoveEngine').value, removeStrength: $('voiceSubtitleRemoveStrength').value,
      coverColor: $('voiceCoverColor').value, coverOpacity: Number($('voiceCoverOpacity').value),
      subtitleX: Number($('voiceSubtitleX').value), subtitleY: Number($('voiceSubtitleY').value), subtitleFont: $('voiceSubtitleFont').value, subtitleFontSize: Number($('voiceSubtitleFontSize').value),
      subtitleColor: $('voiceSubtitleColor').value, subtitleOutlineColor: $('voiceSubtitleOutlineColor').value, subtitleOutline: Number($('voiceSubtitleOutline').value),
      subtitleMaskEnabled: $('voiceSubtitleMaskEnabled').checked, subtitleMaskColor: $('voiceSubtitleMaskColor').value, subtitleMaskOpacity: Number($('voiceSubtitleMaskOpacity').value), subtitleMaskPadding: Number($('voiceSubtitleMaskPadding').value),
      subtitleSegments: subtitleSegmentsForRender(),
      referenceText: $('voiceReferenceText').value, referenceStart: Number($('voiceReferenceStart').value), referenceDuration: Number($('voiceReferenceDuration').value), cloneConsent: $('voiceCloneConsent').checked
    } }) });
    $('voiceRenderStatus').className = 'voice-render-status success';
    $('voiceRenderStatus').textContent = data.warning
      ? `成片已经生成，可在右侧直接播放和下载。${data.warning}`
      : `最终成片已生成 · ${data.audioMode === 'keep' ? '保留原声' : data.audioMode === 'clone' ? '克隆原声' : '新配音'} · 约 ${data.outputDuration.toFixed(1)} 秒 · ${data.originalSubtitleMode === 'remove' ? '原字幕已画面修复 · ' : data.originalSubtitleCovered ? '原字幕已遮盖 · ' : ''}${data.subtitleBurned ? '新字幕已压入画面' : '已生成独立SRT'}。`;
    await loadVoiceOutputs();
    toast('口播成片已生成');
  } catch (error) {
    $('voiceRenderStatus').className = 'voice-render-status error';
    $('voiceRenderStatus').textContent = error.message;
    toast(error.message);
  } finally {
    button.disabled = false;
    button.textContent = '生成最终成片 MP4';
  }
};
$('voiceOutputs').addEventListener('click', async event => {
  const previewButton = event.target.closest('[data-load-voice-preview]');
  if (previewButton) {
    releaseVoiceOutputPlayers();
    const video = document.createElement('video');
    video.controls = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.src = previewButton.dataset.loadVoicePreview;
    video.dataset.previewUrl = previewButton.dataset.loadVoicePreview;
    previewButton.replaceWith(video);
    video.play().catch(() => {});
    return;
  }
  const button = event.target.closest('[data-open-voice-output]');
  if (!button) return;
  button.disabled = true;
  try {
    await api('/api/voice/open-output', { method: 'POST', body: JSON.stringify({ file: button.dataset.openVoiceOutput }) });
    toast('已打开成片所在文件夹');
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
});
$('refreshViral').onclick = () => loadViralLibrary(false).then(() => toast('爆款素材库已刷新'));
$('quickUploadNormal').onclick = () => $('normalUploadDialog').classList.remove('hidden');
$('createNormalGroup').onclick = createNormalGroup;
$('closeNormalUpload').onclick = () => $('normalUploadDialog').classList.add('hidden');
$('normalUploadDialog').addEventListener('click', event => {
  if (event.target === $('normalUploadDialog')) $('normalUploadDialog').classList.add('hidden');
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    $('normalUploadDialog').classList.add('hidden');
    closeUpdateDemo();
  }
});
$('openLibrary').onclick = async () => {
  try { await api('/api/open', { method: 'POST', body: JSON.stringify({ target: 'library' }) }); toast('已打开这台电脑的素材文件夹'); }
  catch (error) { toast(error.message); }
};
$('chooseOutputLocation').onclick = () => updateOutputLocation({ action: 'choose' });
$('manualOutputLocation').onclick = () => {
  const current = $('outputLocationPath').textContent || '';
  const selected = window.prompt('请输入完整文件夹路径，例如 D:\\视频成片', current);
  if (selected && selected.trim()) updateOutputLocation({ path: selected.trim() });
};
$('openOutputLocation').onclick = async () => {
  try { await api('/api/open', { method: 'POST', body: JSON.stringify({ target: 'output' }) }); toast('已打开当前成片保存位置'); }
  catch (error) { toast(error.message); }
};
$('resetOutputLocation').onclick = () => {
  if (window.confirm('恢复默认保存位置？原有成片不会移动或删除。')) updateOutputLocation({ reset: true });
};
$('openViralLibrary').onclick = async () => {
  try { await api('/api/open', { method: 'POST', body: JSON.stringify({ target: 'viral', libraryId: $('viralLibrarySelect').value || 'default' }) }); toast('已打开当前产品素材文件夹'); }
  catch (error) { toast(error.message); }
};
$('quickUploadViralHook').onclick = () => {
  viralUploadGroup = '01_爆款开头';
  $('viralUploadInput').click();
};
$('normalModeFolder').onclick = () => setNormalMode('folder');
$('normalModeFine').onclick = () => setNormalMode('fine');
$('viralModeFolder').onclick = () => setViralMode('folder');
$('viralModeFine').onclick = () => setViralMode('fine');
$('openOutput').onclick = $('openViralOutput').onclick = () => loadOutputs(true);
$('refreshOutputs').onclick = () => loadOutputs(false);
$('downloadAllOutputs').onclick = () => {
  if ($('downloadAllOutputs').disabled) return;
  const link = document.createElement('a');
  link.href = `/api/download-all?t=${Date.now()}`;
  link.download = '';
  document.body.appendChild(link);
  link.click();
  link.remove();
  toast('正在打包全部成片，请保持页面打开');
};
$('viralLibrarySelect').onchange = () => {
  viralSelection = new Set();
  syncProductFromLibrary();
  loadViralLibrary(true);
};
$('createViralLibrary').onclick = async () => {
  const name = window.prompt('请输入产品素材库名称，例如：小蛮腰');
  if (!name || !name.trim()) return;
  try {
    const data = await api('/api/viral-libraries', { method: 'POST', body: JSON.stringify({ name: name.trim() }) });
    await loadViralLibraries(data.library.id);
    viralSelection = new Set();
    await loadViralLibrary(true);
    toast(`已新建产品素材库：${data.library.name}`);
  } catch (error) { toast(error.message); }
};
['normalOwner', 'normalProduct'].forEach(id => $(id).addEventListener('input', () => { updateNormalNamePreview(); saveSettings(); }));
['viralOwner', 'viralProduct'].forEach(id => $(id).addEventListener('input', () => { updateViralNamePreview(); saveSettings(); }));
rememberedFields.filter(id => !['normalOwner', 'normalProduct', 'viralOwner', 'viralProduct'].includes(id)).forEach(id => $(id)?.addEventListener('change', saveSettings));
$('groupOrderMode').addEventListener('change', updateNormalStats);
$('selectAllViral').onclick = () => {
  const allPaths = viralLibrary?.groups.flatMap(group => group.files.map(file => file.path)) || [];
  viralSelection = viralSelection.size === allPaths.length ? new Set() : new Set(allPaths);
  renderViralLibrary();
};
$('selectAllNormal').onclick = () => {
  const allPaths = library?.groups.flatMap(group => group.files.map(file => file.path)) || [];
  normalSelection = normalSelection.size === allPaths.length ? new Set() : new Set(allPaths);
  renderNormalLibrary();
};
$('deleteSelectedNormal').onclick = () => deleteMaterials('normal', [...normalSelection]);
$('deleteSelectedViral').onclick = () => deleteMaterials('viral', [...viralSelection]);
$('viralUploadInput').onchange = async event => {
  try { await uploadViralFiles([...event.target.files]); }
  catch (error) { toast(error.message); }
  finally { event.target.value = ''; }
};
$('normalUploadInput').onchange = async event => {
  try { await uploadNormalFiles([...event.target.files]); }
  catch (error) { toast(error.message); }
  finally { event.target.value = ''; }
};
$('preview').onclick = async () => {
  try { const data = await api('/api/plan', { method: 'POST', body: JSON.stringify(normalPayload(false, false)) }); showPlan(data.jobs, false, data.meta); }
  catch (error) { toast(error.message); }
};
$('previewViral').onclick = async () => {
  try { const data = await api('/api/plan', { method: 'POST', body: JSON.stringify(viralPayload(false, false)) }); showPlan(data.jobs, true, data.meta); }
  catch (error) { toast(error.message); }
};
$('render').onclick = async () => {
  try { await startRender(normalPayload(true), 'composer'); }
  catch (error) { toast(error.message); }
};

async function queueAction(action) {
  try {
    const data = await api(`/api/queue/${action}`, { method: 'POST', body: '{}' });
    if (action === 'pause') toast(data.note || '任务已立即暂停');
    if (action === 'resume') toast(data.note || '任务队列已继续');
    if (action === 'retry') {
      toast(`正在重试 ${data.total} 条失败任务`);
      clearInterval(statusTimer);
      statusTimer = setInterval(pollStatus, 1000);
    }
    pollStatus();
  } catch (error) { toast(error.message); }
}

['pauseNormal', 'pauseViral', 'dockPause'].forEach(id => $(id).onclick = () => queueAction('pause'));
['resumeNormal', 'resumeViral', 'dockResume'].forEach(id => $(id).onclick = () => queueAction('resume'));
['retryNormal', 'retryViral'].forEach(id => $(id).onclick = () => queueAction('retry'));
async function stopCurrentTask() {
  if (!window.confirm('确定终止本批任务吗？已完成的成片会保留，当前未完成视频会删除。')) return;
  try {
    const data = await api('/api/queue/stop', { method: 'POST', body: '{}' });
    toast(data.note || '任务已终止，可以修改规则并重新预览');
    await pollStatus();
    $(activeRenderView === 'viral' ? 'viralDifferenceLevel' : 'differenceLevel').focus();
  } catch (error) { toast(error.message); }
}
['stopNormal', 'stopViral', 'dockStop'].forEach(id => $(id).onclick = stopCurrentTask);
$('dockHistory').onclick = () => switchView('history');
$('dockMinimize').onclick = () => {
  dockMinimized = !dockMinimized;
  $('taskDock').classList.toggle('minimized', dockMinimized);
  $('dockMinimize').textContent = dockMinimized ? '□' : '−';
  $('dockMinimize').title = dockMinimized ? '展开进度条' : '缩小进度条';
  $('dockMinimize').setAttribute('aria-label', $('dockMinimize').title);
};
$('dockClose').onclick = () => {
  dockDismissed = true;
  if (lastDockStatus?.taskId) localStorage.setItem(DOCK_DISMISSED_KEY, lastDockStatus.taskId);
  $('taskDock').classList.add('hidden');
  $('taskDockChip').classList.toggle('hidden', !lastDockStatus?.running && !lastDockStatus?.stopping);
};
$('taskDockChip').onclick = () => {
  dockDismissed = false;
  localStorage.removeItem(DOCK_DISMISSED_KEY);
  $('taskDockChip').classList.add('hidden');
  $('taskDock').classList.remove('hidden');
};
$('workspaceSelect').onchange = event => switchWorkspace(event.target.value).catch(error => toast(error.message));
$('workspacePanelToggle').onclick = () => {
  const hidden = $('workspaceConsole').classList.toggle('hidden');
  $('workspacePanelToggle').setAttribute('aria-expanded', String(!hidden));
  $('workspacePanelToggle').firstChild.textContent = hidden ? '设置 ' : '收起 ';
};
$('createWorkspace').onclick = async () => {
  const name = window.prompt('请输入新产品名称，例如：小蛮腰');
  if (!name || !name.trim()) return;
  try {
    saveSettings();
    const data = await api('/api/workspaces', { method: 'POST', body: JSON.stringify({ name: name.trim() }) });
    await loadWorkspaces();
    await switchWorkspace(data.workspace.id);
  } catch (error) { toast(error.message); }
};
$('renderViral').onclick = async () => {
  try {
    await startRender(viralPayload(true), 'viral');
  }
  catch (error) { toast(error.message); }
};

async function pollStatus() {
  try {
    const status = await api('/api/status');
    renderTaskQueue(status);
    lastDockStatus = status;
    const dismissedTaskId = localStorage.getItem(DOCK_DISMISSED_KEY);
    if (status.taskId && dismissedTaskId === status.taskId) dockDismissed = true;
    else if (status.taskId && dismissedTaskId && dismissedTaskId !== status.taskId) {
      localStorage.removeItem(DOCK_DISMISSED_KEY);
      dockDismissed = false;
    }
    activeRenderView = status.source === 'viral' ? 'viral' : 'composer';
    const viral = activeRenderView === 'viral';
    const percent = status.total ? Math.round((status.done + status.failed) / status.total * 100) : 0;
    const ids = viral
      ? { text: 'viralProgressText', percent: 'viralProgressPercent', bar: 'viralProgressBar', current: 'viralCurrentTask', pause: 'pauseViral', resume: 'resumeViral', stop: 'stopViral', retry: 'retryViral' }
      : { text: 'progressText', percent: 'progressPercent', bar: 'progressBar', current: 'currentTask', pause: 'pauseNormal', resume: 'resumeNormal', stop: 'stopNormal', retry: 'retryNormal' };
    $(ids.text).textContent = status.running
      ? status.paused ? `队列已暂停 · 剩余 ${status.queued}` : `正在生成 · 成功 ${status.done} · 失败 ${status.failed} · 等待 ${status.queued}`
      : status.cancelled ? `任务已终止 · 已保留 ${status.done} 条` : status.total ? `任务完成 · 成功 ${status.done} · 失败 ${status.failed}` : '等待任务';
    $(ids.percent).textContent = `${percent}%`;
    $(ids.bar).style.width = `${percent}%`;
    $(ids.current).textContent = status.current || status.error || `已输出 ${status.outputs.length} 条 · 无损直拼 ${status.fastCopied || 0} 条 · 标准转码 ${status.transcoded || 0} 条 · 平均重复度 ${status.similarityAverage || 0}%`;
    $(ids.pause).classList.toggle('hidden', !status.running || status.paused);
    $(ids.resume).classList.toggle('hidden', !status.running || !status.paused);
    $(ids.stop).classList.toggle('hidden', !status.running && !status.stopping);
    $(ids.retry).classList.toggle('hidden', status.running || !status.failed);
    if (status.total || status.running || status.stopping) {
      $('taskDock').classList.toggle('hidden', dockDismissed);
      $('taskDockChip').classList.toggle('hidden', !dockDismissed || (!status.running && !status.stopping));
      $('dockProgressText').textContent = status.running
        ? status.paused ? `已暂停 · ${status.taskName || '当前任务'} · 剩余 ${status.queued}` : `正在生成 · ${status.taskName || '当前任务'} · 成功 ${status.done}/${status.total}`
        : status.cancelled ? `任务已终止 · 已保留 ${status.done} 条` : `任务完成 · 成功 ${status.done} · 失败 ${status.failed}`;
      $('dockProgressPercent').textContent = `${percent}%`;
      $('dockProgressBar').style.width = `${percent}%`;
      $('dockChipText').textContent = status.paused ? '任务已暂停' : status.stopping ? '正在终止' : '任务进行中';
      $('dockChipPercent').textContent = `${percent}%`;
      $('dockCurrentTask').textContent = status.current || status.error || `无损直拼 ${status.fastCopied || 0} 条 · 标准转码 ${status.transcoded || 0} 条`;
      $('dockPause').classList.toggle('hidden', !status.running || status.paused);
      $('dockResume').classList.toggle('hidden', !status.running || !status.paused);
      $('dockStop').classList.toggle('hidden', !status.running && !status.stopping);
    }
    if (status.running && !statusTimer) statusTimer = setInterval(pollStatus, 1000);
    if (!status.running) {
      clearInterval(statusTimer);
      statusTimer = null;
      $(viral ? 'renderViral' : 'render').disabled = false;
      if (status.total) {
        loadOutputs(false);
        loadHistory();
        $('outputsPanel').classList.remove('hidden');
        toast(status.cancelled ? `任务已终止，已保留 ${status.done} 条完成成片` : status.failed ? `任务完成：成功 ${status.done}，失败 ${status.failed}` : '全部视频生成完成');
      }
    }
  } catch (error) { clearInterval(statusTimer); toast(error.message); }
}

async function initializeApp() {
  try {
    updateVoiceAudioMode();
    updateVoiceCoverPreview();
    await loadWorkspaces();
    const requestedWorkspace = new URLSearchParams(window.location.search).get('workspace');
    if (requestedWorkspace && requestedWorkspace !== activeWorkspaceId && workspaces.some(item => item.id === requestedWorkspace)) await switchWorkspace(requestedWorkspace);
    restoreSettings();
    const current = activeWorkspace();
    if (!$('normalProduct').value) $('normalProduct').value = current.name;
    if (!$('viralProduct').value) $('viralProduct').value = current.name;
    setNormalMode('folder');
    setViralMode('folder');
    updateNormalNamePreview();
    updateViralNamePreview();
    await Promise.all([loadLibrary(), loadNetworkInfo(), loadOutputLocation(), loadViralLibraries().then(() => loadViralLibrary(true))]);
    await Promise.all([pollStatus(), pollCacheStatus(), loadHistory()]);
    const requestedView = new URLSearchParams(window.location.search).get('view');
    const restoredView = ['composer', 'viral', 'voice', 'history'].includes(requestedView) ? requestedView : localStorage.getItem(LAST_VIEW_KEY);
    if (['composer', 'viral', 'voice', 'history'].includes(restoredView)) switchView(restoredView);
    appInitialized = true;
  } catch (error) { toast(error.message); }
}

initializeApp();
window.addEventListener('focus', () => {
  if (activeView === 'composer') loadLibrary();
  if (activeView === 'viral') loadViralLibrary(false);
  if (activeView === 'voice') loadVoiceMaterials();
});
window.addEventListener('beforeunload', saveVoiceDraft);
