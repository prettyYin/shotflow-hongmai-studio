(function (root) {
  'use strict';

  function storageKey(workspace, product) {
    return 'shotflow.review.rules.v1:' + JSON.stringify([workspace || 'default', product || '默认产品']);
  }

  function load(workspace, product) {
    const raw = root.localStorage.getItem(storageKey(workspace, product));
    if (!raw) return [];
    const records = JSON.parse(raw);
    if (!Array.isArray(records)) throw new Error('商品规则格式异常，请检查本机存储。');
    return records;
  }

  function scan(text, source, productRules = [], legacyRules = [],context="") {
    const hits = [];
    const definitions = productRules.map(rule => ({ ...rule, productRule: true }));
    for (const group of legacyRules) {
      for (const word of Object.keys(group.replace || {})) {
        definitions.push({ id: 'base:' + word, word, source: 'both', label: group.label,
          level: group.level, suggestion: group.suggestion });
      }
    }
    for (const rule of definitions) {
      if (!rule.word || (rule.source !== 'both' && rule.source !== source)) continue;
      let pos = 0;
      while (pos < text.length) {
        const usePercent=/[%％]/.test(rule.word);
        const start = usePercent ? text.replace(/％/g,'%').indexOf(rule.word.replace(/％/g,'%'),pos) : text.indexOf(rule.word, pos);
        if (start === -1) break;
        const end = start + rule.word.length;
        pos = end;
        // Built-in ranking checks exclude ordinary instructions such as “第一步”.
        if (!rule.productRule && rule.word === '第一' && (root.SFFocus?.order(text,start,context)??/^\s*(?:[步条项章段页个次天点种]|部分)/u.test(text.slice(end)))) continue;
        if (hits.some(hit => hit.word === rule.word && hit.start === start && !rule.productRule)) continue;
        hits.push({ ruleId: rule.id, source, word: rule.word, start, end,
          label: rule.label, level: rule.level || 'medium', suggestion: rule.suggestion || '',
          evidence: rule.evidence || '', candidate: rule.candidate || '' });
      }
    }
    return hits.sort((left, right) => left.start - right.start || right.end - left.end);
  }

  function el(tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    return node;
  }

  function field(title, input) {
    const label = el('label', title);
    label.append(input);
    return label;
  }

  function button(text, action) {
    const node = el('button', text);
    node.type = 'button';
    node.className = 'ghost';
    node.addEventListener('click', action);
    return node;
  }

  const sourceNames = { both: '口播和字幕', voice: '口播', subtitle: '屏幕文字' };

  function mount(container, { workspace, product, onChange }) {
    const details = el('details');
    details.className = 'review-product-rules';
    details.append(el('summary', (product || '默认产品') + ' · 商品规则'));
    const list = el('div');
    const form = el('form');
    const word = el('input');
    word.required = true;
    const label = el('input');
    label.required = true;
    const source = el('select');
    for (const [value, name] of Object.entries(sourceNames)) {
      const option = el('option', name);
      option.value = value;
      source.append(option);
    }
    const evidence = el('textarea');
    const candidate = el('textarea');
    const status = el('p');
    status.setAttribute('role', 'status');
    const save = el('button', '保存商品规则');
    save.type = 'submit';
    save.className = 'primary';
    let editing = '';
    let previous = '';
    let records = [];
    form.append(field('触发表达', word), field('风险原因', label), field('扫描范围', source),
      field('商品依据或拒因出处', evidence), field('有依据的整句候选（可选）', candidate), save);
    function reset() {
      editing = '';
      previous = '';
      form.reset();
      save.textContent = '保存商品规则';
    }
    form.append(button('清空编辑', reset));
    root.fillReviewCandidate = rec=>{
      if((word.value||label.value||editing)&&!root.confirm('使用候选内容替换未保存的表单？'))return;
      reset();word.value=rec.word;label.value=rec.label;evidence.value=rec.evidence;source.value='both';details.open=true;
      form.scrollIntoView({block:'center'});word.focus();
    };

    function refresh() {
      records = load(workspace, product);
      list.replaceChildren();
      if (!records.length) list.append(el('p', '尚无自定义商品规则。'));
      for (const rule of records) {
        const row = el('div');
        row.className = 'finding';
        row.append(el('strong', rule.word), el('p', sourceNames[rule.source] + ' · ' + rule.label));
        if (rule.evidence) row.append(el('p', '依据　' + rule.evidence));
        row.append(button('编辑', () => {
          editing = rule.id;
          previous = JSON.stringify(rule);
          word.value = rule.word;
          label.value = rule.label;
          source.value = rule.source;
          evidence.value = rule.evidence || '';
          candidate.value = rule.candidate || '';
          save.textContent = '保存修改';
          word.focus();
        }), button('移除', () => {
          if (!root.confirm('移除商品规则“' + rule.word + '”？')) return;
          update(rule.id, JSON.stringify(rule), null);
        }));
        list.append(row);
      }
    }

    function update(id, expected, next) {
      try {
        const latest = load(workspace, product);
        const old = latest.find(rule => rule.id === id);
        if (expected && JSON.stringify(old) !== expected) {
          refresh();
          status.textContent = '此规则已在其他页面修改，请重新选择再编辑。';
          return;
        }
        if (next && latest.some(rule => rule.id !== id && rule.word === next.word && rule.source === next.source)) {
          status.textContent = '相同表达和扫描范围的规则已存在，请编辑已有规则。';
          return;
        }
        const result = latest.filter(rule => rule.id !== id);
        if (next) result.push(next);
        root.localStorage.setItem(storageKey(workspace, product), JSON.stringify(result));
        refresh();
        reset();
        status.textContent = next ? '规则已保存。' : '规则已移除。';
        if (onChange) onChange(result);
        document.dispatchEvent(new Event('review-product-change'));
      } catch (error) {
        status.textContent = '未能保存商品规则。' + error.message;
      }
    }
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!word.value.trim() || !label.value.trim()) return;
      if (candidate.value.trim() && !evidence.value.trim()) {
        status.textContent = '请补充整句候选使用的商品依据。';
        evidence.focus();
        return;
      }
      const id = editing || root.crypto.randomUUID();
      update(id, previous, { id, word: word.value.trim(), label: label.value.trim(),
        source: source.value, evidence: evidence.value.trim(), candidate: candidate.value.trim() });
    });
    details.append(list, form, status);
    container.replaceChildren(details);
    try { refresh(); } catch (error) { status.textContent = error.message; }
    return details;
  }

  function mountSentence(container, { text, source, hits = [], draft, onConfirm, onChange, corrections=[] }) {
    const editor = el('div');
    editor.className = 'review-sentence-editor';
    const reason = el('p');
    const input = el('textarea');
    const note = el('input');
    note.placeholder = '保留风险表达时，填写复核依据';
    const savedText = typeof draft === 'string' ? draft : draft && draft.text;
    input.value = savedText == null ? text : savedText;
    note.value = (draft && draft.evidence) || '';
    function value() {
      return { text: input.value.trim(), source, action: input.value.trim() === text.trim() ? '保留' : '修改',
        evidence: note.value.trim() };
    }
    function changed() {
      reason.textContent = '待确认';
      if (onChange) onChange(value());
    }
    input.addEventListener('input', changed);
    note.addEventListener('input', changed);
    for (const hit of hits) {
      editor.append(el('p', hit.word + ' · ' + hit.label));
      if (hit.evidence) editor.append(el('small', '依据　' + hit.evidence));
      if (hit.candidate) editor.append(button('采用整句候选：' + hit.candidate, () => {
        input.value = hit.candidate;
        note.value = hit.evidence;
        changed();
      }));
    }
    editor.append(field((sourceNames[source] || '') + '确认句', input));
    const basis=el('details');basis.className='extras';basis.open=!!note.value;basis.append(el('summary','复核依据'),note);editor.append(basis);
    if (source === 'voice' && root.speechSynthesis) {
      editor.append(button('系统音试听文案', () => {
        const sentence = input.value.trim();
        if (!sentence) { reason.textContent = '请先填写确认句'; return; }
        const speech = new SpeechSynthesisUtterance(sentence);
        speech.lang = 'zh-CN';
        const voice = root.speechSynthesis.getVoices().find(item => item.localService && /^zh/i.test(item.lang));
        if (!voice) { reason.textContent = '浏览器暂未提供本地中文声音，可在导出后试听'; return; }
        speech.voice = voice;
        root.speechSynthesis.cancel();
        root.speechSynthesis.speak(speech);
      }));
    }
    for(const p of root.Quality?.edits(text,[],corrections)||[])editor.append(button('校对 '+p.a+' → '+p.b,()=>{input.value=input.value.replace(p.a,p.b);changed()}));
    editor.append(button('确认整句', () => {
      const result = value();
      if (!result.text) { reason.textContent = '请填写确认句。'; return; }
      if (hits.some(hit => result.text.includes(hit.word)) && !result.evidence) {
        basis.open=true;reason.textContent = '确认句仍含命中表达，请修改或填写保留依据。';
        return;
      }
      reason.textContent = '已确认';
      if (onConfirm) onConfirm(result);
    }), reason);
    reason.setAttribute('role', 'status');
    container.replaceChildren(editor);
    return editor;
  }

  root.ReviewRules = { load, scan, mount, mountSentence };
})(globalThis);
