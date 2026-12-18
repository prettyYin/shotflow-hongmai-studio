// DOM-contract smoke test; no browser or user data is touched.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
test('整理稿上移、校准入口、选区拖动保存和已应用稿恢复',async()=>{
  const ids=new Map(),created=[],posts=[];
  class Element{
    constructor(tag='div'){this.tag=tag;this.value='';this.style={};this.dataset={};this.firstChild={textContent:''};this.clientWidth=200;this.clientHeight=350;this.videoWidth=720;this.videoHeight=1280;this.classList={toggle(){}};this.events={};created.push(this)}
    set innerHTML(html){this.html=html;for(const m of html.matchAll(/id="([^"]+)"/g))if(!ids.has(m[1]))ids.set(m[1],new Element())}
    get innerHTML(){return this.html||''}
    append(...children){this.children=children}before(){}after(){}setAttribute(){}closest(){return new Element()}querySelectorAll(){return []}
    addEventListener(name,fn){this.events[name]=fn}showModal(){this.open=true}close(){this.open=false}pause(){}setPointerCapture(){}hasPointerCapture(){return true}releasePointerCapture(){}
    getBoundingClientRect(){return {width:200,height:350}}click(){return this.onclick?.()}
  }
  for(const m of fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8').matchAll(/id="([^"]+)"/g))ids.set(m[1],new Element());
  const unit={id:'u1',start:0,end:2,text:'我的以太阳夫',suggestedText:'我的以太阳夫',audioText:'我的以太阳夫',subtitleText:'我的以肽养肤',subtitleCues:[{}],confirmed:false,status:'差异'};
  const report={id:'r1',benchmarkId:'b1',units:[unit],unmatchedSubtitles:[]};
  let saved={draft:{}};
  const ctx={document:{createElement:tag=>new Element(tag),body:new Element('body')},$:id=>{assert.ok(ids.has(id),'missing DOM id '+id);return ids.get(id)},ResizeObserver:class{observe(){}},ShotflowROI:require('../public/recognition-roi'),data:{benchmark:null,scenes:[{text:'现有脚本'}],jobs:[]},draftUrl:'/draft',esc:String,fmt:String,pageButtons(){},scheduleDraft(){},persistDraft:async()=>{},toast(){},post:async(url,body)=>{posts.push({url,body});return {glossary:''}},api:async url=>url==='/draft'?saved:{region:{x:.04,y:.7,width:.92,height:.24},glossary:'',scripts:[],ready:true,report:structuredClone(report)},setTimeout,confirm:()=>true};
  Object.assign(ctx,{captionFor:scene=>scene.recognitionSync?.caption||scene.text,
    ShotflowRecognitionSync:require('../public/recognition-sync'),syncText:()=>ctx.refreshRecognitionOverview(),
    invalidate(){},renderStory(){},renderVariants(){},renderTimeline(){},draft(){return {}},legacyDraft:null});
  ctx.window=ctx;vm.createContext(ctx);vm.runInContext(fs.readFileSync(path.join(__dirname,'../public/recognition-ui.js'),'utf8'),ctx);
  ctx.data.benchmark={id:'b1',duration:3};await ctx.loadRecognition();
  assert.equal(ids.get('benchmarkTranscript').value,'我的以肽养肤');assert.equal(ids.get('useOrganizedScript').hidden,false);
  assert.equal(ctx.data.scenes[0].text,'现有脚本','预览不能覆盖生产脚本');
  ids.get('openCalibration').click();assert.equal(created.find(e=>e.tag==='dialog').open,true);
  ids.get('toggleSubtitleRegion').click();
  const box=ids.get('dragSubtitleRegion'),event={button:0,pointerId:1,clientX:0,clientY:0,preventDefault(){},target:{closest:()=>null}};
  box.onpointerdown(event);box.onpointermove({...event,clientY:-35});box.onpointerup(event);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(posts.at(-1).url,'/api/recognition/settings');assert.ok(Math.abs(posts.at(-1).body.region.y-.6)<.001);assert.equal(posts.at(-1).body.glossary,undefined);
  saved={draft:{recognitionReview:{id:'r1',benchmarkId:'b2',applied:true,units:[unit]}}};report.benchmarkId='b2';ctx.data.benchmark.id='b2';ctx.data.scenes=[{text:'生产稿已人工调整'}];await ctx.loadRecognition();
  assert.equal(ids.get('benchmarkTranscript').value,'生产稿已人工调整');assert.equal(ids.get('useOrganizedScript').hidden,true);
  Object.assign(report,{benchmarkId:'b3',automatic:true,applied:true,matched:1});
  ctx.data.scenes=[{id:'s3',start:0,end:3,text:'先看质地再上脸',recognitionSync:{text:'先看质地再上脸',
    caption:'先看质地\n再上脸',cues:[{start:0,end:1.5,text:'先看质地'},{start:1.5,end:3,text:'再上脸'}]}}];
  ctx.data.benchmark={id:'b3',duration:3,preparation:{subtitles:'ready'}};
  await ctx.loadRecognition();
  assert.equal(ids.get('benchmarkTranscript').value,'先看质地\n再上脸');
  assert.match(ids.get('transcriptState').textContent,/已自动校准/);
  assert.equal(ids.get('useOrganizedScript').hidden,true);
  ids.get('benchmarkTranscript').value='先看遮瑕\n再上脸';
  ids.get('benchmarkTranscript').oninput();
  await ids.get('saveTranscriptEdit').click();
  assert.equal(ctx.data.scenes[0].text,'先看遮瑕再上脸');
  assert.deepEqual(Array.from(ctx.data.scenes[0].recognitionSync.cues,cue=>[cue.start,cue.end,cue.text]),
    [[0,1.5,'先看遮瑕'],[1.5,3,'再上脸']]);
  assert.equal(ids.get('saveTranscriptEdit').hidden,true);
});
