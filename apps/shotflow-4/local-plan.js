'use strict';
const {createHash}=require('node:crypto');
const takes=require('./whole-takes');
const stars=require('./star-recommendations');
const creators=require('./creator-narration');
const stock=require('./visual-stock');
const {estimateParts}=require('./framework-repeat');
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const F=t=>Math.round(t*30);
const length=r=>r.end-r.start;
const labels={hook:'开头',pain:'痛点',product:'产品展示',demo:'使用演示',proof:'功能测试',result:'妆效展示',compare:'前后对比',cta:'转化',star:'明星推荐',kol:'KOL / KOC',oneTake:'一镜到底',speaker:'独立口播',music:'配乐画面',unknown:'待标类型'};
const whole=k=>['star','kol','oneTake','speaker'].includes(k);
const rules={
  compare:/前后|对比|左右脸|半边脸|compare/i,proof:/防水|水冲|喷雾|水流|防汗|持妆|测试|实验|proof/i,
  demo:/点涂|涂抹|上妆|拍开|推开|拍打|涂开|晕染|拍匀|抹开|上脸|使用|试色|usage|apply|demo/i,
  product:/包装|打开|刷头|取出|拿出|旋转|产品|管身|开箱|展示.{0,5}[笔瓶盒]|product/i,
  pain:/痛点|泪沟|黑眼圈|痘印|卡粉|瑕疵|pain/i,result:/妆效|效果|完妆|遮盖|遮住|result|effect/i,
  hook:/开场|开头|反差|钩子|hook/i,cta:/促单|下单|转化|购买|抢购|结尾|cta/i,music:/配乐|bgm/i
};
const details=[/眼下|眼周|眼部|黑眼圈|泪沟/,/鼻翼|鼻子/,/面颊|脸颊|脸上|全脸/,/手背|手臂|小臂/,/痘印|痘痘/,/嘴角|嘴唇|唇周/,
  /拿出|取出|抽出/,/打开|开箱|开盖/,/旋转|拧开|出料/,/点涂|点在|点按/,/涂抹|涂在|试色/,/推开|晕染|抹开/,/拍开|拍打|拍匀/,/对比|左右脸|前后/,/防水|水冲|喷雾/,/刷头|海绵头/,/包装|盒子/];
const hits=(text,rs)=>Object.keys(rs).filter(k=>rs[k].test(text));
const infer=t=>/一镜到底|oneTake/i.test(t)?'oneTake':/明星推荐|明星口播|明星分享|^明星(?!同款|产品|单品|都|也|们|喜欢|常用)/.test(t)?'star':
  /KOL|KOC|达人测评|达人分享/i.test(t)?'kol':/独立口播/.test(t)?'speaker':hits(t,rules)[0];
function catalog(ctx,src,edits={}){
  for(const b of src.blocks){
    const scenes=ctx.sourceScenes.filter(s=>F(s.start)<b.end&&F(s.end)>b.start);
    const visual=scenes.map(s=>s.visualDescription||s.visualIntent||'').join(' ');
    const edit=edits[b.id]||{};
    if(edit.type&&!Object.hasOwn(labels,edit.type)||edit.audio&&!['original','material','auto'].includes(edit.audio))throw Error('无效的分段设置');
    const stage=scenes.map(s=>s.stage==='usage'?'demo':s.stage).find(k=>Object.hasOwn(labels,k)&&k!=='unknown');
    const script=b.text||scenes.map(s=>s.text||'').join(' ');
    const music=b.kind==='music'||scenes.length>0&&scenes.every(s=>s.silent);
    const kind=b.recommendation?'star':b.narration?'kol':edit.type||b.creatorKind||(!b.kind||['creator','unknown','music'].includes(b.kind)?
      infer(visual)||infer(script)||stage||(music?'music':'unknown'):b.kind);
    if(!b.text&&!music)b.text=script.slice(0,280);
    b.kind=kind;b.label=labels[kind]||labels.unknown;
    if(b.narration){
      b.label='达人推荐';
      for(const slot of b.inserts)slot.label=labels[slot.kind];
    }
    b.creatorKind=whole(kind)?kind:undefined;
    b.mode=whole(kind)?'whole':'visual';
    if(kind==='star')b.recommendation||='complete';
    b.audio=b.recommendation?'material':edit.audio||'auto';
    b.audioSource=b.audio==='auto'?whole(kind)?'material':'original':b.audio;
    b.pending=!b.locked&&b.recommendation==='uncertain';
    b.status=b.locked?'已锁定':b.pending?'整段保留':'待匹配';
    b.brief=visual.trim().slice(0,220)||b.brief;
    if(!b.locked&&!b.pending)delete b.reason;
  }
  src.rows=src.blocks.filter(b=>!b.locked&&!b.pending);src.held=src.blocks.filter(b=>b.locked||b.pending);
  src.pending=0; // No automatic model work is queued for a held recommendation.
  src.pendingFrames=src.held.filter(b=>b.pending).reduce((n,b)=>n+length(b),0);
  src.baseFrames=src.total-src.lockedFrames-src.pendingFrames;
  // Selection survives a category/audio edit. Both still invalidate the plan hash.
  return src;
}
function index(assets){
  const entries=[];
  for(const a of assets){
    if(a.enabled===false||a.offline||!(a.duration>0))continue;
    const head=[a.group,a.name,...(a.tags||[]),...(a.manualTags||[])].join(' ');
    const labeled=whole(infer(head))?infer(head):undefined;
    const kind=takes.kind(a)||labeled;
    const lo=kind?0:Math.max(0,F(a.usableStart||0)),hi=F(Math.min(a.duration,kind?a.duration:a.usableEnd??a.duration));
    function add(s,visualOnly=false){
      const start=Math.max(lo,F(s.start)),end=Math.min(hi,F(s.end));
      if(!(end>start)||s.enabled===false)return;
      const text=[s.action,s.description||(visualOnly?'':a.description),s.stage,...(s.actions||[]).map(x=>x.action||x.description)].join(' ');
      const type=visualOnly?undefined:kind;
      const categories=type?[type]:hits(visualOnly?text:text+' '+head,rules);
      const origin=a.source?.file||a.source?.name||a.path;
      entries.push({a,kind:type,visualOnly,start,end,text,segment:s,categories,origin,offset:F(a.source?.start||0),parts:hits(text,details),overlay:!!(s.overlay||s.hasSubtitles||a.overlay)});
    }
    const slices=!kind&&a.segments?.length?a.segments:[{start:lo/30,end:hi/30}];
    for(const s of slices)add(s);
    // A rejected speech excerpt can still contain an independently tagged,
    // clean demonstration. Never carry its voice or whole-file labels over.
    if(['kol','star','speaker','oneTake'].includes(kind)&&!a.duplicate&&!a.hasSubtitles&&!a.overlay&&!a.reviewHold){
      for(const s of a.segments||[]){
        if(s.complete===true&&s.speaking===false&&s.overlay===false&&!s.hasSubtitles&&!s.staticOverlay&&
          !s.visualConflict&&s.start>=(a.usableStart||0)&&F(s.end)<=F(a.usableEnd??a.duration)&&
          (!a.speech?.some(t=>t.start<s.end&&t.end>s.start)||kind==='kol'&&!creators.complete(a)))add(s,true);
      }
    }
  }
  return entries;
}
// All intervals use 30 fps. Round display frames once at the final boundary,
// not once per input second. Material audio is never time-stretched.
function fit(n,m,audio,hasAudio){
  if(audio==='material')return {used:m,frames:m,speed:1,tempo:1,reason:hasAudio?'':'素材静音，可改用对标原声'};
  const used=Math.min(m,Math.floor(n*1.25));
  const frames=Math.min(n,Math.floor(used/.8+1e-7));
  const short=n-frames;
  const reason=short>Math.min(15,Math.floor(n*.10))?'时长不足，可改选其他素材':'';
  return {used,frames,speed:Math.max(.8,Math.min(1.25,used/frames)),tempo:n/frames,reason};
}
function match(b,entries){
  const parts=hits(b.brief+' '+b.text,details);
  const choices=[];
  for(const x of entries){
    const same=x.categories.includes(b.kind);
    if((whole(b.kind)||x.kind)&&!same)continue;
    if(b.recommendation&&(!stars.complete(x.a)||!x.a.hasAudio||b.duplicateAssets?.includes(x.a.id)||
      stars.similarity(b.text,x.a.transcript)>=.72))continue;
    if(x.visualOnly&&(b.audioSource!=='original'||whole(b.kind)))continue;
    if((b.narration||b.kind==='kol'&&b.mode==='whole'&&b.audioSource==='material')&&
      (b.narration==='uncertain'||!x.a.hasAudio||!creators.complete(x.a)||
      b.duplicateAssets?.includes(x.a.id)||creators.duplicate(b.text,x.a)))continue;
    if(b.parentId&&!creators.fitsInsert(b,x))continue;
    const shared=parts.filter(k=>x.parts.includes(k));
    const action=shared.some(k=>+k>=6);
    if(!same&&!action&&!b.parentId)continue;
    const area=shared.some(k=>+k<6);
    const mismatch=!area&&parts.some(k=>+k<6)&&x.parts.some(k=>+k<6);
    const n=length(b),m=length(x),f=fit(n,m,b.audioSource,x.a.hasAudio);
    // An insert must cover its exact window without trimming an action
    // or compressing any part of the host's sentence.
    if((b.parentId||x.visualOnly)&&(m!==f.used||f.frames!==n||f.tempo!==1))continue;
    const near=Math.min(n,m)/Math.max(n,m);
    const fresh=stock.difference(x,x.start,f.used,n);
    const repeated=fresh<n*.2;
    const risk=x.unreadable?'画面索引不可用':repeated?'与对标画面重复':x.mask&&mismatch?'部位不符':
      x.mask&&(x.segment.complete===false||x.segment.visualConflict)?'动作或画面待确认':'';
    // Segment actions carry more weight than tags on the entire file.
    const specific=b.kind==='product'?/^(?:手持产品|产品展示|包装展示|刷头展示|[取拿抽]出|从.{0,7}取出)/:
      b.kind==='compare'?/对比|前后|半脸/:b.kind==='result'?/妆效|完妆|效果展示/:null;
    const exact=specific?.test(x.segment.action||x.text.trim().slice(0,14));
    const rank=(exact?72:0)+(action?65:0)+(area?35:mismatch?-48:0)+(same?42:0)+near*50+(x.kind?98-65*Math.abs(Math.log(m/n)):0)+(x.overlay&&b.audioSource==='original'?-32:0)+
      (f.frames<n&&b.audioSource==='original'?-200:0)+(f.reason||risk?-500:0)+(x.a.reviewHold?-10:0)
      +(x.mask&&x.overlay&&b.audioSource==='original'?-110:0)
      +(x.kind?380:180)*(fresh/n-1)+(x.mask&&x.a.silent&&!x.overlay?6:0);
    choices.push({...f,x,rank,fresh,risk,audio:b.audioSource,explain:[risk,action&&'动作相符',area&&'部位相符',same&&'同类',mismatch&&!risk&&'部位需核对',x.overlay&&'素材带字',x.a.reviewHold&&'历史提示'].filter(Boolean).join(' · ')});
  }
  return choices.sort((a,b)=>b.rank-a.rank);
}
function menu(b,choices){
  return {id:b.id,start:b.start/30,end:b.end/30,brief:b.brief,label:b.label,kind:b.kind,audio:b.audio,audioSource:b.audioSource,
    ...(b.recommendation?{recommendation:b.recommendation,reason:b.reason}:{}),
    ...(b.narration?{narration:b.narration,quote:b.text,reason:b.reason,treatment:b.treatment}:{}),
    ...(b.parentId?{parentId:b.parentId,reason:b.reason}:{}),
    choices:choices.map(({x,speed,tempo,reason,frames,used,explain,risk,fresh})=>({id:x.a.id,name:x.a.name,path:x.a.path,hasAudio:x.a.hasAudio,
      visualId:x.visualId,copies:x.copies,fresh,risk,unreadable:x.unreadable,automatic:!reason&&!risk,
      start:x.start/30,end:(x.start+used)/30,min:x.start/30,max:(x.end-used)/30,speed,tempo,reason,explain,seconds:frames/30,
      description:x.text.trim().slice(0,110)}))};
}
function part(b,c,pos=c.x.start){
  const {x}=c,originStart=x.offset+pos;
  return {id:b.id,start:b.start,end:b.end,assetId:x.a.id,file:x.a.path,name:x.a.name,pos,used:c.used,frames:c.frames,
    ...(b.parentId?{parentId:b.parentId,captions:b.captions}:{}),...(b.narration?{narration:b.narration}:{}),
    speed:c.speed,tempo:c.tempo,audio:c.audio,overlay:x.overlay,kind:b.kind,rank:c.rank,origin:x.origin,originStart,
    reason:c.explain||'画面匹配',visualId:x.visualId,fresh:stock.difference(x,pos,c.used,length(b)),
    c:{interval:{key:x.origin,start:originStart/30,end:(originStart+c.used)/30},asset:{creatorAudio:!!x.kind}}};
}
function conflict(a,b){
  return a.visualId&&a.visualId===b.visualId||a.origin===b.origin&&a.originStart<b.originStart+b.used&&b.originStart<a.originStart+a.used;
}
function compose(ctx,body,budget,prior,excluded,entries,promoted){
  const groups=[],editMenu=[],pins=body.variants[0].plan.filter(p=>p.pickMode==='pin'),alternatives=[];
  const selected=new Set(ctx.allowedRanges.map(b=>b.id));
  const pinFor=b=>pins.find(p=>F(p.sourceRange.start)===b.start&&F(p.sourceRange.end)===b.end);
  function offer(b,valid){
    const pin=pinFor(b);
    if(pin){
      const pos=F(pin.sourceStart);
      const chosen=valid.find(c=>c.x.a.id===pin.assetId&&pos>=c.x.start&&pos+c.used<=c.x.end);
      if(!chosen)throw Error('第 '+(b.start/30).toFixed(1)+' 秒指定素材不可用，请检查声音和时长或改回自动');
      groups.push({b,pin:true,pool:[{...part(b,chosen,pos),reason:'用户指定',pinned:true}]});
    }else if(valid.length){
      const pool=new Map();
      for(const c of valid){
        const p=part(b,c),id=p.visualId||[p.origin,p.pos].join('#');
        if(!pool.has(id))pool.set(id,p);
      }
      groups.push({b,pool:[...pool.values()]});
    }
  }
  function usable(b,candidates){
    const pinned=pinFor(b);
    const valid=candidates.filter(c=>!c.reason&&!c.x.unreadable&&(!c.risk||pinned));
    if(!pinned&&b.audioSource==='original'&&valid.some(c=>!c.x.overlay&&c.tempo===1)){
      for(const c of valid)if(c.x.overlay)c.risk='优先无字画面';
      return valid.filter(c=>!c.x.overlay);
    }
    return valid;
  }
  // A fallback may only swap the entire narration and soundtrack.
  function narration(b){
    const parentPin=pinFor(b),childPin=b.inserts.some(pinFor);
    if(parentPin&&childPin||parentPin&&b.audio==='original'||childPin&&b.audio==='material')
      throw Error('请在达人整段替换和保留口播换画面中选择一种');
    const parent={...b,audioSource:'material'};
    const candidates=match(parent,entries),whole=usable(parent,candidates);
    const slots=b.inserts.map(slot=>{
      const options=match(slot,entries),choices=usable(slot,options);
      slot.count=slot.available=choices.length;
      slot.reason=slot.count?'':'没有符合动作和时长的画面，保留原画';
      return {slot,choices,options};
    });
    const visual=slots.filter(r=>r.choices.length);
    const useInserts=!parentPin&&b.audio!=='material'&&!promoted.has(b.id)&&(childPin||visual.length>0||b.audio==='original');
    const useWhole=!useInserts&&whole.length>0;
    const enabled=selected.has(b.id);
    b.treatment=!enabled?'keep':useInserts&&visual.length?'inserts':useWhole?'whole':'keep';
    b.audioSource=b.treatment==='whole'?'material':'original';
    b.available=b.count=useInserts?visual.reduce((n,r)=>n+r.choices.length,0):whole.length;
    b.matchedFrames=useInserts?visual.reduce((n,r)=>n+length(r.slot),0):useWhole?length(b):0;
    if(enabled&&!parentPin&&!childPin&&b.audio==='auto'&&whole.length&&visual.length)
      alternatives.push({id:b.id,gain:length(b)-visual.reduce((n,r)=>n+length(r.slot),0)});
    b.reason=promoted.has(b.id)?'局部换画未达标，改用完整达人推荐':b.narration==='uncertain'?'达人口播边界待确认，保留原声':
      !b.count?'没有合适的替换素材，保留原段':'';
    b.status=!enabled?'未勾选':b.treatment==='inserts'?'保留完整口播 · 可换 '+visual.length+' 处画面':
      useWhole?'整段替换':'整段保留';
    editMenu.push(menu({...parent,treatment:b.treatment,reason:b.reason},b.audio==='original'?[]:candidates));
    for(const {slot,options} of slots)editMenu.push(menu(slot,options));
    if(!enabled)return;
    if(useInserts){
      for(const {slot,choices} of slots)offer(slot,choices);
    }else offer(parent,whole);
  }
  for(const b of ctx.sourceCatalog.rows){
    if(b.narration){narration(b);continue}
    const options=match(b,entries);
    b.count=options.length;
    const valid=usable(b,options);
    b.available=valid.length;
    if(b.recommendation&&!valid.length)b.reason='缺少不重复的完整明星推荐，保留原段';
    b.status=!selected.has(b.id)?'未勾选':valid.length?'可用 '+valid.length+' 段':b.reason||options[0]?.reason||'暂无匹配';
    editMenu.push(menu(b,options));
    if(!selected.has(b.id))continue;
    offer(b,valid);
  }
  if(groups.filter(g=>g.pin).length!==pins.length)throw Error('指定镜头已锁定或分段有变化，请重新选择');
  const plans=[],existing=[...prior],seen=new Set(),uses=new Map();
  const identity=r=>r.visualId||r.origin;
  const key=p=>hash(p.map(r=>[r.id,identity(r),r.visualId?0:r.originStart,r.audio]));
  const register=p=>{seen.add(key(p));for(const r of p)uses.set(identity(r),(uses.get(identity(r))||0)+1)};
  prior.forEach(register);
  excluded.forEach(p=>seen.add(key(p)));
  const requested=body.requestedOutputCount;
  const total=ctx.sourceCatalog.total;
  // Keep scarce clips available for the slots that depend on them. A
  // flexible slot should not use up both options for a later two-way choice.
  const scarce=new Map();
  if(requested>1){
    for(const g of groups){
      if(g.pin)continue;
      const clean=g.pool.filter(p=>p.tempo===1&&p.fresh>=.9*length(p));
      if(clean.length&&clean.length<=requested)for(const p of clean){
        const k=identity(p);
        if(!scarce.has(k)||scarce.get(k).length>clean.length)scarce.set(k,{id:p.id,length:clean.length});
      }
    }
  }
  const reserveForOther=p=>{
    const s=scarce.get(identity(p));
    if(!s||s.id===p.id)return 0;
    // If this one shared shot alone would fail a pair, preserve the
    // scarce alternative even against a stronger nominal category score.
    return length(p)>total-budget.pairLo?300:100;
  };
  // Similar product shots often share parts of the image. Reserve more
  // coverage than the theoretical minimum, without changing either limit.
  const goal=Math.min(total,Math.ceil(Math.max(budget.lo,requested>1?budget.pairLo*.85:0)*1.6));
  const gap=groups.filter(g=>g.pin).map(g=>g.pool[0]);
  if(gap.some((p,i)=>gap.slice(0,i).some(q=>conflict(p,q))))throw Error('两处指定镜头使用了同一画面，请修改选择');
  // Deterministic variations. Prefer a complete cover, then sound, match and
  // closeness. Reserve near misses for the end of the queue.
  let seed=1919;
  const rnd=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  for(let i=existing.length;i<requested;i++){
    let best;
    function consider(rows,changed){
      rows.sort((a,b)=>a.start-b.start);
      if(!changed||seen.has(key(rows)))return;
      const fresh=rows.reduce((n,r)=>n+(r.fresh??length(r)),0);
      const pair=existing.reduce((min,other)=>Math.min(min,estimateParts(rows,other).frames),total);
      if(!pair)return;
      const miss=Math.max(0,budget.lo-fresh)+Math.max(0,budget.pairLo-pair);
      const reserve=Math.min(1,fresh/Math.max(1,goal))*100+Math.min(1,pair/Math.max(1,budget.pairLo*1.85))*65;
      // Near the limit, leave room for boundary samples in the actual render.
      // This only ranks feasible options, it does not change the user's caps.
      const margin=existing.length&&budget.pairLo?Math.max(0,Math.min(total,budget.pairLo+Math.ceil(.02*total))-pair):0;
      const score=reserve-600*margin/total+rows.reduce((n,p)=>n+(p.rank-reserveForOther(p))*length(p),0)/changed-95*Math.abs(changed-goal)/total-
        rows.reduce((n,p)=>n+Math.abs(length(p)-p.frames),0)*95/total-
        rows.reduce((n,p)=>n+(uses.get(identity(p))||0)*length(p),0)*13/changed;
      if(!best||miss<best.miss||miss===best.miss&&score>best.score)best={rows,changed,fresh,pair,score,miss};
    }
    for(let pass=0;pass<64;pass++){
      const rows=[...gap];let changed=rows.reduce((n,p)=>n+length(p),0);
      const order=groups.filter(g=>!g.pin).map(g=>({g,rank:g.pool[0].rank+rnd()*(pass?80:0)+Math.min(30,length(g.b)/6)})).sort((a,b)=>b.rank-a.rank);
      for(const {g} of order){
        if(changed>=goal&&pass<45)break;
        let pool=g.pool.filter(p=>!rows.some(q=>conflict(p,q)));
        if(!pool.length)continue;
        if(whole(g.b.kind)){
          const min=Math.min(...pool.map(p=>uses.get(identity(p))||0));
          pool=pool.filter(p=>(uses.get(identity(p))||0)===min);
        }
        const full=pool[0].audio==='material'||pool.some(p=>p.tempo===1);
        let pick,high=-Infinity;
        for(const p of pool){
          if(full&&p.tempo>1&&pass<60)continue;
          const penalty=uses.get(identity(p))||0;
          const score=p.rank-reserveForOther(p)-(p.audio==='material'?32:20)*penalty+rnd()*(pass>=60?350:pass?36:0);
          if(score>high){high=score;pick=p}
        }
        if(pass>=45&&pass%2===0&&rnd()<.25)continue;
        rows.push(pick);changed+=length(g.b);
      }
      consider(rows,changed);
    }
    // The randomised search may repeatedly pick the same full-length clip.
    // Try individual swaps before reporting a shortage, keeping explicit pins.
    if(!best){
      for(const base of [gap,...plans.map(p=>p.rows)]){
        for(const g of groups){
          if(g.pin)continue;
          const others=base.filter(p=>p.id!==g.b.id);
          const changed=others.reduce((n,p)=>n+length(p),0);
          if(others.length!==base.length)consider(others,changed);
          for(const p of g.pool){
            if(others.some(q=>conflict(p,q)))continue;
            consider([...others,p],changed+length(p));
            if(best&&!best.miss)break;
          }
          if(best&&!best.miss)break;
        }
        if(best&&!best.miss)break;
      }
    }
    if(!best)break;
    register(best.rows);existing.push(best.rows);plans.push(best);
  }
  plans.sort((a,b)=>a.miss-b.miss);
  const capacity=groups.map(({b,pool,pin})=>({id:b.id,choices:pool.length,pinned:!!pin,
    fresh:Math.max(...pool.map(p=>p.fresh)),wholeOptions:whole(b.kind)?pool.map(p=>p.fresh):undefined}));
  return {plans,editMenu,alternatives,capacity,matchedFrames:groups.reduce((n,g)=>n+length(g.b),0),
    maxFresh:groups.reduce((n,g)=>n+Math.max(...g.pool.map(p=>p.fresh)),0)};
}
// Try the original soundtrack first. A failed repeat target allows another
// pass over the same in-memory candidates, never another render or AI call.
function schedule(ctx,body,budget,prior=[],excluded=[]){
  const entries=index(ctx.assets);
  stock.attach(entries,ctx.visualStock);
  const run=promoted=>{
    const sourceCatalog=structuredClone(ctx.sourceCatalog);
    const result=compose({...ctx,sourceCatalog},body,budget,prior,excluded,entries,promoted);
    return {...result,sourceCatalog,promoted,ok:result.plans.filter(p=>!p.miss).length,
      deficit:result.plans.reduce((n,p)=>n+p.miss,0)};
  };
  const needed=body.requestedOutputCount-prior.length;
  const retry=excluded.length&&ctx.promoted;
  let best=run(retry||new Set());
  const initial=best;
  if(!retry&&body.repeatPolicy&&best.ok<needed){
    for(const {id} of best.alternatives.sort((a,b)=>b.gain-a.gain)){
      const next=run(new Set([...best.promoted,id]));
      if(next.ok>best.ok||next.ok===best.ok&&(next.plans.length>best.plans.length||
         next.plans.length===best.plans.length&&next.deficit<best.deficit))best=next;
      if(best.ok>=needed)break;
    }
  }
  if(!retry){
    ctx.sourceCatalog=best.sourceCatalog;
    if(body.repeatPolicy)ctx.promoted=best.promoted;
  }
  return {...best,withNarration:best!==initial?{maxFresh:initial.maxFresh,met:initial.ok}:undefined};
}
module.exports={hash,labels,catalog,index,fit,match,schedule};
