(()=>{
const valid=v=>/^[1-9]\d{0,19}$/.test(v);
function parse(raw,taskId){
 const items=raw.trimEnd().split(/\r?\n/).filter(x=>x.trim()).map((line,i)=>{
 const [account,plan,material,status='',reason='',id='',time='',...rest]=line.split('\t').map(x=>x.trim());
 if(rest.length||![account,plan,material].every(valid)||id&&!valid(id)||!status||line.length>3000)throw Error('第 '+(i+1)+' 行格式错误。请保留完整数字编号、状态，去除表头和单元格内换行。');
 return {account,plan,material,status,reason,id,time,taskId};
 });
 if(!items.length||items.length>300||taskId&&items.length!==1)throw Error('每批 1–300 行，关联当前视频时请只贴一行。');
 return items;
}
function csv(rows){
 const ids=new Set();
 return 'account,plan,material,id,taskId\r\n'+rows.map(r=>{
 if(ids.has(r.material)||r.plan!==rows[0].plan||r.account!==rows[0].account)throw Error('请分账户、计划导出，每个素材只保留一行');
 ids.add(r.material);return [r.account,r.plan,r.material,r.id,r.taskId].join(',');
 }).join('\r\n');
}
if(typeof document==='undefined'){module.exports={parse,csv};return}
const panel=document.createElement('details');panel.className='fold';
panel.innerHTML='<summary>千川直投 · 登记素材与审核反馈</summary><p>在千川上传后，从表格复制以下列，用 Tab 分隔，不含表头。仅在此页临时查看，不上传。请使用获准的脱敏内容。</p><b>账户 ID　计划 ID　素材 ID　状态　拒审原文（选填）　成片 ID（选填）　反馈时间（选填）</b><textarea style="width:100%;min-height:72px" placeholder="可先填待查询，收到反馈后重新粘贴。请将 ID 列设为文本。"></textarea><label><input type="checkbox">关联当前预审原片（单条，请先核实版本）</label><button type="button">查看反馈</button> <button type="button">导出只读查询映射 CSV</button><p role="status"></p><div></div>';
document.getElementById('qcLookup').before(panel);
const field=panel.querySelector('textarea'),bind=panel.querySelector('input'),out=panel.lastElementChild,msg=out.previousElementSibling;
let task='',items=[];
function show(id=''){
 out.replaceChildren();
 for(const r of items.filter(x=>!id||[x.account,x.plan,x.material,x.id].includes(id))){
 const e=document.createElement('p');e.style.whiteSpace='pre-wrap';e.textContent='手工登记 · '+r.status+' · 素材 '+r.material+' · '+(r.time||'反馈时间未知')+'\n'+(r.reason||'无拒审原文，需人工判断')+(r.taskId?'\n已关联原片 '+r.taskId:'');out.append(e);
 }
}
function reset(){bind.checked=false;items=[];field.value='';msg.textContent='';show()}
document.addEventListener('review-timeline-ready',e=>{if(task!==e.detail.taskId)reset();task=e.detail.taskId});
document.addEventListener('review-timeline-cleared',()=>{task='';reset()});
document.addEventListener('review-product-change',()=>{task='';reset()});
document.getElementById('qcLookup').addEventListener('submit',()=>show(document.getElementById('qcNumber').value.trim()));
panel.querySelectorAll('button').forEach((btn,i)=>btn.onclick=()=>{
 try{
 if(bind.checked&&!/^\d{10,}-[a-f0-9]{8}$/.test(task))throw Error('请先打开对应预审任务');
 const rows=parse(field.value,bind.checked?task:'');
 if(i){
 const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([csv(rows)],{type:'text/csv'}));a.download='qc-map.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000);
 }
 items=rows;show();msg.textContent=rows.length+' 条手工记录，仅当前批次。下方可按编号筛选。导出仅含编号，未调用平台。';
 }catch(e){items=[];show();msg.textContent=e.message}
});
})();