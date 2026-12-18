'use strict';
// The automatic view reuses the editor's live inputs, validation and event
// handlers. Restore each control in place for the old workflow.
(()=>{
  function forecast({count,qualified,requested,noAssets,inventory}){
    if(noAssets||inventory?.files===0)return '请先补充本品素材';
    if(!count)return '暂无可用组合，查看原因';
    const extra=count-qualified;
    return '预计 '+qualified+' 条达标'+(extra?' · '+extra+' 条超限':'')+
      (count<requested?' · 还缺 '+(requested-count)+' 条':'');
  }
  if(typeof module!=='undefined'&&module.exports){module.exports={forecast};return}
  let mounted=false,active=false,reference,files;
  const moves=[];
  function move(element,parent,before=null){
    const place=document.createComment(element.id||'生成设置');
    element.before(place);
    parent.insertBefore(element,before);
    moves.push(()=>place.replaceWith(element));
  }
  function mount(){
    if(mounted||!$('jcWorkflow'))return;
    $('primarySettings').insertAdjacentHTML('beforeend',
      '<button id="jcStockLink" type="button" aria-haspopup="dialog" hidden></button>'+
      '<details id="jcAdjust" class="jc-fold" hidden><summary>'+
      '<span><strong id="jcQuantity"></strong><span id="jcLimits"></span></span><span>调整</span></summary>'+
      '<div id="jcFields"></div></details>');
    $('jcStockLink').onclick=()=>$('jcMedia').click();
    $('jcAdjust').addEventListener('invalid',()=>{$('jcAdjust').open=true},true);
    $('jcCount').setAttribute('role','status');
    mounted=true;
    sync();
  }
  function summary(){
    if(!active)return;
    const count=$('variantCount').valueAsNumber,policy=window.jcFramework.policy();
    const valid=window.jcFramework.valid();
    $('jcQuantity').textContent=valid?'生成 '+count+' 条':'请检查生成设置';
    $('jcLimits').textContent=valid?window.jcFramework.limits(policy,count):'';
    $('jcAdjust').classList.toggle('invalid',!valid);
  }
  function stock(total){
    files=total;
    if(!active)return;
    const el=$('jcStockLink');
    const hasAssets=data.assets.some(a=>a.enabled)||(data.creatorAssets||[]).some(a=>a.wholeReady);
    const empty=files===0||(!Number.isInteger(files)&&!hasAssets);
    el.classList.toggle('needs-stock',empty);
    el.textContent=empty?(data.libraryUnavailable?'连接素材库':'＋ 补充素材'):Number.isInteger(files)?'素材库 · '+files+' 个文件':'查看素材库';
    el.title=data.libraryUnavailable?'素材目录不可用，请重新连接或更换目录':$('materialLabel').textContent;
    updateRenderButtons();
  }
  function upload(busy){
    if(!active)return;
    $('jcRefs').disabled=busy;
    $('chooseOriginal').textContent=busy?'正在导入对标…':data.benchmark?'更换或拖入原片':'＋ 选择或拖入对标视频';
  }
  function sync(){
    if(!mounted)return;
    const next=window.jcFramework.local();
    if(active!==next){
      active=next;
      $('jcStockLink').hidden=$('jcAdjust').hidden=!active;
      $('productionTitle').textContent=active?'生成视频':'生成设置';
      $('jcOptions').querySelector('summary').textContent=active?'高级设置':'更多设置';
      $('openShotSettings').textContent=active?'锁定与逐镜调整':'选择保留的镜头';
      if(active){
        const options=$('jcOptions'),tools=options.querySelector('.production-locks');
        move($('variantCount').closest('label'),$('jcFields'));
        move($('jcRepeat'),$('jcFields'));
        move($('sourceSummary'),options,options.querySelector('label'));
        move($('renderPreview'),tools,$('openShotSettings'));
        move($('jcEdit'),tools,$('openShotSettings'));
        move(tools,options,$('sourceSummary').nextSibling);
        move(options,$('jcStatus').parentNode,$('jcStatus').nextSibling);
        move($('newFinished'),document.querySelector('.product-library-controls .actions'));
        stock(files);
      }else{
        while(moves.length)moves.pop()();
      }
    }
    const id=data.benchmark?.id||'';
    if(reference!==id){
      const changed=reference!==undefined;
      reference=id;
      $('jcAdjust').open=$('jcDetails').open=false;
      if(changed){
        stock();
        window.jcResults.reset();
      }
    }
    summary();
  }
  window.jcQuick={mount,sync,summary,stock,forecast,upload,empty:()=>active&&files===0};
})();
