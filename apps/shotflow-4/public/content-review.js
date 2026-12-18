const $ = id => document.getElementById(id);
const liteReviewUrl = '/content-review-lite.html'+location.search;
const api = async (url, options={}) => { const response=await fetch(url,{headers:{'Content-Type':'application/json'},...options}); const data=await response.json(); if(!response.ok) throw new Error(data.error||'操作失败'); return data; };
function toast(text){$('toast').textContent=text;$('toast').classList.add('show');setTimeout(()=>$('toast').classList.remove('show'),2800)}
function render(status){
  const dot=$('reviewDot'); dot.className='';
  const basicCapabilities=new Set(['文本规则预检','报告导出']);
  $('capabilities').innerHTML=(status.capabilities||[]).map(item=>{
    const available=status.live||basicCapabilities.has(item);
    return `<span class="${available?'available':'runtime-required'}">${item}<small>${available?'当前可用':'完整组件就绪后可用'}</small></span>`;
  }).join('');
  const tools=status.doctor?.tools||[];
  $('environment').innerHTML=[
    `<span class="${status.sourceReady?'ok':'bad'}">${status.sourceReady?'完整源码已接入':'源码缺失'}</span>`,
    `<span class="${status.configured?'ok':'bad'}">${status.configured?'私密配置已就绪':'配置缺失'}</span>`,
    ...tools.map(item=>`<span class="${item.ok?'ok':'bad'}">${item.tool} · ${item.ok?'可用':'待准备'}</span>`)
  ].join('');
  const readyCount=[status.sourceReady,status.configured,status.doctor?.ok].filter(Boolean).length;
  $('readinessBar').style.width=`${readyCount/3*100}%`;$('readinessCount').textContent=`已完成 ${readyCount}/3 项`;
  $('openReview').disabled=!status.live;
  $('startReview').disabled=status.live||status.starting||!status.sourceReady||!status.configured||!status.doctor?.ok;
  $('runtimeStep').className=status.doctor?.ok?'ready':'';
  $('runtimeStepText').textContent=status.doctor?.ok?'运行环境已经通过检查':'只需完成一次本机组件准备';
  const primary=$('primaryAction');primary.disabled=false;
  if(status.live){dot.classList.add('ready');$('reviewStatus').textContent='可以使用';$('readinessTitle').textContent='完整工作台已经就绪';$('readinessText').textContent='现在可以开始导入文案或 MP4 成片，进行识别、修复和报告导出。';$('startReview').textContent='工作台已启动';primary.textContent='进入完整工作台';primary.onclick=()=>location.href=status.entry;}
  else if(status.starting){dot.classList.add('waiting');$('reviewStatus').textContent='正在启动';$('readinessTitle').textContent='正在启动完整工作台';$('readinessText').textContent='首次启动会初始化本地组件，完成后会自动变为可使用状态。';$('startReview').textContent='正在启动…';primary.textContent='正在启动';primary.disabled=true;setTimeout(load,3000);}
  else if(status.doctor?.ok){dot.classList.add('waiting');$('reviewStatus').textContent='等待启动';$('readinessTitle').textContent='准备完成，只差启动';$('readinessText').textContent='本机组件已经通过检查，点击启动后即可进入完整工作台。';$('startReview').textContent='启动工作台';primary.textContent='启动完整工作台';primary.onclick=startReview;}
  else{dot.classList.add('waiting');$('reviewStatus').textContent='预审修复可用';$('readinessTitle').textContent='现在可以识别口播并修复文案';$('readinessText').textContent='可立即导入视频，自动转成口播文案、定位卡审点并生成修改稿；画面 OCR 和视频修复待完整组件准备后启用。';$('startReview').textContent='完整视频修复待准备';primary.textContent='立即进入预审修复';primary.onclick=()=>location.href=liteReviewUrl;}
}
async function load(){try{render(await api('/api/content-review/status'))}catch(error){toast(error.message);$('reviewStatus').textContent='状态检查失败'}}
$('openReview').onclick=()=>window.location.href='http://127.0.0.1:18080';
$('openLiteReview').onclick=()=>window.location.href=liteReviewUrl;
async function startReview(){try{$('startReview').disabled=true;$('startReview').textContent='正在启动…';render(await api('/api/content-review/start',{method:'POST',body:'{}'}));setTimeout(load,2500)}catch(error){toast(error.message);await load()}}
$('startReview').onclick=startReview;
$('openSetup').onclick=async()=>{try{await api('/api/content-review/open-folder',{method:'POST',body:'{}'});toast('已打开准备目录')}catch(error){toast(error.message)}};
$('refreshReview').onclick=load;
load();
