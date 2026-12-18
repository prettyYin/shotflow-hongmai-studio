const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execute = promisify(execFile);

async function readFrames({ video, python, ffprobe, tempDir, extraTimes=[], targeted=false }) {
  const probe = await execute(ffprobe, ['-v', 'error', '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1', video], { windowsHide: true });
  const duration = Number(probe.stdout.trim());
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('无法读取视频时长');
  const tempFile = path.join(tempDir, 'frame-ocr-' + randomUUID() + '.json');
  try {
    await execute(python, [path.join(__dirname, 'review-frame-ocr.py'), video, tempFile, String(duration), JSON.stringify(extraTimes),targeted?'targeted':'full'],
      { windowsHide: true, timeout: 45 * 60 * 1000, maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, PYTHONUTF8: '1' } });
    return { duration, ...JSON.parse(await fs.readFile(tempFile, 'utf8')) };
  } finally {
    await fs.rm(tempFile, { force: true });
  }
}

function createTimeline({ taskDir, python, ffprobe }) {
  const pending = new Map();
  async function build(id) {
    const directory = taskDir(id);
    const meta = JSON.parse(await fs.readFile(path.join(directory, 'metadata.json'), 'utf8'));
    const cache = path.join(directory, 'review-timeline-v1.json');
    let frames;
    try {
      frames = JSON.parse(await fs.readFile(cache, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
      const video = path.join(directory, path.basename(meta.source));
      frames = await readFrames({ video, python, ffprobe, tempDir: directory });
      const temporary = cache + '.' + randomUUID();
      try {
        await fs.writeFile(temporary, JSON.stringify(frames), { mode: 0o600 });
        await fs.rename(temporary, cache);
      } finally {
        await fs.rm(temporary, { force: true });
      }
    }
    return { ...frames, originalCues:meta.originalCues||[], quick:meta.quick,speechMs:meta.speechMs,modelName:meta.modelName,segments: meta.segments || [] };
  }
  return function timeline(id) {
    if (!pending.has(id)) pending.set(id, build(id).finally(() => pending.delete(id)));
    return pending.get(id);
  };
}

module.exports = { createTimeline, readFrames };
