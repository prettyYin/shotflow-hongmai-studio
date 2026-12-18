'use strict';
// The editor shows six choices per scene. Matching and batch planning always
// run on the full candidate lists before this display-only projection.
(function(){
  const limit=6;
  function eligible(candidate,original){
    return candidate.eligible&&(!original||candidate.fit?.kind==='trim');
  }

  function compact(draft,original=draft?.variants?.[0]?.productionMode!=='rewrite'){
    if(!draft||typeof draft!=='object')return draft;
    const lists=new Map(Object.entries(draft.candidatesByScene||{}));
    function shots(plan){
      if(!Array.isArray(plan))return plan;
      return plan.map(shot=>{
        if(!Array.isArray(shot?.candidates))return shot;
        const {candidates,...selected}=shot;
        const key=String(shot.sceneId||shot.id);
        if(!lists.has(key))lists.set(key,candidates);
        return selected;
      });
    }
    const out={...draft};
    if(draft.plan)out.plan=shots(draft.plan);
    if(Array.isArray(draft.variants))out.variants=draft.variants.map(v=>({...v,plan:shots(v.plan)}));
    if(lists.size){
      const counts=new Map();
      for(const [key,items] of lists){
        if(!Array.isArray(items))continue;
        const best=[],others=[];
        let count=0;
        for(const c of items){
          if(c?.sourceEnd==null)continue;
          const ok=eligible(c,original);
          if(ok)count++;
          const bucket=ok?best:others;
          if(bucket.length<limit)bucket.push(c);
        }
        lists.set(key,best.concat(others).slice(0,limit));
        counts.set(key,items.length<=limit?draft.candidateTotals?.[key]??count:count);
      }
      out.candidatesByScene=Object.fromEntries(lists);
      out.candidateTotals=Object.fromEntries(counts);
    }
    if(draft.modePlans){
      out.modePlans={...draft.modePlans};
      for(const mode of ['original','rewrite']){
        if(draft.modePlans[mode])out.modePlans[mode]=compact(draft.modePlans[mode],mode==='original');
      }
    }
    if(draft.legacyDraft)out.legacyDraft=compact(draft.legacyDraft);
    return out;
  }
  const preview={limit,eligible,compact};
  if(typeof module!=='undefined'&&module.exports)module.exports=preview;
  else window.ShotflowPlanPreview=preview;
})();
