'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {describe,distinct,evidence}=require('../visual-disambiguation');
const {createPictureReview,segment}=require('../picture-review');
const raster=(fn)=>{
  const raw=Buffer.alloc(64*64*3);
  for(let i=0;i<4096;i++)raw.set(fn(i%64,i>>6),3*i);
  return raw;
};
const left=(x,y)=>[150+Math.round(78*Math.sin(x*.28)),Math.round(125+85*Math.sin(x*.16)),87+y];
const right=(x,y)=>[210-y,Math.round(140+90*Math.sin(y*.21)),(y%5)*40+30];
const repeat=x=>Array(8).fill(describe(raster(x)));
test('color disambiguation rejects uninformative, truncated, repeated or mirrored sequences',()=>{
  const base=repeat(left);
  assert.equal(distinct(evidence(base,repeat(right))),true);
  for(const other of [[],base,base.slice(0,4),repeat((x,y)=>left(63-x,y)),repeat((x,y)=>left(x,y).map(n=>n+10)),
      repeat((x,y)=>left(4+Math.floor(x*.875),4+Math.floor(y*.875))),repeat(()=>[222,222,222]),[...repeat(right),base[0]]])
    assert.equal(distinct(evidence(base,other)),false);
});
test('only ambiguous cross-file comparisons inside one film get a higher-resolution check',async()=>{
  let fine=0;
  const review=createPictureReview({ffmpeg:'test',run:async(_,args)=>{
    const rgb=args.join(' ').includes('rgb24');
    const a=args[args.indexOf('-i')+1]==='a';
    if(rgb)fine++;
    const one=rgb?raster(a?left:right):Buffer.from(Array.from({length:576},(_,i)=>a?180:i%2?204:156));
    return {code:0,stdout:Buffer.concat(Array(8).fill(one))};
  }});
  const a=segment('a',0,48),b=segment('b',0,48);
  assert.equal(await review.compare(a,b),'uncertain');
  assert.equal(await review.withinFilm(a,b),'different');
  assert.equal(await review.withinFilm(b,a),'different');
  assert.equal(await review.compare(a,b),'uncertain');
  assert.equal(await review.withinFilm(a,a),'duplicate');
  assert.equal(fine,2);
});
test('同一认可文件的不同来源须同时通过边缘与结构检查，实际重叠或镜像不可复用',async()=>{
  const {differentStructure}=require('../visual-disambiguation');
  const a=repeat(left);
  for(const other of [[],a,a.slice(0,7),repeat((x,y)=>left(63-x,y)),repeat((x,y)=>left(x,y).map(n=>n+10)),repeat(()=>[188,188,188]),[...repeat(right),a[0]]]){
    assert.equal(differentStructure(a,other),false);
  }
  const r=createPictureReview({run:async()=>{throw Error('不可调用')}});
  assert.equal(await r.independent(segment('a',0,100),segment('a',99,50)),false);
  assert.equal(await r.independent(segment('a',0,100),segment('b',110,50)),false);
});
test('低分辨率撞图须跨文件逐对检查边缘，不能据相近底色放行重复素材',async()=>{
  const r=createPictureReview({ffmpeg:'test',run:async(_,args)=>{
    const video=args[args.indexOf('-i')+1];
    const data=raster(video==='other'?right:video==='mirror'?(x,y)=>left(63-x,y):left);
    return {code:0,stdout:Buffer.concat(Array(8).fill(data))};
  }});
  const a=segment('a',0,48);
  for(const file of ['a','copy','mirror'])assert.equal(await r.crossSource(a,segment(file,0,48)),false);
  assert.equal(await r.crossSource(a,segment('other',0,48)),true);
});
