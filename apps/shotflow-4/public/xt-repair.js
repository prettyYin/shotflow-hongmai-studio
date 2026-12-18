// Local Star task ⇄ ShotFlow review link. No video, message or path is persisted here.
(() => {
  'use strict';
  const byId = id => document.getElementById(id);
  const text = value => String(value ?? '').trim();
  const workspace = () => typeof currentWorkspaceId === 'undefined' ? 'default' : text(currentWorkspaceId);
  const prefix = 'shotflow.xt.repair.1:';
  function key(r) {
    if (!r || !text(r.taskId) || !text(r.uploadedAt) || !workspace()) return '';
    if (typeof r.taskId === 'number' && !Number.isSafeInteger(r.taskId)) return '';
    return prefix + JSON.stringify([workspace(), text(r.taskId), text(r.uploadedAt)]);
  }
  function stored(r) {
    const k = key(r);
    if (!k) throw Error('缺少完整任务 ID 或上传时间，暂不能关联。');
    const raw = localStorage.getItem(k);
    if (raw === null) return null;
    const x = JSON.parse(raw);
    if (!x || !x.reviewId || !x.sourceName || typeof x.outputId !== 'string') throw Error('关联信息异常，需人工核对。');
    if (x.itemId && r.itemId && x.itemId !== text(r.itemId)) throw Error('同一任务与上传时间对应不同视频，请核对记录。');
    return x;
  }
  function read(r) {
    try {
      const x = stored(r);
      if (x) return {sourceName: x.sourceName, outputId: x.outputId};
    } catch {}
    return {};
  }
  function current() {
    const id = typeof currentTaskId === 'undefined' ? '' : text(currentTaskId);
    const name = typeof sourceName === 'undefined' ? '' : text(sourceName).split(/[\\/]/).pop();
    const tl = window.reviewTimelineUI?.data;
    if (!id || !name || name === '手动输入' || text(tl?.taskId) !== id) return null;
    const output = byId('renderOutput');
    const outputId = output && !output.hidden && !byId('downloadVideo')?.hidden ? text(window.reviewOutputId?.()) : '';
    return {reviewId: id, sourceName: name, outputId, duration: Number(tl.duration)};
  }
  // Only explicitly video-relative positions. Never treat chat times or wait estimates as offsets.
  function positions(r, duration) {
    const offsets = new Set();
    const raw = [text(r.reason), text(r.reply)].join('\n');
    for (const m of raw.matchAll(/(?:第|(?:视频|片中|画面|字幕|口播|时间点|时间戳)\s*[在第约:：]?)[ \t]*(\d{1,4}(?:\.\d{1,3})?)\s*(?:秒|s\b)/gi)) {
      const t = Number(m[1]);
      if (t < duration) offsets.add(t);
    }
    return [...offsets].sort((a,b) => a-b);
  }
  const node = (tag, label, css) => {
    const el = document.createElement(tag);
    if (label) el.textContent = label;
    if (css) el.style.cssText = css;
    return el;
  };
  let view = null;
  function close() {
    if (!view) return;
    view.observer?.disconnect();
    view.line.remove();
    view = null;
  }
  function draw() {
    if (!view) return;
    const v = view, {line, record:r} = v;
    line.replaceChildren();
    const tag = text(r.taskId) || '待核对';
    const issue = [r.reason, r.reply].map(text).filter(Boolean).join('\n');
    const reason = issue || text(r.summary) || '尚无建议原文，需人工判断';
    const label = node('strong','星图 · '+tag,'font-size:13px;color:#913651;overflow-wrap:anywhere');
    label.title = [r.title,r.uploadedAt].filter(Boolean).join(' · ');
    const detail = node('details', '', 'flex:1 1 200px;min-width:0;padding:0;border:none');
    const summary = node('summary', reason.replace(/\s+/g, ' '), 'font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer');
    summary.title = '展开查看反馈';
    detail.append(summary,node('div',[r.title,r.uploadedAt,reason].filter(Boolean).join('\n'),'font-size:13px;white-space:pre-wrap;overflow-wrap:anywhere'));
    detail.ontoggle = () => { summary.textContent = detail.open ? '收起反馈' : reason.replace(/\s+/g, ' '); };
    line.append(label,detail);
    function action(title, fn, primary=false) {
      const b = node('button',title,'padding:5px 10px;font-size:13px;border-radius:8px;white-space:nowrap;'+(primary?'background:#a7355e;border-color:#a7355e;color:white':''));
      b.type='button';
      b.onclick = () => {
        if (view !== v) return;
        try { fn(); }
        catch(e) { window.alert(e.name === 'Error' ? e.message : '无法保存关联，请检查本机浏览器存储空间。'); draw(); }
      };
      line.append(b);
    }
    action('收起', close);
    const hide = line.lastChild;
    let old;
    try { old = stored(r); }
    catch(e) { line.append(node('small',e.name === 'Error' ? e.message : '无法读取本机关联，请核对。'),hide); return; }
    const source = current();
    const same = (a,b) => a && b && a.reviewId===b.reviewId && a.sourceName===b.sourceName;
    function check(output=false) {
      const live = current();
      if (!same(live,source) || (output && live.outputId !== source.outputId)) throw Error('当前视频或修复版已变化，请重新核对。');
      return live;
    }
    function save(next) {
      if (key(r) !== v.key || JSON.stringify(old)!==JSON.stringify(stored(r))) throw Error('关联已变化，请核对最新记录。');
      if (next) localStorage.setItem(v.key,JSON.stringify(next));
      else localStorage.removeItem(v.key);
      draw();
      document.dispatchEvent(new Event('xt-bind'));
    }
    const info = old ? '已关联 '+old.sourceName : source ? '当前 '+source.sourceName : '请选原片，识别完成后确认';
    const badge = node('small',info,'max-width:210px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#62596a');
    badge.title = info; line.append(badge);
    if (!old && source) action('确认关联',()=>{
      if (!window.confirm(['请核对星图任务 '+tag,r.title,r.uploadedAt,'镜策原片 '+source.sourceName,'确认是本次送审的视频版本？'].filter(Boolean).join('\n'))) return;
      check();
      save({itemId:text(r.itemId),reviewId:source.reviewId,sourceName:source.sourceName,outputId:''});
    },true);
    if (!old || !same(old,source)) {
      if (old) line.append(node('small','当前视频与记录未匹配'));
      action('选择原片',()=>byId('videoInput')?.click());
    } else {
      action('逐句修复',()=>{
        check();
        window.deskTab('edit');
        byId('rowSearch')?.focus();
      },true);
      const times = positions(r,source.duration);
      if (times.length) {
        const select = node('select','','font-size:13px;max-width:150px;padding:5px');
        select.setAttribute('aria-label','定位反馈明确指出的秒数');
        select.append(new Option('定位画面',''));
        times.forEach(t=>select.append(new Option(t+' 秒',String(t))));
        select.onchange=()=>{
          if (view!==v || select.value==='') return;
          const t=Number(select.value),player=byId('videoPreview');select.value='';
          if (!same(source,current()) || !player?.currentSrc || !(t<player.duration)) {
            window.alert('请等待已关联的原片加载，再核对时间。');return;
          }
          player.pause();player.currentTime=t;player.scrollIntoView({block:'nearest'});
        };
        line.append(select);
      }
      if (source.outputId && old.outputId!==source.outputId) action('登记修复版',()=>{
        if (!window.confirm(['星图任务 '+tag,old.sourceName,'修复版 '+source.outputId,old.outputId?'将替换上次登记的修复版 '+old.outputId:'','确认已回看并核对？仅登记到本机，不提交星图。'].filter(Boolean).join('\n'))) return;
        check(true);
        save({...old,outputId:source.outputId});
      });
    }
    if (old?.outputId) {
      const done=node('small','修复版 · '+old.outputId.slice(-8),'color:#23755d');
      done.title=old.outputId+' · 仅本机登记';line.append(done);
    }
    if (old) action('解除关联',()=>{
      if (window.confirm('解除这一版星图任务与原片和修复版的本机关联？会保留文件与审核反馈。')) save(null);
    });
    line.append(hide);
  }
  function open(record, parent) {
    close();
    const line=node('div','','display:flex;align-items:center;gap:9px;flex-wrap:wrap;padding:10px 14px;margin:10px 0;background:#fff8fa;border:1px solid #f1dce3;border-radius:12px');
    parent.append(line);
    view = {record:{...record},key:key(record),line};
    if (typeof MutationObserver!=='undefined') {
      const observer=view.observer=new MutationObserver(()=>{if(view?.line===line)draw()});
      for(const id of ['renderOutput','downloadVideo']) {
        const target=byId(id);
        if(target)observer.observe(target,{attributes:true,attributeFilter:['hidden','href']});
      }
    }
    draw();
  }
  for(const name of ['review-timeline-ready','review-timeline-cleared','review-output-changed']) {
    document.addEventListener(name,()=>{if(view)queueMicrotask(draw)});
  }
  window.addEventListener('storage',e=>{if(view && (!e.key || e.key===view.key))draw()});
  window.XTRepair=Object.freeze({open,read,close});
})();
