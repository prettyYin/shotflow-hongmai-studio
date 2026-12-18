'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');

const norm = name => path.basename(name).normalize('NFC').toLowerCase();
const key = file => path.resolve(file).normalize('NFC');
// Exclusion rules survive rescans, job expiry and changes to the segment IDs.
function loadExclusions(root,videoFingerprint) {
  const file = path.join(root, '.material-exclusions.json');
  const rules = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : {};
  const visuals=new Map();
  const workspaces = new Map(), outputs = new Set(), digests = new Map(), seen = new Map();
  for (const [id, rule] of Object.entries(rules)) {
    const names = new Set(rule.names.map(norm));
    const clips = new Set(rule.clipIds);
    const assets = new Set(rule.assetIds);
    const paths = new Set(rule.assetPaths.map(key));
    const ranges = new Map();
    for (const {name,start,end} of rule.ranges || []) {
      if (!ranges.has(norm(name))) ranges.set(norm(name),[]);
      ranges.get(norm(name)).push({start,end});
    }
    for(const [size,hashes] of Object.entries(rule.sha256BySize||{})){
      if(!digests.has(Number(size)))digests.set(Number(size),new Set());
      for(const hash of hashes)digests.get(Number(size)).add(hash);
    }
    for(const [size,hashes] of Object.entries(rule.videoBySize||{})){
      if(!visuals.has(Number(size)))visuals.set(Number(size),new Set());
      for(const hash of hashes)visuals.get(Number(size)).add(hash);
    }
    for (const dir of rule.outputFolders) outputs.add(key(dir));
    workspaces.set(id, {names, clips, assets, paths, ranges});
  }
  function blocked(id,item) {
    const rule=workspaces.get(id);
    if(!rule || !item)return false;
    const {names,clips,assets,paths,ranges}=rule;
    for(const value of [item.id,item.assetId,item.sourceId,item.parentId,item.source?.parentId,item.source?.id]){
      if(value&&(clips.has(value)||assets.has(value)||clips.has(String(value).replace(/^mediakit-finished-/,''))))return true;
    }
    const source=typeof item.source==='object'&&item.source?item.source:item;
    return [item.name,item.file,item.path,item.sourceFile,item.sourceName,source.name,source.file,
      typeof item.source==='string'?item.source:null].some(value=>{
      if(typeof value!=='string'||!value)return false;
      const base=norm(value);
      if(names.has(base)||paths.has(key(value))||clips.has(base.match(/-finished-([a-f0-9]{24})\.mp4$/)?.[1]))return true;
      return ranges.get(base)?.some(({start,end})=>Math.min(end,source.end)-Math.max(start,source.start)>.009);
    });
  }
  function blockedOutput(file) {
    if (!file) return false;
    let dir = key(file);
    while (dir !== path.dirname(dir)) {
      if (outputs.has(dir)) return true;
      dir = path.dirname(dir);
    }
    return false;
  }
  // Content matches apply even if the same file is renamed or copied to another library.
  async function blockedFile(id,file,stat) {
    if(blockedOutput(file)||blocked(id,{file}))return true;
    if(!digests.size&&!visuals.size)return false;
    stat=stat||await fs.promises.stat(file);
    const hashes=digests.get(stat.size);
    const images=visuals.get(stat.size);
    if(!hashes&&!(images&&videoFingerprint))return false;
    const stamp=[stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(':');
    if(!seen.has(stamp)){
      let match=false;
      if(hashes){
        const hash=createHash('sha256');
        for await(const chunk of fs.createReadStream(file))hash.update(chunk);
        match=hashes.has(hash.digest('hex'));
      }
      if(!match&&images&&videoFingerprint)match=images.has(await videoFingerprint(file));
      seen.set(stamp,match);
    }
    return seen.get(stamp);
  }
  function cleanDraft(id,draft){
    if(!draft||!workspaces.has(id))return draft;
    for(const mode of Object.values(draft.modePlans||{}))if(mode&&typeof mode==="object")cleanDraft(id,mode);
    if([draft.plan,...(Array.isArray(draft.variants)?draft.variants:[]).map(v=>v?.plan)].some(plan=>Array.isArray(plan)&&plan.some(item=>blocked(id,item)))){
      draft.variants=[];draft.plan=[];draft.activeVariant=0;draft.planStale=true;
    }
    for(const [scene,items] of Object.entries(draft.candidatesByScene||{})){
      if(Array.isArray(items))draft.candidatesByScene[scene]=items.filter(item=>!blocked(id,item));
    }
    return draft;
  }
  return {blocked,blockedOutput,blockedFile,cleanDraft};
}
module.exports = {loadExclusions};
