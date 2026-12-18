'use strict';
// This test uses only a synthetic DOM, a fixed clock and fake extension messaging.
const fs=require('node:fs'), path=require('node:path'), vm=require('node:vm');
const assert=require('node:assert/strict');
const x=file=>fs.readFileSync(path.join(__dirname,'../星图跟踪扩展',file),'utf8');
const script=x('xt-chat.js')+'\n'+x('xt-frame.js');
const taskId='9900000000000000010',nonce='offline-test-0123456789',id='mock-extension';
const request='您好，请帮忙提审。任务ID：'+taskId;
const human='尊敬的客户，已为您接入人工，巨量星图官方客服很高兴为您服务！';
const sender={id,url:'chrome-extension://'+id+'/worker.js'};
const origin='https://ngcc.bytedance.com', parentOrigin='https://xingtu.cn';
class Element {
  constructor(tag,value='',attr={}){this.tagName=tag.toUpperCase();this.own=value;this.attrs=attr;this.children=[];this.isConnected=true}
  add(node){node.parentElement=this;this.children.push(node);return node}
  contains(other){return this===other||this.children.some(n=>n.contains(other))}
  get textContent(){return this.own+this.children.map(c=>c.textContent).join('')}
  get innerText(){return this.textContent}
  getAttribute(k){return this.attrs[k]||''}
  getBoundingClientRect(){return {width:320,height:300,top:0,left:0}}
  matches(s){return s.split(',').some(a=>a.trim()==='*'||a.trim()===this.tagName.toLowerCase()||a.trim()==='[role="button"]'&&this.attrs.role==='button')}
  closest(s){return this.matches(s)?this:this.parentElement?.closest(s)||null}
  all(){return [this,...this.children.flatMap(x=>x.all())]}
  querySelectorAll(s){return this.all().slice(1).filter(x=>x.matches(s))}
  querySelector(s){return this.querySelectorAll(s)[0]}
  compareDocumentPosition(other){const nodes=this.closest('body').all();return nodes.indexOf(this)<nodes.indexOf(other)?4:2}
  click(){this.onclick?.()}
  dispatchEvent(event){assert.equal(event.type,'input');this.oninput?.()}
}
class Field extends Element{
  constructor(){super('textarea');this._value=''}
  get value(){return this._value}
  set value(v){this._value=v}
}
function fixture(opt={}){
  let t=0,listener,cleanup;
  const parent={},window={parent,top:opt.nested?{}:parent,addEventListener(ev,fn){if(ev==='pagehide')cleanup=fn}};
  const location={origin:opt.origin||origin,href:(opt.origin||origin)+'/chat',ancestorOrigins:opt.ancestors??[parentOrigin]};
  const document={body:new Element('body'),referrer:opt.referrer??parentOrigin+'/',hidden:true,
    querySelectorAll(s){return this.body.querySelectorAll(s)}};
  const chrome={runtime:{id,getURL:f=>'chrome-extension://'+id+'/'+f,onMessage:{addListener(fn){assert.ok(!listener);listener=fn}}}};
  const chat=document.body.add(new Element('div')),log=chat.add(new Element('div')),messages=[];
  const post=(v,role='agent')=>log.add(new Element('div',v,{'data-role':role}));
  const field=chat.add(new Field()),send=chat.add(new Element(opt.send||'button','发送'));
  send.onclick=()=>{messages.push(field.value);if(!opt.noEcho)post(field.value,'me');field.value=''};
  post('猜你想问','bot');
  const ctx={chrome,document,location,window,Event,URL,HTMLTextAreaElement:Field,
    getComputedStyle:()=>({opacity:'1',visibility:'visible'}),Date:{now:()=>t},setTimeout:f=>f()};
  const inject=()=>vm.runInNewContext(script,ctx);
  inject();
  const dispatch=async(mode,baseline='',transferCount=0,opts={},via=sender)=>{
    let active;
    const answer=new Promise(done=>{
      active=listener?.({kind:'frame-chat',nonce,taskId,mode,baseline,transferCount,...opts},via,done);
    });
    if (active===undefined)return null;
    return answer;
  };
  return {post,field,send,document,chat,ctx,dispatch,messages,log,inject,
    receive:m=>dispatch(m.mode,m.baseline,m.transferCount,m),
    wait:s=>{t+=s*1000},hide:()=>cleanup()};
}
async function ready(opt){
  const f=fixture(opt),ready=await f.dispatch('probe');assert.equal(ready.view,'bot',ready.warning);assert.ok(ready.baseline);
  return {...f,b:ready.baseline};
}
async function joined(){
  const f=await ready();
  assert.equal((await f.dispatch('transfer',f.b)).done,true);
  f.post(human);
  assert.equal((await f.dispatch('probe',f.b,1)).view,'human');
  return f;
}
if (require.main!==module) module.exports={fixture,human};
else (async()=>{
  for (const opt of [{origin:'https://ngcc.bytedance.com.evil'},{nested:true},{ancestors:['https://other.invalid']},
      {ancestors:[],referrer:''},{referrer:'https://bad.invalid/'},{ancestors:[parentOrigin,parentOrigin]}]) {
    assert.equal(await fixture(opt).dispatch('probe'),null);
  }
  await ready({referrer:''});await ready({ancestors:[]});await ready({referrer:'https://www.xingtu.cn/',ancestors:['https://www.xingtu.cn']});
  {
    const f=fixture();f.inject();
    for (const s of [{id:'other'},{id,url:'https://xingtu.cn/'},{id,tab:{}},{id,origin:'https://ngcc.bytedance.com'},{id,url:'chrome-extension://'+id+'/popup.html'}]) {
      assert.equal(await f.dispatch('probe','',0,{},s),null);
    }
    assert.equal(await f.dispatch('probe','',0,{kind:'chat'}),null);
    assert.equal((await f.dispatch('probe','',0,{nonce:'x'})).changed,true);
    assert.equal(f.ctx.XTChat,undefined);
    assert.equal(f.messages.length,0);
  }
  console.log('通过  仅隔离框、星图直接父页和扩展后台可用，重复注入无副作用。');
  {
    const f=await ready();const {b,dispatch}=f;
    assert.equal((await dispatch('transfer',b,0,{taskId:'9900000000000000020'})).changed,true);
    assert.equal((await dispatch('transfer',b,0,{nonce:nonce+'2'})).changed,true);
    assert.equal((await dispatch('transfer',b,0,{requestText:'替换文案'})).changed,true);
    assert.equal((await fixture().dispatch('probe',b,1)).changed,true);
    f.hide();assert.equal((await dispatch('transfer',b)).done,false);
    assert.deepEqual(f.messages,[]);
  }
  {
    const f=await ready();f.document.hidden=false;
    assert.equal((await f.dispatch('transfer',f.b)).done,false);
    assert.equal(f.field.value,'');
  }
  {
    const f=await ready();f.field.oninput=()=>{f.document.hidden=false};
    assert.equal((await f.dispatch('transfer',f.b)).done,false);assert.deepEqual(f.messages,[]);
  }
  console.log('通过  会话绑定、重载、前台切换及输入时切到前台均保护发送。');
  for (const line of [human,'任务ID：9900000000000000020','此前已申请复审',request,'排队中']) {
    const f=fixture();f.post(line);
    assert.equal((await f.dispatch('probe')).view,'unknown');
    assert.deepEqual(f.messages,[]);
  }
  {
    const f=await ready();f.field.value='人工草稿';
    assert.equal((await f.dispatch('transfer',f.b)).done,false);
    assert.equal(f.field.value,'人工草稿');assert.deepEqual(f.messages,[]);
  }
  for(const mode of ['fake','double','label','disabled']) {
    const f=await ready({send:mode==='fake'?'div':'button'});
    if(mode==='double')f.chat.add(new Element('button','发送'));
    if(mode==='label')f.send.attrs['aria-label']='发送并结束会话';
    if(mode==='disabled')f.send.disabled=true;
    assert.equal((await f.dispatch('transfer',f.b)).done,false);assert.deepEqual(f.messages,[]);
  }
  console.log('通过  历史人工、其他编号、草稿、未核实或多个发送按钮均不点击。');
  for(const hint of ['按回车发送','Enter 发送消息','Ctrl+Enter发送','按回车换行','请填写内容','']){
    const f=await ready(),ok=['按回车发送','Enter 发送消息'].includes(hint);
    f.chat.children=f.chat.children.filter(e=>e!==f.send);
    f.field.attrs.placeholder=hint;
    f.ctx.KeyboardEvent=class{constructor(type,init){Object.assign(this,init,{type})}};
    let keys=0;
    f.field.dispatchEvent=e=>{
      if(e.type==='input')return;
      assert.equal(e.type,'keydown');assert.equal(e.key,'Enter');keys++;
      if(keys===1){f.post(f.field.value,'me');f.field.value=''}
    };
    assert.equal((await f.dispatch('transfer',f.b)).done,ok);assert.equal(keys,Number(ok));
    if(ok){
      f.post(human);
      assert.equal((await f.dispatch('probe',f.b,1)).view,'human');
      assert.equal((await f.dispatch('send',f.b,1)).done,true);
      assert.equal((await f.dispatch('send',f.b,1)).done,false);
      assert.equal(keys,2);
      assert.equal((await f.dispatch('collect',f.b,1)).reply,'');
    }else assert.equal(f.field.value,'');
    assert.equal(f.messages.length,0);
  }
  console.log('通过  只接受输入框明确写明的回车发送，不猜测组合键，无回显不重复尝试。');
  {
    const f=await ready();const {b,post,dispatch}=f;
    assert.equal((await dispatch('transfer',b)).done,true);
    assert.equal((await dispatch('transfer',b)).done,false);
    post('当前为人工服务高峰期，您可以具体描述下问题。','bot');
    assert.equal((await dispatch('probe',b,1)).view,'busy');
    assert.equal((await dispatch('transfer',b,1)).done,false);f.wait(30);
    assert.equal((await dispatch('transfer',b,1)).done,true);
    post('请点击问题类型，为您转接人工客服~','bot');
    const yes=f.log.add(new Element('button','审核问题'));yes.onclick=()=>post('排队中','system');
    f.log.add(new Element('button','非审核问题')).onclick=()=>assert.fail('误点');
    assert.equal((await dispatch('probe',b,2)).view,'category');
    assert.equal((await dispatch('category',b,2)).done,true);
    assert.equal((await dispatch('probe',b,2)).view,'queued');
    assert.equal((await dispatch('send',b,2)).done,false);
    post(human);assert.equal((await dispatch('probe',b,2)).view,'human');
    assert.equal((await dispatch('send',b,2)).done,true);f.inject();
    assert.equal((await dispatch('send',b,2)).done,false);
    assert.deepEqual(f.messages,['转人工','转人工',request]);
    assert.equal((await dispatch('probe',b,2)).view,'sent');
    post('已申请复审，请稍等，以最终审核结果为准。');
    post('审核未通过','bot');post('我在等审核结果','me');
    assert.equal((await dispatch('collect',b,2)).reply,'');
    const a='0：22-0：37s，不支持生硬拼接，建议重新拍摄试色镜头';
    const v='复审结果暂未通过，请调整示例画面后再提交。';
    post(a);assert.equal((await dispatch('collect',b,2)).reply,'');
    post(v);const observed=await dispatch('collect',b,2);
    assert.equal(observed.reply,a+'\n'+v);
    assert.equal((await dispatch('collect',b,2,{previous:observed.reply})).reply,'');
  }
  console.log('通过  高峰重试、审核问题、排队、人审、单次发送、受理与建议分离、多行候选。');
  {
    const f=await joined();f.send.onclick=()=>{f.messages.push(f.field.value);f.field.value=''};
    assert.equal((await f.dispatch('send',f.b,1)).done,true);
    assert.equal((await f.dispatch('send',f.b,1)).done,false);
    assert.deepEqual(f.messages,['转人工',request]);
    f.post('审核未通过');
    assert.equal((await f.dispatch('collect',f.b,1)).reply,'');
  }
  {
    const f=await joined();f.post('您好，我已手工咨询','me');
    assert.equal((await f.dispatch('send',f.b,1)).done,false);
    assert.deepEqual(f.messages,['转人工']);
  }
  console.log('通过  发送后无回显不重发，未核实会话不回填。');
})().catch(e=>{console.error(e);process.exitCode=1});
