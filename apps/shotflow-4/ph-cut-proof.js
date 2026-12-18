'use strict';
// A caption cue is sometimes mistaken for a transition, or a source-only
// person is counted in the edit. Recheck only a specific, falsifiable claim.
// No rule below can itself approve a film or adjust a model score.
function dispute(data,g,meta){
  if(data.uncertain||data.correction||data.veto?.length>1)return;
  const at=Number.isInteger(data.issueFrame)?data.issueFrame:Number.isFinite(data.at)?Math.round(data.at*30):null;
  if(at==null||at<g.start||at>=g.end)return;
  // Estimated speech can lead the subtitle by a few frames on BOTH timelines.
  // A veto anchored in retained footage is still a veto unless the reviewer
  // verifies each actual frame through the transition against the original.
  if(data.veto?.[0]==='字幕冲突'&&data.origin==='splice'&&
     /换句|新句|下一句/.test(data.reason)&&/残留|延迟/.test(data.reason)&&
     !/(?:叠字|两句同屏|双字幕|字体突变|新增残字)/.test(data.reason)&&
     !g.edits.some(x=>x.start<=at&&at<x.end)){
    const edge=meta.captionSwitchPairs?.find(([a,b])=>Math.min(Math.abs(a-at),Math.abs(b-at))<=3&&
      g.edits.some(x=>x.start===b||x.end===b)&&data.edgeChecks?.some(e=>e.ok===true&&e.frames?.[0]===a&&e.frames[1]===b));
    if(edge&&meta.frameNumbers?.includes(at)){
      const lo=Math.min(at,edge[0]),hi=Math.max(at,edge[1]);
      const indices=Array.from({length:hi-lo+1},(_,i)=>lo+i);
      if(lo>=g.start&&hi<g.end&&indices.slice(1,-1).every(n=>!g.edits.some(x=>x.start<=n&&n<x.end)))
        return {kind:'caption',at,indices};
    }
  }
  const edit=g.edits.find(x=>x.start-1<=at&&at<=x.end);
  if(!edit)return;
  const why=String(data.reason||'');
  const caption=data.veto[0]==='字幕冲突'||(!data.veto.length&&/同句.{0,6}(?:样式|字色|描边)/.test(why));
  const edge=meta.captionSwitchPairs?.find(pair=>pair.includes(at));
  const style=meta.captionSamples?.find(s=>s.start*30<=at&&at<s.end*30);
  const cut=caption&&edge&&/换句|过渡帧|跳切|立刻换|直接切换/.test(why);
  const colour=caption&&style&&/高亮|描边|白字|字色|样式|粉色/.test(why);
  const motion=data.veto[0]==='动作截断'&&/动作(?:完整|连贯|流畅)|展示完成|自然衔接/.test(why)&&
    !/(?:被|明显|遭到|强行|提前)(?:截断|切断|打断)|(?:未|还没|尚未)(?:完成|收手|结束)|缺少(?:起手|过程|收尾)/.test(why);
  if(!cut&&!colour&&!motion)return;
  const check=new Set([at]);
  if(cut)for(const t of edge)check.add(t);
  if(colour){
    for(const t of style.frames)check.add(t);
    // A claim about the following cue must be tested on both sides.
    for(const t of [Math.round(style.end*30)-1,Math.round(style.end*30)])check.add(t);
  }
  if(motion)for(const t of [edit.start-1,edit.start,Math.floor((edit.start+edit.end)/2),edit.end-1,edit.end])check.add(t);
  const indices=[...check].filter(t=>t>=g.start&&t<g.end).sort((a,b)=>a-b);
  if(indices.length<2)return;
  return {kind:motion?'action':'caption',at,indices};
}

function proofValid(proof,check){
  const rows=proof.observations;
  if(!Array.isArray(rows)||rows.length!==check.indices.length)return false;
  return rows.every((p,i)=>p?.frame===check.indices[i]&&typeof p.original==='string'&&p.original.trim()&&
    typeof p.edited==='string'&&p.edited.trim()&&p.consistent===true&&
    (check.kind!=='caption'||(typeof p.originalText==='string'&&typeof p.editedText==='string'&&
        p.editedText.trim()&&p.editedText.replace(/\s/g,'')===p.originalText.replace(/\s/g,''))));
}

async function verify({data,g,meta,read,ask,stage,prompt,material,grade,validate,cacheOnly}){
  const check=dispute(data,g,meta);
  if(!check)return data;
  const [orig,cut]=await read(check.indices);
  const pairs=check.indices.flatMap((n,i)=>[{reference:'原片对照',frame:n},orig[i],{frame:n,comparison:'同帧成片'},cut[i]]);
  const focus=check.kind==='caption'?
    '逐对抄录原片和成片可见口播字幕，另比较位置、颜色与描边。两帧之间若原片也是直接换句，不要求人为添加过渡帧。替换导致的残字、误切、样式突变仍否决。':
    '逐帧说明入点、动作过程、展示结果与出点，按实际成片人物轨迹判断。动作切断、前后人物错接仍否决，禁止用原片素材补齐成片中缺失的动作。';
  const rule=prompt+' 这是独立证据复核。末尾 pairedProof 是额外的逐帧对照附录，每组先原片后成片，不是播放顺序。'+focus+
    '仍需按原标准独立评估全部成片。除规定字段外，另给 observations 数组，按 pairedProof 的帧号顺序逐项返回 {"frame":整数,"original":"原片画面依据","edited":"成片画面依据","originalText":"原片口播字幕","editedText":"成片口播字幕","consistent":true}。无字写无字。consistent 表示该帧未新增上述问题。无法确认请填 uncertain=true。';
  const next=await ask(stage,rule,[...material,{pairedProof:check.indices},...pairs],validate,cacheOnly);
  const valid=proofValid(next,check);
  const correction={...check,reason:data.reason,score:grade(data).score,veto:data.veto,secondScore:grade(next).score,
    proofFrames:check.indices,observations:next.observations,valid};
  if(grade(next).passed&&!valid)return {...data,correction};
  return {...next,correction};
}
module.exports={dispute,proofValid,verify};
