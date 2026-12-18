'use strict';
const fs=require('node:fs');
const path=require('node:path');

// A product owns the ordinary clips, raw footage and dedicated archives. Only
// ordinary clips can be indexed as B-roll without their own review/ingest step.
const dedicated=new Set(['爆款成片','生成成片','重组成片','明星素材','KOL片段','KOC片段','一镜到底','PH补充素材']);
function categoryRoot(root){
  if(!root)return '';
  return path.basename(root)==='各镜头合集'||
    (path.basename(root)==='素材库'&&path.basename(path.dirname(path.dirname(root)))==='产品工作区')?
    path.dirname(root):root;
}
function rawFolder(root){return path.join(categoryRoot(root),'爆款成片')}
function inside(dir,file){
  if(!dir||!file)return false;
  const rel=path.relative(dir,file);
  return rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel);
}
function consistent(source){
  if(!source?.file||!source.name)return false;
  const name=path.basename(source.file).normalize('NFC'),label=source.name.normalize('NFC');
  return name===label||name.replace(/^\d+-【/,'【')===label;
}
function sameFile(x,y){
  try{
    const a=fs.lstatSync(x),b=fs.lstatSync(y);
    return a.isFile()&&b.isFile()&&a.dev===b.dev&&a.ino===b.ino;
  }catch{return false}
}
// Legacy analysis, payment and audit receipts are keyed to the download path.
// They can only be reused for a file actually admitted to this product.
function sources(data,workspace,root){
  const raw=rawFolder(root),cube=path.join(raw,'红魔方');
  const stage=path.join(data,'redcube-sources',workspace);
  const admitted=file=>!!root&&!!file&&path.dirname(file)===stage&&sameFile(file,path.join(cube,path.basename(file)));
  const allowed=file=>!!file&&(!/(?:^|[\\/])redcube-sources(?:[\\/]|$)/i.test(file)||admitted(file));
  const belongs=file=>!!root&&(inside(raw,file)||admitted(file));
  const canonical=file=>{
    if(path.dirname(file)!==cube)return file;
    const original=path.join(stage,path.basename(file));
    return sameFile(file,original)?original:file;
  };
  return {raw,cube,stage,allowed,belongs,canonical};
}
// Only the acquisition step reads a batch tag. An explicit asset list can
// be used instead of a tag. No filter is persisted in a workspace or recipe.
function matchesBatch(file,{tag,ids}){
  const name=path.basename(file).normalize('NFC');
  const match=name.match(/^(?:(\d+)-)?(?:【([^】]+)】)?/);
  if(!tag&&!ids?.length)return false;
  if(tag&&match[2]?.toLowerCase()!==tag.toLowerCase())return false;
  return !ids?.length||!!match[1]&&ids.map(String).includes(match[1]);
}
async function admit({data,workspace,root,files,batch,kind,exclusions}){
  if(!root||!workspace||workspace!==path.basename(workspace)||['.','..'].includes(workspace)||
     !['原片','镜头'].includes(kind)||!(await fs.promises.stat(root)).isDirectory())throw Error('请先核对产品目录和素材类型');
  const {stage,cube}=sources(data,workspace,root);
  const dest=kind==='原片'?cube:path.join(root,'红魔方');
  const report={folder:dest,added:[],existing:[],skipped:[]};
  for(const file of new Set(files)){
    const name=path.basename(file);
    if(path.dirname(file)!==stage||!matchesBatch(file,batch)||!/\.(mp4|mov|m4v|mkv|webm)$/i.test(name)||
       !(await fs.promises.lstat(file)).isFile()||await fs.promises.realpath(file)!==file||
       await exclusions.blockedFile(workspace,file)){
      report.skipped.push(name);continue;
    }
    await fs.promises.mkdir(dest,{recursive:true});
    if(await fs.promises.realpath(dest)!==dest)throw Error('产品目录存在重定向，请核对路径');
    const target=path.join(dest,name);
    if(sameFile(file,target)){report.existing.push(name);continue}
    // Reuse storage and old receipts without overwriting any user file.
    await fs.promises.link(file,target);
    report.added.push(name);
  }
  return report;
}
// Repair only an empty binding pointing to another named workspace that
// already owns the directory. A custom directory or a cleared list wins.
async function repairEmptyBindings(state){
  const map=state.librariesByWorkspace;
  let changed=false;
  for(const [key,root] of Object.entries(map)){
    if(!root||key==='default'||key===state.workspaceId||key!==path.basename(key)||key==='.'||key==='..'||
       state.clearedLibraries?.[key]||state.assetsByWorkspace?.[key]?.length)continue;
    const owner=path.basename(root);
    if(owner===key||!map[owner]||categoryRoot(map[owner])!==root)continue;
    const sibling=path.join(path.dirname(root),key);
    if(!(await fs.promises.lstat(sibling).catch(()=>null))?.isDirectory())continue;
    map[key]=sibling;changed=true;
  }
  return changed;
}
module.exports={repairEmptyBindings,categoryRoot,rawFolder,inside,dedicated,consistent,sources,matchesBatch,admit};
