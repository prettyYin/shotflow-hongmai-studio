'use strict';
process.env.SHOTFLOW_PH_STUDIO='1';
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs/promises'),os=require('node:os');
const ph=require('../ph10-mode'),v9=require('../production-v9'),stock=require('../ph-stock');
const {rank,distinctOffers,prep}=require('../ph-refill');
const {selectAnalysis}=require('../ph-transfer');
const {cachedSource}=require('../ph-source-cache');
const {jointSelection}=require('../adaptive-planner');
const tmp=async t=>{const root=await fs.mkdtemp(path.join(os.tmpdir(),'ph-unit-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));return root};
const clip=(id='a',extra={})=>({id,file:'/input/100-【PH】7.1.mp4',name:'【PH】7.1.mp4',start:1,end:7,
  description:'旋动笔身后，刷头处有液体渗出',action:'旋转出料',complete:true,speaking:false,...extra});
const group=[{id:'twist',missing:2}];
test('新版遮瑕液默认全库，旧页面的仅 PH 参数不会再次隐藏本地镜头',async t=>{
  const root=await tmp(t);
  const local={id:'local',name:'手背试色.mp4',path:path.join(root,'手背试色.mp4'),enabled:true,group:'产品镜头',duration:4};
  const cube=tag=>({name:'1000123456-【'+tag+'】产品.mp4',file:path.join(root,'redcube-sources','遮瑕液','1000123456-【'+tag+'】产品.mp4')});
  const external={...local,id:'external',source:cube('PH')};
  const other={...external,id:'other',name:'【PH】改名.mp4',source:cube('其他')};
  const assets=[local,external,other,{...local,id:'off',enabled:false},{...local,id:'missing',offline:true},
    {...local,id:'held',reviewHold:true},{...local,id:'deleted'},{...external,id:'ph-verified-no-receipt'}];
  for(const materialScope of ['ph','all','local-ph',undefined]){
    const ctx={workspaceId:'遮瑕液',assets};
    await v9.applyScope(ctx,{materialScope},{blocked:(_,a)=>a.id==='deleted'});
    assert.equal(ctx.materialScope,'all');
    assert(ph.isStudio(ctx));
    assert.deepEqual(ctx.assets.filter(a=>a.enabled).map(a=>a.id),['local','external','other']);
    const inventory=await stock.scan(ctx,{root,inspectOnly:true});
    assert.deepEqual(inventory.rows.map(x=>x.assetId).sort(),['external','local','other']);
    assert.equal(inventory.requests,0);
  }
  assert.equal(v9.scopeFor({},'软膜'),'all');
  assert(!ph.isStudio({workspaceId:'软膜',materialScope:'local-ph'}));
  assert(stock.active(other));
  assert(!stock.active(other,'local-ph'));
  assert(!stock.active(local,'ph'));
  assert(!stock.active({...local,creatorAudio:true},'local-ph'));
  assert(ph.paidEligible(clip('local',{name:local.name,file:local.path})));
});
test('专用工作台排除达人、原片自身、画面衍生和保留不付费的区间',()=>{
  assert(!v9.inScope({creatorAudio:true,source:clip()},'ph'));
  const reference={path:'/x/【PH】7.1.mp4'};
  assert(ph.sameReference({source:clip()},reference));
  assert.equal(rank([clip()],group,reference).length,0);
  assert(!ph.paidEligible(clip('held',{file:'/x/【PH】11.26.6-x.mp4',name:'【PH】11.26.6-x.mp4',start:140,end:143})));
  assert(ph.paidEligible(clip()));
  assert(!ph.paidEligible(clip('mouth',{description:'嘴里衔着白色笔盖'})));
  assert.equal(ph.target(),10);assert.equal(ph.target(2),2);assert.equal(ph.target(30),10);
});
test('库存按画面指纹一段只算一次，动作时长和缺口分别计算',()=>{
  const result=stock.countStock([
    {assetId:1,eligible:true,fingerprint:'abc',tags:['brush','eye']},
    {assetId:2,eligible:true,fingerprint:'abc',tags:['eye']},
    {assetId:3,eligible:true,fingerprint:'def',tags:['brush']},
    {assetId:4,eligible:false,fingerprint:'ghi',tags:['eye']}]);
  assert.equal(result.ready,2);assert.equal(result.unique,2);assert.equal(result.goal,35);
  assert.equal(result.coreGoal,27);assert.equal(result.coreReady,1);
  assert(!stock.candidates('同人眼下妆效对比',256).includes('compare'));
  assert(stock.candidates('同人眼下妆效对比',257).includes('compare'));
  assert(!stock.candidates('眼下涂抹遮瑕液后推开',380).includes('cream'));
  assert(stock.candidates('手背淋水后擦拭',128).includes('water'));
});
test('相同画面优先计入七项补料目标，不因异步返回顺序或缺失指纹重复，费用保留区间检查两种来源名',()=>{
  const rows=[{assetId:1,eligible:true,fingerprint:'x',tags:['hold','eye'],recovered:true},
    {assetId:2,eligible:true,fingerprint:'x',tags:['hold','eye'],recovered:true},
    {assetId:3,eligible:true,tags:['eye']},{assetId:4,eligible:false,fingerprint:'z',tags:['eye'],recovered:true}];
  const r=stock.countStock(rows);
  assert.deepEqual(r,stock.countStock(rows.reverse()));
  assert.deepEqual([r.coreReady,r.ready,r.unique,r.recovered],[1,1,1,1]);
  assert(ph.held({name:'别名',file:'00-【PH】 11.26.6_12.mp4',start:141,end:150}));
  assert(!ph.held({name:'【PH】11.26.60.mp4',start:141,end:150}));
});
test('忽略重复范围、扩框、非 PH、口播、未知动作或重复提议',()=>{
  const item=extra=>({clip:clip('x',extra)});
  const items=[item({file:'/input/X.mp4'}),item({complete:null}),item({speaking:true}),item({description:'口述展示产品'}),
    {...item({}),expanded:true},item({}),item({id:'b',start:3,end:10}),item({id:'c',start:7,end:12}),item({id:'d',start:13,end:20})];
  assert.deepEqual(distinctOffers(items,group).map(x=>x.clip.id),['x','c']);
});
test('只提交通过预检且确有缺口的片段，先写入记录，未启用和对标改变时不提交',async()=>{
  for(const [allow,current] of [[true,true],[true,false],[false,true]]){
    let calls=0,recorded=false;
    const r=await prep({queue:[clip()],groups:group,allow,current:()=>current,report:()=>{},checkDisk:async()=>{},
      record:async items=>{assert.equal(items.length,1);recorded=true},
      run:async(list,approved)=>{
        calls++;
        if(calls===1)return {saved:[1],pending:[{clip:clip(),key:'k',seconds:6}]};
        assert(recorded);assert.equal(approved.size,1);
        return {saved:[2],receipts:[{id:'only'}]};
      }});
    assert.equal(calls,allow&&current?2:1);assert.equal(r.saved.length,calls);
    assert.equal(r.pending.length,2-calls);
  }
});
test('空间不足不启动任务，先保留已经通过的部分',async()=>{
  const small=v9.budget(5991,'1080',500);
  await assert.rejects(prep({checkDisk:()=>v9.checkSpace(small),run:()=>assert.fail()}),/磁盘空间不足/);
  const rolling=v9.budget(5991,'1080',2*1024**3,10);
  assert(rolling.ok&&!rolling.batchFits);
});
test('只接收新完成的同库拆解，禁止混入其他工作区和处理中任务',()=>{
  const input=clip('unlabelled',{name:'本地.mp4',file:'/ph/爆款成片/本地.mp4'});
  const job={id:'a',workspaceId:'遮瑕液',status:'completed',type:'finished-materials-analysis',
    result:{libraryRoot:'/ph',sourceFiles:[input.file,clip().file],candidates:[input,clip()]}};
  const state={workspaceId:'遮瑕液',jobs:[],libraryRoot:'/ph'};
  const picked=selectAnalysis(state,{jobs:[job]});
  assert.equal(picked.result.candidates.length,1);assert.equal(picked.result.sourceFiles.length,1);
  assert(!selectAnalysis(state,{jobs:[{...job,status:'running'}]}));
  assert(!selectAnalysis({...state,jobs:[picked]},{jobs:[job]}));
  assert(!selectAnalysis({...state,libraryRoot:'/elsewhere'},{jobs:[job]}));
});
test('识别缓存复用并重新核对禁用区间，源文件改变后不复用',async t=>{
  const sourceCache=await tmp(t),file=path.join(sourceCache,'【PH】测试.mp4');
  let n=0;
  const run=async excludeRange=>{
    const st=await fs.stat(file);
    return cachedSource(file,st.size+':'+st.mtimeMs,{sourceCache,model:'m',workspaceId:'遮瑕液',excludeRange},async()=>{
      n++;return {clips:[clip()],missing:[],rejected:[]};
    });
  };
  await fs.writeFile(file,'x');assert.equal((await run()).clips.length,1);assert.equal((await run(()=>true)).clips.length,0);assert.equal(n,1);
  await fs.appendFile(file,'y');await run();assert.equal(n,2);
});
test('联合预排不把相似候补计入产能，执行画面差异和选区复用上限',()=>{
  const row=i=>({pass:true,parts:[{i:0,start:0,end:100,id:'fixed',origin:'s'},...[0,1,2].map(k=>({
    i:k+1,start:101+150*k,end:251+150*k,id:i+'-'+k,origin:i+'-'+k}))]});
  const rows=[row(1),row(1),row(2),row(3),row(4),{...row(5),pass:false}];
  assert.equal(jointSelection([{}],rows,[],5).length,2);
  assert.equal(jointSelection([{}],rows,[],10).length,3);
  assert.equal(jointSelection([{replay:true}],rows,[row(1)],10).length,4);
});
test('AI 漏回部分镜头时分组补查，成功后彻底离线复用',async t=>{
  const root=await tmp(t),file=path.join(root,'source.mp4');
  await fs.writeFile(file,'sample');
  const ctx={workspaceName:'遮瑕液',productionScenes:[{start:0,end:6,text:'演示'}],benchmark:{path:file,cutTimes:[1,2,3,4,5],sourceFingerprint:'m'}};
  let requests=0;
  const reviewer=require('../continuity').reviewer({root,model:'demo',apiKey:'test',readFrames:async(_,times)=>times.map(()=>Buffer.from('test')),
    controller:{perform:f=>f()},request:async(url,req)=>{
      const first=JSON.parse(JSON.parse(req.body).messages[1].content[0].text);
      const rows=(first.requestedIds||[]).map(id=>({id,type:'product',join:false}));requests++;
      return {ok:true,status:200,json:async()=>({choices:[{message:{content:JSON.stringify({rows})}}]})};
    }});
  const result=await reviewer.source(ctx,180);
  assert.equal(requests,3);assert.equal(result.length,6);assert(result.every(x=>x.type==='product'&&!x.deferred));
  await reviewer.source(ctx,180,true);assert.equal(requests,3);
});
test('同库镜像仅导入文件存在且签名一致的静音素材，保留原有禁用状态',async t=>{
  const libraryRoot=await tmp(t),dir=path.join(libraryRoot,'成片处理后素材');await fs.mkdir(dir);
  const file=path.join(dir,'a.mp4');await fs.writeFile(file,'x');const stat=await fs.stat(file);
  const {mirror}=require('../ph-transfer');
  const a={id:'mediakit-finished-'+'a'.repeat(24),name:'a.mp4',path:file,signature:stat.size+':'+stat.mtimeMs,enabled:true,silent:true,segments:[{start:0,end:1}],source:clip()};
  const ctx={workspaceId:'遮瑕液',libraryRoot,assets:[]};
  assert.equal(await mirror(ctx,{...ctx,assets:[{...a,silent:false},{...a,signature:'bad'},{...a,source:clip('x',{name:'xxx'})}]}),0);
  assert.equal(await mirror(ctx,{...ctx,assets:[a]}),1);
  ctx.assets[0].enabled=false;assert.equal(await mirror(ctx,{...ctx,assets:[{...a,enabled:true}]}),0);assert.equal(ctx.assets[0].enabled,false);
});
test('长语音内仅恢复多帧口播字幕，校正逐帧证据绑定原文与时间，锁定或人工编辑不变',()=>{
  const {derive}=require('../ph-captions');
  const scene={start:0,end:3,id:'s',text:'对照'};
  const report={benchmarkId:'b',sourceFingerprint:'abc',units:[{start:0,end:3,audioText:'使用前使用中使用后'}],
    unmatchedSubtitles:['使用前','使用中','使用后'].map((text,i)=>({text,id:i,start:i,end:i+1,confidence:.97,samples:3}))};
  const input={productionScenes:[scene],benchmark:{id:'b',sourceFingerprint:'abc'},timingReport:report};
  const proof=[{start:0,end:1,original:'使用前',text:'上妆前',times:[.1,.3]}];
  for(const protect of [{locked:true},{retainOriginal:true},{captionText:'手动指定'},{manualScriptEdit:true}]){
    const ctx={...input,productionScenes:[{...scene,...protect}]};derive(ctx,proof);
    assert(!ctx.phCaptionEvidence);
  }
  const wrong={...input,benchmark:{...input.benchmark,sourceFingerprint:'other'}};derive(wrong,proof);
  assert(!wrong.phCaptionEvidence);derive(input,proof);assert.equal(scene.text,'对照');
  assert.equal(input.productionScenes[0].text,'上妆前使用中使用后');assert.equal(input.phCaptionEvidence.aligned,3);
});
test('一段素材口播后仍有完整动作，只有定位和二次复审都通过才可回收',async()=>{
  const {recover,range}=require('../ph-recover');
  const selection={first:3,last:15,found:true,complete:true,oneScene:true,speaking:false,captions:false};
  assert.equal(range({...selection,speaking:true},Array.from({length:15},(_,i)=>i)),undefined);
  const opts={apiKey:'test',model:'test',controller:{perform:f=>f()},readFrames:async(_,ns)=>ns.map(()=>Buffer.from('frame')),
    request:async()=>({ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(selection)}}]})})};
  const clip={start:0,end:6,speaking:true};
  for(const speaking of [true,false]){
    const value=await recover({silent:true,path:'demo'},clip,{...opts,analyze:async(_,{ranges:[r]})=>[{...r,complete:true,speaking,action:'眼下推开',actions:[{evidenceTimes:[r.start,r.start+1,r.end-.1]}]}]});
    if(speaking)assert.equal(value,null);else assert(value.start>0&&value.end<6);
  }
  assert.equal(await recover({silent:false},clip,opts),undefined);
});
test('同源原拍仅核准逐帧对齐的派生区间，色块防水不计橘色校色',async t=>{
  const root=await fs.realpath(await tmp(t)),pathPH=path.join(root,'1000000000-【PH】abc.mp4'),file=path.join(root,'演示.mp4');
  const {verified}=require('../ph-linked');
  const sha=s=>require('crypto').createHash('sha256').update(s).digest('hex');
  const evidence={sourceID:'1000000000',sourceFile:pathPH,sourceHash:sha('ref'),rawID:12345,rawFile:'/raw',
    rawRange:[2,7],silent:true,frames:150,duplicateCheck:true,nearChecked:1,sha:sha('silent'),
    review:{complete:true,overlay:false,speaking:false},alignment:{pairs:Array.from({length:90},(_,i)=>[i+600,i+90,1])}};
  const a={id:'ph-verified-'+evidence.sha.slice(0,24),path:file,silent:true,duration:5,source:{name:path.basename(pathPH),
    file:pathPH,start:20,end:23,rawStart:2,rawEnd:7,exception:12345,rawEvidence:file+'.json'}};
  const verify=()=>verified(a,'遮瑕液',{blocked:()=>false,blockedFile:async()=>false});
  await fs.writeFile(pathPH,'ref');await fs.writeFile(file,'silent');
  const record=()=>fs.writeFile(file+'.json',JSON.stringify(evidence));
  await record();assert(await verify());
  const folder=path.join(root,'PH补充素材','已核对原拍');
  await fs.mkdir(folder,{recursive:true});
  const other={workspaceId:'遮瑕液',libraryRoot:root,assets:[{...a,enabled:true}]};
  await fs.writeFile(path.join(root,'state-ph-v10.json'),JSON.stringify(other));
  const discover=existing=>require('../shared-local-clips').discover(root,'遮瑕液',root,existing,{blocked:()=>false,blockedFile:async()=>false});
  const mode=require('../ph10-mode'),was=mode.enabled;
  try{
    mode.enabled=false;
    assert.deepEqual(await discover([]),[]);
    const link=path.join(folder,path.basename(file));
    await fs.link(file,link);await fs.link(file+'.json',link+'.json');
    const found=await discover([]);
    assert.equal(found.length,1);assert.equal(found[0].path,link);
    assert.deepEqual(await discover([{...found[0],enabled:false}]),[]);
    await fs.writeFile(link+'.json','{}');assert.deepEqual(await discover([]),[]);
  }finally{mode.enabled=was}
  evidence.alignment.pairs[2][2]=.8;await record();assert(!await verify());
  evidence.alignment.pairs[2][2]=1;await record();assert(await verify());
  await fs.writeFile(file,'different');assert(!await verify());
  assert.deepEqual(stock.candidates('橘色遮瑕试色区域喷水擦拭',177),['water']);
});
