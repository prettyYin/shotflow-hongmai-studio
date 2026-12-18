// Isolated-world adapter injected by this extension's worker only after optional
// host permission, per-upload consent, unique frame and task witness checks.
(() => {
  'use strict';
  if (globalThis.XTFrameBound || typeof globalThis.XTFrameChatFactory!=='function') return;
  const permittedParent = new Set(['https://xingtu.cn','https://www.xingtu.cn']);
  const here=document;
  const href=location.href;
  const result=(warning,changed=true)=>({view:'unknown',done:false,reply:'',baseline:'',warning,changed});
  const directChild=()=>{
    try {
      if (document!==here || location.href!==href || location.origin!=='https://ngcc.bytedance.com' ||
          window===window.top || window.parent!==window.top) return false;
      const parents=Array.from(location.ancestorOrigins||[]);
      const refer=here.referrer?new URL(here.referrer).origin:'';
      if (parents.length && (parents.length!==1 || !permittedParent.has(parents[0])))return false;
      if (refer && (!permittedParent.has(refer)||parents.length&&refer!==parents[0]))return false;
      return !!(refer||parents.length);
    } catch {return false}
  };
  if (!directChild()) return;
  const fromWorker=sender=>sender && sender.id===chrome.runtime.id && !sender.tab &&
    (!sender.url || sender.url===chrome.runtime.getURL('worker.js')) &&
    (!sender.origin || sender.origin==='chrome-extension://'+chrome.runtime.id);
  let session, busy=false, retired=false;
  function current(id) {
    if (!directChild() || !here.hidden || retired || !session || session.taskId!==id)
      throw Error('客服窗口、后台状态或任务已变化，请人工核对。');
  }
  const bridge=globalThis.XTFrameChatFactory(current);
  const allowed=new Set(['probe','transfer','category','send','collect']);
  async function dispatch(m) {
    const {mode,taskId,nonce,baseline='',transferCount=0,previous=''}=m;
    const action=['transfer','category','send'].includes(mode);
    if (!allowed.has(mode)||typeof taskId!=='string'||!/^[1-9]\d{9,19}$/.test(taskId)||
        typeof nonce!=='string'||!/^[a-zA-Z0-9_-]{16,128}$/.test(nonce)||
        typeof baseline!=='string'||typeof previous!=='string'||previous.length>2000||
        ![0,1,2].includes(transferCount)||m.requestText!=null)
      return result('独立客服会话参数无效。');
    if (!session) {
      if (mode!=='probe'||baseline||transferCount) return result('客服窗口已重载，无法确认之前的会话。');
      session={taskId,nonce,baseline:'',transfers:0,selected:false,attempt:false,view:''};
    }
    if (session.nonce!==nonce || session.taskId!==taskId || session.baseline!==baseline)
      return result('独立客服会话或任务已变化，请人工核对。');
    current(taskId);
    if (action && (!session.baseline||session.attempt))return result('已尝试提审或未核实本轮起点，禁止重复操作。');
    // Keep local one-shot guards even when response delivery to the worker fails.
    if (mode==='transfer') {
      if (transferCount!==session.transfers || transferCount>=2 || session.selected ||
          !((transferCount===0 && session.view==='bot') ||
            (transferCount===1 && session.view==='busy' && Date.now()-session.lastTransfer>=15000)))
        return result('转人工阶段不符，请检查客服窗口。');
      session.transfers++;session.lastTransfer=Date.now();
    } else if (mode==='category') {
      if (!session.transfers || session.selected || session.view!=='category')return result('审核问题选择未核实或已处理。');
      session.selected=true;
    } else if (mode==='send') {
      if (!session.transfers || session.view!=='human')return result('无法核对本次人工接入，未发送。');
      session.attempt=true;
    } else if (mode==='collect'&&!session.attempt) return result('本轮没有经过核实的提审请求。');
    const observed=await bridge.step({mode,taskId,baseline,transferCount,previous});
    current(taskId);
    if (mode==='probe' && !session.baseline && observed.view==='bot')session.baseline=observed.baseline;
    if (mode==='probe' && ['busy','queued','category','human','sent'].includes(observed.view) && !session.transfers ||
        observed.view==='sent'&&!session.attempt) {
      retired=true;return result('会话中发现本次操作以外的消息，已暂停。');
    }
    if (action && !observed.done) retired=true;
    if (!action) session.view=observed.view;
    return {...observed,baseline:session.baseline};
  }
  chrome.runtime.onMessage.addListener((message,sender,respond)=>{
    if (message?.kind!=='frame-chat' || !fromWorker(sender))return;
    if (busy) {respond(result('上一项客服操作尚未完成。'));return false}
    busy=true;
    dispatch(message).catch(()=>result('无法核实当前后台会话，请人工接手。'))
      .then(res=>{busy=false;respond(res)});
    return true;
  });
  window.addEventListener('pagehide',()=>{ retired=true },{once:true});
  globalThis.XTFrameBound=true;
})();
