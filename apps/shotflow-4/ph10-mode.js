'use strict';
const enabled=process.env.SHOTFLOW_PH_STUDIO==='1';
// Joint planning and caption checks belong to the studio, independent of the source filter.
const isStudio=ctx=>enabled&&ctx.workspaceId==='遮瑕液'&&['all','local-ph','ph'].includes(ctx.materialScope);
const target=n=>Math.max(1,Math.min(10,Math.trunc(+n)||10));
const slotLimit=n=>n>5?3:2;
const depth=n=>Math.min(target(n),Math.max(2,Math.ceil(target(n)/slotLimit(n))));
function held(clip){
  return [clip.name,clip.file].some(x=>/【\s*PH\s*】\s*11\.26\.6(?=$|[.\s_–—-])/i.test(x||''))&&
    !(Number(clip.start)>=145.98||Number(clip.end)<=139.22);
}
function sameReference(asset,benchmark){
  if(!benchmark?.path)return false;
  const name=x=>require('node:path').basename(x||'').normalize('NFC').toLowerCase().replace(/^\d+-【ph】/,'【ph】');
  const ref=name(benchmark.path);
  return [asset.path,asset.source?.file,asset.source?.name].some(x=>x&&name(x)===ref);
}
function visualConflict(c){
  return /嘴含|口含|嘴.{0,4}衔|咬着|多段拼接|多次切换|含在嘴|多段状态/.test([c.action,c.description].join(' '));
}
function unsuitable(c){
  const text=[c.action,c.description].join(' ').replace(/(?:无|没有|未见|未出现|不含)(?:明显)?(?:口播|说话|口型)/g,'');
  return visualConflict(c)||/讲解|讲述|口述|口播|开口说|说话/.test(text);
}
function paidEligible(c,seen=new Set()){
  return !held(c)&&!seen.has(c.id)&&!c.protectedOverlap&&c.speaking===false&&c.complete===true&&
    !unsuitable(c)&&
    require('./product-library').consistent(c);
}
module.exports={enabled,isStudio,slotLimit,target,depth,held,visualConflict,unsuitable,sameReference,paidEligible};
