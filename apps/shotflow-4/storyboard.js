'use strict';
const {timedLines}=require('./public/story-groups');
const MAX_COMBINATIONS = 500;
const MAX_STRETCH = 1.1;

// A shared, model-independent script format. A later model can supply the same
// scenes and evidence without changing the editor or rendering contract.
const stages = { hook: '开场吸引', pain: '用户痛点', product: '产品展示', usage: '使用过程', proof: '特点说明', cta: '行动引导', general: '待分类' };
const rules = [
  ['usage', /涂抹|上脸|敷上|取适量|使用方法|搅拌|揭下|清洗|先.*再|然后/],
  ['cta', /下单|购买|链接|直播间|活动|优惠|领券|赶紧|试一试/],
  ['pain', /干燥|暗沉|卡粉|起皮|困扰|问题|细纹|松弛/],
  ['proof', /成分|质地|清爽|保湿|滋润|实测|感受|使用后/],
  ['product', /产品|软膜|面膜|包装|精华|这款|这瓶|这盒/]
];
const clean = value => String(value ?? '').replace(/[ \t]+/g, ' ').trim();
const round = value => Math.round(value * 1000) / 1000;
function role(text, index) { return rules.find(([, re]) => re.test(text))?.[0] || (index === 0 ? 'hook' : 'general'); }
function clauses(text) { return clean(text).split(/\n+|(?<=[。！？!?；;])/u).map(clean).filter(Boolean); }

function storyboard(benchmark) {
  if (Array.isArray(benchmark?.scenes) && benchmark.scenes.length) return benchmark.scenes;
  const source = (benchmark?.segments || []).filter(s => clean(s.text) && Number(s.end) > Number(s.start));
  const cuts = [...new Set([0, ...(benchmark?.cutTimes || []), Number(benchmark?.duration || 0)])].sort((a,b) => a-b);
  // A narration-free reference still has an editable timeline. The placeholder
  // is an editor label, never a transcript or a subtitle to burn into a video.
  if (!source.length && Number(benchmark?.duration)>0) {
    const edges=cuts.filter(t=>Number.isFinite(t)&&t>=0&&t<=benchmark.duration);
    return edges.slice(1).map((end,i)=>({id:'scene-'+(i+1),start:edges[i],end,
      text:'[无口播]',originalText:'',stage:'general',visualIntent:'',silent:true,
      timingSource:'visual-cuts',sourceShots:[{start:edges[i],end}],evidence:'未识别到口播，按画面切点分段'}));
  }
  return source.map((s, i) => {
    const start = Number(s.start), end = Number(s.end), text = clean(s.text);
    return { id: `scene-${i+1}`, start, end, originalText: text, text, stage: role(text, i), visualIntent: '',
      sourceShots: cuts.slice(0,-1).map((n,k) => ({ start: n, end: cuts[k+1] })).filter(x => x.end > start && x.start < end),
      timingSource: 'speech-recognition', needsReview: text.length / Math.max(.1,end-start) > 8 || text.length > 45,
      evidence: '口播与切镜检测；画面内容待确认' };
  });
}

function validateScenes(scenes) {
  if (!Array.isArray(scenes) || !scenes.length || scenes.length > 500) throw new Error('请先完成分段脚本');
  const ids = new Set();
  return scenes.map((s,i) => {
    const start = Number(s.start), end = Number(s.end), text = clean(s.text);
    if (!s.id || ids.has(s.id)) throw new Error(`第${i+1}段编号重复或缺失`);
    ids.add(s.id);
    if (!text || text.length > 1000 || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) throw new Error(`第${i+1}段的文字或时间无效`);
    return { ...s, text, start, end, stage: stages[s.stage] ? s.stage : role(text,i) };
  });
}

function optimize(scenes, glossary = '') {
  const mappings = String(glossary).split(/\n+/).map(line => line.split(/=>|→|=/).map(clean)).filter(x => x.length === 2 && x[0] && x[1] && x[0] !== x[1]);
  const changes = [];
  const result = validateScenes(scenes).map(s => {
    let text = s.text.replace(/([，。！？!?])\1+/g, '$1').replace(/\s*([，。！？；：])\s*/g, '$1');
    for (const [from,to] of mappings) text = text.split(from).join(to);
    if (!/[。！？!?；;，,]$/.test(text)) text += '。';
    if (text !== s.text) changes.push({ id:s.id, before:s.text, after:text });
    return { ...s, text, stage: s.stage === 'general' ? role(text, 1) : s.stage,
      needsReview: s.needsReview || text.length > 60 };
  });
  return { scenes: result, changes, mode: 'local-editorial', note: '已按产品词库纠错、整理标点并保留分段。语义改写和自动画面理解尚未接入，疑似错字请结合原片确认。' };
}

function terms(value) {
  const matches = String(value || '').toLowerCase().match(/[a-z0-9]{2,}|[\u4e00-\u9fff]{2,}/g) || [];
  return new Set(matches.flatMap(t => /[\u4e00-\u9fff]/.test(t) ? Array.from({length:t.length-1},(_,i)=>t.slice(i,i+2)) : [t]));
}
function durationFit(available, target) {
  const shortfall=round(Math.max(0,target-available));
  if (!shortfall) return {kind:'trim',shortfall,stretch:1};
  if (available>0 && target/available<=MAX_STRETCH+.0001) return {kind:'slow',shortfall,stretch:target/available};
  return {kind:'missing',shortfall,stretch:1};
}

function assetRanges(asset) {
  const start=Math.max(0,Number(asset.usableStart)||0);
  const end=Math.min(asset.duration,Number(asset.usableEnd)||asset.duration);
  if (!asset.segments?.length) return [{start,end,description:'',indexed:false}];
  return asset.segments.flatMap(segment=>[segment,...(segment.actions||[]).map(action=>({...segment,...action,actions:undefined}))]).map(segment=>({
    ...segment,start:Math.max(start,segment.start),end:Math.min(end,segment.end),indexed:true
  })).filter(segment=>segment.end>segment.start+.1);
}

function visualAction(text, automatic=false) {
  if(automatic&&/喷水|喷.{0,3}水雾|水珠|水滴测试|防水|遇水|泼水/u.test(text))return '防水测试';
  if(automatic&&/(?:海绵头|刷头).{0,12}(?:柔软|亲肤|弯曲|按压|轻压|回弹)|(?:柔软|亲肤|弯曲|按压|轻压|回弹).{0,12}(?:海绵头|刷头)/u.test(text))return '刷头柔软度';
  if(automatic&&/法令纹|鼻唇沟|嘴角(?:附近|两侧)?/u.test(text)&&/点涂|涂抹|涂上|拍开|推开|晕开|晕染/u.test(text))return '法令纹点涂';
  if(automatic&&/眼下|黑眼圈|泪沟/u.test(text)){
    if(/推开|抹开|涂开|晕染|拍开/u.test(text))return '眼下推开';
    if(/点涂|点上|点在/u.test(text))return '眼下点涂';
  }
  if(/眼下|黑眼圈|泪沟/u.test(text)&&/涂|抹|点|推开|晕染|上脸/u.test(text))return '眼下上妆';
  return [
    ['手背试色',/手背.{0,8}(?:试色|涂|抹)|试色/u],
    ['旋转出料',/旋转.{0,8}(?:出料|出液)|按压出料|出料|出液/u],
    ['开盒',/开盒|开箱|拆包装|打开包装/u],
    ['包装展示',/包装展示|包装特写|展示包装|包装盒展示/u],
    ['妆效对比',/妆效对比|上妆前后|上妆对比|遮瑕前后|遮瑕效果对比/u],
    ...(automatic?[
    ['揭下面膜',/揭下.{0,4}面膜|撕下.{0,4}面膜|从脸上取下.{0,4}面膜/u],
    ['敷面膜',/贴上.{0,4}面膜|敷上.{0,4}面膜|敷面膜|面膜上脸/u],
    ['搅拌',/搅拌|搅匀/u]
    ]:[])
  ].find(([,pattern])=>pattern.test(text))?.[0];
}

const demoAreas=[
  ['眼下',/眼下|下眼睑|眼周|泪沟|黑眼圈|眼尾/u],
  ['鼻侧',/鼻侧|鼻翼|鼻沟/u],
  ['法令纹',/法令纹|鼻唇沟|嘴角(?:附近|两侧)?/u],
  ['额头',/额头|前额/u],
  ['脸颊',/脸颊|两颊|苹果肌/u],
  ['下巴',/下巴|下颌/u],
  ['手部试色',/手背|手臂|手腕/u],
];
function demoAreaMatch(wanted,offered){
  const a=demoAreas.filter(([,re])=>re.test(wanted));
  const b=demoAreas.filter(([,re])=>re.test(offered));
  if(!a.length||!b.length)return null;
  return a.some(([area])=>b.some(([other])=>area===other));
}

// The index often calls the same finger motion "推开", "轻拍" or "涂抹".
// Only expand the search when the demo area AND tool agree. A match here
// enters the review queue, never the list of approved shots.
function fingerBlend(text){
  return /眼下|下眼睑|眼周|泪沟/.test(text)&&/食指|中指|手指|指尖|指肚|指腹/.test(text)&&
    /推开|晕开|拍开|涂抹|抹开|涂开|晕染|点按|轻拍|按压/.test(text);
}

function useCandidate(shot, candidate, automatic=false) {
  return {...shot,assetId:candidate.id,keepOriginal:false,sourceStart:candidate.sourceStart,sourceEnd:candidate.sourceEnd,
    candidateProvider:candidate.provider,evidenceTimes:candidate.evidenceTimes,score:candidate.score,matchReason:candidate.reasons.join('；'),fit:candidate.fit,
    needsReview:!automatic&&Boolean(shot.scriptReview || candidate.fit.kind==='slow' || candidate.overlay===true || (shot.strictTiming && !candidate.indexed)),matchConfirmed:automatic};
}

function originalChoiceKey(shot) {
  return shot.keepOriginal ? 'original' : JSON.stringify([shot.assetId,Math.round((shot.sourceStart||0)*1000)]);
}

function sourceInterval(shot){
  if(!shot.assetId||shot.keepOriginal)return null;
  const source=shot.asset?.source;
  const lineage=Number.isFinite(source?.start)&&(source.file||source.name);
  const start=Number(shot.sourceStart||0)+(lineage?source.start:0);
  const duration=shot.asset?.creatorAudio&&Number.isFinite(shot.asset.duration)?shot.asset.duration:
    (Math.round(shot.sourceRange.end*30)-Math.round(shot.sourceRange.start*30))/30;
  return {key:lineage?'source:'+lineage:shot.assetId,start,end:start+duration,
    ...(lineage?{sourceName:source.name,sourceFile:source.file}:{})};
}

function repeatsSource(range,used){
  if(!range)return false;
  const overlaps=previous=>range.start<previous.end-.0001&&previous.start<range.end-.0001;
  if(used.get(range.key)?.some(overlaps))return true;
  if(!range.sourceName)return false;
  for(const intervals of used.values())if(intervals.some(previous=>
    previous.sourceName===range.sourceName&&(!previous.sourceFile||!range.sourceFile)&&overlaps(previous)))return true;
  return false;
}

function cutFrames(times,duration){
  if(!times?.length)return null;
  return new Set([0,...times.map(time=>Math.round(time*30)),Math.round(duration*30)]);
}

function besideCut(cuts,frame){
  return Boolean(cuts&&!cuts.has(frame)&&[...cuts].some(cut=>Math.abs(cut-frame)<=7));
}

function planSignature(plan, original=false) {
  if(original===true)return JSON.stringify(plan.map(s=>[s.sourceRange?.start,s.sourceRange?.end,originalChoiceKey(s)]));
  return JSON.stringify(plan.map(s=>[s.text,s.assetId,Math.round((s.sourceStart||0)*10),Math.round((s.sourceEnd||0)*10)]));
}

function buildVariants(plan, requestedCount, {original=false,automatic=false,benchmark}={}) {
  const count=Math.min(MAX_COMBINATIONS,Math.max(1,Math.floor(Number(requestedCount)||1)));
  const singleOptions=shot=>{
    if(shot.locked)return [shot];
    const choices=shot.candidates.filter(c=>c.eligible && (!original || c.fit.kind==='trim') && (!automatic || c.automaticEligible)).map(c=>useCandidate(shot,c,automatic));
    if(!original)return choices;
    if(!choices.length)return [keepOriginalShot(shot)];
    const unique=new Map();
    for(const choice of choices)if(!unique.has(originalChoiceKey(choice)))unique.set(originalChoiceKey(choice),choice);
    return [...unique.values()];
  };
  const groups=[];
  const cuts=cutFrames(benchmark?.cutTimes,benchmark?.duration);
  for(const shot of plan){
    const previous=groups.at(-1)?.at(-1);
    const start=shot.sourceRange?.start;
    const adjacent=previous&&Math.round(previous.sourceRange.end*30)===Math.round(start*30);
    if(automatic&&adjacent&&(shot.joinsPrevious||besideCut(cuts,Math.round(start*30))))groups.at(-1).push(shot);
    else groups.push([shot]);
  }
  if(automatic)groups.sort((a,b)=>Number(b.some(shot=>shot.preferReplacement))-Number(a.some(shot=>shot.preferReplacement)));
  const options=groups.map(group=>{
    if(group.length===1)return singleOptions(group[0]).map(shot=>[shot]);
    const fallback=group.map(shot=>shot.locked?shot:keepOriginalShot(shot));
    if(group.some(shot=>shot.locked))return [fallback];
    const start=Math.round(group[0].sourceRange.start*30),end=Math.round(group.at(-1).sourceRange.end*30);
    const choices=singleOptions(group[0]).filter(shot=>!shot.keepOriginal&&shot.sourceEnd-shot.sourceStart>=(end-start)/30-.0001).flatMap(first=>{
      if(!group.slice(1).every(shot=>shot.candidates.some(c=>c.automaticEligible&&c.id===first.assetId&&c.sourceStart===first.sourceStart&&c.sourceEnd===first.sourceEnd)))return [];
      return [group.map(shot=>({...shot,assetId:first.assetId,keepOriginal:false,sourceStart:first.sourceStart+(Math.round(shot.sourceRange.start*30)-start)/30,
        sourceEnd:first.sourceEnd,candidateProvider:first.candidateProvider,evidenceTimes:first.evidenceTimes,score:first.score,matchReason:first.matchReason,needsReview:false,matchConfirmed:true}))];
    });
    return choices.length?choices:[fallback];
  });
  if (options.some(list=>!list.length)) return {complete:false,variants:[plan],choiceCounts:options.map(list=>list.length),possible:'0'};
  const choiceCounts=options.map(list=>list.length);
  const possible=choiceCounts.reduce((total,n)=>total*BigInt(n),1n).toString();
  // Expand high-ranking combinations incrementally without enumerating a huge Cartesian product.
  let beam=[{items:[],cost:0,used:new Map()}];
  for (const choices of options) {
    const ranked=choices.slice(0,count+1);
    beam=beam.flatMap(({items,cost,used})=>{
      const available=automatic?choices.filter(choice=>!choice.some(shot=>repeatsSource(sourceInterval(shot),used))).slice(0,count+1):ranked;
      const selected=available.length?available:[choices[0].map(shot=>({...keepOriginalShot(shot),
        matchReason:'合适的素材区间已在本条成片使用，保留原片画面'}))];
      return selected.map((choice,index)=>{
        const next=new Map(used);
        if(automatic)for(const shot of choice){
          const interval=sourceInterval(shot);
          if(interval)next.set(interval.key,[...next.get(interval.key)||[],interval]);
        }
        return {items:[...items,...choice],used:next,cost:cost+index+(!available.length?count+1:0)+
          (!automatic&&choice[0].assetId&&items.at(-1)?.assetId===choice[0].assetId?1:0)};
      });
    }).sort((a,b)=>a.cost-b.cost).slice(0,count*2);
  }
  const seen=new Set();
  const variants=beam.map(v=>{
    if(automatic)return v.items.sort((a,b)=>a.index-b.index).map(shot=>{
      const pack=c=>({assetId:c.id,start:c.sourceStart,end:c.sourceEnd,provider:c.provider,evidenceTimes:c.evidenceTimes});
      const recoveryRanges=shot.locked?[]:shot.candidates.filter(c=>c.recoveryEligible&&!c.automaticEligible)
        .filter((candidate,index,list)=>list.findIndex(c=>c.id===candidate.id)===index).slice(0,3).map(pack);
      if(shot.keepOriginal)return {...shot,recoveryRanges};
      const ranked=shot.candidates.filter(c=>c.eligible&&c.automaticEligible);
      const firstByAsset=new Map();
      for(const candidate of ranked)if(!firstByAsset.has(candidate.id))firstByAsset.set(candidate.id,candidate);
      const primaryRanges=[...firstByAsset.values()].slice(0,6);
      const selected=new Set(primaryRanges);
      const alternateRanges=[...primaryRanges,...ranked.filter(candidate=>!selected.has(candidate)).slice(0,6)]
        .map(pack);
      return {...shot,alternateRanges,recoveryRanges};
    });
    return v.items.map((shot,i)=>{
    if (automatic || shot.keepOriginal || !shot.joinsPrevious || !i || v.items[i-1].assetId===shot.assetId) return shot;
    return {...shot,needsReview:true,matchConfirmed:false,
      matchReason:(shot.matchReason?shot.matchReason+'；':'')+'连续段落更换素材，请核对人物与动作衔接'};
    });
  }).filter(items=>{
    const key=planSignature(items,original);
    if(seen.has(key))return false;
    seen.add(key);return true;
  }).slice(0,count);
  return {complete:true,variants,possible,choiceCounts};
}

function keepOriginalShot(shot,locked=false) {
  return {...shot,assetId:'',keepOriginal:true,sourceStart:0,sourceEnd:undefined,needsReview:false,matchConfirmed:true,locked,
    matchReason:locked?'已锁定，保留原片画面':'暂无足够匹配的片段，保留原片画面'};
}

function matchScenes(scenes, assets, options = {}) {
  const usage = new Map();
  const old = new Map((options.previousPlan || []).map(x => [x.sceneId || x.id, x]));
  // Index source text once per library snapshot. Scene-specific scores,
  // timing, locks and reuse counts still vary for every shot.
  const libraryIndex=assets.filter(a=>a.enabled&&a.duration>.3).flatMap(a=>assetRanges(a).map(range=>{
    const tags=range.stage?[range.stage]:a.tags||[];
    const sourceText=range.description||(!a.vision?a.description:'')||'';
    const indexedVisual=[range.action||'',sourceText].join(' ');
    const words=terms([range.description,range.stage?'':a.description||'',a.name,a.group,tags.join(' ')].map(String).join(' '));
    return {a,range,tags,words,description:terms(sourceText),indexedVisual,
      indexedAction:visualAction(indexedVisual,options.automatic),available:round(range.end-range.start)};
  }));
  return validateScenes(scenes).map((s,index) => {
    const captionText=s.captionText?.trim() ||
      (s.recognitionSync?.text===s.text ? s.recognitionSync.caption : undefined);
    const originalCues=timedLines(s,captionText || s.text).filter(c=>!c.estimated);
    const captionTiming=originalCues.length?{start:s.start,end:s.end,cues:originalCues}:undefined;
    const previous = old.get(s.id);
    if (options.keepLocks && previous?.locked && previous.text === s.text && !(options.original && s.retainOriginal) &&
        (options.original && previous.keepOriginal || assets.some(a => a.id === previous.assetId && a.enabled)) &&
        (!options.original || (previous.sourceRange?.start===s.start&&previous.sourceRange?.end===s.end))) {
      usage.set(previous.assetId,(usage.get(previous.assetId)||0)+1);
      return { ...previous, index, captionText, captionTiming,preferReplacement:s.preferReplacement===true };
    }
    const desired = terms(`${s.text} ${s.visualIntent} ${s.visualDescription || ''}`);
    const visual=`${s.visualIntent || ''} ${s.visualDescription || ''}`.trim();
    const action=visualAction(visual,options.automatic)||visualAction(s.text,options.automatic);
    const duration = round(options.useOriginalTiming ? Math.max(.35,s.end-s.start) : Math.max(.7, s.text.replace(/[\s，。！？；、]/g,'').length / Math.max(3.5,Math.min(6,options.speechRate || 4.4))));
    const query=[...desired];
    const candidates=libraryIndex.map(({a,range,available,tags,indexedVisual,indexedAction,words,description})=>{
      const fit=durationFit(available,duration);
      const actionMatch=Boolean(action&&action===indexedAction);
      const areaMatch=options.automatic?demoAreaMatch(visual||s.text,indexedVisual):null;
      const hits=query.filter(t=>words.has(t));
      const contentHits=hits.filter(t=>description.has(t));
      const roleMatch = s.stage !== 'general' && tags.includes(s.stage);
      const reasons = [];
      if(actionMatch)reasons.push('画面动作匹配 · '+action);
      if(areaMatch===true)reasons.push('演示部位匹配');
      if(areaMatch===false)reasons.push('演示部位不同');
      if(action&&indexedAction&&action!==indexedAction)reasons.push('画面动作不同 · '+indexedAction);
      if(range.overlay===true)reasons.push('有画面叠字，预览时请核对');
      if(roleMatch) reasons.push(`分类符合「${stages[s.stage]}」`);
      if(hits.length) reasons.push(`内容线索：${hits.slice(0,4).join('、')}`);
      if(fit.kind==='missing') reasons.push(`缺 ${fit.shortfall.toFixed(1)} 秒`);
      if(fit.kind==='slow') reasons.push('轻微减速，需确认');
      const score = Math.max(0, Math.min(100,(roleMatch?55:0)+(actionMatch?30:0)+Math.min(35,hits.length*7)+(fit.kind==='trim'?10:0)+(areaMatch===true?12:0)-(range.overlay===true?10:0)-(usage.get(a.id)||0)*9));
      const compatible=action?actionMatch:roleMatch||hits.length>=2;
      const frameDuration=(Math.round(s.end*30)-Math.round(s.start*30))/30;
      const canTrim=fit.kind==='trim'&&range.end-range.start>=frameDuration-.0001&&range.overlay===false&&
        areaMatch!==false&&(!options.rebuildSubtitles||Boolean(captionTiming));
      const automaticEligible=canTrim&&(action?actionMatch:contentHits.length>=3||(roleMatch&&contentHits.length>=2));
      const blend=options.automatic&&canTrim&&range.indexed&&areaMatch===true&&
        (!action||action==='眼下上妆'||action==='眼下推开')&&fingerBlend(visual)&&fingerBlend(indexedVisual);
      if(blend)reasons.push('眼下指腹晕开 · 待复核');
      const recoveryEligible=blend||canTrim&&range.indexed&&(!action||!indexedAction||actionMatch)&&
        (areaMatch===true||contentHits.length>=2||(roleMatch&&contentHits.length>=1));
      return {id:a.id,score,reasons,evidenceTimes:range.evidenceTimes,sourceStart:range.start,sourceEnd:range.end,available,fit,indexed:range.indexed,overlay:range.overlay,eligible:fit.kind!=='missing' && compatible,automaticEligible,recoveryEligible};
    }).sort((a,b)=>(options.automatic?Number(b.automaticEligible)-Number(a.automaticEligible):0)||Number(b.eligible)-Number(a.eligible)||b.score-a.score);
    const imported=options.chatCutByScene?.[s.id];
    if(options.automatic&&captionTiming&&Array.isArray(imported)){
      const external=imported.map(({assetId,start,end,evidence,evidenceTimes})=>({
        id:assetId,sourceStart:start,sourceEnd:end,available:end-start,fit:{kind:'trim'},score:75,
        reasons:['ChatCut 候选 · '+evidence],eligible:true,automaticEligible:true,provider:'chatcut',evidenceTimes,indexed:true,overlay:false,
      }));
      const keys=new Set(external.map(c=>JSON.stringify([c.id,c.sourceStart,c.sourceEnd])));
      const remaining=candidates.filter(c=>!keys.has(JSON.stringify([c.id,c.sourceStart,c.sourceEnd])));
      candidates.splice(0,candidates.length,...remaining,...external);
      candidates.sort((a,b)=>Number(b.automaticEligible)-Number(a.automaticEligible)||b.score-a.score);
    }
    const eligible = candidates.filter(c=>c.eligible&&(!options.automatic||c.automaticEligible));
    const offset = Math.max(0,Number(options.variantIndex)||0) % Math.max(1,Math.min(3,eligible.length));
    const chosen = eligible[offset];
    if(chosen) usage.set(chosen.id,(usage.get(chosen.id)||0)+1);
    const plan = { id:s.id, sceneId:s.id, index, text:s.text, captionText, captionTiming, originalText:s.originalText, stage:s.stage,
      ...(s.silent&&s.text==='[无口播]'?{silent:true}:{}),
      visualIntent:s.visualIntent || '',visualDescription:s.visualDescription||'',preferReplacement:s.preferReplacement===true,sourceRange:{start:s.start,end:s.end}, duration, assetId:chosen?.id || '',
      score:chosen?.score || 0, sourceStart:chosen?.sourceStart || 0, locked:false, matchConfirmed:false,
      matchReason:chosen?.reasons.join('；') || '暂无符合分类、内容与时长要求的素材，请选择或补充',
      strictTiming:Boolean(options.useOriginalTiming),joinsPrevious:s.contentJoin===true,scriptReview:!options.original&&Boolean(s.needsReview), needsReview:!chosen || (!options.original&&Boolean(s.needsReview)), candidates:options.original?candidates:candidates.slice(0,12) };
    if(options.original && s.retainOriginal)return keepOriginalShot(plan,true);
    return chosen ? useCandidate(plan,chosen,options.automatic) : options.automatic ? keepOriginalShot(plan) : plan;
  });
}

function validatePlan(plan, assets) {
  if (!Array.isArray(plan) || !plan.length) throw new Error('请先生成镜头方案');
  const seen = new Set();
  return plan.map((s,i)=>{
    if(seen.has(s.id)) throw new Error(`第${i+1}镜头编号重复`); seen.add(s.id);
    const asset = assets.find(a=>a.id===s.assetId && a.enabled);
    if(!asset) throw new Error(`第${i+1}镜头缺少当前产品的可用素材，请先补齐`);
    if(!clean(s.text)) throw new Error(`第${i+1}镜头口播为空`);
    const start = Number(s.sourceStart || 0);
    const assetEnd = Math.min(asset.duration,Number(asset.usableEnd)||asset.duration);
    const end = s.sourceEnd==null ? assetEnd : Number(s.sourceEnd);
    if (!Number.isFinite(end) || end>assetEnd+.001) throw new Error(`第${i+1}镜头素材终点超出可用范围`);
    if(!Number.isFinite(start) || start < Math.max(0,Number(asset.usableStart)||0) || start >= end-.1) throw new Error(`第${i+1}镜头素材起点超出可用范围`);
    if(s.strictTiming && durationFit(end-start,Number(s.duration)||0).kind==='missing') {
      throw new Error(`第${i+1}镜头画面偏短，仍缺 ${round(Number(s.duration)-(end-start)).toFixed(1)} 秒`);
    }
    if(s.needsReview && !s.matchConfirmed) throw new Error(`第${i+1}镜头需要确认文案和画面后再生成`);
    return {...s, text:clean(s.text), sourceStart:start, asset, available:end-start};
  });
}

function subtitleCues(text, start, end, maxChars=16) {
  // Fine subtitle timing is approximate within a spoken scene; it never crosses
  // the actual per-scene audio boundary. Do not advertise word-level alignment.
  const parts = clean(text).split(/\n+|(?<=[，。！？；、,!?;])/u).map(clean).filter(Boolean).flatMap(part=>{
    const chars=[...part], out=[];
    while(chars.length) out.push(chars.splice(0,maxChars).join(''));
    return out;
  });
  const total = parts.reduce((n,p)=>n+[...p].length,0) || 1;
  let cursor=start;
  return parts.map((text,i)=>{const begin=cursor;cursor=i===parts.length-1?end:cursor+(end-start)*[...text].length/total;return {start:round(begin),end:round(cursor),text};});
}
function renderSubtitleCues(item, duration) {
  if(item.silent&&item.text==='[无口播]')return [];
  const timing=item.captionTiming;
  const span=Number(timing?.end)-Number(timing?.start);
  if (!Array.isArray(timing?.cues) || !(span>0) || !timing.cues.length) {
    return subtitleCues(String(item.captionText ?? '').trim() || item.text,0,duration);
  }
  let cursor=0;
  return timing.cues.flatMap(c=>{
    const start=Math.max(cursor,Math.min(duration,(Number(c.start)-timing.start)/span*duration));
    const end=Math.min(duration,(Number(c.end)-timing.start)/span*duration);
    if (!(end>start) || !clean(c.text)) return [];
    cursor=end;
    return [{start:round(start),end:round(end),text:clean(c.text)}];
  });
}

module.exports = { stages, role, clauses, storyboard, validateScenes, optimize, matchScenes, validatePlan, subtitleCues,renderSubtitleCues,durationFit,buildVariants,planSignature,keepOriginalShot,sourceInterval,repeatsSource,cutFrames,besideCut,MAX_COMBINATIONS };
