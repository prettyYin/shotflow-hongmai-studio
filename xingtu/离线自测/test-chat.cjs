'use strict';
// Tiny, in-memory DOM limited to the public surface exercised by xt-chat.
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../星图跟踪扩展','xt-chat.js'),'utf8');
const taskId='9900000000000000011', other='9900000000000000099';
const requestText='您好，请帮忙提审。任务ID：'+taskId;
const url='https://xingtu.cn/sup/creator/submission/detail/'+taskId+'?task_id='+taskId;
class Node {
  constructor(tag,own='',attrs={}) {
    this.tagName=tag.toUpperCase();this.own=own;this.attrs=attrs;
    this.children=[];this.parentElement=null;this.isConnected=true;
  }
  get textContent(){return this.own+this.children.map(n=>n.textContent).join('')}
  get innerText(){return this.textContent}
  getAttribute(k){return this.attrs[k]||''}
  getBoundingClientRect(){return {width:this.tagName==='BODY'?1800:320,height:420,left:1540,top:660}}
  add(n){n.parentElement=this;this.children.push(n);return n}
  contains(n){return this===n||this.children.some(child=>child.contains(n))}
  all(){return [this,...this.children.flatMap(n=>n.all())]}
  matches(selector){return selector.split(',').some(s=>{
    s=s.trim();return s==='*'||s==='body *'||this.tagName.toLowerCase()===s||
      (s==='[role="button"]'&&this.attrs.role==='button');
  })}
  closest(s){return this.matches(s)?this:(this.parentElement?.closest(s)||null)}
  querySelectorAll(s){return this.all().slice(1).filter(n=>n.matches(s))}
  querySelector(s){return this.querySelectorAll(s)[0]}
  compareDocumentPosition(n){const all=this.closest('body').all();return all.indexOf(n)>all.indexOf(this)?4:2}
  dispatchEvent(e){this.e=e}
  click(){this.onclick?.()}
}
class Field extends Node{
  constructor(){super('textarea');this.val=''}
  get value(){return this.val}
  set value(v){this.val=v}
}
function fixture(){
  const body=new Node('body'),id=body.add(new Node('div','任务ID：'+taskId)),entry=body.add(new Node('button','客服'));
  const chat=new Node('section');chat.add(new Node('h3','在线客服'));
  const log=chat.add(new Node('div')),messages=[];
  const post=(msg,role)=>log.add(new Node('div',msg,{'data-role':role}));
  const field=chat.add(new Field()),send=chat.add(new Node('button','发送'));
  send.onclick=()=>{messages.push(field.value);post(field.value,'me');field.value=''};
  entry.onclick=()=>{body.add(chat);post('猜你想问','bot')};
  const document={body,contains:n=>body.contains(n),querySelectorAll:s=>body.querySelectorAll(s)};
  const ctx={document,location:{href:url},URL,Event,innerWidth:1892,innerHeight:1028,
    getComputedStyle:()=>({opacity:'1',visibility:'visible'}),HTMLTextAreaElement:Field,
    setTimeout:f=>f(),window:{}};
  ctx.window.top=ctx.window;
  vm.runInNewContext(source,ctx);
  const step=(mode,baseline='',transferCount=0,extra={})=>ctx.XTChat.step({mode,baseline,transferCount,taskId,...extra});
  return {step,messages,id,ctx,body,log,field,chat,post,send,entry};
}
async function bot(){
  const f=fixture();const {step}=f;
  assert.equal((await step('probe')).view,'closed');
  assert.equal((await step('open')).done,true);
  const initial=await step('probe');assert.equal(initial.view,'bot');assert.ok(initial.baseline);
  return {...f,b:initial.baseline};
}
(async()=>{
  {
    const {step,post,b,messages,log}=await bot();
    assert.equal((await step('transfer',b)).done,true);
    assert.equal((await step('transfer',b,1)).done,false);
    post('当前为人工服务高峰期，您可以具体描述下问题','bot');
    assert.equal((await step('probe',b)).view,'busy');
    assert.equal((await step('transfer',b,1)).done,true);
    assert.equal((await step('transfer',b,2)).done,false);
    post('请点击问题类型，为您转接人工客服~','bot');
    const item=log.add(new Node('button','审核问题'));
    let choice=0;item.onclick=()=>{choice++;post('转接排队中','system')};
    log.add(new Node('button','非审核问题')).onclick=()=>assert.fail('错选非审核问题');
    assert.equal((await step('probe',b)).view,'category');
    assert.equal((await step('category',b)).done,true);assert.equal(choice,1);
    assert.equal((await step('probe',b)).view,'queued');
    assert.equal((await step('send',b)).done,false);
    post('尊敬的客户，已为您接入人工，人工客服为您服务！','agent');
    assert.equal((await step('probe',b)).view,'human');
    assert.equal((await step('send',b,2,{requestText:requestText+other})).done,false);
    assert.equal((await step('send',b,2,{requestText})).done,true);
    assert.equal((await step('probe',b)).view,'sent');
    assert.equal((await step('send',b)).done,false);
    assert.deepEqual(messages,['转人工','转人工',requestText]);
    post('您好，请稍候，客服为您查询下~','agent');post('审核失败建议修改','bot');
    post('自己留言，未通过','me');post('审核驳回');
    assert.equal((await step('collect',b)).reply,'');
    const feedback='视频审核未通过，建议修改画面';
    post(feedback,'agent');assert.equal((await step('collect',b)).reply,feedback);
    assert.equal((await step('collect',b,2,{previous:feedback})).reply,'');
    console.log('通过  转人工、高峰期一次重试、审核问题、排队、人工接入、单次提审、客服结果候选。');
  }
  {
    const {ctx,step,id,messages}=await bot();
    ctx.location.href=url.replace('?task_id='+taskId,'?task_id='+other);
    assert.equal((await step('transfer')).done,false);
    ctx.location.href=url.replace('xingtu.cn','xingtu.cn.example');
    assert.equal((await step('transfer')).done,false);
    ctx.location.href=url;id.own='任务ID：'+other;
    assert.equal((await step('transfer')).done,false);
    assert.equal(messages.length,0);
    console.log('通过  页面 ID、URL 编号不一致和非目标站点均拒绝操作。');
  }
  {
    const {post,step,b,messages,field}=await bot();
    field.value='保留已有草稿';
    assert.equal((await step('transfer',b)).done,false);
    assert.equal(field.value,'保留已有草稿');field.value='';
    post('已为您接入人工','agent');
    assert.equal((await step('send',b)).done,false);
    assert.equal((await step('transfer',b)).done,false);
    post('任务ID：'+other,'me');
    assert.equal((await step('send',b)).done,false);
    assert.equal(messages.length,0);
    console.log('通过  已有草稿、旧接入提示、异号消息均不会发送。');
  }
  {
    const {step,b,post,messages,chat}=await bot();
    await step('transfer',b);
    post('已为您接入人工','bot');
    assert.equal((await step('send',b)).done,false);
    post('已为您接入人工','agent');
    chat.add(new Node('button','发送'));
    assert.equal((await step('send',b)).done,false);
    assert.deepEqual(messages,['转人工']);
    console.log('通过  机器人消息不冒充人工，多个发送入口不会点击。');
  }
  {
    const {step,b,post,messages}=await bot();
    post('转人工','me');post('已为您接入人工','agent');
    post(requestText,'me');post('审核未通过','agent');
    assert.equal((await step('probe')).view,'unknown');
    assert.equal((await step('collect')).reply,'');
    assert.equal((await step('collect',b.replace(taskId,other))).reply,'');
    post('该会话已结束','system');
    assert.equal((await step('collect',b)).reply,'');
    assert.equal(messages.length,0);
    console.log('通过  同号历史消息、错误基线与已结束会话不回填客服结果。');
  }
})().catch(e=>{console.error(e);process.exitCode=1});
