'use strict';

// Source frames are half-open [start,end) at 30 fps. A block is an
// occurrence in the reference, never a category or a candidate asset.
const {createHash}=require('node:crypto');
const captions=require('./caption-boundaries');
const takes=require('./whole-takes');
const stars=require('./star-recommendations');
const {tolerance}=require('./playback-policy');
const F=t=>Math.round(t*30);
const overlap=(a,b)=>a.start<b.end&&b.start<a.end;
const span=s=>({start:F((s.sourceRange||s).start),end:F((s.sourceRange||s).end)});
const version='framework-v1';
const names={product:'产品展示',demo:'使用演示',pain:'痛点展示',result:'效果展示',compare:'同人对比',
  hook:'开头画面',cta:'促单画面',speaker:'独立口播',creator:'完整人物段',music:'配乐画面',unknown:'待判断'};

// A manual join binds the two scenes at their shared boundary. If the outer
// edge of either scene was timed from ASR a few frames past a real cut, don't
// pull in a third shot. The actual joined edge and locks are never snapped.
function manualBoundary(ctx){
  const scenes=ctx.sourceScenes||ctx.productionScenes||[];
  const joins=scenes.flatMap((s,i)=>i&&s.contentJoinSource==='manual'&&s.contentJoin?
    [{start:F(scenes[i-1].start),at:F(s.start),end:F(s.end)}]:[]);
  const cues=captions.lines(ctx);
  const voices=(ctx.timingReport?.units||[]).filter(u=>takes.spoken(u.audioText));
  const near=(x,t)=>Math.abs(x-t)<=tolerance;
  return t=>joins.some(r=>{
    if(r.start>=t||r.end<=t)return false;
    if(near(r.at,t)||!near(r.start,t)&&!near(r.end,t))return true;
    const lines=cues.filter(c=>c.start<t&&c.end>t);
    if(lines.some(c=>!((near(c.start,t)&&c.approxStart)||(near(c.end,t)&&c.approxEnd))))return true;
    // Both a nearby spoken boundary and a nearby OCR boundary are required.
    return !voices.some(v=>near(F(v.audioStart),t)||near(F(v.audioEnd),t))||
      voices.some(v=>F(v.audioStart)<t-tolerance&&F(v.audioEnd)>t+tolerance)||
      !cues.some(c=>near(c.start,t)||near(c.end,t));
  });
}

function partition(ctx,total){
  const scenes=ctx.sourceScenes||ctx.productionScenes||[];
  const cuts=scenes.filter(s=>s.contentJoinSource==='manual'&&!s.contentJoin).map(s=>F(s.start));
  const linkedScenes=scenes.filter((s,i)=>i&&s.contentJoinSource==='visual'&&s.contentJoin&&
    s.continuityCheck?.status==='same'&&s.continuityCheck.previousId===scenes[i-1].id).map(s=>F(s.start));
  const joined=manualBoundary(ctx);
  const list=[];
  let cursor=0;
  const missing=end=>list.push({start:cursor,end,type:'unknown',deferred:'缺少画面分析',script:''});
  for(const shot of ctx.story||[]){
    if(!Number.isInteger(shot.start)||!Number.isInteger(shot.end)||shot.start<cursor||shot.end<=shot.start||shot.end>total)
      throw Error('原片分段重叠或超出原片，请重新分析');
    if(shot.start>cursor)missing(shot.start);
    list.push(shot);cursor=shot.end;
  }
  if(cursor<total)missing(total);
  // Group narration before per-shot joins, picture classification or locks.
  const recommendations=stars.detect(ctx,list,cuts);
  const groups=[];
  const track=captions.lines(ctx);
  const audio=(ctx.timingReport?.units||[]).filter(u=>takes.spoken(u.audioText)&&
    Number.isFinite(u.audioStart)&&Number.isFinite(u.audioEnd));
  const speechAt=t=>audio.some(u=>F(u.audioStart)<t-2&&F(u.audioEnd)>t+2);
  const actor=s=>['speaker','creator'].includes(s.type);
  const marks=s=>(ctx.creatorMarks||[]).filter(m=>m.frame>=s.start&&m.frame<s.end).map(m=>m.label);
  // One verified continuous demonstration may be followed immediately by a
  // second one. A shared song or topic must not merge those physical takes.
  const independentMusic=s=>!s.deferred&&!audio.some(u=>F(u.audioStart)<s.end&&F(u.audioEnd)>s.start)&&
    takes.classify([s],scenes.filter(x=>overlap(span(x),s)),[],[],ctx)==='oneTake';
  for(const [i,s] of list.entries()){
    const prev=groups.at(-1),last=prev?.items.at(-1);
    const recommendation=recommendations.get(s.start);
    const explicit=joined(s.start);
    if(recommendation||prev?.recommendation){
      if(prev&&(explicit||prev.recommendation===recommendation)){
        prev.items.push(s);prev.end=s.end;
        if(explicit){prev.manual=true;prev.recommendation??=recommendation}
      }else groups.push({start:s.start,end:s.end,items:[s],recommendation});
      continue;
    }
    const split=cuts.some(t=>Math.abs(t-s.start)<=2);
    const sameSpeech=last&&actor(last)&&actor(s)&&speechAt(s.start);
    const sameLabel=last&&marks(s).some(m=>marks(last).includes(m))&&
      (speechAt(s.start)||track.some(c=>c.start<s.start-2&&c.end>s.start+2));
    const comparison=last?.type==='demo'&&['compare','result'].includes(s.type)&&/对比|看这|一下子|涂开|遮住了/.test(s.script);
    const bounded=last&&!s.deferred&&!last.deferred&&!s.independentTake;
    // A face or backdrop can be the same in two separate result shots.
    // Only merge those shots for an actual link, a manual edit or a shared cue.
    const discreteResults=s.type==='result'&&last?.type==='result'&&!speechAt(s.start)&&
      !track.some(c=>c.start<s.start-tolerance&&c.end>s.start+tolerance);
    const sameVisual=!discreteResults&&linkedScenes.some(t=>Math.abs(t-s.start)<=tolerance);
    const linked=bounded&&(s.join||sameSpeech||sameLabel||sameVisual||comparison||captions.productTail(track,last,s,list[i+1]))&&
      !(independentMusic(s)&&independentMusic(last));
    if(prev&&(explicit||!split&&linked)){
      prev.items.push(s);prev.end=s.end;
      if(explicit)prev.manual=true;
    }else groups.push({start:s.start,end:s.end,items:[s]});
  }
  return groups;
}

// A transcribed scene may end one frame after a physical cut. Keep the
// overlapping frame on the locked side. Never move a user lock or trim a
// protected take, a manual join, or a lock lying inside an action.
function preserveEdges(blocks,locks,parts){
  const joins=new Set(parts.filter(p=>p.manual).map(p=>p.start));
  const ordinary=b=>b&&!b.narration&&!b.recommendation&&!b.creatorKind&&
    !['creator','speaker','music','unknown','star','kol','oneTake'].includes(b.kind)&&!joins.has(b.start);
  const key=b=>{b.id=b.start+'-'+b.end};
  for(const [i,b] of blocks.entries()){
    if(!b.locked||!ordinary(b)||b.end-b.start<26)continue;
    const active=locks.filter(l=>overlap(l,b)),left=blocks[i-1],right=blocks[i+1];
    if(!active.length)continue;
    if(left?.locked&&ordinary(left)&&active.every(l=>l.start<b.start&&l.end===b.start+1)){
      left.end=++b.start;key(left);
    }else if(right?.locked&&ordinary(right)&&active.every(l=>l.end>b.end&&l.start===b.end-1)){
      right.start=--b.end;key(right);
    }else continue;
    key(b);b.locked=false;b.status='待匹配';delete b.reason;b.edgeAdjusted=true;
  }
}
function catalog(ctx,plan,total,preferences,musicEvidence){
  const scenes=ctx.sourceScenes||ctx.productionScenes||[];
  const locks=[...ctx.originalLocks||[],...scenes.filter(s=>s.retainOriginal||s.locked),
    ...plan.filter(x=>x.locked||x.pickMode==='keep')].map(span);
  const parts=partition(ctx,total);
  const checks=[];
  const complete=require('./creator-segments').discover({...ctx,productionScenes:scenes,
    frameworkParts:parts,creatorChecks:checks},plan.filter(x=>x.locked||x.pickMode==='keep'),true);
  const guard=captions.guard(ctx);
  const approvedMusic=new Set(preferences.music||[]);
  const rawBlocks=parts.map(b=>{
    const {start,end,items}=b,id=start+'-'+end;
    const inside=scenes.filter(s=>overlap(span(s),b));
    const role=start===0?'opening':end===total?'ending':'body';
    const whole=complete.find(g=>g.start===start&&g.end===end);
    const issue=checks.find(c=>F(c.start)===start&&F(c.end)===end);
    const creatorKind=b.recommendation?'star':whole?.creatorKind||issue?.creatorKind;
    const locked=locks.some(lock=>overlap(lock,b));
    const deferred=items.some(s=>s.deferred);
    const kind0=items.find(s=>s.type==='compare')?.type||items[0].type;
    const brief=[...new Set(inside.map(s=>s.visualIntent||s.visualDescription).filter(Boolean))].join(' ').slice(0,200)||
      items.map(s=>s.visual||s.reason).filter(Boolean).join(' ').slice(0,180);
    const visualIssue=!whole&&!issue&&guard(b);
    const music=!whole&&!issue&&!visualIssue&&musicEvidence(ctx,b,inside);
    const kind=creatorKind?'creator':music?'music':kind0;
    const label=takes.labels[creatorKind]||names[kind]||'普通画面';
    // Show the edited captions once, even when one sentence spans several shots.
    const quote=b.recommendation&&inside.filter(s=>{
      const r=span(s);
      return r.start+r.end>=2*start&&r.start+r.end<2*end;
    }).map(s=>s.captionText||s.text).filter(takes.spoken).join(' ');
    const text=kind==='music'||creatorKind==='oneTake'?'':quote||
      items.map(s=>s.script).filter(x=>x&&x!=='[无口播]').join(' ').slice(0,280);
    let reason='';
    if(locked)reason=b.recommendation?'含已锁定画面':'已锁定原画';
    else if(b.recommendation?.uncertain)reason='明星口播起止待确认，可在「编辑分镜」调整';
    else if(deferred)reason='等待原片分析';
    else if(issue)reason=issue.reason;
    else if(!whole&&items.some(s=>['speaker','creator','unknown'].includes(s.type)))reason='需核对人物类别和完整口播边界';
    else if(!whole&&visualIssue&&/署名|标题/.test(visualIssue.reason))reason=visualIssue.reason;
    else if(!whole&&end-start<(kind==='product'?24:60))reason='时长不足以保留完整动作';
    else if(music==='confirm'&&!approvedMusic.has(id))reason='请确认仅有背景音乐，原画文字可随画面替换';
    const pending=!locked&&!!reason;
    return {id,start,end,role,kind,label,creatorKind,mode:creatorKind?'whole':'visual',
      ...(b.recommendation?{recommendation:b.recommendation.uncertain?'uncertain':'complete',
        duplicateAssets:b.recommendation.duplicates}:{}),
      whole:!!creatorKind||!!b.manual||kind==='compare'||items.length>1&&kind!=='product',
      locked,pending,status:locked?'已锁定':pending?'待判断':'待匹配',
      text,brief:brief||label,note:music||visualIssue?.reason||'',...(reason?{reason}:{})};
  });
  const blocks=ctx.localMode?require('./creator-narration').group(ctx,parts,rawBlocks,manualBoundary(ctx)):rawBlocks;
  if(ctx.localMode)preserveEdges(blocks,locks,parts);
  const rows=blocks.filter(r=>!r.locked&&!r.pending),held=blocks.filter(r=>r.locked||r.pending);
  const sum=items=>items.reduce((n,b)=>n+b.end-b.start,0);
  const revision=createHash('sha256').update(JSON.stringify([ctx.localMode?'stock-12.2':version,ctx.benchmark.id,ctx.benchmark.sourceFingerprint,
    total,scenes.map(s=>[s.id,s.start,s.end,s.text,s.captionText,s.contentJoin,s.contentJoinSource]),blocks])).digest('hex');
  const lockedFrames=sum(held.filter(r=>r.locked));
  return {version,revision,total,baseFrames:sum(rows),lockedFrames,
    ...(lockedFrames===total?{reason:'原片所有段落都已锁定，请先解锁需要替换的画面'}:{}),
    pendingFrames:sum(held.filter(r=>r.pending)),pending:parts.reduce((n,b,i)=>n+(rawBlocks[i].locked?0:b.items.filter(s=>s.deferred).length),0),
    rows,held,blocks};
}
module.exports={partition,catalog,version,manualBoundary};
