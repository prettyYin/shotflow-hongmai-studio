'use strict';

// Use physical shots, not subtitle boundaries. Frame ranges are [start,end).
// A product claim can be spoken over a continuous on-face application.
const MIN_PERSON_FRAMES=60;
const face=/眼下|下眼|眼周|眼角|眼睑|卧蚕|黑眼圈|泪沟|鼻翼|法令纹|面部|脸颊|脸上|半边脸|脸部/;
const motion=/点涂|涂抹|抹开|上妆|晕开|拍开|轻拍|轻点|推开|推匀|拍匀|按压|涂开|点拍|拍打|涂匀|轻扫/;

function continuousDemo(shot){
  if(shot.type!=='demo')return false;
  const text=[shot.visual,shot.reason].filter(Boolean).join(' ');
  return face.test(text)&&motion.test(text);
}
function continuousProduct(shot){
  return shot.type==='product'&&/开盒|开箱|拆[开封盒包]|打开.{0,8}(包装|盒|盖)|撕开|抽出|取出|拔出|旋转出料|拧开|挤出/.test([shot.visual,shot.reason].join(' '));
}

// A valid linked pair can cover both sides of the same physical cut. Test
// what the viewer actually sees between replacements, not each entry alone.
function conflict(story,edits){
  if(!story?.length||!edits?.length)return;
  const ordered=edits.length>1?[...edits].sort((a,b)=>a.start-b.start):edits;
  for(const s of story){
    if(!['demo','compare','pain','result'].includes(s.type)&&!continuousProduct(s))continue;
    let cursor=s.start,previous;
    for(const e of ordered){
      if(e.end<=s.start)continue;
      if(e.start>=s.end)break;
      if(cursor<e.start){
        const problem=fragment(s,cursor,e.start,previous,e);
        if(problem)return problem;
      }
      if(e.end>cursor){cursor=e.end;previous=e}
    }
    if(previous&&cursor<s.end){
      const problem=fragment(s,cursor,s.end,previous);
      if(problem)return problem;
    }
  }
}
function fragment(shot,start,end,left,right){
  if(end-start>=MIN_PERSON_FRAMES&&!continuousDemo(shot)&&!continuousProduct(shot)&&shot.type!=='compare')return;
  const targets=[left,right].filter(Boolean).map(e=>e.start);
  const reason='原片'+(shot.type==='compare'?'对比':shot.type==='demo'?'演示':shot.type==='product'?'产品动作':'人物画面')+
    '被切开，仅保留 '+((end-start)/30).toFixed(2)+' 秒，请保留或替换完整镜头';
  const issueFrame=right?end:start;
  return {start:start/30,end:end/30,issueFrame,targets,reason,
    passed:false,uncertain:false,origin:'edit',veto:['动作截断'],local:true};
}

// Do not re-import an old automatic pass that now fails the physical-shot
// rule. Existing exports and explicit requests to keep files stay untouched.
function filterResume(story,continuation,ctx){
  if(!continuation?.tasks?.length||continuation.preserved)return [];
  const removed=new Set(),issues=[];
  for(const [i,a] of continuation.approved.entries()){
    const problem=conflict(story,a.row.parts)||require('./caption-boundaries').conflict(ctx,a.row.parts);
    if(!problem)continue;
    const t=continuation.tasks[i],version=t.versionNumber??i+1;
    removed.add(version);
    issues.push({version,...problem});
  }
  if(removed.size){
    const keep=continuation.tasks.map((t,i)=>!removed.has(t.versionNumber??i+1));
    continuation.tasks=continuation.tasks.filter((_,i)=>keep[i]);
    continuation.approved=continuation.approved.filter((_,i)=>keep[i]);
    continuation.pairs=continuation.pairs.filter(p=>!removed.has(p.left)&&!removed.has(p.right));
  }
  return issues;
}
module.exports={conflict,filterResume};
