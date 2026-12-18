'use strict';
// A creator's speech owns a single source interval. Cutaways below it can
// supply pictures, but never define the duration or the soundtrack.
const takes=require('./whole-takes');
const evidence=require('./narration-evidence');
const {tolerance}=require('./playback-policy');
const {clean,connected,similarity,sameRecording}=evidence;
const F=t=>Math.round(t*30);
const opening=t=>evidence.introduction.test(t)||/^(?:嗨大家好|我是(?:博主|达人)|(?:各位|姐妹们)好|接下来请|大家好我是)/.test(t);
const ending=t=>evidence.ending.test(t)||/(?:赶紧冲|赶紧买|快去试试|记得去试试|下次见|拜拜|推荐给大家|这期就到这里|大家去试一下)(?:吧|啦|哦|啊)?$/.test(t);
const incomplete=t=>!t||evidence.dangling.test(t)||/^(?:才是我们|也不会|所以才|但其实|而且它|但是呢|就会更|再怎么去)/.test(t)||
  /(?:的这个|是因为|包括|主要是|我给大家|的话就|就是这款|给大家介绍一下|不得不承认哦?)$/.test(t);
const title=/KOL|KOC|达人(?:推荐|分享|讲解|测评|试用)|博主(?:实测|分享|推荐)|素人(?:分享|推荐)/i;
const host=/对镜(?:头)?(?:讲|说|介绍)|对着镜头|面对镜头|面向镜头|正对镜头|正面口播|口播讲解|开口讲解|出镜讲述|达人讲解|边说边/;
const spokenHost=t=>host.test(t.replace(/(?:无|没有|未见|并非)(?:正面口播|口播讲解|对镜讲解)/g,''));

// A folder, a non-silent stream, or a duration alone cannot certify a take.
// Old archives contain individual shots without a whole-take declaration.
function wholeProblem(a){
  if(takes.kind(a)!=='kol'||!a.creatorAudio)return '不是达人整段素材';
  if(a.source&&!a.wholeArchive||a.usableStart>0||a.usableEnd<a.duration-.001||F(a.duration)<90)
    return '仅有局部切片，不能整段替换';
  if(a.indexError||a.silent||a.hasAudio===false||a.duplicate)return a.indexError||'缺少完整原声或与原片重复';
  const speech=a.speech,t=clean(a.transcript);
  if(!Array.isArray(speech)||!speech.length||!t)return '尚未确认完整口播';
  if(speech[0].start>1.5||speech.at(-1).end<a.duration-1.5||
    !speech.every((s,i)=>takes.spoken(s.text)&&s.start>=0&&s.end>s.start&&s.end<=a.duration+.08&&
      (!i||s.start>=speech[i-1].start))||incomplete(t))return '口播起止不完整';
  if(!a.wholeArchive&&(t.length<10||speech.length<2&&!ending(t)&&
     !/(?:分享|介绍|推荐|今天|我用|这款|这支).{3,}(?:效果|遮住|好用|服帖|好看|清透|自然|值得试)/.test(t)))
    return '缺少完整讲解和结尾';
  return '';
}
const complete=a=>!wholeProblem(a);
function duplicate(text,a){
  const left=clean(text),right=clean(a.transcript);
  return similarity(left,right)>=.72||Math.min(left.length,right.length)>=12&&
    (left.includes(right)||right.includes(left));
}
function scenesIn(scenes,b){
  return scenes.filter(s=>{
    const start=F(s.start),end=F(s.end);
    return start+end>=b.start*2&&start+end<b.end*2;
  });
}
function copy(scenes,items){
  return scenes.map(s=>s.captionText||s.text).filter(takes.spoken).join(' ')||
    items.map(s=>s.script).filter(takes.spoken).join(' ');
}

// Select only self-contained demonstration footage. Keep directly addressed
// speech and mixed talking/acting shots in the reference. Joined movements
// and user joins are never offered as isolated half-actions.
function insertsFor(parts,scenes,parent,joined,cues){
  const runs=[];
  for(const s of parts.flatMap(p=>p.items)){
    const prev=runs.at(-1);
    if(prev&&(s.join||joined(s.start))){
      prev.end=s.end;prev.items.push(s);
    }else runs.push({start:s.start,end:s.end,items:[s]});
  }
  const out=[];
  for(const b of runs){
    const {start,end,items}=b;
    if(start===parent.start&&end===parent.end||end-start<24||
      items.some(s=>s.deferred||['creator','speaker','cta','hook'].includes(s.type)))continue;
    const inside=scenesIn(scenes,b);
    const visual=inside.map(s=>s.visualDescription).filter(Boolean).join(' ')||items.map(s=>s.visual).join(' ');
    const intent=items.map(s=>s.reason).filter(Boolean).join(' ');
    const brief=[visual,intent].join(' ').trim();
    if(spokenHost(brief)||/本人讲解|购买引导|引导购买|促单|动作中断|未完成/.test(brief))continue;
    const text=copy(inside,items);
    let kind;
    if(/防水|防汗|水冲|喷水|测试/.test(brief)&&/喷|冲|泼|淋|水珠/.test(brief))kind='proof';
    else if(/手背|手臂|手腕/.test(brief)&&/试色|膏体|色号|挤出|涂抹/.test(brief))kind='demo';
    else if(items.every(s=>s.type==='product')||/产品特写|包装特写|旋转出料|刷头特写/.test(brief))kind='product';
    else if(items.some(s=>s.type==='compare')||/前后对比|左右脸对比/.test(brief))kind='compare';
    else if(items.some(s=>s.type==='demo')||/使用演示|点涂|推开|拍匀|试色/.test(brief))kind='demo';
    else if(items.some(s=>s.type==='result')||/妆效展示|效果展示/.test(brief))kind='result';
    if(!kind||kind!=='product'&&end-start<45)continue;
    // A sampled caption can start two frames before a physical cut. Never
    // burn that fragment onto both sides of a newly inserted shot.
    const captions=cues.filter(c=>c.end>start&&c.start<end);
    if(captions.some(c=>c.start<start&&(!c.approxStart||start-c.start>tolerance)&&
        (!c.approxEnd||c.end-start>tolerance)||
        c.end>end&&(!c.approxEnd||c.end-end>tolerance)&&(!c.approxStart||end-c.start>tolerance)))continue;
    const track=captions.filter(c=>c.end>start+tolerance&&c.start<end-tolerance)
      .map(c=>({text:c.text,start:c.approxStart&&Math.abs(c.start-start)<=tolerance?start:c.start,
        end:c.approxEnd&&Math.abs(c.end-end)<=tolerance?end:c.end}));
    if(cues.length&&text&&!track.length)continue;
    out.push({id:start+'-'+end,start,end,kind,text,brief,parentId:parent.id,mode:'visual',audio:'original',audioSource:'original',
      ...(track.length?{captions:track}:{})});
  }
  return out;
}

// Build speakers on top of the existing physical groups, before matching.
// A guest may vanish from the image while her narration continues. Use
// actual utterance boundaries, return shots and speaker credits together.
function group(ctx,parts,blocks,joined){
  const scenes=ctx.sourceScenes||ctx.productionScenes||[];
  const list=parts.map(p=>({...p,script:p.items.map(s=>s.script).join(' ')}));
  const lines=evidence.narration(ctx,list);
  const known=evidence.references(ctx,list,lines,complete);
  const cues=require('./caption-boundaries').lines(ctx);
  const cuts=scenes.filter(s=>s.contentJoinSource==='manual'&&!s.contentJoin).map(s=>F(s.start));
  const info=blocks.map((b,i)=>{
    const p=parts[i],line=lines[i],inside=scenesIn(scenes,b);
    const visual=[...p.items.map(s=>[s.visual,s.reason].join(' ')),...inside.map(s=>s.visualDescription)].join(' ');
    const quote=copy(inside,p.items),words=clean(quote)||line.text;
    const stop=!!b.recommendation||['oneTake','star'].includes(b.creatorKind)||b.kind==='music';
    const spoken=!stop&&(line.voice||takes.spoken(quote));
    const labels=(ctx.creatorMarks||[]).filter(m=>m.frame>=b.start&&m.frame<b.end&&title.test(m.label));
    const name=clean(labels.map(m=>m.label.replace(title,'')).find(t=>clean(t).length>=2));
    const anchor=!stop&&(b.creatorKind==='kol'||line.other||title.test(visual)||known.has(i));
    const shown=anchor||p.items.some(s=>s.type==='creator')||spokenHost(visual);
    return {...line,words,quote,spoken,stop,anchor,shown,name,
      intro:opening(words)||opening(line.text),close:ending(words)||ending(line.text),
      split:cuts.some(t=>Math.abs(t-b.start)<=2)||p.items[0]?.independentTake===true};
  });
  function boundary(i){
    const a=info[i-1],b=info[i];
    if(b.split||a.stop||b.stop||!b.spoken||!a.spoken)return true;
    if(a.name&&b.name&&a.name!==b.name)return true;
    if(connected(a,b))return false;
    if(a.close||b.intro||known.has(i))return true;
    const pause=a.end!=null&&b.start!=null&&b.start-a.end>18||
      evidence.quietCut(ctx.starAudio?.ref,blocks[i].start);
    return pause&&!/^(?:因为|但是|而且|还|所以|才|就|那你|它|你看|接着|再用)/.test(b.words);
  }
  const result=[];
  for(let i=0;i<blocks.length;i++){
    const head=info[i],match=known.get(i);
    if(!head.anchor){
      // A setup can itself be a product cutaway just before the first host.
      if(!head.spoken||!head.intro||!info[i+1]?.anchor||boundary(i+1)){
        result.push(blocks[i]);continue;
      }
    }
    let j=i,name=head.name;
    if(head.spoken){
      for(let k=i+1;k<blocks.length;k++){
        const next=info[k],prev=info[k-1];
        if(match&&k>match.j||next.stop||next.split||name&&next.name&&next.name!==name)break;
        if(!match&&boundary(k))break;
        // A separate stand-alone presenter must not be absorbed merely
        // because two adjacent files use the same product or music.
        if(!match&&blocks[k].creatorKind==='speaker'&&!connected(prev,next)&&
           !/^(?:它|而且|这个|那你|你看|所以|但是|这时候|接着|然后|再|还)/.test(next.words))break;
        if(!match&&!next.anchor&&!next.shown&&!connected(prev,next)&&!next.close&&
           !/^(?:它|而且|这个|那你|你看|所以|但是|这时候|接着|然后|再|还|因为|用|就是|比如|才是|关键)/.test(next.words)){
          let back=false;
          for(let n=k+1;n<blocks.length&&!boundary(n);n++){
            if(info[n].anchor||info[n].shown||info[n].close){back=true;break}
          }
          if(!back)break;
        }
        name||=next.name;j=k;
      }
    }
    const start=blocks[i].start,end=blocks[j].end,id=start+'-'+end;
    const members=blocks.slice(i,j+1),chunks=parts.slice(i,j+1);
    const text=info.slice(i,j+1).map(s=>s.quote).filter(Boolean).join(' ');
    const locked=members.some(b=>b.locked);
    const fragment=!head.spoken||head.crossing||info[j+1]?.crossing||incomplete(clean(text))||
      match&&j!==match.j||(!match&&!info[j].close&&!info[j].shown&&j>i);
    const parent={id,start,end,role:blocks[i].role==='opening'?'opening':blocks[j].role,
      kind:'creator',creatorKind:'kol',label:'达人推荐',mode:'whole',whole:true,locked,pending:false,
      text,brief:members.map(b=>b.brief).join(' ').slice(0,220),narration:fragment?'uncertain':'complete',
      duplicateAssets:(ctx.assets||[]).filter(a=>complete(a)&&
        (match?.ids.includes(a.id)||duplicate(text,a)||sameRecording(ctx.starAudio?.ref,ctx.starAudio?.samples.get(a.id),start)))
        .map(a=>a.id),
      status:locked?'已锁定':'待匹配',...(locked?{reason:'达人推荐含已锁定画面，整段保留'}:{})};
    parent.inserts=locked?[]:insertsFor(chunks,scenes,parent,joined,cues);
    result.push(parent);i=j;
  }
  return result;
}
// Prefer the description for the selected subclip. A description of a
// multi-shot file may refer to an action several scenes later.
const areas=[/眼下|眼部|眼周|泪沟|黑眼圈/,/鼻翼|鼻子/,/脸颊|面颊/,/手背|手腕|手臂|小臂/,/嘴角|唇周/,/法令纹/];
const actions=[/点涂|点在|点按/,/推开|抹开|晕开|涂开/,/拍打|拍匀|拍开|轻拍/,/试色|色号|色卡/,
  /取出|拿出|抽出/,/开盖|打开.{0,5}(?:盖|包装)|拔盖/,/刷头|海绵头/,/喷雾|水冲|喷洒|水珠|淋水|防水/];
const dispensing=/旋转出料|拧多少|转动底部|拧出|旋钮|(?:旋转|转动|拧).{0,8}(?:笔尾|笔底|尾端|底座|底部)/;
function fitsInsert(b,x){
  const {segment:s,a}=x;
  if(x.kind||x.overlay||s.speaking||s.complete===false||s.visualConflict||s.staticOverlay||
    a.hasSubtitles||a.reviewHold||a.creatorAudio&&!x.visualOnly)return false;
  const source=b.text+' '+b.brief;
  const target=[x.text,s.visibleProduct,s.subject,...(s.actions||[]).flatMap(r=>[r.area,r.result,r.tool]),
    x.visualOnly||a.segments?.length>1?'':a.description].join(' ');
  if(spokenHost(target)||/口播字幕|字幕残留|动作截断|动作过快/.test(target))return false;
  if(dispensing.test(source))return dispensing.test(target)&&/出料|渗出|挤出|拧出|流出/.test(target)&&
    (!/刷头/.test(source)||/刷头|海绵头/.test(target));
  if(b.kind==='product'&&!/产品|包装|笔身|瓶身|开盖|刷头|管身|取出|拿出/.test(target))return false;
  if(b.kind==='demo'&&!/示范|试色|演示|使用|上妆|涂抹|点涂|拍开|推开|晕开|拍打|拍匀/.test(target))return false;
  if(b.kind==='compare'&&!/对比|前后|左右脸|半边脸/.test(target))return false;
  if(b.kind==='result'&&!/妆效|完妆|遮盖效果|遮瑕效果|持妆效果/.test(target))return false;
  if(b.kind==='proof'&&!/防水|水冲|喷雾|喷洒|淋水|水珠/.test(target))return false;
  return [...areas,...actions].every(r=>!r.test(source)||r.test(target));
}
// Validate the final list again after batch retries and before encoding.
function validate(rows,catalog){
  const groups=(catalog.blocks||[]).filter(b=>b.narration);
  for(const b of groups){
    const inside=rows.filter(r=>r.start<b.end&&r.end>b.start);
    if(!inside.length)continue;
    if(b.locked||b.treatment==='keep')throw Error('达人推荐已保留，禁止替换');
    if(inside.length===1&&inside[0].audio==='material'){
      const r=inside[0];
      if(b.narration!=='complete'||b.treatment!=='whole'||r.start!==b.start||r.end!==b.end||
         r.pos!==0||r.speed!==1||r.tempo!==1||r.used!==r.frames||r.kind!=='kol')
        throw Error('达人推荐必须整段替换');
    }else for(const r of inside){
      if(b.treatment!=='inserts'||r.parentId!==b.id||r.audio!=='original'||r.tempo!==1||
         r.frames!==r.end-r.start||r.overlay||!b.inserts.some(s=>s.start===r.start&&s.end===r.end))
        throw Error('达人口播中只能更换完整的插入画面');
    }
  }
}
module.exports={group,wholeProblem,complete,duplicate,fitsInsert,validate};
