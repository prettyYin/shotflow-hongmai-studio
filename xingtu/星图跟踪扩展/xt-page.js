// Content script for a single visible Xingtu creator submission page.
// No network, browser storage, chat interaction or cross-origin frame access.
(() => {
  'use strict';
  const norm = x => String(x || '').replace(/[\u200b-\u200d\ufeff]/g, '').replace(/\s+/g,' ').trim();
  const sleep = n => new Promise(r => setTimeout(r,n));
  const empty = (taskId, warning, blockChat = true) => ({
    taskId, uploadedAt:'', itemId:'', title:'', status:'unknown', summary:'', reason:'', warning, blockChat
  });
  const taskRE = /任务\s*(?:ID|编号)\s*[:：]?\s*(\d{10,20})(?!\d)/ig;
  const itemRE = /视频\s*ID\s*(?:[（(]\s*Item\s*ID\s*[）)])?\s*[:：]?\s*(\d{10,20})(?!\d)/ig;
  const stampRE = /\b(20\d\d-\d\d-\d\d)\s+(\d\d:\d\d:\d\d)\b/g;
  const allIds = (text, re) => [...new Set([...text.matchAll(re)].map(x=>x[1]))];
  const timestamps = x => [...norm(x).matchAll(stampRE)].map(m => m[1]+' '+m[2]);
  const validStamp = stamp => {
    const n = Date.parse(stamp.replace(' ','T')+'Z');
    return Number.isFinite(n) && new Date(n).toISOString().slice(0,19).replace('T',' ')===stamp;
  };
  function checkIdentity(taskId, href, labels) {
    if(typeof taskId!=='string'||!/^\d{10,20}$/.test(taskId))return '需提供完整的文本任务 ID';
    let url;
    try{url=new URL(href)}catch{return '任务地址无效'}
    if(!['https://xingtu.cn','https://www.xingtu.cn'].includes(url.origin) ||
       !new RegExp('^/sup/creator/submission/detail/'+taskId+'/?$').test(url.pathname) ||
       url.searchParams.getAll('task_id').some(x=>x!==taskId))return '星图任务地址与登记的任务 ID 不符';
    const ids=allIds(norm(labels),taskRE);
    if(ids.length!==1||ids[0]!==taskId)return '未能唯一核对页面任务 ID，请检查登录状态与任务详情';
    return '';
  }
  function rowInfo(raw) {
    const text=norm(raw), d=[...text.matchAll(stampRE)];
    if(d.length!==1)return null;
    const time=d[0], uploadedAt=time[1]+' '+time[2];
    const pre=text.slice(0,time.index).trim(), tail=text.slice(time.index+time[0].length).trim();
    const ids=allIds(text,itemRE);
    let status='unknown', summary='';
    // Only explicit, whole-row outcomes. Individual review subchecks and chat are excluded at collection.
    const negative=tail.match(/(?:审核未通过|审核不通过|审核失败|审核拒绝|审核驳回|申诉未通过|申诉失败|视频与线上视频重复度过高|平台审核拒绝)(?:\s*[，,]\s*申诉未通过)?/);
    const success=tail.match(/^(?:视频|平台|作品)?审核(?:已)?通过(?=$|\s)/);
    const waiting=tail.match(/(?:^|\s)(?:作品|平台|视频|申诉)?(?:审核中|待审核|审核进行中|审核排队中|申诉中)(?=$|\s)/);
    const hasReason=tail.includes('审核失败原因');
    if(!/视频规范|安全初审|商业审核|内容审核|风险剧目版权审核|申诉审核未通过|查看详情|在线客服/.test(tail)) {
      if((negative||hasReason)&&!success&&!waiting){
        status='rejected';
        summary=(hasReason&&tail.split('审核失败原因')[0].trim() || negative?.[0] || '有审核失败提示').slice(0,140);
      } else if(success&&!negative&&!hasReason&&!waiting){status='approved';summary=success[0].trim()}
      else if(waiting&&!success){status='pending';summary=waiting[0].trim()}
    }
    return {uploadedAt,itemId:ids.length===1?ids[0]:'',title:pre.replace(/上传时间\s*[:：]?$/,'').trim().slice(-140),status,summary};
  }
  function choose(rows) {
    if(!rows.length)return {warning:'未找到带上传时间的作品，请核对任务详情是否加载完成'};
    if(rows.some(r=>!validStamp(r.uploadedAt)))return {warning:'上传时间格式有误，请核对作品'};
    const sorted=[...rows].sort((a,b)=>b.uploadedAt.localeCompare(a.uploadedAt));
    const first=sorted[0];
    if(sorted[1]?.uploadedAt===first.uploadedAt)return {warning:'同一秒有多条作品，无法唯一确定最新版'};
    if(first.status==='unknown')return {row:first,warning:'最新作品的审核状态不明确，请人工核对'};
    const sameMinute=sorted.filter(r=>r.uploadedAt.slice(0,16)===first.uploadedAt.slice(0,16));
    if(sameMinute.length>1&&!first.itemId)return {warning:'同一分钟有多条作品，缺少唯一视频 ID，需人工核对'};
    return {row:first};
  }
  // Status checks also contain "视频时长 审核通过". Only read the numeric field
  // in the video metadata footer. Zero means the player is still loading.
  function footerDuration(text){
    const pieces=text.split(/(?:^|\s)视频内容(?=\s|[:：]|$)/);
    if(pieces.length!==2)return;
    const footer=pieces[1];
    if(footer===text||footer.split(/视频\s*时长/).length!==2)return;
    const value=footer.split(/视频\s*时长/)[1].replace(/^\s*[:：]?\s*/,'');
    const time=value.match(/^(?:(\d{2})[:：])?(\d{2})[:：]([0-5]\d)(?=\s|$)/);
    if(!time||time[1]&&Number(time[2])>=60||/^\s*(?:[\/~～至-]|\d+[:：])/.test(value.slice(time[0].length)))return;
    return Number(time[1]||0)*3600+Number(time[2])*60+Number(time[3]);
  }
  function commercialInfo(text){
    // Never include the preview, the general content decision, or chat controls.
    const blocks=text.split(/(?:^|\s)商业审核(?=\s|[:：]|$)/);
    if(blocks.length!==2)return;
    const footer=blocks[1].split(/\s视频内容(?=\s|[:：]|$)/);
    if(footer.length!==2)return;
    const part=footer[0],heads=[...part.matchAll(/巨量千川\s*(预审|品牌广告审核)/g)];
    if(!heads.length||new Set(heads.map(h=>h[1])).size!==heads.length)return;
    const sections=[];
    for(const [i,h] of heads.entries()){
      const value=norm(part.slice(h.index+h[0].length,heads[i+1]?.index)
        .replace(/^\s*[:：]\s*/,'').replace(/(?:咨询客服|详细说明|展开详情|收起详情)\s*$/,''));
      if(!/^(?:广告)?审核(?:未通过|不通过|已?通过|中|拒绝|驳回)(?=[\s,，。.:：]|$)/.test(value))return;
      sections.push('巨量千川'+h[1]+'\n'+value);
    }
    const result=sections.join('\n\n');
    if(result.length<=6000)return result;
  }
  function detailInfo(raw, row, parts) {
    const text=norm(raw);
    const fail=warning=>({warning,reason:'',itemId:''});
    if(!/查看详情/.test(text))return fail('没有找到查看详情抽屉');
    const ut=[...text.matchAll(/上传时间\s*[:：]?\s*(20\d\d-\d\d-\d\d)\s+(\d\d:\d\d)(:\d\d)?/g)];
    if(ut.length!==1)return fail('详情里缺少唯一上传时间');
    const stamp=ut[0][1]+' '+ut[0][2]+(ut[0][3]||'');
    if(!row.uploadedAt.startsWith(stamp))return fail('详情上传时间与最新作品不一致');
    const ids=allIds(text,itemRE);
    if(ids.length!==1||row.itemId&&row.itemId!==ids[0])return fail('详情视频 ID 缺失或与最新作品不符');
    const itemId=ids[0];
    const tasks=allIds(text,taskRE),extra={};
    if(tasks.length&&row.taskId&&(tasks.length!==1||tasks[0]!==row.taskId))return fail('详情所属任务与登记任务不符，已停止');
    if(!tasks.length||tasks.length===1&&tasks[0]===row.taskId){
      const durationSec=footerDuration(text),commercial=commercialInfo(text);
      if(durationSec>0)extra.durationSec=durationSec;
      if(commercial)extra.commercial=commercial;
    }
    const content=text.indexOf('内容审核');
    if(content<0)return {itemId,...extra,reason:'',warning:'详情缺少内容审核分区，请人工查看原文'};
    const part=text.slice(content).split(/风险剧目版权审核|商业审核|视频规范|巨量千川\s*(?:预审|品牌广告审核)/)[0];
    const starts=[...part.matchAll(/(?:(?:申诉|内容)?审核\s*(?:未通过|不通过|驳回)|申诉\s*未通过)(?:[，,]?\s*请修改(?:您的视频|后重新上传))?/g)];
    const reasons=[];
    for(let i=0;i<starts.length;i++){
      const start=starts[i];
      let chunk=part.slice(start.index+start[0].length,starts[i+1]?.index);
      chunk=chunk.split(/(?:安全初审|剧目版权审核|风险审核|版权审核|商业初审|内容复审|商业复审)\s*(?:审核)?(?:已)?通过/)[0];
      chunk=norm(chunk.replace(/详细说明|展开详情|收起详情|收起说明|内容审核规则|查看规则/g,' ').replace(/^[，,。.:：\s]+/,'').replace(/\s内容审核\s*$/,'').replace(/^(?:内容审核\s*)?(?:审核|预审)?(?:已)?通过\s*/,''));
      const key=i+' '+start[0].replace(/\s/g,'');
      const previous=parts?.get(key)||'';
      if(chunk && !/^(?:整段视频[，,]?|内容审核|规则|请修改|请修改后重新上传|请修改您的视频|审核通过|审核未通过|申诉未通过|展开|收起)$/.test(chunk)){
        const next=start[0]+'\n'+chunk;
        // When a second disclosure closes the first one, retain the earlier expanded text.
        const result=previous.startsWith(next)?previous:next;
        parts?.set(key,result);
        reasons.push(result);
      }else if(previous){
        reasons.push(previous);
      }
    }
    const reason=[...new Set(reasons)].join('\n\n');
    if(reason.length>6000)return {itemId,...extra,reason:'',warning:'详情文字过长，请人工核对'};
    const appeal=/申诉\s*未通过/.test(row.summary||'');
    const incomplete=starts.length!==reasons.length||appeal&&(!starts.some(s=>s[0].startsWith('申诉'))||!starts.some(s=>!s[0].startsWith('申诉')));
    return {itemId,...extra,reason,warning:!reason?'未取得明确的拒审建议，请人工查看详细说明':incomplete?'未读全审核或申诉说明，请人工核对。':''};
  }

  const vis=n=>{
    if(!n||!n.isConnected||n.hidden||n.getAttribute('aria-hidden')==='true')return false;
    const style=getComputedStyle(n);
    if(style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse'||style.opacity==='0')return false;
    return style.display==='contents'||n.getClientRects().length>0;
  };
  function ignored(n){
    const role=n.getAttribute('role')||'';
    return /^(SCRIPT|STYLE|NOSCRIPT|IFRAME|TEMPLATE|INPUT|TEXTAREA|SVG|CANVAS|FORM)$/i.test(n.tagName)||
      n.isContentEditable||role==='log'||role==='textbox'||
      /(?:customer[-_]?service|online[-_]?service|chat(?:[-_]|box|panel|window|message)|im[-_]container|byted[-_]im)/i.test(String(n.className)+' '+n.id);
  }
  // Collect direct rendered text nodes once. Nested wrappers preserve ancestry for row isolation.
  function surface(root, excludeDrawer=true){
    const byNode=new Map(), leaves=[];
    function walk(n){
      if(!vis(n)||ignored(n))return '';
      if(excludeDrawer&&(n.matches('[role="dialog"],dialog,[aria-modal="true"]')||/drawer/i.test(String(n.className))))return '';
      const parts=[],start=leaves.length;
      for(const child of n.childNodes){
        if(child.nodeType===3){
          const value=norm(child.nodeValue);
          if(value){leaves.push({n,value});parts.push(value)}
        }else if(child.nodeType===1){
          const value=walk(child);
          if(value)parts.push(value);
        }
      }
      const result=parts.join(' ');
      if(/在线客服/.test(result)&&!result.includes('我的任务')&&!result.includes('制作视频')&&!result.includes('任务详情')){
        leaves.splice(start);return ''
      }
      if(result)byNode.set(n,result);
      return result;
    }
    return {byNode,leaves,text:walk(root)};
  }
  function collect(s){
    const rows=[],seen=new Set();
    for(const {n,value} of s.leaves){
      if(!/\d\d:\d\d:\d\d/.test(value))continue;
      let chosen,stamp;
      for(let x=n;x&&x!==document.body;x=x.parentElement){
        const text=s.byNode.get(x)||'';
        const ts=timestamps(text);
        if(ts.length>1||text.length>900)break;
        if(!ts.length)continue;
        if(/任务时间|交付截止|任务详情|查看详情|视频发布须知|在线客服|操作时间|更新时间|创建时间|审核时间|发布时间|提交截止|任务\s*ID|工作台/i.test(text)){
          if(!chosen?.title&&chosen?.status==='unknown')chosen=null;
          break;
        }
        stamp=ts[0];
        const row=rowInfo(text);
        if(row)chosen={...row,node:x};
        if(row?.title&&(row.status==='rejected'?text.includes('审核失败原因'):row.status!=='unknown'))break;
      }
      if(!stamp||!chosen||seen.has(chosen.node))continue;
      seen.add(chosen.node);rows.push(chosen);
    }
    return rows;
  }
  function view(taskId){
    const s=surface(document.body),warning=checkIdentity(taskId,location.href,s.text);
    if(warning)return {warning};
    return {...choose(collect(s)),s};
  }
  function enabled(el){
    if(!el||!vis(el)||el.closest('[disabled],[aria-disabled="true"],[inert],form,[contenteditable="true"]'))return false;
    if(getComputedStyle(el).pointerEvents==='none')return false;
    const a=el.closest('a');
    const href=(a?.getAttribute('href')||'').trim();
    return !a||(!a.target&&(!href||href==='#'||/^javascript:void\(0\);?$/i.test(href)));
  }
  function exact(root,name){
    const result=[];
    for(const node of root.querySelectorAll('a,span,button,div,summary,[role="button"],[aria-expanded]')){
      if(norm(node.textContent)!==name||!enabled(node))continue;
      const control=node.closest('button,a,summary,[role="button"],[aria-expanded]')||node;
      if(!root.contains(control)||norm(control.textContent)!==name||!enabled(control))continue;
      if(!result.includes(control))result.push(control);
    }
    return result.filter(n=>!result.some(k=>n!==k&&n.contains(k)));
  }
  function drawers(){
    const result=[];
    const dialogSelector='[role="dialog"],dialog,[aria-modal="true"]';
    for(const head of document.querySelectorAll('span,div,h1,h2,h3,h4,header,strong,p,[role="heading"]')){
      if(head.childElementCount>4||norm(head.textContent)!=='查看详情'||!vis(head))continue;
      // Upload metadata is in the drawer header; rejected reasons are in its sibling.
      // Never extend the search outside this dialog, or combine two separate overlays.
      const dialog=head.closest(dialogSelector);
      for(let x=dialog||head.parentElement;x&&x!==document.body;x=dialog?null:x.parentElement){
        const raw=x.innerText||'';
        if(raw.length>20000||/任务详情\s+达人报名|在线客服/.test(raw))break;
        if([...x.querySelectorAll(dialogSelector)].some(vis))break;
        if(/上传时间/.test(raw)&&/视频\s*ID/i.test(raw)&&vis(x)&&(dialog||/内容审核/.test(raw))){
          if(!result.includes(x))result.push(x);
          break;
        }
      }
    }
    return result.filter(n=>!result.some(k=>n!==k&&n.contains(k)));
  }
  function closeControl(root){
    const close=[...root.querySelectorAll('button,[role="button"],[aria-label],[title]')].filter(b=>{
      if(!enabled(b)||b.closest('a')||b.matches('[type="submit"]'))return false;
      const label=norm(b.getAttribute('aria-label')||b.getAttribute('title')||b.textContent);
      return /^(?:关闭|关闭详情|关闭抽屉|Close)$/i.test(label)&&/^(?:关闭|关闭详情|关闭抽屉|Close|×|✕)?$/i.test(norm(b.textContent));
    });
    return close.length===1?close[0]:null;
  }
  async function inspect({taskId,openReason=false}={}){
    const id=typeof taskId==='string'?taskId:'';
    try{
      if(!document.body)return empty(id,'任务页面尚未加载');
      const prior=drawers();
      if(prior.length)return empty(id,'当前已有详情窗口，请关闭后重试');
      const {row,warning}=view(id);
      if(!row)return empty(id,warning);
      const {node,...fields}=row;
      const out={...empty(id,warning||'',!!warning),...fields};
      if(warning||row.status!=='rejected'||!openReason)return out;
      // The row's platform status renders first, followed by the final status/link.
      // Re-resolve the row after loading rather than clicking a stale or older entry.
      let entry;
      for(let attempt=0;attempt<16;attempt++){
        const next=view(id);
        if(next.warning||!next.row||next.row.uploadedAt!==row.uploadedAt||
           next.row.status!=='rejected'||(row.itemId&&next.row.itemId!==row.itemId)||
           (row.title&&next.row.title!==row.title)||drawers().length)
          return empty(id,'等候审核说明时作品或页面已变化，请人工核对');
        const links=next.s.byNode.get(next.row.node)?.includes('审核失败原因')?exact(next.row.node,'审核失败原因'):[];
        if(links.length>1)return {...out,warning:'最新作品有多个审核失败原因入口，请人工核对',blockChat:true};
        if(links.length===1){
          if(entry===links[0]){out.summary=next.row.summary;row.summary=next.row.summary;break}
          entry=links[0];
        }else entry=null;
        if(attempt===15)return {...out,warning:'最新作品的审核失败原因入口尚未就绪，需核对',blockChat:true};
        await sleep(350);
      }
      out.blockChat=true;
      entry.click();
      let root,detail,scrolled=false;
      for(let i=0;i<16;i++){
        await sleep(150);
        if(checkIdentity(id,location.href,'任务 ID '+id))return empty(id,'打开详情后任务地址改变，已停止');
        const candidates=drawers();
        if(candidates.length>1)return empty(id,'详情抽屉不唯一，已停止');
        root=candidates[0];
        if(!root)continue;
        const raw=root.innerText;
        detail=detailInfo(raw,{...row,taskId:id});
        // The video footer can be lazy-loaded. Reveal it once in the background,
        // never start playback and never infer a duration from the 00:00 placeholder.
        if(!scrolled&&document.hidden&&detail.itemId&&footerDuration(norm(raw))===0){
          const candidates=[...root.querySelectorAll('span,div,p')].filter(x=>
            x.childElementCount<=3&&vis(x)&&/^视频\s*时长\s*[:：]?\s*00[:：]00$/.test(norm(x.innerText)));
          const footer=candidates.find(x=>!candidates.some(y=>y!==x&&x.contains(y)));
          if(footer){scrolled=true;footer.scrollIntoView?.({block:'nearest',behavior:'instant'})}
        }
        if(detail.itemId&&detail.reason&&!detail.warning&&footerDuration(norm(raw))!==0)break;
      }
      if(!root||!detail)return {...out,warning:'未取得可核对时间与视频 ID 的详情抽屉'};
      if(!detail.itemId)return empty(id,detail.warning);
      const current=view(id);
      if(current.warning||current.row?.uploadedAt!==row.uploadedAt||current.row?.status!=='rejected')return empty(id,'打开详情时原片或任务发生变化，需重新核对');
      const parts=new Map();
      const controls=exact(root,'详细说明');
      let incomplete=controls.length>3;
      for(const b of controls.slice(0,3)){
        if(!enabled(b)||b.closest('a,[type="submit"]')||drawers()[0]!==root){incomplete=true;break}
        const before=detailInfo(root.innerText,row);
        if(before.itemId!==detail.itemId)return empty(id,'展开前视频 ID 变化，已停止');
        detailInfo(root.innerText,row,parts);
        const native=b.tagName==='SUMMARY'&&b.parentElement?.tagName==='DETAILS';
        if(b.getAttribute('aria-expanded')==='true'||native&&b.parentElement.open)continue;
        if(!native&&b.getAttribute('aria-expanded')!=='false'&&!b.matches('button,[role="button"]')){incomplete=true;continue}
        b.click();await sleep(300);
        const after=detailInfo(root.innerText,row);
        if(after.itemId!==detail.itemId||drawers()[0]!==root)return empty(id,'详情切换，需重新核对');
        if(native&&!b.parentElement?.open||b.getAttribute('aria-expanded')==='false'||after.reason===before.reason&&!native&&b.getAttribute('aria-expanded')!=='true')incomplete=true;
        detailInfo(root.innerText,row,parts);
      }
      if(drawers().length!==1||drawers()[0]!==root)return empty(id,'详情窗口已切换，请人工核对');
      const confirmed=detailInfo(root.innerText,{...row,taskId:id},parts);
      if(confirmed.itemId!==detail.itemId||checkIdentity(id,location.href,surface(document.body).text))return empty(id,'详情与任务不一致，已停止');
      if(incomplete&&!confirmed.warning)confirmed.warning='部分详细说明未能确认展开，请人工核对。';
      Object.assign(out,confirmed);
      const close=closeControl(root);
      if(close){
        close.click();await sleep(340);
        out.blockChat=vis(root)||drawers().length>0;
      }
      return out;
    }catch{return empty(id,'无法读取当前任务详情，请检查页面结构与登录状态')}
  }
  globalThis.XTPage={inspect};
  if(typeof module!=='undefined'&&module.exports)module.exports={inspect,checkIdentity,rowInfo,choose,detailInfo,collect};
})();
