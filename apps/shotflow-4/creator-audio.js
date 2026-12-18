'use strict';

const frame = seconds => Math.round(seconds * 30);
const spoken = text => String(text || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

function sameSpeech(reference, transcript) {
  const a = spoken(reference), b = spoken(transcript);
  if (Math.min(a.length, b.length) < 6) return false;
  if (a === b) return true;
  const sensitive = /\d+|[不没沒无無未零一二三四五六七八九十百千万萬]+/g;
  if ((a.match(sensitive) || []).join(',') !== (b.match(sensitive) || []).join(',')) return false;
  if (Math.min(a.length, b.length) < 12 || Math.abs(a.length - b.length) > 4) return false;
  let previous = Array.from({length:b.length+1}, (_,index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j] + 1, current[j-1] + 1, previous[j-1] + Number(a[i-1] !== b[j-1]));
    }
    previous = current;
  }
  return previous[b.length] <= Math.min(2, Math.floor(Math.max(a.length, b.length) * .10));
}

function creatorFits(shot, asset) {
  const frames = frame(shot.sourceRange.end) - frame(shot.sourceRange.start);
  return asset.creatorAudio && frame(asset.duration) === frames &&
    asset.duration + .001 >= frames / 30 && sameSpeech(shot.text, asset.transcript);
}

function matchCreatorAudio(plan, assets) {
  const result = [], used = new Set();
  const maxFrames = Math.max(0,...assets.map(asset => frame(asset.duration)));
  for (let i = 0; i < plan.length;) {
    const first = plan[i], start = frame(first.sourceRange.start);
    let replacement, next = i + 1;
    for (let j = i; j < plan.length; j++) {
      const shot = plan[j], end = frame(shot.sourceRange.end);
      if (end - start > maxFrames || shot.locked ||
        (j > i && frame(plan[j-1].sourceRange.end) !== frame(shot.sourceRange.start))) break;
      if (j + 1 < plan.length && plan[j+1].joinsPrevious) continue;
      if (first.joinsPrevious) break;
      const text = plan.slice(i,j+1).map(part => part.text).join(' ');
      const sourceRange = {start:first.sourceRange.start,end:shot.sourceRange.end};
      const asset = assets.find(candidate => !used.has(candidate.id) && creatorFits({text,sourceRange}, candidate));
      if (!asset) continue;
      used.add(asset.id);
      const {candidates,captionTiming,captionText,...base}=first;
      replacement = {...base,text,sourceRange,duration:(end-start)/30,assetId:asset.id,
        sourceStart:0,sourceEnd:asset.duration,keepOriginal:false,needsReview:false,matchConfirmed:true,
        score:100,preferReplacement:true,
        candidateProvider:'creator-audio',matchReason:`${asset.group} · 整段口播匹配，使用素材原声`};
      next = j + 1;
      break;
    }
    result.push(replacement || first);
    i = next;
  }
  return result;
}

module.exports = {creatorFits,matchCreatorAudio,sameSpeech};
