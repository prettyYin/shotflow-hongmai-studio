'use strict';
const path=require('node:path');
const stock=require('./visual-stock');
const {labels,index}=require('./local-plan');
const unique=values=>[...new Set(values.filter(x=>typeof x==='string'&&x.trim()))];
const tags=[
  ['眼下',/眼下|眼周|眼部|黑眼圈|泪沟/],['脸颊',/面颊|脸颊/],['手背',/手背/],['手臂',/手臂|前臂/],
  ['指腹',/手指|指腹/],['刷头',/刷头|海绵头/],['化妆刷',/化妆刷|粉底刷/],['点涂',/点涂|点按/],
  ['推开',/推开|抹开|晕开/],['拍匀',/拍开|拍匀|拍打/],['试色',/试色/],['取出',/取出|拿出/],
  ['旋转出料',/旋转出料|拧出/],['包装',/包装|管身/],['对比',/前后|对比|左右脸/]
];
// This is a projection of the same enabled time ranges used by the scheduler.
// The reference-dependent overlap never disables a clip in the product library.
function inventory(ctx){
  const entries=index(ctx.assets),visual=ctx.visualStock;
  stock.attach(entries,visual);
  const items=new Map(),groups=new Set();
  let copies=0,overlaps=0;
  for(const x of entries){
    const a=x.a,s=x.segment,origin=path.basename(a.source?.file||a.source?.name||a.path||a.name);
    if(!items.has(a.id))items.set(a.id,{id:a.id,name:a.name,path:a.path,source:origin,derived:!!a.source,
      generated:/镜策[-_]|原版换画面|原画[\d.]+%|裂变成片/.test(origin),
      duration:a.duration,hasAudio:!!a.hasAudio,segments:[]});
    const n=x.end-x.start,fresh=ctx.benchmark&&x.mask?stock.difference(x,x.start,n,n):null;
    const parts=unique([...x.categories.map(t=>labels[t]),...tags.filter(([,re])=>re.test(x.text)).map(([t])=>t),
      s.area,s.tool,s.subject,s.setting,...(s.actions||[]).flatMap(p=>[p.area,p.tool]),...(a.manualTags||[])]);
    const segment={group:x.visualId,copies:x.copies||1,start:x.start,end:x.end,sourceStart:x.start+x.offset,
      fresh,whole:x.kind,visualOnly:x.visualOnly,types:x.categories,tags:parts,action:s.action,
      text:x.text.trim().slice(0,170),complete:s.complete,speaking:s.speaking,overlay:x.overlay,
      unreadable:!!x.unreadable};
    items.get(a.id).segments.push(segment);
    if(x.visualId){
      if(groups.has(x.visualId))copies++;
      groups.add(x.visualId);
    }
    if(fresh!==null&&fresh<n*.2)overlaps++;
  }
  return {workspaceId:ctx.workspaceId,benchmarkId:ctx.benchmark?.id,items:[...items.values()],
    files:items.size,clips:entries.length,groups:groups.size,copies,overlaps,failed:visual?.failed||0,hits:visual?.hits||0};
}
function diagnostics(data){
  const {ctx,budget,body,plans,matchedFrames,maxFresh,editMenu,capacity}=data;
  const {total,blocks,lockedFrames}=ctx.sourceCatalog;
  const stats=new Map(capacity.map(x=>[x.id,x]));
  const byId=new Map(editMenu.map(m=>[m.id,m]));
  const percent=n=>Number((100-100*n/total).toFixed(2));
  const chosen=new Map(plans[0]?.rows.map(p=>[p.id,p]));
  const rows=blocks.map(b=>{
    const ids=b.treatment==='inserts'?b.inserts.map(s=>s.id):[b.id];
    const options=ids.flatMap(id=>byId.get(id)?.choices||[]);
    const counts=ids.map(id=>stats.get(id)).filter(Boolean);
    const picks=ids.map(id=>chosen.get(id)).filter(Boolean);
    const length=b.end-b.start,available=counts.reduce((n,c)=>n+c.choices,0);
    const fresh=counts.reduce((n,c)=>n+c.fresh,0);
    const repeated=options.filter(c=>c.risk==='与对标画面重复'&&!picks.some(p=>p.pinned&&p.assetId===c.id)).length;
    const reason=b.locked?'保留锁定画面':b.status==='未勾选'?b.status:
      b.pending||b.narration==='uncertain'?b.reason:
      counts.some(c=>c.pinned)?'已指定素材':
      b.treatment==='inserts'?'保留达人原声，只换插入画面':
      b.treatment==='whole'?b.reason||'整段换用素材原声和字幕':
      available?'':b.reason||(!options.length?'缺少同类素材':
      repeated&&options.every(c=>c.risk||c.reason)?'去掉重复画面后无合适素材':
      options.every(c=>c.reason&&/时长/.test(c.reason))?'同类素材时长不足':
      options[0].risk||options[0].reason||'没有合适画面');
    const need=!available&&!b.locked&&!b.pending&&b.status!=='未勾选'&&b.narration!=='uncertain'&&b.audio!=='original'&&b.mode==='whole'
      ?'需完整有声的'+b.label:!available&&!b.locked&&!b.pending&&b.status!=='未勾选'&&!b.narration&&b.mode==='visual'
        ?'需'+b.label+'，优先约 '+(length/30).toFixed(2)+' 秒':'';
    const whole=b.mode==='whole'&&b.treatment!=='inserts';
    const eligible=whole&&maxFresh>=budget.lo&&counts[0]?.wholeOptions?
      counts[0].wholeOptions.filter(n=>maxFresh-fresh+n>=budget.lo).length:available;
    const forBatch=whole&&available&&body.requestedOutputCount>1&&!counts.some(c=>c.pinned)
      ?Math.max(0,body.requestedOutputCount-eligible):0;
    return {id:b.id,label:b.label,kind:b.kind,start:b.start,end:b.end,locked:b.locked,
      available,eligible,repeated,fresh,reason,need,forBatch,edgeAdjusted:b.edgeAdjusted,
      selected:picks.reduce((n,p)=>n+p.fresh,0),treatment:b.treatment};
  });
  return {lockedFrames,matchedFrames,maxFresh,withNarration:data.withNarration,minRepeat:percent(maxFresh),lockedRepeat:percent(total-lockedFrames),
    estimate:plans.length?percent(plans[0].fresh):null,shortage:Math.max(0,budget.lo-maxFresh),
    plannedShortage:Math.max(0,budget.lo-(plans[0]?.fresh||0)),rows};
}
module.exports={inventory,diagnostics};
