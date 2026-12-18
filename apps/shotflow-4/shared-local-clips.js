'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {consistent,categoryRoot}=require('./product-library');

// Both editors can write finished clips to the same physical folder. On
// discovery, carry across only the exact media record, never a job or a vote.
async function discover(data,workspace,root,existing,exclusions){
  if(workspace!=='遮瑕液'||!root||require('./ph10-mode').enabled)return [];
  const other=await fs.readFile(path.join(data,'state-ph-v10.json'),'utf8').then(JSON.parse).catch(()=>null);
  if(other?.workspaceId!==workspace||other.libraryRoot!==root||!Array.isArray(other.assets))return [];
  const files=new Set(existing.map(x=>x.path)),ids=new Set(existing.map(x=>x.id)),found=[];
  const dir=path.join(root,'成片处理后素材')+path.sep;
  for(const a of other.assets){
    // A separately approved raw take has its own frame-alignment proof.
    // Only index the exact clip filed under this product, once per ID.
    if(a?.id?.startsWith('ph-verified-')){
      if(!a.enabled||a.offline||a.reviewHold||ids.has(a.id)||!a.path)continue;
      const folder=path.join(categoryRoot(root),'PH补充素材','已核对原拍');
      const file=path.join(folder,path.basename(a.path));
      const copy={...a,path:file,registeredFolder:folder,source:{...a.source,rawEvidence:file+'.json'},used:0};
      if(files.has(file)||exclusions.blocked(workspace,copy)||!await require('./ph-linked').verified(copy,workspace,exclusions))continue;
      ids.add(a.id);files.add(file);found.push(copy);
      continue;
    }
    if(!a?.enabled||a.reviewHold||a.offline||!a.silent||!a.source?.file||!a.source?.name||
      !a.path?.startsWith(dir)||files.has(a.path)||ids.has(a.id)||!/^mediakit-finished-[a-f0-9]{24}$/.test(a.id)||
      !a.path.endsWith('-'+a.id.slice(9)+'.mp4')||!a.segments?.some(s=>s.overlay===false)||
      !consistent(a.source)||exclusions.blocked(workspace,a))continue;
    try{
      if(await fs.realpath(a.path)!==a.path)continue;
      const st=await fs.stat(a.path);
      if(!st.isFile()||a.signature!==st.size+':'+st.mtimeMs||await exclusions.blockedFile(workspace,a.path,st))continue;
    }catch{continue}
    ids.add(a.id);files.add(a.path);found.push({...a,used:0});
  }
  return found;
}
module.exports={discover};
