(function(root){
 const pairs=[['软魔','软膜'],['软模','软膜'],['段牙式','断崖式'],['断牙式','断崖式'],['卡下锤','垮下垂'],['脸跨','脸垮'],['交源','胶原'],['多太','多肽'],['精华宴','精华液']];
 const norm=s=>s.normalize('NFKC').replace(/[補紋鬆臉對緊後開顯軟濕皺齡膚]/g,c=>'补纹松脸对紧后开显软湿皱龄肤'['補紋鬆臉對緊後開顯軟濕皺齡膚'.indexOf(c)]);
 const checks=[
 ['肌肤问题与选款关联',/(断崖式|脸垮|下垂|松弛|法令纹|皱纹|垮脸).{0,26}(选|用这|就买|试试|拍下|推荐|改善|解决|抚平)/,'删除问题与商品的因果暗示，改为展示包装、规格或使用方式。'],
 ['即时效果与承诺',/(一次|一敷|几分钟|立马|马上|肉眼可见|[0-9一二三七]+天).{0,12}(变白|紧致|提拉|淡纹|小脸|消失|变嫩|发光|美白)/,'核实产品功效依据，删除时限承诺，检查相邻镜头是否形成前后对比。'],
 ['功效依据',/抗垮|逆龄|淡纹|抗皱|抗衰|祛斑|美白|紧致|提拉|修复屏障/,'核对对应产品登记信息、适用范围和证据，检查画面是否暗示即时效果。'],
 ['价格与赠品',/拍一发|买一送|到手价?|赠送|补贴|限量|赠品|再加一/,'对照商品链接逐项核实价格、数量、活动期限和领取条件。'],
 ['对比与替代',/堪比医美|不用去美容院|使用前.{0,18}使用后|前后对比|半边脸/,'核对对比条件和上下文，检查是否夸大效果。']
 ];
 function inspect(text){
   const s=norm(text).replace(/[，。、！？,.!?\s]/g,'').replace(/(?:无|非|不作|没有)前后对比/g,'');
   return checks.flatMap(([title,re,why])=>{const m=s.match(re);return m?[{title,word:m[0],why}]:[]});
 }
 function aligned(text,frames){
   const out=root.ReviewFit?.contextual(text,frames)||[];
   for(const line of frames){
     for(const s of norm(line).match(/[\u4e00-\u9fff]{5,40}/g)||[]){
       for(let j=2;j<s.length-2;j++){
         for(let len=1;len<=3&&j+len+2<=s.length;len++){
           const before=s.slice(j-2,j),after=s.slice(j+len,j+len+2),b=s.slice(j,j+len);
           let i=text.indexOf(before);
           while(i>=0){
             const a=text.slice(i+2,i+2+len);
             if(text.startsWith(after,i+2+len)&&a.length===len&&a[0]!==b[0]&&a.at(-1)!==b.at(-1)&&/^[一-鿿]+$/.test(a)&&!/[零一二三四五六七八九十百千万亿两不无非没未有可需能]/.test(a+b))out.push({a:before+a+after,b:before+b+after,compare:true});
             i=text.indexOf(before,i+1);
           }
         }
       }
     }
   }
   return out.filter(x=>!out.some(y=>x.a===y.a&&x.b!==y.b));
 }
 function memory(){
   if(typeof document==='undefined')return [];
   try{return JSON.parse(localStorage.getItem(dictKey())||'[]')}catch{return []}
 }
 function dictKey(){return 'proof-v1:'+JSON.stringify([currentWorkspaceId,currentProductName])}
 function edits(text,frames=[],extra=[]){
   const evidence=norm(frames.join(' '));
   const remembered=memory().filter(p=>text.includes(p.a));
   const terms=[...remembered,...extra,...aligned(text,frames)].filter(p=>text.includes(p.a)&&!remembered.some(m=>m.a===p.a&&m.b!==p.b));
   return [...terms,...pairs.filter(([a])=>text.includes(a)&&!terms.some(t=>t.a.includes(a))).map(([a,b])=>({a,b}))].filter((x,i,all)=>i===all.findIndex(o=>o.a===x.a&&o.b===x.b)).map(p=>({...p,support:evidence.includes(p.b)}));
 }
 function format(text){
   return text.replace(/([。！？])[,，]/g,'$1').replace(/[,，]\s*/g,'，').replace(/([。！？!?；])\s*/g,'$1\n').replace(/([^\n]{18,32}，)/g,'$1\n').replace(/\n+/g,'\n').trim()
 }
 root.Quality={aligned,inspect,edits,format,norm};
 if(typeof document==='undefined')return;
 const el=id=>document.getElementById(id),add=(host,tag,str)=>{const n=document.createElement(tag);n.textContent=str;host.append(n);return n};
 let tl=null,history=null;
 const run=()=>{
   const box=el('study');box.replaceChildren();
   const input=el('scriptInput').value.trim(),draft=el('approvedText'),text=draft.value||input;
   if(!text&&!tl){el('proof').replaceChildren();window.reviewStudy=null;return;}
   const prod=ReviewRules.load(currentWorkspaceId,currentProductName);
   const lines=(tl?.frames||[]).flatMap(f=>f.lines.map(l=>({text:l.text,time:f.time})));
   add(box,'strong','复核依据 · 内置 '+rules.reduce((a,v)=>a+Object.keys(v.replace).length,0)+' 词 / 商品 '+prod.length+' 条 / '+(eyeReview?'眼周遮瑕专项':'软膜历史 '+(history?.length??'未加载'))+' / 组合检查 '+checks.length+' 类');
   add(box,'p',tl?'口播 '+tl.segments.length+' 段 · 抽查 '+tl.frames.length+' 帧。主计数为原稿词条，以下线索单独列出。':'仅检查文本。画面授权、使用对比与商品链接需另行核对。');
   const queue=[],seen=new Set();
   function push(title,word,why,time){
     const k=title+'|'+word;if(seen.has(k))return;seen.add(k);queue.push({title,word,why,time});
   }
   function check(t,layer,time){
     for(const x of inspect(t))push(layer+' · '+x.title,x.word,x.why,time);
     for(const x of history||[])if(x.phrase&&norm(t).includes(norm(x.phrase)))push(layer+' · 历史类比',x.phrase,'软膜历史表第 '+x.row+' 行 · '+x.category+'，请对照语境。',time);
     if(layer==='字幕')for(const x of ReviewRules.scan(t,'subtitle',prod,rules))push('字幕 · '+x.label,x.word,x.suggestion||'请核对商品规则。',time);
   }
   check(text,'稿件');
   for(const x of ReviewRules.scan(text,'voice',prod,rules))push('当前稿 · '+x.label,x.word,x.suggestion||'核实具体表述及适用条件。');
   for(let i=0;i<(tl?.frames.length||0);i++){
     const t=tl.frames.slice(i,i+4).map(f=>f.lines.filter(l=>l.box?.y>.46&&l.box.y<.9).map(l=>l.text).join('')).filter((t,j,a)=>t&&t!==a[j-1]).join('');
     for(const x of inspect(t).filter(x=>x.title===checks[0][0]))push('连续字幕 · '+x.title,x.word,x.why,tl.frames[i].time);
   }
   for(const l of lines)check(l.text,'字幕',l.time);
   window.reviewStudy={version:1,queue};
   const details=add(box,'details','');details.open=true;add(details,'summary','上下文与字幕 · '+queue.length+' 条线索');
   if(!queue.length)add(details,'p','暂未触发这些规则。请查看开场卖点、使用前后光线与角度、结尾价格和赠品条件。未命中仍需复核。');
   for(const x of queue){const n=add(details,'article','');add(n,'b',x.title+'「'+x.word+'」');add(n,'p',x.why);if(x.time!=null)add(n,'button','回看 '+x.time+' 秒附近').onclick=()=>window.openReviewSentence(x.time,x.time+4,['屏幕文字'],x.word)}
   const proof=el('proof');proof.replaceChildren();
   const update=value=>{draft.value=value;draft.dispatchEvent(new Event('input'));run()};
   add(proof,'button','确认稿智能分段').onclick=()=>update(format(draft.value||input));
   add(proof,'button','复扫当前稿').onclick=run;
   add(proof,'p','只调整文字稿。改视频请在逐句修复中确认对应口播和字幕。');
   const proposals=edits(text,[],tl?.segments.flatMap(s=>[...(s.corrections||[]),...aligned(s.text,lines.filter(l=>l.time>=s.start-2&&l.time<s.end+2).map(l=>l.text))])||[]);
   const title=proof.closest('details')?.querySelector('summary');
   if(title)title.textContent='文案校对 · '+proposals.length+' 条建议';
   const dict=add(proof,'details','');add(dict,'summary','本商品纠错词典 · '+memory().length);
   const from=add(dict,'input',''),to=add(dict,'input','');from.placeholder='常见错字';to.placeholder='核实后的写法';
   const persist=list=>{try{localStorage.setItem(dictKey(),JSON.stringify(list))}catch{return toast('词典保存失败')}run()};
   add(dict,'button','保存并重新校对').onclick=()=>{const a=from.value.trim(),b=to.value.trim();if(!/^[一-鿿a-zA-Z]{2,24}$/.test(a)||!b||b.includes(a)||b.length>24)return toast('错词填2到24个汉字或字母，正确词请另填');persist([{a,b,manual:true},...memory().filter(x=>x.a!==a)])};
   for(const m of memory())add(dict,'button',m.a+' → '+m.b+' × 删除').onclick=()=>persist(memory().filter(x=>x.a!==m.a));
   const safe=proposals.filter(x=>x.manual&&text.split(x.a).length===2);
   if(safe.length)add(proof,'button','采纳词典单处建议（'+safe.length+'）').onclick=()=>{const result=text.replace(new RegExp(safe.map(x=>x.a).sort((a,b)=>b.length-a.length).join('|'),'g'),a=>safe.find(x=>x.a===a).b);if(confirm('确认稿预览\n'+result+'\n继续更新确认稿吗？'))update(result)};
   for(const x of proposals){
     const seg=tl?.segments.find(s=>s.text.includes(x.a));
     const confirmed=seg&&lines.find(l=>l.time>=seg.start-2&&l.time<=seg.end+2&&norm(l.text).includes(x.b));
     const n=add(proof,'article','');add(n,'b',x.a+' → '+x.b);add(n,'p',x.script?'上游定时原稿 · 请回听确认':x.manual?'本商品纠错词典':x.context?'护肤语境推测 · 需回听确认':x.upstream?'智能裂变词表 · 请确认':x.compare?'前后两秒字幕与口播有差异，请听原句确认':confirmed?'字幕参考 '+confirmed.time+' 秒 · '+confirmed.text:x.term?'商品词同音 · 请听原句确认':'词典建议 · 需人工判断');
     add(n,'button','替换稿中一处').onclick=()=>update((draft.value||input).replace(x.a,x.b));
     if(seg)add(n,'button','定位口播').onclick=()=>window.openReviewSentence(seg.start,seg.end,['口播'],x.a);
   }
   if(tl){
     const d=add(proof,'details','');add(d,'summary','逐段对照口播和字幕');
     for(const s of tl.segments){const n=add(d,'article','');add(n,'b',s.start+' 秒 · '+s.text);add(n,'p','同期文字 · '+([...new Set(lines.filter(x=>x.time>=s.start&&x.time<s.end).map(x=>x.text))].join(' / ')||'未读到'));add(n,'button','编辑此句').onclick=()=>window.openReviewSentence(s.start,s.end,['口播'])}
   }
 };
 window.refreshStudy=run;
 document.addEventListener('review-timeline-ready',e=>{tl=e.detail;run()});
 document.addEventListener('review-timeline-cleared',()=>{tl=null;el('proof').replaceChildren();el('study').replaceChildren();window.reviewStudy=null});
 document.addEventListener('review-product-change',run);
 if(!eyeReview)fetch('softmask-feedback.json').then(r=>r.json()).then(d=>{history=d.rules;run()}).catch(()=>{});
 el('scriptInput').addEventListener('input',run);
 el('approvedText').addEventListener('input',()=>{window.reviewStudy=null;el('proof').replaceChildren();add(el('proof'),'button','重新校对并复扫').onclick=run;el('study').textContent='稿件已改，请点击重新校对并复扫。'});
})(globalThis);
if(typeof document!=='undefined'){
 const ref=document.getElementById('refClip'),v=document.getElementById('videoPreview');
 const help=document.createElement('small');help.textContent='优先展示时长接近 6 秒、无明显音量异常的片段。请试听并选择同一人、语气接近、背景干净的片段。';ref.parentNode.after(help);
 const mode=document.getElementById('voiceMode');mode.addEventListener('change',()=>{ref.closest('details').open=mode.value==='clone'});
 document.addEventListener('sentence-selected',()=>clearTimeout(stop));
 let stop;
 function reset(){ref.options.length=1;clearTimeout(stop)}
 document.addEventListener('review-timeline-cleared',reset);
 document.addEventListener('review-timeline-ready',e=>{
   reset();e.detail.segments.map((s,i)=>({...s,i,len:s.end-s.start})).filter(s=>s.len>=2.5&&s.len<=10&&s.text.trim()).sort((a,b)=>(a.sound?.score??Math.abs(a.len-6))-(b.sound?.score??Math.abs(b.len-6))).forEach(s=>ref.add(new Option((s.sound?.warning?'⚠ '+s.sound.warning+' · ':'')+s.start+'–'+s.end+' 秒 · '+s.text.slice(0,18),String(s.i))));
   ref.options[0].textContent='自动选取 · 可展开手选片段';
 });
 ref.onchange=()=>{document.getElementById('cloneConsent').checked=false};
 document.getElementById('refPlay').onclick=async()=>{
   const seg=window.reviewTimelineUI.data?.segments[ref.value];
   if(!seg)return toast('请先选择明确的参考时段');
   clearTimeout(stop);v.currentTime=seg.start;
   try{await v.play();stop=setTimeout(()=>v.pause(),1000*(seg.end-seg.start))}catch{toast('请等待视频预览加载')}
 };
}