(() => {
  if(new URLSearchParams(location.search).get('review')==='concealer')return;
  const select=document.getElementById('softmaskCase'), host=document.getElementById('softmaskMarks');
  const add=(parent,tag,text)=>{const el=document.createElement(tag);el.textContent=text||'';parent.append(el);return el};
  let library,localURL='',casePlayer;
  function clearPlayer(){if(localURL)URL.revokeObjectURL(localURL);localURL='';casePlayer=null}
  function marker(event,play){
    const d=add(host,'details'),stamp=event.time==null?'无秒数':event.time+' 秒';
    add(d,'summary',stamp+'　'+event.label+'　·　'+event.kind);
    add(d,'p',event.reason);
    if(event.row!=null)add(d,'small',(event.date?event.date+'　':'')+'历史资料 · 第 '+event.row+' 行');
    if(play && event.time!=null){
      const b=add(d,'button','回放此处');b.type='button';b.onclick=()=>play(event.time);
    }
    for(const [i,url] of (event.links||[]).entries()){
      const a=add(d,'a','　审核截图 '+(i+1));a.href=url;a.target='_blank';a.rel='noopener noreferrer';
    }
  }
  function candidates(timeline){
    const out=[],seen=new Set();
    function scan(text,time,source){
      for(const r of library.rules){
        if(!text.includes(r.phrase))continue;
        const key=[source,time,text,r.phrase].join('|');if(seen.has(key))continue;seen.add(key);
        out.push({...r,time,label:source+'「'+text+'」',kind:r.category+' · 规则候选',reason:'匹配“'+r.phrase+'”。以下是历史案例反馈，请结合本片语境核对。\n'+r.reason});
      }
      if(/(?:用前|使用前|敷前).{0,18}(?:用后|使用后|敷后)|(?:使用前后|敷前敷后).{0,10}(?:对比|变化)/.test(text)){
        const r={reason:'出现前后对比表述，请核对画面、场景与依据，需人工判断。',links:[]};
        out.push({...r,links:[],date:'',time,label:source+'「'+text+'」',kind:'前后对比文字线索 · 待核对画面'});
      }
    }
    for(const s of timeline.segments||[])scan(s.text,s.start,'口播识别');
    for(const f of timeline.frames||[])for(const l of f.lines||[])scan(l.text,f.time,'画面文字');
    return out.sort((a,b)=>a.time-b.time);
  }
  function render(){
    clearPlayer();host.replaceChildren();if(!library||!select.value)return;
    if(select.value==='current'){
      const tl=window.reviewTimelineUI.data;
      if(!tl){add(host,'p','请先在上方导入软膜成片并完成识别。');return}
      if(window.reviewClipReport){const b=add(host,'button','查看当前视频的复核片段与依据');b.onclick=()=>window.deskReveal('#reviewClips');return}
      const events=candidates(tl);add(host,'p','当前视频 · '+events.length+' 条文字线索。');
      events.forEach(e=>marker(e,t=>window.reviewTimelineUI.seek(t)));return;
    }
    const record=library.cases[select.value];if(!record)return;
    add(host,'h3',record.title);
    add(host,'p','秒数来自历史反馈。可选择本次送审的同版本原片，逐点回看。');
    const input=add(host,'input');input.type='file';input.accept='video/*';input.setAttribute('aria-label','选择该成片的送审原片');
    casePlayer=add(host,'video');casePlayer.controls=true;casePlayer.hidden=true;casePlayer.style.maxWidth='100%';casePlayer.style.maxHeight='380px';
    const msg=add(host,'p');input.onchange=()=>{if(!input.files[0])return;if(localURL)URL.revokeObjectURL(localURL);localURL=URL.createObjectURL(input.files[0]);casePlayer.src=localURL;casePlayer.hidden=false;msg.textContent=input.files[0].name};
    function play(t){if(!localURL){msg.textContent='请先选择这个成片 ID 对应版本的原片。';input.focus();return}if(!Number.isFinite(casePlayer.duration)||t>=casePlayer.duration){msg.textContent='请核对原片版本、时长及加载状态。';return}casePlayer.currentTime=t;casePlayer.play().catch(()=>{});}
    [...record.events].sort((a,b)=>(a.time??Infinity)-(b.time??Infinity)).forEach(e=>marker(e,play));
  }
  select.onchange=render;
  document.addEventListener('review-timeline-ready',()=>{if(select.value==='current')render()});
  document.addEventListener('review-timeline-cleared',()=>{if(select.value==='current')render()});
  fetch('softmask-feedback.json').then(r=>{if(!r.ok)throw Error();return r.json()}).then(data=>{
    library=data;
    for(const key of Object.keys(data.cases||{})){if(!/^[0-9A-Za-z_-]{1,64}$/.test(key)||key==='current')continue;const opt=new Option(key,key);opt.dataset.caseId=key;select.add(opt)}
    const id=new URLSearchParams(location.search).get('softmaskCase');
    if(Object.hasOwn(data.cases,id)){select.value=id;window.deskReveal('#softmaskReview')}render();
  }).catch(()=>{host.textContent='软膜规则加载失败，请刷新重试。'});
})();
