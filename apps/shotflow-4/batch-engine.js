'use strict';
const fs=require('node:fs/promises');
const {segment,qualifies,POLICY}=require('./picture-review');
const {styleKey,replacementCues,replacementTarget}=require('./original-production');
const {groupsFor,search,materialize,timeline,move,limits,signature}=require('./joint-planner');
const {repeatsSource}=require('./storyboard');
const adaptive=require('./adaptive-planner');
const {windows}=require('./adaptive-windows');
const {creatorFits}=require('./creator-audio');
const creatorClock=require('./creator-clock');
const capacity=require('./production-capacity');
const priorityReview=require('./review-priority');
const actionBoundaries=require('./action-boundaries');
const {isolatedEdit,entryCut,cutId,sourceDepth}=require('./review-recut');
const application=require('./application-review');
const {cutFault,reviewFault,deliveryFault}=require('./public/delivery');

// A high score and an affirmative description of a broken cut must never
// get as far as a full encode or count as a successful batch member.
function enforceCuts(review){
  if(!review||review.deferred||!reviewFault(review))return review;
  const reject=r=>{
    const fault=cutFault(r);
    if(!fault)return r;
    return {...r,passed:false,veto:[...new Set([...(r.veto||[]),fault])]};
  };
  return {...review,passed:false,intervals:(review.intervals||[]).map(reject),overall:reject(review.overall),
    reason:review.reason||reviewFault(review)};
}
const seconds=n=>Number((n/30).toFixed(3));
const windowOf=(g,c)=>c.asset.micro&&!c.asset.path?
  segment(c.asset.micro.source.path,c.asset.micro.min,c.asset.micro.frames):segment(c.asset.path,c.pos,c.asset.creatorAudio?Math.round(c.asset.duration*30):g.length);
const originCut=c=>c.asset.micro?[c.asset.micro.source.id,c.asset.micro.min]:[c.asset.id,c.pos];
function locatedCuts(g,c,actions,adapt){
  const found=new Map();
  for(const action of actions){
    const times=action.evidenceTimes;
    if(!Array.isArray(times)||times.length!==3||!times.every((t,i)=>Number.isFinite(t)&&(!i||t>times[i-1])))continue;
    const [begin,,end]=times;
    if(adapt&&g.intent?.wholeAction&&!g.pin){
      const fitted=require('./micro-retime').anchored(c,times,g.length,{...adapt,voiceover:!g.music});
      if(fitted&&!g.approved.some(x=>x.key===fitted.key)){
        fitted.uid=g.start+':'+g.end+'@'+fitted.key;
        found.set(fitted.key,fitted);
      }
    }
    const left=Math.max(c.min,Math.floor(end*30)-g.length+1),right=Math.min(c.max,Math.floor(begin*30));
    if(left>right)continue;
    const positions=[Math.round((left+right)/2)];
    // For a long tail, also try reserving two frames before the first contact.
    // The displaced window goes through the same review as any new cut.
    if(right-left>=8)positions.push(right-2);
    for(const pos of positions){
      const proposal=move(c,pos);
      proposal.evidenceTimes=times;proposal.uid=g.start+':'+g.end+'@'+proposal.key;
      if(!g.approved.some(x=>x.key===proposal.key))found.set(proposal.key,proposal);
    }
  }
  return found;
}

// Use actual output timestamps. A merged review can cover several unrelated edits.
function repairTargets(review,parts){
  const targets=new Set();
  function mark(x,pool){
    if(!Number.isFinite(x.at)||x.at<0||x.start!=null&&(x.at<x.start||x.at>x.end)){
      for(const p of pool)targets.add(p.start);
      return;
    }
    const at=Math.round(x.at*30);
    const distance=p=>Math.max(p.start-at,0,at-p.end);
    const nearest=Math.min(...pool.map(distance));
    for(const p of pool)if(distance(p)===nearest)targets.add(p.start);
  }
  for(const x of review.intervals.filter(x=>!x.passed&&x.origin!=='original'))mark(x,parts.filter(p=>x.targets?.includes(p.start)));
  if(!targets.size&&review.overall&&!review.overall.passed&&review.overall.origin!=='original'&&Number.isFinite(review.overall.at)){
    // A veto in protected original footage is a review issue. Replacing a
    // distant, already reviewed shot cannot repair it.
    const at=Math.round(review.overall.at*30);
    mark(review.overall,parts.filter(p=>p.start-75<=at&&at<=p.end+75));
  }
  return targets;
}

async function batch({body,context,matched,report,store,pictures,cache,readStyles,total,render,replenish,continuation,estimateOnly=false,metrics}){
  const {benchmark}=context;
  const smart=body.matchingStrategy==='adaptive';
  const v8=Boolean(smart&&store.continuity&&!body.replacementPreview);
  const fast=v8&&typeof store.continuity.preview==='function'&&!!cache?.persistent;
  const qualityFirst=fast&&process.env.SHOTFLOW_V11==='1';
  const strictLocal=!smart&&!body.replacementPreview&&body.replacementBasis==='replaceable'&&process.env.SHOTFLOW_V11==='1';
  const localFirst=strictLocal||v8&&process.env.SHOTFLOW_V11==='1';
  const repairs=[];
  const skipped=new Set(v8?context.previousCuts:[]);
  const disputed=new Set(context.lessonDisputes);
  const skipCut=(g,c)=>{
    const id=cutId(g.start,g.end,...originCut(c));
    return skipped.has(id)||disputed.has(id)&&!g.lessonRule;
  };
  // Estimates discover the denominator after local filtering. Production and
  // single-plan previews always get a server-resolved, frozen budget.
  const measuring=estimateOnly&&body.replacementBasis==='replaceable'&&!body.replacementBudget;
  const band=replacementTarget(measuring?{...body,replacementBasis:undefined}:body);
  const framework=!!band.repeatPolicy;
  const originalLine=[{start:0,end:total,sourceStart:0,replaced:false,file:benchmark.path}];
  const startedAt=metrics?.started||Date.now();
  let {lo}=limits(total,band);
  const goal=body.replacementPreview?1:Math.max(1,Math.min(500,Math.trunc(Number(body.requestedOutputCount)||1)));
  // Older clients can still request a first-take approval. It never caps the
  // depth of the search for distinct sources for the entire order.
  const ph10=require('./ph10-mode');
  const continuous=ph10.isStudio(context)&&v8&&!body.replacementPreview;
  const jointPreview=v8&&(continuous||body.previewPolicy==='joint');
  // Check old passes before they occupy slots or count towards diversity.
  const resumedStory=v8&&continuation?.tasks?.length&&!continuation.preserved?
    context.story||await store.continuity.source(context,total,body.verifiedOnly||estimateOnly):null;
  const held=resumedStory?actionBoundaries.filterResume(resumedStory,continuation,{...context,story:resumedStory}):[];
  const firstOnly=v8&&!jointPreview&&!continuation?.tasks?.length&&goal>1&&!estimateOnly;
  const depth=smart?priorityReview.searchDepth(goal):goal>1?3:1;
  let candidateLimit=smart?Math.min(240,Math.max(36,32+goal*16),Number.isSafeInteger(body.reviewLimit)&&body.reviewLimit>0?body.reviewLimit:Infinity):Infinity;
  const requested=firstOnly?1:goal;
  const tasks=[],previews=[],failures=[],pairs=[],approved=[],attempted=new Set();
  const stats={totalFrames:total,targetPercent:band.target,policy:framework?{seconds:band.pairLo/30,actions:0,shifted:0}:POLICY,...(framework?{repeatPolicy:band.repeatPolicy,planId:body.planId}:{}),searchDepth:depth,checked:0,duplicates:0,rejected:0,deferred:0,prior:0,passed:0};
  const director=v8?stats.director={waves:[],recovery:'未触发',disputes:[],advisory:store.continuity.advisory}:null;
  const result={previewPolicy:jointPreview?'joint':'first',matchingStrategy:smart?'adaptive':'strict',tasks,previews,failures,pairs,stats,requestedCount:goal,firstOnly,repairs};
  const phSearch=continuous?require('./ph-search'):null;
  const detailFor=(g,c)=>continuous&&require('./ph-direction').detail(g,c);
  const research=phSearch?.tracker(context,store.model,total,band,goal,candidateLimit);
  const efficient=!!research&&process.env.SHOTFLOW_V11==='1';
  const adapt=(efficient||!!body.repeatPolicy)&&store.retime&&{scope:context.materialScope,holds:context.reviewHolds};
  let progress=research&&require('./search-progress').searchProgress(research.report,total,lo,requested);
  const reviewBudget=Math.max(candidateLimit,Math.min(240,32+goal*16));
  if(research)stats.phSearch=research.report;
  if(metrics)stats.ai=metrics;
  if(continuation){
    tasks.push(...continuation.tasks);pairs.push(...continuation.pairs);approved.push(...continuation.approved);
    stats.resumed=tasks.length;
    if(held.length)stats.rejectedResume=held;
  }
  // Existing check copies occupy their original slots only on an explicit
  // missing-file retry. They never earn a quality pass or an approval.
  const preserved=framework?[]:continuation?.preserved||[];
  previews.push(...preserved);
  if(preserved.length)stats.preservedChecks=preserved.length;
  const live=fast?require('./production-v9').pipeline(goal,tasks.length+preserved.length,cache.estimate):null;
  const pipeline=live?.info;
  // A failed window without an attributable cut excludes only this local
  // arrangement, not the assets or unrelated versions in the same batch.
  const rejectedWindows=new Map();
  const fingerprint=(row,start,end)=>JSON.stringify(row.parts
    .filter(p=>p.start<end&&p.end>start).map(p=>[p.start,p.end,p.c.key]));
  function rejectedWindow(row){
    for(const {start,end,keys} of rejectedWindows.values())
      if(keys.has(fingerprint(row,start,end)))return true;
    return false;
  }
  function rememberWindow(row,review){
    for(const r of review.intervals||[]){
      if(r.passed||!Number.isFinite(r.start)||!Number.isFinite(r.end)||r.end<=r.start)continue;
      const start=Math.round(r.start*30),end=Math.round(r.end*30),key=start+'-'+end;
      const mark=fingerprint(row,start,end);
      if(mark==='[]')continue;
      if(!rejectedWindows.has(key))rejectedWindows.set(key,{start,end,keys:new Set()});
      rejectedWindows.get(key).keys.add(mark);
    }
  }
  if(fast){
    stats.pipeline=pipeline;result.materialScope=context.materialScope;result.engine=9;
    pipeline.limit=(requested-tasks.length-preserved.length)*pipeline.perVersionLimit;
    // A check copy can sit between two accepted versions. Keep the original
    // version numbers when resuming and fill only the vacant slots.
    for(const slot of pipeline.slots)slot.stage='待规划';
    for(const t of [...tasks,...preserved]){
      const slot=pipeline.slots.find(s=>!s.resumed&&s.version===t.versionNumber)||
        pipeline.slots.find(s=>!s.resumed);
      Object.assign(slot,{id:t.id,stage:require('./public/delivery').status(t),resumed:true,precheck:t.splice?.passed?'通过':undefined,percent:t.replacementCoverage?.actualPercent,score:t.continuity?.score});
    }
  }
  function pause(error){
    if(!fast||!(error.code==='ENOSPC'||/No space left/.test(error.message)))return false;
    stats.stopReason=error.code==='ENOSPC'&&!error.message.includes('磁盘')||/No space left/.test(error.message)?
      '磁盘空间不足，清理后可继续本批':error.message;
    pipeline.paused=stats.stopReason;
    return true;
  }
  if(fast){
    try{await cache.checkSpace?.()}
    catch(error){
      if(!pause(error))throw error;
      for(const slot of pipeline.slots)if(!slot.id)slot.stage='已暂停';
      live.refresh();await report(1,pipeline.paused,result);
      return result;
    }
    pipeline.phase=localFirst?'匹配本地素材':'原片分析';
  }
  if(v8){
    await report(1,localFirst?'读取原片分镜和已锁定画面':'识别原片说话人、完整动作与不可拆的对比段落',fast?result:undefined);
    context.story=context.story||resumedStory||await store.continuity.source(context,total,body.verifiedOnly||estimateOnly);
  }
  const chosen=body.variants?.[0]?.plan||[];
  const editor=require('./edit-choices');
  if(smart&&body.replacementPreview&&store.continuity&&process.env.SHOTFLOW_V11==='1')
    context.story??=await store.continuity.source(context,total,!!body.verifiedOnly);
  if(v8&&context.creatorSegments){
    context.creatorChecks=[];
    context.story=require('./creator-segments').protect(context);
  }
  const locked=chosen.filter(s=>s.locked);
  if(fast&&!localFirst)pipeline.phase='素材检索与剪辑规划';
  if(smart||strictLocal)await report(1,localFirst?'按口播和动作匹配本品素材库':'提取口播卖点和必须保留的画面条件',fast?result:undefined);
  // Use saved scene tags plus the deterministic intent rules. The entire
  // script must not be sent for classification just to enumerate candidates.
  const predictions=smart?await store.classify(context.productionScenes,context.workspaceName,
    localFirst||estimateOnly||!!body.verifiedOnly):null;
  const ranges=require('./source-ranges');
  const build=list=>(smart?windows(list,context,predictions,locked,v8&&!!store.retime):groupsFor(list,context))
    .filter(g=>ranges.allowed(context,g));
  let groups=build(matched);
  if(smart&&await require('./caption-repair').measure(context,groups))groups=build(matched);
  const pilot=continuation?.tasks?.find(t=>t.acceptedAt)||context.acceptedPilot;
  if(v8&&pilot){
    const anchors=await require('./accepted-recut').approvedGroups(context,pilot,groups,total,locked).catch(error=>{
      if(pilot!==context.acceptedPilot)throw error;
      stats.pilotSkipped='旧版记录无法验证，跳过复用';return [];
    });
    groups.push(...anchors.filter(g=>ranges.allowed(context,g)));
    groups.sort((a,b)=>a.start-b.start||b.end-a.end);
    stats.acceptedWindows=anchors.length;
    stats.manualCuts=anchors.flatMap(g=>g.choices.filter(c=>c.asset.replay.decisionId).map(c=>({
      id:c.asset.replay.decisionId,start:g.start,end:g.end
    })));
  }
  const creatorGroups=v8&&context.creatorSegments&&store.continuity.creator?
    require('./creator-segments').discover(context,chosen).filter(g=>ranges.allowed(context,g)):[];
  if(v8&&context.creatorSegments){
    stats.creatorSegments={found:creatorGroups.length,approved:0,checks:context.creatorChecks,
      marksUnavailable:!!context.creatorMarksUnavailable};
  }
  if(creatorGroups.length){
    // A creator group owns its entire interval, even on legacy auto batches.
    if(!context.allowedRanges){
      for(let i=groups.length-1;i>=0;i--)if(creatorGroups.some(g=>g.start<groups[i].end&&g.end>groups[i].start))groups.splice(i,1);
    }
    groups.push(...creatorGroups);
    groups.sort((a,b)=>a.start-b.start||b.end-a.end);
  }
  const pins=editor.bind(groups,chosen);
  if(pins.length)stats.manualPins=pins.length;
  const deferred=[];
  const defer=(g,c,reason)=>{
    g.deferred=reason;stats.deferred++;
    deferred.push({start:g.start/30,end:g.end/30,id:c.asset.id,sourceStart:c.pos/30,reason});
  };
  for(const g of groups){
    const position=chosen.find(s=>Math.round(s.sourceRange?.start*30)===g.start);
    const manuallyLocked=chosen.some(s=>s.locked&&Math.round(s.sourceRange.start*30)<g.end&&Math.round(s.sourceRange.end*30)>g.start);
    if(manuallyLocked){g.locked=true;g.choices=[];continue}
    if(!body.replacementPreview||g.pin)continue;
    if(smart&&(!position||Math.round(position.sourceRange.end*30)!==g.end)){g.choices=[];g.legacy=null;continue}
    if(smart)g.legacy=null;
    // Pin the selected preview to its exact range. Do not trust client-provided approval flags.
    if(!position||position.keepOriginal){g.choices=[];continue}
    const start=Math.round(position.sourceStart*30);
    const selected=g.choices.find(c=>c.asset.id===position.assetId&&start>=c.min&&start<=c.max);
    g.choices=selected?[move(selected,start)]:[];
  }
  let covered=[];
  const sources=new Map(),samples=new Map(),retained=segment(benchmark.path,0,total);
  const cutFor=(g,c)=>({benchmark,asset:c.asset,script:g.script,intent:g.intent,lessonRule:g.lessonRule,localOverlay:c.localOverlay,
    voiceover:!g.music&&!c.asset.creatorAudio,music:!!g.music,start:g.start/30,end:g.end/30,sourceStart:c.pos/30,evidenceTimes:c.evidenceTimes});
  const fits=stats.micro={found:0,duplicates:0,installed:0,screened:0,failed:0,cacheHits:0};
  const verifiedFile=async asset=>{
    if(asset.micro)asset=asset.micro.source;
    if(!sources.has(asset.path))sources.set(asset.path,fs.stat(asset.path).then(s=>!asset.signature||asset.signature===s.size+':'+s.mtimeMs).catch(()=>false));
    return sources.get(asset.path);
  };
  const depthOf=g=>v8?sourceDepth(g):g.approved.length;
  function recordCreator(g){
    const checked={start:g.start/30,end:g.end/30,approved:g.approved.length,
      creatorKind:g.creatorKind,candidates:g.candidateChecks,sourceRejected:g.sourceRejected,
      reason:g.approved[0]?.evidence?.creator?.reason||g.failed[0]||'缺少同类完整出镜素材'};
    if(g.checkRecord)Object.assign(g.checkRecord,checked);
    else stats.creatorSegments.checks.push(g.checkRecord=checked);
  }
  async function prepare(list){
    for(const g of list){
      if(efficient&&!g.replay&&!g.creator&&application.lesson(g.intent,g.script))g.lessonRule=application.rule;
      g.history=[];g.pending=[];g.failed=[];g.cues=[];
      if(g.locked||(!g.choices.length&&!(smart&&g.legacy?.choices.length)))continue;
      if(g.replay)continue;
      if(!g.choices[0]?.asset.creatorAudio){
        if(smart&&!g.shots[0].captionTiming?.cues?.length)continue;
        for(const shot of g.shots)g.cues.push(...replacementCues(shot,Math.round(shot.sourceRange.start*30),Math.round(shot.sourceRange.end*30)));
        for(const cue of g.cues){
          const key=styleKey(cue);
          if(!cache.subtitleStyles.has(key))samples.set(key,{key,start:cue.sampleStart,end:cue.sampleEnd,text:cue.text});
        }
      }
    }
    if(samples.size){
      const styles=await readStyles(benchmark,context.subtitleRegion,[...samples.values()],cache.dir);
      for(const key of samples.keys())cache.subtitleStyles.set(key,styles[key]||null);
      samples.clear();
    }
    if(research){
      const restored=await require('./ph-caption-recheck').styles(context,list.flatMap(g=>g.cues),cache.subtitleStyles);
      research.report.caption.push(...restored);
      context.phVerifiedStyles=research.report.caption;
    }
    if(smart)stats.recoveredStyles=research?research.report.caption.length:
      (stats.recoveredStyles||0)+adaptive.recoverStyles(list.flatMap(g=>g.cues),cache.subtitleStyles);
    for(const g of list){
      if(g.locked||(!g.choices.length&&!(smart&&g.legacy?.choices.length)))continue;
      if(g.creator){
        if(!estimateOnly&&g.length>limits(total,band).hi){
          g.reason='完整人物段超出本次替换时长';
          stats.creatorSegments.checks.push({start:g.start/30,end:g.end/30,approved:0,reason:g.reason});
          continue;
        }
        const onlyCache=localFirst||estimateOnly||!!body.verifiedOnly;
        if(!onlyCache)await report(3,'检查人物段的出入点、原声、字幕和前后口播',result);
        try{
          await store.continuity.creator(context,g,onlyCache,Math.max(3,depth),async c=>
            !skipCut(g,c)&&await verifiedFile(c.asset)&&await checkPicture(g,c));
        }catch(e){g.failed.push(onlyCache?'人物段待复核':'人物段未采用 · '+e.message)}
        if(!g.approved.length&&g.failed[0])g.reason=g.failed[0];
        stats.passed+=g.approved.length;
        stats.creatorSegments.approved+=g.approved.length;
        // A complete take still needs its own source, audio and splice checks.
        // Put cache misses on the same demand-driven queue as ordinary shots.
        if(localFirst&&!estimateOnly&&!body.verifiedOnly&&!g.sourceRejected&&g.awaitingChoices?.length){
          g.pending=g.awaitingChoices.filter(c=>!skipCut(g,c));
          delete g.awaitingChoices;
        }
        recordCreator(g);
        continue;
      }
      if(g.replay){
        const c=g.choices[0];
        if(await verifiedFile(c.asset)&&await checkPicture(g,c)){
          g.approved.push(c);stats.passed++;
        }
        continue;
      }
      if(smart&&!g.music&&!g.cues.length&&!g.choices[0]?.asset.creatorAudio){g.reason='缺少准确的原句字幕时间';continue}
      if(g.cues.some(cue=>{const style=cache.subtitleStyles.get(styleKey(cue));return !style?.verified||!style.renderFont})){
        g.reason='原片字幕样式未通过复核';continue;
      }
      const byKey=new Map();
      if(smart&&g.legacy&&!body.replacementPreview&&!g.intent?.checks?.length){
        // Existing strict passes are stronger than a flexible re-match. Only reuse
        // signed exact cuts, never inherited rejections, draft flags or legacy votes.
        for(const c of g.legacy.choices){
          if(!await verifiedFile(c.asset))continue;
          const opts=[c];
          if(!c.evidenceTimes?.length&&c.max-c.min>=18){
            for(const k of [.125,.5,1])opts.push(move(c,Math.floor(c.min+(c.max-c.min)*k)));
            if(store.located)opts.push(...locatedCuts(g,c,await store.located(c.asset,c.min,c.max+g.length,context.workspaceName)).values());
          }
          for(const opt of opts){
            if(g.approved.some(x=>x.key===opt.key))continue;
            const saved=await store.cached(cutFor(g.legacy,opt));
            if(!saved?.evidence||saved.legacy||saved.decision!==null||!await checkPicture(g,opt))continue;
            g.approved.push({...opt,uid:g.start+':'+g.end+'@'+opt.key,evidence:saved.evidence,prior:true,priorStrict:true});
            stats.passed++;store.controller.stats.cacheHits++;
          }
        }
      }
      for(const c of g.choices){
        if(!await verifiedFile(c.asset))continue;
        if(c.asset.micro){
          // Reject reused takes on their original clock before spending an
          // encode or a model call. Check the retimed pixels again before use.
          fits.found++;
          const w=windowOf(g,c);
          try{
            if(await (research&&pictures.withinFilm||pictures.compare)(segment(benchmark.path,g.start,g.length),w)==='duplicate'||
               await pictures.duplicatesOriginal(w,retained)){
              fits.duplicates++;stats.duplicates++;g.failed.push('微调速来源与对标原片重复');continue;
            }
          }catch{fits.failed++;g.failed.push('微调速来源无法查重');continue}
          fits.screened++;
        }
        byKey.set(c.key,c);
        if(!smart&&!body.replacementPreview&&c.max-c.min>=18&&!c.evidenceTimes?.length){
          // Long clips often finish with the reveal after the tool leaves the face.
          for(const ratio of [.125,.5,1]){
            const offset=move(c,Math.floor(c.min+(c.max-c.min)*ratio));
            offset.extra=true;if(!byKey.has(offset.key))byKey.set(offset.key,offset);
          }
        }
      }
      // Reconstruct the exact windows found on earlier passes. A location alone
      // never counts: the signed source, script and evidence must also match.
      if(store.located&&!body.replacementPreview){
        for(const c of [...byKey.values()]){
          if(c.asset.creatorAudio||c.extra||c.evidenceTimes?.length||c.max-c.min<18)continue;
          const actions=await store.located(c.asset,c.min,c.max+g.length,context.workspaceName);
          const focus=detailFor(g,c);
          const anchors=focus?actions.concat(await store.located(c.asset,c.min,c.max+g.length,context.workspaceName,focus)):actions;
          const proposals=locatedCuts(g,c,anchors,adapt);
          // When the real review uses located action boundaries, don't
          // forecast the unlocated guess again after the cut has failed.
          if(v8&&!research&&!c.prior&&store.locate&&anchors.some(a=>a.evidenceTimes?.length===3)
             &&(proposals.size||g.intent?.wholeAction)&&!await store.cached(cutFor(g,c))){
            byKey.delete(c.key);
            if(!proposals.size)g.failed.push('可见动作起止无法完整放入目标时长，保留原镜头');
            for(const proposal of proposals.values())byKey.set(proposal.key,proposal);
            continue;
          }
          for(const proposal of proposals.values()){
            const saved=await store.cached(cutFor(g,proposal));
            if(saved?.evidence&&saved.decision===null&&!saved.legacy||proposal.anchored&&!saved){
              byKey.set(proposal.key,proposal);
            }
          }
        }
      }
      if(efficient&&store.nearby&&!g.pin&&!g.locked){
        for(const c of [...byKey.values()]){
          if(c.max<=c.min||g.approved.some(x=>x.key===c.key))continue;
          const pos=await store.nearby(cutFor(g,c),c.min,c.max,n=>byKey.has(c.asset.id+'@'+n)||
            skipCut(g,move(c,n)));
          if(pos!=null){
            const recovered=move(c,pos);
            recovered.restoredCut=true;
            byKey.set(recovered.key,recovered);
          }
        }
      }
      const pending=[];
      for(const c of byKey.values()){
        if(smart&&g.approved.some(x=>x.key===c.key))continue;
        c.uid=g.start+':'+g.end+'@'+c.key;
        const cut=cutFor(g,c);
        let saved=await store.cached(cut);
        if(research&&saved?.decision){
          const next=phSearch.resolveCached(cut,saved);
          if(next){
            const checked=await store.cached(next.second);
            if(!checked){pending.push(c);continue}
            saved={...checked,first:next.first};
          }
        }
        if(saved&&!saved.legacy)research?.receipt(g,c,saved,'cache');
        if(saved?.decision){
          g.failed.push(saved.decision);
          if(research&&phSearch.reject(saved.decision)==='locate'&&c.max-c.min>=8&&!c.asset.micro&&!c.asset.creatorAudio&&store.locate){
            c.reposition=true;pending.push(c);
          }
          continue;
        }
        if(saved?.decision===null){
          c.legacy=Boolean(saved.legacy);c.evidence=saved.evidence;c.prior=true;
          if(!await checkPicture(g,c))continue;
          if(c.legacy){if(!smart&&!body.verifiedOnly)g.history.push(c);stats.prior++}
          else{
            if(c.restoredCut)research.report.restoredCuts++;
            g.approved.push(c);stats.passed++;store.controller.stats.cacheHits++;continue;
          }
        }
        pending.push(c);
      }
      pending.sort((a,b)=>Number(!!b.legacy)-Number(!!a.legacy)||Number(!!a.extra)-Number(!!b.extra));
      if(skipped.size){
        const dropped=g.approved.filter(c=>skipCut(g,c));
        const count=g.approved.length;
        g.approved=g.approved.filter(c=>!skipCut(g,c));
        g.history=g.history.filter(c=>!skipCut(g,c));
        if(count>g.approved.length){
          stats.previousCutsSkipped=(stats.previousCutsSkipped||0)+count-g.approved.length;
          stats.passed-=dropped.length;
          g.failed.push('相同素材与剪点上次未通过成片连贯性复审，改用备选');
          for(const old of dropped){
            const trial=!g.pin&&entryCut(g,old);
            if(!trial||skipCut(g,trial)||byKey.has(trial.key)||g.approved.some(c=>c.key===trial.key))continue;
            byKey.set(trial.key,trial);
            const saved=await store.cached(cutFor(g,trial));
            if(saved?.decision){g.failed.push(saved.decision);continue}
            if(saved?.decision===null&&saved.evidence&&!saved.legacy){
              if(!await checkPicture(g,trial))continue;
              g.approved.push({...trial,evidence:saved.evidence,prior:true});
              stats.passed++;store.controller.stats.cacheHits++;
            }else pending.unshift(trial);
          }
        }
      }
      const remaining=pending.filter(c=>{
        if(skipCut(g,c))return false;
        // Extra crops of the same approved gesture don't add a new source
        // or a different picture. Keep genuinely separate takes and pins.
        if(efficient&&!g.pin&&!c.reposition&&!c.asset.micro&&g.approved.some(a=>a.asset.id===c.asset.id&&
          a.localOverlay===c.localOverlay&&Math.abs(a.pos-c.pos)<=7)){
          research.report.collapsedCuts=(research.report.collapsedCuts||0)+1;
          return false;
        }
        return true;
      });
      g.pending=v8?priorityReview.screen(g,remaining):remaining;
      if(!g.pending.length&&!g.approved.length&&g.labelConflicts?.length)
        g.failed.unshift('标签与动作描述冲突 · '+g.labelConflicts[0].reason);
    }
  }
  const takeChecks=stats.takeChecks=[];
  const pendingPairs=new Map();
  const pairKey=(c,d)=>JSON.stringify([c.uid,d.uid].sort());
  async function distinct(a,b,initial,replay,independent=false,pair){
    if(initial==='different')return true;
    if(!replay||(a.file===b.file&&(!independent||a.start<b.start+b.frames&&b.start<a.start+a.frames))||!store.continuity?.separate||takeChecks.length>=12||
       store.controller.paused||Math.min(a.frames,b.frames)<30)return false;
    try{
      if(initial!=='uncertain'){
        if(initial!=='duplicate'||!independent)return false;
        const proof=a.file===b.file?pictures.independent:pictures.crossSource;
        if(!await proof?.(a,b))return false;
      }
      const result=await store.continuity.separate(a,b,estimateOnly||body.verifiedOnly||localFirst);
      takeChecks.push({left:a.start,right:b.start,initial,structureChecked:initial==='duplicate',...result});
      return result.different;
    }catch(e){
      if(localFirst&&!estimateOnly&&!body.verifiedOnly&&e.message.includes('未找到对应的连贯性复审记录')){
        if(pair)pendingPairs.set(pairKey(...pair),{a,b,initial,pair});
      }else if(!estimateOnly&&!body.verifiedOnly)stats.comparisonDeferred=e.message;
      return false;
    }
  }
  async function checkPicture(g,c){
    if(c.localOK)return true;
    try{
      if(c.asset.micro&&!c.asset.path){
        const hit=await store.retime(c.asset);
        fits.cacheHits+=Number(!!hit);
        fits.installed++;
      }
      const w=windowOf(g,c);
      const different=await (research&&pictures.withinFilm||pictures.compare)(segment(benchmark.path,g.start,g.length),w);
      if(!await distinct(segment(benchmark.path,g.start,g.length),w,different,g.replay)||await pictures.duplicatesOriginal(w,retained)){
        stats.duplicates++;g.failed.push('与原片或保留镜头重复，或差异无法确认');return false;
      }
    }catch{if(c.asset.micro)fits.failed++;g.failed.push(c.asset.micro?'微调速后帧数或画面检查失败':'无法读取候选画面');return false}
    c.localOK=true;return true;
  }
  async function relocate(g,c){
    if(c.adjusted||c.asset.micro||c.asset.creatorAudio||!store.locate||c.max-c.min<8||store.controller.paused)return;
    const identity=[c.asset.id,c.min,c.max].join(':');
    if((g.relocated??=new Set()).has(identity))return;
    g.relocated.add(identity);
    try{
      const actions=await store.locate(c.asset,c.min,c.max+g.length,context.workspaceName);
      for(const trial of locatedCuts(g,c,actions,adapt).values()){
        if(trial.key===c.key||g.phConsumed?.has(trial.key)||g.tried?.has(trial.key)||skipCut(g,trial)||
           g.pending.some(x=>x.key===trial.key))continue;
        delete trial.localOK;delete trial.reposition;delete trial.evidence;
        trial.adjusted=true;trial.extra=true;
        g.pending.unshift(trial);research.report.relocated++;break;
      }
    }catch(err){defer(g,c,err.message)}
  }
  async function assess(g,c){
    if(stats.checked>=candidateLimit)return;
    if(g.creator){
      if(g.sourceRejected||skipCut(g,c)||!await verifiedFile(c.asset)||!await checkPicture(g,c))return;
      stats.checked++;
      const single={...g,choices:[c],approved:[],failed:[],candidateChecks:[]};
      try{
        await store.continuity.creator(context,single,false,1,async option=>option===c);
      }catch(e){defer(g,c,e.message);return}
      (g.candidateChecks??=[]).push(...single.candidateChecks);
      g.failed=g.failed.filter(s=>s!=='人物段待复核');
      if(single.sourceRejected){g.sourceRejected=true;g.pending=[]}
      if(single.approved.includes(c)){
        g.approved.push(c);stats.passed++;stats.creatorSegments.approved++;
      }else{
        g.failed.push(...single.failed);stats.rejected++;
      }
      recordCreator(g);
      return;
    }
    if(research){
      (g.phConsumed??=new Set()).add(c.key);
      if(c.reposition){await relocate(g,c);return}
    }
    if(!c.asset.creatorAudio&&!body.replacementPreview&&!c.prior&&!c.extra&&!c.evidenceTimes?.length&&c.max-c.min>=18&&store.locate){
      try{
        const actions=await store.locate(c.asset,c.min,c.max+g.length,context.workspaceName);
        let located=locatedCuts(g,c,actions,adapt);
        const focus=!located.size&&detailFor(g,c);
        if(focus){
          const detail=await store.locate(c.asset,c.min,c.max+g.length,context.workspaceName,focus);
          located=locatedCuts(g,c,detail,adapt);
          if(located.size)research.report.relocated++;
          else{g.failed.push('未找到能完整容纳的独立产品动作');return}
        }
        if(located.size){
          const [first,...alternates]=located.values();c=first;
          g.pending=alternates.concat(g.pending.filter(x=>!located.has(x.key)));
        }else if(v8&&actions.some(a=>a.evidenceTimes?.length===3)&&g.intent?.wholeAction){
          g.failed.push('可见动作起止无法完整放入目标时长，保留原镜头');return;
        }
      }catch(error){if(research||store.controller.paused){defer(g,c,error.message);return}}
    }
    if(smart&&g.approved.some(x=>x.key===c.key))return;
    if(skipCut(g,c)||g.relocate?.has(c.key))return;
    const cutKey=c.asset.id+'@'+c.pos;
    g.tried??=new Set();
    if(g.tried.has(cutKey))return;
    g.tried.add(cutKey);
    if(!await checkPicture(g,c)||stats.checked>=candidateLimit)return;
    stats.checked++;
    if(c.asset.creatorAudio){
      const normalize=text=>String(text).normalize('NFKC').replace(/[\p{P}\p{Z}\s]/gu,'').toLowerCase();
      if(!creatorFits(g.shots[0],c.asset)||normalize(c.asset.transcript)!==normalize(g.shots[0].text)||!c.asset.speech?.length||c.asset.speech.some(s=>s.end>c.asset.duration+.08)){
        g.failed.push('出镜整句或口型时间未对齐');return;
      }
    }
    const cut=cutFor(g,c);
    const cached=research&&await store.cached(cut);
    let reused=cached&&!cached.legacy;
    let record=reused?cached:await store.review(cut);
    if(research){
      const next=phSearch.resolveCached(cut,record);
      if(next&&!store.controller.paused){
        const previous=await store.cached(next.second);
        if(!previous)research.report.semantic++;
        reused=reused&&!!previous;
        record={...previous||await store.review(next.second),first:next.first};
      }
      if(reused)store.controller.stats.cacheHits++;
      research.receipt(g,c,record,reused?'cache':'review');
      if(record.decision&&phSearch.reject(record.decision)==='locate')await relocate(g,c);
    }
    if(record.deferred){
      defer(g,c,record.deferred);
      return;
    }
    g.history=g.history.filter(x=>x!==c);
    if(record.decision||!record.evidence){
      stats.rejected++;g.failed.push(record.decision||'动作证据不足');return;
    }
    c.evidence=record.evidence;c.legacy=false;
    g.approved.push(c);stats.passed++;
  }
  const checkedPairs=new Set();
  async function checkConflicts(){
    const ready=[];
    for(const g of groups)for(const c of [...g.approved,...g.history]){
      c.conflicts??=[];
      for(const prev of ready){
        if(prev.g===g||smart&&prev.g.start<g.end&&g.start<prev.g.end||c.conflicts.includes(prev.c.uid))continue;
        const pair=pairKey(c,prev.c);
        if(checkedPairs.has(pair))continue;
        checkedPairs.add(pair);
        const a=windowOf(g,c),b=windowOf(prev.g,prev.c);
        // Only escalate genuine, independently reviewed cross-source pairs.
        // Never override an overlap from the same underlying take.
        const replay=g.replay||prev.g.replay;
        const checkPair=replay||research&&process.env.SHOTFLOW_V11==='1'&&
          c.evidence&&prev.c.evidence&&a.file!==b.file&&c.interval.key!==prev.c.interval.key;
        if(repeatsSource(c.interval,new Map([[prev.c.interval.key,[prev.c.interval]]]))||
          !await distinct(a,b,await (pictures.withinFilm||pictures.compare)(a,b),checkPair,
            checkPair&&c.interval.key!==prev.c.interval.key&&
              (a.file!==b.file||g.replay&&prev.g.replay),[c,prev.c])){
          c.conflicts.push(prev.c.uid);prev.c.conflicts.push(c.uid);
        }
      }
      ready.push({g,c});
    }
  }
  // Inconclusive pairs remain blocked. Only ask for extra evidence when a
  // specific otherwise-viable cut needs that exact pair to be distinct.
  async function resolveNeededPair(){
    if(!pendingPairs.size||takeChecks.length>=12||store.controller.paused)return false;
    const prior=approved.map(a=>a.row);
    const trial=groups.map(g=>({...g,trial:g.approved.map(c=>({...c,
      conflicts:c.conflicts?.filter(id=>!pendingPairs.has(pairKey(c,{uid:id})))}))}));
    for(const row of adaptive.schedules(trial,total,band,'trial',0,prior,framework?Infinity:ph10.slotLimit(goal))){
      if(!row.pass||editor.missing(groups,row.picks).length||attempted.has(signature(row.picks))||
        rejectedWindow(row)||actionBoundaries.conflict(context.story,row.parts)||
        prior.some(other=>!qualifies(adaptive.estimate(row.parts,other.parts,band),band)))continue;
      for(const [key,{a,b,initial,pair:[c,d]}] of pendingPairs){
        if(![c,d].every(x=>row.parts.some(p=>p.c.uid===x.uid)))continue;
        pendingPairs.delete(key);
        try{
          const verdict=await store.continuity.separate(a,b,false);
          takeChecks.push({left:a.start,right:b.start,initial,structureChecked:initial==='duplicate',...verdict});
          if(verdict.different){
            c.conflicts=c.conflicts.filter(id=>id!==d.uid);
            d.conflicts=d.conflicts.filter(id=>id!==c.uid);
          }
        }catch(e){stats.comparisonDeferred=e.message;return false}
        return true;
      }
    }
    return false;
  }
  function update(){
    for(const g of groups){
      if(research&&!g.deferred)g.pending=phSearch.optionsFor(g);
      g.available=g.approved.concat(g.history);
      g.priorSet=g.approved.filter(c=>c.prior);
      g.reason=g.approved.length?undefined:g.deferred?'方舟待重试 · '+g.deferred:
        (process.env.SHOTFLOW_V11==='1'&&g.failed.length?
          require('./edit-choices').failureSummary(g.failed):g.failed[0])||g.reason||'暂无通过动作复核的素材';
    }
    const best=field=>(smart?adaptive.schedules(groups,total,{lower:0,upper:100,target:100},field):
      search(groups,total,{lower:0,upper:100,target:100},[],field))[0]?.frames||0;
    if(smart){
      const top=adaptive.schedules(groups,total,{lower:0,upper:100,target:100},'approved')[0];
      stats.verifiedFrames=top?.frames||0;
      covered=top?.parts||[];
      result.supply=capacity.supply(groups,covered,total,goal,band);
    }else if(strictLocal){
      const top=search(groups,total,{lower:0,upper:100,target:100},[],'approved')[0];
      stats.verifiedFrames=top?.frames||0;
      covered=top?.picks.flatMap((c,i)=>c?[{start:groups[i].start,end:groups[i].end,i,c}]:[])||[];
    }else stats.verifiedFrames=best('approved');
    stats.usableSourcesByWindow=groups.reduce((n,g)=>n+depthOf(g),0);
    stats.availableFrames=smart?stats.verifiedFrames:best('available');
    stats.newCoverageSeconds=seconds(Math.max(0,stats.verifiedFrames-best('priorSet')));
    stats.missingSeconds=seconds(Math.max(0,lo-stats.verifiedFrames));
    stats.pending=groups.reduce((n,g)=>n+g.pending.length,0);
    stats.service=store.controller.paused||groups.find(g=>g.deferred)?.deferred||'';
    if(research){
      research.refresh(groups);
      progress.measure(groups,phSearch.optionsFor,stats.verifiedFrames);
    }
    stats.requests={...store.controller.stats};
    result.gaps=groups.filter(g=>(!smart||g.variant==='full'||g.variant==='continuous')&&!g.locked&&(!g.approved.length||goal>1&&depthOf(g)<(g.creator?ph10.target(goal):ph10.depth(goal))))
      .map(g=>({start:g.start/30,end:g.end/30,brief:g.brief,...(g.creator?{creator:true,creatorKind:g.creatorKind}:{}),reason:g.reason||'需要不同来源的备用画面',alternatives:depthOf(g)}));
  }
  await report(3,'核对字幕样式及历史通过记录');
  await prepare(groups);
  await checkConflicts();update();
  if(localFirst)stats.localMatch={frames:stats.verifiedFrames,approved:stats.passed,remaining:stats.pending};
  if(measuring){
    const possible=groups.map(g=>g.creator&&!g.approved.length&&(g.featured||g.marker)&&g.failed.includes('人物段待复核')?
      {...g,pending:g.choices}:g);
    const baseFrames=Math.max(stats.verifiedFrames,capacity.replaceableFrames(possible,total,smart));
    Object.assign(band,require('./public/replacement-budget').compute(band.target,baseFrames,total));
    lo=band.lo;
    if(research){
      progress=require('./search-progress').searchProgress(research.report,total,lo,requested);
      progress.measure(groups,phSearch.optionsFor,stats.verifiedFrames);
    }
  }
  if(band.basis==='replaceable')stats.replacementBudget=band;
  if(estimateOnly&&!smart&&band.basis==='replaceable'){
    const best=search(groups,total,band,[],'approved')[0];
    return {total,source:ranges.describe(context,groups),matchedFrames:capacity.replaceableFrames(groups,total,smart),
      replacementBudget:band,minimumFrames:lo,verifiedFrames:stats.verifiedFrames,
      usableFrames:band.baseFrames,potentialFrames:band.baseFrames,projectedCount:best?.pass?1:0,
      missingSeconds:seconds(Math.max(0,lo-stats.verifiedFrames)),gaps:[]};
  }
  const phPlan=(limit,prior=approved.map(a=>a.row))=>{
    const focusBatch=efficient&&goal>1&&stats.verifiedFrames>=lo;
    if(focusBatch&&prior.length>=goal)return {queue:[],frames:0,route:0};
    const projection=phSearch.plan(groups,total,band,prior,goal,groups.length,
      {fresh:progress.phase()==='fresh',shortage:research.report.insufficient,focusBatch,story:context.story,
       skip:localFirst?row=>attempted.has(signature(row.picks))||rejectedWindow(row):undefined});
    if(focusBatch)limit=Math.min(limit,3);
    // A good cut can be a few frames short. First test whether one complete
    // extra shot would unlock a deliverable, keeping approved shots in place.
    if(process.env.SHOTFLOW_V11==='1'&&limit>0&&!research.report.insufficient&&
       stats.verifiedFrames<lo&&lo-stats.verifiedFrames<=300){
      const additions=projection.queue.filter(t=>!covered.some(p=>p.start<t.g.end&&p.end>t.g.start));
      const shortest=priorityReview.route(groups,additions,total,band,approved.map(x=>x.row),goal);
      if(shortest.length&&shortest.length<=3)return {...projection,queue:shortest.slice(0,limit),route:shortest.length};
    }
    if(localFirst&&goal===1)limit=Math.min(limit,Math.max(1,projection.route||0),3);
    const queue=progress.select(projection,covered,stats.verifiedFrames,limit);
    if(process.env.SHOTFLOW_V11==='1'&&projection.route&&stats.verifiedFrames<lo){
      const path=queue.filter(t=>t.onPath||t.g.pin);
      if(path.length)return {...projection,queue:path};
    }
    return {...projection,queue};
  };
  const focused=limit=>research?phPlan(limit).queue:stats.verifiedFrames>=lo&&requested>1?
    priorityReview.batchFocus(groups,total,band,approved.map(a=>a.row),goal,limit):
    priorityReview.focus(groups,total,stats.verifiedFrames,lo,depth,limit);
  const pathFor=queue=>priorityReview.route(groups,queue,total,band,approved.map(a=>a.row),goal);
  const singleGain=(parallel=1)=>!research&&v8&&approved.length&&stats.verifiedFrames<lo&&stats.checked<candidateLimit?
    priorityReview.continuationPlan(groups,total,band,approved.map(a=>a.row),goal,1,parallel):[];
  let screened=false;
  async function screenShortage(){
    if(screened||!v8||stats.verifiedFrames>=lo||!estimateOnly&&body.verifiedOnly||!pictures.duplicatesOriginal)return;
    screened=true;
    // A replacement can already appear elsewhere, even in a locked scene.
    // Rerank after duplicates. Move long takes to the relocation queue rather
    // than eliminating all other possible positions from the same source.
    const checked=new Set();
    const verify=async({g,c})=>{
      checked.add(c);
      try{
        const proposed=windowOf(g,c);
        const atCut=!research&&!c.asset.micro&&pictures.compare?
          await pictures.compare(segment(benchmark.path,g.start,g.length),proposed):'different';
        if(atCut==='different'&&!await pictures.duplicatesOriginal(proposed,retained)){
          // Local estimates must not bank the same picture twice. These
          // provisional edges are ignored by the final pixel review.
          if(pictures.withinFilm)for(const part of covered){
            if(part.start<g.end&&g.start<part.end||!part.c.uid)continue;
            if(await pictures.withinFilm(proposed,windowOf(groups[part.i],part.c))!=='different'){
              (c.forecastConflicts??=[]).push(part.c.uid);
            }
          }
          return;
        }
        if(c.max-c.min>=30&&!c.evidenceTimes?.length&&!c.extra&&store.locate){
          (g.relocate??=new Set()).add(c.key);
        }else g.pending=g.pending.filter(x=>x!==c);
        g.failed.unshift(atCut==='different'?'该剪点在原片其他位置已出现，优先检查不同画面':'该剪点与原片重复或差异无法确认');
        if(!g.approved.length)g.reason=g.failed[0];
        stats.duplicates++;director.originalDuplicates++;
      }catch{/* The full comparison in assess remains mandatory. */}
    };
    director.originalDuplicates=0;
    for(let pass=0;pass<3&&checked.size<16;pass++){
      const list=[...singleGain(),...focused(8)].filter((x,i,a)=>!checked.has(x.c)&&a.findIndex(y=>y.c===x.c)===i)
        .slice(0,16-checked.size);
      if(!list.length)break;
      const before=director.originalDuplicates;
      for(let i=0;i<list.length;i+=2)await Promise.all(list.slice(i,i+2).map(verify));
      if(director.originalDuplicates===before&&!list.some(x=>x.c.forecastConflicts?.length))break;
    }
    if(director.originalDuplicates)update();
  }
  await screenShortage();
  const prioritySummary=prior=>{
    const joint=research&&phPlan(24,prior);
    const single=singleGain();
    const queue=joint?joint.queue:single.concat(focused(8).filter(x=>!single.some(y=>y.c===x.c)));
    const batchSearch=stats.verifiedFrames>=lo&&requested>1;
    const route=batchSearch?[]:single.length?single:pathFor(queue);
    return {...priorityReview.summary(groups,queue,route),batchSearch,depth,...(joint?{projectedRoute:joint.route,projectedFrames:joint.frames}:{}),originalDuplicates:director.originalDuplicates||0};
  };
  async function pack(rows){
    const checked=await require('./batch-pictures').pack({groups,rows,approved,goal,total,benchmark,story:context.story,pictures,band,attempted});
    if(research)research.report.picturePlan={...checked.stats,planned:approved.length+checked.picks.length};
    return checked.picks;
  }
  const frameRun=require('./framework-run');
  const supply=framework?frameRun.supplyBound(groups,total):undefined;
  const localCeiling=supply?.frames??total;
  const localGap=framework&&frameRun.gapMessage(supply,lo);
  if(framework)stats.supplyBound=supply;
  if(estimateOnly){
    const prior=approved.map(a=>a.row);
    const subset=(efficient||framework)&&pictures.detail?stats.verifiedFrames>=lo&&requested>prior.length?
      await pack(adaptive.shortlist(groups,total,band,requested-prior.length,prior)):[]:undefined;
    const forecast=groups.map(g=>g.creator&&g.awaitingChoices?.length?{...g,pending:g.awaitingChoices}:g);
    const estimate=capacity.capacity(forecast,total,band,requested,prior,subset);
    const plannedRows=subset&&prior.concat(subset);
    if(framework)require('./framework-run').remember(body.planId,subset);
    return {...estimate,source:ranges.describe(context,groups),...(framework?{localCeiling,supplyBound:supply,stopReason:localGap||(
        estimate.projectedCount<requested&&estimate.verifiedFrames<lo?
          '已复核可用 '+(estimate.verifiedFrames/30).toFixed(2)+' 秒，距每条要求还差 '+((lo-estimate.verifiedFrames)/30).toFixed(2)+' 秒，优先复核库内候选':undefined)}:{}),
      ...(framework?{editMenu:require('./edit-choices').menu(groups)}:{}),
      matchedFrames:estimate.usableFrames,reviewableFrames:Math.max(estimate.usableFrames,research?.report.ceilingFrames||0),replacementBudget:stats.replacementBudget,
      priority:v8?prioritySummary(plannedRows):undefined,micro:fits,...(research?{phSearch:research.report}:{}),
      pendingStoryCount:context.story?.filter(x=>x.deferred).length||0};
  }
  if(framework&&localGap){
    stats.localCeiling=localCeiling;
    stats.stopReason=localGap;
    if(pipeline){pipeline.phase='待补料或核对';pipeline.remainingSeconds=null;pipeline.shortage=goal-tasks.length}
    stats.timing={prepareMs:Date.now()-startedAt};
    stats.requests={...store.controller.stats};
    await report(98,localGap,result);
    return result;
  }
  if(v8)await report(7,research?.report.insufficient?
    '当前候选最多覆盖 '+seconds(research.report.ceilingFrames)+' 秒，低于下限 '+seconds(lo)+' 秒，优先查找缺失动作并准备检查版':
    '已核对历史动作和可用画面，正在组合当前批次',result);
  const started=Date.now();
  stats.timing={localAndActionMs:0,recoveryMs:0,prepareMs:Date.now()-startedAt,precheckMs:0,finalReviewMs:0};
  const strictVisits=new Map();
  const sourceCount=()=>groups.reduce((sum,g)=>sum+depthOf(g),0);
  let nextProjection;
  async function scan(round,lastLook,closer){
    const scanStart=Date.now();
    if(pipeline)pipeline.phase=closer?'优先贴近目标时长':stats.verifiedFrames>=lo&&goal>1?'寻找批量差异':'复核缺口素材';
    // A splice rejection can remove a previously verified window. Screen
    // the new shortage locally before sending its backups to the model.
    await screenShortage();
    const list=groups.filter(g=>g.pending.length&&depthOf(g)<depth)
      .sort((a,b)=>Number(!b.approved.length)-Number(!a.approved.length)||
        (!smart&&(strictVisits.get(a)||0)-(strictVisits.get(b)||0))||b.needs.length-a.needs.length||b.length-a.length);
    // Spend the existing review budget on complete windows with a measured
    // marginal gain before spending it on extra takes for already filled slots.
    const batchSearch=v8&&stats.verifiedFrames>=lo&&requested>1;
    const projection=!closer&&research&&(nextProjection||phPlan(Math.min(18,candidateLimit-stats.checked)));
    nextProjection=undefined;
    if(projection){
      if(projection.focused)research.report.focusedWaves=(research.report.focusedWaves||0)+1;
      research.report.projectedFrames=projection.frames;
      research.report.route=projection.route;
    }
    const ranked=closer|| (projection?projection.queue:lastLook||(v8?focused(Math.min(batchSearch?Math.min(8,3+requested-tasks.length):8,candidateLimit-stats.checked)):[]));
    const route=!closer&&!research&&!lastLook&&!batchSearch?pathFor(ranked):[];
    const parallel=Math.min(store.controller.limit,3,goal-tasks.length,candidateLimit-stats.checked);
    const shorter=!closer&&!lastLook?singleGain(Math.max(1,parallel)):[];
    const queue=strictLocal?require('./joint-planner').reviewRoute(groups,total,band,approved.map(a=>a.picks),attempted,depth):
      shorter.length?shorter:route.length?route:ranked;
    const guided=queue.length>0;
    const usage=new Map();
    if(smart){
      const ranks=new Map(list.map(g=>[g,capacity.priority(g,covered)]));
      list.sort((a,b)=>ranks.get(b)-ranks.get(a)||a.start-b.start);
    }
    // Strict mode previously reviewed three alternatives at once for
    // every open shot. First give different shots a chance to add footage.
    const strictWave=Math.max(12,Math.min(24,Math.ceil(stats.missingSeconds/1.5)+goal));
    for(const g of list){
      if(strictLocal||research||guided||!smart&&queue.length>=strictWave)break;
      if(!smart&&stats.verifiedFrames<lo&&g.approved.length&&list.some(x=>!x.approved.length))continue;
      if(smart){
        if(stats.checked+queue.length>=candidateLimit||queue.length>=Math.min(24,Math.max(12,Math.ceil(stats.missingSeconds/1.5)+2*(requested-tasks.length))))break;
        if(g.variant==='split'&&round===1&&list.some(r=>r.variant==='full'&&!r.approved.length&&r.action===g.action&&r.pending.length))continue;
        const score=c=>c.score-(usage.get(c.asset.id)||0)*16-
          (g.approved.some(p=>p.interval.key===c.interval.key)?25:0)+
          (c.evidenceTimes?.length===3?8:0);
        if(stats.verifiedFrames<lo&&g.approved.length&&list.some(h=>!h.approved.length&&h.pending.length))continue;
        g.pending.sort((a,b)=>score(b)-score(a));
      }
      const origins=new Set();
      const front=[];
      for(const c of g.pending){
        if(origins.has(c.interval.key))continue;
        origins.add(c.interval.key);front.push(c);
        if(smart)usage.set(c.asset.id,(usage.get(c.asset.id)||0)+1);
        // Once the primary interval is covered, compare backups from distinct takes.
        if(front.length>=(smart&&round>1&&goal>1&&stats.verifiedFrames>=lo&&depthOf(g)+1<depth?2:1)||
          smart&&stats.checked+queue.length+front.length>=candidateLimit)break;
      }
      if(!smart&&front.length)strictVisits.set(g,(strictVisits.get(g)||0)+1);
      for(const c of front)queue.push({g,c});
    }
    // Keep local checks running as slots free up. The shared governor
    // still throttles network requests and manages retry/backoff.
    let cursor=0,done=0,lastReport=-2;
    stats.activeRound={round,total:queue.length,done:0,before:stats.verifiedFrames,guided};
    const checkedBefore=stats.checked;
    const worker=async()=>{
      while(cursor<queue.length&&!store.controller.paused){
        const {g,c}=queue[cursor++];
        const idx=g.pending.indexOf(c);
        if(idx<0){done++;continue}
        g.pending.splice(idx,1);
        if(research)research.report.active=[g.start,g.end];
        (g.assessedOrigins??=new Set()).add(c.interval.key);
        if(done-lastReport>=2){
          lastReport=done;
          await report(10+Math.round(43*(1-(1-done/queue.length*.45)*Math.pow(.55,round-1))),
            '第 '+round+' 轮'+(batchSearch?'核对新增位置和不同来源':guided?'优先复核可补缺口的动作':'动作复核')+' · 本轮 '+done+'/'+queue.length+
            ' · 累计复核 '+stats.checked+' 个 · 可组合 '+seconds(stats.verifiedFrames)+' 秒 / 下限 '+seconds(lo)+' 秒',result);
        }
        await assess(g,c);stats.activeRound.done=++done;
      }
    };
    await Promise.all(Array.from({length:Math.min(store.controller.limit,queue.length)},worker));
    await checkConflicts();update();
    stats.timing.localAndActionMs+=Date.now()-scanStart;
    stats.lastGainSeconds=seconds(stats.verifiedFrames-stats.activeRound.before);
    if(guided&&director)director.waves.push({round,batchSearch,checked:stats.checked-checkedBefore,
      gainFrames:stats.verifiedFrames-stats.activeRound.before,finalLook:!!lastLook,
      targets:queue.map(({g,c,gain})=>[g.start,g.end,gain,c.asset.id,c.pos])});
    if(research){
      delete research.report.active;
      await research.checkpoint();
    }
    delete stats.activeRound;
    return done;
  }
  let planned=[];
  // Only an explicit "keep every file" run compares candidates against
  // check copies. Don't compare the same failed timeline on every search wave.
  const conflictsWithChecks=new Set();
  async function passesSavedChecks(row,line){
    if(!preserved.length)return true;
    const key=signature(row.picks);
    if(conflictsWithChecks.has(key))return false;
    const sample=creatorClock.comparisonLine(line,creatorClock.fromRow(row.parts),undefined,band);
    for(const prev of continuation.preservedLines){
      const diff=await pictures.detail(prev,sample,band);
      if(qualifies(diff,band))continue;
      conflictsWithChecks.add(key);
      if(row.pass){
        const report=stats.checkConflicts??={blocked:0,maxFrames:0};
        report.blocked++;
        report.maxFrames=Math.max(report.maxFrames,diff.frames||0);
      }
      return false;
    }
    return true;
  }
  async function choose(){
    const rejected=new Set();
    const tries=smart?(planned.length&&approved.length?2:1):6;
    for(let seed=0;seed<tries;seed++){
      if(smart&&seed)planned=[];
      const prior=approved.map(x=>x.row);
      if(smart&&!planned.length){
        planned=adaptive.shortlist(groups,total,band,goal-approved.length,prior,attempted);
        if(framework&&context.preferredPlans?.length){
          const order=new Map(context.preferredPlans.map((key,i)=>[key,i]));
          planned.sort((a,b)=>(order.get(a.key)??Infinity)-(order.get(b.key)??Infinity));
        }
        if((efficient||framework)&&pictures.detail&&goal>1){
          const first=await pack(planned);
          planned=first.concat(planned.filter(r=>!first.includes(r)));
        }
      }
      if(fast){
        pipeline.planned=research?.report.picturePlan?Math.max(approved.length,research.report.picturePlan.planned):
          adaptive.jointSelection(groups,planned,prior,goal,band).length;
        const count=pipeline.planned-approved.length;
        for(const slot of pipeline.slots.filter(s=>!s.id&&!s.resumed).slice(0,count))if(slot.stage==='待规划')slot.stage='已预排';
      }
      const options=smart?planned:search(groups,total,band,approved.map(a=>a.picks),'approved',seed+approved.length);
      const counts=smart?adaptive.slotCounts(prior):null;
      for(const row of options){
        if(!row.pass||editor.missing(groups,row.picks).length||rejectedWindow(row))continue;
        if(smart&&!adaptive.canUse(groups,row,counts,framework?Infinity:ph10.slotLimit(goal),band))continue;
        if(smart&&prior.some(other=>!qualifies(adaptive.estimate(row.parts,other.parts,band),band)))continue;
        const key=signature(row.picks);
        if(attempted.has(key)||rejected.has(key))continue;
        if(v8&&actionBoundaries.conflict(context.story,row.parts)){rejected.add(key);continue}
        const line=timeline(groups,row.picks,benchmark,total),details=[];
        const sample=creatorClock.comparisonLine(line,creatorClock.fromRow(row.parts),undefined,band);
        if(framework&&!qualifies(await pictures.detail(originalLine,sample,band),band,'original')){
          attempted.add(key);stats.originalRepeatRejected=(stats.originalRepeatRejected||0)+1;continue;
        }
        for(const a of approved){
          const d=await pictures.detail(a.line,sample,band);
          if(!qualifies(d,band))break;
          details.push(d);
        }
        if(details.length===approved.length&&await passesSavedChecks(row,line)){
          if(smart)planned=planned.filter(r=>r.key!==key);
          return {row,key,line,details};
        }
        rejected.add(key);
      }
      if(stats.verifiedFrames<lo)break;
    }
  }
  const nextSlot=()=>pipeline?.slots.find(s=>!s.id&&!s.resumed&&!s.exhausted);
  // Keep at most one already-rendered, non-blocking diagnostic in reserve.
  // It has no slot until the eligible queue is exhausted.
  let reserve;
  async function dropReserve(){
    if(!reserve)return;
    const old=reserve;reserve=undefined;
    await cache.discard?.(old.task);
  }
  async function emit({row,key,line,details=[]},diagnostic=false){
    attempted.add(key);
    const slot=nextSlot();
    if(fast&&!slot)return;
    const number=slot?.version??tasks.length+previews.length+1;
    const plan=smart?adaptive.buildPlan(groups,row.picks,matched,total):materialize(groups,row.picks);
    const clock=creatorClock.fromRow(row.parts||[]);
    const reviewContext=clock.reviewContext(context);
    for(const shot of plan){
      if(!shot.keepOriginal)continue;
      const g=groups.find(group=>group.start===shot.actionGroup);
      if(!g?.locked&&g?.approved.length)shot.matchReason='为贴近本次替换目标及差异要求，保留完整原画';
    }
    const {hash}=require('./production-v9');
    const planHash=fast&&hash(['approved-recut-9.1-guarded',require('./caption-boundaries').rule,require('./review-timing').RULE,require('./playback-policy').rule,cache.model,benchmark.id,benchmark.sourceFingerprint,context.materialScope,
      context.referenceTitle?.key,context.subtitleRegion,context.story,context.productionScenes.map(s=>[s.start,s.end,s.text,s.captionText]),
      locked.map(s=>s.sourceRange),total,band,body.resolution,diagnostic,approved.map(a=>a.row.parts.map(p=>[p.start,p.end,p.origin])),
      row.parts.map(p=>[p.start,p.end,p.c.key,p.c.asset.signature,p.c.asset.replay?.key,...(p.c.asset.replay?.decisionId?[p.c.asset.replay.decisionId]:[]),groups[p.i].intent,
        groups[p.i].cues.map(q=>[q,cache.subtitleStyles.get(styleKey(q))])])]);
    if(planHash&&diagnostic){
      const same=continuation?.checks?.find(t=>!preserved.some(p=>p.id===t.id)&&t.planHash===planHash&&t.diagnosticPreview&&t.splice&&t.continuity&&!t.splice.deferred&&!t.continuity.deferred&&t.continuity.technical===true);
      if(same&&!deliveryFault(same)&&same.outputDigest&&await require('./accepted-recut').digest(same.output).catch(()=>null)===same.outputDigest&&
         (await fs.stat(same.manifest).catch(()=>null))?.isFile()&&(await fs.stat(same.audit).catch(()=>null))?.isFile()){
        previews.push({...same,versionNumber:number});stats.previewReused=true;
        Object.assign(slot,{id:same.id,stage:'检查版',percent:same.replacementCoverage.actualPercent,reason:'与上次方案一致，复用检查版'});
        pipeline.finished++;live.refresh();
        return;
      }
    }
    const validate=async parts=>{
      const expected=line.filter(x=>x.replaced);
      for(const part of parts){
        const x=expected.find(x=>x.start<=part.start&&x.end>=part.end);
        if(Boolean(x)!==Boolean(part.item)||x&&(x.file!==part.item.asset.path||
          x.sourceStart+part.start-x.start!==Math.round(part.item.sourceStart*30)))throw Error('复核后的选区发生变化，需重新组合');
      }
      if(parts.at(-1).end!==total||parts.filter(p=>p.item).reduce((n,p)=>n+p.end-p.start,0)!==row.frames)
        throw Error('渲染时间线与复核帧数不一致');
    };
    const finalPairs=[];
    const after=async(output,coverage)=>{
      const actual=creatorClock.comparisonLine(line,clock,output,band);
      if(framework){
        const d=await pictures.detail(originalLine,actual,band);
        if(!qualifies(d,band,'original'))throw Error('合成后与原片画面重复度超限，重新排片');
        if(coverage)Object.assign(coverage,{originalRepeatPercent:d.repeatPercent,distinctOriginalFrames:d.frames,totalFrames:total,pairCount:approved.length});
      }
      for(const [i,a] of approved.entries()){
        const d=await pictures.detail(a.actual,actual,band);
        if(!qualifies(d,band))throw Error('输出后画面差异不足，重新排片');
        finalPairs.push({left:tasks[i]?.versionNumber??i+1,right:number,...d});
      }
      for(const prev of continuation?.preservedLines||[]){
        if(!qualifies(await pictures.detail(prev,actual,band),band))throw Error('与已保存的检查版差异不足，请重新排片');
      }
      if(framework&&coverage&&finalPairs.length){
        coverage.maxPairRepeatPercent=Math.max(...finalPairs.map(d=>d.repeatPercent));
        coverage.minPairDifferenceFrames=Math.min(...finalPairs.map(d=>d.frames));
      }
      return finalPairs;
    };
    const renderStart=Date.now();
    stats.renderAttempts=(stats.renderAttempts||0)+1;
    const safeEdges=[...new Set((row.parts||[]).flatMap(p=>groups[p.i].safeEdges||[]))].sort((a,b)=>a-b);
    const setStage=async(stage,message)=>{
      if(!slot)return;
      slot.stage=stage;pipeline.phase=stage;live.refresh();
      if(stage==='AI 预审')slot.precheck='进行中';
      await report(58+Math.floor(36*(tasks.length+previews.length)/requested),'版本 '+number+' · '+message,result);
    };
    const proofFlags=new Map();
    for(const p of row.parts||[]){
      if(p.c.evidence?.creator){
        proofFlags.set(p.start,{currentClaim:{text:p.c.asset.transcript||'',kind:'creator',creatorKind:p.c.evidence.creator.kind}});
        continue;
      }
      const intent=groups[p.i].intent;
      if(intent?.checks?.includes('waterProof'))proofFlags.set(p.start,{waterProof:true,...(p.c.asset.replay?.decisionId?{decisionId:p.c.asset.replay.decisionId}:{})});
      if(intent?.kind==='compare')proofFlags.set(p.start,{compareProof:true});
      if(groups[p.i].captionRepairs)proofFlags.set(p.start,{...proofFlags.get(p.start),captionRepairs:groups[p.i].captionRepairs});
      // Only the pipeline with a rendered timeline can attach per-cut claims.
      if((fast||framework)&&process.env.SHOTFLOW_V11==='1'){
        const text=groups[p.i].shots.map(s=>s.text).filter(Boolean).join('');
        proofFlags.set(p.start,{...proofFlags.get(p.start),currentClaim:{text,goal:intent?.goal,kind:intent?.kind,
          ...(groups[p.i].lessonRule?{lessonRule:groups[p.i].lessonRule}:{})}});
      }
    }
    const preview=fast&&row.frames?async(edits,renderWindow)=>{
      await cache.checkSpace?.();
      await setStage('AI 预审','正在检查前后人物、动作和字幕');
      for(const e of edits)Object.assign(e,proofFlags.get(clock.ref(e.start)));
      const preStarted=Date.now();
      const trial=enforceCuts(await store.continuity.preview(reviewContext,edits,renderWindow,safeEdges.map(clock.out),!!body.verifiedOnly));
      stats.timing.precheckMs+=Date.now()-preStarted;
      pipeline.prechecks+=trial.intervals.length;
      pipeline.precheckHits+=trial.hits||0;
      slot.precheck=trial.passed?'通过':trial.deferred?'待复核':'未通过';
      slot.trialCount=(slot.trialCount||0)+1;
      slot.reason=trial.reason;
      return trial;
    }:undefined;
    const beforeFull=fast?async()=>{
      await cache.checkSpace?.();
      slot.fullAttempts=(slot.fullAttempts||0)+1;
      pipeline.fullAttempts++;
      // Only relevant if encoding itself throws and there is no file to keep.
      if(!framework&&slot.fullAttempts>=pipeline.perVersionLimit)slot.exhausted=true;
      await setStage('合成中','正在复用已编码片段并合成 MP4');
    }:undefined;
    const usedClip=fast?hit=>{
      if(hit)pipeline.reused++;else pipeline.encoded++;
      if(slot){slot.reused=(slot.reused||0)+Number(hit);slot.segments=(slot.segments||0)+1}
      live.refresh();
    }:undefined;
    const produce=async(proxy,priorTrial)=>{
      finalPairs.length=0;
      const replays=row.picks.filter(c=>c?.asset.replay||c?.asset.micro).map(c=>c.asset);
      const reviewedOverlays=require('./local-overlay').approved(row.parts||[]);
      const task=await render(plan,{validate,after,clock,safeEdges,replays,reviewedOverlays,diagnostic:diagnostic||proxy||!!priorTrial,details,adaptive:smart,
        preview:priorTrial?undefined:preview,priorTrial,beforeFull,usedClip},async(f,message)=>report(58+Math.floor(34*(tasks.length+previews.length+f)/requested),
        '已通过 '+tasks.length+'/'+requested+' 条 · '+message));
      if(task.trialOnly)return task;
      if(v8)task.microFits=row.parts.filter(p=>p.c.asset.micro).map(p=>({start:p.start,end:p.end,
        input:p.c.asset.micro.frames,speed:p.c.asset.micro.speed}));
      if(planHash){
        task.planHash=planHash;
        task.reusedFrames=row.parts.reduce((n,p)=>n+(p.c.asset.replay?p.end-p.start:0),0);
        if(diagnostic||firstOnly)task.outputDigest=await require('./accepted-recut').digest(task.output).catch(()=>null);
      }
      if(v8){
        task.safeEdges=safeEdges.map(clock.out);
        const changes=require('./caption-repair').applied(row.parts||[],groups,clock);
        if(changes.length)task.captionRepairs=changes;
        task.reviewedExceptions=(row.parts||[]).flatMap(p=>p.c.asset.replay?.decisionId?
          [{id:p.c.asset.replay.decisionId,start:p.start,end:p.end}]:[]);
        if(fast){
          task.pipelineVersion=9;task.versionNumber=number;
          await setStage('成片复审','正在核对实际成片与全片顺序');
        }else await report(58+Math.floor(36*(tasks.length+1)/requested),'第 '+stats.renderAttempts+' 次组片 · 复审切点与全片顺序',result);
        if(proofFlags.size){
          const record=JSON.parse(await fs.readFile(task.manifest,'utf8'));
          for(const p of record.timeline)if(p.sourceId)Object.assign(p,proofFlags.get(p.refStart??Math.round(p.start*30)));
          await fs.writeFile(task.manifest,JSON.stringify(record,null,2));
        }
        const finalStarted=Date.now();
        const review=priorTrial?.deferred?{passed:false,deferred:true,reason:priorTrial.reason,intervals:[],requests:0,hits:0}
          :await store.continuity.review(reviewContext,task,reviewContext.story,!!body.verifiedOnly);
        stats.timing.finalReviewMs+=Date.now()-finalStarted;
        task.continuity={...enforceCuts(review),repairs:[...repairs]};
        if(jointPreview||fast)task.manualExport=true;
        const manifest=JSON.parse(await fs.readFile(task.manifest,'utf8'));
        await fs.writeFile(task.manifest,JSON.stringify({...manifest,safeEdges:task.safeEdges,continuity:task.continuity,pipelineVersion:task.pipelineVersion},null,2));
      }
      return task;
    };
    // V9 renders only short cut windows for the trial, regardless of final resolution.
    const proxy=v8&&!fast&&!diagnostic&&body.resolution==='1080'&&!jointPreview;
    let task=await produce(proxy);
    if(proxy&&task.continuity.passed)task=await produce(false);
    const recordSlot=()=>{
      if(!slot)return;
      slot.stage=require('./public/delivery').status(task);
      if(fast)for(const g of groups)delete g.preferred;
      slot.reusedFrames=task.reusedFrames||0;
      slot.id=task.id;slot.percent=task.replacementCoverage?.actualPercent;
      slot.score=task.continuity?.score;
      slot.reason=task.splice?.reason||task.continuity?.reason;
      slot.missingSeconds=seconds(Math.max(0,lo-row.frames));
      pipeline.finished++;live.refresh();
    };
    const retainCheck=async()=>{
      if(reserve)await dropReserve();
      if(task.trialOnly)task=await produce(false,task.splice);
      task.diagnosticPreview=true;previews.push(task);recordSlot();
      await report(58+Math.floor(39*(tasks.length+previews.length)/requested),'检查版已保存',result);
    };
    stats.renderMs=(stats.renderMs||0)+Date.now()-renderStart;
    if(v8){
      const review=clock.repair(task.trialOnly?task.splice:task.continuity);
      if(!review.passed){
        for(const r of [...review.intervals||[],review.overall]){
          if(r?.dispute)director.disputes.push({frame:r.issueFrame,stage:task.trialOnly?'预审':'终审',reason:r.dispute});
        }
        task.diagnosticPreview=true;
        const fault=reviewFault(review);
        const bypass=qualityFirst&&!review.deferred&&row.frames>0&&(!diagnostic||fault);
        if(bypass){
          pipeline.rejectedCuts=(pipeline.rejectedCuts||0)+1;
          if(fault)pipeline.blockedCuts=(pipeline.blockedCuts||0)+1;
          if(task.trialOnly)pipeline.skippedEncodes=(pipeline.skippedEncodes||0)+1;
          rememberWindow(row,review);
        }
        const moveOn=async()=>{
          if(!task.trialOnly){
            if(fault)await cache.discard?.(task);
            else{
              await dropReserve();
              reserve={task,slot,save:retainCheck};
            }
          }
          slot.stage='切换方案';
          slot.reason=fault||review.reason||'未通过复审';
          await report(60,slot.reason.slice(0,80)+'，优先尝试其他达标方案',result);
          return 'retry';
        };
        if(diagnostic&&!task.trialOnly)stats.diagnosticAttempts=(stats.diagnosticAttempts||0)+1;
        if(!framework&&!bypass&&fast&&!task.trialOnly&&slot.fullAttempts>=pipeline.perVersionLimit){
          await retainCheck();
          slot.reason='本条已合成 '+slot.fullAttempts+' 次，保留检查版';
          return;
        }
        // Only the post-search diagnostic path enters here below the frame floor.
        // Keep the strongest failed MP4 with its evidence instead of repeatedly
        // rendering weaker, mathematically undeliverable copies of the same slot.
        if(!bypass&&diagnostic&&fast&&!research&&row.frames<lo&&!review.deferred&&row.frames){
          stats.shortfallReviews=(stats.shortfallReviews||0)+1;
          if(!task.trialOnly||stats.shortfallReviews>=3){
            stats.stopReason='已保留检查版，未达替换下限且衔接未通过，等待补料';
            await retainCheck();
            if(previews.at(-1)?.continuity?.deferred)stats.service=previews.at(-1).continuity.reason;
            return;
          }
        }
        if(review.deferred||!row.frames||!bypass&&diagnostic&&stats.diagnosticAttempts>=3){
          if(!review.deferred&&row.frames)stats.stopReason='检查版三次组片后仍有未通过的区间，已暂停重复渲染';
          await retainCheck();
          if(review.deferred)stats.service=review.reason;
          return;
        }
        const starts=repairTargets(review,row.parts);
        const isolated=!starts.size&&isolatedEdit(review,row.parts);
        if(isolated)starts.add(isolated.part.start);
        const affected=[];
        if(!starts.size){
          if(bypass){
            const issue=review.intervals.find(r=>!r.passed)||review.overall;
            repairs.push({versionNumber:number,stage:task.trialOnly?'预审':'终审',at:issue?.at,start:issue?.start,end:issue?.end,
              score:issue?.score,veto:issue?.veto,reason:issue?.reason||review.reason,action:'跳过当前组合'});
            return moveOn();
          }
          await retainCheck();return;
        }
        for(const p of row.parts.filter(p=>starts.has(p.start))){
          const g=groups[p.i];
          g.revisions=(g.revisions||0)+1;
          if(!bypass&&fast&&g.revisions<=2){slot.repairs++;pipeline.repairs++}
          g.blockedSources??=new Set();g.blockedSources.add(p.origin);
          // The two backup attempts are per output. Save unused alternatives
          // for the next delivery, never the failed origins.
          const clean=c=>!g.blockedSources.has(c.interval.key);
          if(bypass&&g.revisions===3&&!g.pin){
            g.heldAlternatives={approved:g.approved.filter(clean),pending:g.pending.filter(clean),history:g.history.filter(clean)};
          }
          const allowed=c=>g.revisions<3&&clean(c);
          g.approved=g.approved.filter(allowed);
          g.history=g.history.filter(allowed);
          const trial=!g.pin&&(isolated||fault==='动作截断')&&g.revisions===1?entryCut(g,p.c):null;
          affected.push(g);
          g.pending=g.pending.filter(allowed);
          if(trial&&!g.approved.length&&!skipCut(g,trial))g.pending.unshift(trial);
          const failure=review.intervals.find(x=>!x.passed&&x.targets?.includes(p.start))||isolated?.failed||review.overall;
          const reason=failure?.reason||review.reason;
          g.failed.unshift('成片连贯性未通过 · '+reason);
          // Try a different cut now, but do not blacklist a source across jobs
          // solely on a self-contradictory verdict. It is still NOT approved.
          const cutFailure=failure?.dispute?'disputed':isolated?'isolated':failure?.origin==='edit'?'edit':undefined;
          const original=p.c.asset.replay?.source;
          const source=original?.sourceId??originCut(p.c)[0];
          const sourceFrame=original?Math.round(original.sourceStart*30):originCut(p.c)[1];
          if(cutFailure)skipped.add(cutId(p.start,p.end,source,sourceFrame));
          repairs.push({versionNumber:number,stage:task.trialOnly?'预审':'终审',sourceFrame,cutFailure,lessonRule:g.lessonRule,playbackRule:require('./playback-policy').rule,reviewRule:require('./review-timing').RULE,manualReferenceChecked:true,
            denseReview:!!p.c.asset.replay?.decisionId&&!!context.motionRechecks?.some(r=>r.id===p.c.asset.replay.decisionId),uncertain:failure?.uncertain,correction:failure?.correction,dispute:failure?.dispute,advisory:failure?.advisory,
            start:p.start/30,end:p.end/30,reason,score:failure?.score,veto:failure?.veto,at:failure?.at,attempt:g.revisions,
            voiceoverRule:!g.music&&!p.c.asset.creatorAudio?require('./voiceover-policy').rule:undefined,
            action:g.revisions>=3?'恢复原画':'寻找完整替代',source});
        }
        if(bypass){
          // Keep alternatives in the normal targeted search, but never wait
          // for new AI calls while another approved combination is ready.
          // Changing the approved sets must invalidate old preplanned picks.
          for(const g of affected){
            const entry=repairs.findLast(x=>x.start===g.start/30);
            entry.action=g.approved.length?'改用已审备选':g.pending.length?'优先其他组合，缺额再补审':'恢复原画';
          }
          planned=planned.filter(r=>r.parts.every(p=>groups[p.i].approved.includes(p.c))&&!rejectedWindow(r));
          update();
          return moveOn();
        }
        // Unchanged good edits keep their exact approved source and position.
        for(const p of row.parts.filter(p=>!starts.has(p.start)))groups[p.i].preferred=p.c.key;
        // Below the coverage threshold the main scheduler may go straight to a
        // diagnostic render. Check real alternatives before dropping a failed cut.
        if(slot){
          slot.stage='局部返工';
          await report(60,'正在查找备用片段 · '+affected.length+' 个区间',result);
        }
        let nextAffected=0;
        const tryBackup=async()=>{
          while(nextAffected<affected.length){
            const g=affected[nextAffected++];
            for(let attempt=0;attempt<2&&stats.checked<candidateLimit&&!body.verifiedOnly&&!store.controller.paused&&!g.approved.length&&g.pending.length;attempt++){
              await assess(g,g.pending.shift());
            }
            if(!g.approved.length){
              const entry=repairs.findLast(x=>Math.round(x.start*30)===g.start);
              entry.action='恢复原画';
            }
          }
        };
        await Promise.all(Array.from({length:Math.min(fast?store.controller.limit:1,affected.length)},tryBackup));
        await checkConflicts();
        planned=[];update();
        if(slot&&!task.trialOnly)await cache.discard?.(task);
        await report(60,'局部返工 · '+String(review.reason||'衔接未通过').slice(0,120),result);
        return 'retry';
      }
      if(!diagnostic&&firstOnly){
        task.awaitingApproval=true;
        task.approvalJobId=body._jobId;
        task.remainingCount=goal-1;
      }
    }
    if(reserve)await dropReserve();
    if(diagnostic||body.replacementPreview||task.awaitingApproval)previews.push(task);
    else{
      if(framework&&require('./public/delivery').status(task)!=='合格')throw Error('最终质量证据未通过，切换备选');
      tasks.push(task);pairs.push(...finalPairs);
      stats.timing.firstQualifiedMs??=Date.now()-startedAt;
      if(framework)for(const pair of finalPairs){
        const earlier=tasks.find(t=>t.versionNumber===pair.left);
        if(earlier?.replacementCoverage)earlier.replacementCoverage.maxPairRepeatPercent=Math.max(pair.repeatPercent,earlier.replacementCoverage.maxPairRepeatPercent||0);
      }
      if(continuous&&pipeline){
        pipeline.deliveryMilestones??={};
        if([1,5,10].includes(tasks.length))pipeline.deliveryMilestones[tasks.length]=Date.now()-(metrics?.started||Date.now());
      }
      approved.push({line:creatorClock.comparisonLine(line,clock,undefined,band),row,picks:row.picks,actual:creatorClock.comparisonLine(line,clock,task.output,band)});
      if(qualityFirst){
        let restored=false;
        for(const g of groups){
          g.revisions=0;
          if(!g.heldAlternatives)continue;
          for(const field of ['approved','pending','history']){
            for(const c of g.heldAlternatives[field]){
              if(!g.blockedSources.has(c.interval.key)&&!skipCut(g,c)&&!g[field].some(x=>x.key===c.key))g[field].push(c);
            }
          }
          delete g.heldAlternatives;
          restored=true;
        }
        if(restored){planned=[];await checkConflicts();update()}
      }
    }
    recordSlot();
    stats.minimumPairSeconds=pairs.length?Math.min(...pairs.map(p=>p.seconds)):null;
    await report(58+Math.floor(39*(tasks.length+previews.length)/requested),task.awaitingApproval?'首条已通过复审，等待确认':diagnostic?'检查版已生成':'已完成 '+tasks.length+' 条',result);
  }
  let replenished=false,stalls=0,lastLook,usedLastLook=false,localSkips=0;
  // A local failure consumes only its own preview slot. A deferred service,
  // a manual approval or a resource pause must never fan out more requests.
  const stopBatch=()=>tasks.length+(framework?0:previews.length)>=requested||pipeline?.paused||fast&&!nextSlot()||
    previews.some(t=>t.awaitingApproval||t.continuity?.deferred||t.splice?.deferred)||
    (previews.length>0&&(!v8||firstOnly||store.controller.paused));
  // Targeted re-audit after a cut review rule changed. Existing choices
  // still need live splice and output checks; no action search or refill.
  const recheckOnly=fast&&!research&&continuation?.tasks?.length&&body.reauditExisting===true;
  if(recheckOnly)candidateLimit=0;
  const rounds=body.verifiedOnly||recheckOnly?0:smart?Infinity:strictLocal?Math.min(24,4+goal*2):4;
  let triedCloser=false,closerWave;
  for(let round=0;round<=rounds&&!pipeline?.paused;round++){
    const framesBefore=stats.verifiedFrames,delivered=tasks.length,checkedAtStart=stats.checked;
    stats.rounds=round;
    const before=stats.passed,distinctBefore=sourceCount();
    const scanned=round?await scan(round,lastLook,closerWave):0;
    if(round){lastLook=undefined;closerWave=undefined;planned=[]}
    if(stats.verifiedFrames>=lo||pendingPairs.size){
      if(stats.verifiedFrames>=lo&&!qualityFirst&&!triedCloser&&band.basis==='replaceable'&&smart&&rounds>0&&!body.replacementPreview&&
         !store.controller.paused&&stats.checked<candidateLimit&&stats.verifiedFrames<band.goal){
        triedCloser=true;
        const cuts=capacity.closerCuts(groups,total,band,Math.min(3,candidateLimit-stats.checked));
        if(cuts.length){
          await scan(round+1,undefined,cuts);
          planned=[];
        }
      }
      for(let attempts=0;attempts<requested+5&&!stopBatch();attempts++){
        const candidate=stats.verifiedFrames>=lo?await choose():undefined;
        if(!candidate){
          if(!await resolveNeededPair())break;
          planned=[];update();continue;
        }
        try{await emit(candidate)}catch(error){
          if(pause(error))break;
          failures.push({message:error.message});
          if(failures.length>=5)break;
        }
        if(stopBatch())break;
      }
    }
    if(stopBatch())break;
    if(framework&&tasks.length&&localCeiling<band.pairLo){
      stats.stopReason='现有画面不足以满足成片之间的差异要求，至少还需 '+seconds(band.pairLo-localCeiling)+' 秒不同画面';
      break;
    }
    if(qualityFirst&&!triedCloser&&band.basis==='replaceable'&&rounds>0&&stats.verifiedFrames>=lo&&
       stats.verifiedFrames<band.goal&&!store.controller.paused&&stats.checked<candidateLimit){
      triedCloser=true;
      const cuts=capacity.closerCuts(groups,total,band,Math.min(3,candidateLimit-stats.checked));
      if(cuts.length){
        closerWave=cuts;
        continue;
      }
    }
    if(!round)continue;
    if(research){
      if(store.controller.paused||groups.some(g=>g.deferred)){
        stats.stopReason=store.controller.paused||'审核接口有待重试区间，进度已保存';
        break;
      }
      // Local duplicate pruning is not an AI review wave. It should not
      // consume the entire stall budget before viable new sources are tried.
      if(scanned&&(!qualityFirst||stats.checked>checkedAtStart||tasks.length>delivered||stats.verifiedFrames>framesBefore||sourceCount()>distinctBefore||++localSkips>6))
        progress.advance(stats.verifiedFrames,tasks.length>delivered,sourceCount()>distinctBefore);
      // A page boundary is not permission to keep buying more reviews.
      // When even a perfect review of every remaining window falls short, look for new
      // footage before spending on further alternates for the same timeline positions.
      const shortOnTime=process.env.SHOTFLOW_V11==='1'&&research.report.insufficient&&round>=2&&research.report.idleRounds>=2&&
        !groups.some(g=>g.pin&&!g.approved.length&&g.pending.length);
      if(!shortOnTime&&scanned&&stats.checked<reviewBudget&&progress.phase()!=='refill'){
        const nextLimit=stats.checked>=candidateLimit?Math.min(reviewBudget,candidateLimit+research.report.chunk):candidateLimit;
        const projection=phPlan(Math.min(18,nextLimit-stats.checked));
        if(projection.queue.length)nextProjection=projection;
      }
      if(nextProjection){
        if(stats.checked>=candidateLimit){
          research.report.page++;
          candidateLimit=Math.min(reviewBudget,candidateLimit+research.report.chunk);
          await research.checkpoint();
        }
        if(research.report.idleRounds===3)
          await report(49,'连续 3 轮无新增，改查缺口的新来源和可成片组合',result);
        continue;
      }
    }
    const moreBackups=v8?goal>1&&sourceCount()>distinctBefore:stats.passed>before;
    stalls=stats.verifiedFrames>framesBefore||tasks.length>delivered||stats.verifiedFrames>=lo&&moreBackups?0:stalls+1;
    // Try the next ranked library sources before invoking slow recovery. Refill
    // immediately when existing alternatives cannot add timeline coverage.
    const retryLocal=!research&&v8&&round<3&&stalls<2&&stats.verifiedFrames<lo&&!store.controller.paused&&
      stats.checked<candidateLimit&&capacity.hasLocalGain(groups,covered);
    const retryStrict=strictLocal&&scanned&&round<rounds-1&&stalls<2&&!store.controller.paused;
    if(!replenished&&replenish&&!body.replacementPreview&&!retryLocal&&!retryStrict){
      replenished=true;
      if(pipeline&&localFirst){pipeline.phase='查找本地备选';pipeline.remainingSeconds=null}
      await report(54,localFirst?'按缺口查找已拆解和已去字幕的片段':'回查旧库、已导入成片和去字幕缓存',result);
      const recoveryStart=Date.now();
      // When the old stop rule would already have fired, only read local
      // results. Never start a fresh source analysis solely because of a stall.
      const localOnly=!!(!research&&v8&&stalls>=2&&round<3&&stats.verifiedFrames<lo);
      const short=research&&stats.verifiedFrames<lo;
      const failedCuts=localFirst&&goal===1&&stats.verifiedFrames>=lo?repairs:undefined;
      const gaps=localFirst||short?require('./search-progress').refillGaps(result.gaps,
        stats.verifiedFrames<lo?covered:[],failedCuts):result.gaps;
      const ordinary=gaps.filter(g=>!g.creator);
      const refill=gaps.length&&!ordinary.length?{summary:{reason:'需补充同类整段素材'}}:await replenish(ordinary,store.controller.paused||localOnly,
        {focused:localFirst||!!(short&&(research.report.insufficient||progress.phase()==='refill')),
         remaining:requested-tasks.length-preserved.length});
      if(director)director.recovery=localOnly?'已回查本地缓存':'已回查旧库';
      stats.timing.recoveryMs+=Date.now()-recoveryStart;
      result.replenishment=refill.summary;
      if(refill.matched){
        const additions=build(refill.matched);
        if(pins.length)for(const g of additions)if(pins.some(p=>p.sourceRange.start*30<g.end&&p.sourceRange.end*30>g.start))g.locked=true;
        // A shorter recovered action can introduce a window which did not
        // exist at the start of this pass. Never splice into a locked range.
        const fresh=smart?additions.filter(g=>!g.locked&&g.choices.length&&
          !locked.some(s=>Math.round(s.sourceRange.start*30)<g.end&&Math.round(s.sourceRange.end*30)>g.start)&&
          !groups.some(x=>x.start===g.start&&x.end===g.end)):[];
        const refresh=[];
        for(const g of groups){
          if(g.locked||g.replay||g.pin||g.creator)continue;
          const extra=additions.find(x=>x.start===g.start&&x.end===g.end);
          const choices=extra?.locked?[]:extra?.choices.filter(c=>!(g.revisions>=3)&&!g.blockedSources?.has(c.interval.key)&&!g.choices.some(o=>o.key===c.key))||[];
          if(choices.length)refresh.push({...g,choices,approved:[],legacy:undefined,labelConflicts:[]});
        }
        await prepare([...refresh,...fresh]);
        for(const extra of refresh){
          const g=groups.find(x=>!x.replay&&!x.creator&&x.start===extra.start&&x.end===extra.end);
          g.choices.push(...extra.choices);g.pending.unshift(...extra.pending);g.approved.push(...extra.approved);g.history.push(...extra.history);
          if(extra.labelConflicts.length)(g.labelConflicts??=[]).push(...extra.labelConflicts);
        }
        if(fresh.length){
          groups.push(...fresh);
          groups.sort((a,b)=>a.start-b.start||b.end-a.end);
        }
        await checkConflicts();update();
        if(refresh.length||fresh.length){
          progress?.reset();stalls=0;planned=[];
          if(research&&stats.checked>=candidateLimit&&candidateLimit<reviewBudget){
            candidateLimit=Math.min(reviewBudget,candidateLimit+research.report.chunk);
            research.report.page++;
          }
          continue;
        }
      }
    }
    if(research){
      const reason=process.env.SHOTFLOW_V11==='1'&&research.report.insufficient?'不重叠的候选时长不足，已停止重复复核':stats.checked>=reviewBudget?'本轮复核达到预算':progress.phase()==='refill'?
        '更换搜索方向后仍无新增，已暂停继续复核':research.report.remaining?'已暂停相同位置的备选复核':'当前可审核候选已用完';
      stats.stopReason=stats.verifiedFrames<lo?reason+'，距替换下限还差 '+seconds(lo-stats.verifiedFrames)+' 秒':
        '现有组合无法再通过批内差异或连贯性检查';
      break;
    }
    if(smart){
      const possible=groups.some(g=>g.pending.length&&depthOf(g)<depth);
      if(v8&&possible&&stalls>=2&&!usedLastLook&&!store.controller.paused&&stats.checked<candidateLimit){
        usedLastLook=true;
        const pending=focused(Math.min(6,candidateLimit-stats.checked));
        if(pending.length){lastLook=pending;continue}
      }
      // After a stalled continuation, only pursue untried sources if they
      // can close the entire deficit AND differ from every accepted cut.
      if(v8&&possible&&approved.length&&stalls>=2&&
         !store.controller.paused&&stats.checked<candidateLimit){
        const remaining=candidateLimit-stats.checked;
        const parallel=Math.min(store.controller.limit,3,goal-tasks.length,remaining);
        const viable=priorityReview.continuationPlan(groups,total,band,approved.map(a=>a.row),goal,remaining,parallel);
        if(viable.length){
          director.continuationWaves=(director.continuationWaves||0)+1;
          lastLook=viable;continue;
        }
      }
      if(!possible||stats.checked>=candidateLimit||stalls>=2){
        stats.stopReason=!possible?'当前选区已审完或已备足候选':stats.checked>=candidateLimit?'本轮复核额度已用完':
          approved.length?'本轮未排出同时满足比例和差异的新增组合，仍有候选待审':'连续多轮未增加有效覆盖';
        break;
      }
    }
    const exhausted=strictLocal?!scanned||stalls>=2:!smart&&round>1&&before===stats.passed;
    if(store.controller.paused||!stats.pending||exhausted)break;
  }
  stats.matchMs=Math.max(0,Date.now()-started-(stats.renderMs||0));
  const hasPreviousCheck=recheckOnly&&continuation.checks?.some(t=>t.output&&t.diagnosticPreview);
  if(reserve){
    if(!reserve.slot.id&&tasks.length+(framework?0:previews.length)<requested&&!pipeline.paused&&!stats.service){
      const saved=reserve;reserve=undefined;
      await saved.save();
    }else await dropReserve();
  }
  if(recheckOnly&&tasks.length<requested&&!stats.stopReason)stats.stopReason='已复核已有组合，剩余版本需补充不同的合格画面';
  if(!framework&&!hasPreviousCheck&&!stopBatch()&&previews.length===preserved.length&&(fast||!jointPreview||!tasks.length)){
    for(let cycle=0;cycle<=groups.length*3&&!pipeline?.paused;cycle++){
    if(qualityFirst&&(stopBatch()||cycle>=3))break;
    const rows=smart?adaptive.schedules(groups,total,band,'approved'):search(groups,total,band,[],'available');
    const shown=approved.map(a=>a.row);
    let retry=false;
    for(const row of rows){
      if(context.sourceCatalog&&!row.frames)continue;
      if(v8&&actionBoundaries.conflict(context.story,row.parts)||rejectedWindow(row))continue;
      if(attempted.has(signature(row.picks))||shown.some(old=>old.parts&&row.parts&&!qualifies(adaptive.estimate(old.parts,row.parts,band),band)))continue;
      const line=timeline(groups,row.picks,benchmark,total);
      if(!await passesSavedChecks(row,line))continue;
      try{
        const outcome=await emit({row,key:signature(row.picks),line},true);
        if(outcome==='retry'){retry=true;break}
        if(v8&&(previews.at(-1)?.continuity?.deferred||pipeline?.paused))break;
        shown.push(row);
      }catch(error){
        if(pause(error))break;
        failures.push({message:error.message});
        if(failures.length>=5)break;
      }
      // A single best playable reference is enough to diagnose the same
      // supply gap. Stop spending on further non-deliverable combinations.
      if(fast||!smart||!row.frames||previews.length>=(jointPreview?1:Math.min(5,requested-tasks.length)))break;
    }
      if(!retry)break;
    }
  }
  if(smart){
    if(director&&tasks.length<goal)Object.assign(director,prioritySummary());
    stats.adaptive={classified:predictions.size,strictReuse:groups.reduce((n,g)=>n+g.approved.filter(c=>c.priorStrict).length,0)};
    result.matchAudit=groups.filter(g=>g.variant==='full'||g.approved.length).map(g=>({start:g.start/30,end:g.end/30,
      action:g.action,mode:g.variant,intent:g.intent,brief:g.brief,passed:g.approved.length,reason:g.reason,failures:g.failed.slice(0,3)}));
  }
  if(fast){
    for(const slot of pipeline.slots)if(!slot.id&&!slot.resumed){
      slot.stage=slot.exhausted?'合成失败':pipeline.paused?'已暂停':firstOnly&&previews.some(t=>t.awaitingApproval)?'等待首条认可':
        stats.service?'待复核':stats.pending?'待补审':'缺少素材';
    }
    live.refresh();
    pipeline.remainingSeconds=pipeline.paused||tasks.length+(framework?0:previews.length)<requested?null:0;
    pipeline.phase=pipeline.paused?'已暂停':previews.some(t=>t.awaitingApproval)?'等待确认':tasks.length>=goal?'已完成':'待补料或复核';
    pipeline.newQualified=tasks.length-(stats.resumed||0);
    pipeline.shortage=goal-tasks.length-previews.filter(t=>t.awaitingApproval).length;
  }
  result.reviewedPictureCount=tasks.length+previews.length;
  stats.search={windows:groups.length,withChoices:groups.filter(g=>g.choices?.length).length,
    approvedWindows:groups.filter(g=>g.approved.length).length,unreviewed:groups.reduce((n,g)=>n+g.pending.length,0),
    distinctSources:new Set(groups.flatMap(g=>g.choices.map(c=>c.asset.id))).size};
  stats.previewFrames=Math.round((previews[0]?.replacementCoverage?.passedSeconds||0)*30);
  stats.availableFrames=Math.max(stats.previewFrames,stats.availableFrames);
  const unfulfilled=groups.filter(g=>g.pin&&!g.approved.length);
  if(unfulfilled.length)stats.manualIssues=unfulfilled.map(g=>({start:seconds(g.start),assetId:g.pin.assetId,reason:g.reason||g.failed[0]||'未通过检查'}));
  if(research){
    research.refresh(groups);
    progress.measure(groups,phSearch.optionsFor,stats.verifiedFrames);
    const check=previews.find(t=>t.continuity?.deferred||t.splice?.deferred);
    const interrupted=stats.service||pipeline?.paused||check?.continuity?.reason||check?.splice?.reason;
    if(tasks.length>=requested)stats.stopReason='已达到交付数量';
    else if(interrupted)stats.stopReason=[...new Set([stats.stopReason,interrupted].filter(Boolean))].join(' · ');
    else if(!research.report.remaining&&stats.verifiedFrames<lo)
      stats.stopReason=phSearch.depleted(stats,lo);
    if(!tasks.length&&!previews.length&&pipeline?.rejectedCuts&&!interrupted){
      stats.stopReason='预审未通过，未导出不合格视频。'+(stats.verifiedFrames<lo?'剩余可组合 '+seconds(stats.verifiedFrames)+' 秒，距下限还差 '+seconds(lo-stats.verifiedFrames)+' 秒':'需更换未通过的镜头组合');
    }
    research.report.stop=stats.stopReason||'本轮检查结束';
    await research.checkpoint();
  }
  const fresh=tasks.slice(fast?stats.resumed||0:0);
  if(strictLocal&&!tasks.length&&!previews.length){
    const gap=stats.verifiedFrames<lo?'已审可组合 '+(stats.verifiedFrames/30).toFixed(2)+' 秒，距下限还差 '+((lo-stats.verifiedFrames)/30).toFixed(2)+' 秒':'';
    stats.stopReason=['严格逐镜未生成成片',gap,stats.service||failures.at(-1)?.message].filter(Boolean).join(' · ');
  }
  if(!fresh.length&&previews.length)stats.missingSeconds=seconds(Math.max(0,lo-stats.previewFrames));
  if(fresh.length){
    stats.verifiedFrames=Math.max(stats.verifiedFrames,...fresh.map(t=>Math.round((t.replacementCoverage?.passedSeconds||0)*30)));
    stats.missingSeconds=seconds(Math.max(0,lo-stats.verifiedFrames));
  }
  if(!fresh.length&&previews.length&&!stats.service&&!pipeline?.paused){
    if(!framework&&stats.checkConflicts?.blocked&&!stats.renderAttempts&&previews.length===preserved.length){
      stats.stopReason='有 '+stats.checkConflicts.blocked+' 个组合与保留的检查版差异不足，需至少相差 '+POLICY.seconds+' 秒、'+POLICY.actions+' 个动作段';
    }
    const reason=(stats.stopReason||'检查版已保留').replace(/，距替换下限还差 [\d.]+ 秒/g,'');
    stats.stopReason=reason+(stats.missingSeconds?'，检查版距下限还差 '+stats.missingSeconds+' 秒':'');
  }
  if(stats.manualIssues?.length)stats.stopReason=stats.manualIssues.map(x=>'第 '+x.start+' 秒指定素材未采用 · '+x.reason).join(' / ');
  if(framework&&!stats.stopReason)stats.stopReason=tasks.length>=requested?'已达到交付数量':
    (stats.verifiedFrames<lo?'已复核可用 '+(stats.verifiedFrames/30).toFixed(2)+' 秒，还差 '+((lo-stats.verifiedFrames)/30).toFixed(2)+' 秒'+(stats.pending?'，仍有候选待复核':'，请按缺口补充素材'):
      '没有更多同时满足画面重复度和质量要求的方案，已交付 '+tasks.length+' 条');
  if(research)research.report.stop=stats.stopReason;
  result.retryQueue=deferred;
  result.deferredReviews=groups.filter(g=>g.deferred||stats.service&&g.pending.length)
    .map(g=>({start:g.start/30,end:g.end/30,reason:g.deferred||stats.service,
      candidates:[...g.pending,...g.history].slice(0,12).map(c=>({id:c.asset.id,sourceStart:c.pos/30}))}));
  stats.minimumPairSeconds=pairs.length?Math.min(...pairs.map(p=>p.seconds)):null;
  const bestOutput=[...fresh,...previews].sort((a,b)=>(b.replacementCoverage?.passedSeconds||0)-(a.replacementCoverage?.passedSeconds||0))[0];
  if(bestOutput?.replacementCoverage){
    stats.actualFrames=Math.round(bestOutput.replacementCoverage.passedSeconds*30);
    stats.actualMissingSeconds=seconds(Math.max(0,lo-stats.actualFrames));
    if(fast)pipeline.bestNewPercent=bestOutput.replacementCoverage.actualPercent;
  }
  if(research)for(const t of [...fresh,...previews])t.phSummary=phSearch.summary(research.report);
  return result;
}
module.exports={batch};

module.exports.repairTargets=repairTargets;
