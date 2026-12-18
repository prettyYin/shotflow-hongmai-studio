'use strict';
const {features,intent}=require('./adaptive-intent');
const {actionText}=require('./framework-run');
const {sourceInterval,besideCut,cutFrames}=require('./storyboard');
const {groupsFor}=require('./joint-planner');
const {creatorFits}=require('./creator-audio');
const {lockedSource}=require('./public/original-locks');
const frame=t=>Math.round(30*t);
const intersects=(a,b)=>a.some(x=>b.includes(x));
const micro=require('./micro-retime');
const memo=new WeakMap();
const localText=require('./local-overlay');
function indexAssets(context,extra=false){
  const entries=[];
  for(const asset of context.assets){
    if(!asset.enabled||asset.creatorAudio||asset.path===context.benchmark.path||/^镜策-(检查预览|原版换画面|本批)/.test(asset.source?.name||asset.name))continue;
    const ranges=asset.segments?.length?asset.segments:extra&&asset.localNote?.observed||[];
    for(const seg of ranges){
      const localOverlay=extra&&localText.forSegment(asset,seg)||undefined;
      const mixed=seg.overlay!==false&&!localOverlay||seg.visualConflict;
      for(const r of [seg,...seg.actions||[]]){
        // A clean, independently timed sub-action in a mixed file can be
        // reviewed. Save speech metadata for the music-only filter below.
        if(mixed&&(r===seg||r.overlay!==false||r.complete!==true))continue;
        if(r!==seg&&(mixed||r.start!=null||r.end!=null)&&
          (!Number.isFinite(r.start)||!Number.isFinite(r.end)||r.start<seg.start||r.end>seg.end))continue;
        if(r.overlay===true&&(!localOverlay||r!==seg)||r.complete===false||r.visualConflict)continue;
        const min=Math.max(0,Math.ceil(Math.max(r.start??seg.start,seg.start,asset.usableStart||0)*30-1e-4));
        const limit=Math.min(r.end??seg.end,seg.end,asset.usableEnd||asset.duration,asset.duration);
        const end=Math.floor(limit*30+1e-4);
        if(!(end-min>=15))continue;
        const text=actionText(r,seg);
        const index=context.frameworkMode&&asset.frameworkIndex?.visual;
        let f=(index&&Object.hasOwn(index,text)?index[text]:undefined)||memo.get(r);
        if(!f){f=features(text);memo.set(r,f)}
        entries.push({asset,min,end,limit,text,complete:r.complete===true,speaking:r.speaking??seg.speaking,...f,localOverlay,swatchHint:r===seg?seg.swatchHint:undefined,times:r.evidenceTimes?.filter(Number.isFinite)||[]});
      }
    }
  }
  return entries;
}
// Rank by the visible sequence before spending a review on a near length
// match. These are retrieval hints only. They cannot approve an edit.
function actionFit(kind,text){
  const spread=/推开|推匀|抹开|拍开|轻拍|推抹|晕开|拍匀|涂匀/.test(text);
  const result=/展示.{0,6}(妆效|效果|结果)|遮盖后|涂后|完妆|对比|遮住|遮盖住|服帖/.test(text);
  if(kind==='apply'||kind==='blend'){
    const start=/点涂|点在|沾取|涂上|涂于|刷头.{0,6}(接触|轻点)/.test(text);
    return (start?6:0)+(spread?9:0)+(result&&(start||spread)?10:0);
  }
  if(kind==='compare')return /左右脸|前后对比|半边脸|两侧对比|左右眼.{0,8}差异/.test(text)?18:0;
  if(kind==='product'){
    const physical=/开盒|开盖|外包装|笔身|管身|瓶身|拔盖|笔盖|笔帽|旋开|取出.{0,6}遮瑕笔/.test(text);
    return (physical?15:0)+(/手持|双手|一只手|手握/.test(text)?6:0)-(/特效|三维|3D|CG渲染|水晶托台|动画/i.test(text)?30:0);
  }
  return 0;
}
function rankRanges(g,index,adapt){
  const p=g.intent, list=[],seen=new Set();
  const handHeld=p.kind==='product'&&g.script?.some(s=>/手上这|手里这|手中这|手持|手拿/.test(s.text));
  const related={pain:['compare'],product:['product'],blend:['apply','texture'],apply:['blend','compare'],result:['compare','expression','blend'],texture:['blend','shade'],expression:['result'],compare:['result'],shade:['texture']}[p.kind]||[];
  for(const r of index){
    const {asset,min,end,times}=r;
    if(g.music&&(!r.complete||r.speaking!==false||r.localOverlay||/拼接|切换|对嘴|开口说|对镜讲解|持续讲话/.test(r.text)))continue;
    // Only compensate for sub-millisecond container rounding at EOF
    // when requesting a verified retime, never to extend an ordinary cut.
    const fit=end-min!==g.length&&adapt&&!r.localOverlay&&micro.fit(r.limit===asset.duration?
      {...r,end:Math.floor(r.limit*30+.003)}:r,g.length,adapt.scope,!g.music);
    if(!fit&&end-min<g.length)continue;
    const max=Math.max(min,end-g.length);
    if(p.areas.length&&r.areas.length&&p.areas.some(a=>!r.areas.includes(a)))continue;
    if(p.tools.length&&r.tools.length&&p.tools.some(t=>!r.tools.includes(t)))continue;
    if(p.checks?.includes('waterProof')&&(!r.tags.includes('drops')||!intersects(r.areas,['手背','手臂'])))continue;
    if(p.checks?.some(k=>k==='handDrops'?!r.tags.includes('drops')||!r.areas.includes('手背'):
      k==='drops'?!r.tags.includes('drops')||!/面部|脸颊|两颊|面颊|脸部|脸上/.test(r.text):
      k==='soft'||k==='fold'?!r.tags.includes(k):false))continue;
    if(p.wholeAction&&/嘴[里中]?[含叼咬衔]|咬住|咬在口中|[衔叼]着.{0,5}[笔盖]/.test(r.text))continue;
    if(p.checks?.includes('soft')&&(!/刷头|海绵头|棉头|笔头/.test(r.text)||
      !/捏|按压|受压|挤压|弯折|回弹|弯曲|变形|形变/.test(r.text)))continue;
    if(p.checks?.includes('fold')&&!/点涂|点按|轻点|点在|涂[抹上于在]|留[下有].{0,5}(?:点|痕迹)/.test(r.text))continue;
    if(p.checks?.some(k=>k==='drops'||k==='handDrops'||k==='waterProof')&&
      /(?:看不清|没有|未见|未出现|不可见|看不到|无法确认).{0,6}(?:水珠|液滴|水滴)/.test(r.text))continue;
    const held=/手持|手拿|手握|握持|手捏|拿着|拿起|取出|手取下|取下.{0,5}笔帽|手托|手扶/.test(r.text);
    const pack=/包装|开盒|管身|展示.{0,6}(?:管身|产品|笔身|遮瑕[笔棒])|取出|包里|化妆包|笔身|产品外观|遮瑕(?:液|笔).{0,5}(?:刷头|外观)/.test(r.text)||
      held&&/遮瑕[液笔棒]|产品/.test(r.text);
    if(p.wholeAction&&p.kind==='product'&&(!pack||/点涂|眼下|眼周|面部|脸颊/.test(r.text)))continue;
    if(p.productOnly&&/脸[侧旁边]|露脸|面向镜头|人物出镜|人脸|脸部|靠近脸/.test(
      r.text.replace(/(?:未见|没有|无|不|未)(?:出现|露出)?(?:人脸|脸部|露脸|人物出镜)/g,'')))continue;
    if(handHeld&&!held)continue;
    if(p.wholeAction&&p.kind==='product'&&/妆效|展示遮瑕效果|展示遮瑕服帖|手背展示|展示.{0,5}防水/.test(r.text+' '+asset.name)&&
      !/包装盒|管身|笔身|产品外观|开盖|笔盖|笔帽/.test(r.text))continue;
    // The catalogue often calls wear tests "application". Requiring visible
    // test evidence locally avoids paying to review plain application shots.
    const wearEvidence=p.wearTest&&/(水珠|淋水|喷水|冲水|出汗|湿润|遇水|防水|纸巾|高温|防蹭)/.test(r.text)&&
      /擦|揉搓|防蹭|不脱|不变|未掉|完好|持妆|牢固|不移位/.test(r.text);
    if(p.wearTest&&!wearEvidence)continue;
    const exact=r.tags.includes(p.kind)||!!wearEvidence,similar=intersects(related,r.tags)||p.direction&&intersects(p.paths||[],r.tags);
    // Older catalogues often indexed a full one-eye comparison only as
    // application. Retrieve the entire take for a fresh before/after review.
    const eyeSequence=p.kind==='compare'&&p.wholeAction&&r.areas.includes('眼下')&&
      r.tags.includes('apply')&&r.tags.includes('blend')&&/点涂|轻按|点拍/.test(r.text);
    const dispenser=p.direction&&p.kind==='twist'&&/刷头|笔头|海绵头/.test(r.text)&&
      /出料|出液|金色旋钮|拧动|旋转|蘸取|挤出/.test(r.text+' '+asset.name);
    const trial=p.applicator&&p.color&&/试色|色条|色块/.test(r.text);
    if(!exact&&!similar&&!eyeSequence&&!dispenser&&!trial&&!(p.kind==='pain'&&/黑眼圈|疲惫|素颜|泪沟|暗沉|眼袋/.test(r.text)))continue;
    if(p.applicator&&(!/海绵头|刷头|棉头/.test(r.text)||
      !/试色|色条|色块|划出|涂出/.test(r.text)||!/手背|手腕|前臂|小臂|手臂|皮肤/.test(r.text)))continue;
    if(p.color){
      if(/(?:橘|橙|黄|三文鱼)色(?:的)?(?:刷头|包装|笔身|瓶盖|管身)/.test(r.text)&&!/指向|指着|点在|涂抹|试色|挤出|色块/.test(r.text))continue;
      // The foam tip, packaging and compliance line can name a color
      // unrelated to the swatch or formula that is actually demonstrated.
      const marked=r.text.split(/底部(?:小字|文字|保留|产品说明)|备案|合规说明/)[0]
        .replace(/(?:橘|橙|黄|三文鱼)色(?:的)?(?:海绵)?(?:刷头|棉头|笔头|包装|笔身|瓶盖|管身)/g,'');
      const swatches=[/橘|橙/,/黄(?!金)/,/粉色|粉调|三文鱼/,/米白|米色/].filter(pattern=>pattern.test(marked));
      const color=p.color==='三文鱼色'?'三文鱼':/橘|橙/.test(p.color)?'[橘橙]':'黄';
      const recheck=trial&&r.swatchHint===p.color&&swatches.length<=1&&
        !/橙色|橘色|黄色|多种|多色|色板|不同色/.test(marked);
      if(!recheck&&!new RegExp(color).test(marked)||swatches.length>1&&!new RegExp('(?:指向|指着|点在|涂抹|挤出).{0,5}'+color).test(marked))continue;
    }
    if(p.kind==='product'&&!/笔|遮瑕|包装|产品|瓶|管|化妆品/.test(r.text))continue;
    if(p.kind==='drops'&&p.areas.length&&!intersects(p.areas,r.areas)&&!/面部|脸部/.test(r.text))continue;
    const bounds=r.localOverlay==='comparison'?
      localText.comparisonBounds(asset.localNote,p.kind,g.length,min,max):{min,max};
    if(!bounds)continue;
    const low=times.length>=3?Math.max(bounds.min,frame(Math.max(...times))-g.length+1):bounds.min;
    const high=times.length>=3?Math.min(bounds.max,frame(Math.min(...times))):bounds.max;
    const anchored=adapt&&!fit&&p.wholeAction&&times.length===3&&end-min>g.length?
      micro.anchored({asset,...bounds,localOverlay:r.localOverlay},times,g.length,{...adapt,voiceover:!g.music}):null;
    if(low>high&&!fit&&!anchored)continue;
    const pos=low>high?min:Math.round((low+high)/2);
    const score=(p.direction?require('./ph-direction').score(p,r.text):0)+(r.localOverlay?-4:0)+(p.wholeAction?actionFit(p.kind,r.text):0)+(p.wholeAction&&p.kind==='product'&&pack?55:0)+(exact?44:22)+(intersects(p.areas,r.areas)?19:0)+(intersects(p.tools,r.tools)?12:0)+
      (intersects(p.preferred,r.areas)?5:0)+(times.length>=3?10:0)+g.length/(end-min)*19+
      (/展示|清晰|特写/.test(r.text)&&p.kind==='product'?6:0)+(asset.quality||70)*.03;
    const interval=sourceInterval({assetId:asset.id,asset,sourceStart:pos/30,sourceRange:{start:g.start/30,end:g.end/30}});
    const key=asset.id+'@'+pos;
    const candidate={asset,...bounds,key,interval,pos,score,localOverlay:r.localOverlay,provider:'adaptive',evidenceTimes:times.length>=3?times:undefined};
    if(anchored&&!seen.has(anchored.key)){
      seen.add(anchored.key);list.push({...anchored,score:score+6});
    }
    // Retain an already verified native crop. Offer a second, full-action
    // time fit if cropping would otherwise lose the entry or the reveal.
    if(end-min>=g.length&&low<=high&&!seen.has(key)){
      seen.add(key);list.push(candidate);
    }
    if(fit&&times.every(t=>t>=min/30&&t<(min+fit.frames)/30)&&!micro.held(adapt.holds||[],asset,fit,!g.music)){
      const atRisk=times.length===3&&fit.frames>fit.target&&
        (times[0]*30-pos<2||pos+g.length-times[2]*30<6);
      const full=micro.variant({...candidate,fit,score:score+(atRisk?6:-3)});
      if(!seen.has(full.key)){seen.add(full.key);list.push(full)}
    }
  }
  list.sort((a,b)=>b.score-a.score);
  const origins=new Set(),other=[];
  const first=list.filter(c=>{
    if(origins.has(c.interval.key)){other.push(c);return false}
    origins.add(c.interval.key);return true;
  });
  return p.direction?first.concat(other):first.concat(other).slice(0,28);
}
function captionTrack(matched,context){
  const report=context.timingReport,b=context.benchmark;
  const source=report?.benchmarkId===b.id&&b.sourceFingerprint&&report.sourceFingerprint===b.sourceFingerprint?
    report.units.flatMap(u=>u.subtitleCues||[]).filter(c=>c.confidence>=.9&&!c.staticOverlay&&!c.estimated&&c.text?.trim()&&!c.text.includes('�')):[];
  const cues=new Map(),manual=[];
  const normalized=t=>String(t).normalize('NFKC').replace(/[\s，。！？、]/g,'');
  const core=t=>normalized(t).replace(/[哇啊呀哦]+$/,'');
  for(const shot of matched){
    const scene=context.productionScenes[shot.index];
    const edited=scene?.manualScriptEdit||scene?.captionText?.trim();
    if(edited)manual.push({...shot.sourceRange,text:scene.captionText?.trim()||scene.text||shot.text});
    for(const c of shot.captionTiming?.cues||[]){
      if(c.estimated||!c.text?.trim()||c.text.includes('�'))continue;
      if(!edited&&context.phCaptionEvidence?.windows?.some(([a,b])=>a<c.end&&b>c.start)&&
         !source.some(x=>x.text===c.text&&x.start<=c.start+.01&&x.end>=c.end-.01))continue;
      const sample=source.find(x=>x.text===c.text&&x.start<=c.start+.01&&x.end>=c.end-.01);
      // A transcript can include the spoken interjection after the on-screen line.
      // Retain the edited wording; borrow the source timing only for the same line.
      const line=!edited&&core(c.text).length>=3&&source.find(x=>core(x.text)===core(c.text)&&
        Math.abs(x.start-c.start)<.15&&x.end>=c.end&&x.end-c.end<=.75);
      const v=sample||line&&{...line,text:c.text}||c;
      cues.set([v.start,v.end,v.text].join('|'),v);
    }
  }
  const aligned=new Set();
  for(const c of source){
    const edits=manual.filter(x=>!aligned.has(x)&&x.start<c.end&&x.end>c.start);
    if(edits.length){
      // Splitting a cue in the editor can put the last word one frame past
      // the OCR edge. Recover only an exact, contiguous match to that source.
      const next=manual[manual.indexOf(edits.at(-1))+1];
      if(next&&Math.abs(frame(next.start)-frame(c.end))<=1&&
        normalized([...edits,next].map(x=>x.text).join(''))===normalized(c.text))edits.push(next);
      const text=edits.map(x=>x.text).join('');
      if(normalized(text)!==normalized(c.text)||edits.some((x,i)=>i&&frame(x.start)!==frame(edits[i-1].end)))continue;
      if([...cues.values()].some(x=>x.start<c.end&&x.end>c.start&&
        (x.start<c.start-.01||x.end>c.end+.01||!normalized(text).includes(normalized(x.text)))))continue;
      for(const [key,x] of cues)if(x.start<c.end&&x.end>c.start)cues.delete(key);
      cues.set([c.start,c.end,text].join('|'),{...c,text});
      for(const e of edits)aligned.add(e);
      continue;
    }
    if(![...cues.values()].some(x=>x.start<c.end&&x.end>c.start))cues.set([c.start,c.end,c.text].join('|'),c);
  }
  const ordered=require('./ph-caption-recheck').alignTrack([...cues.values()].sort((a,b)=>a.start-b.start||b.end-a.end),context.phCaptionEvidence?.edges,context.phCaptionEvidence?.leads,context.phCaptionEvidence?.tails);
  return (start,end)=>{
    const list=[];
    for(const c of ordered){
      if(frame(c.start)>=end||frame(c.end)<=start)continue;
      // OCR is sampled independently of the edit. A one- or two-frame
      // overhang from a neighbouring sentence must not flash on this shot.
      const overlap=Math.min(end,frame(c.end))-Math.max(start,frame(c.start));
      if(overlap<=2&&(frame(c.start)<start||frame(c.end)>end))continue;
      const prev=list.at(-1);
      if(prev&&prev.end>c.start){
        if(prev.text===c.text&&prev.end>=c.end)continue;
        if(prev.end-c.start>.12)return [];
        prev.end=c.start;
      }
      list.push({...c,sampleStart:c.sampleStart??c.start,sampleEnd:c.sampleEnd??c.end});
    }
    if(!list.length||list[0].start-start/30>.35||end/30-list.at(-1).end>.35||list.some((x,i)=>i&&x.start-list[i-1].end>.35))return [];
    return list;
  };
}
function windows(matched,context,predictions=new Map(),locks=[],allowMicro=false){
  const scenes=context.productionScenes, cuts=cutFrames(context.benchmark.cutTimes,context.benchmark.duration);
  const original=groupsFor(matched,context), index=indexAssets(context,allowMicro&&!!context.story&&['all','local-ph'].includes(context.materialScope)),track=captionTrack(matched,context);
  const boundaries=require('./caption-boundaries');
  const checkLine=boundaries.guard(context),dialogue=boundaries.lines(context);
  const byTime=new Map(),rows=[];
  const protectedRanges=[...context.originalLocks||[],...locks.map(x=>({...x.sourceRange,retainOriginal:true}))];
  const snap=x=>besideCut(cuts,x)?[...cuts].sort((a,b)=>Math.abs(a-x)-Math.abs(b-x))[0]:x;
  const units=matched.map(shot=>{
    const scene=scenes[shot.index],range=shot.sourceRange;
    const manual=scene.contentJoinSource==='manual';
    const lock=shot.locked||lockedSource(shot,protectedRanges)||(!context.frameworkMode&&/我(?:本人)?(?:今年|今天|现在|已经|都|快|才|刚满|马上就){0,3}[0-9一二三四五六七八九十百零两]{1,4}(?:周|多)?岁/.test(shot.text.normalize('NFKC').replace(/[，、\s]/g,'')))||/^字幕\s*[a-z]+$/i.test(shot.text);
    const p=intent(scene,predictions.get(scene.id));
    return {start:frame(range.start),end:frame(range.end),manual,lock,scene,shot,p};
  });
  // A missed ASR sentence can leave a complete product shot without a
  // storyboard unit. Only fill holes backed by the local two-sided OCR proof.
  for(const c of context.phCaptionEvidence?.restored||[]){
    const start=frame(c.start),end=frame(c.end);
    if(units.some(u=>u.end>start&&u.start<end)||protectedRanges.some(l=>frame(l.start)<end&&frame(l.end)>start))continue;
    const source=context.story?.find(s=>s.start===start&&s.end===end&&s.type==='product'&&!s.join&&!s.deferred);
    if(!source)continue;
    const scene={id:'ocr-'+start,start:c.start,end:c.end,stage:'product',text:c.text,visualDescription:source.reason};
    const shot={...scene,sourceRange:{start:c.start,end:c.end},captionTiming:{cues:[c]}};
    units.push({start,end,manual:false,lock:false,scene,shot,p:intent(scene)});
    units.sort((a,b)=>a.start-b.start);
  }
  for(let i=0;i<units.length;){
    let j=i+1;
    while(j<units.length&&units[j].manual&&units[j].scene.contentJoin)j++;
    if(units.slice(i,j).some(u=>u.lock))for(let k=i;k<j;k++)units[k].lock=true;
    i=j;
  }
  for(const [i,u] of units.entries()){
    const prev=units[i-1];
    if(!context.frameworkMode&&prev?.lock&&prev.end===u.start&&/岁/.test(prev.shot.text)&&/^我(的|本人)/.test(u.shot.text)&&!cuts?.has(u.start))u.lock=true;
    if(!prev||prev.end!==u.start||prev.lock||u.lock||u.manual||prev.manual)continue;
    const edge=snap(u.start);
    if(edge>prev.start&&edge<u.end)prev.end=u.start=edge;
  }
  // A group id belongs to the original action, never to the number of new cuts.
  const base=[];
  for(const u of units){
    const prev=base.at(-1),same=prev&&u.p.kind===prev.intent.kind&&u.p.level===prev.intent.level&&
      JSON.stringify([u.p.areas,u.p.tools,u.p.checks,u.p.color])===JSON.stringify([prev.intent.areas,prev.intent.tools,prev.intent.checks,prev.intent.color]);
    const together=prev&&prev.end===u.start&&u.scene.contentJoin===true&&u.manual;
    const freeJoin=same&&u.p.level==='free'&&u.end-prev.start<=120&&!cuts?.has(u.start);
    if(prev&&!prev.locked&&!u.lock&&prev.end===u.start&&same&&(u.scene.contentJoin===true||!u.manual&&(freeJoin||u.shot.text===prev.units.at(-1).shot.text))){
      prev.end=u.end;prev.units.push(u);
    }else base.push({start:u.start,end:u.end,locked:u.lock,units:[u],intent:u.p,action:together?prev.action:u.start});
  }
  const median=matched.map(s=>frame(s.sourceRange.end)-frame(s.sourceRange.start)).sort((a,b)=>a-b)[Math.floor(matched.length/2)]||54;
  function add(b,start,end,variant,legacy){
    const key=start+':'+end;
    if(byTime.has(key)){
      const row=byTime.get(key);
      if(legacy?.choices[0]?.asset.creatorAudio){
        Object.assign(row,{shots:legacy.shots,choices:legacy.choices,script:legacy.script,intent:undefined,legacy:null,reason:undefined});
      }else if(legacy&&!row.choices[0]?.asset.creatorAudio)row.legacy=legacy;
      return;
    }
    if(end-start<15||b.locked||protectedRanges.some(r=>frame(r.start)<end&&frame(r.end)>start))return;
    const units=b.units.filter(u=>u.end>start&&u.start<end);
    if(!units.length)return;
    const first=units[0].shot;
    let captions=track(start,end),headRepair;
    if(!legacy?.choices[0]?.asset.creatorAudio){
      const problem=checkLine({start,end},captions);
      if(problem){
        if(problem.issueFrame!==start||!context.story?.some(s=>s.start===start&&!s.deferred&&
          (['product','demo','compare','result','pain'].includes(s.type)||context.frameworkMode&&['hook','cta'].includes(s.type)))||
          units.some(u=>u.manual||u.scene?.manualScriptEdit||u.scene?.captionText?.trim()))return;
        const pair=boundaries.overhang(dialogue,start);
        if(!pair?.b)return;
        const to=pair.a.end;
        const clean=captions.filter(c=>!(frame(c.start)<start&&frame(c.end)===to&&c.text===pair.a.text));
        const display=clean.map(c=>({...c,start:frame(c.start),end:frame(c.end)}));
        if(checkLine({start,end},clean,display))return;
        captions=clean;
        headRepair={side:'head',from:start,to,frames:to-start};
      }
    }
    const {candidates,...head}=first;
    const text=b.captionScript||[...new Set(units.map(u=>u.shot.text))].join(' ');
    const shot={...head,id:'adaptive-'+key,sourceRange:{start:start/30,end:end/30},duration:(end-start)/30,joinsPrevious:false,text,
      captionTiming:{cues:captions},originalShotIds:units.map(u=>u.shot.id),matchingLevel:b.intent.level};
    const script=b.captionScript?[{text,stage:first.stage,visual:b.intent.goal}]:units.map(({shot,p})=>({text:shot.text,stage:shot.stage,visual:p.goal}));
    const g={start,end,length:end-start,action:b.action,shots:[shot],script,intent:b.intent,brief:text+' · '+b.intent.goal,choices:[],approved:[],needs:b.intent.checks,
      variant,legacy,adaptive:true};
    if(headRepair)g.captionRepairs=[headRepair];
    if(!captions.length){
      g.reason='缺少准确的原句字幕时间';
      // Keep visual leads for the catalogue, never feed these to the scheduler.
      if(context.sourceCatalog)g.visualChoices=rankRanges(g,index);
    }else g.choices=rankRanges(g,index,allowMicro&&context.story&&
      {scope:context.materialScope,holds:context.reviewHolds});
    if(legacy?.choices[0]?.asset.creatorAudio){g.shots=legacy.shots;g.choices=legacy.choices;g.script=legacy.script;g.intent=undefined;g.legacy=null;g.reason=undefined}
    byTime.set(key,g);rows.push(g);
  }
  if(context.story){
    const physical=new Set(context.story.flatMap(s=>[s.start,s.end]));
    const storyWindows=require('./story-windows');
    const standard=storyWindows.ranges(context.story,units,protectedRanges,index,dialogue);
    const studio=require('./ph10-mode').isStudio(context);
    const independent=studio?require('./ph-direction').independentRanges(context.story,units,protectedRanges,index,track):[];
    let rowsForStory=studio?
      require('./ph-direction').alternatives([...standard,...independent],context,units,protectedRanges,track):[...standard];
    if(context.frameworkMode){
      // Retain eligible single-action trims, but never join unrelated source
      // blocks or let a positional label remove the opening or final block.
      const allowed=require('./source-ranges').allowed;
      rowsForStory=rowsForStory.filter(w=>allowed(context,w));
      const used=new Set(rowsForStory.map(w=>w.start+':'+w.end));
      for(const row of storyWindows.frameworkRanges(context,units)){
        if(!used.has(row.start+':'+row.end)&&!context.phSpokenEdges?.has(row.start))rowsForStory.push(row);
      }
    }
    const repair=require('./caption-repair').repairer(context,units,protectedRanges);
    for(const w of rowsForStory.flatMap(proposed=>{
      const fixed=repair(proposed);
      // A clean, full incoming take can also stand alone when the original
      // preceding shot cannot be extended. Never leave its old first frames.
      return fixed.coverBefore?[fixed,proposed]:[fixed];
    })){
      const {start,end,body,product,action,variant,storyIds,intent:p}=w;
      add({action,intent:p,units:body,captionScript:w.captionScript},start,end,variant);
      const row=byTime.get(start+':'+end);
      if(!row)continue;
      row.safeEdges=[start,end].filter(t=>!physical.has(t)||w.captionRepairs?.some(r=>r.to===t));
      if(w.captionRepairs){
        row.captionRepairs=[...row.captionRepairs||[],...w.captionRepairs];
        if(w.coverBefore)row.coverBefore=true;
      }
      row.priority=product?3:['texture','shade','twist','pain'].includes(p.kind)?2:1;
      row.script=row.script.map(x=>({...x,visual:p.goal}));
      row.storyIds=storyIds;
      if(w.pairNext)row.pairNext=w.pairNext;
      if(w.pairPrev)row.pairPrev=w.pairPrev;
      row.choices=row.choices.filter(c=>!c.asset.creatorAudio&&!(p.productOnly&&/脸|眼下|嘴唇/.test(c.asset.name)));
      // Never append the old broad text search unfiltered. Only exact, independently
      // evidenced options compatible with the current semantic shortlist can carry over.
      const exact=original.find(g=>g.start===start&&g.end===end&&!g.locked);
      if(exact&&!row.captionRepairs&&!p.direction&&p.kind!=='product'&&!p.color&&!p.checks.length){
        const choices=exact.choices.filter(c=>row.choices.some(x=>x.key===c.key));
        if(choices.length)row.legacy={...exact,choices};
      }
    }
    // Spoken appearances stay isolated from ordinary B-roll. Retain the
    // original unless the complete linked appearance can switch as one unit.
    const spoken=s=>String(s||'').normalize('NFKC').replace(/[\p{P}\p{Z}\s]/gu,'').toLowerCase();
    for(const g of original){
      if(g.locked||g.shots.length!==1||!g.choices[0]?.asset.creatorAudio)continue;
      const {start,end}=g,shot=g.shots[0];
      if(!physical.has(start)||!physical.has(end)||end-start<15||
        protectedRanges.some(r=>frame(r.start)<end&&frame(r.end)>start)||
        units.some(u=>u.lock&&u.start<end&&u.end>start))continue;
      const story=context.story.filter(s=>s.start<end&&s.end>start);
      if(!story.length||story[0].join||context.story.some(s=>s.start===end&&s.join)||
         story.some(s=>s.type!=='creator'||s.deferred))continue;
      const choices=g.choices.filter(c=>c.pos===0&&creatorFits(shot,c.asset)&&
        spoken(shot.text)===spoken(c.asset.transcript)&&c.asset.speech?.length);
      if(!choices.length)continue;
      rows.push({...g,choices,variant:'full',action:start,adaptive:true,storyIds:story.map(s=>s.id),safeEdges:[]});
    }
    for(const r of context.allowedRanges||[]){
      if(r.kind!=='music')continue;
      const {start,end}=r,length=end-start;
      const goal=r.brief||'同人完整展示使用全过程';
      const p=intent({text:'',visualDescription:goal});
      Object.assign(p,{wholeAction:true,goal,level:'strict',kind:/涂|拍开|抹|上妆|推开/.test(goal)?'apply':'product'});
      const shot={id:'music-'+r.id,sourceRange:{start:start/30,end:end/30},text:'',visualDescription:goal,
        visualIntent:goal,stage:p.kind==='apply'?'usage':'product',duration:length/30,captionTiming:{cues:[]}};
      const g={music:true,adaptive:true,start,end,length,action:start,shots:[shot],script:[{text:'',visual:goal,stage:shot.stage}],
        intent:p,brief:'纯 BGM · '+goal,variant:'full',approved:[],safeEdges:[],needs:p.checks};
      g.choices=rankRanges(g,index,allowMicro&&{scope:context.materialScope,holds:context.reviewHolds});
      rows.push(g);
    }
    const eligible=rows.filter(g=>require('./source-ranges').allowed(context,g));
    return eligible.filter(g=>!g.coverBefore||eligible.some(p=>p.end===g.start&&p.choices.length))
      .sort((a,b)=>a.start-b.start||b.end-a.end);
  }
  for(const b of base){
    if(b.locked)continue;
    const {start,end}=b,len=end-start;
    if(!besideCut(cuts,start)&&!besideCut(cuts,end))add(b,start,end,'full');
    if(b.intent.level==='strict'||len<36||b.units.some((u,i)=>i&&u.manual))continue;
    const boundaries=b.units.slice(1).filter(u=>!u.manual).map(u=>u.start).filter(t=>t-start>=15&&end-t>=15);
    const lengths=index.filter(r=>r.tags.includes(b.intent.kind)&&r.end-r.min>=15&&r.end-r.min<=len-15).map(r=>r.end-r.min);
    const center=start+Math.round(len/2);
    const edges=[...boundaries,...lengths.map(n=>start+n),center].filter(x=>!besideCut(cuts,x)).sort((a,b)=>Math.abs(a-center)-Math.abs(b-center));
    const split=boundaries[0]||edges[0];
    if(!split||len<median*1.32&&!lengths.length)continue;
    if(!besideCut(cuts,split)){
      if(!besideCut(cuts,start))add(b,start,split,'split');
      if(!besideCut(cuts,end))add(b,split,end,'split');
    }
  }
  for(const g of original){
    if(g.locked||!g.choices.length||g.shots.some(s=>units[s.index]?.lock))continue;
    const b=base.find(b=>!b.locked&&b.start<=g.start&&b.end>=g.end);
    if(b&&!b.intent.color)add(b,g.start,g.end,'anchor',g);
    else{
      const parts=g.shots.map(s=>units[s.index]);
      // Preserve verified contiguous actions, never inherit mixed demonstration checks.
      if(parts.some(u=>u.p.checks.length||u.lock)||parts.some(u=>u.p.kind==='drops'))continue;
      const action=base.find(x=>x.units.includes(parts[0]))?.action??g.start;
      const holder={units:parts,action,intent:parts[0].p};
      add(holder,g.start,g.end,'prior',g);
      const row=byTime.get(g.start+':'+g.end);
      if(row?.variant==='prior'&&!row.choices[0]?.asset.creatorAudio)row.choices=[];
    }
  }
  return rows.sort((a,b)=>a.start-b.start||b.end-a.end);
}
module.exports={windows,rankRanges,indexAssets,captionTrack};
