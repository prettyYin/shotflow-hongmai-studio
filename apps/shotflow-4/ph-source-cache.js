'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),{createHash}=require('node:crypto');
const {write}=require('./ph-stock');
// Save vision results, never decisions about whether a clip can be used or billed.
async function cachedSource(file,signature,opt,identify){
  const {sourceCache,model,starts,workspaceId,archivedScenes=[],excludeRange}=opt;
  if(!sourceCache||starts||workspaceId!=='遮瑕液')return opt.sourceHitsOnly?null:identify();
  const token=createHash('sha256').update(JSON.stringify(['ph-source-10.2',model,file,signature,workspaceId,archivedScenes.filter(r=>r.source===file)])).digest('hex');
  const target=path.join(sourceCache,token+'.json');
  const hit=await fs.readFile(target,'utf8').then(JSON.parse).catch(()=>null);
  if(hit?.token===token&&['clips','missing','rejected'].every(k=>Array.isArray(hit[k]))){
    const valid=c=>Number.isFinite(c.start)&&Number.isFinite(c.end)&&c.end>c.start&&!excludeRange?.(file,c);
    return {clips:hit.clips.filter(valid),missing:hit.missing.filter(valid),rejected:hit.rejected.filter(valid)};
  }
  if(opt.sourceHitsOnly)return null;
  const data=await identify();
  const st=await fs.stat(file);
  if(signature!==st.size+':'+st.mtimeMs)throw Error('原片已变更，请重新分析');
  if(!data.missing.length){
    await fs.mkdir(sourceCache,{recursive:true});
    await write(target,{...data,token});
  }
  return data;
}
module.exports={cachedSource};
