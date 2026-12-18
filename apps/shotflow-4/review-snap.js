'use strict';
const path=require('node:path');
const exec=require('node:util').promisify(require('node:child_process').execFile);
async function refine(edits,source,python){
 const choices=edits.map((item,i)=>({i,item})).filter(({item:x})=>x.source==='subtitle'&&x.matchBoundary===true&&x.end-x.start<=4.1&&
   [x.start,x.end,x.anchor,x.box?.x,x.box?.y,x.box?.width,x.box?.height].every(Number.isFinite)&&x.start>=0&&x.end>x.start&&x.anchor>=x.start&&x.anchor<x.end&&x.box.y>.18&&x.box.y<.92&&x.box.x>=0&&x.box.width>0&&x.box.height>0&&x.box.x+x.box.width<=1.001&&x.box.y+x.box.height<=1.001).slice(0,16);
 if(!choices.length||!python)return edits;
 const payload=choices.map(({item:{start,end,anchor,box:{x,y,width,height}}})=>({start,end,anchor,box:{x,y,width,height}}));
 let found;
 try{
   const r=await exec(python,['-B','-X','utf8',path.join(__dirname,'review-subtitle-edges.py'),source,JSON.stringify(payload)],{windowsHide:true,timeout:65000,maxBuffer:1048576});
   found=JSON.parse(r.stdout);
 }catch{return edits}
 const out=edits.slice();
 choices.forEach(({i,item},j)=>{
   const hit=found[j];
   if(!hit||!(hit.end>hit.start)||!Number.isFinite(hit.fps))return;
   if(out.some((e,k)=>k!==i&&e.source!=='voice'&&hit.start<e.end&&hit.end>e.start))return;
   out[i]={...item,start:hit.start,end:hit.end,edgeFps:hit.fps};
 });
 return out;
}
module.exports={refine};
