'use strict';
const {transition}=require('./adaptive-intent');
const actionBoundaries=require('./action-boundaries');
const frame=t=>Math.round(t*30);
const uniq=xs=>[...new Set(xs)];
const explicitCompare=/对比|左右脸|半边脸|同一侧前后|从这样.{0,9}变成这样/;
const rigid=new Set(['soft','fold','drops','shade','twist','mix','compare']);
const protectedType=s=>s.deferred||['speaker','creator','cta','hook'].includes(s.type);
const meaningful=u=>!transition(u.shot.text);
const weight=u=>100*Number(!!u.p.color)+20*u.p.checks.length+
  8*Number(!!(u.p.areas.length||u.p.tools.length))+5*Number(u.p.level==='strict')+Number(u.p.level==='benefit');
function describe(body,list,product){
  const speech=body.filter(meaningful);
  if(!speech.length)return;
  const strongest=speech.slice().sort((a,b)=>weight(b)-weight(a))[0].p;
  const p={...strongest,checks:uniq(speech.flatMap(u=>u.p.checks)),
    areas:uniq(speech.flatMap(u=>u.p.areas)),tools:uniq(speech.flatMap(u=>u.p.tools)),wholeAction:true};
  if(speech.some(u=>u.p.color&&u.p.color!==p.color))return;
  const spoken=speech.map(u=>u.shot.text).join(' ');
  if(!p.checks.length&&!p.color&&!p.tools.length&&!explicitCompare.test(spoken)){
    if(list.every(x=>x.type==='result'))Object.assign(p,{kind:'result',level:'benefit',goal:'展示真实完妆效果和皮肤质感'});
    else if(/断崖式显老|疲惫|显老显脏/.test(spoken))Object.assign(p,{kind:'pain',level:'benefit',goal:'同一人展示眼周暗沉、黑眼圈或疲态，清晰自然'});
    else if(/用我手上这款|就用我|这款.{1,7}遮瑕液|四效合一|口红可以不买|瞒着老公也要买/.test(spoken)&&!/点涂|拍开|上妆/.test(spoken)){
      Object.assign(p,{kind:'product',level:'free',goal:'完整清晰展示口播同款遮瑕液产品',areas:[]});
    }else if(list.every(x=>x.type==='demo')&&/遮瑕|遮黑眼圈/.test(spoken)&&!rigid.has(p.kind)){
      Object.assign(p,{kind:'apply',level:'benefit',goal:'同一人物完整展示遮瑕液上妆，动作清晰，眼下遮瑕效果自然'});
    }else if(/质地|好推开|推匀/.test(spoken)&&/不卡纹|不卡粉|服帖/.test(spoken)){
      Object.assign(p,{kind:'blend',level:'benefit',goal:'完整展示遮瑕推匀过程与服帖、自然的结果，允许更换手法'});
    }
  }
  if(p.kind==='drops'&&/防水|防汗/.test(spoken)){
    const area=/手背/.test(spoken)?'手背':/手臂|前臂|小臂/.test(spoken)?'手臂':
      /脸部|面部|脸颊|两颊|脸上/.test(spoken)?'脸颊':null;
    if(area!=='脸颊'&&(!p.areas.length||p.areas.every(x=>x==='手背'||x==='手臂')||area)){
      p.areas=area?[area]:[];
      p.checks=[...p.checks.filter(k=>!['handDrops','drops'].includes(k)),'waterProof'];
      p.goal='同款遮瑕在同一'+(area||'手背或前臂')+'，干色块、遇水、擦拭后结果完整连续';
      p.level='strict';
    }
  }
  // The contrast can be visible without the narrator saying "对比".
  if(explicitCompare.test(spoken)||list.some(s=>s.type==='compare')&&!p.color&&!p.checks.length){
    p.kind='compare';p.level='strict';p.goal='同人同部位清晰前后或左右对比，完整呈现动作和结果';
  }
  if(product&&p.level==='free'){p.kind='product';p.goal='清晰展示同款实物、包装或试色，不能出现人物口播'}
  return p;
}
function ranges(story,units,locks,index,dialogue=[]){
  const rows=new Map(),blocks=[];
  // Offer the outgoing side for repair only. The incoming side cannot
  // stand alone next to a tiny original flash. Unmoved cuts still fail guard.
  const {productTail}=require('./caption-boundaries');
  const tails=new Set(story.filter((s,i)=>productTail(dialogue,story[i-1],s,story[i+1])).map(s=>s.start));
  const edges=uniq(story.flatMap(s=>[s.start,s.end]));
  const inside=x=>edges.every(y=>x===y||Math.abs(x-y)>=15);
  const manualCuts=units.filter(u=>u.manual&&!u.scene.contentJoin).map(u=>u.start);
  const joined=units.flatMap((u,i)=>i&&u.manual&&u.scene.contentJoin?[{start:units[i-1].start,end:u.end}]:[]);
  const inJoin=t=>joined.some(j=>j.start<t&&t<j.end);
  const protectedIntervals=[...units.filter(u=>u.lock),...locks.map(x=>({start:frame(x.start),end:frame(x.end)}))];
  const lockedShot=s=>protectedIntervals.some(lock=>Math.min(lock.end,s.end)-Math.max(lock.start,s.start)>7);
  for(const s of story){
    const prev=blocks.at(-1);
    const last=prev?.list.at(-1);
    const compound=last&&(s.type==='compare'||s.type==='result')&&last.type==='demo'&&
      /对比|看这|一下子|涂开|遮住了/.test(s.script);
    // A manual link ending a handful of frames into the next shot does not
    // join that entire shot to the preceding locked speaker.
    const crossesJoin=joined.some(j=>s.start-j.start>7&&j.end-s.start>7);
    // A model's "join" sometimes spans a whole paragraph. A distinct speaker,
    // a product-only cutaway, and a fresh locked pain point are not one take.
    // Never apply these exceptions to a human join or either half of a comparison.
    const recommendation=last?.type==='product'&&s.type==='product'&&!lockedShot(last)&&lockedShot(s)&&
      units.some(u=>!u.lock&&u.start>=last.start&&u.end===s.start&&u.p.kind==='product'&&
        !u.p.color&&!u.p.checks.length&&/试一下|试试|推荐|用我手上这款/.test(u.shot.text));
    const separate=last&&last.type!=='compare'&&s.type!=='compare'&&(
      recommendation||
      !!protectedType(last)!==!!protectedType(s)||
      last.type==='product'&&s.type==='demo'||
      last.type==='pain'&&s.type==='pain'&&lockedShot(last)!==lockedShot(s));
    const newTake=last?.type==='demo'&&s.type==='compare'&&s.independentTake===true;
    if(prev&&(crossesJoin||!manualCuts.includes(s.start)&&!separate&&!newTake&&(s.join||compound))){
      prev.end=s.end;prev.list.push(s);
    }else blocks.push({start:s.start,end:s.end,list:[s]});
  }
  for(const b of blocks){
    if(!b.start||b.list.some(protectedType))continue;
    const product=b.list.every(x=>x.type==='product');
    const compare=b.list.some(x=>x.type==='compare');
    let {start,end}=b;
    // A time-coded lock is absolute. If it only spills over a physical cut,
    // retain a real handle on that side, never a 1–7 frame flash of the original.
    for(const lock of protectedIntervals){
      if(lock.end<=start||lock.start>=end)continue;
      if(!compare&&lock.start<=start&&lock.end-start<=7)start+=15;
      else if(!compare&&lock.end>=end&&end-lock.start<=7)end-=15;
      else {end=start;break}
    }
    for(const j of joined){
      if(start>j.start&&start<j.end&&j.end-start<=7)start+=15;
      if(end>j.start&&end<j.end&&end-j.start<=7)end-=15;
    }
    if(end<=start)continue;
    const breaks=manualCuts.filter(t=>t>start&&t<end);
    if(compare&&breaks.length)continue;
    function add(left,right,variant){
      // A guard next to a lock may itself land just inside a manual group.
      // Never trim that group merely to admit an otherwise useful candidate.
      if(right-left<(product?24:60)||!inside(left)||(!inside(right)&&!tails.has(right))||inJoin(left)||inJoin(right))return;
      const body=units.filter(u=>Math.min(u.end,right)-Math.max(u.start,left)>3);
      if(!body.length||body.some(u=>u.lock||u.shot.stage==='cta'||/断货|赶紧冲|还[有剩]货|点击下方|下单|直播间|抢购/.test(u.shot.text)))return;
      const list=b.list.filter(s=>s.start<right&&s.end>left),p=describe(body,list,product);
      // Spoken product claims cannot override the visible action on either side.
      if(!p||actionBoundaries.conflict(list,[{start:left,end:right}]))return;
      p.productOnly=right-left<60;
      const row={start:left,end:right,body,product,action:b.start,variant,storyIds:list.map(s=>s.id),intent:p};
      rows.set(left+':'+right,row);
      return row;
    }
    const pieces=[start,...breaks,end];
    for(let i=1;i<pieces.length;i++){
      const lo=pieces[i-1],hi=pieces[i];
      const full=add(lo,hi,'full');
      if(!full||compare||full.body.some(u=>explicitCompare.test(u.shot.text)))continue;
      const p=full.intent;
      // One fallback cut can reserve a few more original frames next to a lock.
      // It still has to contain the complete action, confirmed on the actual frames.
      if((product||p.kind==='product')&&lo!==b.start&&!inJoin(lo)&&!inJoin(hi)){
        const lengths=index.filter(r=>r.tags.includes(p.kind)&&r.end-r.min<hi-lo&&r.end-r.min>=hi-lo-12)
          .map(r=>r.end-r.min);
        const n=Math.max(...lengths);
        if(n>0&&!inJoin(hi-n))add(hi-n,hi,'split');
      }
      // A linked product presentation may finish with a new, independently
      // narrated benefit. Keep the preceding color test or device demo whole.
      if(product&&p.checks.length&&b.list.length>1){
        for(const edge of b.list.slice(1).map(s=>s.start)){
          const next=full.body.find(u=>Math.abs(u.start-edge)<=7&&!u.manual&&
            u.p.level==='benefit'&&!u.p.checks.length&&!rigid.has(u.p.kind));
          if(!next||edge<=lo||edge>=hi||inJoin(next.start))continue;
          const start=next.start===edge?edge:edge+15;
          if(hi-start>=60&&!inJoin(start))add(start,hi,'split');
          break;
        }
      }
      if(hi-lo<120||p.level==='strict'||rigid.has(p.kind)||p.checks.length||p.color||b.list.length>1&&!product)continue;
      // Only independent clauses inside a flexible benefit may move. A split
      // retains its parent's action id and can never manufacture diversity.
      const cuts=full.body.slice(1).filter(u=>!inJoin(u.start)&&!u.manual&&meaningful(u)&&inside(u.start)&&
        u.start-lo>=(product?36:60)&&hi-u.start>=(product?36:60));
      const center=(lo+hi)/2;
      const mid=cuts.sort((a,b)=>Math.abs(a.start-center)-Math.abs(b.start-center))[0]?.start;
      if(mid){
        const left=add(lo,mid,'split'),right=add(mid,hi,'split');
        // Repeating a benefit across two clauses is not a cut point in a
        // continuous human gesture. A texture insert followed by a separate
        // application, or a product-only shot, can stand on its own.
        const insert=p.kind==='product'||product||left?.intent.kind==='texture'&&right?.intent.kind==='blend';
        if(!insert){
          rows.delete(lo+':'+mid);rows.delete(mid+':'+hi);
        }else if(p.kind==='product'){
          for(const half of [left,right])if(half&&!half.intent.checks.length&&!half.intent.tools.length&&!half.intent.areas.length){
            Object.assign(half.intent,{kind:'product',level:'free',goal:p.goal});
          }
        }
      }
    }
  }
  // A single uninterrupted take can span two matching, independent
  // demonstration-result shots. Keep both original alternatives and never
  // cross a human cut, a lock, or a distinct claim such as waterproofing.
  const results=[...rows.values()].filter(r=>r.variant==='full'&&r.intent.kind==='result'&&
    !r.intent.checks.length&&!r.intent.color&&!r.intent.tools.length&&r.intent.level!=='strict'&&
    !r.body.some(u=>/对比|防水|防汗|色号|试色|左右脸/.test(u.shot.text))&&
    story.some(s=>s.type==='result'&&s.start===r.start&&s.end===r.end));
  for(const left of results){
    const right=results.find(r=>r.start===left.end);
    if(!right||right.end-left.start>360||manualCuts.includes(left.end)||inJoin(left.end))continue;
    const body=[...new Set([...left.body,...right.body])];
    if(body.some(u=>u.lock)||protectedIntervals.some(p=>p.start<right.end&&p.end>left.start))continue;
    const intent=describe(body,story.filter(s=>left.start<s.end&&s.start<right.end),false);
    if(!intent||intent.kind!=='result'||intent.checks.length||intent.areas.length>1)continue;
    intent.goal='同一个人连续展示妆面服帖和整体效果，须有清楚收尾，禁止中途切人或口播';
    rows.set(left.start+':'+right.end,{start:left.start,end:right.end,body,product:false,action:left.action,
      variant:'continuous',storyIds:uniq([...left.storyIds,...right.storyIds]),intent});
  }
  return rows.values();
}
// The same source rows drive the editor, estimates and actual assembly.
// Opening and CTA describe a position or purpose, not an automatic lock.
function frameworkRanges(ctx,units){
  const result=[];
  for(const r of ctx.allowedRanges||[]){
    if(r.locked||r.pending||r.kind==='creator'||r.kind==='music')continue;
    const {start,end}=r;
    const body=units.filter(u=>Math.min(u.end,end)-Math.max(u.start,start)>3);
    const list=ctx.story.filter(s=>s.start<end&&s.end>start);
    if(!body.length||body.some(u=>u.lock)||!list.length||list.some(s=>s.deferred))continue;
    const product=r.kind==='product'||['hook','cta'].includes(r.kind)&&
      /手持|包装|产品特写|实物|笔身|产品展示/.test(r.brief);
    const p=describe(body,list,product);
    if(!p||actionBoundaries.conflict(list,[r]))continue;
    if(product&&!p.color&&!p.checks.length&&!p.tools.length&&
      !/涂抹|看.*对比|晕开|推匀|点涂|拍开/.test(body.map(u=>u.shot.text).join(''))){
      Object.assign(p,{kind:'product',level:'free',goal:'完整展示同款产品实物、包装或外观'});
    }
    p.productOnly=end-start<60;
    result.push({start,end,body,product,action:start,variant:'full',storyIds:list.map(s=>s.id),intent:p});
  }
  return result;
}
module.exports={ranges,frameworkRanges};
