'use strict';
// PH-specific retrieval. A suggestion describes a possible take, never a pass.
const {intent,features}=require('./adaptive-intent');
const actionBoundaries=require('./action-boundaries');
const rule='ph-10.3-plate-1';
const blocked=s=>!s||s.deferred||['creator','speaker','cta','hook'].includes(s.type);
const F=n=>Math.round(n*30);
function spokenEdges(jobs,ctx){
  const edges=new Set();
  for(const j of jobs){
    if(j.type!=='render-batch'||j.benchmarkId!==ctx.benchmark?.id||j.workspaceId!==ctx.workspaceId||
      j.status!=='completed'||j.result?.stats?.totalFrames!==F(ctx.benchmark.videoDuration||ctx.benchmark.duration))continue;
    for(const r of j.result?.repairs||[])if(!r.dispute&&r.veto?.includes('动作截断')&&Math.abs(r.start-r.at)<=.14&&
      // Reject a cut only on positive evidence about the outgoing speaker.
      /(?:正在|还在|仍在|持续|继续|尚在|正在进行|仍然在)(?:对镜|开口|正面)?(?:口播|说话|讲话|讲解|发言)|(?:说话人|主讲人|口播|讲解).{0,10}(?:被截断|被打断|未结束|突然中断)/.test(r.reason))edges.add(F(r.start));
  }
  return edges;
}
function words(cues,start,end){
  return cues.filter(c=>{
    const n=Math.min(F(c.end),end)-Math.max(F(c.start),start);
    return n>=Math.min(9,Math.ceil(.45*(F(c.end)-F(c.start))))&&!c.estimated;
  }).map(c=>c.text).join('');
}
function direct(base,text,kind,join){
  const p={...base,direction:rule,wholeAction:true};
  if(!text)return p;
  const spoken=intent({text}),f=features(text);
  const set=(kind,level,goal,extras={})=>Object.assign(p,{kind,level,goal,preferred:[],areas:f.areas,tools:f.tools,
    checks:[],color:undefined},extras);
  const colour=text.match(/三文鱼色|三文鱼颜色|橘色|橙色|黄色/)?.[0]?.replace('三文鱼颜色','三文鱼色');
  // Keep explicit instructions even when the OCR and the word clock disagree.
  if(colour){
    const checks=[...new Set([...spoken.checks,'color'])];
    return set('shade','strict',spoken.goal,{color:colour,checks});
  }
  if(/防水|防汗|喷水|喷雾|泼水/.test(text)){
    const face=/脸上|面部|脸部|脸颊|两颊/.test(text);
    const sites=face?['脸颊']:/手背/.test(text)?['手背']:/手臂|前臂|小臂/.test(text)?['手臂']:[];
    return set('drops','strict',face?'同一脸部喷水，清晰展示水珠与擦拭结果':
      '同款同一'+(sites[0]||'手背或前臂')+'色块，完整展示干燥、遇水、擦拭后的结果',
      {areas:sites,checks:face?['drops']:['waterProof']});
  }
  if(kind==='compare'||/对比|半边脸|左右脸|前后差异/.test(text))
    return set('compare','strict','同一人同一部位，完整呈现对比前后的状态与结果',{checks:spoken.checks});
  if(spoken.checks.length||/试色|色号|法令纹|滴水/.test(text))return {...p,...spoken,level:'strict'};
  if(join==='dispense'||/旋转出料|拧多少|出料|出液|转一下.{0,20}(?:刷头|出|挤)|刷头.{0,10}(?:冒出|挤出|吐出|突出)/.test(text))
    return set('twist','strict',/旋转|拧/.test(text)?'同一笔身从旋转至刷头可见出料，不能仅展示包装':'同款海绵刷头与精准均匀出料过程，必须看清出料结果');
  if(kind==='product'&&!f.tools.length&&!f.areas.length&&!/涂抹|点涂|按压|对比|刷头|手拍|拧|涂开|防蹭|显老|疲惫|卡粉|卡纹|自然|轻薄|质地|推开|肤感/.test(text))
    return set('product','free','同款产品或包装清晰稳定地展示，适合独立的推荐、过渡或外观镜头');
  if(/质地|乳霜|延展性/.test(text)&&!/点涂|按压|叠加底妆/.test(text))
    return set('texture','benefit','同款料体清晰延展、推匀或贴肤的完整过程，需看清质地和收尾',{paths:['texture','blend']});
  if(/叠加底妆|迭加底妆/.test(text))return set('apply','benefit','同一人完整拍上底妆，清楚展示叠加后的眼下效果',{paths:['blend','apply']});
  if(/移位|脱妆|持妆实验|持妆测试|高温出汗|不蹭妆/.test(text)&&!/涂抹|按压|拍开/.test(text))
    return set('apply','strict','同款持妆测试，清楚展示试验过程和擦拭或出汗后仍然持妆的结果。前镜是喷水测试时，须衔接同一部位、同一色块，禁止换人或只展示普通上妆。',{wearTest:true});
  if(kind==='demo'&&/粉底液.{0,12}显老/.test(text)&&/遮黑眼圈/.test(text))
    return set('apply','benefit','同人眼下完整点涂、拍开、展示遮瑕结果，不能只给妆后定格',{areas:['眼下'],paths:['apply','blend']});
  if(/(?:遮不住|遮不了|不处理|显老|疲惫|青乌|发青|青黑色的底色|暗沉|显脏)/.test(text)&&!/中和掉|遮住了/.test(text))
    return set('pain','benefit','同一人清楚展示面部疲态、眼下暗沉或未遮住的黑眼圈，不得用完妆冒充痛点');
  if(/卡纹|卡粉|厚重|发灰/.test(text)&&!/不卡|不厚重|没有粉感|不怕卡/.test(text))
    return set('pain','benefit','清晰可见口播所指的卡粉、厚重或发灰等问题，不得用自然完妆代替');
  if(/遮(?:住|盖|掉)?黑眼圈|黑眼圈.{0,15}(?:中和|遮)|中和.{0,10}黑眼圈/.test(text))
    return set('apply','benefit','同人眼下完整点涂遮盖并展示效果，或同人眼下清晰对比，需体现黑眼圈改善',{areas:['眼下'],paths:['apply','blend','compare']});
  if(/叠加底妆|拍开|上妆|点涂|推开|晕开|涂抹/.test(text))
    return set('apply','benefit','按口播指定手法完整展示上妆及效果，未指定时允许更换手法',{paths:['apply','blend']});
  if(/服帖|无粉感|没有粉感|看不出粉感|不卡|自然|高质感|轻薄|融合|通透|丝滑|水润/.test(text)){
    const close=/凑近|皮肤|妆容|底妆|眼下|无粉感|没有粉感/.test(text);
    return set('result','benefit',close?'同一人物清楚呈现自然细腻的服帖妆效，可用完整上妆带出结果或皮肤近景':
      '完整质地延展、自然贴肤近景或服帖妆效，需直接证明口播卖点',{paths:close?['apply','blend','result']:['texture','blend','result']});
  }
  if(/成膜|秒之[后内]|牢牢扒|高温|脱妆/.test(text))
    return set('apply','strict','按口播展示同款遮瑕的成膜或持妆实验及结果，普通妆效不能代替成膜或高温证据');
  return p;
}
// Propose only independent changes of claim at a measured cut. Preserve the
// original whole window as a competitor. Never split a comparison, the middle
// of a gesture, a manual group, a water test or a speaker.
function independentRanges(story,units,locks,index,track){
  const edges=new Set();
  for(let i=1;i<story.length;i++){
    const a=story[i-1],b=story[i],at=b.start;
    if(!b.join||a.end!==at||blocked(a)||blocked(b)||a.type==='compare'||b.type==='compare'||
       !['product','pain'].includes(a.type)&&!['product','pain'].includes(b.type))continue;
    if(units.some(u=>(u.manual||u.lock||u.scene?.manualScriptEdit)&&u.start<=at&&at<=u.end)||
       locks.some(l=>F(l.start)<at&&F(l.end)>at))continue;
    const left=words(track(a.start,at),a.start,at),right=words(track(at,b.end),at,b.end);
    if(!left||!right||/对比|防水|喷水|擦拭|持妆|左右脸|半边脸|前后|同一动作/.test(left+right))continue;
    const newProduct=a.type==='pain'&&/显老|显脏|暗沉|黑眼圈|疲惫/.test(left)&&
      /就选|推荐|用的这|同款|这款|遮瑕液|三文鱼色/.test(right);
    const nextStep=(b.type==='product'||a.type==='product')&&a.type!==b.type&&
      /^(而且|然后|接下来|再看|看这个|就这样|因为|这才是|它是|它的)/.test(right)&&
      /色号|三文鱼|质地|乳霜|刷头|转一下|出液|出料|试色/.test(right)&&
      !/点涂|涂抹|推开|拍开|涂开|晕开|旋转|拧动/.test(left);
    if(newProduct||nextStep)edges.add(at);
  }
  if(!edges.size)return [];
  const revised=story.map(s=>edges.has(s.start)?{...s,join:false}:s);
  return [...require('./story-windows').ranges(revised,units,locks,index)]
    .filter(w=>edges.has(w.start)||edges.has(w.end));
}
// An authored colour cue can straddle the product -> application cut by a
// few frames. Keep the entire authored group and bind both sides together:
// the original cannot peek through between the swatch and the face.
function swatchPairs(story,units,locks,track){
  const pairs=[];
  for(let i=1;i<story.length;i++){
    const left=story[i-1],right=story[i],next=story[i+1];
    if(left.type!=='product'||right.type!=='demo'||blocked(left)||blocked(right)||
       left.end!==right.start||next?.join&&!next.independentTake)continue;
    const start=units.findLast(u=>u.manual&&!u.scene.contentJoin&&u.start>=left.start+15&&u.start<left.end)?.start;
    if(start===undefined)continue;
    const portion=units.filter(u=>u.end>start&&u.start<right.end);
    const head=portion.filter((u,j)=>!j||u.start<left.end);
    const edge=head.at(-1)?.end;
    if(head.length<2||head.length===portion.length||head.some((u,j)=>j&&(!u.manual||!u.scene.contentJoin))||
       edge<left.end||edge-left.end>7||edge-start<24||right.end-edge<60||
       portion.some(u=>u.lock||u.scene.captionText?.trim()||u.shot.stage==='cta'||
         u.scene.manualScriptEdit&&(!head.includes(u)||!/^的?$|^海绵头$/.test(u.shot.text)))||
       locks.some(l=>F(l.start)<right.end&&start<F(l.end))||
       units.some((u,j)=>u.manual&&u.scene.contentJoin&&j&&[edge,right.end].some(t=>units[j-1].start<t&&t<u.end)))continue;
    const a=words(track(start,edge),start,edge),b=words(track(edge,right.end),edge,right.end);
    if(!/三文鱼色|橘色|橙色/.test(a)||!/贴肤|融合|自然|推开/.test(b)||
       /左右|对比|另一侧|半边|另一边|防水|刷头|按压/.test(a+b))continue;
    const pairKey=start+'-'+edge+'-'+right.end;
    const first=direct(head.at(-1).p,a,'product'),second=direct(portion.at(-1).p,b,'demo');
    if(!first.color||!first.checks.includes('color')||second.checks.length||second.color)continue;
    // A manual phrase ending "的海绵头" may spill into the colour cue.
    // Require the applicator to be visible and the preceding softness
    // demonstration to be retained. Do not move the authored boundary.
    const carry=head.some(u=>u.scene.manualScriptEdit);
    if(carry){
      const preceding=words(track(left.start,start),left.start,start);
      if(!/柔软|亲肤/.test(preceding)||!/海绵头/.test(preceding)||!head.some(u=>u.shot.text==='海绵头'))continue;
      first.goal+='。必须可见同款海绵头接触皮肤并展示试色。';
      first.applicator=true;
    }
    first.productOnly=true;
    pairs.push({start,end:edge,body:head,product:true,action:start,variant:'full',storyIds:[left.id],intent:first,pairNext:pairKey},
      {start:edge,end:right.end,body:portion.slice(head.length),product:false,action:start,variant:'full',storyIds:[right.id],intent:second,pairPrev:pairKey});
  }
  return pairs;
}
function alternatives(rows,ctx,units,locks,track){
  const result=[],seen=new Set(),story=ctx.story;
  // If an independent safe window already exists, never introduce an
  // orphan half of an alternative across that same boundary.
  const occupied=new Set(rows.map(w=>w.start+'-'+w.end));
  const pairs=swatchPairs(story,units,locks,track);
  const conflicts=new Set(pairs.filter(w=>occupied.has(w.start+'-'+w.end)).map(w=>w.pairNext||w.pairPrev));
  const candidates=[...rows,...pairs.filter(w=>!conflicts.has(w.pairNext||w.pairPrev))];
  // Only combine adjoining physical shots with an explicit semantic connection.
  // A short continuation (e.g. the wipe reveal) may not be a standalone window.
  for(const w of rows){
    if(w.variant!=='full')continue;
    const j=story.findIndex(s=>s.start===w.end);
    const s=story[j],left=story[j-1];
    if(blocked(s)||blocked(left)||s.end-w.start>360||s.type==='compare'||left.type==='compare')continue;
    const a=words(track(w.start,w.end),w.start,w.end),b=words(track(s.start,s.end),s.start,s.end);
    if(!a||!b||/对比|色号|橘色|橙色|三文鱼色/.test(a+b))continue;
    const dispense=/旋转|拧|笔身|海绵刷头/.test(a)&&/出料|出液/.test(b);
    const water=/防水|防汗|喷水/.test(a)&&/防水|防汗|擦|防蹭|碰水|夏天去用也很安心|移位|脱妆/.test(b)&&
      !/另|换|点涂|粉底|色号/.test(b);
    const natural=/贴肤|自然|服帖|轻薄|推开/.test(a)&&/无粉感|自然|没有粉感|服帖/.test(b)&&s.type==='result';
    if(!dispense&&!water&&!natural)continue;
    if(water&&s.type!=='result'&&!/擦|防水|防汗|防蹭|碰水/.test(b))continue;
    const body=units.filter(u=>u.start<s.end&&u.end>w.start);
    if(!body.length||body.some(u=>u.lock||u.manual||u.shot.stage==='cta')||
       locks.some(l=>F(l.start)<s.end&&w.start<F(l.end))||story[j+1]?.join||
       !track(w.start,s.end).length)continue;
    candidates.push({...w,end:s.end,body,variant:'continuous',storyIds:[...w.storyIds,s.id],
      combine:dispense?'dispense':water?'water':'finish',intent:{...w.intent,productOnly:false}});
  }
  for(const w of candidates){
    const {start,end,body}=w;
    if(seen.has(start+'-'+end)||ctx.phSpokenEdges?.has(start))continue;
    const source=story.filter(x=>x.start<end&&x.end>start);
    if(source.some(blocked))continue;
    // A linked swatch pair is checked as a unit on the assembled row.
    if(!w.pairNext&&!w.pairPrev&&actionBoundaries.conflict(source,[w]))continue;
    const authored=!w.pairNext&&body.some(u=>u.scene?.manualScriptEdit||u.scene?.captionText?.trim());
    const type=source.some(x=>x.type==='compare')?'compare':source[0]?.type;
    const text=words(track(start,end),start,end);
    const p=authored||w.pairNext?{...w.intent,direction:rule}:direct(w.intent,text,type,w.combine);
    if(!authored&&w.intent.color&&!p.color){
      const explicit=body.some(u=>u.shot?.text?.includes(w.intent.color));
      if(explicit)continue;
    }
    if(!authored&&text){
      const before=story.find(x=>x.end===start),after=story.find(x=>x.start===end);
      // The benchmark can show a continuous one-eye demonstration even
      // when the voice never asks for a separate split-screen insert.
      if(source.length===1&&type==='compare'&&p.kind==='compare'&&!source[0].join&&!after?.join&&
         !p.tools?.length&&!p.color&&!p.checks?.length&&/黑眼圈|眼下暗沉/.test(text)&&/中和|遮住|遮盖/.test(text)&&
         !/对比|一边|半边|前后|左右|分屏|同框|另一侧/.test(text)){
        p.inlineProof=true;p.areas=['眼下'];
        p.goal='同一人同一眼下完整呈现中和黑眼圈的过程和自然妆效。可用同镜头另一侧未遮眼下作参照，必须真实可见遮盖前后的差异，不能换人、只展示结果或截断操作。';
      }
      if(source.length===1&&source[0].independentTake&&type==='compare'&&p.kind==='compare'&&
         !after?.join&&!p.tools?.length&&!p.color&&!p.checks?.length&&/眼下|黑眼圈/.test(text)&&
         /对比/.test(text)&&!/左右|两边|半边|两侧|同框|分屏/.test(text)){
        p.inlineProof=true;p.areas=['眼下'];
        p.goal='独立拍摄的同人眼下对比，必须看清同一部位遮盖前、完整操作、收手后的真实差异。口播未指定分屏，允许同镜头内的时间先后对照。';
      }
      p.context=[before?.type,type,after?.type];
      p.boundary=(before?.type==='speaker'||before?.type==='creator')?'checkSpeech':'normal';
    }
    // Explicit physical instructions and human grouping are independent of the description.
    if(p.tools?.length||p.color||p.checks?.length||/点涂|旋转|拍开/.test(text))p.level='strict';
    result.push({...w,intent:p,captionScript:authored?null:text});seen.add(start+'-'+end);
  }
  return result;
}
function score(p,text){
  let n=0;
  if(p.wearTest&&/擦拭|揉搓|擦过|蹭擦|纸巾/.test(text))n+=32;
  if(p.kind==='pain'){
    if(/暗沉|眼下|眼圈|眼袋|疲惫|泪沟|倦容|素颜/.test(text))n+=19;
    if(/卡纹|卡粉|厚重/.test(p.goal)&&/卡粉|卡纹|厚重/.test(text))n+=30;
  }
  if(p.kind==='result'&&/自然|细腻|妆面|贴肤|妆效|展示效果/.test(text))n+=20;
  if(p.kind==='twist'&&/出料|旋出|涌出|挤出/.test(text))n+=26;
  if(p.kind==='product'&&/特写|完整包装|开盖/.test(text))n+=9;
  if(/出镜|正面|面向镜头/.test(text)&&p.boundary==='checkSpeech')n-=30;
  return n;
}
// A long demonstration can contain a complete short detail or a static pack shot.
// Ask for fresh visual anchors instead of trimming to the requested duration.
function detail(g,c){
  const p=g.intent;
  if(!p?.direction||g.length<30||c.asset.micro||c.asset.creatorAudio||c.localOverlay)return;
  const text=(c.asset.segments||[]).map(s=>[s.description,s.action,s.visibleProduct].join(' ')).join(' ');
  if(!/刷头|海绵头|笔头|管身|笔身|外包装|开盖|开盒/.test(text))return;
  if(p.kind==='twist'||p.kind==='product'&&p.level==='free'&&g.length<60)
    return {rule,frames:g.length,goal:p.goal,kind:p.kind};
}
module.exports={swatchPairs,independentRanges,rule,spokenEdges,words,direct,alternatives,score,detail};
