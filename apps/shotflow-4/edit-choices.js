'use strict';
const {move}=require('./joint-planner');
const F=t=>Math.round(t*30);
function choices(plan=[]){
  return plan.filter(s=>s.pickMode==='pin'||s.pickMode==='keep').map(s=>{
    const start=F(s.sourceRange?.start),end=F(s.sourceRange?.end),pos=F(s.sourceStart??0);
    if(![start,end,pos].every(Number.isSafeInteger)||start<0||end<=start||pos<0||
       s.pickMode==='pin'&&(!s.assetId||s.locked||s.keepOriginal))throw Error('请重新选择手动指定的片段');
    return {sourceRange:{start:start/30,end:end/30},pickMode:s.pickMode,...s.pickMode==='pin'?
      {assetId:s.assetId,sourceStart:pos/30}:{keepOriginal:true,locked:true}};
  }).sort((a,b)=>a.sourceRange.start-b.sourceRange.start);
}
function bind(groups,plan){
  const pins=choices(plan).filter(s=>s.pickMode==='pin');
  for(const pin of pins){
    const start=F(pin.sourceRange.start),end=F(pin.sourceRange.end),pos=F(pin.sourceStart);
    const exact=groups.find(g=>g.start===start&&g.end===end&&!g.locked&&!g.replay);
    const issue=message=>{throw Error('第 '+(start/30).toFixed(2)+' 秒指定素材'+message+'，请在「更换画面」中重选或切回自动')};
    if(!exact)issue('与原画保护或完整动作范围冲突');
    const c=exact.choices.find(c=>c.asset.id===pin.assetId&&c.min<=pos&&pos<=c.max&&
      (!c.evidenceTimes?.length||c.evidenceTimes.every(t=>F(t)>=pos&&F(t)<pos+end-start)));
    if(!c)issue('不满足当前动作、时长或素材范围要求');
    exact.pin=pin;
    exact.legacy=null;
    exact.choices=[{...move(c,pos),min:pos,max:pos,manual:true}];
    exact.priority=10;
    for(const g of groups){
      if(g===exact||g.start>=end||g.end<=start)continue;
      if(g.pin)issue('与其他指定区间重叠');
      g.locked=true;g.choices=[];g.legacy=null;g.replay=false;
    }
  }
  return pins;
}
// The plan's fallback shots follow sentence boundaries. A user selection follows
// the visual cut, so keep it as one reversible interval, without rounding outwards.
function applyKeeps(plan,previousPlan){
  let lastEnd=-1;
  for(const {sourceRange} of choices(previousPlan).filter(s=>s.pickMode==='keep')){
    const start=F(sourceRange.start),end=F(sourceRange.end);
    const inside=plan.filter(s=>F(s.sourceRange.end)>start&&F(s.sourceRange.start)<end);
    const first=inside[0],last=inside.at(-1);
    if(start<lastEnd||!first||F(first.sourceRange.start)>start||F(last.sourceRange.end)<end||
       inside.some((s,i)=>!s.keepOriginal||(i&&F(s.sourceRange.start)!==F(inside[i-1].sourceRange.end))))
      throw Error('保留原画区间和当前时间线冲突，请重新选择');
    const piece=(s,a,b)=>({...s,id:'keep-'+a,sourceRange:{start:a/30,end:b/30},duration:(b-a)/30});
    const kept={...piece(first,start,end),pickMode:'keep',locked:true,
      text:inside.map(s=>s.text).filter(Boolean).join(' '),matchReason:'手动保留原画'};
    const left=F(first.sourceRange.start),right=F(last.sourceRange.end);
    plan.splice(plan.indexOf(first),inside.length,...(left<start?[piece(first,left,start)]:[]),
      kept,...(right>end?[piece(last,end,right)]:[]));
    lastEnd=end;
  }
  return plan;
}
function missing(groups,picks){
  return groups.filter((g,i)=>g.pin&&(!picks[i]||g.pin.assetId!==picks[i].asset.id||F(g.pin.sourceStart)!==picks[i].pos));
}
function menu(groups){
  return groups.filter(g=>!g.locked&&!g.replay&&g.choices.length).map(g=>({
    start:g.start/30,end:g.end/30,brief:g.brief,
    choices:g.choices.filter(c=>!c.asset.micro).map(c=>({id:c.asset.id,start:c.pos/30,min:c.min/30,max:c.max/30}))
  })).filter(row=>row.choices.length);
}
function failureSummary(failures){
  const counts=new Map();
  for(const message of failures){
    const head=String(message).split(' · ')[0];
    counts.set(head,(counts.get(head)||0)+1);
  }
  if(counts.size<2)return failures[0];
  return [...counts].sort((a,b)=>b[1]-a[1]).slice(0,3)
    .map(([label,n])=>label.slice(0,38)+'（'+n+'）').join('、');
}
module.exports={choices,bind,applyKeeps,missing,menu,failureSummary};
