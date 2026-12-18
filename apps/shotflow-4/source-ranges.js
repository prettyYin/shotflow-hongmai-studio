'use strict';
// All endpoints in this module are half-open intervals on the reference clock.
// A source decision never depends on the number, duration or score of assets.
const {createHash}=require('node:crypto');
const budget=require('./public/replacement-budget');
const creators=require('./creator-segments');
const takes=require('./whole-takes');
const framework=require('./framework-segments');
const {windowFrames}=require('./production-capacity');
const F=t=>Math.round(t*30);
const overlap=(a,b)=>a.start<b.end&&b.start<a.end;
const range=s=>({start:F((s.sourceRange||s).start),end:F((s.sourceRange||s).end)});
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const idOf=r=>r.start+'-'+r.end;
const names={product:'产品展示',demo:'完整演示',pain:'痛点展示',result:'效果展示',compare:'同人对比',creator:'完整人物口播',music:'纯 BGM 演示'};
const isRegular=s=>['demo','product','result','pain','compare'].includes(s.type);
const version='source-v1';
function blocks(story,scenes,dialogue=[],locks=[]){
  const manual=scenes.filter(s=>s.contentJoinSource==='manual'&&!s.contentJoin).map(s=>F(s.start));
  const joined=scenes.flatMap((s,i)=>i&&s.contentJoinSource==='manual'&&s.contentJoin?[{start:F(scenes[i-1].start),end:F(s.end)}]:[]);
  const result=[];
  for(const [index,shot] of story.entries()){
    const prev=result.at(-1),last=prev?.items.at(-1);
    const tail=require('./caption-boundaries').productTail(dialogue,last,shot,story[index+1])&&
      !manual.some(t=>t>=shot.start&&t<=shot.end)&&!locks.some(l=>overlap(l,shot));
    const essential=last?.type==='demo'&&['compare','result'].includes(shot.type)&&!shot.independentTake&&
      /对比|看这|一下子|涂开|遮住了/.test(shot.script);
    const linked=last&&shot.join&&!shot.independentTake&&isRegular(last)===isRegular(shot)&&
      !(last.type==='product'&&shot.type==='demo')&&!manual.some(t=>Math.abs(t-shot.start)<=2);
    if(prev&&prev.end===shot.start&&(tail||essential||linked||joined.some(r=>r.start<shot.start&&r.end>shot.start))){
      prev.end=shot.end;prev.items.push(shot);
    }else result.push({start:shot.start,end:shot.end,items:[shot]});
  }
  return result;
}
function musicEvidence(ctx,b,scenes){
  const report=ctx.timingReport;
  if(b.items.length!==1||b.end-b.start<60||!Array.isArray(report?.units)||report.benchmarkId!==ctx.benchmark.id||
    !ctx.benchmark.sourceFingerprint||report.sourceFingerprint!==ctx.benchmark.sourceFingerprint)return;
  const visual=scenes.map(s=>s.visualDescription||s.visualIntent).join(' ')+' '+b.items[0].visual;
  if(!/涂抹|推开|展示|点涂|涂开|上妆|试色|拍开|取出|旋转|按压|点按/.test(visual)||
    /对嘴|正面口播|开口说|正在讲|说话|对镜讲|下单|直播间/.test(visual))return;
  const touches=x=>Number.isFinite(x.start)&&Math.min(F(x.end),b.end)-Math.max(F(x.start),b.start)>3;
  if([...(report.unmatchedSubtitles||[]),...report.units.flatMap(u=>u.subtitleCues||[]),...scenes.flatMap(s=>s.subtitleCues||s.recognitionSync?.cues||[])].some(c=>!c.staticOverlay&&touches(c)))return;
  const units=report.units.filter(touches);
  const voice=units.some(u=>u.audioText?.trim()||u.text?.trim())||(ctx.benchmark.segments||[]).some(touches);
  const hint=/纯音乐|无口播|仅音乐|背景音乐|BGM/i.test(visual);
  if(voice&&(!units.length||units.some(u=>u.confirmed||u.manualText||!u.timingEstimated))&&!hint)return;
  if(voice||/字幕|叠加|标注|标题|贴纸|说明文字|花字/.test(visual)||!units.length&&!hint)return 'confirm';
  return 'auto';
}
function catalog(ctx,plan,total,preferences={}){
  if(ctx.frameworkMode===true)return framework.catalog(ctx,plan,total,preferences,musicEvidence);
  const scenes=ctx.sourceScenes||ctx.productionScenes,story=ctx.story;
  const locks=[...ctx.originalLocks||[],...scenes.filter(s=>s.retainOriginal||s.locked),
    ...plan.filter(x=>x.locked||x.pickMode==='keep')].map(range);
  const pending=story.filter(x=>x.deferred).length;
  const approvedMusic=new Set(preferences?.music||[]);
  const out=[],held=[],check=require('./caption-boundaries').guard(ctx);
  const creatorChecks=[];
  const validCreator=ctx.creatorSegments?creators.discover({...ctx,productionScenes:scenes,creatorChecks},
    plan.filter(x=>x.locked||x.pickMode==='keep'),true):[];
  function add(b,kind,note='',reason=''){
    const sceneList=scenes.filter(s=>overlap(range(s),b));
    const brief=[...new Set(sceneList.map(s=>s.visualIntent||s.visualDescription).filter(Boolean))].join(' ').slice(0,200)||
      b.items.map(s=>s.visual||s.reason).filter(Boolean).join(' ').slice(0,180)||names[kind];
    const row={id:idOf(b),start:b.start,end:b.end,kind,whole:kind==='creator'||b.items.length>1&&kind!=='product'||kind==='compare',
      ...(b.creatorKind?{creatorKind:b.creatorKind}:{}),label:takes.labels[b.creatorKind]||names[kind]||'原画',
      text:kind==='music'||b.creatorKind==='oneTake'?'':b.items.map(x=>x.script).join(' ').slice(0,280),brief,note};
    if(reason)held.push({...row,reason});else out.push(row);
  }
  const dialogue=require('./caption-boundaries').lines(ctx);
  for(const b of blocks(story,scenes,dialogue,locks)){
    const {start,end,items}=b;
    const inside=scenes.filter(s=>overlap(range(s),b));
    const kind=items.find(s=>s.type==='compare')?.type||items[0].type;
    if(items.some(s=>s.deferred)){add(b,kind,'','待分析');continue}
    if(locks.some(r=>overlap(b,r))){add(b,kind,'','已锁定原画');continue}
    if(start===0||items.some(s=>['hook','cta'].includes(s.type))||
      inside.some(s=>(s.stage==='cta'||/断货|赶紧冲|还[有剩]货|点击下方|下单|直播间|抢购/.test(s.text))&&Math.min(F(s.end),end)-Math.max(F(s.start),start)>3)){
      add(b,kind,'','开场或促单保护');continue;
    }
    if(validCreator.some(g=>g.start<=start&&g.end>=end))continue;
    const unsafe=creatorChecks.find(x=>x.creatorKind&&overlap(range(x),b));
    if(unsafe){add(b,kind,'',unsafe.reason);continue}
    if(items.some(s=>!isRegular(s))){
      const protection=creatorChecks.find(x=>overlap(range(x),b));
      add(b,kind,'',protection?.reason||'人物口播或署名保护');continue;
    }
    if(end-start<(items.every(s=>s.type==='product')?24:60)){add(b,kind,'','完整镜头过短');continue}
    if(inside.some(s=>/我(?:本人)?(?:今年|今天|现在|已经|都|快|才|刚满|马上就){0,3}[0-9一二三四五六七八九十百零两]{1,4}(?:周|多)?岁/.test(s.text))){
      add(b,kind,'','个人经历保护');continue;
    }
    const issue=check(b);
    if(issue&&/署名|标题/.test(issue.reason)){add(b,kind,'',issue.reason);continue}
    const music=!issue&&musicEvidence(ctx,b,inside);
    if(music){
      const needs=music==='confirm'&&!approvedMusic.has(idOf(b));
      add(b,'music',music,needs?'请确认仅有背景音乐，原画文字可随画面替换':'');continue;
    }
    add(b,kind,issue?.reason||(!inside.length?'缺少准确的原句字幕时间':''));
  }
  for(const g of validCreator){
    if(locks.some(r=>overlap(r,g)))continue;
    const items=story.filter(s=>overlap(s,g));
    if(!items.length||out.some(r=>overlap(r,g))||held.some(r=>overlap(r,g)))continue;
    add({...g,items},'creator');
  }
  out.sort((a,b)=>a.start-b.start);
  held.sort((a,b)=>a.start-b.start);
  const baseFrames=windowFrames(out,total);
  const revision=digest([version,ctx.benchmark.id,ctx.benchmark.sourceFingerprint,total,
    scenes.map(s=>[s.id,s.start,s.end,s.text,s.captionText,s.visualIntent,s.visualDescription,s.contentJoin,s.contentJoinSource]),
    out,held,ctx.creatorSegments]);
  return {version,revision,total,baseFrames,rows:out,held,pending};
}
function select(ctx,body,source,strict){
  const framed=ctx.frameworkMode===true;
  if(source.version!==(framed?framework.version:version))throw Error('原片分段版本已变化，请重新预估');
  const opts=body.sourceSelection||{};
  if(strict&&opts.revision&&source.revision!==opts.revision)throw Error('原片或锁定区间有变化，请重新核对可替换画面');
  if(!Array.isArray(opts.ids??[])||!Array.isArray(opts.music??[]))throw Error('画面选择无效');
  const ids=opts.ids==null?null:new Set(opts.ids);
  const selected=source.rows.filter(r=>!ids||ids.has(r.id));
  const stale=ids&&selected.length!==ids.size;
  if(strict&&!framed&&source.pending)throw Error('原片还有 '+source.pending+' 镜待分析，请先完成原片分析');
  if(strict&&!framed&&!source.baseFrames)throw Error('原片暂无可选区间，请查看保护原因或确认纯 BGM 片段');
  if(strict&&ids&&(stale||!selected.length))throw Error('请重新勾选要替换的画面');
  ctx.sourceCatalog=source;
  ctx.allowedRanges=selected;
  ctx.manualRanges=!!ids;
  const music=source.rows.filter(r=>r.kind==='music');
  if(music.length)ctx.story=ctx.story.map(s=>music.some(r=>r.start===s.start&&r.end===s.end)?
    {...s,script:'',music:true}:s);
  const selectionFrames=ids&&selected.length?windowFrames(selected,source.total):undefined;
  if(framed){
    // Return the new blocks to the picker even if it has old sub-shot IDs.
    // No new block is auto-selected and strict submissions still fail above.
    if((stale||ids&&!selected.length)&&!ctx.localMode)return;
    return {...budget.framework(body.repeatPolicy??ctx.repeatPolicy,source.total),version:source.version,
      sourceRevision:source.revision,...(ids?{manual:true,selection:selected.map(r=>r.id)}:{})};
  }
  if(source.pending||!source.baseFrames||stale||ids&&!selected.length)return;
  return {...budget.source(body.replacementTargetPercent,source.baseFrames,source.total,selectionFrames),
    version,sourceRevision:source.revision,...(ids?{selection:selected.map(r=>r.id)}:{})};
}
function allowed(ctx,g){
  if(!ctx.allowedRanges)return true;
  const matching=ctx.allowedRanges.filter(r=>overlap(r,g));
  if(ctx.frameworkMode&&(matching.length!==1||matching[0].locked||matching[0].pending))return false;
  const exact=matching.length===1&&matching[0].start===g.start&&matching[0].end===g.end;
  if((ctx.manualRanges||matching.some(r=>r.whole))&&!exact)return false;
  if(g.music)return exact&&matching[0].kind==='music';
  if(g.creator||g.choices?.[0]?.asset?.creatorAudio){
    const type=matching[0]?.creatorKind;
    return exact&&matching[0].kind==='creator'&&(!type||g.creatorKind===type);
  }
  if(matching.some(r=>r.kind==='music'||r.kind==='creator'))return false;
  return matching.reduce((n,r)=>n+Math.min(r.end,g.end)-Math.max(r.start,g.start),0)===g.end-g.start;
}
function describe(ctx,groups=[]){
  const c=ctx.sourceCatalog;
  if(!c)return;
  const rows=c.rows.map(r=>{
    // The few frames covering a delayed cut aren't a second action match.
    const hits=groups.filter(g=>!g.locked&&overlap(g,r)&&
      !g.captionRepairs?.some(x=>x.side==='end'&&x.from<=r.start)&&
      (r.kind==='creator'?g.creator&&allowed(ctx,g):!g.creator));
    if(ctx.manualRanges&&!ctx.allowedRanges.some(x=>x.id===r.id))return {...r,status:'未勾选',reason:'勾选并应用后匹配'};
    const ready=hits.filter(g=>g.approved?.length);
    const approved=ready.length>0;
    const count=new Set(hits.flatMap(g=>(g.visualChoices||g.choices||[]).map(x=>x.interval?.key||x.asset.id))).size;
    const reason=hits.find(g=>/字幕/.test(g.reason))?.reason||hits.find(g=>g.reason)?.reason||r.note;
    const complete=ready.some(g=>g.start<=r.start&&g.end>=r.end);
    if(r.kind==='creator'){
      const why=hits.find(g=>g.creator&&g.failed?.length)?.failed[0];
      if(hits.length&&hits.every(g=>g.sourceRejected))return {...r,count:0,status:'保留原段',reason:why||reason||'原片不满足整段切换要求'};
      const needed=r.creatorKind==='oneTake'?'带 BGM、无口播的连续使用画面':
        r.creatorKind==='speaker'?'语义一致，带完整声音和字幕':'保留新素材的口播、字幕及 BGM';
      const screened=hits.filter(g=>g.candidateChecks?.length);
      if(!approved&&screened.length===hits.length&&screened.length&&!hits.some(g=>g.awaitingChoices?.length||g.deferred)){
        return {...r,count:0,status:'整段未通过',reason:why||'当前整段未通过，请核对动作或补充同类素材'};
      }
      // Exclude rejected takes. An unexamined take cannot be shown as approved.
      const show=approved?ready.flatMap(g=>g.approved):hits.flatMap(g=>g.awaitingChoices||[]);
      const visible=show.length?new Set(show.map(c=>c.interval?.key||c.asset?.id)).size:count;
      return {...r,count:visible,status:approved?'已复核':visible?'整段待复核':'待补整段',
        reason:approved?'':why||(visible?'核对同类、完整性和前后衔接':'需补'+r.label+'整段，'+needed+'，时长可不同')};
    }
    const status=approved?(complete?'已复核':'部分已复核'):/字幕/.test(reason)?'待校准字幕':count?'有候选':'待匹配';
    return {...r,status,count,reason:approved?'':reason||(!count?'暂无匹配素材':'待复核')};
  });
  if(c.blocks){
    const updated=new Map(rows.map(r=>[r.id,r]));
    return {...c,rows,blocks:c.blocks.map(r=>updated.get(r.id)||r)};
  }
  return {...c,rows};
}
module.exports={version,frameworkVersion:framework.version,catalog,select,allowed,describe,blocks};
