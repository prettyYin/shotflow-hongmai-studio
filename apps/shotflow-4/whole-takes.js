'use strict';
// The tag describes the container. The individual shots still describe its content.
// "kol" remains the on-disk reviewer key for KOC and previously archived KOL takes.
const folders={celebrity:'明星素材',kol:'KOL片段',koc:'KOC片段',oneTake:'一镜到底',speaker:'独立口播'};
const labels={star:'明星口播',kol:'KOL / KOC 介绍与使用',oneTake:'一镜到底',speaker:'独立口播',creator:'完整人物口播'};
const kind=a=>a.group===folders.celebrity?'star':/^(KOL|KOC)片段$/.test(a.group)?'kol':
  a.group===folders.oneTake?'oneTake':a.group===folders.speaker?'speaker':null;
const frame=t=>Math.round(t*30);
const spoken=t=>!!String(t||'').replace(/[\[【(（]\s*(?:BGM|music|(?:背景|纯|純)?音[乐樂]|[无無](?:[声聲]|口播)|[静靜]音|掌[声聲]|音效)\s*[\]】)）]/giu,'').match(/[\p{L}\p{N}]/u);
const star=t=>/明星(?!同款|产品|单品|都|也|们|喜欢|常用)|艺人推荐/.test(t);
const actor=/素人|博主|模特|达人|出镜|女士|女子|女性|女生|男士|男生|人物|真人|正脸|面部|自己/;
const use=/点涂|涂抹|晕开|推开|拍开|抹开|上妆|试用|试色|示范|使用过程|使用产品|上手使用|涂开|拍匀|涂在|涂到|按压|上脸|实测|上手/;
const finish=/前后|对比|妆效|效果|成果|结果|收手|完整|完成|服帖|贴润|妆感|遮住/;
// A separate physical shot after the CTA can be a music-only demonstration.
// Some ASR engines emit a bracketed credit instead of silence over the outro.
// Match the original ASR token, not a substring in a user's narration.
function musicOutro(ctx,list,inside,lines){
  const b=ctx.benchmark,r=ctx.timingReport,s=list[0];
  if(list.length!==1||!s||s.join||s.deferred||!['demo','result'].includes(s.type)||
     s.end!==ctx.story.at(-1).end||s.end-s.start<90||!b?.sourceFingerprint||
     b.sourceFingerprint!==r?.sourceFingerprint||b.id!==r.benchmarkId||!Array.isArray(r.units)||
     !b.cutTimes?.some(t=>frame(t)===s.start)||b.cutTimes.some(t=>frame(t)>s.start&&frame(t)<s.end))return false;
  const at=x=>Math.min(frame(x.end),s.end)-Math.max(frame(x.start),s.start)>3;
  const body=inside.filter(at);
  if(body.some(x=>x.manualScriptEdit||x.captionText?.trim()||x.stage==='cta')||
     !ctx.productionScenes.some(x=>Math.abs(frame(x.end)-s.start)<=3&&x.stage==='cta')||
     !actor.test(s.visual)||!finish.test(s.reason+' '+s.visual)||
     /开口说|讲话|正面口播|对嘴|促单|下单|赶紧冲|直播间/.test([s.reason,s.visual,...body.map(x=>x.visualDescription)].join(' ')))return false;
  const raw=(b.segments||[]).filter(x=>at(x)&&spoken(x.text));
  const normalize=t=>String(t||'').normalize('NFKC').replace(/[\s\p{P}]/gu,'').toLowerCase();
  const credit=x=>/^\(\s*字幕\s*:\s*[a-z][a-z ._-]{1,32}\s*\)$/i.test(x.text.normalize('NFKC'))&&frame(x.start)>=s.start&&frame(x.end)>=s.end-6;
  const supported=t=>!spoken(t)||raw.some(x=>normalize(x.text)===normalize(t));
  if(raw.length>1||!raw.every(credit)||!supported(s.script)||body.some(x=>!supported(x.text))||
     lines.some(x=>x.confirmed||!supported(x.audioText))||
     r.units.some(x=>at(x)&&(!supported(x.text)||!supported(x.audioText)||x.subtitleCues?.some(c=>at(c)&&!c.staticOverlay))))return false;
  // Require a sustained visual demonstration, not just an empty transcript.
  const caption=(r.unmatchedSubtitles||[]).find(c=>c.confidence>=.95&&c.samples>=5&&
    Math.abs(frame(c.start)-s.start)<=5&&frame(c.end)>=s.end-5&&/遮瑕|黑眼圈|熬夜脸|上妆|妆效/.test(c.text));
  return !!(caption||use.test(s.visual+' '+s.reason)&&/无口播|纯音乐|仅音乐|一镜到底/i.test(s.visual+' '+s.reason));
}
function classify(list,inside,hits,lines,ctx){
  const start=list[0].start,end=list.at(-1).end;
  const scenes=inside.filter(s=>Math.min(end,frame(s.end))-Math.max(start,frame(s.start))>3);
  const visual=[...list.map(x=>[x.visual,x.reason,x.overlay,x.title].join(' ')),
    ...scenes.map(x=>[x.visualIntent,x.visualDescription,x.overlay,x.title].join(' '))].join(' ');
  const script=lines.map(u=>u.audioText).join(' ');
  const label=hits.map(m=>m.label).join(' ');
  if(star(label)||star(visual))return 'star';
  const person=actor.test(visual),demo=list.some(s=>s.type==='demo')||use.test(visual);
  const result=list.some(s=>['result','compare'].includes(s.type))||finish.test(visual);
  const speaker=list.some(s=>['speaker','creator'].includes(s.type));
  if(!lines.length){
    if(list.length!==1||speaker||!person||!demo||!result||/口型|对嘴|开口说|正在讲话/.test(visual.replace(/(?:无|没有)(?:说话)?口型/g,'')))return;
    const crosses=u=>Math.min(end,frame(u.end))-Math.max(start,frame(u.start))>3;
    const report=ctx.timingReport;
    if((ctx.benchmark?.segments||[]).some(u=>crosses(u)&&spoken(u.text))||
      report?.units?.some(u=>crosses(u)&&spoken(u.audioText))||
      (ctx.benchmark?.cutTimes||[]).some(t=>frame(t)>start&&frame(t)<end))return;
    const explicit=/纯音乐|无口播|没有口播|仅音乐|只有音乐|背景音乐|BGM|一镜到底/i.test(visual);
    const scanned=Array.isArray(report?.units)&&report.benchmarkId===ctx.benchmark?.id&&
      !!report.sourceFingerprint&&report.sourceFingerprint===ctx.benchmark?.sourceFingerprint;
    if(explicit||scanned)return 'oneTake';
    return;
  }
  if(/KOC|KOL|达人推荐|博主实测/i.test(label+' '+visual))return 'kol';
  // Ordinary narrated B-roll must not become a guest just because it has a face.
  const introduction=/我|你看|给你|我用|大家看|用它|用这|这款|这支|这个|这样|实测|给大家/.test(script);
  const teaching=/出镜|素人|实测|博主|达人|讲解|介绍|演示|示范|口播/.test(visual);
  const host=speaker&&/介绍|讲解|口播|实测|熟练/.test(visual);
  const narratedResult=ctx.frameworkMode&&host&&/遮住|遮掉|看效果|有气质|好自然|自然了|不显|不卡粉|遮得|遮过|遮完|很丝滑|水润了|服帖了/.test(script);
  if(person&&demo&&(result||narratedResult)&&teaching&&(introduction||host)&&(speaker||list.length>1||lines.length>1||/完整/.test(visual)))return 'kol';
  if(ctx.frameworkMode&&(list.some(s=>s.type==='speaker')||
    /正面口播|独立口播|正面说话|对镜讲述|对镜讲解|本人讲解/.test(visual.replace(/(?:无|没有|未见|不是)(?:正面口播|独立口播|正面说话|对镜讲述|对镜讲解|本人讲解)/g,''))))return 'speaker';
}
module.exports={folders,labels,kind,spoken,classify,musicOutro};

// Same source, same generation of that file, no gaps. Never join merely
// because two actions happen to refer to the same product.
function combine(rows,category){
  const clips=rows.slice().sort((a,b)=>a.start-b.start);
  if(!clips.length||!Object.hasOwn(folders,category))throw Error('请选择完整素材和分类');
  if(clips.some(c=>(c.category||c.takeCategory)&&(c.category||c.takeCategory)!==category))throw Error('请选择同一类别的完整段落');
  if(category==='oneTake'&&clips.length!==1)throw Error('一镜到底须是一个连续镜头');
  const first=clips[0];
  for(const [i,c] of clips.entries()){
    if(c.file!==first.file||c.signature!==first.signature||!Number.isFinite(c.start)||!Number.isFinite(c.end)||
      c.start<0||c.end<=c.start||i&&Math.abs(c.start-clips[i-1].end)>.001)
      throw Error('请勾选同一条原片里首尾相接的全部镜头');
  }
  const start=first.start,end=clips.at(-1).end;
  if(frame(end-start)<90)throw Error('整段不足 3 秒，请核对动作或讲述是否完整');
  const id=require('node:crypto').createHash('sha256').update(JSON.stringify([first.file,first.signature,start,end])).digest('hex').slice(0,24);
  return {...first,id,start,end,action:labels[kind({group:folders[category]})],kind:'whole',category,parts:clips.length};
}
function archiveGroups(clips){
  const finished=[],ordinary=[],partial=[];
  let pending=[];
  const flush=()=>{
    for(const row of pending)partial.push({...row,kind:'partial',reason:'整段起止待核对，不单独去字幕'});
    pending=[];
  };
  for(const row of [...clips].sort((a,b)=>a.start-b.start)){
    const role=row.takePart,category=row.takeCategory;
    if(!category){flush();ordinary.push(row);continue}
    if(role==='start'||role==='whole')flush();
    if(pending.length&&(pending[0].takeCategory!==category||Math.abs(pending.at(-1).end-row.start)>.001))flush();
    pending.push(row);
    if(role==='whole'||role==='end'){
      if(role==='whole'||pending[0].takePart==='start'){
        try{finished.push(combine(pending,category));pending=[]}catch{ /* retain incomplete evidence for manual grouping */ }
      }
      flush();
    }
  }
  flush();
  return {finished,ordinary,partial};
}
module.exports.combine=combine;
module.exports.archiveGroups=archiveGroups;
