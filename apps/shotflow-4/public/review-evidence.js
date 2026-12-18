(function(root){
const version='SF-review-3.2';
function assess(h){
 const k=h.key;
 const origin=['repeat','hold'].includes(k)?'人物构图比对':k==='mismatch'?'上下文对照':k==='pictureText'?'口播与画面线索':k==='style'?'字幕位置与高度抽样':k==='audio'?'音量分析':k==='sync'?'口播与字幕抽样':k==='qc'?'平台记录 · 秒数为估算':k.startsWith('case')?'历史案例类比':k.startsWith('product:')?'当前商品规则':k.startsWith('rule:')?'内置文案规则':k==='pair'||k==='compare'&&h.sources.every(s=>s==='画面')?'本机画面采样':k==='person'?'本机人物线索':'本机组合检查';
 const level=k==='qc'?'优先核对':k==='compare'&&h.word||k==='claim'||k==='promise'||k==='effect'&&h.sources.length>1?'高':k==='small'?'低':k==='person'||k==='pair'?'待判断':'中';
 return {...h,origin,level,version};
}
function candidates(assets,span){
 const found=[];
 for(const a of assets){
  if(!a.id||!a.enabled||a.offline||!(a.duration>=span)||!(span>0))continue;
  const start=Math.max(0,Number(a.usableStart||0)),end=Math.min(a.duration,Number(a.usableEnd??a.duration));
  const slices=a.segments?.length?a.segments:[{start,end}];
  for(const seg of slices){
   const from=Math.max(start,seg.start),to=Math.min(end,seg.end);
   if(!(to-from>=span))continue;
   const label=[a.name,a.description,a.tags,seg.description].join(' ');
   if(/前后|对比|左眼|右眼|半脸|眼周特写|揭膜|人脸|真人|半边|功效|变白|淡纹|祛斑|紧致|口播|未授权|过期/.test(label))continue;
   const match=label.match(/刷头|取料|手背试色|色号|瓶盖|开盖|包装|开箱|瓶身|产品静物|质地|调膜|搅拌|粉体|外盒|罐身|产品特写/);
   if(!match)continue;
   found.push({id:a.id,name:a.name,reason:match[0],from,to:+(from+span).toFixed(3),spare:to-from-span});
  }
 }
 const seen=new Set();
 return found.sort((a,b)=>a.spare-b.spare).filter(x=>!seen.has(x.id)&&seen.add(x.id)).slice(0,3);
}
function addEvidence(tl,scene,note){
 const frames=tl.frames||[],voices=tl.segments||[];
 const all=[...voices.map(x=>({...x,source:'口播'})),...frames.flatMap(f=>f.lines.map(l=>({text:l.text,start:f.time,end:f.time+(tl.interval||1),source:'屏幕文字'})))].sort((a,b)=>a.start-b.start);
 for(const s of all){
  const t=s.text.replace(/\s/g,'');
  if(/(一次|一敷|马上|立刻|瞬间|肉眼可见|[一二三\d]+天).{0,10}(变白|淡纹|变嫩|提拉|紧致|小脸|消失)/.test(t)&&!/(不能|无法|不代表|不保证|并非)/.test(t))note('promise','明确时限与效果承诺',s.start,s.end,'原文「'+s.text+'」','核对功效与时间依据，删除没有依据的承诺。',s.source);
  if(!/(松弛|显老|下垂|垮脸|法令纹|脸垮|皱纹)/.test(t))continue;
  const next=all.find(n=>n.start>=s.start&&n.start<=s.end+2&&/买它|用它|就选|就用|试试这款|解决|对头|對頭|下单/.test(n.text));
  if(next){
    note('claim','肌肤问题与商品推荐相邻',s.start,Math.max(s.end,next.end),s.start+' 秒「'+s.text+'」','回看前后文，检查是否把肌肤状态与购买或使用结果直接挂钩。',s.source);
    note('claim','肌肤问题与商品推荐相邻',s.start,Math.max(s.end,next.end),next.start+' 秒「'+next.text+'」','人工核对推荐依据。',next.source);
  }
 }
 const samples=scene.samples||[];
 let last=-10;
 for(let i=1;i<samples.length;i++){
   const a=samples[i-1],b=samples[i];
   if(!a.grid||!b.grid||b.time-a.time>2||a.time-last<3)continue;
   const diff=b.grid.map((v,k)=>v-a.grid[k]),mean=diff.reduce((n,v)=>n+v,0)/diff.length;
   const residual=diff.reduce((n,v)=>n+Math.abs(v-mean),0)/diff.length;
   if(Math.abs(mean)>=22&&residual<=12&&Math.min(a.spread,b.spread)>16){
     note('pair','相似构图出现明暗变化',a.time,b.time+(tl.interval||1),'采样 '+a.time+' 秒 / '+b.time+' 秒，平均灰度差 '+Math.round(Math.abs(mean)),'可能是曝光或灯光变化。并排查看同一部位，核对是否用明暗差暗示使用效果。','画面');last=a.time;
   }
 }
}
root.ShotEvidence={version,assess,candidates,addEvidence};
})(globalThis);