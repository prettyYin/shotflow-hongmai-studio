(() => {
  let revision = 0;
  let active = '';
  let current = null;
  function element(tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    return node;
  }
  function stamp(seconds) {
    return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
  }
  function seek(seconds) {
    const player = document.getElementById('videoPreview');
    if (!player || !player.currentSrc) return;
    player.currentTime = seconds;
    player.play().catch(() => {});
  }
  function jump(seconds, label) {
    const button = element('button', label);
    button.type = 'button';
    button.onclick = () => seek(seconds);
    return button;
  }
  function render(host, data) {
    host.replaceChildren(element('h3', '口播与画面文字时间轴'));
    const missed = data.frames.filter(frame => frame.decoded === false).length;
    host.append(element('p', '每 ' + Number(data.interval.toFixed(2)) + ' 秒全屏抽查一次，短暂出现的文字可能遗漏。'
      + (missed ? '另有 ' + missed + ' 帧解码失败。' : '')));
    const segments = data.segments;
    const groups = segments.map(segment => ({ ...segment, samples: [] }));
    const others = { samples: [] };
    for (const frame of data.frames) {
      const time = frame.time;
      const group = groups.find(row => time >= row.start && time < row.end) || others;
      if (frame.lines.length) group.samples.push(frame);
    }
    if (others.samples.length) groups.push(others);
    if (!groups.length) host.append(element('p', '本次没有识别出口播或画面文字。'));
    for (const group of groups) {
      const row = element('details');
      const summary = element('summary', group.text ? stamp(group.start) + '–' + stamp(group.end) + '　' + group.text : '口播分段以外的画面文字');
      row.append(summary);
      if (group.text) row.append(jump(group.start, '回放口播'));
      if (!group.samples.length) row.append(element('p', '该段采样未读出画面文字'));
      let previous = '';
      for (const frame of group.samples) {
        const words = frame.lines.map(line => line.text).join(' / ');
        if (words === previous) continue;
        previous = words;
        const line = element('p');
        line.append(jump(frame.time, stamp(frame.time)), document.createTextNode('　' + words));
        row.append(line);
      }
      host.append(row);
    }
  }
  function clear() {
    revision++;
    active = '';
    current = null;
    document.dispatchEvent(new Event('review-timeline-cleared'));
    document.getElementById('reviewTimeline')?.replaceChildren();
  }
  async function load(taskId) {
    const host = document.getElementById('reviewTimeline');
    if (!host || !taskId) return;
    if (active === taskId) return current;
    clear();
    const token = revision;
    active = taskId;
    host.append(element('p', '正在按时间识别画面文字…'));
    phase('正在识别屏幕文字，长视频可能需要几分钟');
    try {
      const response = await reviewFetch('/api/content-review/timeline?taskId=' + encodeURIComponent(taskId));
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '读取时间轴失败');
      if (revision !== token) return;
      current = { ...data, taskId };
      render(host, current);
      document.dispatchEvent(new CustomEvent('review-timeline-ready', { detail: current }));
      return current;
    } catch (error) {
      if (revision !== token) return;
      active = '';
      host.replaceChildren(element('p', '画面文字识别失败：' + error.message));
      phase('', '画面文字识别失败 · '+error.message);
      const retry = element('button', '重试画面识别');
      retry.type = 'button';
      retry.onclick = () => load(taskId);
      host.append(retry);
    }
  }
  window.reviewTimelineUI = { load, clear, seek, get data() { return current; } };
})();
