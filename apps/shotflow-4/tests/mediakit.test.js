const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {erase}=require('../mediakit');

test('仅上传截取片段，提交指定字幕框，完成后下载本地文件',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'shotflow-mediakit-test-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  let polls=0;
  const request=async (url,options)=>{
    if(url.endsWith('/request-media-upload-url'))return Response.json({
      result:{file_id:'mediakit://clip',method:'PUT',upload_url:'https://uploads.example.test/clip',
        upload_headers:[{key:'X-Signed-Upload',value:'ok'}]}
    });
    if(url==='https://uploads.example.test/clip'){
      assert.equal(options.method,'PUT');
      assert.equal(options.headers.get('authorization'),null);
      assert.equal(options.headers.get('x-signed-upload'),'ok');
      const buffers=[];
      for await (const chunk of options.body)buffers.push(chunk);
      assert.equal(Buffer.concat(buffers).toString(),'clip');
      return new Response('',{status:200});
    }
    if(url.endsWith('/erase-video-subtitle-pro')){
      assert.equal(options.headers.Authorization,'Bearer fixture');
      const body=JSON.parse(options.body);
      assert.equal(body.video_url,'mediakit://clip');
      assert.equal(body.model_version,'v5.6');
      assert.equal(body.mode,'Subtitle');
      assert.deepEqual(body.erase_ratio_location,[{top_left_x:.25,top_left_y:.75,bottom_right_x:.75,bottom_right_y:.875}]);
      return Response.json({task_id:'erase-job'});
    }
    if(url.endsWith('/tasks/erase-job')){
      if(++polls===1)throw Error('fixture connection reset');
      return Response.json(polls===2?{status:'running'}:
        {status:'completed',result:{video_url:'https://result.example.test/clip'}});
    }
    assert.equal(url,'https://result.example.test/clip');
    assert.equal(options.headers,undefined);
    return new Response('clean');
  };
  const result=await erase({apiKey:'fixture',dir,source:'/source.mp4',start:5,end:12,
    region:{x:.25,y:.75,width:.5,height:.125},model:'v5.6',token:'fixture',report:async()=>{},
    ffmpeg:'ffmpeg',pause:async()=>{},request,
    run:async (binary,args)=>{
      assert.equal(binary,'ffmpeg');
      assert.equal(args[args.indexOf('-ss')+1],'5');
      assert.equal(args[args.indexOf('-t')+1],'7');
      await fs.writeFile(args.at(-1),'clip');
      return {code:0};
    },probe:async()=>({duration:7,width:720})});
  assert.equal(await fs.readFile(result.output,'utf8'),'clean');
  assert.equal(result.cloudTaskId,'erase-job');
  const resumed=await erase({apiKey:'fixture',dir,source:'/source.mp4',start:5,end:12,
    region:{x:.25,y:.75,width:.5,height:.125},model:'v5.6',token:'fixture',report:async()=>{},
    ffmpeg:'ffmpeg',pause:async()=>{},request:async()=>assert.fail('已下载的任务不应再次请求火山'),
    run:async()=>assert.fail('已下载的任务不应再次截取'),probe:async()=>({duration:7,width:720})});
  assert.deepEqual(resumed,result);
});
