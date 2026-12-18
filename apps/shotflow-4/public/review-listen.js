(() => {
  const el=id=>document.getElementById(id), player=el('compareVideo'), button=el('comparePlay'), select=el('compareRange'), label=el('compareLabel');
  let sources=[], ranges=[], sequence=0, timer=null, playing=false;
  function stop(){
    ++sequence;clearInterval(timer);player.pause();playing=false;
    button.textContent='播放修改前后';
  }
  function clear(){stop();el('comparePanel').hidden=true;el('compareLink').hidden=true;player.removeAttribute('src');player.load();label.textContent=''}
  function setup(before,after,windows){
    clear();sources=[before,after];ranges=windows.filter((r,i)=>windows.findIndex(x=>x.start===r.start&&x.end===r.end)===i);
    select.replaceChildren(...ranges.map(r=>new Option(r.start.toFixed(2)+'–'+r.end.toFixed(2)+' 秒')));
    el('comparePanel').hidden=false;el('compareLink').hidden=false;label.textContent='每段前后各保留两秒，先原片，后修复片。';
  }
  button.onclick=()=>{
    if(playing){stop();label.textContent='已停止';return}
    stop();const token=sequence,range=ranges[select.selectedIndex];if(!range)return;
    playing=true;button.textContent='停止播放';
    function sample(index){
      if(token!==sequence)return;
      label.textContent=index?'修复后 · 导出成片':'修复前 · 原片';
      player.onloadedmetadata=async()=>{
        if(token!==sequence)return;
        player.currentTime=Math.max(0,range.start-2);
        const limit=Math.min(player.duration,range.end+2);
        try{await player.play()}catch(error){if(token===sequence){stop();label.textContent='播放失败：'+error.message}return}
        if(token!==sequence)return;
        timer=setInterval(()=>{
          if(token!==sequence)return;
          if(player.currentTime>=limit||player.ended){
            clearInterval(timer);player.pause();
            if(index===0)sample(1);else{stop();label.textContent='试听完成，可再次对比。'}
          }
        },45);
      };
      player.onerror=()=>{if(token===sequence){stop();label.textContent='无法播放该片段，请检查成片文件。'}};
      player.src=sources[index];player.load();
    }
    sample(0);
  };
  select.onchange=()=>{stop();label.textContent='已选择新的试听时段'};
  window.reviewListen={setup,clear};
})();
