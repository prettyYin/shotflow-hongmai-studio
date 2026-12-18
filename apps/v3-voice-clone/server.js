const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const crypto = require('crypto');
const { pipeline: pipelineCallback } = require('stream');
const { promisify } = require('util');
const pipeline = promisify(pipelineCallback);

function randomUUID() {
  return crypto.randomBytes(16).toString('hex');
}

async function removePath(target, options = {}) {
  if (fsp.rm) return fsp.rm(target, options);
  try {
    const stats = await fsp.stat(target);
    if (stats.isDirectory()) return fsp.rmdir(target, { recursive: Boolean(options.recursive) });
    return fsp.unlink(target);
  } catch (error) {
    if (options.force && error.code === 'ENOENT') return;
    throw error;
  }
}

async function copyDirectoryMerge(source, target) {
  await fsp.mkdir(target, { recursive: true });
  for (const entry of await fsp.readdir(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) await copyDirectoryMerge(from, to);
    else if (entry.isFile()) {
      try { await fsp.copyFile(from, to, fs.constants.COPYFILE_EXCL); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
  }
}

const ROOT = __dirname;
const DATA_ROOT = process.env.VIDEO_FISSION_DATA_DIR || path.join(ROOT, 'data-voice-clone');
const PUBLIC = path.join(ROOT, 'public');
const WORKSPACES_ROOT = path.join(DATA_ROOT, '产品工作区');
const ACTIVE_WORKSPACE_FILE = path.join(DATA_ROOT, '当前工作区.json');
let activeWorkspaceId = 'default';
let LIBRARY = path.join(WORKSPACES_ROOT, activeWorkspaceId, '素材库');
let VIRAL_LIBRARY = path.join(WORKSPACES_ROOT, activeWorkspaceId, '爆款素材库');
const DEFAULT_OUTPUT = path.join(DATA_ROOT, '成片输出');
const OUTPUT_CONFIG_FILE = path.join(DATA_ROOT, '输出位置.json');
let OUTPUT = DEFAULT_OUTPUT;
let configuredOutput = DEFAULT_OUTPUT;
let outputAvailable = true;
let outputWarning = '';
const HISTORY_FILE = path.join(DATA_ROOT, '历史任务.json');
const V1_DATA_ROOT = process.env.VIDEO_FISSION_V1_DATA_DIR || path.join(path.dirname(DATA_ROOT), '视频裂变工具数据');
const V2_DATA_ROOT = process.env.VIDEO_FISSION_V2_DATA_DIR || path.join(path.dirname(DATA_ROOT), '视频裂变工具数据-2.0');
const FULL_FFMPEG_ROOT = '/opt/homebrew/opt/ffmpeg-full/bin';
const FFMPEG_BIN = process.env.FFMPEG_PATH || (fs.existsSync(path.join(FULL_FFMPEG_ROOT, 'ffmpeg')) ? path.join(FULL_FFMPEG_ROOT, 'ffmpeg') : 'ffmpeg');
const FFPROBE_BIN = process.env.FFPROBE_PATH || (fs.existsSync(path.join(FULL_FFMPEG_ROOT, 'ffprobe')) ? path.join(FULL_FFMPEG_ROOT, 'ffprobe') : 'ffprobe');
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.m4v', '.avi', '.mkv', '.webm']);
const NORMAL_GROUPS = ['01_片头', '02_主体', '03_卖点', '04_结尾'];
const VIRAL_GROUPS = ['01_爆款开头', '02_主体素材', '03_产品卖点', '04_结尾引导'];
let NORMAL_GROUPS_MARKER = path.join(LIBRARY, '.groups-initialized');
let NORMAL_GROUP_ORDER_FILE = path.join(WORKSPACES_ROOT, activeWorkspaceId, '模块顺序.json');
const APP_USER = process.env.APP_USER || '';
const APP_PASSWORD = process.env.APP_PASSWORD || '';
const APP_VERSION = '5.4.0-fast-subtitle-removal';
const RESET_BACKUP_ROOT = path.join(DATA_ROOT, '已重置素材备份');
const CACHE_ROOT = path.join(DATA_ROOT, '素材优化缓存');
const VOICE_OUTPUT_ROOT = path.join(DATA_ROOT, '智能口播测试输出');
const VOICE_CLONE_PYTHON = process.env.VOICE_CLONE_PYTHON || path.join(ROOT, '.voice-clone-venv', process.platform === 'win32' ? 'Scripts\\python.exe' : 'bin/python');
const VOICE_CLONE_SCRIPT = path.join(ROOT, 'voice_clone.py');
const VOICE_CLONE_MODEL = process.env.VOICE_CLONE_MODEL || 'mlx-community/Qwen3-TTS-12Hz-0.6B-Base-4bit';
const SUBTITLE_REMOVAL_PYTHON = process.env.SUBTITLE_REMOVAL_PYTHON || path.join(ROOT, '.subtitle-removal-venv', process.platform === 'win32' ? 'Scripts\\python.exe' : 'bin/python');
const SUBTITLE_FAST_SCRIPT = path.join(ROOT, 'subtitle_remove.py');
const SUBTITLE_STTN_SCRIPT = path.join(ROOT, 'subtitle_remove_sttn.py');
const SUBTITLE_STTN_MODEL = path.join(ROOT, 'vendor', 'video-subtitle-remover', 'backend', 'models', 'sttn-det', 'sttn.pth');
const SUBTITLE_INPAINT_MODEL = process.env.SUBTITLE_INPAINT_MODEL || path.join(ROOT, 'models', 'subtitle-removal', 'lama_int8.onnx');
let voiceCloneBusy = false;
let subtitleRemovalBusy = false;

const state = {
  running: false,
  paused: false,
  total: 0,
  done: 0,
  failed: 0,
  queued: 0,
  current: '',
  error: '',
  outputs: [],
  failedJobs: [],
  taskId: '',
  similarityAverage: 0,
  fastCopied: 0,
  transcoded: 0,
  cancelled: false,
  stopping: false,
  source: 'normal',
  taskName: '',
  workspaceId: 'default',
  pendingTasks: 0,
  etaSeconds: 0,
  startedAt: ''
};
let lastRenderContext = null;
let activeRenderProcess = null;
let activeRenderPromise = null;
let pauseRequested = false;
let cancelRequested = false;
const mediaProbeCache = new Map();
const taskQueue = [];
let recentSecondsPerJob = 20;
const cacheState = { running: false, total: 0, done: 0, skipped: 0, failed: 0, current: '', error: '', workspaceId: 'default' };
let cachePromise = null;

function json(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function isAuthorized(req) {
  if (!APP_PASSWORD) return true;
  const value = req.headers.authorization || '';
  if (!value.startsWith('Basic ')) return false;
  try {
    const [user, password] = Buffer.from(value.slice(6), 'base64').toString('utf8').split(':');
    return user === (APP_USER || 'admin') && password === APP_PASSWORD;
  } catch { return false; }
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function outputLocationInfo() {
  return {
    path: OUTPUT,
    configuredPath: configuredOutput,
    available: outputAvailable,
    isDefault: path.resolve(OUTPUT) === path.resolve(DEFAULT_OUTPUT),
    warning: outputWarning
  };
}

async function verifyOutputDirectory(target) {
  const input = String(target || '').trim();
  if (!input || !path.isAbsolute(input)) throw new Error('请选择完整的磁盘文件夹路径');
  const resolved = path.resolve(input);
  await fsp.mkdir(resolved, { recursive: true });
  const testFile = path.join(resolved, `.video-fission-write-test-${randomUUID()}.tmp`);
  await fsp.writeFile(testFile, 'ok', 'utf8');
  await fsp.unlink(testFile);
  return resolved;
}

async function saveOutputLocation(target) {
  const verified = await verifyOutputDirectory(target);
  const temp = `${OUTPUT_CONFIG_FILE}.${randomUUID()}.tmp`;
  await fsp.mkdir(DATA_ROOT, { recursive: true });
  await fsp.writeFile(temp, JSON.stringify({ outputPath: verified }, null, 2), 'utf8');
  await fsp.rename(temp, OUTPUT_CONFIG_FILE);
  configuredOutput = verified;
  OUTPUT = verified;
  outputAvailable = true;
  outputWarning = '';
  return outputLocationInfo();
}

async function loadOutputLocation() {
  configuredOutput = DEFAULT_OUTPUT;
  try {
    const saved = JSON.parse(await fsp.readFile(OUTPUT_CONFIG_FILE, 'utf8'));
    if (saved && saved.outputPath) configuredOutput = path.resolve(String(saved.outputPath));
  } catch (error) {
    if (error.code !== 'ENOENT') outputWarning = '输出位置设置无法读取，已暂时使用默认位置';
  }
  await refreshOutputAvailability();
}

async function refreshOutputAvailability() {
  try {
    OUTPUT = await verifyOutputDirectory(configuredOutput);
    outputAvailable = true;
    outputWarning = '';
  } catch (error) {
    OUTPUT = await verifyOutputDirectory(DEFAULT_OUTPUT);
    outputAvailable = false;
    outputWarning = `原保存位置暂时不可用，当前成片将保存到默认位置：${OUTPUT}`;
  }
  return outputLocationInfo();
}

function captureProcess(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: false, cwd: options.cwd, env: options.env || process.env });
    let stdout = '';
    let stderr = '';
    const timer = options.timeoutMs ? setTimeout(() => {
      stderr += `\n运行超时（${Math.round(options.timeoutMs / 60000)}分钟）`;
      child.kill('SIGTERM');
    }, options.timeoutMs) : null;
    child.stdout.on('data', value => { stdout += value.toString(); });
    child.stderr.on('data', value => { stderr += value.toString(); });
    child.on('error', reject);
    child.on('close', code => {
      if (timer) clearTimeout(timer);
      resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
}

async function chooseOutputDirectory() {
  if (process.platform === 'win32') {
    const current = String(OUTPUT).replace(/'/g, "''");
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$OutputEncoding = [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)',
      '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
      "$dialog.Description = 'Select video output folder'",
      `$dialog.SelectedPath = '${current}'`,
      "if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dialog.SelectedPath }"
    ].join('; ');
    const result = await captureProcess('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', script]);
    if (!result.stdout) return null;
    return result.stdout.split(/\r?\n/).filter(Boolean).pop();
  }
  if (process.platform === 'darwin') {
    const result = await captureProcess('osascript', ['-e', 'POSIX path of (choose folder with prompt "选择成片保存位置")']);
    if (!result.stdout) return null;
    return result.stdout.replace(/\/$/, '');
  }
  const result = await captureProcess('zenity', ['--file-selection', '--directory', '--title=选择成片保存位置']);
  if (!result.stdout) return null;
  return result.stdout;
}

function validWorkspaceId(value) {
  const id = String(value || '').trim();
  if (!id || id.length > 64 || !/^[\w\-\u4e00-\u9fff]+$/u.test(id) || id === '.' || id === '..') throw new Error('产品工作区名称只能包含中文、字母、数字、下划线或短横线');
  return id;
}

function setWorkspacePaths(id) {
  activeWorkspaceId = validWorkspaceId(id);
  const root = path.join(WORKSPACES_ROOT, activeWorkspaceId);
  LIBRARY = path.join(root, '素材库');
  VIRAL_LIBRARY = path.join(root, '爆款素材库');
  NORMAL_GROUPS_MARKER = path.join(LIBRARY, '.groups-initialized');
  NORMAL_GROUP_ORDER_FILE = path.join(root, '模块顺序.json');
  return root;
}

async function ensureWorkspaceMeta(id, name = '') {
  const root = path.join(WORKSPACES_ROOT, validWorkspaceId(id));
  await fsp.mkdir(root, { recursive: true });
  const metaFile = path.join(root, '工作区.json');
  try { return JSON.parse(await fsp.readFile(metaFile, 'utf8')); }
  catch {
    const meta = { id, name: String(name || (id === 'default' ? '默认产品' : id)).slice(0, 50), createdAt: new Date().toISOString() };
    await fsp.writeFile(metaFile, JSON.stringify(meta, null, 2), 'utf8');
    return meta;
  }
}

async function listWorkspaces() {
  await fsp.mkdir(WORKSPACES_ROOT, { recursive: true });
  await ensureWorkspaceMeta('default', '默认产品');
  const entries = (await fsp.readdir(WORKSPACES_ROOT, { withFileTypes: true })).filter(item => item.isDirectory());
  const items = [];
  for (const entry of entries) {
    try {
      const meta = await ensureWorkspaceMeta(entry.name);
      items.push({ ...meta, active: entry.name === activeWorkspaceId });
    } catch {}
  }
  return items.sort((a, b) => Number(b.active) - Number(a.active) || String(a.name).localeCompare(String(b.name), 'zh-CN'));
}

async function activateWorkspace(id, persist = true) {
  const root = setWorkspacePaths(id);
  await ensureWorkspaceMeta(activeWorkspaceId);
  await ensureFolders();
  mediaProbeCache.clear();
  if (persist) {
    await fsp.mkdir(DATA_ROOT, { recursive: true });
    await fsp.writeFile(ACTIVE_WORKSPACE_FILE, JSON.stringify({ id: activeWorkspaceId }, null, 2), 'utf8');
  }
  return { id: activeWorkspaceId, root, library: LIBRARY };
}

async function createWorkspace(inputName) {
  const name = String(inputName || '').trim();
  if (!name || name.length > 50) throw new Error('请输入1到50个字符的产品名称');
  const base = name.replace(/[^\w\-\u4e00-\u9fff]+/gu, '-').replace(/^-+|-+$/g, '') || `产品-${Date.now()}`;
  let id = validWorkspaceId(base);
  let counter = 2;
  while (fs.existsSync(path.join(WORKSPACES_ROOT, id))) id = validWorkspaceId(`${base}-${counter++}`);
  await ensureWorkspaceMeta(id, name);
  await activateWorkspace(id);
  return { id, name, active: true };
}

async function loadActiveWorkspace() {
  let id = 'default';
  try { id = JSON.parse(await fsp.readFile(ACTIVE_WORKSPACE_FILE, 'utf8')).id || id; } catch {}
  try { await activateWorkspace(id, false); }
  catch { await activateWorkspace('default', false); }
}

async function ensureFolders() {
  await fsp.mkdir(PUBLIC, { recursive: true });
  await fsp.mkdir(OUTPUT, { recursive: true });
  await fsp.mkdir(LIBRARY, { recursive: true });
  try {
    await fsp.access(NORMAL_GROUPS_MARKER);
  } catch {
    const existingGroups = (await fsp.readdir(LIBRARY, { withFileTypes: true })).filter(item => item.isDirectory());
    if (!existingGroups.length) {
      for (const name of NORMAL_GROUPS) await fsp.mkdir(path.join(LIBRARY, name), { recursive: true });
    }
    await fsp.writeFile(NORMAL_GROUPS_MARKER, 'V3 product workspace initialized\n', 'utf8');
  }
  for (const name of VIRAL_GROUPS) {
    await fsp.mkdir(path.join(VIRAL_LIBRARY, name), { recursive: true });
  }
}

function validateGroupName(value) {
  const name = String(value || '').trim();
  if (!name || name.length > 60 || name === '.' || name === '..' || /[\\/:*?"<>|\x00-\x1f]/.test(name) || /[. ]$/.test(name)) {
    throw new Error('模块名称需为1到60个字符，不能包含 \\ / : * ? " < > |');
  }
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) throw new Error('这个名称是 Windows 保留名称，请换一个');
  return name;
}

async function normalGroupNames() {
  await ensureFolders();
  return (await fsp.readdir(LIBRARY, { withFileTypes: true }))
    .filter(item => item.isDirectory())
    .map(item => item.name)
    .sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

async function readNormalGroupOrder(names) {
  if (!Array.isArray(names)) names = await normalGroupNames();
  try {
    const saved = JSON.parse(await fsp.readFile(NORMAL_GROUP_ORDER_FILE, 'utf8'));
    if (!Array.isArray(saved)) throw new Error('invalid');
    const available = new Set(names);
    return [...saved.filter(name => available.delete(name)), ...names.filter(name => available.has(name))];
  } catch {
    return [...names];
  }
}

async function writeNormalGroupOrder(names) {
  const temp = `${NORMAL_GROUP_ORDER_FILE}.${randomUUID()}.tmp`;
  await fsp.writeFile(temp, JSON.stringify(names, null, 2), 'utf8');
  await fsp.rename(temp, NORMAL_GROUP_ORDER_FILE);
}

async function reorderNormalGroups(inputNames) {
  const existing = await normalGroupNames();
  const names = Array.isArray(inputNames) ? inputNames.map(String) : [];
  if (names.length !== existing.length || new Set(names).size !== existing.length || names.some(name => !existing.includes(name))) {
    throw new Error('模块顺序数据不完整，请刷新页面后重试');
  }
  await writeNormalGroupOrder(names);
  return names;
}

async function createNormalGroup(inputName) {
  const existing = await normalGroupNames();
  const order = await readNormalGroupOrder(existing);
  let name = validateGroupName(inputName);
  if (!/^\d+_/.test(name)) {
    const next = existing.reduce((max, item) => Math.max(max, Number((item.match(/^(\d+)_/) || [])[1]) || 0), 0) + 1;
    name = `${String(next).padStart(2, '0')}_${name}`;
  }
  const target = path.join(LIBRARY, name);
  try { await fsp.access(target); throw new Error('这个模块已经存在'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  await fsp.mkdir(target);
  await writeNormalGroupOrder([...order, name]);
  return { name, path: target };
}

async function renameNormalGroup(inputName, inputNewName) {
  const name = validateGroupName(inputName);
  let newName = validateGroupName(inputNewName);
  const groups = await normalGroupNames();
  if (!groups.includes(name)) throw new Error('没有找到这个模块');
  if (!/^\d+_/.test(newName)) {
    const prefix = (name.match(/^(\d+)_/) || [])[1];
    if (prefix) newName = `${prefix}_${newName}`;
  }
  if (name === newName) return { name: newName, path: path.join(LIBRARY, newName) };
  if (groups.includes(newName)) throw new Error('新模块名称已经存在');
  await fsp.rename(path.join(LIBRARY, name), path.join(LIBRARY, newName));
  await writeNormalGroupOrder((await readNormalGroupOrder(groups)).map(item => item === name ? newName : item));
  return { name: newName, path: path.join(LIBRARY, newName) };
}

async function deleteNormalGroup(inputName) {
  const name = validateGroupName(inputName);
  const groups = await scanLibrary();
  const group = groups.find(item => item.name === name);
  if (!group) throw new Error('没有找到这个模块');
  await removePath(group.path, { recursive: true, force: false });
  await writeNormalGroupOrder((await readNormalGroupOrder(groups.map(item => item.name))).filter(item => item !== name));
  return { deleted: true, name, deletedFiles: group.files.length };
}

async function resetNormalLibrary() {
  if (state.running || state.stopping) throw new Error('请先终止当前生成任务，再重置素材库');
  await ensureFolders();
  const groups = await scanLibrary();
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(RESET_BACKUP_ROOT, timestamp);
  let movedFiles = 0;
  if (groups.length) await fsp.mkdir(backupDir, { recursive: true });
  for (const group of groups) {
    movedFiles += group.files.length;
    await fsp.rename(group.path, path.join(backupDir, group.name));
  }
  for (const name of NORMAL_GROUPS) await fsp.mkdir(path.join(LIBRARY, name), { recursive: true });
  await writeNormalGroupOrder([...NORMAL_GROUPS]);
  mediaProbeCache.clear();
  return { reset: true, movedGroups: groups.length, movedFiles, backupDir: groups.length ? backupDir : '' };
}

async function readHistory() {
  await ensureFolders();
  try {
    const value = JSON.parse(await fsp.readFile(HISTORY_FILE, 'utf8'));
    return Array.isArray(value) ? value : [];
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function writeHistory(items) {
  await ensureFolders();
  const temp = `${HISTORY_FILE}.${randomUUID()}.tmp`;
  await fsp.writeFile(temp, JSON.stringify(items.slice(0, 500), null, 2), 'utf8');
  await fsp.rename(temp, HISTORY_FILE);
}

async function appendHistory(entry) {
  const history = await readHistory();
  history.unshift(entry);
  await writeHistory(history);
}

async function previousSignatures(limit = 2000) {
  const history = await readHistory();
  return history.flatMap(item => Array.isArray(item.signatures) ? item.signatures : []).slice(0, limit);
}

async function ensureViralLibraryFolders(baseDir) {
  for (const name of VIRAL_GROUPS) await fsp.mkdir(path.join(baseDir, name), { recursive: true });
}

async function importV1Materials() {
  const candidates = [
    V2_DATA_ROOT,
    path.join(ROOT, '..', 'v2', 'data-v2'),
    V1_DATA_ROOT
  ];
  let imported = 0;
  const used = [];
  for (const base of candidates) {
    for (const item of [{ from: path.join(base, '素材库'), to: LIBRARY }, { from: path.join(base, '爆款素材库'), to: VIRAL_LIBRARY }]) {
      try {
        await fsp.access(item.from);
        await copyDirectoryMerge(item.from, item.to);
        imported++;
        used.push(base);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    if (imported) break;
  }
  if (!imported) throw new Error('没有找到可导入的V2或V1素材目录');
  return { imported, source: used[0], target: LIBRARY };
}

function viralLibraryPath(libraryId = 'default') {
  if (!libraryId || libraryId === 'default') return VIRAL_LIBRARY;
  const name = String(libraryId).trim();
  if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) throw new Error('素材库名称不合法');
  return path.join(VIRAL_LIBRARY, name);
}

function uniqueFilePath(dir, fileName) {
  const parsed = path.parse(fileName);
  let target = path.join(dir, fileName);
  let index = 2;
  while (fs.existsSync(target)) target = path.join(dir, `${parsed.name}-${index++}${parsed.ext}`);
  return target;
}

function localAccessUrls() {
  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : 3250;
  const urls = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const item of entries || []) {
      if (item.family === 'IPv4' && !item.internal) urls.push(`http://${item.address}:${port}`);
    }
  }
  return [...new Set(urls)];
}

async function listViralLibraries() {
  await ensureFolders();
  const entries = await fsp.readdir(VIRAL_LIBRARY, { withFileTypes: true });
  const libraries = [{ id: 'default', name: '默认素材库', path: VIRAL_LIBRARY }];
  for (const entry of entries.filter(item => item.isDirectory() && !VIRAL_GROUPS.includes(item.name)).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))) {
    const libraryDir = path.join(VIRAL_LIBRARY, entry.name);
    await ensureViralLibraryFolders(libraryDir);
    libraries.push({ id: entry.name, name: entry.name, path: libraryDir });
  }
  return libraries;
}

async function scanFolderLibrary(baseDir) {
  await ensureFolders();
  const entries = await fsp.readdir(baseDir, { withFileTypes: true });
  const groups = [];
  for (const entry of entries.filter(e => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))) {
    const dir = path.join(baseDir, entry.name);
    const files = (await fsp.readdir(dir, { withFileTypes: true }))
      .filter(f => f.isFile() && VIDEO_EXTS.has(path.extname(f.name).toLowerCase()))
      .map(f => ({ name: f.name, path: path.join(dir, f.name) }));
    groups.push({ name: entry.name, path: dir, files });
  }
  return groups;
}

async function scanLibrary() {
  const groups = await scanFolderLibrary(LIBRARY);
  const order = await readNormalGroupOrder(groups.map(group => group.name));
  const positions = new Map(order.map((name, index) => [name, index]));
  return groups.sort((a, b) => (positions.has(a.name) ? positions.get(a.name) : Number.MAX_SAFE_INTEGER) - (positions.has(b.name) ? positions.get(b.name) : Number.MAX_SAFE_INTEGER));
}
async function scanViralLibrary(libraryId = 'default') {
  const baseDir = viralLibraryPath(libraryId);
  await ensureViralLibraryFolders(baseDir);
  return (await scanFolderLibrary(baseDir)).filter(group => VIRAL_GROUPS.includes(group.name));
}

async function listOutputs() {
  await ensureFolders();
  const files = [];
  async function walk(dir) {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    for (const item of entries) {
      const target = path.join(dir, item.name);
      if (item.isDirectory()) await walk(target);
      else if (item.isFile() && path.extname(item.name).toLowerCase() === '.mp4') {
        const stats = await fsp.stat(target);
        const relative = path.relative(OUTPUT, target);
        files.push({ name: item.name, folder: path.dirname(relative), size: stats.size, modified: stats.mtime.toISOString(), url: `/api/download?file=${encodeURIComponent(relative)}` });
      }
    }
  }
  await walk(OUTPUT);
  return files.sort((a, b) => b.modified.localeCompare(a.modified));
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let value = n;
    for (let k = 0; k < 8; k++) value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
    table[n] = value >>> 0;
  }
  return table;
})();

function crc32Update(crc, chunk) {
  let value = crc;
  for (const byte of chunk) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  return value >>> 0;
}

function dosDateTime(value) {
  const date = new Date(value);
  const year = Math.max(1980, date.getFullYear());
  return {
    time: ((date.getHours() & 31) << 11) | ((date.getMinutes() & 63) << 5) | ((Math.floor(date.getSeconds() / 2)) & 31),
    date: (((year - 1980) & 127) << 9) | (((date.getMonth() + 1) & 15) << 5) | (date.getDate() & 31)
  };
}

async function writeChunk(stream, chunk) {
  if (!stream.write(chunk)) await new Promise(resolve => stream.once('drain', resolve));
}

async function streamOutputsZip(res) {
  const outputs = await listOutputs();
  if (!outputs.length) return json(res, 404, { error: '还没有可以下载的成片' });
  const snapshot = [];
  for (const item of outputs) {
    const relative = path.normalize(path.join(item.folder === '.' ? '' : item.folder, item.name));
    const target = path.resolve(OUTPUT, relative);
    if (!target.startsWith(`${path.resolve(OUTPUT)}${path.sep}`)) continue;
    const stats = await fsp.stat(target);
    if (stats.size > 0xffffffff) throw new Error(`“${item.name}”超过4GB，暂不能加入一键下载包`);
    snapshot.push({ target, relative: relative.split(path.sep).join('/'), stats });
  }
  const now = new Date();
  const stamp = `${String(now.getMonth() + 1).padStart(2, '0')}.${String(now.getDate()).padStart(2, '0')}`;
  res.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`${stamp}-全部成片.zip`)}`,
    'Cache-Control': 'no-store'
  });
  let offset = 0;
  const central = [];
  for (const item of snapshot) {
    const name = Buffer.from(item.relative, 'utf8');
    const { time, date } = dosDateTime(item.stats.mtime);
    const localOffset = offset;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0808, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt16LE(name.length, 26);
    await writeChunk(res, local);
    await writeChunk(res, name);
    offset += local.length + name.length;
    let crc = 0xffffffff;
    let size = 0;
    for await (const chunk of fs.createReadStream(item.target)) {
      crc = crc32Update(crc, chunk);
      size += chunk.length;
      await writeChunk(res, chunk);
    }
    crc = (crc ^ 0xffffffff) >>> 0;
    offset += size;
    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(0x08074b50, 0);
    descriptor.writeUInt32LE(crc, 4);
    descriptor.writeUInt32LE(size, 8);
    descriptor.writeUInt32LE(size, 12);
    await writeChunk(res, descriptor);
    offset += descriptor.length;
    central.push({ name, time, date, crc, size, localOffset });
  }
  const centralOffset = offset;
  for (const item of central) {
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0808, 8);
    header.writeUInt16LE(0, 10);
    header.writeUInt16LE(item.time, 12);
    header.writeUInt16LE(item.date, 14);
    header.writeUInt32LE(item.crc, 16);
    header.writeUInt32LE(item.size, 20);
    header.writeUInt32LE(item.size, 24);
    header.writeUInt16LE(item.name.length, 28);
    header.writeUInt32LE(item.localOffset, 42);
    await writeChunk(res, header);
    await writeChunk(res, item.name);
    offset += header.length + item.name.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(offset - centralOffset, 12);
  end.writeUInt32LE(centralOffset, 16);
  res.end(end);
}

function applySelection(groups, selectedPaths) {
  if (!Array.isArray(selectedPaths)) return groups;
  const selected = new Set(selectedPaths.map(item => path.normalize(String(item))));
  return groups.map(group => ({
    ...group,
    files: group.files.filter(file => selected.has(path.normalize(file.path)))
  }));
}

function shuffled(items) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function clipSignature(clips) {
  return clips.map(clip => `${clip.group || ''}/${clip.name}`);
}

function compositionSimilarity(left, right) {
  if (!left || !left.length || !right || !right.length) return 0;
  const length = Math.max(left.length, right.length);
  const samePosition = left.filter((item, index) => item === right[index]).length;
  const rightPool = [...right];
  let overlap = 0;
  for (const item of left) {
    const index = rightPool.indexOf(item);
    if (index >= 0) {
      overlap++;
      rightPool.splice(index, 1);
    }
  }
  return Math.round((samePosition / length) * 70 + (overlap / length) * 30);
}

function makePlan(groups, count, options = {}, historySignatures = []) {
  const usable = groups.filter(g => g.files.length);
  if (!usable.length) throw new Error('素材库中还没有视频');
  const differenceLevel = ['basic', 'balanced', 'high'].includes(options.differenceLevel) ? options.differenceLevel : 'balanced';
  const threshold = { basic: 99, balanced: 65, high: 40 }[differenceLevel];
  const maxUsage = Math.max(0, Number(options.maxUsagePerClip) || 0);
  const seen = new Set();
  const candidates = [];
  const randomizeGroupOrder = Boolean(options.randomizeGroupOrder);
  const multiplySafe = (value, factor) => Math.min(Number.MAX_SAFE_INTEGER, value * factor);
  const orderVariants = randomizeGroupOrder ? usable.reduce((value, _, index) => multiplySafe(value, index + 1), 1) : 1;
  const theoretical = usable.reduce((value, group) => multiplySafe(value, group.files.length), orderVariants);
  const desiredPool = Math.min(Math.max(count * 120, 1200), 30000, Math.max(1, theoretical));
  let attempts = 0;
  while (candidates.length < desiredPool && attempts < Math.max(2000, desiredPool * 20)) {
    attempts++;
    const orderedGroups = randomizeGroupOrder ? shuffled(usable) : usable;
    const clips = orderedGroups.map(group => ({ ...group.files[Math.floor(Math.random() * group.files.length)], group: group.name }));
    const key = clips.map(c => c.path).join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    const signature = clipSignature(clips);
    const historicalSimilarity = historySignatures.reduce((max, item) => Math.max(max, compositionSimilarity(signature, item)), 0);
    candidates.push({ clips, signature, historicalSimilarity });
  }
  candidates.sort((a, b) => a.historicalSimilarity - b.historicalSimilarity);
  const jobs = [];
  const usage = new Map();
  const choose = (strictSimilarity, strictUsage) => {
    for (const candidate of candidates) {
      if (jobs.length >= count || candidate.chosen) continue;
      const batchSimilarity = jobs.reduce((max, job) => Math.max(max, compositionSimilarity(candidate.signature, job.signature)), 0);
      const similarity = Math.max(candidate.historicalSimilarity, batchSimilarity);
      if (strictSimilarity && similarity > threshold) continue;
      if (strictUsage && maxUsage && candidate.clips.some(clip => (usage.get(clip.path) || 0) >= maxUsage)) continue;
      candidate.chosen = true;
      candidate.clips.forEach(clip => usage.set(clip.path, (usage.get(clip.path) || 0) + 1));
      jobs.push({ id: randomUUID(), index: jobs.length + 1, clips: candidate.clips, signature: candidate.signature, similarity, relaxed: similarity > threshold });
    }
  };
  choose(true, true);
  choose(false, true);
  choose(false, false);
  while (jobs.length < count && jobs.length) {
    const source = jobs[jobs.length % jobs.length];
    jobs.push({ ...source, id: randomUUID(), index: jobs.length + 1, similarity: 100, relaxed: true });
  }
  const average = jobs.length ? Math.round(jobs.reduce((sum, job) => sum + job.similarity, 0) / jobs.length) : 0;
  return {
    jobs,
    meta: {
      differenceLevel,
      threshold,
      averageSimilarity: average,
      highSimilarityCount: jobs.filter(job => job.similarity > threshold).length,
      theoretical,
      historyCompared: historySignatures.length,
      randomizeGroupOrder
    }
  };
}

function makeCustomPlan(groups, requestedJobs, options = {}, historySignatures = []) {
  const allowed = new Map();
  for (const group of groups) for (const file of group.files) allowed.set(path.normalize(file.path), { ...file, group: group.name });
  const rawJobs = Array.isArray(requestedJobs) ? requestedJobs.slice(0, 200) : [];
  if (!rawJobs.length) throw new Error('自定义组合为空，请重新预览组合');
  const differenceLevel = ['basic', 'balanced', 'high'].includes(options.differenceLevel) ? options.differenceLevel : 'balanced';
  const threshold = { basic: 99, balanced: 65, high: 40 }[differenceLevel];
  const jobs = [];
  for (const raw of rawJobs) {
    const paths = Array.isArray(raw.clips) ? raw.clips.map(item => path.normalize(String(item && item.path ? item.path : item))) : [];
    if (!paths.length || paths.length > 50) throw new Error('自定义组合包含无效素材数量');
    const clips = paths.map(item => allowed.get(item));
    if (clips.some(item => !item)) throw new Error('自定义组合包含未选择或已经移动的素材，请重新预览');
    const signature = clipSignature(clips);
    const historicalSimilarity = historySignatures.reduce((max, item) => Math.max(max, compositionSimilarity(signature, item)), 0);
    const batchSimilarity = jobs.reduce((max, job) => Math.max(max, compositionSimilarity(signature, job.signature)), 0);
    const similarity = Math.max(historicalSimilarity, batchSimilarity);
    jobs.push({ id: randomUUID(), index: jobs.length + 1, clips, signature, similarity, relaxed: similarity > threshold, manual: true });
  }
  const average = jobs.length ? Math.round(jobs.reduce((sum, job) => sum + job.similarity, 0) / jobs.length) : 0;
  return {
    jobs,
    meta: {
      differenceLevel,
      threshold,
      averageSimilarity: average,
      highSimilarityCount: jobs.filter(job => job.similarity > threshold).length,
      theoretical: jobs.length,
      historyCompared: historySignatures.length,
      customized: true
    }
  };
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', d => { stderr = (stderr + d.toString()).slice(-12000); });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error(stderr || `${cmd} 退出码 ${code}`)));
  });
}

function renderPausedError() {
  const error = new Error('生成任务已暂停，继续后会重新生成当前这条视频');
  error.code = 'RENDER_PAUSED';
  return error;
}

function renderCancelledError() {
  const error = new Error('生成任务已终止');
  error.code = 'RENDER_CANCELLED';
  return error;
}

function runRenderCommand(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    activeRenderProcess = child;
    let stderr = '';
    let settled = false;
    child.stderr.on('data', value => { stderr = (stderr + value.toString()).slice(-12000); });
    child.on('error', error => {
      if (activeRenderProcess === child) activeRenderProcess = null;
      if (!settled) { settled = true; reject(error); }
    });
    child.on('close', code => {
      if (activeRenderProcess === child) activeRenderProcess = null;
      if (settled) return;
      settled = true;
      if (code === 0) {
        pauseRequested = false;
        resolve();
      } else if (cancelRequested) {
        reject(renderCancelledError());
      } else if (pauseRequested || state.paused) {
        reject(renderPausedError());
      } else {
        reject(new Error(stderr || `${cmd} 退出码 ${code}`));
      }
    });
  });
}

function interruptActiveRender(reason = 'pause') {
  if (!activeRenderProcess) return false;
  const child = activeRenderProcess;
  if (reason === 'cancel') cancelRequested = true;
  else pauseRequested = true;
  try { child.kill('SIGTERM'); } catch {}
  if (process.platform === 'win32' && child.pid) {
    try { spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); } catch {}
  }
  return true;
}

function rateValue(value) {
  const parts = String(value || '').split('/').map(Number);
  return parts.length === 2 && parts[1] ? parts[0] / parts[1] : Number(value) || 0;
}

async function probeForFastConcat(file) {
  let stats;
  try { stats = await fsp.stat(file); } catch { return null; }
  const key = `${stats.size}:${stats.mtimeMs}`;
  const cached = mediaProbeCache.get(file);
  if (cached && cached.key === key) return cached.value;
  const value = (async () => {
    const result = await captureProcess(FFPROBE_BIN, ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height,pix_fmt,r_frame_rate,time_base,sample_rate,channels,channel_layout', '-of', 'json', file]);
    if (result.code !== 0 || !result.stdout) return null;
    try {
      const streams = JSON.parse(result.stdout).streams || [];
      const video = streams.find(stream => stream.codec_type === 'video');
      const audio = streams.find(stream => stream.codec_type === 'audio') || null;
      return video ? { video, audio } : null;
    } catch { return null; }
  })();
  mediaProbeCache.set(file, { key, value });
  return value;
}

async function canFastConcat(clips, width, height, fps) {
  const media = await Promise.all(clips.map(clip => probeForFastConcat(clip.path)));
  if (media.some(item => !item || !item.audio)) return false;
  const first = media[0];
  if (first.video.codec_name !== 'h264' || first.audio.codec_name !== 'aac') return false;
  if (Number(first.video.width) !== width || Number(first.video.height) !== height || Math.abs(rateValue(first.video.r_frame_rate) - fps) > 0.02) return false;
  const signature = item => JSON.stringify([
    item.video.codec_name, item.video.width, item.video.height, item.video.pix_fmt, item.video.r_frame_rate, item.video.time_base,
    item.audio.codec_name, item.audio.sample_rate, item.audio.channels, item.audio.channel_layout, item.audio.time_base
  ]);
  const expected = signature(first);
  return media.every(item => signature(item) === expected);
}

function concatListPath(file) {
  return String(file).replace(/\\/g, '/').replace(/'/g, "'\\''");
}

async function tryFastConcat(job, outFile, width, height, fps) {
  if (!(await canFastConcat(job.clips, width, height, fps))) return false;
  if (cancelRequested || !state.running) throw renderCancelledError();
  if (state.paused) throw renderPausedError();
  const listFile = path.join(path.dirname(outFile), `.video-fission-concat-${randomUUID()}.txt`);
  await fsp.writeFile(listFile, job.clips.map(clip => `file '${concatListPath(clip.path)}'`).join('\n'), 'utf8');
  state.current = `智能无损直拼第 ${job.index} 条：无需重新编码`;
  try {
    await runRenderCommand(FFMPEG_BIN, ['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', '-fflags', '+genpts', '-avoid_negative_ts', 'make_zero', '-movflags', '+faststart', outFile]);
    return true;
  } catch (error) {
    await removePath(outFile, { force: true }).catch(() => {});
    if (error.code === 'RENDER_PAUSED') throw error;
    return false;
  } finally {
    await removePath(listFile, { force: true }).catch(() => {});
  }
}

async function analyzePreflight(groups, count) {
  const usable = groups.filter(group => group.files.length);
  const warnings = groups.filter(group => !group.files.length).map(group => `${group.name} 没有可用素材，本次会跳过`);
  await refreshOutputAvailability();
  if (!outputAvailable && outputWarning) warnings.push(outputWarning);
  const blockers = [];
  if (!usable.length) blockers.push('没有可用于生成的视频素材');
  let ffmpegReady = true;
  try { await run(FFMPEG_BIN, ['-version']); } catch { ffmpegReady = false; blockers.push('FFmpeg 渲染引擎不可用'); }
  let freeBytes = 0;
  try {
    if (!fsp.statfs) throw new Error('statfs unavailable');
    const disk = await fsp.statfs(OUTPUT);
    freeBytes = disk.bavail * disk.bsize;
    const estimated = Math.max(1, count) * 150 * 1024 * 1024;
    if (freeBytes < estimated) warnings.push(`磁盘空间可能不足，建议至少预留 ${Math.ceil(estimated / 1024 / 1024 / 1024)} GB`);
  } catch {}
  return {
    ok: !blockers.length,
    blockers,
    warnings,
    ffmpegReady,
    usableGroups: usable.length,
    clips: usable.reduce((sum, group) => sum + group.files.length, 0),
    freeBytes
  };
}

async function waitIfPaused() {
  while (state.paused && state.running) await new Promise(resolve => setTimeout(resolve, 400));
}

async function hasAudio(file) {
  const media = await probeForFastConcat(file);
  return Boolean(media && media.audio);
}

async function optimizedCachePath(file, settings, workspaceId = activeWorkspaceId) {
  const stats = await fsp.stat(file);
  const spec = `${Number(settings.width) || 1080}x${Number(settings.height) || 1920}-${Number(settings.fps) || 30}`;
  const hash = crypto.createHash('sha1').update(`${path.resolve(file)}|${stats.size}|${stats.mtimeMs}|${spec}`).digest('hex');
  return path.join(CACHE_ROOT, workspaceId, spec, `${hash}.mp4`);
}

async function preprocessClip(file, settings, workspaceId = activeWorkspaceId) {
  const outFile = await optimizedCachePath(file, settings, workspaceId);
  try { await fsp.access(outFile); return { file: outFile, skipped: true }; } catch {}
  await fsp.mkdir(path.dirname(outFile), { recursive: true });
  const temp = `${outFile}.${randomUUID()}.tmp.mp4`;
  const width = Number(settings.width) || 1080;
  const height = Number(settings.height) || 1920;
  const fps = Number(settings.fps) || 30;
  const filter = `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black,fps=${fps},setsar=1`;
  const audio = await hasAudio(file);
  const args = ['-y', '-i', file];
  if (!audio) args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000');
  args.push('-vf', filter);
  if (!audio) args.push('-map', '0:v:0', '-map', '1:a:0', '-shortest');
  args.push('-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-movflags', '+faststart', temp);
  try {
    await runRenderCommand(FFMPEG_BIN, args);
    await fsp.rename(temp, outFile);
    mediaProbeCache.delete(file);
    return { file: outFile, skipped: false };
  } catch (error) {
    await removePath(temp, { force: true }).catch(() => {});
    throw error;
  }
}

async function optimizeCurrentWorkspace(settings) {
  if (state.running || state.stopping) throw new Error('请等待当前生成任务结束后再优化素材');
  if (cacheState.running) throw new Error('素材优化正在进行中');
  const workspaceId = activeWorkspaceId;
  const groups = await scanLibrary();
  const files = groups.flatMap(group => group.files.map(file => file.path));
  Object.assign(cacheState, { running: true, total: files.length, done: 0, skipped: 0, failed: 0, current: '', error: '', workspaceId });
  for (const file of files) {
    cacheState.current = path.basename(file);
    try {
      const result = await preprocessClip(file, settings, workspaceId);
      if (result.skipped) cacheState.skipped++;
      cacheState.done++;
    } catch (error) {
      cacheState.failed++;
      cacheState.error = error.message || String(error);
    }
  }
  cacheState.running = false;
  cacheState.current = '';
  return { ...cacheState };
}

async function resolveCachedJobs(jobs, settings, workspaceId) {
  return Promise.all(jobs.map(async job => ({
    ...job,
    clips: await Promise.all(job.clips.map(async clip => {
      try {
        const cached = await optimizedCachePath(clip.path, settings, workspaceId || activeWorkspaceId);
        await fsp.access(cached);
        return { ...clip, originalPath: clip.path, path: cached, cached: true };
      } catch { return clip; }
    }))
  })));
}

function cleanFilePart(value, fallback = '') {
  return String(value || fallback).replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').replace(/[. ]+$/g, '').trim().slice(0, 40);
}

function outputNaming(settings, datePart) {
  const now = new Date();
  const actualDate = datePart || `${String(now.getMonth() + 1).padStart(2, '0')}.${String(now.getDate()).padStart(2, '0')}`;
  const naming = settings.naming || {};
  const owner = cleanFilePart(naming.owner, '未命名');
  const product = cleanFilePart(naming.product, '未分类');
  return { datePart: actualDate, owner, product, prefix: [actualDate, owner, product, '裂变'].join('-') };
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function assignContinuousOutputIndexes(jobs, settings) {
  const naming = outputNaming(settings);
  const outputDir = path.join(OUTPUT, naming.datePart, naming.product, naming.owner);
  await fsp.mkdir(outputDir, { recursive: true });
  let maxIndex = 0;
  const pattern = new RegExp(`^${escapeRegExp(naming.prefix)}-(\\d+)(?:-|\\.|$)`, 'i');
  for (const name of await fsp.readdir(outputDir)) {
    const match = name.match(pattern);
    if (match) maxIndex = Math.max(maxIndex, Number(match[1]) || 0);
  }
  return jobs.map((job, position) => ({ ...job, outputIndex: maxIndex + position + 1, outputDate: naming.datePart }));
}

async function renderJob(job, settings) {
  const width = Number(settings.width) || 1080;
  const height = Number(settings.height) || 1920;
  const fps = Number(settings.fps) || 30;
  const resourceMode = ['low', 'balanced', 'fast'].includes(settings.resourceMode) ? settings.resourceMode : 'balanced';
  const transitionTypes = new Set(['fade', 'fadeblack', 'wipeleft', 'slideleft']);
  const transition = transitionTypes.has(settings.transition) && job.clips.length > 1 ? settings.transition : 'none';
  const performanceProfiles = {
    low: { decoderThreads: 1, filterThreads: 1, encoderThreads: 1, preset: 'superfast' },
    balanced: { decoderThreads: 2, filterThreads: 2, encoderThreads: Math.max(2, Math.min(4, os.cpus().length - 1)), preset: 'ultrafast' },
    fast: { decoderThreads: 0, filterThreads: 0, encoderThreads: 0, preset: 'ultrafast' }
  };
  const performance = performanceProfiles[resourceMode];
  const naming = outputNaming(settings, job.outputDate);
  let outputIndex = Number(job.outputIndex) || Number(job.index) || 1;
  let customBase = `${naming.prefix}-${String(outputIndex).padStart(3, '0')}`;
  const outputDir = path.join(OUTPUT, naming.datePart, naming.product, naming.owner);
  await fsp.mkdir(outputDir, { recursive: true });
  let outFile = path.join(outputDir, `${customBase}.mp4`);
  while (fs.existsSync(outFile)) {
    outputIndex++;
    customBase = `${naming.prefix}-${String(outputIndex).padStart(3, '0')}`;
    outFile = path.join(outputDir, `${customBase}.mp4`);
  }
  if (transition === 'none' && await tryFastConcat(job, outFile, width, height, fps)) return { file: outFile, mode: 'copy' };
  state.current = transition === 'none'
    ? `标准转码生成第 ${job.index} 条：正在统一画幅和音频`
    : `转场渲染第 ${job.index} 条：正在生成片段衔接`;
  const audioFlags = await Promise.all(job.clips.map(c => hasAudio(c.path)));
  const clipDurations = transition === 'none' ? [] : await Promise.all(job.clips.map(c => mediaDuration(c.path)));
  if (cancelRequested || !state.running) throw renderCancelledError();
  if (state.paused) throw renderPausedError();
  const args = ['-y'];
  job.clips.forEach((clip, i) => {
    if (performance.decoderThreads) args.push('-threads', String(performance.decoderThreads));
    args.push('-i', clip.path);
    if (!audioFlags[i]) args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000');
  });
  const filters = [];
  const concatInputs = [];
  let inputIndex = 0;
  job.clips.forEach((clip, i) => {
    const videoIndex = inputIndex++;
    const audioIndex = audioFlags[i] ? videoIndex : inputIndex++;
    filters.push(`[${videoIndex}:v]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black,fps=${fps},setsar=1,setpts=PTS-STARTPTS[v${i}]`);
    filters.push(`[${audioIndex}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS[a${i}]`);
    concatInputs.push(`[v${i}][a${i}]`);
  });
  if (transition === 'none') {
    filters.push(`${concatInputs.join('')}concat=n=${job.clips.length}:v=1:a=1[outv][outa]`);
  } else {
    const requestedDuration = Math.max(0.1, Math.min(1.5, Number(settings.transitionDuration) || 0.5));
    const transitionDuration = Math.max(0.1, Math.min(requestedDuration, ...clipDurations.map(value => Math.max(0.1, value / 3))));
    let videoLabel = 'v0';
    let audioLabel = 'a0';
    let timeline = clipDurations[0];
    for (let i = 1; i < job.clips.length; i++) {
      const nextVideo = `vx${i}`;
      const nextAudio = `ax${i}`;
      const offset = Math.max(0.01, timeline - transitionDuration);
      filters.push(`[${videoLabel}][v${i}]xfade=transition=${transition}:duration=${transitionDuration.toFixed(3)}:offset=${offset.toFixed(3)}[${nextVideo}]`);
      filters.push(`[${audioLabel}][a${i}]acrossfade=d=${transitionDuration.toFixed(3)}:c1=tri:c2=tri[${nextAudio}]`);
      videoLabel = nextVideo;
      audioLabel = nextAudio;
      timeline += clipDurations[i] - transitionDuration;
    }
    filters.push(`[${videoLabel}]null[outv]`, `[${audioLabel}]anull[outa]`);
  }
  if (performance.filterThreads) args.push('-filter_threads', String(performance.filterThreads), '-filter_complex_threads', String(performance.filterThreads));
  args.push('-filter_complex', filters.join(';'), '-map', '[outv]', '-map', '[outa]', '-c:v', 'libx264', '-preset', performance.preset, '-crf', String(settings.crf || 23));
  if (performance.encoderThreads) args.push('-threads', String(performance.encoderThreads));
  args.push('-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', outFile);
  try {
    await runRenderCommand(FFMPEG_BIN, args);
    return { file: outFile, mode: 'transcode' };
  } catch (error) {
    await removePath(outFile, { force: true }).catch(() => {});
    throw error;
  }
}

async function renderAll(jobs, settings, taskInfo = {}) {
  const taskId = taskInfo.id || randomUUID();
  const taskStartedMs = Date.now();
  cancelRequested = false;
  pauseRequested = false;
  jobs = await resolveCachedJobs(jobs, settings, taskInfo.workspaceId);
  jobs = await assignContinuousOutputIndexes(jobs, settings);
  Object.assign(state, {
    running: true,
    paused: false,
    stopping: false,
    cancelled: false,
    total: jobs.length,
    done: 0,
    failed: 0,
    queued: jobs.length,
    current: '',
    error: '',
    outputs: [],
    failedJobs: [],
    taskId,
    source: taskInfo.source || 'normal',
    taskName: [cleanFilePart(settings.naming && settings.naming.owner), cleanFilePart(settings.naming && settings.naming.product)].filter(Boolean).join(' · '),
    workspaceId: taskInfo.workspaceId || activeWorkspaceId,
    pendingTasks: taskQueue.length,
    etaSeconds: Math.ceil(jobs.length * recentSecondsPerJob),
    startedAt: new Date(taskStartedMs).toISOString(),
    similarityAverage: (taskInfo.meta && taskInfo.meta.averageSimilarity) || 0,
    fastCopied: 0,
    transcoded: 0
  });
  const startedAt = new Date().toISOString();
  let jobPosition = 0;
  while (jobPosition < jobs.length) {
    const job = jobs[jobPosition];
    await waitIfPaused();
    if (!state.running) break;
    state.current = `正在生成第 ${job.index} 条：${job.clips.map(c => c.name).join(' + ')}`;
    state.queued = Math.max(0, state.total - state.done - state.failed - 1);
    try {
      const output = await renderJob(job, settings);
      state.outputs.push(output.file);
      if (output.mode === 'copy') state.fastCopied++;
      else state.transcoded++;
      state.done++;
      recentSecondsPerJob = Math.max(1, (Date.now() - taskStartedMs) / 1000 / Math.max(1, state.done + state.failed));
      state.etaSeconds = Math.ceil(Math.max(0, state.total - state.done - state.failed) * recentSecondsPerJob);
      jobPosition++;
    } catch (error) {
      if (error.code === 'RENDER_CANCELLED') {
        state.cancelled = true;
        state.current = `任务已终止 · 已保留 ${state.done} 条完成成片`;
        break;
      }
      if (error.code === 'RENDER_PAUSED') {
        pauseRequested = false;
        if (!state.running) break;
        state.current = `已立即暂停 · 继续后会重新生成第 ${job.index} 条`;
        await waitIfPaused();
        continue;
      }
      state.failed++;
      recentSecondsPerJob = Math.max(1, (Date.now() - taskStartedMs) / 1000 / Math.max(1, state.done + state.failed));
      state.etaSeconds = Math.ceil(Math.max(0, state.total - state.done - state.failed) * recentSecondsPerJob);
      state.failedJobs.push({ ...job, error: String(error.message || error).slice(-800) });
      state.error = `有 ${state.failed} 条生成失败，可单独重试`;
      jobPosition++;
    }
  }
  state.running = false;
  state.paused = false;
  if (!state.cancelled) state.current = '';
  state.queued = 0;
  state.etaSeconds = 0;
  state.pendingTasks = taskQueue.length;
  await appendHistory({
    id: taskId,
    startedAt,
    finishedAt: new Date().toISOString(),
    source: taskInfo.source || 'normal',
    libraryId: taskInfo.libraryId || 'default',
    workspaceId: taskInfo.workspaceId || activeWorkspaceId,
    outputRoot: OUTPUT,
    naming: settings.naming || {},
    settings: { width: settings.width, height: settings.height, fps: settings.fps, transition: settings.transition || 'none', transitionDuration: settings.transitionDuration || 0.5, resourceMode: settings.resourceMode || 'balanced', fastCopied: state.fastCopied, transcoded: state.transcoded },
    differenceLevel: (taskInfo.options && taskInfo.options.differenceLevel) || 'balanced',
    options: taskInfo.options || {},
    similarityAverage: state.similarityAverage,
    total: state.total,
    done: state.done,
    failed: state.failed,
    cancelled: state.cancelled,
    outputs: state.outputs.map(file => path.relative(OUTPUT, file)),
    signatures: jobs.map(job => job.signature || clipSignature(job.clips)),
    jobs: jobs.map(job => ({ index: job.index, clips: job.clips.map(clip => ({ name: clip.name, path: clip.originalPath || clip.path, group: clip.group })) }))
  }).catch(error => { state.error = `${state.error ? `${state.error}；` : ''}历史记录保存失败：${error.message}`; });
}

function queuedTaskSummary(item, index) {
  return {
    id: item.taskInfo.id,
    position: index + 1,
    name: [item.settings.naming && item.settings.naming.owner, item.settings.naming && item.settings.naming.product].filter(Boolean).join(' · ') || '未命名任务',
    product: item.settings.naming && item.settings.naming.product || '',
    owner: item.settings.naming && item.settings.naming.owner || '',
    workspaceId: item.taskInfo.workspaceId,
    total: item.jobs.length,
    createdAt: item.createdAt,
    estimatedSeconds: Math.ceil(item.jobs.length * recentSecondsPerJob)
  };
}

function taskQueueSnapshot() {
  return taskQueue.map(queuedTaskSummary);
}

function launchRenderContext(context) {
  lastRenderContext = context;
  activeRenderPromise = renderAll(context.jobs, context.settings, context.taskInfo)
    .catch(error => { state.error = error.message || String(error); })
    .finally(() => {
      activeRenderPromise = null;
      state.stopping = false;
      const next = taskQueue.shift();
      state.pendingTasks = taskQueue.length;
      if (next) launchRenderContext(next);
    });
  return context.taskInfo.id;
}

function enqueueRenderContext(context) {
  context.createdAt = context.createdAt || new Date().toISOString();
  if (state.running || state.stopping || activeRenderPromise) {
    taskQueue.push(context);
    state.pendingTasks = taskQueue.length;
    return { queued: true, position: taskQueue.length, taskId: context.taskInfo.id };
  }
  launchRenderContext(context);
  return { queued: false, position: 0, taskId: context.taskInfo.id };
}

async function commandAvailable(command) {
  const locator = process.platform === 'win32' ? 'where.exe' : 'which';
  try { return (await captureProcess(locator, [command])).code === 0; } catch { return false; }
}

async function locateCommand(command) {
  const locator = process.platform === 'win32' ? 'where.exe' : 'which';
  try {
    const result = await captureProcess(locator, [command]);
    return result.code === 0 ? result.stdout.split(/\r?\n/).find(Boolean) || '' : '';
  } catch { return ''; }
}

async function localWhisperSetup() {
  const bundledBinary = process.platform === 'win32'
    ? path.join(ROOT, 'bin', 'whisper-cli.exe')
    : path.join(ROOT, 'bin', 'whisper-cli');
  const binary = process.env.WHISPER_BIN || (fs.existsSync(bundledBinary) ? bundledBinary : await locateCommand('whisper-cli'));
  const modelCandidates = [
    process.env.WHISPER_MODEL_PATH,
    path.join(ROOT, 'models', 'ggml-medium.bin'),
    path.join(ROOT, 'models', 'ggml-small.bin'),
    path.join(ROOT, 'models', 'ggml-base.bin'),
    path.join(DATA_ROOT, '语音识别模型', 'ggml-base.bin')
  ].filter(Boolean);
  const model = modelCandidates.find(candidate => fs.existsSync(candidate)) || '';
  return { binary, model, ready: Boolean(binary && model) };
}

async function voiceCapabilities() {
  const localWhisper = await localWhisperSetup();
  const whisperCpp = localWhisper.ready;
  const pythonWhisper = !(process.env.WHISPER_BIN && whisperCpp) && await commandAvailable('whisper');
  const systemTts = process.platform === 'darwin' || process.platform === 'win32' || await commandAvailable('espeak');
  const cloneReady = process.platform === 'darwin' && process.arch === 'arm64' && fs.existsSync(VOICE_CLONE_PYTHON) && fs.existsSync(VOICE_CLONE_SCRIPT);
  const subtitleFastReady = fs.existsSync(SUBTITLE_REMOVAL_PYTHON) && fs.existsSync(SUBTITLE_FAST_SCRIPT);
  const subtitleSttnReady = fs.existsSync(SUBTITLE_REMOVAL_PYTHON) && fs.existsSync(SUBTITLE_STTN_SCRIPT) && fs.existsSync(SUBTITLE_STTN_MODEL);
  const sttnRecommended = os.totalmem() >= 12 * 1024 * 1024 * 1024;
  return {
    asr: pythonWhisper ? 'whisper-python' : whisperCpp ? 'whisper-cpp' : 'manual',
    asrReady: pythonWhisper || whisperCpp,
    asrLabel: pythonWhisper ? 'Whisper Python' : whisperCpp ? `本地 Whisper ${path.basename(localWhisper.model).replace(/^ggml-|\.bin$/g, '')} 中文识别` : '手动文案 / 字幕导入',
    whisperBinary: whisperCpp ? localWhisper.binary : '',
    whisperModel: whisperCpp ? localWhisper.model : '',
    ttsReady: systemTts,
    ttsLabel: process.platform === 'darwin' ? 'macOS 系统中文配音' : process.platform === 'win32' ? 'Windows 系统配音' : systemTts ? 'eSpeak 配音' : '未检测到配音引擎',
    cloneReady,
    cloneLabel: cloneReady ? '本地原声克隆已就绪' : '本机尚未就绪',
    cloneModel: cloneReady ? VOICE_CLONE_MODEL : '',
    subtitleRemovalReady: subtitleFastReady,
    subtitleRemovalLabel: subtitleFastReady ? '极速字幕识别消除已就绪' : '字幕消除环境未安装',
    subtitleFastReady,
    subtitleSttnReady,
    sttnRecommended,
    note: pythonWhisper || whisperCpp ? '可以直接识别真实素材口播；保留原声只换字幕，或经授权后在本地克隆原声。' : '当前电脑未安装Whisper：可直接粘贴文案或导入TXT/SRT；保留原声模式仍可以产出正式成片。'
  };
}

async function voiceMaterials() {
  const normal = await scanLibrary();
  const viral = await scanViralLibrary('default');
  return [
    ...normal.flatMap(group => group.files.map(file => ({ ...file, group: group.name, source: 'normal' }))),
    ...viral.flatMap(group => group.files.map(file => ({ ...file, group: group.name, source: 'viral' })))
  ].map(file => ({
    ...file,
    isDemo: /演示|测试彩条|demo|test pattern/i.test(file.name),
    previewUrl: `/api/voice/material-preview?file=${encodeURIComponent(file.path)}`
  }));
}

async function resolveVoiceMaterial(inputPath) {
  const target = path.resolve(String(inputPath || ''));
  const item = (await voiceMaterials()).find(file => path.resolve(file.path) === target);
  if (!item) throw new Error('请从当前产品工作区选择素材');
  return item;
}

async function mediaDuration(file) {
  const result = await captureProcess(FFPROBE_BIN, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file]);
  const value = Number(result.stdout);
  return Number.isFinite(value) && value > 0 ? value : 10;
}

function demoTranscript(duration) {
  const samples = [
    '如果你也在找一个更省事的解决方案，先看完这段视频。',
    '这款产品的核心亮点，是操作简单、日常使用更方便。',
    '可以根据你的真实卖点，在这里修改成新的口播文案。'
  ];
  const part = duration / samples.length;
  return samples.map((text, index) => ({ start: Number((index * part).toFixed(2)), end: Number(((index + 1) * part).toFixed(2)), text, confidence: 0, demo: true }));
}

async function transcribeWithWhisper(file, taskDir, capabilities, glossary = '') {
  const wav = path.join(taskDir, 'speech-input.wav');
  const extracted = await captureProcess(FFMPEG_BIN, ['-y', '-i', file, '-vn', '-ac', '1', '-ar', '16000', wav]);
  if (extracted.code !== 0) throw new Error('无法提取素材音频');
  if (capabilities.asr === 'whisper-python') {
    const model = process.env.VOICE_WHISPER_MODEL || 'small';
    const result = await captureProcess('whisper', [wav, '--language', 'zh', '--model', model, '--output_format', 'json', '--output_dir', taskDir]);
    if (result.code !== 0) throw new Error(result.stderr || 'Whisper识别失败');
    const parsed = JSON.parse(await fsp.readFile(path.join(taskDir, 'speech-input.json'), 'utf8'));
    return (parsed.segments || []).map(item => ({ start: item.start, end: item.end, text: String(item.text || '').trim(), confidence: 1 }));
  }
  const prefix = 'whisper-result';
  const safeGlossary = String(glossary || '').replace(/[\r\n]+/g, '、').slice(0, 500);
  const prompt = `以下是简体中文普通话逐句字幕。专有词：${safeGlossary || '产品名称、使用方法'}`;
  const result = await captureProcess(capabilities.whisperBinary || 'whisper-cli', ['-m', path.relative(taskDir, capabilities.whisperModel || process.env.WHISPER_MODEL_PATH), '-f', path.basename(wav), '-l', 'zh', '--prompt', prompt, '-oj', '-of', prefix], { cwd: taskDir });
  if (result.code !== 0) throw new Error(result.stderr || 'Whisper.cpp识别失败');
  const parsed = JSON.parse(await fsp.readFile(path.join(taskDir, `${prefix}.json`), 'utf8'));
  const source = parsed.transcription || parsed.segments || [];
  return source.map(item => ({ start: Number(item.offsets?.from || item.start || 0) / (item.offsets ? 1000 : 1), end: Number(item.offsets?.to || item.end || 0) / (item.offsets ? 1000 : 1), text: String(item.text || '').trim(), confidence: 1 }));
}

const BUILTIN_VOICE_CORRECTIONS = [
  ['满着老公', '瞒着老公'], ['以太阳夫', '液态养肤'], ['太阳夫', '养肤'],
  ['呼吊是拍自己老的太慢了', '还在敷它，是怕自己老得太慢了'],
  ['随便服', '随便敷'], ['地州复', '一周敷'], ['账物', '敷膜'], ['同理人', '同龄人'],
  ['者精华软魔', '这款精华软膜'], ['者精华软膜', '这款精华软膜'],
  ['交源软魔', '胶原软膜'], ['交源软模', '胶原软膜'], ['胶源软魔', '胶原软膜'],
  ['软魔', '软膜'], ['软模', '软膜'], ['淡文', '淡纹'], ['断牙式', '断崖式'],
  ['她是积制', '它是紧致'], ['积制', '紧致'], ['抗照', '抗皱'], ['家保施', '加保湿'], ['加死亚', '加滋养'],
  ['保施加死亚', '保湿加滋养'], ['保施', '保湿'], ['体量', '提亮'], ['纹温路路', '纹路'],
  ['残丝', '蚕丝'], ['多太举振', '多肽矩阵'], ['贵加态', '贵妇肽']
];

function applyVoiceCorrections(value, correctionSpec = '') {
  let text = String(value || '');
  BUILTIN_VOICE_CORRECTIONS.forEach(([wrong, right]) => { text = text.split(wrong).join(right); });
  String(correctionSpec || '').split(/[，,；;\n]+/u).map(item => item.trim()).filter(Boolean).forEach(rule => {
    const separator = rule.includes('=>') ? '=>' : '=';
    const [wrong, ...rightParts] = rule.split(separator);
    const right = rightParts.join(separator).trim();
    if (wrong?.trim() && right) text = text.split(wrong.trim()).join(right);
  });
  return text;
}

function refineVoiceSubtitleSegments(input, correctionSpec = '') {
  const maxChars = 24;
  const prepared = (Array.isArray(input) ? input : []).map(item => {
    const start = Math.max(0, Number(item.start) || 0);
    const end = Math.max(start + 0.12, Number(item.end) || start + 0.12);
    const text = applyVoiceCorrections(item.text, correctionSpec)
      .replace(/\s+/g, ' ').replace(/([，。！？])\1+/gu, '$1').trim();
    return text ? { start, end, text, confidence: item.confidence ?? 1 } : null;
  }).filter(Boolean);
  const merged = prepared.reduce((result, item) => {
    const previous = result[result.length - 1];
    if (!previous) { result.push({ ...item }); return result; }
    const previousLength = previous.text.replace(/\s+/g, '').length;
    const itemLength = item.text.replace(/\s+/g, '').length;
    const combinedLength = previousLength + itemLength;
    const gap = item.start - previous.end;
    const previousDuration = previous.end - previous.start;
    const strongStop = /[。！？!?]$/u.test(previous.text);
    const shouldMerge = gap <= 0.65 && combinedLength <= maxChars && !strongStop
      && (previousLength < 11 || itemLength <= 5 || previousDuration < 1.45 || item.end - item.start < 0.55);
    if (shouldMerge) {
      const joiner = /[，、：；,;]$/u.test(previous.text) ? '' : (previousLength >= 8 && itemLength >= 6 ? '，' : '');
      previous.text = applyVoiceCorrections(`${previous.text}${joiner}${item.text}`, correctionSpec);
      previous.end = Math.max(previous.end, item.end);
    } else result.push({ ...item });
    return result;
  }, []);
  const refined = merged.flatMap(item => {
    const { start, end, text } = item;
    if (text.replace(/\s+/g, '').length <= maxChars) return [{ start, end, text, confidence: item.confidence ?? 1 }];
    const clauses = text.split(/(?<=[。！？!?；;，,])/u).map(value => value.trim()).filter(Boolean);
    const pieces = clauses.flatMap(clause => {
      if (clause.replace(/\s+/g, '').length <= maxChars) return [clause];
      const values = [];
      for (let cursor = 0; cursor < clause.length; cursor += 20) values.push(clause.slice(cursor, cursor + 20).trim());
      return values.filter(Boolean);
    });
    if (pieces.length <= 1) return [{ start, end, text, confidence: item.confidence ?? 1 }];
    const weights = pieces.map(value => Math.max(1, value.replace(/\s+/g, '').length));
    const total = weights.reduce((sum, value) => sum + value, 0);
    let cursor = start;
    return pieces.map((value, index) => {
      const pieceStart = cursor;
      cursor = index === pieces.length - 1 ? end : cursor + (end - start) * weights[index] / total;
      return { start: Number(pieceStart.toFixed(3)), end: Number(cursor.toFixed(3)), text: value, confidence: item.confidence ?? 1 };
    });
  });
  const compact = refined.reduce((result, item) => {
    const previous = result[result.length - 1];
    const length = item.text.replace(/\s+/g, '').length;
    const duration = item.end - item.start;
    if (previous && (length <= 4 || duration < 0.55) && `${previous.text}${item.text}`.replace(/\s+/g, '').length <= maxChars) {
      previous.text = `${previous.text}${item.text}`;
      previous.end = item.end;
    } else result.push({ ...item });
    return result;
  }, []);
  let timelineCursor = 0;
  return compact.map((item, index, items) => {
    const start = Math.max(timelineCursor, Number(item.start) || 0);
    const end = Math.max(start + 0.12, Number(item.end) || start + 0.12);
    timelineCursor = end;
    return {
      ...item,
      start: Number(start.toFixed(3)),
      end: Number(end.toFixed(3)),
      text: /[。！？!?，,]$/u.test(item.text) ? item.text : (index === items.length - 1 ? `${item.text}。` : `${item.text}，`)
    };
  });
}

function basicRewrite(text, style, suppliedSegments = []) {
  const normalized = Array.isArray(suppliedSegments) ? suppliedSegments.map((item, index) => ({
    index,
    start: Math.max(0, Number(item.start) || 0),
    end: Math.max(0, Number(item.end) || 0),
    text: String(item.text || '').replace(/\s+/g, ' ').trim()
  })).filter(item => item.text) : [];
  const fallback = String(text || '').split(/\n+/u).map(value => value.trim()).filter(Boolean).map((value, index) => ({ index, start: index, end: index + 1, text: value }));
  const scenes = normalized.length ? normalized : fallback;
  if (!scenes.length) throw new Error('请先输入或识别口播文案');
  const opening = {
    hook: ['先别划走！', '很多人还不知道，', '如果你正好需要这个，'],
    concise: ['', '重点就一个：', '简单说，'],
    natural: ['说真的，', '我用了一段时间后发现，', '这个我得跟你们说一下，']
  }[style] || ['先别划走！', '很多人还不知道，', '如果你正好需要这个，'];
  const rewriteScene = (source, sceneIndex, variantIndex) => {
    let value = source.replace(/^(?:大家好|家人们|今天给大家分享)[，,！!。]*/u, '');
    if (style === 'concise') {
      const sentences = value.split(/(?<=[。！？!?；;])/u).filter(Boolean);
      value = sentences[0] || value;
      const maxLength = Math.max(10, Math.ceil(source.length * [0.86, 0.75, 0.68][variantIndex]));
      value = value.length > maxLength ? `${value.slice(0, maxLength).replace(/[，,、：:]$/u, '')}。` : value;
    }
    if (sceneIndex === 0) value = `${opening[variantIndex]}${value}`;
    return value.trim();
  };
  return [0, 1, 2].map(variantIndex => {
    const segments = scenes.map((scene, sceneIndex) => ({ ...scene, text: rewriteScene(scene.text, sceneIndex, variantIndex) }));
    return { id: variantIndex + 1, segments, text: segments.map(item => item.text).join('\n') };
  });
}

function srtTime(seconds) {
  const total = Math.max(0, Number(seconds) || 0);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = Math.floor(total % 60);
  const millis = Math.floor((total - Math.floor(total)) * 1000);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
}

function transcriptSegments(text, duration) {
  const parts = String(text || '').split(/(?<=[。！？!?])/u).map(item => item.trim()).filter(Boolean);
  const values = parts.length ? parts : [String(text || '').trim()];
  const weights = values.map(item => Math.max(1, item.length));
  const total = weights.reduce((sum, value) => sum + value, 0);
  let cursor = 0;
  return values.map((value, index) => {
    const start = cursor;
    cursor = index === values.length - 1 ? duration : cursor + duration * weights[index] / total;
    return { start, end: cursor, text: value };
  });
}

function writeSrtContent(segments) {
  return segments.map((item, index) => `${index + 1}\n${srtTime(item.start)} --> ${srtTime(item.end)}\n${item.text}\n`).join('\n');
}

function normalizedVoiceSubtitleSegments(input, fallbackText, duration, preserveTiming = false) {
  const supplied = Array.isArray(input) ? input.map(item => ({
    start: Math.max(0, Number(item.start) || 0),
    end: Math.max(0, Number(item.end) || 0),
    text: String(item.text || '').trim()
  })).filter(item => item.text) : [];
  if (!supplied.length) return transcriptSegments(fallbackText, duration);
  if (preserveTiming) {
    return supplied.map((item, index) => ({
      start: Math.min(duration, item.start),
      end: Math.min(duration, Math.max(item.start + 0.12, item.end || supplied[index + 1]?.start || duration)),
      text: item.text
    })).filter(item => item.end > item.start);
  }
  const weights = supplied.map(item => Math.max(1, item.text.replace(/\s+/g, '').length));
  const total = weights.reduce((sum, value) => sum + value, 0);
  let cursor = 0;
  return supplied.map((item, index) => {
    const start = cursor;
    cursor = index === supplied.length - 1 ? duration : cursor + duration * weights[index] / total;
    return { start, end: cursor, text: item.text };
  });
}

function assColor(value, alpha = 0) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(value || ''));
  const hex = match ? match[1] : 'ffffff';
  const rr = hex.slice(0, 2), gg = hex.slice(2, 4), bb = hex.slice(4, 6);
  return `&H${Math.max(0, Math.min(255, alpha)).toString(16).padStart(2, '0').toUpperCase()}${bb}${gg}${rr}`.toUpperCase();
}

function assText(value) {
  return String(value || '').replace(/[{}]/g, '').replace(/\r?\n/g, '\\N');
}

function assTime(seconds) {
  const total = Math.max(0, Number(seconds) || 0);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = Math.floor(total % 60);
  const centis = Math.floor((total - Math.floor(total)) * 100);
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(centis).padStart(2, '0')}`;
}

function writeAssContent(segments, options = {}) {
  const font = String(options.subtitleFont || (process.platform === 'win32' ? 'Microsoft YaHei' : 'PingFang SC')).replace(/[,\r\n]/g, ' ').trim();
  const fontSize = Math.max(18, Math.min(96, Number(options.subtitleFontSize) || 38));
  const outline = Math.max(0, Math.min(8, Number(options.subtitleOutline) || 2));
  const mask = Boolean(options.subtitleMaskEnabled);
  const maskOpacity = Math.max(0, Math.min(100, Number(options.subtitleMaskOpacity) || 65));
  const maskPadding = Math.max(2, Math.min(24, Number(options.subtitleMaskPadding) || 8));
  const position = String(options.subtitlePosition || 'custom');
  let x = Math.max(8, Math.min(92, Number(options.subtitleX) || 50));
  let y = Math.max(8, Math.min(92, Number(options.subtitleY) || 66));
  if (position === 'bottom') { x = 50; y = 88; }
  if (position === 'top') { x = 50; y = 12; }
  const primary = assColor(options.subtitleColor || '#ffffff');
  const outlineColor = assColor(options.subtitleOutlineColor || '#000000');
  const maskAlpha = Math.round(255 * (1 - maskOpacity / 100));
  const back = assColor(options.subtitleMaskColor || '#000000', mask ? maskAlpha : 255);
  const borderStyle = mask ? 3 : 1;
  const styleOutline = mask ? maskPadding : outline;
  const header = `[Script Info]\nScriptType: v4.00+\nPlayResX: 1000\nPlayResY: 1000\nScaledBorderAndShadow: yes\nWrapStyle: 2\n\n[V4+ Styles]\nFormat: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding\nStyle: Default,${font},${fontSize},${primary},${primary},${outlineColor},${back},-1,0,0,0,100,100,0,0,${borderStyle},${styleOutline},0,5,20,20,20,1\n\n[Events]\nFormat: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text\n`;
  const events = segments.map(item => `Dialogue: 0,${assTime(item.start)},${assTime(item.end)},Default,,0,0,0,,{\\pos(${Math.round(x * 10)},${Math.round(y * 10)})}${assText(item.text)}`).join('\n');
  return header + events + '\n';
}

async function synthesizeVoice(text, outputFile, speed = 1) {
  const rate = Math.max(0.75, Math.min(1.3, Number(speed) || 1));
  const temp = `${outputFile}.source`;
  if (process.platform === 'darwin') {
    const result = await captureProcess('say', ['-v', process.env.VOICE_MAC_VOICE || 'Tingting', '-r', String(Math.round(180 * rate)), '-o', `${temp}.aiff`, text]);
    if (result.code !== 0) throw new Error('系统配音生成失败');
    const converted = await captureProcess(FFMPEG_BIN, ['-y', '-i', `${temp}.aiff`, '-ar', '48000', '-ac', '2', outputFile]);
    await removePath(`${temp}.aiff`, { force: true }).catch(() => {});
    if (converted.code !== 0) throw new Error('配音格式转换失败');
    return;
  }
  if (process.platform === 'win32') {
    const safePath = String(outputFile).replace(/'/g, "''");
    const encoded = Buffer.from(text, 'utf8').toString('base64');
    const voiceRate = Math.max(-5, Math.min(5, Math.round((rate - 1) * 10)));
    const script = `Add-Type -AssemblyName System.Speech;$s=New-Object System.Speech.Synthesis.SpeechSynthesizer;$s.Rate=${voiceRate};$s.SetOutputToWaveFile('${safePath}');$t=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'));$s.Speak($t);$s.Dispose()`;
    const result = await captureProcess('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script]);
    if (result.code !== 0) throw new Error(result.stderr || 'Windows系统配音生成失败');
    return;
  }
  const result = await captureProcess('espeak', ['-s', String(Math.round(175 * rate)), '-w', outputFile, text]);
  if (result.code !== 0) throw new Error('未找到可用的系统配音引擎');
}

async function synthesizeClonedVoice(material, text, outputFile, options = {}) {
  if (voiceCloneBusy) throw new Error('原声克隆任务正在运行，请等待当前试听或成片完成，不要重复点击');
  voiceCloneBusy = true;
  try {
  if (!fs.existsSync(VOICE_CLONE_PYTHON) || !fs.existsSync(VOICE_CLONE_SCRIPT)) throw new Error('本地声音克隆环境尚未安装完成');
  const referenceText = String(options.referenceText || '').trim();
  if (!referenceText) throw new Error('请填写与参考声音完全对应的“原声参考文字”');
  if (!options.cloneConsent) throw new Error('请先确认已获得该声音的使用授权');
  const start = Math.max(0, Number(options.referenceStart) || 0);
  const length = Math.max(4, Math.min(15, Number(options.referenceDuration) || 8));
  const referenceFile = `${outputFile}.reference.wav`;
  const extracted = await captureProcess(FFMPEG_BIN, ['-y', '-ss', String(start), '-t', String(length), '-i', material.path, '-vn', '-ac', '1', '-ar', '24000', '-sample_fmt', 's16', referenceFile]);
  if (extracted.code !== 0) throw new Error('无法从素材提取原声参考片段');
  const result = await captureProcess(VOICE_CLONE_PYTHON, [VOICE_CLONE_SCRIPT, '--model', VOICE_CLONE_MODEL, '--text', text, '--ref-audio', referenceFile, '--ref-text', referenceText, '--output', outputFile], {
    timeoutMs: 3 * 60 * 60 * 1000,
    env: { ...process.env, HF_HUB_DISABLE_XET: '1' }
  });
  await removePath(referenceFile, { force: true }).catch(() => {});
  if (result.code !== 0 || !fs.existsSync(outputFile)) {
    const detail = result.stderr || result.stdout || '';
    if (/Fetching|HF Hub|unauthenticated|timed?\s*out|运行超时/i.test(detail)) {
      throw new Error('首次原声克隆模型尚未下载完成。当前网络较慢，请保持软件运行；完成后不会重复下载。');
    }
    throw new Error(`原声克隆失败：${detail.slice(-300) || '本地模型运行异常'}`);
  }
  } finally {
    voiceCloneBusy = false;
  }
}

function voiceDownloadItem(file) {
  const relative = path.relative(VOICE_OUTPUT_ROOT, file);
  const isVideo = path.extname(file).toLowerCase() === '.mp4';
  return {
    name: path.basename(file), path: file, relative,
    url: `/api/voice/download?file=${encodeURIComponent(relative)}`,
    previewUrl: isVideo ? `/api/voice/preview?file=${encodeURIComponent(relative)}` : ''
  };
}

function resolveVoiceOutput(relative) {
  const normalized = path.normalize(String(relative || ''));
  const root = path.resolve(VOICE_OUTPUT_ROOT);
  const target = path.resolve(root, normalized);
  if (!normalized || !target.startsWith(`${root}${path.sep}`)) throw new Error('文件路径不正确');
  return target;
}

function openLocalFolder(targetFile) {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer.exe' : 'xdg-open';
  const child = spawn(command, [path.dirname(targetFile)], { detached: true, stdio: 'ignore' });
  child.unref();
}

async function listVoiceOutputs() {
  await fsp.mkdir(VOICE_OUTPUT_ROOT, { recursive: true });
  const items = [];
  async function walk(dir) {
    for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
      const target = path.join(dir, entry.name);
      if (entry.isDirectory() && !entry.name.startsWith('.')) await walk(target);
      else if (entry.isFile() && !entry.name.endsWith('.reference.wav') && ['.mp4', '.wav', '.srt'].includes(path.extname(entry.name).toLowerCase())) {
        const stats = await fsp.stat(target);
        items.push({ ...voiceDownloadItem(target), size: stats.size, modified: stats.mtime.toISOString() });
      }
    }
  }
  await walk(VOICE_OUTPUT_ROOT);
  return items.sort((a, b) => b.modified.localeCompare(a.modified));
}

function subtitleFilterPath(file) {
  return String(file).replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'").replace(/,/g, '\\,');
}

function subtitleRemovalFilter(sourceWidth, sourceHeight, options = {}) {
  const coverY = Math.max(5, Math.min(90, Number(options.coverY) || 59));
  const coverHeight = Math.max(4, Math.min(35, Number(options.coverHeight) || 12));
  const coverWidth = Math.max(30, Math.min(100, Number(options.coverWidth) || 84));
  const strength = ['soft', 'balanced', 'strong'].includes(options.removeStrength) ? options.removeStrength : 'balanced';
  const paddingRatio = { soft: 0, balanced: 0.0045, strong: 0.009 }[strength];
  const padding = Math.round(Math.min(sourceWidth, sourceHeight) * paddingRatio);
  const baseX = Math.round(sourceWidth * (100 - coverWidth) / 200);
  const baseY = Math.round(sourceHeight * coverY / 100);
  const baseWidth = Math.round(sourceWidth * coverWidth / 100);
  const baseHeight = Math.round(sourceHeight * coverHeight / 100);
  const x = Math.max(1, baseX - padding);
  const y = Math.max(1, baseY - padding);
  const width = Math.max(8, Math.min(sourceWidth - x - 1, baseWidth + padding * 2));
  const height = Math.max(8, Math.min(sourceHeight - y - 1, baseHeight + padding * 2));
  return { x, y, width, height, strength, filter: `delogo=x=${x}:y=${y}:w=${width}:h=${height}:show=0` };
}

function subtitleRemovalPercentRegion(options = {}) {
  const coverY = Math.max(5, Math.min(90, Number(options.coverY) || 59));
  const coverHeight = Math.max(4, Math.min(60, Number(options.coverHeight) || 12));
  const coverWidth = Math.max(30, Math.min(100, Number(options.coverWidth) || 84));
  return { x: (100 - coverWidth) / 2, y: coverY, width: coverWidth, height: coverHeight };
}

async function removeSubtitlesWithOcr(material, outputFile, options = {}) {
  const requestedEngine = options.removeEngine === 'sttn' ? 'sttn' : 'fast';
  const script = requestedEngine === 'sttn' ? SUBTITLE_STTN_SCRIPT : SUBTITLE_FAST_SCRIPT;
  const ready = fs.existsSync(SUBTITLE_REMOVAL_PYTHON) && fs.existsSync(script)
    && (requestedEngine !== 'sttn' || fs.existsSync(SUBTITLE_STTN_MODEL));
  if (!ready) {
    throw new Error('本机尚未安装字幕识别消除组件，不能用模糊遮盖代替。请先完成本地组件安装。');
  }
  if (requestedEngine === 'sttn' && os.totalmem() < 12 * 1024 * 1024 * 1024) {
    throw new Error('当前电脑内存不足 12 GB，已阻止 STTN 高负载模式以避免整机卡死。请选择“极速精准”。');
  }
  if (subtitleRemovalBusy) throw new Error('已有字幕消除任务正在运行，请等待完成后再试，避免多个模型同时占满内存。');
  const region = subtitleRemovalPercentRegion(options);
  const strength = ['soft', 'balanced', 'strong'].includes(options.removeStrength) ? options.removeStrength : 'balanced';
  const args = [script, '--input', material.path, '--output', outputFile, '--ffmpeg', FFMPEG_BIN,
    '--start', String(Math.max(0, Number(options.previewStart) || 0)), '--duration', String(Math.max(0, Number(options.previewDuration) || 0)),
    '--x', String(region.x), '--y', String(region.y), '--width', String(region.width), '--height', String(region.height), '--strength', strength];
  if (requestedEngine === 'sttn') args.splice(1, 0, '--model', SUBTITLE_STTN_MODEL);
  else args.splice(1, 0, '--engine', 'telea');
  subtitleRemovalBusy = true;
  let result;
  try {
    result = await captureProcess(SUBTITLE_REMOVAL_PYTHON, args, { timeoutMs: 3 * 60 * 60 * 1000 });
  } finally {
    subtitleRemovalBusy = false;
  }
  if (result.code !== 0 || !fs.existsSync(outputFile)) {
    const detail = result.stderr || result.stdout || '';
    throw new Error(`字幕识别消除失败：${detail.slice(-800) || '本地OCR或画面补全组件异常'}`);
  }
  const line = String(result.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop();
  try { return JSON.parse(line); } catch { return { ok: true, detectedFrames: 0, samples: [] }; }
}

async function renderSubtitleRemovalPreview(material, options = {}) {
  const duration = await mediaDuration(material.path);
  const previewLength = Math.min(1, Math.max(0.2, duration));
  const requestedStart = Math.max(0, Number(options.previewStart) || 0);
  const previewStart = Math.min(requestedStart, Math.max(0, duration - previewLength));
  const previewDir = path.join(VOICE_OUTPUT_ROOT, activeWorkspaceId, '.preview');
  await fsp.mkdir(previewDir, { recursive: true });
  const outputFile = path.join(previewDir, `字幕消除预览-${Date.now()}.mp4`);
  const detection = await removeSubtitlesWithOcr(material, outputFile, { ...options, previewStart, previewDuration: previewLength });
  const entries = (await fsp.readdir(previewDir, { withFileTypes: true }))
    .filter(entry => entry.isFile() && entry.name.startsWith('字幕消除预览-') && entry.name.endsWith('.mp4'))
    .sort((a, b) => b.name.localeCompare(a.name));
  await Promise.all(entries.slice(5).map(entry => removePath(path.join(previewDir, entry.name), { force: true }).catch(() => {})));
  return { duration: previewLength, start: previewStart, detection, warning: detection.detectedFrames ? '' : '该时间段没有识别到字幕，画面保持原样。请调整检测范围后重试。', preview: voiceDownloadItem(outputFile) };
}

async function renderVoiceTest(material, text, options = {}) {
  const duration = await mediaDuration(material.path);
  const taskId = `${Date.now()}-${randomUUID().slice(0, 8)}`;
  const taskDir = path.join(VOICE_OUTPUT_ROOT, activeWorkspaceId, taskId);
  await fsp.mkdir(taskDir, { recursive: true });
  const originalSubtitleMode = ['remove', 'custom', 'middle', 'bottom'].includes(options.originalSubtitleMode) ? options.originalSubtitleMode : 'keep';
  let sourceVideo = material.path;
  let subtitleRemoval = null;
  if (originalSubtitleMode === 'remove') {
    sourceVideo = path.join(taskDir, '已识别消除原字幕.mp4');
    subtitleRemoval = await removeSubtitlesWithOcr(material, sourceVideo, options);
  }
  const voiceFile = path.join(taskDir, '新口播.wav');
  const subtitleFile = path.join(taskDir, '新文案字幕.srt');
  const styledSubtitleFile = path.join(taskDir, '新文案字幕.ass');
  const outputFile = path.join(taskDir, '最终成片.mp4');
  const audioMode = ['keep', 'clone', 'system', 'mix'].includes(options.audioMode) ? options.audioMode : 'keep';
  if (audioMode === 'clone') await synthesizeClonedVoice(material, text, voiceFile, options);
  else if (audioMode !== 'keep') await synthesizeVoice(text, voiceFile, options.speed);
  const voiceDuration = audioMode === 'keep' ? duration : await mediaDuration(voiceFile);
  const outputDuration = audioMode === 'keep' ? duration : audioMode === 'mix' ? Math.max(duration, voiceDuration + 0.15) : voiceDuration + 0.15;
  const extendSeconds = Math.max(0, outputDuration - duration);
  const subtitleText = String(options.subtitleText || text).trim() || text;
  const subtitleSegments = normalizedVoiceSubtitleSegments(options.subtitleSegments, subtitleText, voiceDuration, audioMode === 'keep');
  await fsp.writeFile(subtitleFile, writeSrtContent(subtitleSegments), 'utf8');
  await fsp.writeFile(styledSubtitleFile, writeAssContent(subtitleSegments, options), 'utf8');
  const sourceHasAudio = await hasAudio(material.path);
  const mixOriginal = audioMode === 'mix' && sourceHasAudio;
  const originalVolume = Math.max(0, Math.min(0.6, Number(options.originalVolume) || 0.18));
  const coverY = Math.max(5, Math.min(90, Number(options.coverY) || 59));
  const coverHeight = Math.max(4, Math.min(35, Number(options.coverHeight) || 12));
  const coverWidth = Math.max(30, Math.min(100, Number(options.coverWidth) || 84));
  const coverColorMatch = String(options.coverColor || '#000000').match(/^#?([0-9a-f]{6})$/i);
  const coverColor = `0x${coverColorMatch ? coverColorMatch[1] : '000000'}`;
  const requestedCoverOpacity = Number(options.coverOpacity);
  const coverOpacity = (Number.isFinite(requestedCoverOpacity) ? Math.max(0, Math.min(100, requestedCoverOpacity)) : 72) / 100;
  const effectiveCover = originalSubtitleMode === 'middle' ? { y: 59, height: 12, width: 84 }
    : originalSubtitleMode === 'bottom' ? { y: 82, height: 13, width: 92 }
      : { y: coverY, height: coverHeight, width: coverWidth };
  const filters = [];
  if (audioMode !== 'keep') {
    if (mixOriginal) filters.push(`[0:a]volume=${originalVolume.toFixed(2)},apad=pad_dur=${outputDuration.toFixed(3)}[a0]`, `[1:a]volume=1,apad=pad_dur=${outputDuration.toFixed(3)}[a1]`, '[a0][a1]amix=inputs=2:duration=longest:dropout_transition=0[aout]');
    else filters.push(`[1:a]apad=pad_dur=${outputDuration.toFixed(3)}[aout]`);
  }
  const buildArgs = burn => {
    const args = ['-y', '-i', sourceVideo];
    if (audioMode !== 'keep') args.push('-i', voiceFile, '-filter_complex', filters.join(';'));
    args.push('-map', '0:v:0');
    if (audioMode === 'keep') {
      if (sourceHasAudio) args.push('-map', '0:a:0');
    } else args.push('-map', '[aout]');
    const videoFilters = [];
    if (extendSeconds > 0.03) videoFilters.push(`tpad=stop_mode=clone:stop_duration=${extendSeconds.toFixed(3)}`);
    if (originalSubtitleMode !== 'remove' && originalSubtitleMode !== 'keep') {
      const x = ((100 - effectiveCover.width) / 200).toFixed(4);
      videoFilters.push(`drawbox=x=iw*${x}:y=ih*${(effectiveCover.y / 100).toFixed(4)}:w=iw*${(effectiveCover.width / 100).toFixed(4)}:h=ih*${(effectiveCover.height / 100).toFixed(4)}:color=${coverColor}@${coverOpacity.toFixed(2)}:t=fill`);
    }
    if (burn) {
      videoFilters.push(`subtitles=filename='${subtitleFilterPath(styledSubtitleFile)}'`);
    }
    if (videoFilters.length) args.push('-vf', videoFilters.join(','), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '20');
    else args.push('-c:v', 'copy');
    if (audioMode === 'keep' && !sourceHasAudio) args.push('-an');
    else args.push('-c:a', 'aac', '-b:a', '192k');
    args.push('-t', outputDuration.toFixed(3), '-movflags', '+faststart', outputFile);
    return args;
  };
  let subtitleBurned = Boolean(options.burnSubtitles);
  let warning = subtitleRemoval && !subtitleRemoval.detectedFrames ? '未识别到原字幕，原画面保持不变。请重新调整字幕检测范围后预览。' : '';
  let rendered = await captureProcess(FFMPEG_BIN, buildArgs(subtitleBurned));
  if (rendered.code !== 0 && subtitleBurned && /No such filter|Error initializing filter|subtitles/i.test(rendered.stderr)) {
    await removePath(outputFile, { force: true }).catch(() => {});
    subtitleBurned = false;
    warning = '当前FFmpeg没有字幕烧录滤镜，已生成新口播成片和独立SRT字幕。';
    rendered = await captureProcess(FFMPEG_BIN, buildArgs(false));
  }
  if (rendered.code !== 0) throw new Error(rendered.stderr || '口播测试成片生成失败');
  await fsp.writeFile(path.join(taskDir, '口播文案.txt'), text, 'utf8');
  await fsp.writeFile(path.join(taskDir, '字幕文案.txt'), subtitleText, 'utf8');
  return { taskId, duration, voiceDuration, outputDuration, audioMode, originalSubtitleMode, subtitleRemoval, extendedVideo: extendSeconds > 0.03, subtitleBurned, originalSubtitleCovered: originalSubtitleMode !== 'keep', warning, output: voiceDownloadItem(outputFile), voice: audioMode === 'keep' ? null : voiceDownloadItem(voiceFile), subtitle: voiceDownloadItem(subtitleFile) };
}

async function synthesizeVoicePreview(text, speed) {
  const previewDir = path.join(VOICE_OUTPUT_ROOT, activeWorkspaceId, '.preview');
  await fsp.mkdir(previewDir, { recursive: true });
  const outputFile = path.join(previewDir, `口播试听-${Date.now()}.wav`);
  await synthesizeVoice(text, outputFile, speed);
  const duration = await mediaDuration(outputFile);
  const entries = (await fsp.readdir(previewDir, { withFileTypes: true }))
    .filter(entry => entry.isFile() && entry.name.endsWith('.wav'))
    .sort((a, b) => b.name.localeCompare(a.name));
  await Promise.all(entries.slice(5).map(entry => removePath(path.join(previewDir, entry.name), { force: true }).catch(() => {})));
  return { duration, audio: voiceDownloadItem(outputFile) };
}

async function synthesizeClonePreview(material, text, options = {}) {
  const previewDir = path.join(VOICE_OUTPUT_ROOT, activeWorkspaceId, '.preview');
  await fsp.mkdir(previewDir, { recursive: true });
  const outputFile = path.join(previewDir, `原声克隆试听-${Date.now()}.wav`);
  await synthesizeClonedVoice(material, text, outputFile, options);
  const duration = await mediaDuration(outputFile);
  return { duration, audio: voiceDownloadItem(outputFile), cloned: true };
}

function safePublicPath(urlPath) {
  const target = path.normalize(path.join(PUBLIC, urlPath === '/' ? 'index.html' : urlPath));
  return target.startsWith(PUBLIC) ? target : null;
}

const server = http.createServer(async (req, res) => {
  try {
    if (!isAuthorized(req)) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Video Fission Studio"', 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('请输入视频裂变工具的账号密码');
      return;
    }
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    if (p.startsWith('/api/v1/') || p === '/hongmai' || p.startsWith('/hongmai/') || p.startsWith('/assets/')) {
      const targetPath = p.startsWith('/hongmai') ? (p.slice(8) || '/') + url.search : url.pathname + url.search;
      const proxyReq = http.request({ hostname: '127.0.0.1', port: 18000, path: targetPath, method: req.method, headers: { ...req.headers, host: '127.0.0.1:18000' } }, (proxyRes) => {
        res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
        proxyRes.pipe(res);
      });
      proxyReq.on('error', () => { if (!res.headersSent) json(res, 502, { error: '包装操作台后端未启动' }); });
      req.pipe(proxyReq);
      return;
    }
    const ref = req.headers.referer || '';
    if (p === '/benchmark' || p.startsWith('/benchmark/') || p.startsWith('/content-review') || p === '/auth-gate.js' || p.startsWith('/api/library/') || p === '/api/media' || p.startsWith('/api/mediakit/') || ((p.startsWith('/api/') && !p.startsWith('/api/v1/')) && (ref.includes('/content-review') || ref.includes('/benchmark'))) || ((p.endsWith('.css') || p.endsWith('.js')) && !fs.existsSync(path.join(__dirname, 'public', p)))) {
      const targetPath = p.startsWith('/benchmark') ? (p.slice(10) || '/') + url.search : url.pathname + url.search;
      const proxyReq = http.request({ hostname: '127.0.0.1', port: 3260, path: targetPath, method: req.method, headers: { ...req.headers, host: '127.0.0.1:3260' } }, (proxyRes) => {
        res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
        proxyRes.pipe(res);
      });
      proxyReq.on('error', () => { if (!res.headersSent) json(res, 502, { error: '对标/预审服务未启动' }); });
      req.pipe(proxyReq);
      return;
    }
    if (url.pathname === '/api/network' && req.method === 'GET') {
      return json(res, 200, { urls: localAccessUrls(), local: `http://127.0.0.1:${server.address().port}` });
    }
    if (url.pathname === '/api/version' && req.method === 'GET') return json(res, 200, { version: APP_VERSION, mode: 'voice-production-local', dataRoot: DATA_ROOT, workspaceId: activeWorkspaceId });
    if (url.pathname === '/api/voice/capabilities' && req.method === 'GET') return json(res, 200, await voiceCapabilities());
    if (url.pathname === '/api/voice/materials' && req.method === 'GET') return json(res, 200, { workspaceId: activeWorkspaceId, files: await voiceMaterials() });
    if (url.pathname === '/api/voice/material-preview' && req.method === 'GET') {
      const material = await resolveVoiceMaterial(url.searchParams.get('file'));
      const stats = await fsp.stat(material.path);
      const range = req.headers.range;
      const types = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.m4v': 'video/x-m4v', '.webm': 'video/webm' };
      const contentType = types[path.extname(material.path).toLowerCase()] || 'video/mp4';
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range);
        if (!match) return json(res, 416, { error: '视频读取范围不正确' });
        const start = match[1] ? Number(match[1]) : 0;
        const end = match[2] ? Math.min(Number(match[2]), stats.size - 1) : stats.size - 1;
        if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stats.size) {
          res.writeHead(416, { 'Content-Range': `bytes */${stats.size}` });
          return res.end();
        }
        res.writeHead(206, {
          'Content-Type': contentType, 'Content-Length': end - start + 1,
          'Content-Range': `bytes ${start}-${end}/${stats.size}`, 'Accept-Ranges': 'bytes'
        });
        fs.createReadStream(material.path, { start, end }).pipe(res);
        return;
      }
      res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': stats.size, 'Accept-Ranges': 'bytes' });
      fs.createReadStream(material.path).pipe(res);
      return;
    }
    if (url.pathname === '/api/voice/transcribe' && req.method === 'POST') {
      const body = await readBody(req);
      const material = await resolveVoiceMaterial(body.path);
      const duration = await mediaDuration(material.path);
      const capabilities = await voiceCapabilities();
      if (!capabilities.asrReady) return json(res, 409, { error: '当前电脑未安装Whisper，请直接粘贴文案或导入TXT/SRT文件' });
      const taskDir = path.join(VOICE_OUTPUT_ROOT, activeWorkspaceId, '.recognition', randomUUID());
      await fsp.mkdir(taskDir, { recursive: true });
      const rawSegments = await transcribeWithWhisper(material.path, taskDir, capabilities, body.glossary);
      const segments = refineVoiceSubtitleSegments(rawSegments, body.corrections);
      return json(res, 200, { material, duration, demo: false, engine: capabilities.asrLabel, segments, text: segments.map(item => item.text).join('\n') });
    }
    if (url.pathname === '/api/voice/polish' && req.method === 'POST') {
      const body = await readBody(req);
      const supplied = Array.isArray(body.segments) ? body.segments.filter(item => String(item?.text || '').trim()) : [];
      const fallbackText = String(body.text || '').split(/\n+/u).map(item => item.trim()).filter(Boolean).join('。');
      if (!supplied.length && !fallbackText) return json(res, 400, { error: '请先识别、导入或填写口播文案' });
      const duration = Math.max(1, Number(body.duration) || Math.ceil(fallbackText.replace(/\s+/g, '').length / 4.2));
      const source = supplied.length ? supplied : transcriptSegments(fallbackText, duration);
      const segments = refineVoiceSubtitleSegments(source, body.corrections);
      return json(res, 200, {
        segments,
        text: segments.map(item => item.text).join('\n'),
        engine: '本地产品词纠错与语义断句'
      });
    }
    if (url.pathname === '/api/voice/rewrite' && req.method === 'POST') {
      const body = await readBody(req);
      return json(res, 200, { variants: basicRewrite(body.text, body.style || 'hook', body.segments), engine: '本地逐幕改写规则', note: '已先合并零时长残词并按语义断句；每个版本保持整理后的幕数、顺序和时间段，不会把多画面字幕揉成一段。' });
    }
    if (url.pathname === '/api/voice/synthesize' && req.method === 'POST') {
      if (state.running || cacheState.running) return json(res, 409, { error: '请等待当前视频任务或素材优化完成' });
      const body = await readBody(req);
      const text = String(body.text || '').trim();
      if (!text) return json(res, 400, { error: '请填写要试听的口播文案' });
      if (text.length > 3000) return json(res, 400, { error: '单次口播不能超过3000字' });
      if (body.audioMode === 'clone') {
        const material = await resolveVoiceMaterial(body.path);
        return json(res, 200, await synthesizeClonePreview(material, text, body.options || {}));
      }
      return json(res, 200, await synthesizeVoicePreview(text, body.speed));
    }
    if (url.pathname === '/api/voice/render' && req.method === 'POST') {
      if (state.running || cacheState.running) return json(res, 409, { error: '请等待当前视频任务或素材优化完成' });
      const body = await readBody(req);
      const material = await resolveVoiceMaterial(body.path);
      const text = String(body.text || '').trim();
      const mode = body.options?.audioMode || 'keep';
      if (!text && mode !== 'keep') return json(res, 400, { error: '请填写新口播文案' });
      if (text.length > 3000) return json(res, 400, { error: '测试版单次口播不能超过3000字' });
      return json(res, 200, await renderVoiceTest(material, text, body.options || {}));
    }
    if (url.pathname === '/api/voice/remove-preview' && req.method === 'POST') {
      if (state.running || cacheState.running) return json(res, 409, { error: '请等待当前视频任务或素材优化完成' });
      const body = await readBody(req);
      const material = await resolveVoiceMaterial(body.path);
      return json(res, 200, await renderSubtitleRemovalPreview(material, body.options || {}));
    }
    if (url.pathname === '/api/voice/outputs' && req.method === 'GET') return json(res, 200, { files: await listVoiceOutputs() });
    if (url.pathname === '/api/voice/open-output' && req.method === 'POST') {
      const body = await readBody(req);
      const target = resolveVoiceOutput(body.file);
      const stats = await fsp.stat(target);
      if (!stats.isFile()) return json(res, 400, { error: '成片文件不存在' });
      openLocalFolder(target);
      return json(res, 200, { ok: true });
    }
    if (url.pathname === '/api/voice/preview' && req.method === 'GET') {
      const target = resolveVoiceOutput(url.searchParams.get('file'));
      if (path.extname(target).toLowerCase() !== '.mp4') return json(res, 400, { error: '只支持预览MP4成片' });
      const stats = await fsp.stat(target);
      const range = req.headers.range;
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range);
        if (!match) return json(res, 416, { error: '视频读取范围不正确' });
        const start = match[1] ? Number(match[1]) : 0;
        const end = match[2] ? Math.min(Number(match[2]), stats.size - 1) : stats.size - 1;
        if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stats.size) {
          res.writeHead(416, { 'Content-Range': `bytes */${stats.size}` });
          return res.end();
        }
        res.writeHead(206, {
          'Content-Type': 'video/mp4', 'Content-Length': end - start + 1,
          'Content-Range': `bytes ${start}-${end}/${stats.size}`, 'Accept-Ranges': 'bytes',
          'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(path.basename(target))}`
        });
        fs.createReadStream(target, { start, end }).pipe(res);
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'video/mp4', 'Content-Length': stats.size, 'Accept-Ranges': 'bytes',
        'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(path.basename(target))}`
      });
      fs.createReadStream(target).pipe(res);
      return;
    }
    if (url.pathname === '/api/voice/download' && req.method === 'GET') {
      const target = resolveVoiceOutput(url.searchParams.get('file'));
      const stats = await fsp.stat(target);
      const types = { '.mp4': 'video/mp4', '.wav': 'audio/wav', '.srt': 'application/x-subrip; charset=utf-8' };
      res.writeHead(200, { 'Content-Type': types[path.extname(target).toLowerCase()] || 'application/octet-stream', 'Content-Length': stats.size, 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(target))}` });
      fs.createReadStream(target).pipe(res);
      return;
    }
    if (url.pathname === '/api/workspaces' && req.method === 'GET') return json(res, 200, { activeId: activeWorkspaceId, workspaces: await listWorkspaces() });
    if (url.pathname === '/api/workspaces' && req.method === 'POST') {
      const body = await readBody(req);
      return json(res, 201, { workspace: await createWorkspace(body.name) });
    }
    if (url.pathname === '/api/workspaces/activate' && req.method === 'POST') {
      const body = await readBody(req);
      const workspace = await activateWorkspace(body.id);
      return json(res, 200, { workspace, workspaces: await listWorkspaces() });
    }
    if (url.pathname === '/api/output-location' && req.method === 'GET') return json(res, 200, await refreshOutputAvailability());
    if (url.pathname === '/api/output-location' && req.method === 'POST') {
      if (state.running) return json(res, 409, { error: '生成任务运行中，请在当前视频全部完成后更换保存位置' });
      const body = await readBody(req);
      if (body.reset) return json(res, 200, await saveOutputLocation(DEFAULT_OUTPUT));
      const selected = body.path ? String(body.path) : await chooseOutputDirectory();
      if (!selected) return json(res, 200, { cancelled: true, ...outputLocationInfo() });
      return json(res, 200, await saveOutputLocation(selected));
    }
    if (url.pathname === '/api/library' && req.method === 'GET') return json(res, 200, { groups: await scanLibrary(), library: LIBRARY, output: OUTPUT });
    if (url.pathname === '/api/groups' && req.method === 'POST') {
      if (state.running) return json(res, 409, { error: '生成任务运行中，暂不能修改模块' });
      const body = await readBody(req);
      return json(res, 201, { group: await createNormalGroup(body.name) });
    }
    if (url.pathname === '/api/groups' && req.method === 'PATCH') {
      if (state.running) return json(res, 409, { error: '生成任务运行中，暂不能修改模块' });
      const body = await readBody(req);
      return json(res, 200, { group: await renameNormalGroup(body.name, body.newName) });
    }
    if (url.pathname === '/api/groups' && req.method === 'DELETE') {
      if (state.running) return json(res, 409, { error: '生成任务运行中，暂不能修改模块' });
      const body = await readBody(req);
      return json(res, 200, await deleteNormalGroup(body.name));
    }
    if (url.pathname === '/api/groups/order' && req.method === 'PUT') {
      if (state.running) return json(res, 409, { error: '生成任务运行中，暂不能调整模块顺序' });
      const body = await readBody(req);
      return json(res, 200, { order: await reorderNormalGroups(body.names) });
    }
    if (url.pathname === '/api/library/reset' && req.method === 'POST') {
      return json(res, 200, await resetNormalLibrary());
    }
    if (url.pathname === '/api/viral-libraries' && req.method === 'GET') return json(res, 200, { libraries: await listViralLibraries() });
    if (url.pathname === '/api/import-v1' && req.method === 'POST') return json(res, 200, await importV1Materials());
    if (url.pathname === '/api/viral-libraries' && req.method === 'POST') {
      const body = await readBody(req);
      const name = String(body.name || '').trim();
      if (!name || name.length > 50 || name.includes('/') || name.includes('\\') || name === '.' || name === '..' || VIRAL_GROUPS.includes(name)) return json(res, 400, { error: '请输入1到50个字符的有效产品库名称' });
      const target = viralLibraryPath(name);
      try { await fsp.access(target); return json(res, 409, { error: '这个产品素材库已经存在' }); } catch {}
      await ensureViralLibraryFolders(target);
      return json(res, 201, { library: { id: name, name, path: target } });
    }
    if (url.pathname === '/api/viral-library' && req.method === 'GET') {
      const libraryId = url.searchParams.get('library') || 'default';
      const baseDir = viralLibraryPath(libraryId);
      return json(res, 200, { groups: await scanViralLibrary(libraryId), library: baseDir, libraryId, output: OUTPUT });
    }
    if (url.pathname === '/api/upload' && req.method === 'POST') {
      const source = url.searchParams.get('source') === 'viral' ? 'viral' : 'normal';
      const libraryId = url.searchParams.get('library') || 'default';
      const group = url.searchParams.get('group') || '';
      const originalName = path.basename(url.searchParams.get('name') || '');
      const extension = path.extname(originalName).toLowerCase();
      const allowedGroups = source === 'viral' ? VIRAL_GROUPS : await normalGroupNames();
      if (!allowedGroups.includes(group)) return json(res, 400, { error: '上传分类不正确' });
      if (!originalName || !VIDEO_EXTS.has(extension)) return json(res, 400, { error: '请上传常见视频格式' });
      const length = Number(req.headers['content-length'] || 0);
      if (length > 10 * 1024 * 1024 * 1024) return json(res, 413, { error: '单个视频不能超过10GB' });
      const baseDir = source === 'viral' ? viralLibraryPath(libraryId) : LIBRARY;
      if (source === 'viral') await ensureViralLibraryFolders(baseDir); else await ensureFolders();
      const targetDir = path.join(baseDir, group);
      const target = uniqueFilePath(targetDir, originalName.replace(/[\\/:*?"<>|\x00-\x1f]/g, '-'));
      const temp = `${target}.${randomUUID()}.uploading`;
      try {
        await pipeline(req, fs.createWriteStream(temp, { flags: 'wx' }));
        await fsp.rename(temp, target);
      } catch (error) {
        await removePath(temp, { force: true }).catch(() => {});
        throw error;
      }
      return json(res, 201, { uploaded: true, name: path.basename(target) });
    }
    if (url.pathname === '/api/files/delete' && req.method === 'POST') {
      if (state.running) return json(res, 409, { error: '生成任务运行中，暂不能删除素材' });
      const body = await readBody(req);
      const source = body.source === 'viral' ? 'viral' : 'normal';
      const groups = source === 'viral' ? await scanViralLibrary(body.libraryId || 'default') : await scanLibrary();
      const allowed = new Map(groups.flatMap(group => group.files.map(file => [path.normalize(file.path), file.path])));
      const requested = Array.isArray(body.paths) ? [...new Set(body.paths.map(item => path.normalize(String(item))))].slice(0, 500) : [];
      if (!requested.length) return json(res, 400, { error: '请先选择要删除的素材' });
      const targets = requested.map(item => allowed.get(item));
      if (targets.some(item => !item)) return json(res, 403, { error: '包含不允许删除的文件' });
      await Promise.all(targets.map(target => fsp.unlink(target)));
      return json(res, 200, { deleted: targets.length });
    }
    if (url.pathname === '/api/outputs' && req.method === 'GET') return json(res, 200, { files: await listOutputs() });
    if (url.pathname === '/api/download-all' && req.method === 'GET') return streamOutputsZip(res);
    if (url.pathname === '/api/history' && req.method === 'GET') return json(res, 200, { tasks: await readHistory() });
    if (url.pathname === '/api/history/open' && req.method === 'POST') {
      const body = await readBody(req);
      const task = (await readHistory()).find(item => item.id === String(body.id || ''));
      if (!task) return json(res, 404, { error: '没有找到这条历史任务' });
      const root = path.resolve(task.outputRoot || OUTPUT);
      const relative = Array.isArray(task.outputs) && task.outputs.length ? task.outputs[0] : '';
      const candidate = relative ? path.resolve(root, relative) : root;
      const target = relative && candidate.startsWith(`${root}${path.sep}`) ? path.dirname(candidate) : root;
      try { await fsp.access(target); } catch { return json(res, 404, { error: '这批任务的输出文件夹已经移动或不存在' }); }
      spawn(process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open', [target], { detached: true, stdio: 'ignore' }).unref();
      return json(res, 200, { opened: target });
    }
    if (url.pathname === '/api/download' && req.method === 'GET') {
      const relative = path.normalize(url.searchParams.get('file') || '');
      const target = path.resolve(OUTPUT, relative);
      if (!relative || path.extname(relative).toLowerCase() !== '.mp4' || (!target.startsWith(`${path.resolve(OUTPUT)}${path.sep}`))) return json(res, 400, { error: '文件名不正确' });
      const stats = await fsp.stat(target);
      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Content-Length': stats.size,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(target))}`
      });
      fs.createReadStream(target).pipe(res);
      return;
    }
    if (url.pathname === '/api/cache/status' && req.method === 'GET') return json(res, 200, { ...cacheState });
    if (url.pathname === '/api/cache/optimize' && req.method === 'POST') {
      if (cacheState.running || cachePromise) return json(res, 409, { error: '素材优化正在进行中' });
      const body = await readBody(req);
      cachePromise = optimizeCurrentWorkspace(body.settings || {}).catch(error => {
        cacheState.running = false;
        cacheState.error = error.message || String(error);
      }).finally(() => { cachePromise = null; });
      return json(res, 202, { started: true, workspaceId: activeWorkspaceId });
    }
    if (url.pathname === '/api/cache/clear' && req.method === 'POST') {
      if (state.running || cacheState.running) return json(res, 409, { error: '任务运行中，暂不能清理缓存' });
      const target = path.join(CACHE_ROOT, activeWorkspaceId);
      await removePath(target, { recursive: true, force: true });
      return json(res, 200, { cleared: true, workspaceId: activeWorkspaceId });
    }
    if (url.pathname === '/api/preflight' && req.method === 'POST') {
      const body = await readBody(req);
      const sourceGroups = body.source === 'viral' ? await scanViralLibrary(body.libraryId || 'default') : await scanLibrary();
      const groups = applySelection(sourceGroups, body.selectedPaths);
      return json(res, 200, await analyzePreflight(groups, Math.min(200, Math.max(1, Number(body.count) || 1))));
    }
    if (url.pathname === '/api/plan' && req.method === 'POST') {
      const body = await readBody(req);
      const sourceGroups = body.source === 'viral' ? await scanViralLibrary(body.libraryId || 'default') : await scanLibrary();
      const groups = applySelection(sourceGroups, body.selectedPaths);
      const plan = makePlan(groups, Math.min(200, Math.max(1, Number(body.count) || 1)), body.options || {}, await previousSignatures());
      return json(res, 200, plan);
    }
    if (url.pathname === '/api/render' && req.method === 'POST') {
      if (cacheState.running || cachePromise) return json(res, 409, { error: '当前产品正在优化素材，完成后再加入生成队列' });
      const body = await readBody(req);
      const sourceGroups = body.source === 'viral' ? await scanViralLibrary(body.libraryId || 'default') : await scanLibrary();
      const groups = applySelection(sourceGroups, body.selectedPaths);
      const count = Array.isArray(body.jobs) && body.jobs.length ? Math.min(200, body.jobs.length) : Math.min(200, Math.max(1, Number(body.count) || 1));
      const preflight = await analyzePreflight(groups, count);
      if (!preflight.ok) return json(res, 400, { error: preflight.blockers.join('；'), preflight });
      const naming = (body.settings && body.settings.naming) || {};
      if (!String(naming.owner || '').trim() || !String(naming.product || '').trim()) return json(res, 400, { error: '请填写个人标识和产品名称' });
      const historySignatures = await previousSignatures();
      const plan = Array.isArray(body.jobs) && body.jobs.length
        ? makeCustomPlan(groups, body.jobs, body.options || {}, historySignatures)
        : makePlan(groups, count, body.options || {}, historySignatures);
      const context = { jobs: plan.jobs, settings: body.settings || {}, taskInfo: { id: randomUUID(), source: body.source === 'viral' ? 'viral' : 'normal', libraryId: body.libraryId || 'default', workspaceId: activeWorkspaceId, options: body.options || {}, meta: plan.meta } };
      const queued = enqueueRenderContext(context);
      return json(res, 202, { started: !queued.queued, queued: queued.queued, position: queued.position, taskId: queued.taskId, total: plan.jobs.length, meta: plan.meta, preflight, pendingTasks: taskQueueSnapshot() });
    }
    if (url.pathname === '/api/status' && req.method === 'GET') return json(res, 200, { ...state, pendingTasks: taskQueueSnapshot() });
    if (url.pathname === '/api/tasks' && req.method === 'GET') return json(res, 200, { active: state.running ? { id: state.taskId, name: state.taskName, total: state.total, done: state.done, etaSeconds: state.etaSeconds, workspaceId: state.workspaceId } : null, pending: taskQueueSnapshot() });
    if (url.pathname === '/api/tasks/delete' && req.method === 'POST') {
      const body = await readBody(req);
      const index = taskQueue.findIndex(item => item.taskInfo.id === String(body.id || ''));
      if (index < 0) return json(res, 404, { error: '没有找到这条待执行任务' });
      const [removed] = taskQueue.splice(index, 1);
      state.pendingTasks = taskQueue.length;
      return json(res, 200, { deleted: removed.taskInfo.id, pending: taskQueueSnapshot() });
    }
    if (url.pathname === '/api/queue/pause' && req.method === 'POST') {
      if (!state.running) return json(res, 409, { error: '当前没有运行中的任务' });
      if (state.paused) return json(res, 200, { paused: true, immediate: true, note: '任务已经暂停' });
      state.paused = true;
      const interrupted = interruptActiveRender();
      state.current = interrupted ? '正在立即暂停，当前未完成视频将在继续后重新生成' : '队列已暂停';
      return json(res, 200, { paused: true, immediate: true, interrupted, note: interrupted ? '已立即暂停；继续后会重新生成当前未完成的视频' : '队列已暂停' });
    }
    if (url.pathname === '/api/queue/resume' && req.method === 'POST') {
      if (!state.running) return json(res, 409, { error: '当前没有可继续的任务' });
      if (!state.paused) return json(res, 200, { paused: false, note: '任务正在运行' });
      state.paused = false;
      state.current = '正在恢复任务…';
      return json(res, 200, { paused: false, note: '任务已继续，未完成的当前视频会自动重新生成' });
    }
    if (url.pathname === '/api/queue/stop' && req.method === 'POST') {
      if (!state.running && !state.stopping) return json(res, 409, { error: '当前没有需要终止的任务' });
      const stoppedDone = state.done;
      state.stopping = true;
      state.paused = false;
      state.running = false;
      state.cancelled = true;
      cancelRequested = true;
      state.current = '正在终止任务并清理未完成文件…';
      interruptActiveRender('cancel');
      const stoppingPromise = activeRenderPromise;
      if (stoppingPromise) await stoppingPromise;
      state.stopping = false;
      if (!state.running) state.current = `任务已终止 · 已保留 ${stoppedDone} 条完成成片`;
      return json(res, 200, { stopped: true, done: stoppedDone, note: `任务已终止，已保留 ${stoppedDone} 条完成成片；等待任务会自动继续` });
    }
    if (url.pathname === '/api/queue/retry' && req.method === 'POST') {
      if (state.running) return json(res, 409, { error: '请等待当前任务结束后再重试' });
      if (!state.failedJobs.length || !lastRenderContext) return json(res, 409, { error: '没有需要重试的失败任务' });
      const retryJobs = state.failedJobs.map(({ error, ...job }, index) => ({ ...job, index: index + 1 }));
      const context = { ...lastRenderContext, jobs: retryJobs, taskInfo: { ...lastRenderContext.taskInfo, id: randomUUID() } };
      const queued = enqueueRenderContext(context);
      return json(res, 202, { started: !queued.queued, queued: queued.queued, position: queued.position, total: retryJobs.length });
    }
    if (url.pathname === '/api/open' && req.method === 'POST') {
      const body = await readBody(req);
      const target = body.target === 'output' ? OUTPUT : body.target === 'viral' ? viralLibraryPath(body.libraryId || 'default') : LIBRARY;
      spawn(process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open', [target], { detached: true, stdio: 'ignore' }).unref();
      return json(res, 200, { opened: target });
    }
    const file = safePublicPath(decodeURIComponent(url.pathname));
    if (!file) return json(res, 403, { error: '禁止访问' });
    const ext = path.extname(file);
    const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };
    const content = await fsp.readFile(file);
    res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream', 'Cache-Control': 'no-store, max-age=0' });
    res.end(content);
  } catch (error) {
    if (error.code === 'ENOENT') return json(res, 404, { error: '未找到' });
    json(res, 500, { error: error.message });
  }
});

async function startServer(port = 3250, host = '127.0.0.1') {
  await loadActiveWorkspace();
  await loadOutputLocation();
  await ensureFolders();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      const address = server.address();
      console.log(`批量成片工具已启动：http://127.0.0.1:${address.port}`);
      for (const url of localAccessUrls()) console.log(`办公室局域网访问：${url}`);
      resolve(server);
    });
  });
}

if (require.main === module) {
  startServer(Number(process.env.VIDEO_FISSION_PORT) || 3250, process.env.VIDEO_FISSION_HOST || '127.0.0.1').catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  taskQueue.length = 0;
  state.pendingTasks = 0;
  if (activeRenderProcess) interruptActiveRender('cancel');
  const timer = setTimeout(() => process.exit(1), 5000);
  timer.unref();
  server.close(() => {
    clearTimeout(timer);
    if (require.main === module) process.exit(0);
  });
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

module.exports = { startServer, server };
