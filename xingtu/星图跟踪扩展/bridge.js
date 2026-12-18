'use strict';
(()=>{
 const allowed=()=>window.top===window&&['http://127.0.0.1:3260','http://127.0.0.1:3263'].includes(location.origin)&&
  location.pathname==='/content-review-lite.html'&&!location.username&&!location.password;
 if(!allowed())return;
 let queued=false;
 function publish(){
  if(queued||!allowed())return;queued=true;
  setTimeout(async()=>{
   queued=false;
   if(!allowed())return;
   try{const data=await chrome.runtime.sendMessage({op:'snapshot'});
    if(data?.ok&&allowed())window.postMessage({type:'shotflow.xt.data.v2',records:data.records,time:data.time},location.origin)
   }catch{}
  },80)
 }
 window.addEventListener('message',e=>{if(e.source===window&&e.origin===location.origin&&e.data?.type==='shotflow.xt.read.v2')publish()});
 chrome.storage.onChanged.addListener((changes,area)=>{if(area==='local'&&changes.xt2)publish()});publish()
})();
