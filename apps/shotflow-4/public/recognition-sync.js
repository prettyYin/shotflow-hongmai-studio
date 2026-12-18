(function(root) {
  const normalize = text => String(text || '').normalize('NFKC').replace(/[^\p{L}\p{N}]/gu,'').toLowerCase();
  const similarWords = [
    ['均匀','均句','均勺'], ['遮瑕','遮暇','遮霞'], ['眼睑','眼险'],
    ['涂抹','涂沬'], ['轻薄','轻簿'], ['卡纹','卡蚊'], ['细腻','细贰']
  ];

  function crossCheckSubtitle(subtitle,audio,alternatives=[]) {
    const spoken=normalize(audio), original=normalize(subtitle);
    if(!spoken||spoken===original)return {text:subtitle,changes:[]};
    const variant=alternatives.find(item=>item.count>=2&&normalize(item.text)===spoken);
    const differences=original.length===spoken.length?[...original].filter((char,i)=>char!==spoken[i]).length:Infinity;
    if(variant&&differences===1)return {text:variant.text,changes:[{from:subtitle,to:variant.text}]};
    let text=subtitle;
    const changes=[];
    for(const [correct,...confusions] of similarWords){
      for(const wrong of confusions){
        const at=text.indexOf(wrong);
        if(at<0)continue;
        const position=normalize(text.slice(0,at)).length;
        if(spoken.slice(position,position+correct.length)!==correct||spoken.length!==original.length)continue;
        const start=Math.max(0,position-2),end=position+correct.length+1;
        if(original.slice(start,position)!==spoken.slice(start,position)||
          original.slice(position+correct.length,end)!==spoken.slice(position+correct.length,end))continue;
        text=text.slice(0,at)+correct+text.slice(at+wrong.length);
        changes.push({from:wrong,to:correct});
      }
    }
    return {text,changes};
  }

  function editSceneLines(scene,lines) {
    const baseline=scene.recognitionSync;
    if(scene.captionText?.trim())return {...scene,captionText:lines.join('\n')};
    const ending=scene.text.match(/[。！？!?]+$/u)?.[0]||'';
    const joined=lines.join('');
    const text=/[。！？!?]$/u.test(joined)?joined:joined+ending;
    const revised={...scene,text,manualScriptEdit:true};
    if(baseline?.text===scene.text&&baseline.cues?.length===lines.length)
      revised.recognitionSync={...baseline,text,caption:lines.join('\n'),cues:baseline.cues.map((cue,i)=>({...cue,text:lines[i]}))};
    return revised;
  }

  function unitMatchesCue(unit,scene,cue){
    return unit.id&&cue.unitId===unit.id||
      (Math.abs(Math.max(unit.start,scene.start)-Math.max(cue.start,scene.start))<.02&&
       Math.abs(Math.min(unit.end,scene.end)-Math.min(cue.end,scene.end))<.02);
  }

  function syncUnitEdits(scenes,edits,{manual=false}={}) {
    const linked=new Set();
    const next=scenes.map(scene=>{
      if(scene.captionText?.trim()||(!manual&&scene.manualScriptEdit))return scene;
      const baseline=scene.recognitionSync;
      if(baseline?.text!==scene.text||!baseline.cues?.length)return scene;
      let changed=false;
      const lines=baseline.cues.map(cue=>{
        const match=edits.find(({unit,before})=>unitMatchesCue(unit,scene,cue)&&normalize(cue.text)===normalize(before));
        if(!match)return cue.text;
        linked.add(match.unit.id);
        changed=changed||cue.text!==match.unit.text;
        return match.unit.text;
      });
      return changed?{...editSceneLines(scene,lines),manualScriptEdit:manual||scene.manualScriptEdit}:scene;
    });
    if(manual)for(const {unit,before} of edits){
      if(linked.has(unit.id))continue;
      const midpoint=((unit.audioStart??unit.start)+(unit.audioEnd??unit.end))/2;
      const owners=next.map((scene,i)=>scene.start<=midpoint&&midpoint<scene.end?i:-1).filter(i=>i>=0);
      if(owners.length!==1)continue;
      const index=owners[0],scene=next[index];
      if(scene.captionText?.trim()||scene.manualScriptEdit||scene.recognitionSync?.text===scene.text)continue;
      const source=[before,unit.audioText].find(text=>text&&scene.text.includes(text)&&scene.text.indexOf(text)===scene.text.lastIndexOf(text));
      if(!source)continue;
      next[index]={...scene,text:scene.text.replace(source,()=>unit.text),manualScriptEdit:true};
      linked.add(unit.id);
    }
    return {scenes:next,linked};
  }

  function syncScenes(scenes, units, {useAudioAnchors=false}={}) {
    const groups = scenes.map(()=>[]);
    for (const unit of units) {
      if (!Number.isFinite(unit.start) || !Number.isFinite(unit.end) || unit.end<=unit.start) continue;
      const start=useAudioAnchors?unit.audioStart??unit.start:unit.start;
      const end=useAudioAnchors?unit.audioEnd??unit.end:unit.end;
      const midpoint = (start+end)/2;
      const owners = scenes.map((scene,index)=>({scene,index})).filter(({scene})=>scene.start<=midpoint && midpoint<scene.end);
      if (owners.length!==1) continue;
      const {scene,index} = owners[0];
      if (start>=scene.start-.2 && end<=scene.end+.2 && unit.end>scene.start && unit.start<scene.end) groups[index].push(unit);
    }
    let changed = 0;
    let matched = 0;
    const next = scenes.map((scene,index)=>{
      const units = groups[index].sort((a,b)=>a.start-b.start);
      if (!units.length || units.some(unit=>!unit.text?.trim() || !normalize(unit.audioText))) return scene;
      const source = normalize(units.map(unit=>unit.audioText).join(''));
      const baseline = scene.recognitionSync;
      const current = normalize(scene.text);
      const fromPriorSync = baseline?.source===source && scene.text===baseline.text;
      const lines = units.map(unit=>unit.text.trim());
      const proposed = lines.join('');
      const sameWording = current===normalize(proposed);
      if (!sameWording && (scene.manualScriptEdit || (!fromPriorSync && current!==source))) return scene;
      matched++;
      const endPunctuation = scene.text.match(/[。！？!?]+$/u)?.[0] || '';
      const text = sameWording ? scene.text : proposed.replace(/[。！？!?]+$/u,'') + (endPunctuation || proposed.match(/[。！？!?]+$/u)?.[0] || '');
      const caption = lines.length>1 ? lines.join('\n') : text;
      const cues = units.map(u=>({start:u.start,end:u.end,text:u.text.trim(),...(u.id?{unitId:u.id}:{})}));
      if (text===scene.text && caption===(baseline?.caption || scene.text) && JSON.stringify(cues)===JSON.stringify(baseline?.cues)) return scene;
      changed++;
      return {...scene,text,recognitionSync:{source,text,caption,cues},needsReview:scene.needsReview || units.some(unit=>!unit.confirmed)};
    });
    return {scenes:next,changed,matched};
  }

  function applyToExistingScenes(scenes, units) {
    const byScene=scenes.map(()=>[]);
    const unmatched=[];
    for(const unit of units){
      const overlaps=scenes.map((scene,index)=>({index,duration:Math.min(scene.end,unit.end)-Math.max(scene.start,unit.start)}))
        .filter(match=>match.duration>0).sort((a,b)=>b.duration-a.duration);
      const best=overlaps[0];
      if(!best||best.duration<(unit.end-unit.start)*.55){
        unmatched.push(unit);continue;
      }
      byScene[best.index].push(unit);
    }
    let changed=0;
    const next=scenes.map((scene,index)=>{
      const parts=byScene[index].sort((a,b)=>a.start-b.start);
      if(!parts.length)return scene;
      if(scene.manualScriptEdit||scene.captionText?.trim()){
        unmatched.push(...parts);return scene;
      }
      const cues=[];
      let cursor=scene.start;
      for(const part of parts){
        const start=Math.max(cursor,part.start),end=Math.min(scene.end,part.end);
        if(end<=start){unmatched.push(part);continue;}
        cues.push({start,end,text:part.text.trim(),...(part.id?{unitId:part.id}:{})});cursor=end;
      }
      if(!cues.length)return scene;
      if(cues.reduce((sum,cue)=>sum+cue.end-cue.start,0)<(scene.end-scene.start)*.5){
        unmatched.push(...parts);return scene;
      }
      changed++;
      const joined=cues.map(cue=>cue.text).join('');
      const originalEnding=scene.text.match(/[。！？!?]+$/u)?.[0]||'';
      const text=/[。！？!?]$/u.test(joined)?joined:joined+originalEnding;
      return {...scene,text,recognitionSync:{source:normalize(parts.map(part=>part.audioText).join('')),
        text,caption:cues.map(cue=>cue.text).join('\n'),cues},needsReview:scene.needsReview||parts.some(part=>!part.confirmed)};
    });
    return {scenes:next,changed,unmatched};
  }

  const api={syncScenes,applyToExistingScenes,crossCheckSubtitle,editSceneLines,syncUnitEdits,unitMatchesCue};
  if (typeof module!=='undefined') module.exports=api;
  else root.ShotflowRecognitionSync=api;
})(globalThis);
