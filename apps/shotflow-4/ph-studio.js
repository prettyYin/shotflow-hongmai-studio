'use strict';
// PH is a separate local workspace. Do not change the running editor's active
// reference, queue, draft or output index. Media and validated receipts stay shared.
const fs=require('node:fs'),path=require('node:path');
process.env.SHOTFLOW_PH_STUDIO='1';
process.env.PORT=process.env.PH_STUDIO_PORT||'3262';
const root=process.env.SHOTFLOW_DATA_ROOT||path.join(__dirname,'data-shotflow');
const target=path.join(root,'state-ph-v10.json');
if(!fs.existsSync(target)){
  const src=JSON.parse(fs.readFileSync(path.join(root,'state.json'),'utf8'));
  if(src.workspaceId!=='遮瑕液')throw Error('首次初始化请先切换至遮瑕液');
  src.jobs=src.jobs.filter(j=>!['running','queued'].includes(j.status));
  fs.writeFileSync(target,JSON.stringify(src),{flag:'wx',mode:0o600});
}
require('./server');
