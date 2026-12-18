(()=>{
 const nodes=new Map([...document.querySelectorAll('[id]')].map(n=>[n.id,n]));const id=x=>nodes.get(x)||document.getElementById(x),sel=s=>document.querySelector(s);
 const make=(tag,cls='',text='')=>{const n=document.createElement(tag);n.className=cls;n.textContent=text;return n};
 function fold(title,...kids){const d=make('details','fold');d.append(make('summary','',title),...kids);return d}
 const main=sel('main'),desk=make('div','desk'),left=make('section','panel source'),mid=make('section','panel edit'),right=make('section','panel finish');
 const head=make('header'),params=new URLSearchParams(location.search);
 head.innerHTML='<div><small id="originTag"></small><h1>内容预审与修复</h1></div><div class="actions"><span class="online">本机处理</span><a href="#feedbackPanel">查反馈</a><a href="/content-review.html">运行状态</a></div>';
 head.querySelector('a[href="/content-review.html"]').search=location.search;
 head.querySelector('small').textContent=(params.get('fromTask')?'智能裂变  /  已接收成片':'镜策  /  '+(params.get('product')||'默认产品'))+'  /  内容工作台';
 const eye=params.get('review')==='concealer',jump=make('a','',eye?'返回常规预审':'遮瑕测试');
 if(eye)head.querySelector('small').textContent='镜策  /  眼部遮瑕液  /  独立草稿';
 jump.href='/content-review-lite.html'+(eye?'':'?review=concealer')+(params.get('workspace')?(eye?'?':'&')+'workspace='+encodeURIComponent(params.get('workspace')):'');jump.target='_blank';jump.rel='noopener';head.querySelector('.actions').prepend(jump);
 const status=make('div','status');status.append(id('reviewProgress'),id('recentReview'));
 const title=(num,name)=>{const h=make('h2');h.append(make('i','',num),name);return h};
 const preview=id('videoPreview'),upload=sel('.upload-box'),sourceHead=title('01','原片');
 upload.querySelector('b').textContent='选择视频';sourceHead.append(upload);
 const screen=make('div','screen'),empty=make('button','empty');
 empty.innerHTML='<strong>＋</strong>导入视频<small>自动识别口播与字幕</small>';
 empty.onclick=()=>id('videoInput').click();
 screen.append(empty,preview);
 const model=make('select');model.id='voiceEngine';model.setAttribute('aria-label','口播识别模式');model.add(new Option('中文精识别 · Small','small'));model.add(new Option('快速识别 · Base','base'));
 const memory='shotflow.asr.'+JSON.stringify([params.get('workspace')||'default',eye?'眼部遮瑕液':params.get('product')||'默认产品']);
 const terms=id('speechTerms');
 try{const prefs=JSON.parse(localStorage.getItem(memory)||'{}');if(prefs.model==='base')model.value='base';terms.value=prefs.terms||''}catch{}
 if(eye){terms.placeholder='如 遮瑕液、持妆、卡粉';if(!terms.value)terms.value='眼部遮瑕液、遮瑕、持妆、卡粉、刷头、色号、黑眼圈、泪沟'}
 function remember(){try{localStorage.setItem(memory,JSON.stringify({model:model.value,terms:terms.value}))}catch{}}
 model.onchange=remember;terms.addEventListener('input',remember);
 const raw=fold('原始文案与文本扫描',sel('.field-head'),id('scriptInput'),sel('.scan-actions'));
 const speed=make('label','sfSpeed');speed.innerHTML='<input type="checkbox" checked id="sfFast"> 超过 60 秒用快速解码（疑难片可取消重识别）';
 const side=make('details','fold');side.innerHTML='<summary>跨电脑原稿 · 可选 SRT</summary><p>先选与成片同版的 UTF-8 字幕，再选视频。用于校对和换画面后回填字幕，原口播保留。</p><input type="file" accept=".srt" id="sfSrt"><small id="sfSrtTip"></small>';
 left.append(sourceHead,id('videoName'),screen,id('clipCaption'),id('recognitionStatus'),side,model,speed,fold('商品词与同音校对',id('speechTerms').parentElement,make('small','','先填商品词，再选择视频。按当前商品在本机记忆，下次识别生效。')),raw);
 if(eye){const help=make('small','note','只有 MP4 也能从本片选镜换画面并补字幕。若有同版 SRT，可先选字幕再导入视频。');sourceHead.after(help)}
 const clips=id('reviewClips'),result=sel('.result-card'),sentence=id('sentenceRepair');
 const nav=make('div','tabs');const tabs={};
 const rows=id('sentenceRows'),toolbar=id('rowMode').parentElement;
 const music=fold('音乐与伴奏',id('mixMode').parentElement,id('mixLevel').parentElement,id('mixLevel').parentElement.nextElementSibling,id('repairBed').parentElement);
 const timeline=id('reviewTimeline').parentElement;
 const product=id('productRules'),partial=id('partialRender'),partialState=id('partialStatus');
 const rowEmpty=make('div','placeholder','导入视频后，按时间查看可编辑的句子。');
 sentence.replaceChildren(toolbar,rowEmpty,rows);
 toolbar.className='tools';
 id('rowMode').options[0].textContent='优先处理';
 id('rowSearch').placeholder='搜索句子';
 const pages=make('div','pages');pages.append(id('rowPrev'),id('rowPage'),id('rowNext'));sentence.append(pages);
 clips.replaceChildren(id('clipSummary'),id('clipFilter'),id('clipList'));
 const risks=make('div','riskArea'),textDetails=fold('原稿词条与复核依据',result);
 risks.append(clips,textDetails,product);
 document.addEventListener('review-timeline-ready',()=>{textDetails.open=false});
 id('scanContent').addEventListener('click',()=>{textDetails.open=true});
 result.querySelector('h2').textContent='文案检查';
 const counter=id('clipCount');const navTitle=title('02','预审与修改');
 for(const [key,label,section] of [['risk','待查问题',risks],['edit','逐句编辑',sentence]]){
   const b=make('button','',label);if(key==='risk')b.append(counter);
   tabs[key]={b,section};nav.append(b);b.onclick=()=>activate(key)
 }
 function activate(k){for(const [key,v] of Object.entries(tabs)){v.section.hidden=k!==key;v.b.setAttribute('aria-pressed',String(k===key))}}
 window.deskTab=activate;
 mid.append(navTitle,nav,sentence,risks);activate('risk');
 const options=sel('.render-options'),mode=id('voiceMode').parentElement,consent=id('cloneConsent').parentElement;
 const ref=fold('参考音色与试听',id('refClip').parentElement,id('refPlay'));
 const full=id('renderVideo').parentElement;full.append(id('coverOriginalSubtitles').parentElement,id('renderStatus'));
 const draft=id('approvedText'),proof=fold('错字校对与分段',id('proof'));
 const exportBox=make('div','exportActions');partial.textContent='生成并复检';exportBox.append(partialState,partial);
 const tools=make('div','actions');id('exportReport').textContent='导出报告';tools.append(id('copyApproved'),id('exportReport'));
 const out=id('renderOutput'),check=id('recheckOutput').closest('section'),compare=id('comparePanel');
 check.querySelector('h2').remove();id('recheckOutput').textContent='整片复检';
 const compareLink=id('compareLink');compareLink.textContent='对比修改前后';
 const shortcuts=make('div','actions');shortcuts.append(compareLink);
 const draftNote=make('small','note','确认口播后自动整理。手改稿单独保留，局部导出以中间确认的句子为准。');
 const sync=make('button','sync','将已确认口播整理为稿件');sync.disabled=true;sync.onclick=()=>window.collectVoice?.();
 const manuscript=fold('稿件与校对',draft,draftNote,sync,proof,tools);manuscript.id='sfDraftTools';
 const voiceSettings=fold('配音与伴奏',mode,consent,ref,music);
 voiceSettings.id='sfVoiceSettings';
 const optionsBox=fold('更多工具',manuscript,voiceSettings,full);optionsBox.id='sfMoreTools';
 const quick=make('div','focus-voice');quick.id='sfQuickVoice';quick.hidden=true;
 exportBox.insertBefore(quick,partial);
 right.append(title('03','生成与复检'),exportBox,shortcuts,out,check,optionsBox);
 const footer=make('div','bottom');
 const feedback=id('feedbackPanel'),hist=id('softmaskReview');head.querySelector('a').onclick=e=>{e.preventDefault();feedback.closest('details').open=true;feedback.scrollIntoView({block:'start'})};
 feedback.querySelector('h2').remove();hist.querySelector('h2').remove();
 footer.append(fold('千川直投登记与成片审核反馈',feedback),fold('软膜历史案例与时间线',hist),timeline);
 if(eye)hist.closest('details').hidden=true;
 const stash=make('div');stash.hidden=true;stash.append(id('clipPlayer'),id('reportStatus'));
 desk.append(left,mid,right);main.replaceChildren(head,status,desk,compare,footer,stash);
 function reveal(hash){
   const target=id(hash.replace(/^#/,''));if(!target)return;
   if(target===clips||target===product)activate('risk');
   if(target===sentence)activate('edit');
   const parent=target.closest('details');if(parent)parent.open=true;
   target.scrollIntoView({block:'nearest'})
 }
 document.addEventListener('click',e=>{const a=e.target.closest('a[href^="#"]');if(a)reveal(a.hash)});
 addEventListener('hashchange',()=>reveal(location.hash));
 window.deskReveal=reveal;
 document.addEventListener('review-timeline-ready',()=>{activate('risk');sync.disabled=false});
 document.addEventListener('review-timeline-cleared',()=>{sync.disabled=true;sync.textContent='将已确认口播整理为稿件';delete draft.dataset.collected;activate('risk')});
 function reflect(){
   const loaded=preview.hasAttribute('src');empty.hidden=loaded;
   rowEmpty.hidden=!!rows.children.length;pages.hidden=!rowEmpty.hidden;
   check.hidden=out.hidden;
   if(!rowEmpty.hidden)rowEmpty.textContent=loaded?'正在准备逐句编辑。识别完成后可直接修改。':'选择视频开始，或展开左侧「原始文案与文本扫描」检查文案。';
   if(out.hidden)id('outputPreview').pause();
 }
 const obs=new MutationObserver(reflect);obs.observe(rows,{childList:true});obs.observe(preview,{attributes:true,attributeFilter:['src']});obs.observe(out,{attributes:true,attributeFilter:['hidden']});reflect();
 id('scanContent').addEventListener('click',()=>activate('risk'));
 document.addEventListener('play',e=>{if(e.target.tagName==='VIDEO')document.querySelectorAll('video').forEach(v=>{if(v!==e.target)v.pause()})},true);
 window.addEventListener('load',()=>{if(location.hash)reveal(location.hash)});
})();