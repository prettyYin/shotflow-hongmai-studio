'use strict';
// Offline only. The worker owns consent. Here we check the reader's task and
// upload witnesses, with in-memory DOM, inspection and chat spies.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const script=fs.readFileSync(path.join(__dirname,fs.existsSync(path.join(__dirname,'reader.js'))?'':'../星图跟踪扩展','reader.js'),'utf8');
const taskId='9900000000000000001',other='9900000000000000002';
const expected=Object.freeze({taskId,itemId:'9900000000000000003',uploadedAt:'2026-01-02 12:34:56',title:'虚构试用装'});
const detail='/sup/creator/submission/detail/'+taskId+'?task_id='+taskId;
const url='https://xingtu.cn'+detail,extension={id:'unit',url:'chrome-extension://unit/worker.js'};
function element(props={},bounds={}){
 return {isConnected:true,src:'https://ngcc.bytedance.com/mock',getClientRects:()=>[{}],
  hasAttribute:attr=>attr==='srcdoc'&&!!props.srcdoc,
  getBoundingClientRect:()=>({width:330,height:410,left:600,top:160,right:930,bottom:570,...bounds}),...props};
}
function fixture(){
 const frames=[],inputs=[],dialogs=[],inspections=[],chat=[],row={...expected,status:'rejected'};
 let receive;
 const document={hidden:true,activeElement:null,body:{innerText:'任务详情'},querySelectorAll(selector){
  if(selector==='iframe'||selector.startsWith('iframe,'))return frames;
  if(selector.startsWith('input'))return inputs;
  if(selector.startsWith('dialog'))return dialogs;
  throw Error('unexpected selector');
 }};
 const window={};window.top=window;
 const ctx={window,document,URL,URLSearchParams,location:new URL(url),innerWidth:1280,innerHeight:720,
  getComputedStyle:n=>({display:'block',visibility:'visible',opacity:'1',...n.style}),
  chrome:{runtime:{id:extension.id,onMessage:{addListener(fn){receive=fn}}}},
  XTPage:{inspect:async arg=>{inspections.push({...arg});ctx.duringRead?.();return {...row}}},
  XTChat:{step:async arg=>{chat.push({...arg});return {view:'closed'}}}};
 vm.runInNewContext(script,ctx,{filename:'reader.js',timeout:1000});
 assert.equal(typeof receive,'function');
 const send=(kind,payload={},sender=extension)=>new Promise((resolve,reject)=>{
  const handled=receive({...expected,kind,...payload},sender,response=>resolve({...response}));
  if(handled===undefined)resolve(null);
  else if(handled!==true)reject(Error('unexpected listener return'));
 });
 return {ctx,document,window,row,frames,inputs,dialogs,inspections,chat,send};
}
async function main(){
 const sender=fixture();
 for(const s of [{id:'not-origin'},{id:'unit',url:'https://xingtu.cn/'}])
  assert.equal(await sender.send('supportFrame',{},s),null);
 for(const address of ['http://xingtu.cn'+detail,'https://xingtu.cn.invalid'+detail,url+'&task_id='+other,url.replace(taskId,other)]){
  sender.ctx.location=new URL(address);assert.equal(await sender.send('supportFrame'),null);
  assert.equal(await sender.send('chat',{mode:'send'}),null);
 }
 assert.deepEqual(sender.chat,[]);assert.deepEqual(sender.inspections,[]);
 sender.ctx.location=new URL('https://www.xingtu.cn'+detail);
 assert.deepEqual(await sender.send('supportFrame'),{ok:true,visible:0});
 console.log('通过  仅同一扩展与登记任务详情，跨域、错号和矛盾参数被拦截');

 for(const change of [{taskId:other},{itemId:other},{title:'另一条视频'},{uploadedAt:'2026-01-02 12:34:57'},
   {status:'pending'},{status:'approved'},{status:'unknown'}]){
  const x=fixture();Object.assign(x.row,change);
  assert.deepEqual(await x.send('supportFrame'),{ok:false});
  assert.equal((await x.send('chat',{mode:'send'})).changed,true);
  assert.deepEqual(x.chat,[]);
 }
 const version=fixture();version.row.warning='标题有歧义';
 assert.deepEqual(await version.send('supportFrame'),{ok:false});
 version.row.warning='';assert.deepEqual(await version.send('supportFrame',{itemId:''}),{ok:false});
 assert.deepEqual(await version.send('supportFrame',{title:''}),{ok:false});
 assert.equal((await version.send('chat',{mode:'send',itemId:''})).changed,true);
 assert.deepEqual(version.chat,[]);
 console.log('通过  限定上传版本，任务、视频、时间、标题或拒审状态不符时不转交客服');

 const identity=fixture();identity.frames.push(element());
 assert.deepEqual(await identity.send('supportFrame'),{ok:true,visible:1});
 assert.deepEqual(identity.inspections,[{taskId,openReason:false}]);
 assert.deepEqual(identity.chat,[]);
 const hidden=[element({hidden:true}),element({isConnected:false}),element({parentElement:{style:{visibility:'hidden'}}}),
  element({style:{opacity:'0'}}),element({style:{display:'none'}}),element({getClientRects:()=>[]}),
  element({},{top:999}),element({},{right:-1})];
 const absent=fixture();absent.frames.push(...hidden);
 assert.deepEqual(await absent.send('supportFrame'),{ok:true,visible:0});
 absent.frames.push(element());assert.deepEqual(await absent.send('supportFrame'),{ok:true,visible:1});
 absent.frames.push(element());assert.deepEqual(await absent.send('supportFrame'),{ok:false});
 for(const frame of [element({src:'https://ngcc.bytedance.com.invalid/mock'}),element({src:'http://ngcc.bytedance.com/mock'}),
  element({src:'not-a-url'}),element({srcdoc:true}),element({},{width:219}),element({},{width:811}),element({},{height:149})]){
  const x=fixture();x.frames.push(frame);assert.deepEqual(await x.send('supportFrame'),{ok:false});assert.deepEqual(x.chat,[]);
 }
 console.log('通过  唯一可见专用客服框、隐藏和屏外框过滤、重叠与异常地址尺寸拦截');

 for(const change of [x=>x.document.hidden=false,x=>x.dialogs.push(element()),x=>x.inputs.push(element({value:'虚构草稿'})),
   x=>{const e=element({value:''});x.inputs.push(e);x.document.activeElement=e}]){
  for(const during of [false,true]){
   const x=fixture();if(during)x.ctx.duringRead=()=>change(x);else change(x);
   assert.deepEqual(await x.send('supportFrame'),{ok:false});
   assert.equal(x.inspections.length,during?1:0);assert.deepEqual(x.chat,[]);
  }
 }
 const nested=fixture();nested.window.top={};assert.deepEqual(await nested.send('supportFrame'),{ok:false});
 const switched=fixture();switched.ctx.duringRead=()=>switched.ctx.location=new URL(url+'&task_id='+other);
 assert.deepEqual(await switched.send('supportFrame'),{ok:false});
 assert.equal((await switched.send('chat',{mode:'send'})),null);assert.deepEqual(switched.chat,[]);
 console.log('通过  观察前后复核后台状态、编辑与遮挡，任务切换或非顶层页面不授权联动');

 const read=fixture();
 assert.deepEqual(await read.send('reload'),{safe:true});
 assert.equal((await read.send('inspect',{detail:false})).itemId,expected.itemId);
 assert.equal((await read.send('inspect',{detail:true})).title,expected.title);
 assert.deepEqual(read.inspections.map(v=>v.openReason),[false,false,true]);
 read.inputs.push(element({value:'不应覆盖'}));
 assert.equal((await read.send('inspect',{detail:true})).status,'unknown');
 assert.deepEqual(await read.send('reload'),{safe:false});assert.equal(read.inspections.length,3);
 read.inputs.length=0;read.frames.push(element());assert.deepEqual(await read.send('reload'),{safe:false});
 read.frames.length=0;read.document.body.innerText='正在排队';assert.deepEqual(await read.send('reload'),{safe:false});
 read.document.body.innerText='任务详情';read.ctx.duringRead=()=>read.document.hidden=false;
 assert.deepEqual(await read.send('reload'),{safe:false});
 assert.deepEqual(read.chat,[]);
 console.log('通过  只读刷新不触碰客服，按需查看原因，草稿、排队和前台切换阻止刷新');

 const route=fixture();route.document.hidden=false;
 for(const mode of ['open','transfer','category','send'])assert.equal((await route.send('chat',{mode})).view,'unknown');
 assert.deepEqual(route.chat,[]);
 route.document.hidden=true;
 assert.deepEqual(await route.send('uncover'),{safe:true});
 assert.deepEqual(route.chat,[{taskId,mode:'probe'}]);
 route.ctx.XTPage.inspect=async()=>{throw Error('模拟页面失效')};
 assert.equal((await route.send('supportFrame')).view,'unknown');
 assert.equal((await route.send('chat',{mode:'send'})).view,'unknown');
 assert.equal(route.chat.length,1);
 console.log('通过  原通道前台保护、抽屉仅探测、页面异常不执行客服动作');
}
main().catch(e=>{console.error(e);process.exitCode=1});
