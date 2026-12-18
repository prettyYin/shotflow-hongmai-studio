'use strict';
// An ASR cue may overhang a real shot by a few frames. Authorize one
// evidence-based review only, never a verdict based on timestamps alone.
function disputed(row,ctx,start,end){
  if(!['all','local-ph'].includes(ctx.materialScope)||row.uncertain||row.dispute||row.correction||
    row.veto?.length!==1||row.veto[0]!=='对比失真'||!Number.isFinite(row.at)||
    !/口播|旁白|字幕|原句/.test(row.reason)||!/切点|切换|跳切/.test(row.reason))return false;
  const b=ctx.benchmark,at=Math.round(row.at*30);
  if(![start-1,start,end-1,end].includes(at)||!Array.isArray(b?.cutTimes)||!Array.isArray(b.segments))return false;
  const cuts=b.cutTimes.map(x=>Math.round(x*30));
  if(!cuts.includes(start)||!cuts.includes(end)||cuts.some(n=>n>start&&n<end))return false;
  return [start,end].every(n=>b.segments.some(s=>s.start*30<n&&s.end*30>n&&s.end*30-n<=4));
}
async function verify({ctx,data,g,ask,stage,prompt,material,grade,validate,cacheOnly,read}){
  const e=g.edits.find(x=>x.compareProof&&disputed(data,ctx,x.start,x.end));
  if(!e||!ctx.benchmark?.path)return data;
  const indices=[e.start-1,e.start,e.end-1,e.end];
  if(!indices.every(n=>n>=g.start&&n<g.end))return data;
  const [source,output]=await read(indices);
  const pairs=indices.flatMap((n,i)=>[{reference:'原片同帧',frame:n},source[i],{frame:n,view:'成片同帧'},output[i]]);
  const rule=prompt+' 以下为独立对照复审。末尾 pairedEdges 是四组原片和成片同帧对照，不能当作额外播放镜头。逐帧抄录可见口播字幕，不得用估算的语音端点代替画面。只有实际成片中对比已在出点前由同人同部位完整展示，且切换确属另一句独立内容，才可认为没有对比失真。首尾动作、人物、字幕仍需连贯，原片也切镜不能作为豁免。复审整个区间，另给 edges 数组，按 pairedEdges 顺序逐项返回 {"frame":帧号,"sourceText":"原片口播字幕","outputText":"成片口播字幕"}，无字填无字。另给 comparisonFrames 数组，列出成片本镜头内有实际前后差异的两个递增帧号，以及 comparisonEvidence 字符串，说明同人同部位的对比依据。看不清时 uncertain=true。';
  const next=await ask(stage,rule,[...material,{pairedEdges:indices},...pairs],validate,cacheOnly);
  const clear=t=>typeof t==='string'?t.replace(/[\p{P}\s]/gu,''):'';
  const proof=next.comparisonFrames;
  const valid=Array.isArray(next.edges)&&next.edges.length===4&&next.edges.every((x,i)=>x?.frame===indices[i]&&
    clear(x.sourceText)&&clear(x.sourceText)===clear(x.outputText))&&
    [0,2].every(i=>clear(next.edges[i].sourceText)!==clear(next.edges[i+1].sourceText))&&
    Array.isArray(proof)&&proof.length===2&&proof[0]<proof[1]&&proof.every(n=>n>=e.start&&n<e.end&&g.indices.includes(n))&&
    !!clear(next.comparisonEvidence);
  const correction={kind:'comparisonEdges',reason:data.reason,score:grade(data).score,indices,edges:next.edges,
    proofFrames:proof,evidence:next.comparisonEvidence,valid,secondScore:grade(next).score};
  return {...(grade(next).passed&&!valid?data:next),correction};
}
module.exports={verify,disputed};

// Test an allegation about the exact source transition. A syllable in the
// transcript is not proof that it appeared as a burned-in character.
function sourceEdge(row,ctx,start,end){
  if(!['all','local-ph'].includes(ctx.materialScope)||row.uncertain||row.dispute||row.correction||
    !Number.isFinite(row.at)||row.veto?.length!==1)return;
  const why=String(row.reason||'');
  const text=row.veto[0]==='字幕冲突'&&/口播|旁白|语音/.test(why)&&/字幕/.test(why)&&/原片/.test(why)&&
    /未同步|不同步|缺字|漏字/.test(why)&&!/位置突变|高亮突变|字号突变|字幕重叠/.test(why);
  const speaker=row.veto[0]==='人物错接'&&/无张嘴说话|全程闭唇|没有说话动作/.test(why)&&
    /旁白配音适配|画外音适配|旁白适配/.test(why)&&/说话人|说话口型/.test(why);
  if(!text&&!speaker)return;
  const b=ctx.benchmark,pos=Math.round(row.at*30);
  const edge=[start,end].find(n=>[n-1,n].includes(pos)&&b?.cutTimes?.some(t=>Math.round(t*30)===n)&&
    b.segments?.some(s=>s.start*30<n&&s.end*30>n&&s.end*30-n<=4));
  if(edge!=null)return {edge,kind:text?'originalCaption':'originalHost'};
}
async function verifyEdge({ctx,data,g,ask,stage,prompt,material,grade,validate,cacheOnly,read}){
  const claim=g.edits.map(x=>sourceEdge(data,ctx,x.start,x.end)).find(Boolean);
  if(!claim||!ctx.benchmark?.path)return data;
  const {edge,kind}=claim;
  const indices=[edge-1,edge];
  if(!indices.every(t=>t>=g.start&&t<g.end))return data;
  const [source,output]=await read(indices);
  const pairs=indices.flatMap((n,i)=>[{reference:'原片同帧',frame:n},source[i],{frame:n,view:'成片同帧'},output[i]]);
  const question=kind==='originalHost'?'对照前后连续帧，核实是否确有剪辑新增的口播中途换人。闭口演示配画外音转回原片口播和打断同一人的说话动作应分别判断。':
    '逐字抄录两侧实际可见的口播字幕，忽略标题和非口播说明。口播转录多于可见文字时，查明是否原片本身已省略语气词。';
  const rule=prompt+' 进行一次独立同帧校验。pairedEdges 为附录，每组先原片后成片，不属于播放顺序。'+question+
    ' 重新评估整个区间的所有风险，不能仅凭原片存在切点放行。换人、动作中断、字幕突变如确属剪辑新增仍须否决。另返回 edges 数组，按 pairedEdges 顺序抄录 {"frame":帧号,"sourceText":"原片口播字幕","outputText":"成片口播字幕","observation":"同帧两版画面和衔接依据","consistent":true}，consistent 指该帧并无新增冲突。看不清则 uncertain=true。';
  const next=await ask(stage,rule,[...material,{pairedEdges:indices},...pairs],validate,cacheOnly);
  const clean=t=>typeof t==='string'?t.replace(/[\p{P}\s]/gu,''):'';
  const valid=Array.isArray(next.edges)&&next.edges.length===2&&next.edges.every((x,i)=>x?.frame===indices[i]&&x.consistent===true&&
    clean(x.observation)&&clean(x.sourceText)&&clean(x.sourceText)!=='无字'&&clean(x.sourceText)===clean(x.outputText))&&
    clean(next.edges[0].sourceText)!==clean(next.edges[1].sourceText);
  const correction={kind,reason:data.reason,score:grade(data).score,indices,edges:next.edges,valid,secondScore:grade(next).score};
  return {...(grade(next).passed&&!valid?data:next),correction};
}
module.exports.sourceEdge=sourceEdge;
module.exports.verifyEdge=verifyEdge;
