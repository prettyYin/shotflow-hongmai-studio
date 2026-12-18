(() => {
  const byId = id => document.getElementById(id);
  const key = id => (resumeTask?'shotflow.replay.'+pageParams.get('output')+':':'shotflow.partial.v1:')+JSON.stringify([currentWorkspaceId,currentProductName,id]);
  let fullDuration=0,renderMeta=null;
  let rows=[], decisions={}, active='', latest='', busy=false, report=null;
  let sourceTimeline=null;
  const setting=byId('sfVoiceSettings'),quickPanel=byId('sfQuickVoice');
  const voiceFields=[byId('voiceMode').parentElement,byId('cloneConsent').parentElement];
  const node=(tag,text)=>{const e=document.createElement(tag);if(text!=null)e.textContent=text;return e};
  function restore(id) {
    try { return JSON.parse(localStorage.getItem(key(id))) || {}; } catch { return {}; }
  }
  function save() {
    if(active)try{localStorage.setItem(key(active),JSON.stringify({decisions,latest,report,fullDuration,renderMeta}))}
    catch{try{localStorage.setItem(key(active),JSON.stringify({decisions,latest,fullDuration,renderMeta}));toast('空间不足，仅保存修改清单。请导出复检报告。')}catch{toast('本机草稿空间不足，请保留页面并导出报告。')}}
  }
  function modifies(r){
    const d=decisions[r.id];
    return d?.confirmed&&d.text!==r.text&&(r.source==='subtitle'||d.renderVoice===true);
  }
  async function model(r,text,limit=0){
    const voices=rows.filter(x=>x.source==='voice'),i=voices.indexOf(r);
    const frames=rows.filter(x=>x.source==='subtitle'&&x.start<r.end+2&&x.end>r.start-2).map(x=>x.text).join(' / ');
    const result=await reviewFetch('/api/content-review/local-text',{method:'POST',headers:{'Content-Type':'application/json','X-ShotFlow-Local':'review'},body:JSON.stringify({text,limit,script:r.upstream,frames,prev:voices[i-1]?.text,next:voices[i+1]?.text})});
    if(!result.ok)throw Error('本机模型未就绪');
    const data=await result.json();if(data.error)throw Error(data.error);return data.text;
  }
  const batch=node('div'),go=node('button','快速校对疑句'),msg=node('small'),list=node('div'),apply=node('button','采纳勾选项 · 仅改稿');
  batch.style.cssText='margin:8px 0;line-height:1.65';list.style.cssText='max-height:280px;overflow:auto';msg.style.display='block';apply.hidden=true;
  byId('sfDraftTools').querySelector('summary').after(batch);
  let generation=0,picks=[];
  function resetBatch(){go.dataset.running='';generation++;go.textContent='快速校对疑句';list.replaceChildren();msg.textContent='';apply.hidden=true;picks=[]}
  document.addEventListener('review-timeline-cleared',resetBatch);
  document.addEventListener('review-timeline-ready',resetBatch);
  const cache=new Map(),deep=node('button','深度校对全部'),summary=node('small');
  batch.before(summary);summary.id='sfProofCount';
  const tip=byId('sfSrtTip'),side=byId('sfSrt');
  let srtPending=null,freshRun=false;
  byId('retryTranscribe').addEventListener('click',()=>{freshRun=true},true);
  document.addEventListener('review-step',e=>{if(e.detail.text==='读取口播')freshRun=true});
  side.onchange=()=>{const f=side.files[0];if(!f)return;if(f.size>1024*1024){side.value='';tip.textContent='字幕不能超过 1 MB';return}tip.textContent='已选 '+f.name+'，下次导入视频时比对。'};
  byId('videoInput').addEventListener('change',()=>{
    if(!byId('videoInput').files[0])return;
    const file=side.files[0];side.value='';srtPending=file?file.text().catch(()=>''):null;
    tip.textContent=file?'正等待视频时间轴…':'未附 SRT，按成片口播和字幕核对。';
  },true);
  let pass=0;
  document.addEventListener('review-timeline-cleared',()=>{cache.clear();summary.textContent='';pass++});
  document.addEventListener('review-timeline-ready',async e=>{
    const tl=e.detail,token=++pass,attached=srtPending,auto=freshRun;srtPending=null;freshRun=false;
    await Promise.resolve();if(token!==pass)return;
    if(attached){
      try{
        const cues=SFCheck.readSrt(await attached,tl.duration);if(token!==pass)return;tl.originalCues=cues;
        let n=0;
        for(const x of tl.segments){
          const matches=cues.filter(c=>c.start<x.end&&c.end>x.start);
          const ref=matches.map(c=>c.text).join('');
          if(!ref)continue;
          x.upstream=ref;n++;
          if(matches.length===1&&Math.abs(matches[0].start-x.start)<.55&&Math.abs(matches[0].end-x.end)<.55&&SFCheck.score(ref,x.text)>=.55&&ref!==x.text)(x.corrections??=[]).push({a:x.text,b:ref,script:true});
        }
        tip.textContent='本次 SRT 已对齐 '+n+' 段。请核实是否同一版本。';
        byId('sfSrt').closest('details').open=true;
        if(active===tl.taskId){rows=buildRows(tl);showRows();window.refreshStudy?.()}
      }catch(err){if(token!==pass)return;tip.textContent=err.message;side.closest('details').open=true}
    }
    if(token!==pass||active!==tl.taskId||resumeTask)return;
    byId('exportReport').disabled=false;
    if(!attached&&!tl.segments?.length)return;
    if(auto)go.click();else summary.textContent='已恢复上次记录，可按需校对疑句。';
  });
  deep.onclick=()=>runProof(true);
  const runProof=async(deepMode=false)=>{
    if(go.dataset.running==='1'){generation++;go.dataset.running='';go.textContent='快速校对疑句';msg.textContent+=' · 已停止';return}
    if(!active||early||busy)return toast('请等口播与字幕识别完成');
    resetBatch();const id=generation,task=active,start=Date.now();
    const all=rows.filter(r=>r.source==='voice'&&!decisions[r.id]);
    const subs=rows.filter(r=>r.source==='subtitle');
    const ranked=all.map(r=>({r,...SFCheck.evidence(r,subs)}));
    const direct=new Map(),pending=[];
    for(const item of ranked.filter(x=>x.priority===2)){
      const easy=SFCheck.suggestion(item.r,subs);
      if(!deepMode&&easy)direct.set(item.r,easy);else pending.push(item);
    }
    const candidates=pending.sort((a,b)=>b.match-a.match);
    const order=rows.filter(r=>r.source==='voice');
    const contextKey=r=>{const i=order.indexOf(r);return JSON.stringify([r.text,r.upstream,subs.filter(x=>x.end>r.start-2&&x.start<r.end+2).map(x=>x.text),order[i-1]?.text,order[i+1]?.text])};
    const budget=new Set(),shortlist=[];
    for(const {r} of candidates){
      const k=contextKey(r);
      if(!cache.has(k)&&!budget.has(k)){if(budget.size===4)continue;budget.add(k)}
      shortlist.push(r);
    }
    const voices=deepMode?all:[...direct.keys(),...shortlist];
    summary.textContent='口播 '+all.length+' 句 · 原稿或字幕一致 '+ranked.filter(x=>x.exact).length+' 句 · 对照建议 '+direct.size+' 句 · 模型校对 '+(deepMode?all.length:shortlist.length)+' 句'+(!deepMode?'（新请求 '+budget.size+' 次）':'')+(!deepMode&&candidates.length>shortlist.length?' · 剩余 '+(candidates.length-shortlist.length)+' 句':'');
    if(!deepMode&&!voices.length)return msg.textContent='已完成文字比对，未调用模型。缺乏佐证的原句可用深度校对。';
    if(!voices.length)return msg.textContent='暂无未处理口播。已有逐句编辑会保留。';
    go.dataset.running='1';go.textContent='停止校对';let done=0,failed=0;const attempted=new Set();
    for(const r of voices){
      msg.textContent='校对 '+(done+1)+' / '+voices.length+' · 已有编辑自动跳过';
      let t;
      try{const k=contextKey(r);if(!direct.has(r)&&!cache.has(k)){if(attempted.has(k))throw Error('同组待人工核对');attempted.add(k)}t=direct.get(r)?.text||cache.get(k)||await model(r,r.text);if(!direct.has(r)&&id===generation)cache.set(k,t)}catch(e){if(id!==generation)return;failed++;if(/未就绪|Failed to fetch/.test(e.message)){msg.textContent=e.message;break}}
      if(id!==generation||task!==active)return;
      done++;
      const rec=direct.get(r)||SFCheck.guard(r,t,subs);
      t=rec?.text;
      if(t&&!decisions[r.id]&&ReviewFit.clean(t)!==ReviewFit.clean(r.text)){
        const line=node('div'),label=node('label'),check=node('input');check.type='checkbox';
        line.style.cssText='padding:8px;border-bottom:1px solid #eadfe4;white-space:pre-wrap';
        label.append(check,' '+r.start+' 秒 · '+rec.method+'\n'+r.text+'\n→ '+t);
        const play=node('button','回听');play.onclick=()=>{const v=byId('videoPreview');v.currentTime=r.start;v.play().catch(()=>{})};
        line.append(label,play);list.append(line);picks.push({r,t,check,method:rec.method});apply.hidden=false;
      }
      msg.textContent='已查 '+done+'/'+voices.length+' · '+picks.length+' 条建议 · '+failed+' 条需人工核对 · '+Math.round((Date.now()-start)/1000)+' 秒';
    }
    go.dataset.running='';go.textContent='快速校对疑句';
    if(!deepMode&&candidates.length>shortlist.length){go.textContent='继续校对疑句';msg.textContent+=' · 可继续下一组';}
  };
  batch.append(go,deep,msg,list,apply);
  go.onclick=()=>runProof(false);
  apply.onclick=()=>{
    if(busy||go.dataset.running)return toast('请等待校对完成或停止');
    const chosen=picks.filter(x=>x.check.checked&&!x.check.disabled);
    if(!chosen.length)return toast('请勾选需要采纳的建议');
    const draft=byId('approvedText');
    if(chosen.some(({r})=>decisions[r.id]||!rows.includes(r)))return toast('逐句内容已变化，请重新校对');
    let next=draft.value;
    const manual=next.trim()&&next!==draft.dataset.collected&&next.trim()!==byId('scriptInput').value.trim();
    if(manual)for(const {r,t} of chosen){
      if(next.split(r.text).length!==2)return toast('手改稿无法唯一对应原句，已保留，请逐句处理');
      next=next.replace(r.text,()=>t);
    }
    for(const {r,t,check,method} of chosen){
      decisions[r.id]={text:t,source:'voice',renderVoice:false,confirmed:!r.hits.length&&!ReviewRules.scan(t,'voice',ReviewRules.load(currentWorkspaceId,currentProductName),rules).length,action:'仅校对',method,geometry:{start:r.start,end:r.end}};
      check.disabled=true;
    }
    if(!manual){next=rows.filter(x=>x.source==='voice').map(x=>decisions[x.id]?.confirmed?decisions[x.id].text:x.text).join('\n');draft.dataset.collected=next}
    draft.value=next;save();showRows();window.refreshStudy?.();scheduleReviewDraft();msg.textContent='已采纳 '+chosen.length+' 条，原声保留。风险句请逐句复核。';
  };
  function syncCompare(){
    const ranges=fullDuration?[{start:0,end:fullDuration}]:rows.filter(r=>modifies(r))
      .map(r=>({start:decisions[r.id].geometry.start,end:decisions[r.id].geometry.end}));
    if(!fullDuration)ranges.push(...SFActions.all());
    if(!fullDuration&&renderMeta?.id===latest&&renderMeta.ranges?.length)ranges.splice(0,ranges.length,...renderMeta.ranges);
    if(latest && outputPath && currentSourcePath && ranges.length)window.reviewListen.setup(reviewPreview(active),media(outputPath),ranges);
    else window.reviewListen.clear();
  }
  window.collectVoice=()=>{
    const draft=byId('approvedText'),voice=rows.filter(r=>r.source==='voice');
    if(!voice.length)return toast('暂时没有口播');
    const parts=voice.map(r=>decisions[r.id]?.confirmed?decisions[r.id].text:r.text);
    if(draft.value.trim()&&draft.value.trim()!==byId('scriptInput').value.trim()&&!confirm('将覆盖右侧现有文字稿。未确认的句子保留识别原文。继续？'))return;
    draft.value=parts.join('\n');draft.dataset.collected=draft.value;window.refreshStudy?.();scheduleReviewDraft();toast('已整理口播，未确认的句子保留原文');
  };
  function status(){
    const pending=rows.filter(r=>decisions[r.id]&&!decisions[r.id].confirmed&&!decisions[r.id].fromOutput&&decisions[r.id].action!=='仅校对');
    const remaining=rows.filter(r=>r.hits.length&&!modifies(r));
    const changes=rows.filter(modifies),extra=SFActions.all();
    const voice=changes.filter(e=>e.source==='voice'),needsVoice=voice.some(r=>!decisions[r.id].pickupName);
    for(const id of ['reviewClips','sfActions','sentenceRows','productRules','sfMoreTools','sfQuickVoice'])byId(id).inert=busy;
    const waiting=early&&early===active;
    const action=byId('partialRender'),label=byId('partialStatus');
    action.dataset.ready=latest&&!busy?'true':'false';
    if(needsVoice&&voiceFields[0].parentElement!==quickPanel)quickPanel.append(...voiceFields);
    if(!needsVoice&&voiceFields[0].parentElement===quickPanel)setting.querySelector('summary').after(...voiceFields);
    quickPanel.hidden=!needsVoice;
    label.replaceChildren();
    const count=changes.length+extra.length;
    const due=pending[0];
    const parts=[[voice.length,'句配音'],[changes.length-voice.length,'条字幕'],[extra.filter(x=>x.source==='shot').length,'处画面'],[extra.filter(x=>x.source==='subtitle').length,'处重排']].filter(x=>x[0]).map(x=>x.join(' '));
    const note=busy?'本机正在处理，请勿关闭页面…':waiting?'画面还在识别，可先校对口播。':due?'有 '+pending.length+' 处编辑待确认':count?'本次修改  '+parts.join('  ·  '):active?'选择一处待查问题，或在逐句编辑里改一句。':'先在左侧选择视频。';
    label.append(node('strong',note));
    if(!busy&&!waiting){
      if(due){
        const b=node('button','去确认 '+due.start.toFixed(1)+' 秒这句');b.onclick=()=>window.openReviewSentence(due.start,due.end,[due.source==='voice'?'口播':'屏幕文字'],due.text);
        label.append(b);
      }else if(count){
        const summary=node('div');summary.className='focus-queue';
        for(const x of changes){
          const d=decisions[x.id];const b=node('button',(d.geometry?.start??x.start).toFixed(2)+' 秒  '+(x.source==='voice'?'口播':'字幕')+'  '+d.text);
          b.title='点此调整';b.onclick=()=>window.openReviewSentence(x.start,x.end,[x.source==='voice'?'口播':'屏幕文字'],x.text);summary.append(b)
        }
        label.append(summary);
        if(!voice.length)label.append(node('small','保留原声和音乐，不重新配音。'));
      }else if(rows.length&&Object.values(decisions).some(x=>x.confirmed))label.append(node('small','目前仅校对了稿件。要改原声，请在对应句勾选“同步替换这句声音”并确认。'));
      if(remaining.length)label.append(node('small','另有 '+remaining.length+' 条命中未改动，导出后仍需核对。'));
    }
    action.textContent=busy?'正在生成与复检…':latest?'重新生成并复检':'生成局部修复成片';
    action.disabled=!!(busy||waiting||due||!count);
    action.hidden=!count&&!busy;

  }
  document.addEventListener('sf-plan',()=>{
    outputPath='';byId('renderOutput').hidden=true;window.setReviewOutput('');issue.replaceChildren();status();scheduleReviewDraft();
  });
  let previousCheck=null;
  function displayReport(){
    const box=byId('recheckStatus');
    if(!report){
      const c=previousCheck;
      if(!c||c.id!==latest){box.textContent='';return}
      box.textContent='上次机器复检 · '+new Date(c.checkedAt).toLocaleString('zh-CN')+' · '+(c.elapsedMs/1000).toFixed(1)+' 秒 · 抽查 '+c.sampleCount+' 帧 · '+
        (c.status==='matched'?'所检修改内容一致，仍需人工复核':'需人工处理，请重新复检查看明细');
      return;
    }
    const labels={matched:'已核对的识别结果一致',review:'需要人工核对',residual:'检测到旧风险表达'};
    const cmp=report.reviewComparison;
    const summary=cmp?['待查片段 '+cmp.before.length+' → '+cmp.after.length+' 段 · 新提示 '+cmp.added.length+' 段',...cmp.after.slice(0,2).map(x=>x.start.toFixed(1)+'–'+x.end.toFixed(1)+' 秒 · '+x.label+(x.word?'「'+x.word+'」':'')),...(cmp.after.length>2?['其余见报告']:[])]:[];
    box.style.whiteSpace='pre-line';
    box.textContent=[report.scope==='local-window'?'本次只复检修改段，其他位置请看原片提示。':'已执行整片复检。',labels[report.status],...summary,...(report.timing?['本次复检 '+(report.timing.totalMs/1000).toFixed(1)+' 秒']:[]),...(report.speech?.reusedAudio?['原声和音乐所在的音轨校验一致，沿用原口播识别。']:report.speech?.audioVerified?['原声和音乐所在的音轨校验一致。']:[]),...(report.receiptWarning?[report.receiptWarning]:[]),...report.issues,...report.residuals.map(r=>(r.channel==='voice'?'口播':'识别')+' '+r.start+' 秒　'+r.term),
      ...(report.findings||[]).filter(f=>!f.matched).map(f=>'约 '+f.start+' 秒　确认稿：'+f.expected+'　识别：'+(f.observed||'未读到'))].join('\n');
  }
  window.setReviewOutput=(id,duration=0)=>{byId('downloadVideo').hidden=false;byId('listenExplanation').textContent='';fullDuration=duration;latest=id;if(!id||duration)renderMeta=null;if(!id&&!busy){const msg=byId('focusMessage');if(msg){msg.replaceChildren();msg.className=''}}byId('partialRender').dataset.ready=id&&!busy?'true':'false';syncCompare();document.dispatchEvent(new Event('review-output-changed'));report=null;save();byId('recheckOutput').disabled=!id;displayReport()};
  window.resetReviewRows=()=>{sourceTimeline=null;early='';byId('rowMode').value='focus';byId('rowSearch').value='';byId('repairBed').value='';byId('mixMode').value='original';window.reviewListen.clear();active='';rows=[];decisions={};latest='';report=null;byId('sentenceRows').replaceChildren();byId('recheckOutput').disabled=true;displayReport();status()};
  window.reviewOutputId=()=>latest;
  window.showReviewTest=item=>{
    const saved=restore(item.taskId);
    previousCheck=item.receipt||null;
    latest=item.outputId;fullDuration=0;report=saved.latest===latest?saved.report||null:null;decisions={};
    for(const edit of item.edits||[]){
      if(edit.style||edit.source==='shot')continue;
      const row=rows.find(r=>r.source===edit.source&&r.text===edit.original&&r.start<edit.end&&r.end>edit.start);
      if(row)decisions[row.id]={text:edit.text,geometry:{start:edit.start,end:edit.end,...edit.box},confirmed:false,fromOutput:true,action:'修改',source:edit.source};
    }
    showRows();displayReport();byId('recheckOutput').disabled=false;
    window.reviewListen.setup(reviewPreview(item.taskId),media(item.output),item.edits||[]);
    byId('listenExplanation').textContent=(item.voiceMode==='system'?'系统配音':item.voiceMode==='clone'?'含 AI 合成配音':'局部修复')+' · '+[...new Set((item.edits||[]).map(e=>e.text))].join(' / ')+'。请核对语速、背景声和字幕位置。';
    const rate=Math.max(1,item.receipt?.measuredSpeed||1,...(item.edits||[]).map(e=>e.speed||1));
    if(rate>1)byId('listenExplanation').textContent+=' 配音加速 '+((rate-1)*100).toFixed(1)+'%。'+(rate>1.1?'已超过 10%，需人工处理。建议缩短替代句或延长时间段。':'');
    document.dispatchEvent(new Event('review-output-changed'));
  };
  window.openReviewSentence=(start,end,sources,word)=>{
    window.deskTab('edit');
    const want=sources.includes('口播')?'voice':sources.includes('屏幕文字')?'subtitle':'all';
    byId('rowSearch').value='';byId('rowMode').value=want;
    const available=rows.filter(r=>want==='all'||r.source===want);
    const overlaps=r=>r.start<end&&r.end>start;
    let index=word?available.findIndex(r=>overlaps(r)&&window.reviewHints.clean(r.text).includes(window.reviewHints.clean(word))):-1;
    if(index<0)index=available.findIndex(overlaps);
    if(index<0){toast('该时段没有可编辑文字，请回看片段。');return}
    page=Math.floor(index/6);showRows();
    const card=byId('sentenceRows').children[index%6];card.dataset.seek=String(start);card.open=true;const list=byId('sentenceRows');list.scrollTop+=card.getBoundingClientRect().top-list.getBoundingClientRect().top-5;
  };
  function buildRows(data) {
    const out=data.segments.map((s,i)=>({...s,id:'v'+i,source:'voice'}));
    const subs=[];
    for (const frame of data.frames) for(const line of frame.lines) {
      const b=line.box;
      if(!b || !line.text.trim())continue;
      const end=Math.min(data.duration,frame.time+data.interval);
      if(end<=frame.time)continue;
      const last=subs.findLast(x=>x.text===line.text && Math.abs(x.end-frame.time)<.05 && Math.abs(x.box.y-b.y)<.04 && Math.abs(x.box.x-b.x)<.07);
      if(last){last.end=end;continue}
      subs.push({id:'s'+subs.length,text:line.text,source:'subtitle',start:frame.time,end,box:{...b}});
    }
    return out.concat(subs).sort((a,b)=>a.start-b.start);
  }
  let page=0;
  const pickups=new Map();
  for(const id of ['mixMode','mixLevel','repairBed'])byId(id).addEventListener('change',()=>{
    if(latest)byId('partialStatus').textContent='音乐设置已更改，当前预览仍为上次导出。请重新导出局部修改。';
  });
  for(const id of ['rowMode','rowSearch'])byId(id).oninput=()=>{page=0;showRows()};
  byId('rowSearch').placeholder='搜原句或修改稿';
  byId('rowPrev').onclick=()=>{page--;showRows()};
  byId('rowNext').onclick=()=>{page++;showRows()};
  const encoded=file=>new Promise((resolve,reject)=>{
    const reader=new FileReader();reader.onerror=()=>reject(Error('音频读取失败'));
    reader.onload=()=>resolve(reader.result.split(',')[1]);reader.readAsDataURL(file);
  });
  function showRows() {
    const root=byId('sentenceRows');root.replaceChildren();
    const product=ReviewRules.load(currentWorkspaceId,currentProductName);
    const textRows=rows.filter(r=>r.source==='subtitle');
    for(const r of rows){
      const context=r.source==='subtitle'&&sourceTimeline?SFFocus.companion(r.text,r.start,sourceTimeline.segments,sourceTimeline.frames,sourceTimeline.interval):'';
      r.context=context;
      r.hits=ReviewRules.scan(r.text,r.source,product,rules,context);
      if(r.source==='voice'&&!r.proof)r.proof=Quality.edits(r.text,textRows.filter(t=>t.end>r.start-2&&t.start<r.end+2).map(t=>t.text),r.corrections||[]);
    }
    const mode=byId('rowMode').value,query=byId('rowSearch').value.trim();
    const focus=rows.some(r=>r.hits.length||decisions[r.id]||r.proof?.length);
    const visible=rows.filter(r=>(r.text.includes(query)||decisions[r.id]?.text?.includes(query))&&(mode==='all'||mode===r.source||
      mode==='focus'&&(query?true:focus?(r.hits.length||decisions[r.id]||r.proof?.length):r.source==='voice')));
    const pages=Math.max(1,Math.ceil(visible.length/6));
    page=Math.max(0,Math.min(page,pages-1));
    byId('rowPage').textContent=visible.length+' 条 · '+(page+1)+' / '+pages;
    byId('rowPrev').disabled=page===0;byId('rowNext').disabled=page===pages-1;
    for(const r of visible.slice(page*6,page*6+6)) {
      const saved=decisions[r.id];
      const range=saved?.geometry||r;
      const details=node('details'),header=node('summary'),stamp=node('span',(r.source==='voice'?'口播':'字幕')+'　'+range.start.toFixed(2)+'–'+range.end.toFixed(2)+' 秒'),phrase=node('span',saved?.confirmed?saved.text:r.text);
      stamp.className='stamp';phrase.className='phrase';details.dataset.row=r.id;header.append(stamp,phrase);
      const badge=node('strong',saved?.confirmed?(saved.renderVoice?'　重配':r.source==='voice'?'　仅校对':'　已确认'):saved?.fromOutput?'　已导出 · 待复核':r.hits.length?'　'+r.hits.length+' 处命中':'');
      stamp.append(badge);details.append(header);
      if(!saved?.confirmed&&r.proof?.length){
        const first=r.proof.find(p=>p.support)||r.proof[0];
        const hint=node('span',(first.support?'字幕佐证':first.term?'商品词同音':'建议校对')+' · '+first.a+' → '+first.b);
        hint.className='correction';header.append(hint);
      }
      details.name='single-sentence';
      details.open=false;
      details.ontoggle=()=>{if(details.open){document.dispatchEvent(new Event('sentence-selected'));const v=byId('videoPreview');if(v.currentSrc){v.pause();v.currentTime=Number(details.dataset.seek??range.start);delete details.dataset.seek}}};
      const play=node('button','回放此处');
      play.onclick=()=>{const v=byId('videoPreview');v.currentTime=range.start;v.play().catch(()=>{})};
      details.append(play);
      const editor=node('div');details.append(editor);
      const linked=node('small');linked.className='focus-link';
      const dub=node('input');dub.type='checkbox';dub.checked=saved?.renderVoice===true;
      if(r.source==='voice'){
        const label=node('label');label.append(dub,' 同步替换这句声音');details.insertBefore(label,editor);
        if(r.upstream)details.insertBefore(node('p','上游原稿 · '+r.upstream),editor);
        dub.onchange=()=>record(decisions[r.id]||{text:r.text},false);details.insertBefore(linked,editor);
      }
      const more=node('details');more.className='extras';more.append(node('summary',r.source==='voice'?'时间与本人补录':'时间与遮盖范围'));details.append(more);
      const geometry={};
      for(const [field,label,val] of [['start','开始秒',r.start],['end','结束秒',r.end],...(r.box?Object.entries(r.box).map(([k,v])=>[k,{x:'左边距',y:'上边距',width:'宽度',height:'高度'}[k]+'（0–1）',v]):[])]) {
        const wrap=node('label',label+' '), input=node('input');input.type='number';input.step='.01';input.style.width='6em';
        input.value=saved?.geometry?.[field]??Number(val.toFixed(4));geometry[field]=input;input.dataset.original=String(val);input.dataset.display=String(Number(val.toFixed(4)));wrap.append(input);more.append(wrap);
        input.oninput=()=>record(decisions[r.id]||{text:r.text},false);
      }
      function originalTiming(){return Number(geometry.start.value)===Number(r.start.toFixed(4))&&Number(geometry.end.value)===Number(r.end.toFixed(4))}
      function showLink(t){
        const pair=dub.checked&&originalTiming()&&SFFocus.link(r,t,textRows);
        const target=pair&&decisions[pair.sub.id];
        if(pair&&ReviewRules.scan(pair.text,'subtitle',product,rules).length){linked.textContent='新字幕仍命中规则，请单独确认。';return}
        linked.textContent=pair&&!target?'确认时同步字幕「'+pair.sub.text+'」→「'+pair.text+'」':pair&&target?.linkedTo===r.id?'已关联字幕「'+pair.sub.text+'」→「'+pair.text+'」':dub.checked&&t!==r.text?'请核对同期字幕，已手动编辑的内容会保留。':'';
      }
      function record(value,confirmed) {
        if(issue.childNodes.length){issue.replaceChildren();issue.className=''}
        if(r.source==='voice'){
          for(const [key,change] of Object.entries(decisions))if(change.linkedTo===r.id)delete decisions[key];
          const pair=dub.checked&&originalTiming()&&SFFocus.link(r,value.text,textRows);
          if(confirmed&&pair&&!decisions[pair.sub.id]&&!ReviewRules.scan(pair.text,'subtitle',product,rules).length){
            const x=pair.sub;
            decisions[x.id]={text:pair.text,confirmed:true,geometry:{start:x.start,end:x.end,...x.box},source:'subtitle',linkedTo:r.id,action:'同步字幕'};
          }
          showLink(value.text);
        }
        const geo=Object.fromEntries(Object.entries(geometry).map(([k,el])=>[k,el.value===el.dataset.display?Number(el.dataset.original):Number(el.value)]));
        if(latest){outputPath='';byId('renderOutput').hidden=true;window.setReviewOutput('');scheduleReviewDraft()}
        decisions[r.id]={...value,renderVoice:dub.checked,fromOutput:false,pickupName:pickups.get(active+'/'+r.id)?.name||decisions[r.id]?.pickupName||'',geometry:geo,confirmed};badge.textContent=confirmed?(dub.checked?'　重配':r.source==='voice'?'　仅校对':'　已确认'):'　待确认';
        phrase.textContent=confirmed?value.text:r.text;
        const correction=header.querySelector('.correction');if(correction)correction.hidden=confirmed;
        const sync=document.querySelector('.sync');
        if(confirmed&&r.source==='voice'){
          const draft=byId('approvedText'),prior=draft.dataset.collected;
          if(draft.value===byId('scriptInput').value.trim()||draft.value===prior||draft.value===window.Quality?.format(byId('scriptInput').value.trim())){
            draft.value=rows.filter(s=>s.source==='voice').map(s=>decisions[s.id]?.confirmed?decisions[s.id].text:s.text).join('\n');
            draft.dataset.collected=draft.value;window.refreshStudy?.();scheduleReviewDraft();
            sync.textContent='已同步口播 · 重新整理';
          }else sync.textContent='手改稿已保留 · 点击整理口播';
        }
        save();status();
      }
      ReviewRules.mountSentence(editor,{text:r.text,source:r.source,hits:r.hits,draft:saved,corrections:r.proof||r.corrections||[],
        onChange:d=>record(d,false),onConfirm:d=>{
          const remaining=ReviewRules.scan(d.text,r.source,product,rules,r.context);
          if(remaining.length && !d.evidence){
            record(d,false);
            editor.querySelector('details.extras').open=true;
            editor.querySelector('[role="status"]').textContent='确认句命中“'+remaining[0].word+'”，请修改或填写保留依据。';
            return;
          }
          record(d,true);if(dub.checked&&decisions[r.id]?.confirmed)byId('partialRender').scrollIntoView({block:'nearest'});
        }});
      if(r.source==='voice'){
        const ai=node('button','本机模型校对整句'),hint=node('p');more.append(ai,hint);
        showLink(saved?.text||r.text);
        ai.onclick=async()=>{
          const field=editor.querySelector('textarea'),before=field.value;
          ai.disabled=true;hint.textContent='正在本机校对…';
          try{
            const raw=await model(r,before);
            const proposal=before===r.text?SFCheck.guard(r,raw,textRows):{text:raw,method:'本机模型'};
            const t=proposal?.text||before;
            hint.textContent=t===before?'无修改建议':proposal.method+' · '+t;
            if(t!==before){const apply=node('button','带入编辑框');hint.append(apply);apply.onclick=()=>{if(field.value!==before)return toast('原句已变化，请重新校对');field.value=t;field.dispatchEvent(new Event('input'));hint.replaceChildren()}}
          }catch(e){hint.textContent=e.message}finally{ai.disabled=false}
        };
        const nearby=rows.filter(s=>s.source==='subtitle'&&s.box.y>.45&&s.start<r.end+2&&s.end>r.start-2);
        const candidates=[...new Set(nearby.map(s=>s.text))];
        if(candidates.length){
          const d=node('details');d.className='extras';d.append(node('summary','前后各 2 秒字幕 · '+candidates.length+' 条'));
          for(const s of nearby){const b=node('button',s.start+' 秒  '+s.text);b.onclick=()=>window.openReviewSentence(s.start,s.end,['屏幕文字'],s.text);d.append(b)}
          more.append(d)
        }
        const label=node('label','本句本人补录（可选，最多 2 MB）'),file=node('input');
        file.type='file';file.accept='audio/*';const id=active+'/'+r.id;
        const name=node('span',pickups.get(id)?.name||(saved?.pickupName?'请重新选择 '+saved.pickupName:''));
        file.onchange=()=>{const f=file.files[0];if(f&&f.size>2000000){file.value='';toast('本句录音请控制在 2 MB 内');return}
          if(f){dub.checked=true;pickups.set(id,f);}else pickups.delete(id);name.textContent=f?.name||'';record(decisions[r.id]||{text:r.text},false)};
        label.append(file,name);more.append(label);
      }
      for(const b of editor.querySelectorAll('button')){
        if(b.textContent==='确认整句'){b.className='confirm';b.textContent='确认修改'}
        else if(b.textContent==='系统音试听文案'||b.textContent.startsWith('校对 '))more.append(b);
      }
      if(r.source==='voice')more.querySelector('summary').textContent='校对建议、时间与补录';
      root.append(details);
    }
    if(!visible.length&&rows.length)root.append(node('p','没有匹配的句子，试试切换来源或清空搜索。'));
    status();
  }
  ReviewRules.mount(byId('productRules'),{workspace:currentWorkspaceId,product:currentProductName,onChange:()=>{
    for(const item of Object.values(decisions))item.confirmed=false;save();showRows();
  }});
  let early='';
  window.quickVoice=data=>{
    if(!data.segments?.length||data.taskId!==currentTaskId)return;
    early=active=data.taskId;page=0;pickups.clear();byId('repairBed').value='';
    decisions={};rows=buildRows({...data,frames:[]});latest='';report=null;
    byId('rowMode').value='voice';byId('rowSearch').value='';showRows();
  };
  document.addEventListener('review-timeline-ready',event=>{
    const data=event.detail;if(data.taskId!==currentTaskId)return;sourceTimeline=data;
    if(early===data.taskId){
      early='';const list=byId('sentenceRows'),open=list.querySelector('details[open][data-row]'),focus=document.activeElement;
      const caret=open?.contains(focus)&&focus.tagName==='TEXTAREA'?[focus.selectionStart,focus.selectionEnd]:null;
      const scroll=list.scrollTop;rows=buildRows(data);showRows();
      if(open){const restored=[...list.children].find(n=>n.dataset.row===open.dataset.row);if(restored){restored.open=true;if(caret){const input=restored.querySelector('textarea');input.focus({preventScroll:true});input.setSelectionRange(...caret)}}}
      list.scrollTop=scroll;return
    }
    if(active!==data.taskId){pickups.clear();byId('repairBed').value='';page=0}active=data.taskId;rows=buildRows(data);
    const state=restore(active);decisions=state.decisions||{};latest=state.latest||'';fullDuration=state.fullDuration||0;report=state.report||null;
    renderMeta=state.renderMeta||null;
    if(!latest&&!resumeTask){
      const product=ReviewRules.load(currentWorkspaceId,currentProductName);
      // For previous drafts, suggest the paired subtitle in the visible plan. Export asks again.
      const inferred=SFFocus.linkedEdits(rows,decisions,t=>ReviewRules.scan(t,'subtitle',product,rules).length,
        s=>SFActions.all().some(x=>x.start<s.end&&x.end>s.start));
      Object.assign(decisions,inferred);
    }
    byId('recheckOutput').disabled=!latest;displayReport();showRows();syncCompare();
  });
  async function post(url,body){
    const r=await reviewFetch('/api/content-review/'+url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const data=await r.json();if(!r.ok)throw Error(data.error||'请求失败');return data;
  }
  const issue=node('div');issue.id='focusMessage';issue.setAttribute('role','status');byId('partialRender').after(issue);
  document.addEventListener('review-timeline-cleared',()=>issue.replaceChildren());
  function offer(r,d,percent,generated){
    const g=d.geometry,span=g.end-g.start,options=generated?[{text:generated,estimate:(span*(1+percent/100)*ReviewFit.clean(generated).length/ReviewFit.clean(d.text).length).toFixed(2)}]:ReviewFit.shorten(d.text,span,percent);
    if(!generated){
      const b=node('button','本机模型再缩一句'),hint=node('p');issue.append(b,hint);
      b.onclick=async()=>{b.disabled=true;hint.textContent='正在本机缩句…';try{
        const t=await model(r,d.text,Math.floor(ReviewFit.clean(d.text).length*1.09/(1+percent/100)));
        if(b.isConnected&&d===decisions[r.id]){hint.textContent='模型建议，需确认卖点';offer(r,d,percent,t)}
      }catch(e){hint.textContent=e.message}finally{b.disabled=false}};
    }
    if(!options.length){issue.append(node('p','可在中间调整句子或展开“校对建议、时间与补录”。'));return}
    const snapshot=JSON.stringify(decisions),task=active;
    const subs=rows.filter(s=>s.source==='subtitle'&&s.start<g.end+2&&s.end>g.start-2);
    const select=node('select');select.style.maxWidth='100%';
    select.add(new Option('请选择对应字幕（前后 2 秒）',''));
    const exact=[];
    for(const s of subs){
      const value=decisions[s.id]?.text||s.text;
      select.add(new Option(s.start+'–'+s.end+' 秒 '+value,s.id));
      if(s.start<g.end&&s.end>g.start&&[r.text,d.text].some(t=>ReviewFit.clean(t)===ReviewFit.clean(value)))exact.push(s.id);
    }
    if(exact.length===1)select.value=exact[0];
    const pair=SFFocus.link(r,options[0].text,subs);
    if(pair&&(!decisions[pair.sub.id]||decisions[pair.sub.id]?.linkedTo===r.id))select.value=pair.sub.id;
    select.add(new Option('仅改口播，字幕另行处理','voice-only'));
    issue.append(node('b','原时段 '+span.toFixed(2)+' 秒 · 选择同步字幕'),select);
    for(const opt of options){
      issue.append(node('p',opt.text+'（估计 '+opt.estimate+' 秒）'));
      const b=node('button','确认缩句并重新生成、复检');issue.append(b);
      b.onclick=()=>{
        if(active!==task||snapshot!==JSON.stringify(decisions)||busy)return toast('内容已变化，请重新生成以计算时长');
        if(!select.value)return toast('请先选择对应字幕或仅改口播');
        const sub=subs.find(s=>s.id===select.value);
        const targets=sub?[r,sub]:[r];
        const product=ReviewRules.load(currentWorkspaceId,currentProductName);
        const pair=SFFocus.link(r,opt.text,subs);
        const oldSub=sub&&(decisions[sub.id]?.text||sub.text);
        const nextSub=sub&&pair?.sub===sub?pair.text:opt.text;
        if(sub&&pair?.sub!==sub&&!exact.includes(sub.id))return toast('此处是分开的短字幕，请只改口播并单独核对字幕。');
        const remaining=targets.flatMap(s=>ReviewRules.scan(s===sub?nextSub:opt.text,s.source,product,rules));
        if(remaining.length)return toast('短句仍命中“'+remaining[0].word+'”，请先逐句复核');
        if(byId('voiceMode').value==='clone'&&!byId('cloneConsent').checked)return toast('请先确认声音授权');
        if(!confirm('口播 '+d.text+'\n改为 '+opt.text+'\n'+(sub?'同步替换 '+sub.start+' 秒字幕「'+oldSub+'」为「'+nextSub+'」，保留原位置和时段。':'仅修改口播，不修改字幕。')+'\n请核对商品、卖点和限制条件，确认后生成并复检。'))return;
        for(const [id,v] of Object.entries(decisions))if(v.linkedTo===r.id&&id!==sub?.id)delete decisions[id];
        for(const s of targets){
          const prior=decisions[s.id];
          decisions[s.id]={...prior,text:s===sub?nextSub:opt.text,linkedTo:s===sub&&!prior?.evidence?r.id:undefined,source:s.source,renderVoice:s.source==='voice',action:'确认缩句',evidence:'人工确认缩句前原稿 '+(prior?.text||s.text),geometry:prior?.geometry||{start:s.start,end:s.end,...s.box},confirmed:true,fromOutput:false};
        }
        const draft=byId('approvedText');
        if(!draft.value.trim()||draft.value===draft.dataset.collected||draft.value===byId('scriptInput').value.trim()){
           draft.value=rows.filter(s=>s.source==='voice').map(s=>decisions[s.id]?.confirmed?decisions[s.id].text:s.text).join('\n');draft.dataset.collected=draft.value;
        }else if(draft.value.split(d.text).length===2)draft.value=draft.value.replace(d.text,()=>opt.text);
        else toast('手改确认稿已保留，局部成片使用新短句');
        outputPath='';byId('renderOutput').hidden=true;window.setReviewOutput('');save();showRows();status();window.refreshStudy?.();scheduleReviewDraft();
        issue.replaceChildren();byId('partialRender').click();
      }
    }
  }
  byId('partialRender').onclick=async()=>{
    if(busy || active!==currentTaskId)return;
    const plan=rows.filter(modifies),extra=SFActions.all();
    if(!plan.length&&!extra.length)return;
    const swapping=extra.some(e=>e.source==='shot');
    if(swapping&&plan.some(e=>e.source==='voice')){
      issue.textContent='这次换画面要保留原声和音乐。请先撤销已选重配的条目，原稿校对可以保留。';return;
    }
    const actions=plan.map(s=>(s.source==='voice'?'重配':'字幕')+' · '+s.start+' 秒 · '+decisions[s.id].text).concat(extra.map(SFActions.describe));
    if(plan.some(r=>r.source==='voice'&&!decisions[r.id]?.pickupName)&&byId('voiceMode').value==='clone'&&!byId('cloneConsent').checked){
      issue.textContent='重配前请确认已获书面授权，或改选系统配音。';byId('cloneConsent').focus();return
    }
    const left=rows.filter(r=>r.hits.length&&!modifies(r)).length;
    if(!confirm('本次只处理下列内容，请核对同步字幕。'+(left?'另有 '+left+' 条待核对内容原样保留。':'')+'\n'+actions.join('\n')))return;
    if(go.dataset.running==='1')go.click();
    const taskId=active;issue.replaceChildren();issue.className='';busy=true;status();
    const since=Date.now(),ticker=setInterval(()=>{if(busy&&active===taskId)byId('partialStatus').textContent=(issue.className==='focus-done'?'正在复检':'正在生成')+' · 已用 '+Math.round((Date.now()-since)/1000)+' 秒。'},1000);
    try{
      const edits=rows.filter(r=>modifies(r)).map(r=>{
        const d=decisions[r.id],g=d.geometry;
        return {source:r.source,original:r.text,text:d.text,start:g.start,end:g.end,anchor:r.start,matchBoundary:r.source==='subtitle'&&g.start===r.start&&g.end===r.end&&Object.keys(r.box||{}).every(k=>r.box[k]===g[k]),terms:r.hits.map(h=>h.word),box:r.box&&{x:g.x,y:g.y,width:g.width,height:g.height}};
      });
      const changed=rows.filter(r=>modifies(r));
      const bed=swapping?null:byId('repairBed').files[0];
      if(changed.some(r=>decisions[r.id].pickupName&&!pickups.has(active+'/'+r.id)))throw Error('请重新选择已标记的本句补录文件');
      const files=changed.map(r=>pickups.get(active+'/'+r.id));
      if((bed?.size||0)>5000000||files.reduce((n,f)=>n+(f?.size||0),bed?.size||0)>7000000)throw Error('本次音频附件过大，请压缩或分批导出');
      for(let i=0;i<files.length;i++)if(files[i])edits[i].pickup=await encoded(files[i]);
      edits.push(...await SFActions.prepare(taskId));
      if(active!==taskId)return;
      const {task}=await post('render',{taskId,workspaceId:currentWorkspaceId,edits,referenceIndex:byId('refClip').value,mix:swapping?'original':byId('mixMode').value,volume:Number(byId('mixLevel').value),bed:bed&&await encoded(bed),voiceMode:byId('voiceMode').value,cloneConsent:byId('cloneConsent').checked});
      if(active!==taskId)return;
      byId('cloneConsent').checked=false;
      const ranges=[...(task.voiceTiming||[]),...(task.subtitleTiming||[]),...edits.filter(e=>e.source==='shot')].map(({start,end})=>({start,end})).sort((a,b)=>a.start-b.start);
      const merged=[];
      for(const x of ranges){const prev=merged.at(-1);if(prev&&prev.end>=x.start)prev.end=Math.max(prev.end,x.end);else merged.push(x)}
      renderMeta={id:task.id,voiceTiming:task.voiceTiming,subtitleTiming:task.subtitleTiming,ranges:merged,mode:task.voiceMode,renderMs:Date.now()-since};
      outputPath=task.output;window.setReviewOutput(task.id);
      byId('outputPreview').src=media(outputPath);byId('downloadVideo').href='/api/download?path='+encodeURIComponent(outputPath);
      byId('renderOutput').hidden=false;byId('listenExplanation').textContent=(swapping?'保留原声和音乐 · ':'本次修改 · ')+[...new Set(edits.map(e=>e.text))].join(' / ');if(task.maxSpeed>1.10)byId('listenExplanation').textContent+=' · 配音加速 '+((task.maxSpeed-1)*100).toFixed(1)+'%，需人工处理，请缩短替代句或延长时间段。';scheduleReviewDraft();toast(task.maxSpeed>1.10?'语速偏快，请人工核对':'局部修复成片已生成');
      issue.className='focus-done';issue.textContent='已生成，正在自动核对口播和字幕…';
      await byId('recheckOutput').onclick();
      if(taskId===active&&latest===task.id)issue.textContent=(report?.status==='matched'?'口播或字幕已核对，请回放确认。':report?'已生成，有需要人工核对的内容。':'复检未完成，请人工核对。')+(task.voiceTiming||[]).filter(t=>t.trimmed>.001).map(t=>'已减少 '+t.trimmed.toFixed(2)+' 秒留白，'+(t.speed>1?'加速 '+((t.speed-1)*100).toFixed(1)+'%。':'已对齐。')).join('');
     }catch(e){
      if(active!==taskId)return;
      issue.textContent=e.message;issue.className='focus-fail';
      const m=/第 ([\d.]+) 秒(需加速 (\d+)%|新口播太短)/.exec(e.message);
      const r=m&&rows.find(s=>s.source==='voice'&&decisions[s.id]?.confirmed&&Math.abs(decisions[s.id].geometry.start-Number(m[1]))<.01);
      if(r){
        const d=decisions[r.id],n=d.text.replace(/[\s\p{P}]/gu,'').length;
        if(m[3]&&!d.pickupName)issue.append(node('p','「'+d.text+'」约 '+n+' 字，建议试缩至 '+Math.max(1,Math.floor(n*1.10/(1+Number(m[3])/100)))+' 字以内，重新确认。请同步核对字幕。'));
        const jump=()=>window.openReviewSentence(r.start,r.end,['口播'],r.text);
        jump();
        if(m[3]&&!d.pickupName)offer(r,d,Number(m[3]));
        const only=node('button','保留原声，仅改已确认的字幕');
        only.onclick=()=>{
          if(busy||decisions[r.id]!==d)return;
          if(!confirm('原声仍会保留「'+r.text+'」，若口播有风险请继续修改。确认只保留稿件校对及已确认的字幕修改？'))return;
          d.renderVoice=false;for(const x of Object.values(decisions))if(x.linkedTo===r.id)delete x.linkedTo;
          issue.replaceChildren();save();showRows();status();
        };
        if(rows.some(x=>x.source==='subtitle'&&modifies(x)&&x.start<d.geometry.end&&x.end>d.geometry.start))issue.append(only);
      }
      byId('recheckStatus').textContent=e.message}
    finally{clearInterval(ticker);busy=false;status()}
  };
  byId('recheckOutput').onclick=async(event)=>{
    const id=latest;if(!id)return;accepted=null;
    report=null;byId('downloadVideo').hidden=true;byId('recheckStatus').style.color='';byId('recheckOutput').disabled=true;byId('recheckStatus').textContent='正在识别成片的口播和屏幕文字…';
    try{
      const result=await post('recheck',{outputTaskId:id,full:!!event,riskTerms:[...new Set([...findings.map(f=>f.word),...rows.flatMap(r=>(r.hits||[]).map(h=>h.word))])]});
      if(id!==latest)return;
      await window.compareChecks(result);
      if(id!==latest)return;report=result;displayReport();save();
      byId('recheckStatus').style.color=report.status==='matched'?'':'#9a3252';
    }catch(e){if(id===latest)byId('recheckStatus').textContent=e.message}
    finally{if(id===latest){byId('recheckOutput').disabled=!latest;byId('downloadVideo').hidden=false}}
  };
  let accepted=null;
  byId('downloadVideo').addEventListener('click',e=>{
    if(busy||byId('downloadVideo').hidden){e.preventDefault();return}
    if(!confirm((report?.scope==='local-window'?'仅复检了修改段。':report?.reviewComparison?'复检仍有 '+report.reviewComparison.after.length+' 段提示。':'请确认复检状态。')+'请确认已回看修改前后并核对商品、原声、字幕和全部待查提示。此文件用于本机复核。继续下载？')){e.preventDefault();return}
    accepted={id:latest,time:new Date().toISOString(),status:report?.status||'未完成复检'};
  });
  const exportOld=byId('exportReport').onclick;
  byId('exportReport').onclick=()=>{
    if(!active)return exportOld();
    const json={manualReview:latest&&accepted?.id===latest?accepted:null,speechModel:window.reviewTimelineUI.data?.modelName||'未记录',product:currentProductName,taskId:active,source:sourceName,originalText:byId('scriptInput').value,approvedText:byId('approvedText').value,findings,
      segments:rows.map(r=>({...r,decision:decisions[r.id]||null})),outputTaskId:latest,recheck:report,previousCheck:previousCheck?.id===latest?previousCheck:null,renderMeta:renderMeta?.id===latest?renderMeta:null,study:window.reviewStudy,reviewHints:window.reviewClipReport?.(),voiceMode:byId('voiceMode').value};
    const url=URL.createObjectURL(new Blob([JSON.stringify(json,null,2)],{type:'application/json'}));
    const a=node('a');a.href=url;a.download='逐句修复报告.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
})();
