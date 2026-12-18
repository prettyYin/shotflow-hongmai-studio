'use strict';
// An insert can have its own subject and action, while the surrounding
// recommendation still owns its soundtrack. Work in source frames throughout.
const takes=require('./whole-takes');
const F=t=>Math.round(t*30);
const evidence=require('./narration-evidence');
const {clean,ending,dangling,introduction,similarity,sameRecording,quietCut,narration,connected}=evidence;
function audio(ctx,ffmpeg,run){
  const creator=require('./creator-narration');
  return evidence.audio(ctx,ffmpeg,run,a=>complete(a)||creator.complete(a));
}

// A legacy per-shot archive has source offsets but no whole-take record.
// A folder name and a non-silent audio stream alone cannot certify it.
function complete(a){
  if(takes.kind(a)!=='star'||!a.creatorAudio||a.indexError||a.silent||a.hasAudio===false||
    a.source&&!a.wholeArchive||a.usableStart>0||a.usableEnd<a.duration-.001||F(a.duration)<90)return false;
  const speech=a.speech;
  if(!Array.isArray(speech)||!speech.length||!speech.every(s=>takes.spoken(s.text)&&s.start>=0&&s.end>s.start&&s.end<=a.duration+.08)||
     speech[0].start>1.5||speech.at(-1).end<a.duration-1.5)return false;
  const text=clean(a.transcript);
  if(!text||dangling.test(text)||/^(?:也不会|所以才|但其实|而且它|才是我们)/.test(text))return false;
  const presented=/分享|推荐|试试|安利|给大家|今天|我用|我来|这款|这支|这个/.test(text);
  return !!a.wholeArchive||presented&&(ending.test(text)||speech.length>1||
    /推荐|安利|值得试|分享给/.test(text)&&text.length>=12);
}

function detect(ctx,list,cuts=[]){
  const spans=new Map();
  if(!ctx.localMode||!list.length)return spans;
  const lines=narration(ctx,list),known=evidence.references(ctx,list,lines,complete);
  const stops=i=>cuts.some(t=>Math.abs(t-list[i].start)<=2);
  const pauses=lines.map((s,i)=>i>0&&(s.start!=null&&lines[i-1].end!=null&&s.start-lines[i-1].end>18||
    quietCut(ctx.starAudio?.ref,list[i].start)));
  function add(i,j,uncertain,duplicates=[]){
    const span={uncertain,duplicates};
    for(let k=i;k<=j;k++)spans.set(list[k].start,span);
  }
  for(let i=0;i<list.length;i++){
    const match=known.get(i);
    if(match&&!list.slice(i+1,match.j+1).some((_,n)=>stops(i+n+1))){
      add(i,match.j,false,match.ids);
      i=match.j;continue;
    }
    const head=lines[i];
    if(!head.credit&&!head.title)continue;
    let name=head.name,title=head.title,credit=head.credit,j=i,unconfirmed=false;
    for(let k=i+1;k<lines.length;k++){
      const prev=lines[k-1],s=lines[k];
      if(known.has(k)||stops(k)||s.name&&name&&name!==s.name)break;
      if(ending.test(prev.text)&&!s.crossing)break;
      const follows=connected(prev,s);
      const sameTitle=title&&s.title&&(title===s.title||similarity(title,s.title)>=.55);
      const signed=sameTitle||name&&name===s.name;
      if(!follows&&(pauses[k]||s.title&&title&&!sameTitle||
        !signed&&(s.other||!s.voice||list[k].independentTake||introduction.test(s.text))))break;
      // Do not turn an unidentified insert into a new speaker. A returning
      // credit or the end of the pitch confirms the intervening shots.
      if(signed||ending.test(s.text))unconfirmed=false;
      else if(!follows&&!list[k].join){
        if(s.credit||!credit)break;
        unconfirmed=true;
      }
      credit||=s.credit;
      name||=s.name;title||=s.title;j=k;
    }
    if(!credit)continue;
    // Pull back an immediately preceding setup such as “即使… / 也…”.
    let start=i;
    while(start>0&&!stops(start)&&!spans.has(list[start-1].start)&&
      connected(lines[start-1],lines[start])&&!lines[start-1].other)start--;
    const fragment=unconfirmed||lines[start].crossing||lines[j+1]?.crossing||dangling.test(lines[j].text)||
      !lines.slice(start,j+1).some(x=>x.voice);
    add(start,j,!!fragment);
    i=j;
  }
  return spans;
}

module.exports={audio,detect,complete,similarity,sameRecording};
