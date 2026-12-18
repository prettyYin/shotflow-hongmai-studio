(function(root){
  function groupScenes(scenes, cuts = null) {
    const groups = [];
    scenes.forEach((scene,i)=>{
      const previous = scenes[i-1];
      const gap=previous?scene.start-previous.end:Infinity;
      const verifiedPause=scene.continuityCheck?.previousId===previous?.id&&scene.continuityCheck?.bridgeGap;
      const adjacent = previous && (Math.abs(gap)<=.3 || (gap>.3&&gap<=1.25&&verifiedPause)) && previous.end<scene.end;
      const previousMiddle = previous && (previous.start+previous.end)/2;
      const middle = (scene.start+scene.end)/2;
      const sameShot = cuts && previous && !cuts.some(cut=>cut>previousMiddle && cut<=middle);
      const reviewed = previous && scene.continuityCheck?.previousId===previous.id ? scene.continuityCheck.status :
        previous && scene.continuity?.previousId===previous.id ? scene.continuity.link : null;
      const join = adjacent && (scene.contentJoin ?? (reviewed ? reviewed==='same' : Boolean(sameShot)));
      if (join) groups.at(-1).indices.push(i);
      else groups.push({id:scene.id,indices:[i]});
    });
    return groups;
  }

  function timedLines(scene, caption) {
    const source = scene.recognitionSync?.text===scene.text && !scene.captionText?.trim()
      ? scene.recognitionSync.cues
      : scene.timingSource==='subtitle-sampling' && !scene.captionText?.trim() && scene.subtitleText===scene.text
        ? [{start:scene.start,end:scene.end,text:scene.text}] : null;
    if(source?.length) {
      let cursor=scene.start;
      return source.filter(c=>c.end>scene.start&&c.start<scene.end).map(c=>{
        const start=Math.max(cursor,c.start);
        cursor=Math.max(start,Math.min(c.end,scene.end));
        return {start,end:cursor,text:c.text,estimated:c.estimated===true,...(c.unitId?{unitId:c.unitId}:{}),
          ...(Number.isFinite(c.sampleStart)&&c.sampleStart===c.start&&Number.isFinite(c.sampleEnd)&&c.sampleEnd===c.end
            ?{sampleStart:c.start,sampleEnd:c.end}:{})};
      }).filter(c=>c.end>c.start);
    }
    const lines=String(caption || '').split(/\n+|(?<=[。！？；，、!?;])/u).map(s=>s.trim()).filter(Boolean);
    const total=lines.reduce((sum,line)=>sum+[...line].length,0);
    let cursor=scene.start;
    return lines.map((text,i)=>{
      const start=cursor;
      cursor=i===lines.length-1?scene.end:cursor+(scene.end-scene.start)*[...text].length/total;
      return {start,end:cursor,text,estimated:true};
    });
  }
  function frameSpans(scene,cuts,duration) {
    const start=Math.max(0,Number(scene.start));
    const end=Math.min(Number(scene.end),Number(duration));
    if(!(end>start))return [];
    const boundaries=[start,...new Set(cuts.map(Number).filter(cut=>cut>start&&cut<end))].sort((a,b)=>a-b);
    const spans=boundaries.map((from,index)=>({start:from,end:boundaries[index+1]??end}));
    // A subtitle boundary can be a frame or two away from a physical cut.
    const visible=spans.filter(span=>span.end-span.start>=.16);
    return visible.length?visible:[spans.reduce((longest,span)=>span.end-span.start>longest.end-longest.start?span:longest)];
  }

  function segmentPreviewTimes(scenes,cuts,duration) {
    const spans=scenes.flatMap(scene=>frameSpans(scene,cuts,duration));
    if(!spans.length)return [];
    const first=spans[0],last=spans.at(-1);
    const inset=span=>Math.min(.08,(span.end-span.start)/4);
    const head=first.start+inset(first),tail=last.end-inset(last);
    const midpoint=(first.start+last.end)/2;
    const middleCandidates=spans.map(span=>Math.max(span.start+inset(span),Math.min(midpoint,span.end-inset(span))));
    const middle=middleCandidates.reduce((closest,time)=>Math.abs(time-midpoint)<Math.abs(closest-midpoint)?time:closest);
    return [head,middle,tail];
  }

  function applyContinuity(scenes,notes) {
    const byId=new Map(notes.filter(note=>note.cut===undefined).map(note=>[note.id,note]));
    let changes=0,pending=0;
    const result=scenes.map((scene,index)=>{
      const previous=scenes[index-1],note=byId.get(scene.id);
      if(!previous||note?.previousId!==previous.id||scene.contentJoinSource==='manual')return scene;
      const continuation=note.shortInsert&&Math.abs(scene.start-previous.end)<=.3&&
        /(?:担心|担忧|害怕|怕|避免|防止|想知道|要注意|意味着|是因为|是为了|主要是|关键是|如果|只要|之所以|比如)[，、,：:\s]*$/u.test(previous.text)&&
        !/^(?:但是|不过|接下来|下一步|至于|另外|最后|价格|今天的价格|它除了贵)/u.test(scene.text.trim());
      if(note.link==='uncertain'){
        pending++;
        return {...scene,continuityCheck:{previousId:previous.id,status:'uncertain'}};
      }
      if(!['same','separate'].includes(note.link))return scene;
      const join=continuation||note.link==='same';
      const continuityCheck={previousId:previous.id,status:join?'same':'separate',
        ...(note.bridgeGap?{bridgeGap:true}:{}),...(continuation?{reason:'spoken-continuation'}:{})};
      if(scene.contentJoin===join)return {...scene,continuityCheck};
      changes++;
      const previousNowJoins=byId.get(previous.id)?.link==='same'&&previous.contentJoinSource!=='manual';
      const label=!join&&previousNowJoins&&previous.contentJoin!==true?previous.contentLabel:undefined;
      return {...scene,contentJoin:join,contentJoinSource:'visual',contentLabel:scene.contentLabel||label,continuityCheck};
    });
    let revised=result;
    for(const {id,cut,link} of notes.filter(note=>Number.isFinite(note.cut)).sort((a,b)=>a.cut-b.cut)){
      if(link!=='separate'||result.find(s=>s.id===id)?.contentJoinSource==='manual')continue;
      const index=revised.findIndex(scene=>scene.start+.44<cut&&cut<scene.end-.44);
      const scene=revised[index];
      if(!scene||scene.contentJoinSource==='manual')continue;
      if(scene.captionText?.trim()){pending++;continue;}
      const newId=scene.id+'-cut-'+Math.round(cut*1000);
      try{
        revised=splitGroupAt(revised,[index],Math.round(cut*1000)/1000,newId,
          s=>s.captionText?.trim()||(s.recognitionSync?.text===s.text?s.recognitionSync.caption:s.text),
          {automatic:true}).scenes;
        changes++;
      }catch(error){pending++}
    }
    return {scenes:revised,changes,pending};
  }

  function resizeGroup(scenes,indices,start,end,duration) {
    const first=indices[0],last=indices.at(-1),head=scenes[first],tail=scenes[last];
    if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end>duration||end-start<.08)
      throw Error('请输入原片范围内有效的起止时间');
    if(start===head.start&&end===tail.end)return scenes;
    if(first!==last&&(start>head.end-.08||end<tail.start+.08))
      throw Error('起止点应留在本段的首尾镜头内。需要移动整镜时，可先分段。');
    const next=scenes.map(scene=>({...scene}));
    const other=scenes.map((scene,index)=>({...scene,index})).filter(scene=>!indices.includes(scene.index));
    const previous=other.filter(scene=>Math.abs(scene.end-head.start)<=.06).sort((a,b)=>Math.abs(a.end-head.start)-Math.abs(b.end-head.start))[0];
    const following=other.filter(scene=>Math.abs(scene.start-tail.end)<=.06).sort((a,b)=>Math.abs(a.start-tail.end)-Math.abs(b.start-tail.end))[0];
    const mark=index=>{next[index].contentJoin=false;next[index].contentJoinSource='manual';};
    if(start!==head.start){
      next[first].start=start;
      next[first].needsReview=true;
      mark(first);
      if(previous){
        next[previous.index].end=start;
        next[previous.index].needsReview=true;
      }
    }
    if(end!==tail.end){
      next[last].end=end;
      next[last].needsReview=true;
      if(following){
        next[following.index].start=end;
        next[following.index].needsReview=true;
        if(following.index===last+1)mark(following.index);
      }
    }
    const affected=new Set([first,last,previous?.index,following?.index]);
    for(const i of affected){
      if(i===undefined || (next[i].start===scenes[i].start&&next[i].end===scenes[i].end))continue;
      if(next[i].end-next[i].start<.08||next.some((scene,j)=>j!==i&&scene.start<next[i].end-.001&&scene.end>next[i].start+.001))
        throw Error('调整后会与其他镜头重叠，或使相邻镜头过短，请缩小调整范围');
    }
    return next;
  }

  function splitGroupAt(scenes,indices,time,newId,captionFor,{automatic=false}={}) {
    const boundary=indices.slice(1).find(i=>Math.abs(scenes[i].start-time)<=.06);
    if(boundary!==undefined){
      return {scenes:scenes.map((scene,i)=>i===boundary?{...scene,contentJoin:false,contentJoinSource:'manual'}:scene),
        rightId:scenes[boundary].id,estimated:false};
    }
    const index=indices.find(i=>time>scenes[i].start+.08&&time<scenes[i].end-.08);
    if(index===undefined)throw Error('请将播放位置移到本段内部再分段');
    const scene=scenes[index],fraction=(time-scene.start)/(scene.end-scene.start);
    const divide=(text,portion)=>{
      const chars=[...String(text||'')];
      const split=Math.max(1,Math.min(chars.length-1,Math.round(chars.length*portion)));
      return [chars.slice(0,split).join(''),chars.slice(split).join('')];
    };
    let [leftText,rightText]=divide(scene.text,fraction);
    if(!leftText.trim()||!rightText.trim())throw Error('这个镜头的口播太短，请在相邻镜头的切点分段');
    const owned=[[],[]];
    const timed=timedLines(scene,captionFor(scene));
    for(const cue of timed){
      if(cue.end<=time)owned[0].push(cue);
      else if(cue.start>=time)owned[1].push(cue);
      else if(automatic&&!cue.estimated)owned[Number((cue.start+cue.end)/2>=time)].push(cue);
      else{
        const [left,right]=divide(cue.text,(time-cue.start)/(cue.end-cue.start));
        if(left)owned[0].push({...cue,end:time,text:left,estimated:true});
        if(right)owned[1].push({...cue,start:time,text:right,estimated:true});
      }
    }
    const significant=text=>[...text].filter(char=>/[\p{L}\p{N}]/u.test(char));
    const lines=owned.map(cues=>cues.map(cue=>cue.text).join(''));
    const boundaryLength=significant(lines[0]).length;
    if(boundaryLength&&significant(lines[1]).length&&significant(lines.join('')).join('')===significant(scene.text).join('')){
      const chars=[...scene.text];
      let count=0;
      const split=chars.findIndex(char=>/[\p{L}\p{N}]/u.test(char)&&++count>boundaryLength);
      if(split>0){
        leftText=chars.slice(0,split).join('');
        rightText=chars.slice(split).join('');
      }
    }
    const original=divide(scene.originalText||scene.text,fraction);
    const halves=[leftText,rightText].map((text,i)=>{
      const start=i?time:scene.start,end=i?scene.end:time,cues=owned[i];
      const caption=cues.map(cue=>cue.text).join('\n');
      const displayed=automatic
        ?[...cues.filter(cue=>cue.estimated),...timed.filter(cue=>!cue.estimated&&cue.start<end&&cue.end>start)]
          .sort((a,b)=>a.start-b.start):cues;
      return {...scene,id:i?newId:scene.id,start,end,text,originalText:original[i],
        needsReview:scene.needsReview||!automatic||!boundaryLength,manualScriptEdit:automatic?scene.manualScriptEdit:true,subtitleCues:undefined,
        captionText:scene.captionText?.trim()&&!automatic?caption:undefined,
        recognitionSync:displayed.length?{text,caption:caption||text,cues:displayed}:undefined,
        ...(i?{contentJoin:false,contentJoinSource:automatic?'visual':'manual',continuityCheck:undefined}:{}),
        sourceShots:(scene.sourceShots||[]).filter(shot=>shot.start<end&&shot.end>start)
          .map(shot=>({...shot,start:Math.max(start,shot.start),end:Math.min(end,shot.end)}))};
    });
    const remainder=scenes.slice(index+1);
    if(automatic&&remainder[0]?.continuityCheck?.previousId===scene.id)
      remainder[0]={...remainder[0],continuityCheck:{...remainder[0].continuityCheck,previousId:newId}};
    if(indices.includes(index+1))remainder[0]={...remainder[0],contentJoin:true,contentJoinSource:'manual'};
    return {scenes:[...scenes.slice(0,index),...halves,...remainder],rightId:newId,estimated:true};
  }
  const api={groupScenes,timedLines,frameSpans,segmentPreviewTimes,applyContinuity,resizeGroup,splitGroupAt};
  if(typeof module!=='undefined') module.exports=api;
  else root.ShotflowStoryGroups=api;
})(globalThis);
