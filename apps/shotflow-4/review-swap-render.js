'use strict';
// Restore the original timeline, never captions from the donor. User must approve or explicitly confirm an empty interval.
function restore(item,start,end,width,height,subtitleTime,donorFilters,overlays) {
  if(item.captionsApproved!==true||!Array.isArray(item.captions)||item.captions.length>160)
    throw Error('请重新选择镜头，核对换画面区间的字幕再生成。');
  const style=item.style;
  if(!style||!Number.isFinite(style.height)||!Number.isFinite(style.center)||style.height<.03||style.height>.065||style.center<.49||style.center>.92)
    throw Error('请核对换画面区间的主字幕样式。');
  const size=Math.max(10,Math.round(Math.min(.12*width,.069*height,Math.max(.036*height,style.height*height*1.16))));
  const cy=Math.round(Math.min(height-size*1.24,style.center*height)),cx=Math.round(width/2);
  const m=item.mask;
  if(m){
    if(item.assetId!=='same-film'||![m.x,m.y,m.width,m.height].every(Number.isFinite)||m.x<0||m.y<.41||m.width<=0||m.height<=0||m.x+m.width>1.001||m.height>.21||m.y+m.height>1.001)throw Error('借用画面的字幕区域异常，请重新选镜。');
    const x=Math.max(0,2*Math.floor((m.x-.025)*width/2)),y=Math.max(0,2*Math.floor((m.y-.012)*height/2));
    const w=Math.min(width-x,2*Math.ceil((m.x+m.width+.025)*width/2)-x),h=Math.min(height-y,2*Math.ceil((m.y+m.height+.012)*height/2)-y);
    if(w<6||h<6||h>height*.25)throw Error('旧字幕框跨度较大，请改用干净片段。');
    // Interpolate from neighbouring pixels with an extra border to handle frame edges.
    const pad=4;
    donorFilters.push('pad=iw+8:ih+8:4:4,fillborders=left=4:right=4:top=4:bottom=4:mode=smear,delogo=x='+(x+pad)+':y='+(y+pad)+':w='+w+':h='+h+",crop=iw-8:ih-8:4:4");
  }
  let cursor=start;
  const captions=item.captions.map(c=>{
    const text=String(c.text||'').trim().replace(/\s+/g,' ');
    if(!text||text.length>160||/[\\{}\x00-\x1f]/.test(text))throw Error('请核对补回的字幕文字，不能留空或含花括号、反斜线。');
    if(![c.start,c.end].every(Number.isFinite)||c.start<cursor-.0001||c.end>end+.0001||c.end-c.start<.03999)
      throw Error('补回字幕重叠、过短或超出换画面区间，请核对起止时间。');
    cursor=c.end;
    const rows=[''];let used=0;
    for(const ch of text){
      const w=ch.charCodeAt(0)<128?(/[MW@#%]/.test(ch)?.92:.6):1;
      if(used+w>.91*width/size){rows.push('');used=0}
      rows[rows.length-1]+=ch;used+=w;
    }
    if(rows.length>2)throw Error(c.start+' 秒字幕太长，请拆成两条并分别核对时间，保持字号统一。');
    const safe=rows.join('\\N');
    overlays.push('Dialogue: 1,'+subtitleTime(c.start)+','+subtitleTime(c.end)+',Default,,0,0,0,,{\\an5\\q2\\b1\\bord'+Math.max(1,Math.round(size*.065))+'\\shad1\\pos('+cx+','+cy+')\\fs'+size+'}'+safe);
    return {text,start:c.start,end:c.end,source:['局部识字','时间码'].includes(c.source)?c.source:'手动',edited:!!c.edited};
  });
  return {captions,captionsApproved:true,mask:m?{x:m.x,y:m.y,width:m.width,height:m.height}:null,donorWords:m&&Array.isArray(item.donorWords)?item.donorWords.slice(0,10).map(x=>String(x).slice(0,120)):[],
    style:{center:cy/height,height:style.height,size},box:{x:0,width:1,y:Math.max(0,(cy-1.4*size)/height),height:2.8*size/height}};
}
module.exports={restore};
