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
      if (x) {
        const c=current();
        const seconds=c?.reviewId===x.reviewId?c.duration:x.duration;
        const why=conflict(r,seconds);
        return {sourceName:x.sourceName,outputId:why?'':x.outputId,previousId:why?x.outputId:'',conflict:why};
      }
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
  const stamp=v=>String(Math.floor(v/60)).padStart(2,'0')+':'+String(Math.floor(v%60)).padStart(2,'0');
  function inspectTiming(r){
    const notes=text(r.manualNote).split('【闭环测试')[0];
    const upload=notes.match(/(?:星图详情|星图|送审)(?:视频|原片)?时长\s*[:：]?\s*(\d{1,3})[:：]([0-5]\d)(?!\d)/);
    const expected=Number(r.durationSec)>0?Number(r.durationSec):upload?Number(upload[1])*60+Number(upload[2]):0;
    const ranges=[];
    const last=r.contacts?.at(-1);
    const raw=[last?.final?last.text:'',r.reason,r.feedbackOnly??r.reply,r.commercialPrevious?'':r.commercial].filter(Boolean).join('\n');
    for(const m of raw.matchAll(/(?<![\d:：])(\d{1,3})[:：]([0-5]\d)\s*(?:-|至|到|–|—|~|～)\s*(\d{1,3})[:：]([0-5]\d)(?![\d:：])\s*(s\b|秒)?/gi)){
      const prefix=raw.slice(Math.max(0,m.index-12),m.index);
      if(!m[5]&&!/(视频|时间点|片中|画面|字幕|口播|第)\s*[:：]?\s*$/.test(prefix))continue;
      if(/客服在线|服务时间|等候|工作时间|咨询时间/.test(prefix))continue;
      const start=+m[1]*60+Number(m[2]),end=+m[3]*60+Number(m[4]);
      if(end>start&&!ranges.some(x=>x.start===start&&x.end===end))ranges.push({start,end});
    }
    return {expected,ranges};
  }
  function conflict(r,seconds){
    const {expected,ranges}=inspectTiming(r);
    if(!expected&&!ranges.length)return '';
    if(!Number.isFinite(seconds)||seconds<=0)return '请先核实送审原片时长';
    const over=ranges.find(x=>x.start>=seconds||x.end>seconds+1);
    const mismatch=expected&&Math.abs(seconds-expected)>1;
    if(!mismatch&&!over)return '';
    return '版本不符 · '+(expected?'星图 '+stamp(expected)+'，':'')+'本机 '+stamp(seconds)+(over?'，反馈 '+stamp(over.start)+'–'+stamp(over.end)+' 超出片长':'')+'。请选择送审原片。';
  }
  // Only explicitly video-relative positions. Never treat chat times or wait estimates as offsets.
  function positions(r, duration) {
    const offsets = new Set();
    if(conflict(r,duration))return [];
    const {ranges}=inspectTiming(r);
    for(const range of ranges)offsets.add(range.start);
    const raw = [text(r.reason),text(r.feedbackOnly??r.reply),text(r.manualNote).split('【闭环测试')[0]], ad=r.commercialPrevious?'':text(r.commercial);
    for(const m of ad.matchAll(/(?:违规点|视频|片中|时间点|画面)\s*[:：]?\s*(\d{1,3})\s*m\s*([0-5]?\d)\s*s\b/gi)){
      const t=Number(m[1])*60+Number(m[2]);
      if(t<duration)offsets.add(t);
    }
    for (const m of [...raw,ad].join('\n').matchAll(/(?:第|(?:视频|片中|画面|字幕|口播|时间点|时间戳)\s*[在第约:：]?)[ \t]*(\d{1,4}(?:\.\d{1,3})?)\s*(?:秒|s\b)/gi)) {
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
    const issue = [r.reason, r.reply,r.commercial&&!r.commercialPrevious?'千川商业审核\n'+r.commercial:''].map(text).filter(Boolean).join('\n');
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
      if(key(r)!==v.key||JSON.stringify(old)!==JSON.stringify(stored(r))) throw Error('本机关联已变化，请重新打开核对。');
      if (!same(live,source) || (output && live.outputId !== source.outputId)) throw Error('当前视频或修复版已变化，请重新核对。');
      const why=conflict(r,live.duration);
      if(why)throw Error(why);
      return live;
    }
    function save(next) {
      if (key(r) !== v.key || JSON.stringify(old)!==JSON.stringify(stored(r))) throw Error('关联已变化，请核对最新记录。');
      if (next) localStorage.setItem(v.key,JSON.stringify(next));
      else localStorage.removeItem(v.key);
      draw();
      document.dispatchEvent(new Event('xt-bind'));
    }
    const why=source&&conflict(r,source.duration);
    const {expected,ranges}=inspectTiming(r);
    const oldIssue=old&&conflict(r,same(old,source)?source.duration:old.duration);
    if(why)line.append(node('strong',why,'color:#ae2248;flex:1 0 100%;font-size:14px'));
    else if(expected||ranges.length)line.append(node('strong',[expected?'送审时长 '+stamp(expected):'',...ranges.map(x=>'复核 '+stamp(x.start)+'–'+stamp(x.end))].filter(Boolean).join(' · '),'color:#953651;font-size:14px'));
    const info = old&&!oldIssue ? '已关联 '+old.sourceName : source ? '当前 '+source.sourceName : '请选原片，识别完成后确认';
    const badge = node('small',info,'max-width:210px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#62596a');
    badge.title = info; line.append(badge);
    if ((!old||oldIssue&&!same(old,source)) && source && !why) action(old?'核对并更换原片':'确认关联',()=>{
      if (!window.confirm(['请核对星图任务 '+tag,r.title,r.uploadedAt,'镜策原片 '+source.sourceName,old?'此前关联将移入本机历史，原文件不变。':'','确认是本次送审的视频版本？'].filter(Boolean).join('\n'))) return;
      check();
      const history=old?[...(old.history||[]),{reviewId:old.reviewId,itemId:old.itemId,sourceName:old.sourceName,outputId:old.outputId,duration:old.duration}]:[];
      save({itemId:text(r.itemId),reviewId:source.reviewId,sourceName:source.sourceName,duration:source.duration,outputId:'',history});
    },true);
    if (why || !old || !same(old,source)) {
      if (old&&!why&&!oldIssue) line.append(node('small','当前视频与记录未匹配'));
      action('选择原片',()=>byId('videoInput')?.click());
    } else {
      action('逐句修复',()=>{
        check();
        window.deskTab('edit');
        byId('rowSearch')?.focus();
      },true);
      const times = positions(r,source.duration);
      if(ranges.some(x=>x.end-x.start>8))line.append(node('small','长段反馈请连看上下文，先确定原生叙事和补拍方案。仅短镜头提供选镜建议。','flex-basis:100%;color:#805322'));
      if (times.length) {
        let selected=times.length===1?times[0]:null;
        const select = node('select','','font-size:13px;max-width:150px;padding:5px');
        select.setAttribute('aria-label','定位反馈明确指出的秒数');
        select.append(new Option('定位画面',''));
        times.forEach(t=>{
          const m=ranges.find(x=>x.start===t);
          select.append(new Option(m?stamp(m.start)+'–'+stamp(m.end):t+' 秒',String(t)));
        });
        select.onchange=()=>{
          if (view!==v || select.value==='') return;
          selected=null;
          const t=Number(select.value),player=byId('videoPreview');select.value='';
          try{check()}catch(e){window.alert(e.message);return}
          if (!same(source,current()) || !player?.currentSrc || conflict(r,player.duration) || !(t<player.duration)) {
            window.alert('请等待已关联的原片加载，再核对时间。');return;
          }
          player.pause();player.currentTime=t;player.scrollIntoView({block:'nearest'});
          selected=t;
        };
        line.append(select);
        const short=t=>!ranges.some(m=>m.start===t&&m.end-m.start>8);
        if(times.some(short))action('选镜建议',()=>{
          const live=check(),tl=window.reviewTimelineUI?.data;
          if(selected===null)throw Error('请先从「定位画面」选择具体时间。');
          if(!short(selected))throw Error('长段创意问题请先重做内容，不能整段自动换镜。');
          if(!tl||tl.taskId!==live.reviewId||!window.SFActions?.add||!window.InFilm?.rank||!window.sfShotContext)throw Error('本片选镜尚未准备好，请先完成本片识别。');
          const range=ranges.find(m=>m.start===selected);
          const start=range?selected:Math.max(0,selected-1);
          const end=Math.min(live.duration,range?range.end:selected+1);
          if(!(end-start>=0.15&&end-start<=8))throw Error('请先人工核对替换的起止秒数。');
          const player=byId('videoPreview');
          if(!player?.currentSrc||!Number.isFinite(player.duration)||Math.abs(player.duration-live.duration)>1||conflict(r,player.duration))throw Error('请等待送审原片加载后核对版本。');
          player.pause();player.currentTime=selected;
          window.SFActions.add(document.createElement('div'),{key:'manual',id:'xt-'+crypto.randomUUID(),start,end},tl);
        });
        if(times.some(t=>!ranges.some(m=>m.start===t)))line.append(node('small','单点默认看前后各 1 秒，可手调。预览候选后再确认。'));
      }
      if (source.outputId && old.outputId!==source.outputId) action('登记修复版',()=>{
        if (!window.confirm(['星图任务 '+tag,old.sourceName,'修复版 '+source.outputId,old.outputId?'将替换上次登记的修复版 '+old.outputId:'','确认已回看并核对？仅登记到本机，不提交星图。'].filter(Boolean).join('\n'))) return;
        check(true);
        save({...old,duration:source.duration,outputId:source.outputId});
      });
    }
    if (old?.outputId) {
      const done=node('small',(oldIssue?'旧关联 · ': '修复版 · ')+old.outputId.slice(-8),oldIssue?'color:#755821':'color:#23755d');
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
  window.XTRepair=Object.freeze({open,read,close,inspectTiming});
})();
