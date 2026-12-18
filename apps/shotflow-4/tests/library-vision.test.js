const test=require('node:test');
const assert=require('node:assert/strict');
const {analyzeAsset,reviewAction,MODEL}=require('../library-vision');
const {matchScenes}=require('../storyboard');

test('素材识别使用本地切点，以动作区分包装和上妆',async()=>{
  const asset={id:'library',path:'example.mp4',duration:6,enabled:true,tags:['product']};
  const calls=[];
  const segments=await analyzeAsset(asset,{product:'遮瑕液',apiKey:'test',
    inspect:async()=>[.09,2,5.98],readFrame:async (_,time)=>{calls.push(time);return Buffer.from('frame')},
    request:async(_,options)=>{
      assert.equal(JSON.parse(options.body).model,MODEL);
      const clips=[
        {number:1,stage:'product',action:'包装展示',description:'展示遮瑕笔包装',overlay:false},
        {number:2,stage:'usage',action:'眼下点涂',description:'在眼下点涂遮瑕液',overlay:true}
      ];
      return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({clips})}}]})};
    }});
  assert.equal(calls.length,6);
  assert.deepEqual(segments.map(s=>[s.start,s.end,s.action]),[[0,2,'包装展示'],[2,6,'眼下点涂']]);
  const [shot]=matchScenes([{id:'scene',text:'薄薄地在眼下点涂',start:0,end:2,stage:'usage'}],[{...asset,segments,vision:{model:MODEL}}],{original:true,useOriginalTiming:true});
  assert.equal(shot.sourceStart,2);
  assert.equal(shot.needsReview,true);
  assert.equal(shot.candidates.find(x=>x.sourceStart===0).eligible,false);
});

test('五张抽帧属于一个区间，模型逐帧拆成五条时不误收第一帧',async()=>{
  const range={start:176,end:177.92};
  const asset={path:'sample',duration:199.7};
  const options={apiKey:'test',product:'遮瑕液',ranges:[range],readFrame:async()=>Buffer.from('jpeg'),
    request:async(_,options)=>{
      const content=JSON.parse(options.body).messages[0].content;
      assert.equal(content.filter(item=>item.type==='image_url').length,5);
      assert.deepEqual(JSON.parse(content[1].text),{number:1,...range,frameCount:5});
      assert.match(content.at(-1).text,/clips 数组恰好 1 项/);
      const clips=Array.from({length:5},(_,i)=>({number:i+1,stage:'proof',action:'喷水',description:'脸部喷水',complete:true}));
      return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({clips})}}]})};
    }};
  await assert.rejects(analyzeAsset(asset,options),/超出本次 1 个视频区间/);
  const missing=[];
  const result=await analyzeAsset(asset,{...options,finished:true,onMissing:ranges=>missing.push(...ranges)});
  assert.deepEqual(result,[]);
  assert.deepEqual(missing,[range]);
});

test('无效方舟密钥会明确报告，原有素材不产生假索引',async()=>{
  await assert.rejects(analyzeAsset({path:'fixture',duration:2},{
    apiKey:'test',product:'遮瑕液',inspect:async()=>[],readFrame:async()=>Buffer.alloc(1),
    request:async()=>({ok:false,status:401})
  }),/配置方舟 API Key/);
});

test('动作复核只读实际裁切的画面，未完成和区间内闪切都拦截',async()=>{
  const timestamps=[];
  const cut={start:10,end:12,sourceStart:5,asset:{path:'candidate'},benchmark:{path:'reference'},
    script:[{text:'打开化妆包取出产品'}]};
  const reviewer={apiKey:'test',inspect:async(file,start,length)=>{
    assert.deepEqual([file,start,length],['candidate',5,2]);return false;
  },readFrame:async(file,time)=>{timestamps.push([file,time]);return Buffer.from('fixture');},
    request:async()=>({ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({
      complete:false,continuous:true,matches:true,clean:true,reason:'只拉开拉链，没有取出产品'
    })}}]})})};
  assert.match(await reviewAction(cut,reviewer),/没有取出产品/);
  assert.equal(timestamps.filter(x=>x[0]==='candidate').length,7);
  assert.ok(timestamps.filter(x=>x[0]==='candidate').every(([,time])=>time>=5&&time<7));
  timestamps.length=0;
  await reviewAction({...cut,evidenceTimes:[5.45,5.55,5.65,7.1]},reviewer);
  const sourceTimes=timestamps.filter(([file])=>file==='candidate').map(([,time])=>time);
  assert.equal(sourceTimes.length,10);
  for(const time of [5.45,5.55,5.65])assert.ok(sourceTimes.includes(time));
  assert.ok(sourceTimes.every((time,index)=>!index||time>sourceTimes[index-1]));
  const flash=await reviewAction(cut,{...reviewer,inspect:async()=>true,request:async()=>assert.fail('有硬切的候选不能送审')});
  assert.match(flash,/其它画面/);
});

test('替换素材无需复制原片人物场景或字幕，仍须通过动作与干净画面检查',async()=>{
  const cut={start:2,end:4,sourceStart:0,asset:{path:'clean'},benchmark:{path:'reference'},
    script:[{text:'在眼下轻轻点涂，再用指腹拍开'}]};
  const reviewer={apiKey:'test',inspect:async()=>false,readFrame:async()=>Buffer.from('fixture')};
  const response=decision=>({ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(decision)}}]})});
  const approved={complete:true,continuous:true,matches:true,clean:true,reason:'人物及背景不同，仍完整展示眼下点涂和指腹拍开'};
  const result=await reviewAction(cut,{...reviewer,request:async(_,options)=>{
    const [{content:criteria}]=JSON.parse(options.body).messages;
    assert.match(criteria[0].text,/演员身份、发型、妆容、服装、背景、机位和构图允许变化/);
    assert.match(criteria[0].text,/候选不需要自带任何字幕/);
    return response(approved);
  }});
  assert.equal(result,null);
  const overlay=await reviewAction(cut,{...reviewer,request:async()=>response({...approved,clean:false,reason:'候选自带另一行字幕'})});
  assert.match(overlay,/候选自带另一行字幕/);
});

test('复用去字幕结果时优先记录小片段可见动作，复核失败不写标签',async()=>{
  const decision={matches:true,clean:true,complete:true,continuous:true,reason:'前后画面一致',
    stage:'usage',action:'指腹轻按',description:'手指点按脸颊'};
  const clip={repairReview:true,start:0,end:3,sourceStart:0,script:[{visual:'打开化妆包'}],
    benchmark:{path:'original'},asset:{path:'clean'}};
  const saved=[];
  const opts={apiKey:'test',inspect:async()=>false,readFrame:async()=>Buffer.from('jpeg'),
    request:async()=>({ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(decision)}}]})}),
    onRepairLabel:v=>saved.push(v)};
  assert.equal(await reviewAction(clip,opts),null);
  assert.deepEqual(saved,[{stage:'usage',action:'指腹轻按',description:'手指点按脸颊'}]);
  decision.clean=false;
  assert.match(await reviewAction(clip,opts),/未通过/);
  assert.equal(saved.length,1);
});

test('成片分组同时复核，单组 500 只重试该组，返回结果保持时间顺序',async()=>{
  const groupController=require('../vision-runtime').governor({sleep:async()=>{}});
  const ranges=Array.from({length:10},(_,i)=>({start:i,end:i+1})),progress=[],calls=new Map();
  let active=0,peak=0;
  const clips=await analyzeAsset({path:'movie'},{
    apiKey:'test',product:'遮瑕液',finished:true,groupController,ranges,
    readFrames:async(_,times)=>times.map(()=>Buffer.from('frame')),
    onGroup:done=>progress.push(done),
    request:async(_,opts)=>{
      const {content}=JSON.parse(opts.body).messages[0];
      const entries=content.filter(part=>part.type==='text'&&part.text.startsWith('{"number":')).map(part=>JSON.parse(part.text));
      const key=entries[0].start;
      calls.set(key,(calls.get(key)||0)+1);
      peak=Math.max(peak,++active);
      await new Promise(resolve=>setTimeout(resolve,key?1:12));
      active--;
      if(key===3&&calls.get(key)===1)return {ok:false,status:500};
      const clips=entries.map(({number,start})=>({number,action:'产品展示',description:String(start),stage:'product',complete:true,overlay:false}));
      return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({clips})}}]})};
    }
  });
  assert.equal(peak,3);
  assert.deepEqual([...calls].sort((a,b)=>a[0]-b[0]),[[0,1],[3,2],[6,1],[9,1]]);
  assert.equal(progress.length,4);assert.equal(progress.at(-1),10);
  assert.deepEqual(clips.map(c=>c.description),ranges.map(r=>String(r.start)));
});
