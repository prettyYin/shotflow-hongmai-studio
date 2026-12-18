'use strict';
// A linked raw shot is selectable only via its reviewed derivative. The
// download folder and unrelated parts of the raw take never enter the pool.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const hashes=new Map();
async function digest(file){
  const stat=await fs.promises.stat(file);
  if(!stat.isFile()||await fs.promises.realpath(file)!==file)throw Error('素材路径已变更');
  const sig=[stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(':');
  if(hashes.get(file)?.sig===sig)return hashes.get(file).hash;
  const hasher=createHash('sha256');
  for await(const bytes of fs.createReadStream(file))hasher.update(bytes);
  const hash=hasher.digest('hex');
  hashes.set(file,{sig,hash});return hash;
}
function aligned(asset,receipt){
  const s=asset.source,seq=receipt?.alignment?.pairs,review=receipt?.review;
  if(!s||!asset.silent||!receipt.silent||receipt.duplicateCheck!==true||!(receipt.nearChecked>0)||
    !s.exception||s.exception!==receipt.rawID||s.file!==receipt.sourceFile||path.basename(s.file)!==s.name||
    !s.name.startsWith(receipt.sourceID+'-【PH】')||asset.id!=='ph-verified-'+receipt.sha?.slice(0,24)||
    !review?.complete||review.overlay!==false||review.speaking!==false||
    !Array.isArray(seq)||seq.length<60||seq.length!==Math.round(s.end*30)-Math.round(s.start*30)||
    !Number.isFinite(s.rawStart)||s.rawStart<0||!Number.isFinite(s.rawEnd)||s.rawEnd<=s.rawStart||
    s.rawStart!==receipt.rawRange?.[0]||s.rawEnd!==receipt.rawRange?.[1]||
    Math.round((s.rawEnd-s.rawStart)*30)!==receipt.frames||Math.round(asset.duration*30)!==receipt.frames)return false;
  const left=seq[0][1],span=seq.at(-1)[1]-left;
  if(span<.65*seq.length||span>1.6*seq.length)return false;
  let sum=0,near=0;
  for(const [i,[source,raw,score]] of seq.entries()){
    if(source!==Math.round(s.start*30)+i||!Number.isInteger(raw)||raw<Math.round(s.rawStart*30)||
       raw>=Math.round(s.rawEnd*30)||!Number.isFinite(score)||score<.96||score>1)return false;
    if(Math.abs(raw-left-i*span/(seq.length-1))<=3)near++;
    sum+=score;
  }
  return sum/seq.length>=.995&&near/seq.length>=.9;
}
async function verified(asset,workspace,exclusions){
  try{
    if(workspace!=='遮瑕液'||asset.source?.rawEvidence!==asset.path+'.json')return false;
    const receipt=JSON.parse(await fs.promises.readFile(asset.path+'.json','utf8'));
    if(!aligned(asset,receipt)||exclusions.blocked(workspace,{file:receipt.sourceFile})||
        exclusions.blocked(workspace,{file:receipt.rawFile})||await exclusions.blockedFile(workspace,asset.path))return false;
    return await digest(asset.path)===receipt.sha&&await digest(receipt.sourceFile)===receipt.sourceHash;
  }catch{return false}
}
module.exports={verified,aligned};
