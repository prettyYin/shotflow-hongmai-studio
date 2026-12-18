'use strict';
const path=require('node:path'),fs=require('node:fs/promises'),{createHash,randomUUID}=require('node:crypto');
const {videoFingerprint}=require('./finished-duplicates');
const {frameReader,governor}=require('./vision-runtime');
const vision=require('./library-vision'),v9=require('./production-v9'),holds=require('./review-holds');
const {visualConflict}=require('./ph10-mode');
const targets=[
 ['compare','同人眼下前后对比',257,5,/对比|妆前妆后|一侧.{0,6}另一侧/,/眼下|黑眼圈|下眼|泪沟|眼周/],
 ['cream','乳霜质地推开融合',255,5,/质地|乳霜|膏体|料体|延展性/,/推开|延展|晕开|涂抹均匀/],
 ['brush','刷头及质地展示',189,2,/刷头|海绵头|笔头|出料口/,/展示|特写|出料|质地/],
 ['open','开盖及产品展示',132,2,/拔.{0,5}(?:盖|帽)|取下.{0,4}(?:盖|帽)|开盖|打开.{0,6}(?:盖|帽)|旋开/],
 ['pain','黑眼圈痛点',116,3,/黑眼圈|眼周暗沉|眼下暗沉|泪沟/,/素颜|展示|指向|指着|妆前|特写/],
 ['hold','手持产品展示',83,2,/手持|手拿|拿起|举起|握住/,/笔身|包装|产品|遮瑕笔|遮瑕液/],
 ['eye','完整眼下上妆',168,5,/眼下|下眼|泪沟|眼周|黑眼圈/,/点涂|涂抹|拍开|晕开|推开/],
 ['orange','橘色校色',171,3,/橘|橙|三文鱼/,/校色|调色|涂|试色|遮瑕/],
 ['water','防水防汗实验',127,3,/淋水|水流|湿水|喷水|冲水|遇水|水珠|浇水/,/擦|抹|蹭/],
 ['finish','完妆效果',113,2,/完妆|妆效|妆后|上妆后|遮瑕后|遮盖效果/],
 ['twist','旋转出料',121,3,/旋转|转动|旋动|拧动|扭动/,/出料|溢出|挤出|流出|渗出/]
];
// Match priority slots first. A supplemental slot may move an existing take
// to another qualified take, but cannot evict a filled priority slot.
const primary=['compare','cream','orange','eye','water','twist','pain'];
const digest=o=>createHash('sha256').update(JSON.stringify(o)).digest('hex');
const base=root=>path.join(root,'ph-intake-v10');
async function read(file){return fs.readFile(file,'utf8').then(JSON.parse).catch(()=>null)}
async function write(file,row){
  const temp=file+'.'+randomUUID();
  try{await fs.writeFile(temp,JSON.stringify(row),{flag:'wx',mode:0o600});await fs.rename(temp,file)}
  finally{await fs.rm(temp,{force:true})}
}
// Use the same eligible pool for the stock report, the planner and gap detection.
const active=(a,scope='all')=>a.enabled&&!a.offline&&!a.reviewHold&&!a.creatorAudio&&
  (v9.inScope(a,scope)||scope==='ph'&&a.source?.exception===22178169&&a.id.startsWith('ph-supplement-'));
function key(a,st,model){return digest(['ph10.2a',model,a.path,st.size,st.mtimeMs,st.ctimeMs,a.signature,a.usableStart,a.usableEnd,a.duration])}
async function locate(a,root,model){
  const st=await fs.stat(a.path),id=key(a,st,model),file=path.join(base(root),id+'.json');
  return {file,id,record:await read(file)};
}
async function enrich(ctx,{root,model}){
  if(ctx.workspaceId!=='遮瑕液'||!['all','ph',v9.LOCAL_PH].includes(ctx.materialScope))return;
  for(const a of ctx.assets.filter(a=>active(a,ctx.materialScope))){
    const {record,id}=await locate(a,root,model).catch(()=>({}));
    if(!record||record.id!==id)continue;
    a.stockId=record.fingerprint;
    if(record.clip){
      const c=stockClip(a,record);
      // A whole-file stock observation must not replace distinct local shot annotations.
      if(a.segments?.length>1&&!v9.fromCube(a))continue;
      a.segments=(a.segments||[]).map(s=>{
        if(s.end<=c.start||s.start>=c.end)return s;
        // A specialist recovery has its own clock, second-pass results and
        // ordered evidence. Never transfer its verdict to the entire parent.
        if(record.recovery?.clip===c&&a.silent===true&&s.start<=c.start&&c.end<=s.end&&
          c.end-c.start>=2&&c.complete===true&&c.speaking===false&&c.overlay===false&&
          !require('./ph10-mode').unsuitable(c)&&c.actions?.some(x=>x.evidenceTimes?.length===3&&
            x.evidenceTimes.every((n,i,t)=>n>=c.start&&n<c.end&&(!i||t[i-1]<n))))
          return {...c,start:c.start,end:c.end};
        const merged={...s,...c,start:Math.max(c.start,s.start),end:Math.min(c.end,s.end),
          speaking:s.speaking===true||c.speaking===true?true:c.speaking??s.speaking,
          visualConflict:visualConflict(c)||visualConflict(s),
          // Generic vision also sees retained legal text. Keep the specialist subtitle
          // verdict on previously cleaned imports, subject to cut and final review.
          graphicOverlay:c.overlay,overlay:captionFlag(a,s,c)};
        // Preserve a conflicting catalogue label only as a retrieval hint.
        // Keep the newer trim, quality flags and text restrictions.
        if(s.overlay===false&&s.complete!==false&&
           /试色|色条|色块/.test(s.description)&&/三文鱼色/.test(s.description)&&
           !/多色|多种|几种|色板|橘色|黄色/.test(s.description)&&
           /手臂|前臂|手背|手腕/.test(c.description)&&/试色|色条|色块/.test(c.description)&&
           /米色|肤色/.test(c.description))merged.swatchHint='三文鱼色';
        if(s.complete===false)merged.complete=false;
        return merged;
      });
    }
  }
}
function captionFlag(a,s,c){
  if(s.overlay===true)return true;
  if(s.overlay===false&&a.silent===true&&(a.source?.cloudTaskId||a.id.startsWith('ph-supplement-')))return false;
  return c.overlay??s.overlay;
}
// Prefer a complete clean demonstration over an old crop made solely to
// hide speech. A recovery of an otherwise unusable parent stays independent.
function usablePicture(a,c){
  return c?.complete===true&&!visualConflict(c)&&a.segments?.some(s=>captionFlag(a,s,c)===false&&
    !visualConflict(s)&&s.complete!==false&&s.start<=c.start+.001&&s.end>=c.end-.001)===true;
}
function stockClip(a,data){
  return data.clip?.speaking===true&&usablePicture(a,data.clip)?data.clip:data.recovery?.clip||data.clip;
}
function candidates(text,frames){
  const tags=targets.filter(([, ,n,,...patterns])=>frames>=n&&patterns.every(p=>p.test(text))).map(t=>t[0]);
  // A wet orange swatch demonstrates water resistance, not colour correction.
  if(tags.includes('water')||/防水测试|防汗测试/.test(text))return tags.filter(tag=>tag!=='orange');
  return tags;
}
function countStock(rows){
  // A take may be searchable under many labels. Allocate it to at most one slot.
  const groups=targets.map(([id,name,frames,goal])=>({id,name,frames,goal,priority:primary.includes(id),ready:0,items:[]}))
    .sort((a,b)=>Number(b.priority)-Number(a.priority)||primary.indexOf(a.id)-primary.indexOf(b.id));
  const eligible=rows.filter(r=>r.eligible&&r.fingerprint).sort((a,b)=>a.tags.length-b.tags.length||String(a.assetId).localeCompare(String(b.assetId)));
  const owner=new Map();
  function place(slot,seen){
    for(const row of eligible){
      if(!row.tags.includes(slot.id)||seen.has(row.fingerprint))continue;
      seen.add(row.fingerprint);
      const prev=owner.get(row.fingerprint);
      if(!prev||place(prev.slot,seen)){owner.set(row.fingerprint,{slot,row});return true}
    }
    return false;
  }
  for(const g of groups)for(let i=0;i<g.goal;i++)place(g,new Set());
  for(const {slot,row} of owner.values()){slot.items.push(row.assetId);slot.ready++}
  for(const g of groups)g.missing=g.goal-g.ready;
  const core=groups.filter(g=>g.priority);
  return {groups,ready:owner.size,goal:groups.reduce((n,g)=>n+g.goal,0),reviewed:rows.filter(r=>r.reviewed).length,
    coreReady:core.reduce((n,g)=>n+g.ready,0),coreGoal:core.reduce((n,g)=>n+g.goal,0),
    recovered:new Set(eligible.filter(r=>r.recovered).map(r=>r.fingerprint)).size,
    unique:new Set(eligible.map(r=>r.fingerprint)).size,total:rows.length};
}
async function scan(ctx,{root,model=vision.MODEL,run,ffmpeg,readTimeline,apiKey,progress=()=>{},inspectOnly=false,recoverSpeech=false,controller=governor(),analyze=vision.analyzeAsset}){
  if(ctx.workspaceId!=='遮瑕液'||!['all','ph',v9.LOCAL_PH].includes(ctx.materialScope))throw Error('仅支持遮瑕液素材库');
  const dir=base(root);
  if(!inspectOnly)await fs.mkdir(dir,{recursive:true});
  const jobs=ctx.assets.filter(a=>active(a,ctx.materialScope)).sort((a,b)=>b.duration-a.duration);
  const pending=new Map(),rows=[],decode=require('./finished-materials').limitLocalChecks(2);
  const batchReader=frameReader({run,ffmpeg,readTimeline});
  const reader=(...args)=>decode(()=>batchReader(...args));
  const limits=ctx.reviewHolds||await holds.load(root);
  let next=0,hits=0;
  async function worker(){
    while(next<jobs.length){
      const a=jobs[next++],row={assetId:a.id,name:a.name,reviewed:false,eligible:false,tags:[]};
      try{
        const {file,id,record}=await locate(a,root,model);
        let data=record?.id===id?record:null;
        if(data)hits++;
        if(!data&&!inspectOnly&&!controller.paused){
          const start=a.usableStart||0,end=Math.min(a.duration,a.usableEnd||a.duration),range={start,end};
          const fingerprint=await videoFingerprint(a.path,range,{ffmpeg,run,cache:path.join(root,'video-fingerprints-v1')});
          const takeKey=digest([fingerprint,start,end]);
          if(!pending.has(takeKey))pending.set(takeKey,(async()=>{
            const imageFile=path.join(dir,digest(['ph10.2a',model,fingerprint,start,end])+'.take');
            const prior=await read(imageFile);
            if(prior?.fingerprint===fingerprint)return prior;
            if(!apiKey)throw Error('豆包未配置');
            const [clip]=await analyze(a,{product:'三资堂快遮遮瑕液',model,apiKey,ranges:[range],readFrames:reader,
              precise:true,groupController:controller});
            const entry={fingerprint,clip:clip||null,reviewedAt:new Date().toISOString()};
            await write(imageFile,entry);return entry;
          })());
          const result=await pending.get(takeKey);
          if((await locate(a,root,model)).id!==id)throw Error('素材已变更，等待重扫');
          data={...result,id};await write(file,data);
        }
        if(data){
          if(recoverSpeech&&!inspectOnly&&apiKey&&a.silent===true&&data.clip?.speaking===true&&!usablePicture(a,data.clip)&&
             data.clip.end-data.clip.start>=4&&!controller.paused&&!data.recovery&&
             a.segments?.some(s=>s.speaking!==true&&s.complete!==false&&s.overlay===false)&&
             !holds.conflict(limits,{asset:a,start:0,end:data.clip.end-data.clip.start,sourceStart:data.clip.start})){
            try{
              const clip=await require('./ph-recover').recover(a,data.clip,{apiKey,model,readFrames:reader,controller,analyze});
              if(clip!==undefined){
                if((await locate(a,root,model)).id!==id)throw Error('素材已变更，等待重扫');
                data={...data,recovery:{version:1,clip}};await write(file,data);
              }
            }catch(error){row.recoveryError=error.message.slice(0,120)}
          }
          const c=stockClip(a,data);row.reviewed=true;row.fingerprint=data.fingerprint;
          if(data.recovery)row.recovered=!!c&&c===data.recovery.clip;
          if(c){
            const conflict=holds.conflict(limits,{asset:a,start:0,end:c.end-c.start,sourceStart:c.start,voiceover:true});
            row.graphics=c.overlay===true;
            row.eligible=!conflict&&usablePicture(a,c);
            row.action=c.action;row.seconds=c.end-c.start;row.start=c.start;row.end=c.end;
            row.tags=candidates([c.action,c.description,c.visibleProduct].filter(Boolean).join(' '),Math.floor(row.seconds*30+.001));
            if(!row.eligible)row.reason=conflict?'素材区间已退回':c.overlay?'叠字':c.complete===false?'动作不完整':'需核实';
          }else row.reason='未识别到明确动作';
        }else row.reason=controller.paused||'尚未复核';
      }catch(e){row.reason=e.message.slice(0,150)}
      rows.push(row);progress(rows.length,jobs.length,row,controller.stats);
    }
  }
  await Promise.all(Array.from({length:3},worker));
  return {...countStock(rows),hits,rows,requests:controller.stats.calls,paused:controller.paused,updatedAt:new Date().toISOString()};
}
module.exports={targets,candidates,enrich,countStock,scan,write,base,active};
