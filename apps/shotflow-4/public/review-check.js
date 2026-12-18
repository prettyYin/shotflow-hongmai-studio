(function(root){
const clean=t=>String(t||'').normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu,'').toLowerCase();
function score(a,b){
 a=clean(a);b=clean(b);if(!a||!b)return 0;
 if(a===b)return 1;
 if(a.length>140||b.length>140)return 0;
 const d=Array.from({length:b.length+1},(_,i)=>i);
 for(let i=1;i<=a.length;i++){let prev=d[0];d[0]=i;for(let j=1;j<=b.length;j++){
   const v=d[j];d[j]=Math.min(d[j]+1,d[j-1]+1,prev+(a[i-1]===b[j-1]?0:1));prev=v;
 }}
 return 1-d[b.length]/Math.max(a.length,b.length)
}
const median=a=>a.slice().sort((a,b)=>a-b)[Math.floor(a.length/2)];
function readSrt(raw,duration){
 const time=x=>x.replace(',','.').split(':').reduce((a,b)=>60*a+Number(b),0);
 const cues=raw.trim().split(/\r?\n\s*\r?\n/).map(b=>{
 const m=b.match(/(\d+:\d\d:\d\d[,.]\d{1,3})\s*-->\s*(\d+:\d\d:\d\d[,.]\d{1,3})[^\n]*\n([\s\S]+)/);
 if(!m||time(m[1])>=time(m[2])||time(m[2])>duration+1||!m[3].trim())throw Error('字幕格式或时长不符，请核对成片版本');
 return {start:time(m[1]),end:time(m[2]),text:m[3].replace(/<[^>]*>/g,'').trim().slice(0,350)}
 });return cues
}
function evidence(r,subs){
 const near=subs.filter(t=>t.start<r.end+2&&t.end>r.start-2&&t.box?.y>.38);
 const choices=[r.upstream,...near.map(t=>t.text),near.filter(t=>t.start<r.end&&t.end>r.start).map(t=>t.text).join('')].filter(Boolean);
 let match=0,ref='';for(const text of choices){const s=score(r.text,text);if(s>match){match=s;ref=text}}
 const exact=match===1;
 const prob=(!exact&&match>=.52&&clean(r.text).length>=4)||r.proof?.some(x=>x.manual||x.term||x.context||x.support||x.script||x.compare||x.upstream)||!!r.sound?.warning||r.hits?.length>0;
 return {exact,ref,match,priority:exact?0:prob?2:r.upstream||near.length?1:0}
}
function suggestion(r,subs){
 const {ref,match}=evidence(r,subs);
 if(match<.76||match>=1||clean(ref).length!==clean(r.text).length)return null;
 const a=clean(r.text),b=clean(ref),changed=Array.from(a).flatMap((c,i)=>c===b[i]?[]:[c+b[i]]);
 if(changed.length>2||changed.some(x=>/[\dA-Za-z零一二三四五六七八九十百千万亿两不未无没禁仅需能最非用勿限应可会]/.test(x)))return null;
 if(ref!==r.upstream&&!subs.some(s=>s.text===ref&&s.start<r.end&&s.end>r.start&&s.box?.y>.38))return null;
 const competing=[r.upstream,...subs.filter(x=>x.start<r.end&&x.end>r.start).map(x=>x.text)].filter(Boolean).some(t=>clean(t)!==b&&score(t,r.text)>=.76);
 if(competing)return null;
 let k=0;const text=r.text.replace(/[\p{L}\p{N}]/gu,ch=>{const i=k++;return a[i]===b[i]?ch:b[i]||ch});
 return clean(text)===b?{text,method:ref===r.upstream?'同版稿件候选':'同期字幕候选'}:null;
}
function guard(r,proposed,subs){
 const near=subs.filter(s=>s.end>r.start-2&&s.start<r.end+2);
 const evidence=clean([r.upstream,...near.map(t=>t.text)].join(' '));
 const safe=Array.from(new Set((r.proof||[]).filter(x=>x.context&&r.text.includes(x.a)&&x.a.length===x.b.length&&/^[一-龥]+$/.test(x.b)&&!/[零一二三四五六七八九十百千万亿两不未无没禁仅需能最非用勿限应可会]/.test(x.a+x.b)).map(x=>r.text.replace(x.a,x.b))));
 if(safe.length!==1)return proposed?{text:proposed,method:'本机模型'}:null;
 const expected=safe[0],model=clean(proposed);
 if(model&&model===clean(expected))return {text:proposed,method:'模型与商品词一致'};
 if(model&&model!==clean(r.text)&&evidence.includes(model))return {text:proposed,method:'原稿或字幕支持'};
 if(evidence.includes(clean(r.text)))return null;
 return {text:expected,method:'上下文词条 · 需回听确认'};
}
function inspect(tl,note){
 const step=tl.interval,frames=tl.frames;
 const list=[];
 for(const f of frames){
  const lines=f.lines.filter(x=>(root.SFFocus?.main(x)??(x.box?.y>.48&&x.box.y<.92))&&x.box.width>=.14&&x.confidence>=.72&&clean(x.text).length>=4);
  if(lines.length===1)list.push({...lines[0],time:f.time})
 }
 const different=new Set(list.map(x=>x.text));
 const enough=list.length>=6&&different.size>=3;
 const height=median(list.map(x=>x.box.height)),center=median(list.map(x=>x.box.y+x.box.height/2));
 tl.style=enough?{height,center,count:list.length}:null;
 if(enough)for(const l of list){
  const ratio=l.box.height/height,dy=l.box.y+l.box.height/2-center;
  const nearby=tl.segments.filter(s=>s.start<l.time+step+2&&s.end>l.time-2);
  const mainBand=Math.abs(dy)<.072||nearby.some(s=>clean(s.text).includes(clean(l.text))||score(s.text,l.text)>.72);
  if(!mainBand)continue;
  if(ratio<.77){
    note('style','主字幕明显偏小',l.time,l.time+step,'「'+l.text+'」约为常用字幕高度的 '+Math.round(ratio*100)+'%','对比正常字号后，可单独重排这一条。请核对起止点和遮盖范围。','屏幕文字',l.text)
  }else if(ratio>1.48||Math.abs(dy)>.105){
    note('style','主字幕尺寸或位置突变',l.time,l.time+step,'「'+l.text+'」字框高度约为常见值 '+Math.round(100*ratio)+'%，位置偏移 '+Math.round(Math.abs(dy)*100)+'% 画高','请回看是否属于有意放大的花字。仅对确认的异常字幕按常用高度和位置重排。','屏幕文字',l.text)
  }
 }
 const spans=[...tl.segments.map(s=>({...s,layer:'口播'})),...frames.flatMap(f=>f.lines.map(l=>({...l,start:f.time,end:f.time+step,layer:'屏幕文字'})))].sort((a,b)=>a.start-b.start);
 for(const s of spans){
 const t=clean(s.text),end=s.end;
 if(/备案|网备|妆特字|妆备字|国妆|生产许可|批准文号|执行标准|编号/.test(t)&&!/(持妆|遮瑕|眼周|黑眼圈|脱妆|一抹|瑕疵|对比)/.test(t))continue;
 const eye=/(遮瑕|眼周|眼底|眼袋|眼下|眼纹|泪沟|黑眼圈|左眼|右眼|半边眼|卡粉|持妆|脱妆|暗沉)/;
 const near=spans.filter(n=>n.start<end+2&&n.end>s.start-2);
 if(!near.some(x=>eye.test(x.text)))continue;
 if(/(全天|一整天|永远|绝对|完全|百分百|100|24小时|零瑕疵).{0,8}(不脱妆|不卡粉|不浮粉|持妆|遮住|隐形|无瑕|遮瑕)|黑眼圈.{0,6}(消失|根治|去除)|一抹.{0,6}(消失|无痕)/.test(t)&&!/(不承诺|不能保证|无法保证|不保证|不能承诺|请勿承诺|不应承诺|不要承诺|无法承诺|不代表).{0,6}(全天|一整天|永远|绝对|完全|百分百|100|24小时|持妆|一抹|黑眼圈)/.test(t))
 note('promise','遮瑕或持妆承诺',s.start,end,'「'+s.text+'」','核对持妆测试条件。建议展示取量和点涂过程，删除没有依据的时效或绝对承诺。',s.layer,s.text);
 if(/左右眼|一边涂|遮瑕前后|遮瑕对比|两只眼|两边对比|没遮|没涂|涂一边|左眼|半边脸/.test(t)&&!/(不做对比|没有对比)/.test(t)){
  const other=spans.find(n=>n!==s&&n.text!==s.text&&n.start>=s.start&&n.start<end+4&&/右眼|涂完|遮完|另一边/.test(n.text));
  note('compare','眼周效果对照',s.start,Math.max(end,other?.end||0),'「'+s.text+'」'+(other&&other.text!==s.text?' / '+other.text:''),'回看两侧眼周的光线、角度和妆效。若表达失实，请同时检查相关口播，可换成刷头或取料展示。',s.layer,s.text)
 }
 }
 for(const s of tl.segments){
 if(s.sound?.warning&&s.sound.warning!=='停顿偏长')note('audio','口播音量待核对',s.start,s.end,s.sound.warning,'请回听原声与背景音乐，核对是否听清。','口播',s.text);
 const same=list.filter(l=>Math.abs(l.time-s.start)<=2&&clean(l.text).length>=5&&score(l.text,s.text)===1);
 const first=same[0];if(first&&step<=1&&Math.abs(first.time-s.start)>1.35&&same.length>1)note('sync','口播与字幕起点可能错位',Math.min(first.time,s.start),Math.max(s.end,first.time+step),'首个相同字幕样本与口播起点差 '+Math.abs(first.time-s.start).toFixed(1)+' 秒','采样时间存在误差，请回放核对实际入点。','口播',s.text);
 }
}
root.SFCheck={clean,score,evidence,suggestion,guard,inspect,readSrt}
})(globalThis);