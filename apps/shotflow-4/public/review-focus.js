// Context signals for manual review. No identity recognition.
(function(root){
 const clean=t=>String(t||'').normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu,'').toLowerCase();
 const order=(text,pos,context='')=>{
   const s=String(text).normalize('NFKC'),before=clean(s.slice(Math.max(0,pos-10),pos)),after=clean(s.slice(pos+2));
   if(/(?:销售|销量|行业|排名|排在|第一名|排名第|全国|全网|稳居|口碑|排行|全球|市场|位列|品牌|人气|平台|世界|爆款|全市|全省|全店|类目|第几|拿到|获得|排行第|做到|排名是)$/.test(before)||/^(?:名|品牌|销量|热销|畅销|好用|地位|人气|推荐|宝座)/.test(after))return false;
   if(/^(?:步|条|项|章|段|页|个|次|天|点|种|部分|遍|层|组|款|件|阶段|道|句|回|只|位|瓶|支|轮|眼看|印象)/.test(after))return true;
   const cue=/^(?:化妆|上妆|先|我们|你要|一定要|记得|别忘|不要|要把|要用|学会|选好|看一下|拿出|准备|使用|用手|涂抹|涂在|把这|取适量|选对|选色|洗脸|洁面|遮黑眼圈|眼下|底妆|打底|护肤)/;
   return cue.test(after)||(!after&&cue.test(clean(context)));
 };
 function main(l){
   const b=l.box;
   if(!b||b.y<.46||b.y+b.height/2>.916||b.height<.012||b.height>.135||b.width<.095||Math.abs(b.x+b.width/2-.5)>.205||l.confidence<.7)return false;
   const t=clean(l.text);
   return t.length>=2&&!/备案|备案号|网备|妆特字|妆备字|国妆|生产许可|批准文号|仅供参考|实际效果|广告审查|执行标准|编号|化妆品注册|以实物为准|因人而异|^(?:[a-z]*\d{5,})$/i.test(t);
 }
 function companion(text,at,segments,frames,dt=1){
   if(clean(text)!=='第一')return '';
   const s=segments.find(x=>x.start<at+dt&&x.end>at-.5&&clean(x.text).startsWith('第一')&&clean(x.text).length>2);
   if(s)return clean(s.text).slice(2);
   return frames.find(f=>f.time>at&&f.time<=at+1.2)?.lines.find(main)?.text||'';
 }
 function comparison(tl,scene,note){
   const vs=scene.samples||[],step=tl.interval||1;
   const frames=tl.frames.map(f=>({time:f.time,lines:f.lines.filter(main)}));
   const speech=tl.segments||[];
   const candidates=frames.flatMap(f=>f.lines.map(l=>({...l,start:f.time,end:f.time+step})));
   const unit=s=>clean(s).replace(/妝/g,'妆').replace(/學/g,'学').replace(/會/g,'会').replace(/這/g,'这').replace(/膚/g,'肤').replace(/產/g,'产').replace(/顏/g,'颜').replace(/號/g,'号');
   const near=(start,end)=>speech.filter(s=>s.end>start-2&&s.start<end+2);
   const tags=[['刷头',/刷头|刷子|刷毛/],['包装',/瓶盖|外盒|包装|瓶身/],['眼周',/眼周|眼下|眼睛|黑眼圈|泪沟/],['唇部',/嘴唇|唇色|口红/],['面膜',/软膜|敷膜|面膜/],['手背',/手背|手上试/]];
   const similar=(a,b)=>a.includes(b)||b.includes(a)||root.SFCheck.score(a,b)>.67;
   for(const l of candidates){
     const t=unit(l.text);
     if(t.length<5||t.length>26||l.confidence<.86||l.box.width<.18||l.box.height<.022)continue;
     if(tl.style&&Math.abs(l.box.y+l.box.height/2-tl.style.center)>.095)continue;
     const window=near(l.start,l.end);
     const now=window.filter(s=>s.end>l.start+.08&&s.start<l.end-.08);
     if(!now.length||window.some(s=>similar(unit(s.text),t))||unit(window.map(s=>s.text).join('')).includes(t))continue;
     const spoken=unit(now.map(s=>s.text).join(''));
     const local=unit(window.map(s=>s.text).join(''));
     const left=tags.find(([,re])=>re.test(t)&&!re.test(local));
     const right=tags.find(([,re])=>re.test(spoken)&&!re.test(t));
     const repeated=candidates.some(c=>c!==l&&c.start>l.start&&c.start<=l.end+.01&&unit(c.text)===t);
     const explained=now.some(s=>candidates.some(c=>c.start>=l.start-2&&c.start<=l.end+2&&unit(c.text).length>=4&&similar(unit(c.text),unit(s.text))));
     const pairs=[...t].slice(1).map((ch,i)=>t[i]+ch);
     const disjoint=local.length>=6&&!pairs.some(x=>local.includes(x));
     if((left&&right)||(t.length>=7&&repeated&&disjoint&&!explained)){
       note('mismatch','口播与主字幕可能不对应',l.start,l.end,'口播「'+now.map(x=>x.text).join('')+'」 · 字幕「'+l.text+'」','已参考前后两秒。请回听确认是跳切、不同步、花字还是识别有误。','屏幕文字',l.text);
     }
   }
   const sampled=vs.filter(v=>Array.isArray(v.grid)&&v.grid.length===48);
   const dist=(a,b)=>{
     // Compare composition, excluding the top graphics and lower caption zone.
     const diff=a.grid.slice(6,36).map((v,i)=>Math.abs(v-b.grid[i+6]));
     return diff.reduce((n,x)=>n+x,0)/diff.length;
   };
   for(const s of speech){
     const say=unit(s.text);
     if(!/看(?:这|下|一下)?(?:个|款|个小)?(?:刷头|包装|瓶身)|展示(?:刷头|包装|瓶身)|看一下手背|手背试色/.test(say))continue;
     const span=sampled.filter(v=>v.time>=s.start-.45&&v.time<s.end+.45);
     const around=sampled.filter(v=>v.time>=s.start-2&&v.time<s.end+2);
     if(span.length>=2&&span.every(v=>v.faces>0)&&!around.some(v=>v.packageShape||v.faces===0)){
       note('pictureText','口播讲产品细节，画面以人物为主',s.start,s.end,'原声「'+s.text+'」 · 附近 '+around.length+' 帧检出人物，未找到清晰包装线索','请核对画面是否展示所讲部位。手持商品可能漏检，需人工判断。','口播',s.text);
     }
   }
   // One suggestion per repeated scene, never one warning per face or cut.
   const runs=[];
   for(const v of sampled){
     const last=runs.at(-1),prev=last?.at(-1);
     if(!prev||v.time-prev.time>step*1.2||v.change>=32||dist(v,prev)>30)runs.push([v]);
     else last.push(v)
   }
   const people=run=>run.filter(v=>v.faces>0).length>=Math.max(2,run.length*.55);
   for(let i=0;i<runs.length;i++){
     const r=runs[i];if(!people(r))continue;
     const a=r[0],z=r.at(-1);
     if(z.time-a.time+step>=6&&r.filter(v=>dist(v,a)<15).length>=Math.ceil(.67*r.length)){
       note('hold','人物构图持续相似',a.time,z.time+step,'约 '+Math.round(z.time-a.time+step)+' 秒持续相似构图','请回看是否长时间重复展示、遗漏过程镜头。正常连续讲解可保留。','画面');
     }
     let best;
     for(const prev of runs.slice(0,i)){
       if(!people(prev)||a.time-prev.at(-1).time<step*1.8)continue;
       for(let j=0;j<prev.length-1;j++)for(let k=0;k<r.length-1;k++){
         const x=prev[j],y=r[k];if(!x.faces||!y.faces||x.spread<13||y.spread<13)continue;
         const delta=Math.max(dist(x,y),dist(prev[j+1],r[k+1]));
         if(delta<=10&&(!best||delta<best.delta))best={delta,x,y};
       }
     }
     if(best){
       const a=best.x.time,b=best.y.time;
       note('repeat','疑似重复使用人物镜头',b,b+step*2,'与 '+a+' 秒附近连续两帧的构图接近','并排核对是否重复镜头或刻意的前后对照。只比画面构图，无法确认人物身份。','画面',String(a));
     }
   }
   for(let i=1;i<sampled.length;i++){
     const x=sampled[i-1],y=sampled[i];
     if(y.time-x.time>step*1.1)continue;
     const words=unit([...near(x.time,y.time+step).map(s=>s.text),...candidates.filter(s=>s.start>=x.time-1&&s.start<=y.time+1).map(l=>l.text)].join(''));
     if(!/对比|對比|没涂|没遮|涂完|遮完|另一边|前后|半边|使用前|使用后|左眼|右眼|两边|左右眼/.test(words))continue;
     if((x.faces>0&&y.faces>0&&y.change>26)||(x.faces>=2&&y.faces>=2))note('compare','人物展示与对比表达相邻',x.time,y.time+step,'对比表达附近有同屏或切换的人物镜头','核对光线与展示内容是否一致，需人工判断。','画面');
   }
 }
 // Link only a unique caption containing the edited phrase, never a whole batch.
 function link(row,next,subs){
   const a=row.text.trim(),b=next.trim();
   if(!a||!b||a===b)return;
   let i=0,k=0;while(i<a.length&&a[i]===b[i])i++;
   while(k<Math.min(a.length-i,b.length-i)&&a.at(-k-1)===b.at(-k-1))k++;
   const old=a.slice(i,a.length-k),word=b.slice(i,b.length-k);
   if(!old||!word||old.length>14||a.split(old).length!==2||!clean(old)||!clean(word))return;
   const matches=subs.filter(s=>s.box?.y>.45&&s.box.y<.91&&!/备案|国妆|妆网备|批准文号|仅供参考|编号/.test(s.text)&&s.start<row.end+.35&&s.end>row.start-.35&&s.text.split(old).length===2&&
      (clean(s.text)===clean(a)||clean(a).includes(clean(s.text))));
   if(matches.length!==1)return;
   const sub=matches[0],text=sub.text.replace(old,()=>word);
   return {sub,text};
 }
 function linkedEdits(rows,decisions,blocked,overlaps){
   const subs=rows.filter(s=>s.source==='subtitle'),proposed=new Map();
   for(const r of rows){
     const d=decisions[r.id];
     if(r.source!=='voice'||!d?.confirmed||d.renderVoice!==true||d.fromOutput||!d.geometry||d.geometry.start!==r.start||d.geometry.end!==r.end)continue;
     const match=link(r,d.text,subs);
     if(!match||decisions[match.sub.id]||blocked(match.text)||overlaps(match.sub))continue;
     const x=match.sub;
     proposed.set(x.id,proposed.has(x.id)?null:{text:match.text,confirmed:true,geometry:{start:x.start,end:x.end,...x.box},source:'subtitle',linkedTo:r.id,action:'同步字幕'});
   }
   return Object.fromEntries([...proposed].filter(([,d])=>d));
 }
 root.SFFocus={order,main,companion,comparison,link,linkedEdits};
})(globalThis);
