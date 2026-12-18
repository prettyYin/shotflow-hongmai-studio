'use strict';
// Offline popup regression. No browser, network, extension state or actual permissions.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=fs.existsSync(path.join(__dirname,'popup.js'))?__dirname:path.join(__dirname,'../星图跟踪扩展');
const file=n=>fs.readFileSync(path.join(root,n),'utf8');
const html=file('popup.html'),manifest=JSON.parse(file('manifest.json'));
const scope={permissions:manifest.optional_permissions,origins:manifest.optional_host_permissions};
assert.deepEqual(scope,{permissions:['scripting','webNavigation'],origins:['https://ngcc.bytedance.com/*']});
const row={taskId:'9999000000000000001',itemId:'9999000000000000002',title:'虚构任务',uploadedAt:'2026-01-01 12:00:00',status:'rejected'};
const flush=()=>new Promise(ok=>setImmediate(ok));
async function popup(config={}){
 const element=()=>({textContent:'',hidden:false,checked:false,disabled:false,dataset:{},append(){},replaceChildren(){}});
 const fields=Object.fromEntries([...html.matchAll(/<[^<>]+\bid="([^"]+)"[^<>]*>/g)].map(([tag,id])=>
   [id,{...element(),hidden:/\shidden\b/.test(tag),disabled:/\sdisabled\b/.test(tag)}]));
 const calls=[],requests=[],events={};
 const permissions={
  contains:async p=>{assert.deepEqual(structuredClone(p),scope);if(config.fail)throw Error('unavailable');return !!config.enabled},
  request:async p=>{requests.push(structuredClone(p));if(config.blocked)throw Error('policy');
   if(!config.deny&&!config.partial)config.enabled=true;return !config.deny},
  onAdded:{addListener:f=>events.add=f},onRemoved:{addListener:f=>events.remove=f}
 };
 const chrome={permissions,storage:{onChanged:{addListener(){}}},runtime:{sendMessage:async m=>{
  calls.push(structuredClone(m));
  if(m.op==='preview')return config.task?{ok:true,row}:{ok:false,msg:'请先打开任务详情'};
  if(m.op==='snapshot')return {ok:true,records:[],locked:''};
  if(m.op==='watch')return {ok:true,msg:'模拟登记'};
  throw Error('禁止额外命令');
 }}};
 const document={createElement:element,getElementById:k=>fields[k]};
 vm.runInNewContext(file('core.js')+'\n'+file('popup.js'),{document,chrome,URL},{timeout:1000});
 await flush();
 assert.deepEqual(calls.map(c=>c.op),['preview','snapshot']);
 assert.equal(requests.length,0);
 calls.length=0;
 return {fields,config,calls,requests,events};
}
(async()=>{
 const {fields:f,config,calls,requests,events}=await popup();
 assert.equal(f.form.hidden,true);assert.equal(f.access.hidden,false);assert.equal(f.accessState.textContent,'未开启');
 assert.equal(f.requestAccess.disabled,false);await f.requestAccess.onclick();
 assert.deepEqual(requests,[scope]);assert.equal(f.accessState.textContent,'已开启');assert.ok(f.requestAccess.hidden);
 await f.verifyAccess.onclick();assert.deepEqual(requests,[scope]);assert.deepEqual(calls,[]);
 config.enabled=false;events.remove();await flush();assert.equal(f.accessState.textContent,'未开启');assert.ok(!f.requestAccess.hidden);
 config.enabled=true;events.add();await flush();assert.equal(f.accessState.textContent,'已开启');assert.deepEqual(calls,[]);
 console.log('通过  非任务页单独开启及核验权限，不创建任务、不发消息，支持外部撤销与恢复');
 for(const option of [{deny:true},{blocked:true},{partial:true}]){
  const x=await popup(option);await x.fields.requestAccess.onclick();
  assert.equal(x.fields.accessState.textContent,'未开启');assert.ok(x.fields.accessMsg.textContent);
  assert.equal(x.fields.requestAccess.disabled,false);assert.deepEqual(x.calls,[]);assert.deepEqual(x.requests,[scope]);
 }
 const trouble=await popup({fail:true});assert.equal(trouble.fields.accessState.textContent,'未能核验');
 assert.equal(trouble.fields.requestAccess.disabled,true);trouble.config.fail=false;await trouble.fields.verifyAccess.onclick();
 assert.equal(trouble.fields.accessState.textContent,'未开启');assert.deepEqual(trouble.calls,[]);
 console.log('通过  拒绝、权限不全、策略异常和核验失败不误报已开启');
 const a=await popup({task:true});assert.equal(a.fields.form.hidden,false);
 await a.fields.requestAccess.onclick();assert.deepEqual(a.calls,[]);
 assert.equal(a.fields.grant.checked,false);assert.equal(a.fields.frameGrant.checked,false);
 await a.fields.start.onclick();assert.equal(a.calls[0].op,'watch');assert.equal(a.calls[0].grant,false);assert.equal(a.calls[0].frameGrant,false);
 console.log('通过  有任务时单独开启权限也不代勾授权，首次启动仍为只读');
 for(const option of [{task:true},{task:true,deny:true},{task:true,partial:true}]){
  const x=await popup(option),p=x.fields;
  p.grant.checked=true;p.grant.onchange();p.frameGrant.checked=true;
  await p.start.onclick();assert.deepEqual(x.requests,[scope]);
  if(option.deny||option.partial){assert.deepEqual(x.calls,[]);assert.equal(p.form.hidden,false)}
  else assert.deepEqual(x.calls,[{op:'watch',key:row.taskId+'@'+row.uploadedAt,title:row.title,itemId:row.itemId,grant:true,frameGrant:true},{op:'snapshot'}]);
 }
 console.log('通过  显式确认单条上传并实际获得全部权限才启用独立客服，失败不启动');
})().catch(e=>{console.error(e);process.exitCode=1});
