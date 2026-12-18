(() => {
 const el=id=>document.getElementById(id), box=el('reviewClips'), player=el('videoPreview'), progress=el('reviewProgress');
 let selected={};
 let generation=0,hints=[],tl,visual={},completed={},clock,started=0,current=null,loading=false,problem='';
 const key=()=> 'shotflow.checks.v1:'+JSON.stringify([currentWorkspaceId,currentProductName,tl.taskId]);
 const built=eyeReview?Promise.resolve([]):fetch('softmask-feedback.json').then(r=>r.json()).then(x=>x.rules).catch(()=>null);
 const row=(p,t,v)=>{const n=document.createElement(t);n.textContent=v;p.append(n);return n};
 function showProgress(text,fail=false){progress.textContent=text;progress.dataset.fail=String(fail)}
 function tick(label){
   clearInterval(clock);const base=performance.now();const update=()=>showProgress(label+' · 已用 '+Math.floor((performance.now()-base)/1000)+' 秒');
   update();clock=setInterval(update,1000);
 }
 function reset(){
   selected={};generation++;started=0;tl=null;current=null;completed={};hints=[];visual={};problem='';loading=false;clearInterval(clock);
   player.pause();box.hidden=true;el('clipList').replaceChildren();el('clipCount').textContent='—';el('clipCaption').textContent='';
   showProgress('选择视频后，自动检查口播、屏幕文字和相邻画面。');
 }
 document.addEventListener('review-timeline-cleared',reset);
 document.addEventListener('review-step',e=>{
   const {text,error}=e.detail;
   if(error){clearInterval(clock);showProgress(error,true);window.deskReveal('#reviewTimeline');return}
   if(text==='读取口播')started=performance.now();
   tick(text);
 });
 const quickGroups={
   content:{title:'文案与画面对照',keys:['compare','pair','pictureText','mismatch','sync','claim','promise','effect']},
   people:{title:'重复与持续人物构图',keys:['repeat','hold']},
   subtitleSize:{title:'主字幕字号与位置',keys:['style']}
 };
 const choose=el('clipFilter');
 for(const [key,g] of Object.entries(quickGroups))choose.add(new Option(g.title,key));
 choose.options[0].textContent='全部问题';
 choose.setAttribute('aria-label','按问题或来源筛选');
 function summary(){
   const n=hints.filter(x=>!completed[x.id]).length;
   el('clipCount').textContent=n;
   for(const opt of choose.options){
     const g=quickGroups[opt.value];if(!g)continue;
     const m=hints.filter(x=>g.keys.includes(x.key)).length;
     opt.textContent=g.title+' · '+m;opt.disabled=!m;
   }
   if(choose.selectedOptions[0]?.disabled)choose.selectedIndex=0;
   el('clipSummary').textContent='待核对 '+n+' 处 · 先看文案与画面对照，再看主字幕。'+problem;
 }
 function show(){
   if(!tl)return;
   const host=el('clipList');host.replaceChildren();summary();
   for(const item of hints){
     const group=quickGroups[choose.value];
     if(group?!group.keys.includes(item.key):choose.selectedIndex&&!item.sources.includes(choose.value))continue;
     const card=row(host,'article','');card.className='clip-item';
     const play=row(card,'button','▶ '+item.start.toFixed(2)+'–'+item.end.toFixed(2)+' 秒');
     const badge=row(card,'strong',item.level+' · '+item.origin);badge.style.cssText='display:block;margin:6px 0;color:'+(item.level==='高'||item.key==='qc'?'#ae3052':'#566177');row(card,'b',item.label+'　');
     if(item.key==='style'||item.key==='repeat'||item.key==='mismatch'||item.key==='pictureText')row(card,'small',item.key==='repeat'?'与 '+item.word+' 秒附近构图相似，点并排对比查看。':item.evidence[0]);const details=row(card,'details','');details.className='extras';row(details,'summary','查看依据与操作');if(!['style','repeat','mismatch','pictureText'].includes(item.key)||item.evidence.length>1)row(details,'small',item.sources.join(' + ')+' · '+item.evidence.join(' / '));
     row(details,'p',item.why);
     if(item.key==='style')SFActions.add(card,item,tl);
     if(['compare','effect','pair','claim','promise','person','repeat','hold','pictureText','mismatch'].includes(item.key)){
       SFActions.add(card,item,tl);
       const pair=row(['repeat','compare','pair'].includes(item.key)?card:details,'button','并排对比');
       let opened=null;
       pair.onclick=()=>{
         if(opened){opened.remove();opened=null;pair.textContent='并排对比';return}
         pair.textContent='收起对比';
         const wrap=row(card,'div','');opened=wrap;wrap.style.cssText='display:flex;gap:6px;width:100%';
         for(const t of (item.key==='repeat'?[Number(item.word),item.start]:item.key==="pair"?[item.start,item.start+tl.interval]:[Math.max(0,item.start-.5),Math.min(tl.duration-.08,item.end+.5)])){
           const part=row(wrap,'div','');part.style.width='48%';
           const v=row(part,'video','');v.style.cssText='width:100%;max-height:220px;object-fit:contain;display:block';v.muted=true;v.preload='metadata';v.playsInline=true;
           v.onloadedmetadata=()=>{v.currentTime=Math.max(0,Math.min(v.duration-.05,t))};v.onerror=()=>{part.textContent='画面不可用，请回看原片'};
           v.src=player.currentSrc||player.src;
           row(part,'button',t.toFixed(2)+' 秒 · 定位').onclick=()=>{player.pause();player.currentTime=t};
         }
       };
     }
     if(item.sources.some(source=>source!=='画面')){
       const jump=row(['style','pictureText','compare'].includes(item.key)?details:card,'button','改这句');
       jump.onclick=()=>window.openReviewSentence?.(item.start,item.end,item.sources,item.word);
     }
     const label=row(details,'label',''),check=row(label,'input','');check.type='checkbox';check.checked=!!completed[item.id];label.append('已回看核对');
     check.onchange=()=>{completed[item.id]=check.checked;try{localStorage.setItem(key(),JSON.stringify(completed))}catch{toast('本次复核进度未能保存')}summary()};
     play.onclick=()=>{
       current=item;
       for(const prev of host.children)prev.dataset.active=String(prev===card);
       el('clipCaption').textContent='回看前后各 1 秒 · '+item.label;
       player.currentTime=Math.max(0,item.start-1);
       player.play().catch(()=>{el('clipCaption').textContent='预览加载中，请稍后点击播放。'});
     };
   }
   if(!host.children.length)row(host,'p','本次抽样在此范围未发现明显线索。仍请回看持妆或功效承诺、用前用后的镜头变化与赠品条件。');
   const d=row(host,'details','');row(d,'summary','检查范围与依据 · '+ShotEvidence.version);
   row(d,'p','已读 '+tl.segments.length+' 段口播、'+tl.frames.filter(x=>x.decoded!==false).length+' 帧字幕、'+(visual.samples||[]).length+' 个画面采样。'+(!tl.segments.length?'口播待人工核验。':'')+(!tl.frames.some(x=>x.lines.length)?'屏幕文字待人工核验。':''));
   row(d,'p',(tl.quick?'快速识别':'常规识别')+' · 口播 '+(Number.isFinite(tl.speechMs)?(tl.speechMs/1000).toFixed(1)+' 秒':'无')+' · 字幕 '+(Number.isFinite(tl.ocrMs)?(tl.ocrMs/1000).toFixed(1)+' 秒':'无')+' · OCR 实际调用 '+(tl.ocrCalls??'无')+' 次。'+(tl.style?'主字幕样本 '+tl.style.count+' 个，字框高度约 '+(tl.style.height*100).toFixed(1)+'%。':'主字幕有效样本不足，未判定统一样式。'));
   row(d,'p','底部备案区不作字号提醒。人物构图相似仅供回看，无法确认是同一人，肖像授权请另行核实。');row(d,'p','等级为本机复核优先级。依据包括商品词表、内置规则、'+(eyeReview?'眼妆线索':'历史类比')+'、前后 2 秒语境与画面变化。短暂闪现、肖像授权和功效证明需人工核对。');
 }
 document.addEventListener('sentence-selected',()=>{current=null;el('clipCaption').textContent=''});
 player.ontimeupdate=()=>{if(current&&player.currentTime>=current.end+1){current=null;player.pause()}};
 player.onerror=()=>{if(tl&&player.hasAttribute('src'))el('clipCaption').textContent='无法加载预览，请重新导入原片。'};
 el('clipFilter').onchange=show;
 async function update(){
   const my=tl, ruleset=await built;if(!my||tl!==my)return;
   const product=ReviewRules.load(currentWorkspaceId,currentProductName);
   hints=reviewHints.analyze(tl,visual,ruleset||[],product,rules).map(h=>({...h,id:[h.key,h.start,h.end,['repeat','style','mismatch'].includes(h.key)?h.word:''].join(':')}));
   if(my.platform){
     const rec=my.platform;
     hints.unshift({id:'qc-'+rec.material,key:'qc',start:rec.start,end:rec.end,label:'千川审核不通过 · '+rec.category,sources:['口播','屏幕文字'],evidence:[rec.reason],why:'时间为本机字幕估算，平台未提供秒数。请同时核对口播和字幕，去掉肌肤问题与选款之间的暗示。',platform:rec});
   }
   if(!ruleset&&!problem.includes('历史'))problem+=' 历史规则读取失败。';
   const rank=['优先核对','高','中','待判断','低'];
   const weight=h=>['优先核对','高'].includes(h.level)?0:['mismatch','pictureText','repeat','compare','pair','sync'].includes(h.key)?1:h.key==='hold'?2:3;
   hints=hints.map(h=>({...ShotEvidence.assess(h),choice:selected[h.id]})).sort((a,b)=>weight(a)-weight(b)||rank.indexOf(a.level)-rank.indexOf(b.level)||a.start-b.start);
   box.hidden=false;show();
 }
 document.addEventListener('review-product-change',update);
 document.addEventListener('review-timeline-ready',async e=>{
   const id=++generation;selected={};tl=e.detail;el('reviewClips').hidden=true;loading=true;visual={};problem='';current=null;if(!player.hasAttribute('src'))player.src=reviewPreview(tl.taskId);el('clipFilter').selectedIndex=0;
   try{completed=JSON.parse(localStorage.getItem(key()))||{}}catch{completed={}}
   tick('口播与屏幕文字已就绪，正在检查相邻画面');
   try{
     const r=await reviewFetch('/api/content-review/platform?taskId='+encodeURIComponent(tl.taskId),{headers:{'X-ShotFlow-Local':'review'}});
     const d=await r.json();if(id!==generation)return;
     if(!r.ok)throw Error();tl.platform=d.items.find(x=>!x.official&&Number.isFinite(x.start));
   }catch{if(id!==generation)return;problem+=' 千川本机记录未能读取。'}
   if(id!==generation)return;
   try{
     const response=await reviewFetch('/api/content-review/scene-cues?taskId='+encodeURIComponent(tl.taskId));const data=await response.json();
     if(id!==generation)return;
     if(!response.ok)throw Error(data.error);
     visual=data;if(!data.faceDetector)problem+=' 人物画面检查不可用。';
     if((data.samples||[]).length<tl.frames.length)problem+=' 部分画面未解码。';
   }catch{if(id!==generation)return;problem+=' 画面线索未完成，请手动回看。'}
   if(id!==generation)return;
   loading=false;clearInterval(clock);await update();if(id!==generation)return;
   const timing=started?' · 初筛用时 '+((performance.now()-started)/1000).toFixed(1)+' 秒':'';
   showProgress(tl.segments.length+' 段口播 · '+tl.frames.length+' 个画面 · '+hints.length+' 段建议复核'+timing+problem,!!problem);started=0;
 });
 window.compareChecks=async result=>{
   const original=tl,checked=result.rescan;delete result.rescan;
   const known=await built;
   if(!original||tl!==original||!checked?.frames?.length||!checked.interval)return;
   const product=ReviewRules.load(currentWorkspaceId,currentProductName);
   const summarize=(input,scenes)=>reviewHints.analyze(input,scenes,known||[],product,rules).map(h=>({key:h.key,label:h.label,start:h.start,end:h.end,sources:h.sources,word:h.word||''}));
   const before=summarize(original,visual),after=summarize({...checked,segments:result.speech.segments},checked.scene);
   const overlap=(a,b)=>a.key===b.key&&a.start<b.end&&b.start<a.end;
   result.reviewComparison={before,after,added:after.filter(x=>!before.some(y=>overlap(x,y))),notSeen:before.filter(x=>!after.some(y=>overlap(x,y))),scope:'当前本地规则与抽样线索，不含平台个案标记'};
   if(loading||!known||problem.includes('画面')||original.frames.some(f=>f.decoded===false))result.issues.push('原片部分检查未完成，两次结果需人工比对。');
   if(after.length||result.issues.length){if(result.status==='matched')result.status='review'}
 };
 window.sfShotContext=()=>({visual,hints,loading});
 window.reviewClipReport=()=>({version:ShotEvidence.version,visualPlan:SFActions.all(),coverage:{quick:tl?.quick,speechMs:tl?.speechMs,ocrMs:tl?.ocrMs,ocrCalls:tl?.ocrCalls,subtitleStyle:tl?.style,voice:tl?.segments.length,frames:tl?.frames.filter(f=>f.decoded!==false).length,visual:visual.samples?.length||0,interval:tl?.interval},pendingAnalysis:loading,limitations:problem,items:hints.map(h=>({...h,reviewed:!!completed[h.id]}))});
})();