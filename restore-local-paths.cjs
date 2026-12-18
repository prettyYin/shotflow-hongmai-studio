
const fs=require('node:fs'),path=require('node:path');
const root=__dirname,marker=path.join(root,'portable-origin.json');
// A clean source checkout has no portable user-state metadata.
if (!fs.existsSync(marker)) process.exit(0);
const origin=JSON.parse(fs.readFileSync(marker,'utf8'));
if(origin===root)process.exit(0);
const old=origin.replace(/\\/g,'/').toLowerCase()+'/';
function translate(v){
 if(typeof v==='string'&&v.replace(/\\/g,'/').toLowerCase().startsWith(old)){
   return path.join(root,v.slice(old.length));
 }
 if(Array.isArray(v))return v.map(translate);
 if(v && typeof v==='object')return Object.fromEntries(Object.entries(v).map(([k,value])=>[translate(k),translate(value)]));
 return v;
}
function rewrite(dir){
 for(const e of fs.readdirSync(dir,{withFileTypes:true})){
  const f=path.join(dir,e.name);
  if(e.isDirectory())rewrite(f);
  else if(e.isFile()&&f.endsWith('.json')){
   const raw=fs.readFileSync(f,'utf8');
   const before=JSON.parse(raw.replace(/^\\uFEFF/,''));
   const after=JSON.stringify(translate(before),null,2);
   if(JSON.stringify(before)===JSON.stringify(JSON.parse(after)))continue;
   fs.writeFileSync(f+'.portable-tmp',after);
   fs.renameSync(f+'.portable-tmp',f);
  }
 }
}
const copies=JSON.parse(fs.readFileSync(path.join(root,'portable-copies.json'),'utf8'));
for(const [target,source] of Object.entries(copies)){
 const dest=path.join(root,target);
 if(fs.existsSync(dest))continue;
 fs.mkdirSync(path.dirname(dest),{recursive:true});
 fs.copyFileSync(path.join(root,source),dest);
}
if(fs.existsSync(path.join(root,'data')))rewrite(path.join(root,'data'));
fs.writeFileSync(marker,JSON.stringify(root));
