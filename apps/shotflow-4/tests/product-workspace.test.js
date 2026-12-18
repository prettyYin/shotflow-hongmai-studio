const assert=require('node:assert/strict');
const test=require('node:test');
const {spawn}=require('node:child_process');
const {createHash}=require('node:crypto');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');

test('中文产品切换恢复各自目录、草稿和匹配素材',async t=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'shotflow-products-'));
  t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const data=path.join(temp,'data'), products=path.join(temp,'products');
  const first=path.join(temp,'自选软膜'), second=path.join(temp,'自选遮瑕');
  await Promise.all([data,path.join(products,'软膜'),path.join(products,'遮瑕'),first,second].map(dir=>fs.mkdir(dir,{recursive:true})));
  await fs.writeFile(path.join(first,'软膜产品.mp4'),'sample');
  await fs.writeFile(path.join(second,'遮瑕产品.mp4'),'sample');
  const otherPath=path.join(temp,'另一条视频.mp4');
  await fs.writeFile(otherPath,'second');
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const benchmark=id=>({id,duration:2,segments:[{start:0,end:2,text:'这是产品'}]});
  const source=[
    {id:'a',start:0,end:1,text:'试听'},
    {id:'b',start:1,end:2,text:'产品'},
    {id:'c',start:2,end:3,text:'下一段',contentJoin:false,contentJoinSource:'manual'}
  ];
  const draftKey='benchmark-workflow:软膜';
  const draftUrl='draft?key=benchmark-workflow&workspace='+encodeURIComponent('软膜');
  const oldDraft={benchmarkId:'soft',referenceText:'软膜草稿',scenes:[
    source[0],{...source[1],text:'人工改稿',retainOriginal:true,continuityCheck:{previousId:'a',status:'uncertain'}},source[2]
  ]};
  await fs.writeFile(path.join(data,'state.json'),JSON.stringify({
    workspaceId:'软膜',libraryRoot:first,benchmark:{...benchmark('soft'),duration:3,
      path:path.join(first,'软膜产品.mp4'),sourceFingerprint:hash('sample'),cutTimes:[1,2],scenes:source},
    drafts:{[draftKey]:oldDraft},
    savedBenchmarks:{软膜:{[hash('second')]:{benchmark:{
      ...benchmark('other'),path:otherPath,sourceFingerprint:hash('second'),scenes:source,
      preparation:{continuityVersion:2}
    }}}},
    benchmarksByWorkspace:{遮瑕:benchmark('concealer')},
    jobs:[{id:'soft-only',type:'mediakit-erase',status:'completed',workspaceId:'软膜'}]
  }));

  const bootstrap=`
    const cp=require('node:child_process'),spawn=cp.spawn;
    cp.spawn=(command,args,options)=>{
      if(command==='test-ffprobe')return spawn(process.execPath,['-e','console.log(JSON.stringify({format:{duration:2},streams:[{width:720,height:1280}]}))'],options);
      if(args[0]?.endsWith('continuity_check.py'))return spawn(process.execPath,['-e','console.log(JSON.stringify([{previousId:"a",id:"b",link:"same"},{previousId:"b",id:"c",link:"same"}]))'],options);
      return spawn(command,args,options);
    };
    const http=require('node:http'),listen=http.Server.prototype.listen;
    http.Server.prototype.listen=function(port,host,ready){
      return listen.call(this,0,host,()=>process.send(this.address().port));
    };
    require(process.argv[1]);
  `;
  const server=spawn(process.execPath,['-e',bootstrap,path.join(__dirname,'../server.js')],{
    env:{...process.env,SHOTFLOW_DATA_ROOT:data,SHOTFLOW_WORKSPACES_ROOT:products,FFPROBE_BIN:'test-ffprobe',SHOTFLOW_OCR_PYTHON:process.execPath},
    stdio:['ignore','ignore','inherit','ipc']
  });
  t.after(()=>{server.kill()});
  const port=await new Promise((resolve,reject)=>{
    server.once('message',resolve);
    server.once('exit',code=>reject(Error('测试服务退出 '+code)));
  });
  const base='http://127.0.0.1:'+port;
  let current='软膜';
  async function request(endpoint,body,status=200){
    const headers={'Content-Type':'application/json','X-ShotFlow-Workspace':encodeURIComponent(current)};
    const response=await fetch(base+'/api/'+endpoint,body===undefined?{headers}:{headers,method:'POST',body:JSON.stringify(body)});
    const result=await response.json();
    assert.equal(response.status,status,JSON.stringify(result));
    return result;
  }
  async function use(id){
    const {workspace}=await request('workspace/use',{id});
    current=id;
    return workspace;
  }
  assert.deepEqual(new Set((await request('workspaces')).workspaces.map(item=>item.id)),new Set(['软膜','遮瑕']));
  const original=await use('软膜');
  assert.equal(original.libraryRoot,first);
  assert.deepEqual(original.assets.map(asset=>asset.name),['软膜产品.mp4']);
  const migrated=(await request(draftUrl)).draft;
  assert.equal(migrated.scenes[1].contentJoin,true);
  assert.equal(migrated.scenes[1].text,'人工改稿');
  assert.equal(migrated.scenes[1].retainOriginal,true);
  assert.equal(migrated.scenes[2].contentJoin,false);
  const staleWrite=(await request(draftUrl,{draft:oldDraft})).draft;
  assert.equal(staleWrite.scenes[1].continuityCheck.status,'same');
  await use('遮瑕');
  await request('library/set',{path:second});
  assert.equal((await request('status')).benchmark.id,'concealer');
  assert.deepEqual((await request('mediakit/jobs')).jobs,[]);
  assert.deepEqual((await request('plan',{script:'这是产品'})).assets.map(asset=>asset.name),['遮瑕产品.mp4']);
  const restored=await use('软膜');
  assert.equal(restored.libraryRoot,first);
  assert.equal(restored.assets[0].id,original.assets[0].id);
  assert.equal((await request(draftUrl)).draft.referenceText,'软膜草稿');
  assert.equal((await use('遮瑕')).libraryRoot,second);
  const collection=path.join(second,'各镜头合集');
  for(const dir of ['各镜头合集/产品镜头','红魔方','爆款成片/红魔方','生成成片','重组成片','KOL片段','明星素材']){
    await fs.mkdir(path.join(second,dir),{recursive:true});
    await fs.writeFile(path.join(second,dir,path.basename(dir)+'素材.mp4'),'sample');
  }
  const list=await request('library/set',{path:collection});
  assert.deepEqual(list.assets.map(a=>a.name).sort(),['遮瑕产品.mp4','产品镜头素材.mp4','红魔方素材.mp4'].sort());
  assert.equal(list.assets.find(x=>x.name==='产品镜头素材.mp4').group,'产品镜头');
  assert.deepEqual((await use('软膜')).assets.map(a=>a.name),['软膜产品.mp4']);
  const reopened=await use('遮瑕');
  assert.equal(reopened.libraryRoot,collection);
  assert.deepEqual(reopened.assets.map(x=>x.id).sort(),list.assets.map(x=>x.id).sort());
  await use('软膜');
  assert.equal((await request('benchmark/analyze',{path:otherPath})).analysis.id,'other');
  const restoredVideo=await request('benchmark/analyze',{path:path.join(first,'软膜产品.mp4')});
  assert.equal(restoredVideo.restored,true);
  assert.equal(restoredVideo.analysis.id,'soft');
  const reusedDraft=(await request(draftUrl)).draft;
  assert.equal(reusedDraft.scenes[1].contentJoin,true);
  assert.equal(reusedDraft.scenes[2].contentJoin,false);
  assert.equal(reusedDraft.scenes[1].text,'人工改稿');
});
