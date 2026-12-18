// Review hypotheses only. Do not infer identity, permission or a platform decision.
(function(root){
 const clean=t=>String(t||'').normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu,'').replace(/[補紋鬆臉對緊後開顯軟濕皺齡膚]/g,c=>'补纹松脸对紧后开显软湿皱龄肤'['補紋鬆臉對緊後開顯軟濕皺齡膚'.indexOf(c)]);
 function analyze(tl,scene={},rules=[],product=[],base=[]){
  const out=[],frames=tl.frames||[],samples=scene.samples||[],duration=tl.duration,step=tl.interval||1;
  const note=(key,label,start,end,detail,why,source,word)=>{
   if(!Number.isFinite(start)||start>=duration)return;
   const prior=out.find(x=>x.key===key&&(!['style','repeat','mismatch','hold'].includes(key)||x.word===word&&key!=='hold')&&start<=x.end+.25&&end>=x.start-.25);
   if(prior){prior.start=Math.min(start,prior.start);prior.end=Math.min(duration,Math.max(end,prior.end));if(!prior.sources.includes(source))prior.sources.push(source);if(!prior.evidence.includes(detail)&&prior.evidence.length<4)prior.evidence.push(detail);return}
   out.push({key,label,start,end:Math.min(duration,end),sources:[source],evidence:[detail],why,word});
  };
  const spans=[...tl.segments.map(s=>({...s,layer:'口播'})),...frames.flatMap(f=>f.lines.map(l=>({...l,layer:'屏幕文字',start:f.time,end:f.time+step})))].sort((a,b)=>a.start-b.start);
  for(const s of spans){
    const {start,end,text,layer}=s,n=clean(text),detail=layer+'「'+text+'」';
    for(const r of rules)if(r.phrase&&n.includes(clean(r.phrase)))note('case'+r.phrase,r.category,start,end,detail,'历史反馈第 '+r.row+' 行有类似表达，请核对本片语境和依据。',layer,r.phrase);
    for(const r of [...product,...base.flatMap(g=>Object.keys(g.replace).map(word=>({word,label:g.label,source:'both'}))) ]){
     if(!r.word||!clean(r.word)||!['both',layer==='口播'?'voice':'subtitle'].includes(r.source)||!n.includes(clean(r.word)))continue;
     if(!product.includes(r)&&r.word==='第一'){
        const ctx=root.SFFocus?.companion(text,start,tl.segments,frames,step);
        if([...text.matchAll(/第一/g)].length&&[...text.matchAll(/第一/g)].every(m=>root.SFFocus?.order(text,m.index,ctx)))continue;
     }
     if(r.word.includes('%')&&!String(text).normalize('NFKC').replace(/\s/g,'').includes(r.word))continue;
     note((product.includes(r)?'product:':'rule:')+r.word,r.label,start,end,detail,'请结合商品信息与适用范围核对“'+r.word+'”。',layer,r.word);
    }
    const strong=n.match(/抗垮|抗垮塌|抗衰|逆龄|提拉|紧致|淡纹|抗皱|去皱|小脸|法令纹|毛孔消失|美白|祛斑|一敷就|立刻变|肉眼可见/);
    const compare=/(无|非|没有|不作|不做|并非|未做|不代表).{0,9}(前后|对比)/.test(n)?null:n.match(/(?:使用|敷|涂|用)前.{0,16}(?:使用|敷|涂|用)后|(?:用前后|前后对比|左右对比|半边脸|对比一下|揭开看|揭掉看|撕下来看看)/);
    if(!strong&&!compare)continue;
    const near=samples.filter(x=>x.time>=start-1.5&&x.time<end+1.5);
    const faces=near.find(x=>x.faces>0),cut=near.find(x=>x.change>=60);
    const support=frames.find(f=>f.time>=start-1&&f.time<=end+1&&f.lines.some(l=>/补水|抗垮|淡纹|紧致|提亮|抗皱|保湿/.test(clean(l.text))));
    const hint=[faces&&faces.time+' 秒疑似人物近景',cut&&cut.time+' 秒画面变化明显',support&&support.time+' 秒有功效文字'].filter(Boolean);
    note(compare?'compare':'effect',compare?'前后对比线索':'功效表达与画面',start,end,detail+(hint.length?' · '+hint.join('，'):''),compare?'回看相邻镜头，核对是否暗示使用前后效果，留意光线和角度变化。':'核对功效依据与适用范围，回看是否将揭膜或人物展示暗示为即时效果。',layer,(strong||compare)[0]);
  }
  for(let i=1;i<tl.segments.length;i++){
   const a=tl.segments[i-1],b=tl.segments[i];
   if(b.start-a.end<1.1&&/(使用|敷|用)前/.test(clean(a.text))&&/(使用|敷|用)后/.test(clean(b.text)))note('compare','前后对比线索',a.start,b.end,'口播相邻两句分别提到使用前和使用后。','核对镜头是否形成误导性对比。','口播');
  }
  for(const f of frames){
   const both=clean(f.lines.filter(l=>!/(无|非|没有|不作|不做|并非|未做|不代表).{0,9}(前后|对比)/.test(clean(l.text))).map(l=>l.text).join(' '));
   if(/(使用|敷|用)前/.test(both)&&/(使用|敷|用)后/.test(both))note('compare','前后对比线索',f.time,f.time+step,'同一画面含使用前和使用后文字','查看是否存在暗示效果的对比画面。','屏幕文字');
  }
  root.SFCheck?.inspect(tl,note);
  root.SFFocus?.comparison(tl,scene,note);
  root.ShotEvidence?.addEvidence(tl,scene,note);
  return out.sort((a,b)=>Number(!['effect','compare'].includes(a.key))-Number(!['effect','compare'].includes(b.key))||a.start-b.start);
 }
 root.reviewHints={analyze,clean};
})(globalThis);
