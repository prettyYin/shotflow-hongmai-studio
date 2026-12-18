'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {createPictureReview,segment,MINIMUM_DIFFERENCE}=require('../picture-review');

function fixture(){
  const original=Buffer.from(Array.from({length:24*24},(_,i)=>40+((Math.floor(i/24)*21+Math.floor(i%24/3)*39)%150)));
  const encoded=Buffer.from(original.map((pixel,i)=>pixel+(i%5)-2));
  const replacement=Buffer.from(original.map(pixel=>230-pixel));
  const pictures={original,encoded,replacement};
  return createPictureReview({ffmpeg:'fixture',run:async(_,args)=>{
    const file=args[args.indexOf('-i')+1];
    const frames=Number(args[args.indexOf('-frames:v')+1]);
    return {code:0,stdout:Buffer.concat(Array.from({length:frames},()=>pictures[file]))};
  }});
}

test('同一画面重新编码仍为重复，不同画面可通过区分',async()=>{
  const review=fixture();
  assert.equal(await review.compare(segment('original',0,150),segment('encoded',6,150)),'duplicate');
  assert.equal(await review.compare(segment('original',0,150),segment('replacement',0,150)),'different');
});

test('跨版本按对齐帧累计，12 秒包括两条之间真正不同的区间',async()=>{
  const review=fixture();
  const original=[{start:0,end:600,file:'original',sourceStart:0,replaced:false}];
  const timeline=(length,file)=>[
    {start:0,end:30,file:'original',sourceStart:0,replaced:false},
    {start:30,end:30+length,file,sourceStart:0,replaced:true},
    {start:30+length,end:600,file:'original',sourceStart:30+length,replaced:false},
  ];
  assert.equal(await review.difference(original,timeline(360,'encoded')),0);
  assert.equal(await review.difference(original,timeline(359,'replacement')),MINIMUM_DIFFERENCE-1);
  assert.equal(await review.difference(original,timeline(360,'replacement')),MINIMUM_DIFFERENCE);
});

test('入库前识别同一动作的二次编码，时长或主体不同的画面继续走复核',async()=>{
  const {createPictureReview}=require('../picture-review');
  let calls=0;
  const p=createPictureReview({ffmpeg:'mock',run:async(_,args)=>{
    calls++;
    const f=args[args.indexOf('-i')+1],n=Number(args[args.indexOf('-frames:v')+1]);
    const bytes=Buffer.from(Array.from({length:n*576},(_,i)=>{
      const column=i%24;
      return ((column<12)===(f!=='other')?40:190)+Math.floor(i/576)+(f==='encoded'?3:0);
    }));
    return {code:0,stdout:bytes};
  }});
  const a={file:'input',start:300,frames:60};
  assert.equal(await p.sameTake(a,{file:'encoded',start:0,frames:80}),false);
  assert.equal(calls,0);
  assert.equal(await p.sameTake(a,{file:'encoded',start:0,frames:60}),true);
  assert.equal(await p.sameTake(a,{file:'other',start:0,frames:60}),false);
});

test('短片比较抽帧可供下一次运行复用，文件变更后不得复用旧帧',async t=>{
  const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'review-short-'));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const cacheRoot=path.join(tmp,'samples'),files=['a','b'].map(f=>path.join(tmp,f));
  await Promise.all(files.map(f=>fs.writeFile(f,'take')));
  let reads=0;
  const args={cacheRoot,ffmpeg:'fixture',run:async()=>{
    reads++;return {code:0,stdout:Buffer.alloc(10*24*24,80)};
  }};
  const compare=()=>createPictureReview(args).compare(...files.map(file=>segment(file,0,60)));
  await compare();
  assert.equal(reads,2);
  assert.equal((await fs.readdir(cacheRoot)).length,2);
  await compare();assert.equal(reads,2);
  await fs.appendFile(files[1],'changed');
  await compare();assert.equal(reads,3);
});
