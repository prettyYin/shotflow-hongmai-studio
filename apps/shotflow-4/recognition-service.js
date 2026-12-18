'use strict';
const fs=require('fs'),fsp=fs.promises,path=require('path'),{createHash,randomUUID}=require('crypto'),{spawn}=require('child_process');
const engine=require('./recognition');
const digest=value=>createHash('sha256').update(value).digest('hex');
async function fingerprint(file){const hash=createHash('sha256');for await(const chunk of fs.createReadStream(file))hash.update(chunk);return hash.digest('hex')}
async function read(file){try{return JSON.parse(await fsp.readFile(file,'utf8'))}catch{return null}}
async function write(file,value){await fsp.mkdir(path.dirname(file),{recursive:true});const temp=file+'.'+randomUUID()+'.tmp';await fsp.writeFile(temp,JSON.stringify(value,null,2));await fsp.rename(temp,file)}
function worker(python,args){return new Promise((resolve,reject)=>{const p=spawn(python,args,{env:{...process.env,OMP_NUM_THREADS:'2',OPENBLAS_NUM_THREADS:'1'},stdio:['ignore','ignore','pipe']});let err='',timedOut=false;const timer=setTimeout(()=>{timedOut=true;p.kill('SIGKILL')},600000);p.stderr.on('data',d=>err=(err+d).slice(-3000));p.on('error',e=>{clearTimeout(timer);reject(e)});p.on('close',code=>{clearTimeout(timer);code===0?resolve():reject(Error(timedOut?'字幕识别超时，建议缩短视频后重试':`字幕识别失败：${err.slice(-600)}`))})})}
module.exports=function createRecognitionService({dataRoot,python,workerPath,getState,saveState}){
  const cache=path.join(dataRoot,'recognition-cache'),library=path.join(dataRoot,'recognition-library');
  const state=()=>getState();
  function settings(id){return {region:state().recognitionSettings?.[id]?.region||engine.region(),glossary:state().glossaries?.[id]||'',scripts:Object.values(state().recognitionLibraries?.[id]||{}),ready:fs.existsSync(python)}}
  async function saveSettings(id,body){const roi=engine.region(body.region||settings(id).region);const glossary=body.glossary===undefined?settings(id).glossary:String(body.glossary||'').slice(0,12000);state().recognitionSettings=state().recognitionSettings||{};state().recognitionSettings[id]={region:roi};state().glossaries=state().glossaries||{};state().glossaries[id]=glossary;await saveState();return settings(id)}
  async function review(benchmark,id,options,report){
    if(!benchmark?.path||!benchmark.segments?.length)throw Error('请先识别对标视频的口播');
    if(benchmark.duration>600)throw Error('当前每次支持10分钟以内的视频，请先拆分');
    const roi=engine.region(options.region),glossary=String(options.glossary||'').slice(0,12000);
    await report(5,'核对视频指纹与当前产品文案库');
    const sourceFingerprint=benchmark.sourceFingerprint||await fingerprint(benchmark.path);
    const known=options.useConfirmed!==false?await read(path.join(library,id,sourceFingerprint+'.json')):null;
    let result;
    if(known){result={...known,benchmarkId:benchmark.id,id:randomUUID(),fromLibrary:true,cacheHit:true,createdAt:new Date().toISOString()};await report(95,'已复用同一视频的人工确认原稿');}
    else{
      if(!fs.existsSync(python))throw Error('本机缺少字幕OCR运行环境，未改动原稿；请配置SHOTFLOW_OCR_PYTHON');
      const version=digest(await fsp.readFile(workerPath));
      const key=digest(JSON.stringify({sourceFingerprint,roi,version,engine:'rapidocr-v4'}));
      const file=path.join(cache,id,key+'.json');let raw=await read(file);const cacheHit=!!raw;
      if(!raw&&options.cacheOnly)return null;
      if(!raw){await report(15,'字幕区域识别中：2帧/秒，变化处补帧；后台限线程运行');await fsp.mkdir(path.dirname(file),{recursive:true});const output=file+'.'+randomUUID()+'.tmp';try{await worker(python,[workerPath,'--input',benchmark.path,'--output',output,'--duration',String(benchmark.duration),'--region',JSON.stringify(roi)]);raw=await read(output);if(!raw?.frames)throw Error('OCR没有返回有效结果');await write(file,raw)}finally{await fsp.unlink(output).catch(()=>{})}}
      await report(80,cacheHit?'复用字幕缓存，重新校对产品词库':'正在对照声音、画面字幕与产品词库');
      const cues=engine.cuesFromFrames(raw.frames,benchmark.duration),fusion=engine.fuse(benchmark.segments,cues,glossary,benchmark.duration);
      result={...fusion,id:randomUUID(),workspaceId:id,benchmarkId:benchmark.id,sourceFingerprint,name:benchmark.name,duration:benchmark.duration,region:roi,glossary,sourceSegments:benchmark.segments,stats:raw.stats,cacheHit,fromLibrary:false,createdAt:new Date().toISOString(),warning:!cues.length?'字幕区域内未识别到文字，请调整范围；已保留声音识别稿。':''};
    }
    if(options.persistReport!==false){
      state().recognitionReports ||= {};
      state().recognitionReports[id]=result;
      await saveState();
    }
    return result;
  }
  async function saveConfirmed(id,body){
    const report=state().recognitionReports?.[id];if(!report||report.id!==body.reportId)throw Error('校对结果已变化，请刷新后重试');
    if(!body.reviewed)throw Error('请先确认已对照原片核对全文');
    const units=body.units;
    if(!Array.isArray(units)||units.length<report.units.length||units.length>report.units.length+(report.unmatchedSubtitles||[]).length)throw Error('确认稿条目不完整');
    const allowed=new Set([...report.units.map(u=>u.id),...(report.unmatchedSubtitles||[]).map(c=>'ocr-only-'+c.id)]);
    const ids=new Set();units.forEach((u,i)=>{if(ids.has(u.id)||!allowed.has(u.id)||!u.confirmed||!String(u.text||'').trim()||String(u.text).length>1000||!Number.isFinite(u.start)||!Number.isFinite(u.end)||u.start<0||u.end<=u.start||u.end>(report.duration||Math.max(...report.sourceSegments.map(s=>s.end)))+.1)throw Error(`第${i+1}条尚未确认或时间无效`);ids.add(u.id)});
    if(report.units.some(u=>!ids.has(u.id)))throw Error('不能遗漏原口播条目');
    const saved={...report,units:units.map(u=>({...u,needsReview:false,confirmed:true})),confirmedAt:new Date().toISOString()};
    await write(path.join(library,id,report.sourceFingerprint+'.json'),saved);
    state().recognitionLibraries=state().recognitionLibraries||{};state().recognitionLibraries[id]=state().recognitionLibraries[id]||{};
    state().recognitionLibraries[id][report.sourceFingerprint]={fingerprint:report.sourceFingerprint,name:report.name,units:units.length,confirmedAt:saved.confirmedAt};
    state().recognitionReports[id]=saved;await saveState();return {saved:true,scripts:settings(id).scripts};
  }
  return {settings,saveSettings,review,saveConfirmed,last:id=>state().recognitionReports?.[id]||null};
};
module.exports.fingerprint=fingerprint;
