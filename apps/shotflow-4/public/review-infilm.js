// Only propose intervals in the current edit. Frame cues cannot establish product identity.
(function(root){
 const overlap=(a,b)=>a.start<b.end-.0001&&a.end>b.start+.0001;
 const fmt=n=>+n.toFixed(4);
 const norm=t=>String(t||'').normalize('NFKC').replace(/[\p{P}\s]/gu,'');
 const packageWords=/包装|开箱|瓶身|瓶盖|刷头|取料|膏体|旋开|色号|质地|试色|开盖|泵头|软膜|遮瑕液|遮瑕笔|遮瑕膏|产品展示/;
 const adverse=/对比|對比|半边|两边|左右眼|用前|用后|涂前|涂后|一边涂|使用效果|变白|秒遮|消失|无瑕|立刻|完全遮|眼袋|泪沟|黑眼圈|不脱妆/;
 const median=arr=>arr.sort((a,b)=>a-b)[Math.floor(arr.length/2)];
 function style(tl){
  const lines=tl.frames.flatMap(x=>x.lines||[]).filter(l=>l.box&&l.confidence>=.75&&l.box.width>.16&&Math.abs(l.box.x+l.box.width/2-.5)<.17&&l.box.y>=.5&&l.box.y<.925);
  const h=tl.style?.height||(lines.length>=3&&median(lines.map(l=>l.box.height)))||.043;
  const cy=tl.style?.center||(lines.length>=3&&median(lines.map(l=>l.box.y+l.box.height/2)))||.82;
  return {height:fmt(Math.min(.062,Math.max(.031,h))),center:fmt(Math.min(.91,Math.max(.51,cy))),estimated:!tl.style};
 }
 function subtitle(lines,sty){
  const score=l=>Math.abs(l.box.y+l.box.height/2-sty.center)+.3*Math.abs(l.box.height-sty.height)+.09*Math.abs(l.box.x+l.box.width/2-.5);
  const near=(lines||[]).filter(l=>l.box&&l.box.height>=.013&&l.box.height<.145&&l.box.width>.045&&l.confidence>=.50&&l.box.y>.435&&Math.abs(l.box.x+l.box.width/2-.5)<.33&&norm(l.text)).sort((a,b)=>score(a)-score(b));
  if(!near.length||score(near[0])>(sty.estimated?.21:.146))return [];
  const mid=near[0].box.y+near[0].box.height/2;
  return near.filter(l=>Math.abs(l.box.y+l.box.height/2-mid)<Math.min(.115,Math.max(.066,sty.height*1.7))).sort((a,b)=>Math.abs(a.box.y-b.box.y)<.019?a.box.x-b.box.x:a.box.y-b.box.y);
 }
 function blocked(take,plan){
  return plan.some(x=>overlap(take,x)||(x.assetId==='same-film'&&overlap(take,{start:x.from,end:x.from+x.end-x.start})));
 }
 function rank(tl,{visual={},hints=[]},start,end,plan=[]){
  const len=end-start,step=visual.interval||tl.interval||1,sty=style(tl),list=[],samples=visual.samples||[];
  if(!(len>=.1499)||!samples.length)return [];
  const cut=s=>s.change>=39||s.faces>0||s.sharp<8||s.spread<7;
  const excluded=hints.filter(h=>h.key!=='style');
  const target={start:Math.max(0,start-.32),end:end+.32};
  const intervals=tl.frames.map(f=>({start:f.time,end:f.time+step,frame:f}));
  const mean=xs=>xs.reduce((s,v)=>s+v,0)/Math.max(1,xs.length);
  for(let i=0;i<samples.length;i++){
   const first=samples[i],from=fmt(first.time),to=fmt(from+len),win={start:from,end:to};
   if(to>tl.duration+.0001||overlap(target,win)||blocked(win,plan)||excluded.some(h=>overlap(h,win)))continue;
   const frames=intervals.filter(x=>overlap(x,win)).map(x=>x.frame);
   const span=samples.slice(i,i+Math.max(1,Math.ceil(len/step)));
   if(span.at(-1).time+step<to-.01||span.some((x,n)=>x.time>=to+.001||x.faces>0||x.spread<7||x.sharp<8||n>0&&(cut(x)||x.time-span[n-1].time>1.1*step)))continue;
   if(!frames.length||frames.some(x=>x.decoded===false))continue;
   const light=mean(span.map(s=>mean(s.grid||[125])));
   if(light<24||light>237)continue;
   const lines=frames.flatMap(f=>f.lines||[]),visible=lines.map(l=>l.text).join(' ');
   if(adverse.test(norm(visible)))continue;
   const spoken=(tl.segments||[]).filter(s=>overlap(s,win)).map(s=>s.text).join(' ');
   const tag=visible.match(packageWords),voice=spoken.match(packageWords),shape=mean(span.map(x=>+!!x.packageShape));
   const hasCaptions=frames.some(f=>subtitle(f.lines,sty).length);
   const core=span.map(s=>(s.grid||[]).filter((v,k)=>k>=6&&k<36));
   if(core.every(c=>c.length>0&&Math.max(...c)-Math.min(...c)<9))continue;
   if(!tag&&!voice&&shape<.3)continue;
   const edge=(i>0&&first.change>=25)||(samples[i+span.length]?.change>=25);
   const change=mean(span.slice(1).map(x=>x.change||0));
   const why=[shape>=.3?'画面中央有包装轮廓线索':'',tag?'文字提到「'+tag[0]+'」':voice?'口播提到「'+voice[0]+'」':'',change<14&&span.length>1?'构图较稳定':'',hasCaptions?'有字，选后检查遮盖':'未采到主字幕',span.some(x=>x.faces==null)?'人物需核对':''].filter(Boolean);
   const score=shape*52+(tag?27:voice?12:0)+(hasCaptions?0:20)-change*.7-(edge?15:0)+(Math.abs(from-start)>6?4:0);
   list.push({from,to,why,hasCaptions,score});
  }
  const picks=[];
  for(const x of list.sort((a,b)=>b.score-a.score||a.from-b.from)){
   if(picks.some(p=>Math.abs(p.from-x.from)<Math.max(3,len+.35)))continue;
   picks.push(x);if(picks.length===3)break;
  }
  return picks;
 }
 function readCues(tl,scan,start,end){
  const sty=style(tl),found=[],masked=[],words=new Set(),notes=[];
  const timed=(tl.originalCues||[]).filter(c=>c.text?.trim()&&overlap(c,{start,end})).sort((a,b)=>a.start-b.start).map(c=>({start:Math.max(start,c.start),end:Math.min(end,c.end),text:c.text.trim(),source:'时间码'}));
  for(const f of scan.target){
   const lines=subtitle(f.lines,sty),text=lines.map(l=>l.text.trim()).join(''),last=found.at(-1);
   if(!text)continue;
   const uncertain=lines.some(l=>l.confidence<.84);
   if(last&&Math.abs(last.end-f.time)<.001&&norm(last.text)===norm(text)){
    last.end=f.end;last.uncertain=last.uncertain||uncertain;
   }else found.push({start:f.time,end:f.end,text,uncertain,source:'局部识字'});
  }
  for(const f of scan.donor){
   const lines=subtitle(f.lines,sty);
   if(lines.length)words.add(lines.map(l=>l.text).join(''));
   masked.push(...lines.map(l=>l.box));
  }
  let mask=null;
  if(masked.length){
   const x=Math.min(...masked.map(l=>l.x)),y=Math.min(...masked.map(l=>l.y));
   const w=Math.max(...masked.map(l=>l.x+l.width))-x,h=Math.max(...masked.map(l=>l.y+l.height))-y;
   if(h<=.21)mask={x,y,width:w,height:h};
   else notes.push('候选文字跨越多个位置，无法可靠遮盖，请换一段干净镜头。');
  }
  if(scan.target.some(x=>!x.decoded)||scan.donor.some(x=>!x.decoded))notes.push('部分画面未解码，需人工判断。');
  if(!timed.length&&scan.target.length&&(end-start)/scan.target.length>.14)notes.push('选段较长，闪现字幕可能遗漏。');
  if(timed.length&&found.length&&norm(timed.map(x=>x.text).join(''))!==norm(found.map(x=>x.text).join('')))notes.push('时间码字幕与画面读字不完全一致，请逐句核对。');
  if(!timed.length&&found.some(c=>c.uncertain))notes.push('有字未读清，请核对后再确认。');
  if(scan.donor.some(f=>f.faces>0))notes.push('加密抽查发现疑似人像，建议另选纯产品镜头。');
  if(scan.donor.some(f=>f.change>=43))notes.push('借用镜头中途有明显画面变化，建议缩短区间或换镜。');
  if(scan.donor.some(f=>f.lines.some(l=>adverse.test(norm(l.text)))))notes.push('借用镜头检测到对比或功效相关文字，请换镜头或确认文字已去除。');
  return {style:sty,captions:timed.length?timed:found,mask,donorWords:[...words].slice(0,10),notes,blocked:masked.length>0&&!mask};
 }
 root.InFilm={rank,style,readCues,blocked,overlap};
})(globalThis);
