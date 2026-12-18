// Isolated extension content script. All state comes from the current visible
// task detail and its customer support widget. No chat transcript is persisted.
(() => {
  'use strict';
  if (globalThis.XTChat?.step) return;
  const compact = value => String(value || '').normalize('NFKC').replace(/\s+/gu, '');
  const text = node => String(node.innerText ?? node.textContent ?? '').trim();
  const key = node => compact(text(node));
  const query = (scope, selector) => [...scope.querySelectorAll(selector)];
  const unique = nodes => nodes.length === 1 ? nodes[0] : null;
  const fail = msg => { throw new Error(msg); };
  const inputSelector = 'textarea, [contenteditable="true"], input[type="text"], [role="textbox"]';
  const buttons = 'button,a,[role="button"],[role="menuitem"],[tabindex="0"]';
  const pass = (view, baseline, done = false, warning = '', reply = '') =>
    ({ view, done, warning, reply, baseline });
  const visible = node => {
    if (!node || !node.isConnected || node.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
    const box = node.getBoundingClientRect();
    if (!box.width || !box.height) return false;
    const css = getComputedStyle(node);
    return css.display !== 'none' && css.visibility === 'visible' && Number(css.opacity) > 0;
  };
  function task(id) {
    const url = new URL(location.href);
    const params = url.searchParams.getAll('task_id');
    if (typeof id !== 'string' || !/^[1-9]\d{9,19}$/.test(id) ||
      !['https://xingtu.cn','https://www.xingtu.cn'].includes(url.origin) || window !== window.top ||
      ![id, id + '/'].some(s => url.pathname === '/sup/creator/submission/detail/' + s) ||
      params.length !== 1 || params[0] !== id) fail('当前详情页和星图任务 ID 不一致，已暂停客服操作。');
    // A client-side route can change before the page actually finishes switching.
    const ids = query(document, 'body *').filter(n => !n.closest(inputSelector) &&
      n.textContent.length <= 72 && /^任务ID[:：]?\d{10,20}$/i.test(compact(n.textContent)) && visible(n))
      .map(n => key(n).replace(/^任务ID:?/i, ''));
    if (!ids.includes(id) || ids.some(v => v !== id)) fail('未能核实页面上的任务 ID，请检查详情页。');
  }
  function leaves(scope, predicate) {
    return query(scope, '*').filter(n => !n.closest('script,style,noscript,' + inputSelector) &&
      n.textContent.length <= 2000 && predicate(compact(n.textContent)) &&
      ![...n.children].some(c => predicate(compact(c.textContent))) && visible(n) && predicate(key(n)));
  }
  function widget(){
    const titles = leaves(document, v => v === '在线客服');
    if (titles.length > 1) fail('发现多个客服会话，请只保留当前任务的窗口。');
    if (!titles.length) return null;
    for (let n = titles[0].parentElement; n && n !== document.body; n = n.parentElement) {
      const box = n.getBoundingClientRect();
      if (box.width > 760 || box.height < 140) continue;
      const editors = query(n, inputSelector).filter(e => visible(e) && !e.querySelector(inputSelector));
      const field = unique(editors);
      if (field && !/搜索|查找/.test(field.getAttribute('placeholder') || '')) return {root:n, field};
    }
    fail('客服输入框未就绪或位于独立页面，请人工核对。');
  }
  function activate(node, boundary, id) {
    if (!node || !boundary.contains(node)) fail('未找到唯一操作入口，请人工处理。');
    const owner = node.closest(buttons);
    const action = owner && boundary.contains(owner) ? owner : node;
    if (!visible(action) || action.disabled || action.closest('[aria-disabled="true"]') ||
      getComputedStyle(action).pointerEvents === 'none' ||
      (action.tagName === 'A' && action.getAttribute('href') && action.getAttribute('href') !== '#') ||
      (action.closest('form') && action.type === 'submit')) fail('客服按钮无法安全操作，请手动处理。');
    task(id);
    action.click();
  }
  function role(node, root) {
    for (let n=node; n && n!==root; n=n.parentElement) {
      const attrs = ['data-role','data-sender','data-from','data-direction','aria-label','class']
        .map(s=>n.getAttribute(s) || '').join(' ').replace(/([a-z])([A-Z])/g,'$1-$2').toLowerCase();
      if (/(^|[\s_-])(robot|bot|system|systemtip|faq|recommend|suggest|shortcut)(?=$|[\s_-])|机器人|智能客服/.test(attrs)) return 'bot';
      if (/(^|[\s_-])(mine|outgoing|self|from-me|is-me|sent-by-me|send-msg|msg-right|message-right|bubble-right|visitor|me)(?=$|[\s_-])|我发送的|本人消息/.test(attrs)) return 'me';
      if (/(^|[\s_-])(agent|staff|operator|cs-agent|msg-left|message-left|incoming|bubble-left|from-service|agent-message|from-agent)(?=$|[\s_-])|人工客服消息|客服发来/.test(attrs) ||
        ['data-role','data-sender','data-from'].some(a=>/^(human|service)$/i.test(n.getAttribute(a)))) return 'agent';
    }
    return '';
  }
  const tags = [
    ['ended',/会话已结束|已结束本次会话|会话已关闭|会话已超时|请重新发起咨询/],
    ['human',/已为您接入人工|已接入人工客服|人工客服已接入|^人工(?:客服)?为您服务[!。~]*$|^工号\d+为您服务/],
    ['queued',/转接排队中|正在排队|^排队中|前面还有?\d+人(?:在)?排队/],
    ['category',/请点击问题类型.{0,10}转接人工客服/],
    ['busy',/当前为?人工服务高峰期|当前人工客服繁忙/],
    ['transfer',/^转人工$/],
    ['task',/任务ID[:：]?[1-9]\d{9,19}(?!\d)/i],
    ['bot',/猜你想问|换一批|智能客服|智能助手|常见问题|视频审核驳回|请选择您想咨询/]
  ];
  const kind = value => tags.find(([,re])=>re.test(value))?.[0];
  function inspect(chat, taskId, baseline, requestText) {
    const {root} = chat;
    const nodes = leaves(root,v=>!!kind(v));
    const events = nodes.map(n=>({n,k:kind(key(n)),v:key(n),role:role(n,root)}));
    const sent = events.filter(x=>x.k==='task' && x.v===compact(requestText)&&!['agent','bot'].includes(x.role));
    const different = events.some(e=>[...e.v.matchAll(/任务ID:?([1-9]\d{9,19})(?!\d)/ig)].some(m=>m[1]!==taskId));
    if (different) fail('会话中出现其他任务编号，请人工确认，未执行发送。');
    if (sent.length > 1) fail('发现多条相同提审请求，请人工核对。');
    const args = /^x1:(\d+):(\d+):(\d+):(\d+)$/.exec(baseline);
    const count = k => events.filter(x=>x.k===k).length;
    const current = ['x1',taskId,count('human'),count('transfer'),count('ended')].join(':');
    if (baseline && (!args || args[1]!==taskId || +args[4]!==count('ended') ||
      +args[2]>count('human') || +args[3]>count('transfer'))) fail('客服会话已更换或消息不完整，请人工核对。');
    if (sent.length) {
      if (!args || count('transfer')<=+args[3] || count('human')<=+args[2])
        fail('已显示该任务的提审消息，未核实本轮归属，请人工核对。');
      const sentAt=events.indexOf(sent[0]);
      const transferAt=events.findLastIndex(x=>x.k==='transfer');
      const humanAt=events.findLastIndex(x=>x.k==='human');
      if (!(transferAt>=0&&transferAt<humanAt&&humanAt<sentAt))fail('提审消息与客服接入顺序不符，请人工核对。');
      return {view:'sent',baseline,sent:sent[0].n};
    }
    if (events.some(e=>e.k==='task')) fail('对话中已有任务消息，请先核对，防止重复提审。');
    const transfer = events.findLastIndex(x=>x.k==='transfer');
    const end = events.findLastIndex(x=>x.k==='ended');
    if (args && count('transfer')>+args[3]) {
      if (transfer<=end || ['bot','agent'].includes(events[transfer].role)) fail('未确认本次转人工消息。');
      const after=events.slice(transfer+1);
      const last=after.filter(x=>['human','category','busy','queued','ended'].includes(x.k)&&x.role!=='me').at(-1);
      if (last?.k==='human' && count('human')>+args[2] && last.role!=='bot') return {view:'human',baseline};
      if (['category','queued','busy'].includes(last?.k)) return {view:last.k,baseline};
      if (events.some(x=>x.k==='queued'))return {view:'queued',baseline};
      return {view:'unknown',baseline,warning:'已尝试转人工，等待新的接入提示。'};
    }
    const active=events.slice(end+1);
    if (active.some(x=>['human','queued','busy','category'].includes(x.k)) ||
      active.some(x=>x.k==='transfer' && x.role==='me')) fail('存在未核实的客服会话，请人工查看后再操作。');
    if (active.some(x=>x.k==='bot'))return {view:'bot',baseline:baseline||current};
    return {view:'unknown',baseline,warning:'等待在线客服界面就绪。'};
  }
  const feedback = /通过|未过|驳回|拒绝|拒审|审核结果|违规|建议修改|需修改|需要修改|审核失败|整改|审核意见|不符合|不予发布|不支持发布/;
  function candidate(chat,sent,id) {
    const rows=leaves(chat.root, v=>!!v && (feedback.test(v)||/任务ID/i.test(v)));
    const pieces=[];
    for (const n of rows) {
      if (!(sent.compareDocumentPosition(n)&4) || sent.contains(n) || role(n,chat.root)!=='agent') continue;
      const v=key(n);
      if (/转人工|排队|接入人工|为您服务|稍等|稍候|请提供|猜你想问|欢迎|正在查询|智能客服|机器人|提交审核中|常见问题|如何处理|审核驳回$/.test(v)) continue;
      if (/任务ID/i.test(v)&&!v.includes(id)) return '';
      if (feedback.test(v) && !pieces.includes(text(n))) pieces.push(text(n));
    }
    const v=pieces.join('\n');
    return v.length<=2000?v:'';
  }
  function draft(field) {return field.isContentEditable?text(field):String(field.value||'').trim()}
  async function type(chat, content) {
    const field=chat.field;
    if (field.readOnly || field.disabled || draft(field)) fail('客服输入框忙或已有草稿，未覆盖。');
    if (field.isContentEditable) field.textContent=content;
    else {
      const proto = field.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto,'value').set.call(field,content);
    }
    field.dispatchEvent(new Event('input',{bubbles:true}));
    await new Promise(r=>setTimeout(r,150));
  }
  let running=false;
  async function step({taskId,mode='probe',transferCount=0,baseline='',requestText='',previous=''}={}) {
    if (running) return pass('unknown',baseline,false,'客服步骤正在执行。');
    running=true;
    try {
      task(taskId);
      const request='您好，请帮忙提审。任务ID：'+taskId;
      if (requestText && requestText!==request) fail('提审文案或任务 ID 未核实，已暂停。');
      const chat=widget();
      if (!chat) {
        if (mode!=='open') return pass('closed',baseline,false,'在线客服未打开或无法读取，请核对。');
        const item=unique(leaves(document, v=>v==='客服').filter(n=>{
          const b=n.getBoundingClientRect();return b.left>innerWidth*.55&&b.top>innerHeight*.35;
        }));
        activate(item,document,taskId);
        return pass('closed',baseline,true);
      }
      const state=inspect(chat,taskId,baseline,request);
      const {view,warning=''}=state;
      if (mode==='probe'||mode==='open') return pass(view,state.baseline,false,warning);
      if (mode==='collect') {
        if (view!=='sent'||!baseline)return pass(view,state.baseline,false,'没有本轮提审回显，请人工核对。');
        const reply=candidate(chat,state.sent,taskId);
        return pass(view,baseline,!!reply&&reply!==previous,warning,reply===previous?'':reply);
      }
      if (!baseline&&mode!=='transfer') fail('缺少本轮会话起点，暂停发送。');
      if (mode==='category'&&view==='category') {
        const item=unique(leaves(chat.root,v=>v==='审核问题'));
        if (!item || key(item.closest(buttons)||item)!=='审核问题') fail('审核问题入口不唯一，未点击。');
        activate(item,chat.root,taskId);return pass(view,baseline,true);
      }
      const route=mode==='transfer' && ((view==='bot'&&transferCount===0)||
        (view==='busy'&&transferCount===1&&baseline));
      if (!route && !(mode==='send'&&view==='human'&&baseline))return pass(view,state.baseline,false,warning||'尚未确认客服阶段，未发送。');
      const content=route?'转人工':request;
      await type(chat,content);
      task(taskId);
      const check=widget();
      if (!check || check.field!==chat.field || draft(check.field)!==content ||
        inspect(check,taskId,state.baseline,request).view!==view) fail('会话或内容已变化，请检查草稿，未点击发送。');
      const send=unique(leaves(check.root,v=>v==='发送'));
      if (!send || key(send.closest(buttons)||send)!=='发送')fail('没有找到唯一发送按钮，请核对输入框并手动发送。');
      activate(send,check.root,taskId);
      return pass(view,state.baseline,true);
    } catch(e) {
      return pass('unknown',baseline,false,typeof e.message==='string'&&/^[\u4e00-\u9fff]/.test(e.message)?e.message:'客服界面无法核实，操作已停止，请人工处理。');
    } finally {running=false}
  }
  globalThis.XTChat={step};
})();
