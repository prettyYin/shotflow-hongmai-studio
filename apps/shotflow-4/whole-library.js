'use strict';
const fs=require('node:fs'),path=require('node:path');
const {folders,kind,spoken}=require('./whole-takes');
const {categoryRoot}=require('./product-library');
const {complete}=require('./creator-segments');
const media=name=>/\.(mp4|mov|m4v)$/i.test(name);

// A backslash is a literal Finder filename character. Also support the Windows
// equivalent, where KOL and KOC may be two nested directories.
function canonical(name){
  if(Object.values(folders).includes(name))return name;
  const label=String(name).normalize('NFKC').trim().toLowerCase();
  if(!/^ko[lc](?:[\\/、+& _-]+ko[lc])?(?:\s*(?:片段|素材))?$/.test(label))return null;
  return label.includes('koc')?folders.koc:folders.kol;
}
function directories(root){
  const dirs=[];
  function list(base){
    try{return fs.readdirSync(base,{withFileTypes:true}).filter(e=>e.isDirectory())}
    catch(err){if(err.code==='ENOENT'||err.code==='ENOTDIR')return [];throw err}
  }
  for(const d of list(root)){
    const group=canonical(d.name);
    if(group)dirs.push({name:d.name,group});
    if(/^ko[lc]$/i.test(d.name))for(const sub of list(path.join(root,d.name))){
      const name=path.join(d.name,sub.name),group=canonical(name);
      if(group)dirs.push({name,group});
    }
  }
  return dirs;
}
function managed(a,root){
  return !!(root&&a.path&&media(a.path)&&canonical(path.relative(categoryRoot(root),path.dirname(a.path))));
}

function describe(a,prior){
  const lines=(a.hints||[]).map(h=>h.text);
  const demo=kind(a)==='oneTake';
  const evidence=[...lines,prior?.description,...(prior?.segments||[]).map(s=>s.description),demo?'':a.transcript].join(' ');
  const labels=[
    [/黑眼圈|眼下|泪沟/,'眼下遮瑕'],[/粉底.{0,9}遮不住/,'粉底遮盖对比'],
    [/痘印|痘痘|泛红|脸上的这些瑕疵/,'局部遮瑕'],[/手背|手臂|试色/,'手部试色'],
    [/旋转出料|转一下/,'旋转出料'],[/点涂|点在|点哪/,'点涂'],[/拍匀|拍开|轻拍|晕开|晕匀|推开了/,'拍开晕匀'],
    [/自然光/,'自然光展示'],[/两侧|左右.{0,4}对比|半脸|遮前遮后/,'左右对比'],
    [/三文鱼/,'三文鱼色'],[/水润|丝滑|乳霜/,'质地介绍'],[/防水|防汗/,demo?'防水展示':'防水讲解'],
  ].filter(([re])=>re.test(evidence)).map(([,name])=>name);
  if(labels.length)return labels.join(' · ');
  if(demo)return prior?.description||'';
  return (prior?.description||lines.slice(0,3).join('，')||a.transcript||'').slice(0,100);
}

// A lyric is not necessarily narration. Keep the raw ASR result in the
// on-disk index and resolve its meaning for this file only. Audio review
// cannot override missing sound, scene cuts, holds or reference overlap.
function musicCheck(check){
  const peak=check.stderr?.match(/max_volume:\s*(-?[\d.]+) dB/);
  if(check.code!==0||!peak)return {indexError:'音画检查未完成'};
  return {audible:Number(peak[1])>-46,singleShot:!/pts_time:/.test(check.stderr)};
}
function resolveMusic(a,setting){
  const audioReview=setting?.audioReview||'auto';
  const hasWords=Array.isArray(a.speech)&&(a.speech.some(s=>spoken(s.text))||(!a.speech.length&&spoken(a.transcript)));
  const evidence=a.musicCheck;
  const issue=a.indexError||(!evidence||!Array.isArray(a.speech)?'正在识别':
    evidence.indexError||(!evidence.audible?'缺少有效配乐':!evidence.singleShot?'检测到切镜，不能整段匹配':
    audioReview==='speech'?'包含口播':hasWords&&audioReview!=='bgm'?'请试听，确认有无口播':''));
  return {...a,audioReview,hasWords,musicVerified:!issue,musicIssue:issue,
    ...(!issue?{speech:[],transcript:''}:{})};
}
function classifyCard(a,prior,setting){
  const demo=kind(a)==='oneTake';
  if(demo)a=resolveMusic(a,setting);
  const enabled=setting?.enabled??(prior?.enabled!==false);
  const duration=a.duration||prior?.duration||0;
  const item={...a,duration,enabled,usableStart:prior?.usableStart??0,
    usableEnd:prior?.usableEnd??duration,reviewHold:prior?.reviewHold};
  const hints=a.hints||[];
  const role=demo?folders.oneTake:kind(a)==='speaker'?folders.speaker:setting?.role||a.folderRole||'KOL / KOC';
  const description=setting?.description||describe(a,prior);
  const reason=!enabled?'已停用':item.reviewHold?'待人工复核':
    duration&&Math.round(duration*30)<90?'不足 3 秒':
    item.usableStart>0||item.usableEnd<duration-.001?'原有裁剪限制，需完整片段':
    a.indexError||(demo?a.musicIssue:!a.speech?'正在识别':!a.transcript?'未检出口播':'')||
    (!complete(item)?(demo?'整段音画需核对':'口播起止需核对'):a.duplicate?'与当前原片重复':
    a.compareError?'原片查重待重试':'');
  const tags=demo?[role,...(a.musicVerified?['配乐无口播']:[]),...description.split(/[·、，,]/).map(t=>t.trim()).filter(t=>t&&t.length<=14).slice(0,6)]:[role,'整段口播'];
  return {...item,role,description,wholeReason:reason,wholeReady:!reason,
    tags:[...new Set(tags)],captions:hints.map(h=>h.text).slice(0,2).join('，')};
}

// Match the whole file only. A take can be valid for other references even
// when part of its performance appears in the currently selected video.
function comparator(makeReview){
  const memo=new Map();
  const w=a=>({file:a.path,start:0,frames:Math.round(a.duration*30)});
  return async(a,b)=>{
    if(!b?.path||!b.duration||!['kol','oneTake','speaker'].includes(kind(a))||!complete(a))return null;
    const stat=await fs.promises.stat(b.path);
    const key=JSON.stringify([a.path,a.signature,b.path,b.duration,stat.size,stat.mtimeMs,stat.ctimeMs]);
    if(!memo.has(key)){
      if(memo.size>=500)memo.delete(memo.keys().next().value);
      memo.set(key,makeReview().overlap(w(a),w(b)).catch(err=>{memo.delete(key);throw err}));
    }
    return memo.get(key);
  };
}
module.exports={canonical,directories,media,managed,describe,classifyCard,comparator,musicCheck};
