'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const voiceover=require('./voiceover-policy');
// Frame ranges here are local to the material, not to its parent video.
// These verified defects take priority over a prior positive action receipt.
async function load(root){
  const rows=await fs.readFile(path.join(root,'review-holds.json'),'utf8').then(JSON.parse)
    .catch(e=>{if(e.code==='ENOENT')return [];throw e});
  if(!Array.isArray(rows)||rows.some(r=>!r?.id||!r.signature||!Number.isSafeInteger(r.start)||
     !Number.isSafeInteger(r.end)||r.start<0||r.end<=r.start||!r.reason))throw Error('素材退回区间无效，请核对记录');
  return rows;
}
function conflict(rows,cut){
  const {asset}=cut;
  if(asset.micro){
    const {source,min,frames}=asset.micro;
    return conflict(rows,{...cut,asset:source,sourceStart:min/30,start:0,end:frames/30});
  }
  const begin=Math.round(cut.sourceStart*30),end=begin+Math.round(cut.end*30)-Math.round(cut.start*30);
  return rows.find(r=>r.id===asset.id&&r.signature===asset.signature&&r.start<end&&begin<r.end&&
    !(voiceover.narrated(cut)&&voiceover.lipHold(r)));
}
module.exports={load,conflict};
