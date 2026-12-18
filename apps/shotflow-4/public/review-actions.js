(() => {
 const by=id=>document.getElementById(id), plan=new Map(),files=new Map();
 const put=(parent,tag,label='')=>{const el=document.createElement(tag);el.textContent=label;parent.append(el);return el};
 const list=document.createElement('div');list.id='sfActions';by('partialRender').before(list);
 const all=()=>[...plan.values()];
 let activeTimeline;
 document.addEventListener('review-timeline-cleared',()=>{activeTimeline=null});
 const manual=document.createElement('button'),panel=document.createElement('div');
 manual.textContent='从本片选镜换画面';manual.style.marginLeft='8px';
 by('clipFilter').after(manual,panel);
 let serial=0;
 document.addEventListener('review-timeline-ready',ev=>{
   const tl=ev.detail;activeTimeline=tl;
   manual.onclick=()=>{
     panel.replaceChildren();const video=by('videoPreview');video.pause();
     const start=Number(Math.max(0,Math.min(tl.duration-.2,video.currentTime||0)).toFixed(2));
     add(panel,{key:'manual',id:'manual'+(++serial),start,end:Math.min(start+2,tl.duration)},tl);

   };
 });
 const describe=e=>e.start+'–'+e.end+' 秒 · '+(e.source==='shot'?'换画面 · ':'重排字幕 · ')+e.text;
 function paint(notify=true){
   list.replaceChildren();
   for(const [k,e] of plan){
     const l=put(list,'div');l.style.cssText='display:flex;gap:6px;align-items:center;justify-content:space-between;color:#772a45;padding:6px;background:#fdf6f9;border-radius:8px;overflow-wrap:anywhere';
     put(l,'span',describe(e));
     if(e.assetId==='same-film')put(l,'button','调整').onclick=()=>{
       if(!activeTimeline)return;
       panel.replaceChildren();add(panel,{key:'manual',id:k,start:e.start,end:e.end,word:e.terms?.[0]},activeTimeline);
     };
     put(l,'button','撤销').onclick=()=>{plan.delete(k);files.delete(k);paint()};
   }
   if(notify)document.dispatchEvent(new Event('sf-plan'));
 }
 function reset(){panel.replaceChildren();plan.clear();files.clear();paint(false)}
 let epoch=0;
 for(const name of ['review-timeline-cleared','review-timeline-ready'])document.addEventListener(name,()=>{epoch++;reset()});
 function num(p,label,n,max){
   const l=put(p,'label',label),input=put(l,'input');input.type='number';input.step='.001';input.min='0';input.max=max;input.value=Number(n.toFixed(3));input.style.cssText='width:100%;padding:6px';return input;
 }
 function add(card,h,tl){
   const style=h.key==='style',token=epoch;
   const holder=put(card,'details');holder.style.cssText='border:1px solid #ecdee6;border-radius:10px;padding:10px;margin:8px 0;background:white';
   put(holder,'summary',style?'重排这段字幕':'换这段画面 · 素材库或本机 MP4');
   const fields=put(holder,'div');fields.style.cssText='display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:8px';
   const a=num(fields,'原片起点（秒）',h.start,tl.duration),b=num(fields,'原片终点（秒）',h.end,tl.duration);
   const valid=()=>a.value!==''&&b.value!==''&&+a.value>=0&&+b.value<=tl.duration+.001&&+b.value- +a.value>=.15;
   const notice=put(holder,'small');notice.setAttribute('role','status');notice.style.display='block';
   const warn=t=>{notice.textContent=t;notice.style.color='#913440';notice.scrollIntoView({block:'nearest'})};
   const take=(extra,file)=>{
     if(!valid()||token!==epoch)return warn('请核对原片起止时间，最短 0.15 秒。');
     const edit={start:+a.value,end:+b.value,terms:h.word?[h.word]:[],...extra};
     if([...plan].some(([id,e])=>id!==h.id&&e.start<edit.end&&e.end>edit.start))return warn('与右侧已选区间重叠，请调整或撤销其中一个。');
     if(edit.source==='shot'&&[...plan].some(([id,x])=>id!==h.id&&x.assetId==='same-film'&&InFilm.overlap({start:x.from,end:x.from+x.end-x.start},edit)))return warn('此位置已经被另一处借用，请改选。');
      if(!confirm(describe(edit)+'\n'+(style?'确认已核对原字幕与时间？会模糊旧字并按主字幕重排。':'请确认这里展示同一商品且已获授权。只取画面，保留原声与音乐。'+(edit.captions.length?'已核对补回的字幕及时间？':'此段不补字幕，已核对原片？'))))return;
     if(file)files.set(h.id,file);else files.delete(h.id);
     plan.set(h.id,edit);paint();holder.open=false;if(h.key==='manual')panel.replaceChildren();toast('已加入右侧修改清单，点击生成后生效');return true;
   };
   if(style){
     const loc=tl.frames.filter(f=>f.time>=h.start&&f.time<h.end).flatMap(f=>f.lines.filter(l=>l.text===h.word&&l.box).map(l=>l.box));
     if(!tl.style||!loc.length)return warn('字框信息不全，请在逐句编辑中核对。');
     const x=Math.min(...loc.map(l=>l.x)),y=Math.min(...loc.map(l=>l.y)),width=Math.max(...loc.map(l=>l.x+l.width))-x,height=Math.max(...loc.map(l=>l.y+l.height))-y;
     if(height>Math.max(.15,loc[0].height*1.55))return warn('字幕移动较大，需人工判断遮盖范围。');
     put(holder,'p','原字「'+h.word+'」。请逐字核对并回看起止点。重排将按常见字框高度约 '+(100*tl.style.height).toFixed(1)+'% 画高、中心线 '+(100*tl.style.center).toFixed(1)+'% 显示。');
     put(holder,'button','原字无误，加入重排').onclick=()=>{
       if(+a.value<h.start-tl.interval||+b.value>h.end+tl.interval)return warn('范围偏离抽样过大，请逐句处理。');
       take({source:'subtitle',original:h.word,text:h.word,box:{x,y,width,height},style:tl.style,terms:[],matchBoundary:+a.value===h.start&&+b.value===h.end,anchor:h.start});
     };return
   }
    const launch=put(card,'button','选镜替换');
    holder.remove();
    launch.onclick=()=>{
      if(token!==epoch)return;
      const prev=plan.get(h.id);
      let run=0,controller=null;
      const dialog=put(document.body,'dialog');dialog.className='sf-film';
      dialog.setAttribute('aria-label','换画面与补回字幕');
      const head=put(dialog,'div');head.className='sf-film-head';
      put(head,'strong','换画面与补回字幕');put(head,'button','关闭').onclick=()=>dialog.close();
      put(dialog,'p','借用同一条视频的画面。保留原片声音和音乐，字幕按原片时间补回。');
      const grid=put(dialog,'div');grid.className='sf-film-grid';
      const left=put(grid,'div'),right=put(grid,'div');
      put(left,'strong','原片要替换的位置');
      const player=(p,url,n)=>{
        const v=put(p,'video');v.controls=true;v.playsInline=true;v.preload='metadata';v.muted=true;
        v.onloadedmetadata=()=>{v.currentTime=Math.max(0,Math.min(v.duration-.01,n))};
        v.onerror=()=>{if(dialog.open)warn('预览失败，请切换到可播放的 MP4。')};v.src=url;
        return v;
      };
      const video=by('videoPreview');video.pause();
      const url=reviewPreview(tl.taskId);
      const original=player(left,url,prev?.start??h.start);
      left.append(fields);
      if(prev){a.value=prev.start;b.value=prev.end}
      const playRange=(v,start,end)=>{
        v.ontimeupdate=()=>{if(!v.paused&&v.currentTime>=end)v.pause()};
        v.currentTime=start;v.play().catch(()=>warn('请等待视频加载再点播放。'));
      };
      put(left,'button','回看原片这段').onclick=()=>{if(valid()){for(const v of right.querySelectorAll('video'))v.pause();playRange(original,+a.value,+b.value)}};
      const stamp=put(left,'small');
      put(left,'p','可拖动原片播放器，在合适画面暂停，再点下方的“用当前画面”。');
      const other=put(left,'details');put(other,'summary','改用素材库或本机 MP4');
      const open=put(other,'button','按本机标签找镜头'),input=put(other,'input');input.type='file';input.accept='video/mp4,.mp4';input.style.maxWidth='100%';
      const outer=put(other,'div');
      const title=put(right,'strong','本片候选镜头');
      const reco=put(right,'small'),buttons=put(right,'div');buttons.className='sf-film-options';
      const pane=put(right,'div'),editor=put(dialog,'div');
      dialog.append(notice);notice.className='sf-film-alert';
      const active=()=>token===epoch&&dialog.open;
      const remaining=()=>[...plan].filter(([k])=>k!==h.id).map(([,x])=>x);
      const cancel=()=>{run++;controller?.abort();notice.textContent='';editor.replaceChildren()};
      const resetPick=()=>{cancel();pane.replaceChildren();buttons.querySelectorAll('button').forEach(x=>x.removeAttribute('aria-pressed'))};
      function showSource(asset){
        resetPick();
        if(!valid())return warn('请先核对原片的起止时间。');
        const {name,file,assetId,url:src,min=0,max,at,button}=asset;
        const same=assetId==='same-film';
        if(button)button.setAttribute('aria-pressed','true');
        const v=player(pane,src,at);
        const controls=put(pane,'div');controls.className='sf-film-controls';
        const from=num(controls,name+' · 借用起点（秒）',at,max);from.min=min;from.step='.01';
        const endOfTake=()=>+(+from.value+(+b.value- +a.value)).toFixed(4);
        const marker=put(pane,'small');
        function update(){
          cancel();marker.textContent='取用 '+from.value+'–'+endOfTake()+' 秒的画面，声音不带入。';
          if(v.readyState>=1&&+from.value>=0&&+from.value<v.duration)v.currentTime=+from.value;
        }
        from.oninput=update;update();
        put(controls,'button','预览这段').onclick=()=>{original.pause();playRange(v,+from.value,endOfTake())};
        v.onplay=()=>{original.pause();v.ontimeupdate=()=>{if(!v.paused&&v.currentTime>=endOfTake())v.pause()}};
        const check=put(pane,'button','选用并核对字幕');check.className='sf-film-main';
        check.onclick=async()=>{
          cancel();v.pause();original.pause();
          if(!valid()||!from.value||+from.value<min||endOfTake()>Math.min(max,Number.isFinite(v.duration)?v.duration:max)+.001)return warn('镜头可用时长不足，请提前借用起点或缩短替换范围。');
          if(!Number.isFinite(v.duration))return warn('请稍等预览视频加载完成。');
          const start=+a.value,end=+b.value,point=+from.value,range={start:point,end:endOfTake()};
          if(same&&InFilm.blocked(range,[{start,end},...remaining()]))return warn('请从本片其他位置取画面，避开换画面区间和已用片段。');
          if(InFilm.blocked({start,end},remaining()))return warn('这个时间段已经用于另一处修改，请调整起止点。');
          const id=run;
          const busy=put(editor,'p','正在读原字幕，检查借用镜头上的文字…');busy.setAttribute('role','status');
          let elapsed=0;const clock=setInterval(()=>{busy.textContent='正在读字幕，已用 '+(++elapsed)+' 秒…'},1000);
          check.disabled=true;controller=new AbortController();
          let data,failed=false;
          try{
            const r=await reviewFetch('/api/content-review/shot-cues',{method:'POST',headers:{'Content-Type':'application/json','X-ShotFlow-Local':'review'},body:JSON.stringify({taskId:tl.taskId,start,end,from:same?point:null}),signal:controller.signal});
            data=await r.json();if(!r.ok)throw Error(data.error);
          }catch(e){
            if(id!==run||!active())return;
            data={target:[],donor:[]};failed=true;
          }finally{clearInterval(clock);busy.remove();check.disabled=false}
          if(id!==run||!active())return;
          const got=InFilm.readCues(tl,data,start,end);
          const reusable=prev&&prev.from===point&&prev.assetId===assetId&&prev.start===start&&prev.end===end&&assetId!=='local';
          const cues=reusable?prev.captions:got.captions;
          editor.className='sf-film-cues';
          put(editor,'strong','核对原片字幕 · '+cues.length+' 条');
          const tip=put(editor,'small',reusable?'已带回本次编辑。':!cues.length?'没有可靠的原字幕，核对后可补写或确认此段无字幕。':cues[0].source==='时间码'?'取自原时间码，按选段边界截取。':'按原片局部识字估时，起止可微调。');
          tip.append(' 字号与位置按'+(got.style.estimated?'估算的主字幕':'全片主字幕')+'统一。');
          if(data.ms)tip.append(' 识字用时 '+(data.ms/1000).toFixed(1)+' 秒。');
          if(failed)got.notes.push('局部读字失败。请人工核对两段字幕，有旧字请重新识别或改选干净镜头。');
          if(!same)got.notes.push('外部镜头请选无字幕版本，避免重影。');
          if(same&&window.sfShotContext().hints.some(x=>x.key!=='style'&&InFilm.overlap(x,range)))got.notes.push('借用位置本身有待复核线索，请回看或改选。');
          if(got.mask)put(editor,'small','将用附近画面填补借用镜头自带的字「'+got.donorWords.slice(0,3).join(' / ')+'」。如果是包装文字，请另选镜头。');
          for(const msg of got.notes)put(editor,'p',msg).className='sf-film-warn';
          if(got.blocked){editor.scrollIntoView({block:'nearest'});return}
          const lines=put(editor,'div'),controls=[];
          function line(c){
            const row=put(lines,'div');row.className='sf-film-row';
            const s=num(row,'开始',c.start,tl.duration),e=num(row,'结束',c.end,tl.duration);
            const words=put(put(row,'label','字幕'),'input');words.value=c.text;words.maxLength=160;words.placeholder='按原片填写';
            const record={s,e,words,c};controls.push(record);
            const flag=put(words.parentElement,'small');
            const review=()=>{
              const hits=ReviewRules.scan(words.value,'subtitle',ReviewRules.load(currentWorkspaceId,currentProductName),rules);
              const terms=hits.map(x=>x.word);
              if(h.word&&words.value.includes(h.word))terms.push(h.word);
              const compare=words.value.match(/左右眼|左右对比|半边脸|用前用后|前后对比|全天不脱妆|零瑕疵/);
              if(compare)terms.push(compare[0]);
              record.terms=[...new Set(terms)];
              flag.textContent=terms.length?'仍有待核对的表达「'+record.terms.join('、')+'」':c.uncertain&&words.value.trim()===c.text?'识字存疑，需人工判断':'';
              flag.style.color='#ac264e';flag.hidden=!flag.textContent;
            };
            words.oninput=review;review();
            put(row,'button','回放').onclick=()=>{v.pause();playRange(original,+s.value,+e.value)};
            put(row,'button','移除').onclick=()=>{row.remove();controls.splice(controls.indexOf(record),1)};
          }
          cues.forEach(line);
          put(editor,'button','＋ 补一条').onclick=()=>{line({start:controls.length?Math.min(end,+controls.at(-1).e.value):start,end,text:'',source:'手动'});controls.at(-1).words.focus()};
          const save=put(editor,'button','核对完成，加入修改');save.className='sf-film-main';
          save.onclick=()=>{
            if(id!==run||!active())return;
            const captions=controls.map(({s,e,words,c})=>({start:s.value===''?NaN:+s.value,end:e.value===''?NaN:+e.value,text:words.value.trim(),source:c.source,edited:c.edited||c.text!==words.value.trim()||c.start!==+s.value||c.end!==+e.value})).sort((a,b)=>a.start-b.start);
            if(captions.some((x,i)=>![x.start,x.end].every(Number.isFinite)||!x.text||/[\\{}]/.test(x.text)||x.start<(i?captions[i-1].end:start)||x.end>end+.0001||x.end-x.start<.04-.00001))return warn('请核对每行有文字、起止不重叠且在原片选段内，文字不含花括号或反斜线。');
            const text=(same?'片内 '+point+'–'+range.end+' 秒':name)+' · 补 '+captions.length+' 条字幕';
            const terms=[...new Set([...(h.word?[h.word]:[]),...controls.flatMap(c=>c.terms)])];
            if(take({source:'shot',terms,text,approved:true,assetId,from:point,captions,mask:got.mask,style:got.style,donorWords:got.donorWords,captionsApproved:true},file))dialog.close();
          };
          editor.scrollIntoView({block:'nearest'});
        };
      }
      function picks(){
        resetPick();buttons.replaceChildren();outer.replaceChildren();
        stamp.textContent=valid()?'需借用 '+(+b.value- +a.value).toFixed(2)+' 秒画面':'请核对原片起止时间。';
        if(!valid())return;
        const ctx=window.sfShotContext();
        const candidates=InFilm.rank(tl,ctx,+a.value,+b.value,remaining());
        title.textContent='从本片找镜头 · '+candidates.length+' 段';
        reco.textContent=candidates.length?'按构图和文字线索推荐，商品、人物和衔接需你确认。':ctx.loading?'正在检查画面。稍后重找，或直接指定本片起点。':'没找到足够长的产品线索，可缩短选段或手动指定。';
        let first;
        const pick=(name,at,reason)=>{
          const btn=put(buttons,'button',name);
          if(reason)put(btn,'small',reason);
          btn.onclick=()=>showSource({url,name:'本片',assetId:'same-film',at,max:tl.duration,button:btn});
          first=first||btn;return btn;
        };
        if(prev?.assetId==='same-film'&&prev.start===+a.value&&prev.end===+b.value)pick('已选 · '+prev.from+' 秒',prev.from);
        candidates.forEach(x=>pick(x.from+'–'+x.to+' 秒',x.from,x.why.join(' · ')));
        const manualBtn=put(buttons,'button','用当前画面');
        manualBtn.onclick=()=>showSource({url,name:'本片',assetId:'same-film',at:+original.currentTime.toFixed(2),max:tl.duration,button:manualBtn});
        put(buttons,'button','重新找镜头').onclick=picks;
        if(first)first.click();else{
          manualBtn.click();put(pane,'small','在左边拖到合适的产品画面，再点“用当前画面”，也可以直接改借用起点。').className='sf-film-warn';
        }
      }
      let pending;
      a.oninput=b.oninput=()=>{cancel();pane.replaceChildren();buttons.replaceChildren();clearTimeout(pending);pending=setTimeout(()=>{if(active()){original.currentTime=Math.max(0,+a.value);picks()}},300)};
      open.onclick=async()=>{
        open.disabled=true;outer.textContent='正在读取本机素材库…';
        try{
          const r=await reviewFetch('/api/status',{cache:'no-store'});if(!r.ok)throw Error();
          const data=await r.json();if(data.workspaceId!==currentWorkspaceId)throw Error();
          const opts=ShotEvidence.candidates(data.assets,+b.value- +a.value);
          outer.textContent=opts.length?'请核实商品与授权。':'没有足够长的商品镜头。';
          for(const x of opts)put(outer,'button',x.name).onclick=()=>showSource({url:'/api/library/preview?'+new URLSearchParams({id:x.id,workspace:currentWorkspaceId}),name:x.name,min:x.from,at:x.from,max:x.to+x.spare,assetId:x.id});
        }catch{outer.textContent='本机素材库不可用，请切回当前商品或选本机文件。'}finally{open.disabled=false}
      };
      let localUrl;
      input.onchange=()=>{
        const file=input.files[0];if(!file)return;
        if(!/\.mp4$/i.test(file.name)||file.size>2147483648)return warn('请选择不超过 2 GB 的 MP4。');
        if(localUrl)URL.revokeObjectURL(localUrl);
        localUrl=URL.createObjectURL(file);
        showSource({url:localUrl,name:file.name,at:0,max:86400,file,assetId:'local'});
      };
      const close=()=>dialog.close();
      document.addEventListener('review-timeline-cleared',close);
      document.addEventListener('review-timeline-ready',close);
      dialog.onclose=()=>{
        cancel();clearTimeout(pending);if(localUrl)URL.revokeObjectURL(localUrl);
        document.removeEventListener('review-timeline-cleared',close);
        document.removeEventListener('review-timeline-ready',close);
        for(const v of dialog.querySelectorAll('video'))v.pause();
        holder.append(fields,notice);dialog.remove()
      };
      dialog.showModal();picks();
    };
    if(h.key==='manual')launch.click();
  }
 async function prepare(taskId){
   const token=epoch,edits=[];
   for(const [k,e] of plan){
     const file=files.get(k);
     if(!file){edits.push({...e});continue}
     const r=await reviewFetch('/api/content-review/candidate?taskId='+encodeURIComponent(taskId),{method:'POST',headers:{'X-ShotFlow-Local':'review','X-File-Name':'take.mp4','Content-Type':'video/mp4'},body:file});
     const data=await r.json();if(!r.ok)throw Error(data.error||'读取替换镜头失败');if(token!==epoch)throw Error('原片已更换，请重选镜头');
     edits.push({...e,assetId:data.id});
   }
   return edits;
 }
 window.SFActions={add,all,prepare,describe};
})();
