'use strict';

const {createHash}=require('node:crypto');

const FORMAT='shotflow-chatcut-v1';
const frame=time=>Math.round(time*30);

function taskFor(context,scenes){
  if(!context.benchmark)throw Error('请先导入对标成片');
  const shots=scenes.filter(scene=>!scene.retainOriginal).map(scene=>({
    sceneId:scene.id,start:scene.start,end:scene.end,duration:(frame(scene.end)-frame(scene.start))/30,
    text:scene.text,stage:scene.stage,visual:[scene.visualIntent,scene.visualDescription].filter(Boolean).join('；'),
  })).sort((a,b)=>a.start-b.start||String(a.sceneId).localeCompare(String(b.sceneId)));
  const assets=context.assets.filter(asset=>asset.enabled).flatMap(asset=>{
    const start=Math.max(0,Number(asset.usableStart)||0);
    const end=Math.min(asset.duration,Number(asset.usableEnd)||asset.duration);
    const ranges=(asset.segments||[]).filter(range=>range.overlay===false).map(range=>({
      start:Math.max(start,range.start),end:Math.min(end,range.end),action:range.action,description:range.description,
    })).filter(range=>range.end-range.start>=.35);
    return ranges.length?[{assetId:asset.id,name:asset.name,path:asset.path,signature:asset.signature,ranges}]:[];
  });
  const scope={workspaceId:context.workspaceId,benchmarkId:context.benchmark.id};
  const token=createHash('sha256').update(JSON.stringify({scope,shots,assets})).digest('hex');
  return {format:FORMAT,...scope,token,shots,assets,
    resultFormat:{format:FORMAT,token,candidates:[{sceneId:'分镜编号',assetId:'素材编号',start:0,end:2.5,evidence:'动作起点、过程和完成画面',evidenceTimes:[0.4,0.8,1.2]}]},
    instructions:'使用 ChatCut Desktop 分析本机素材。只给拍到完整动作和结果的连续区间，使用素材原时间轴的秒数。每镜最多三条，找不到就跳过。先检查未匹配镜头，勿改动工程、素材或调用生成模型。可选填 evidenceTimes，最多三个能看清动作变化的素材时间点。只返回 resultFormat 指定的 JSON。'};
}

function validateResult(result,task){
  if(result?.format!==FORMAT||result.token!==task.token)throw Error('候选文件与当前对标、分镜或素材库不一致，请重新导出任务');
  if(!Array.isArray(result.candidates)||result.candidates.length>task.shots.length*3)throw Error('候选列表格式或数量不正确');
  const shots=new Map(task.shots.map(shot=>[shot.sceneId,shot]));
  const assets=new Map(task.assets.map(asset=>[asset.assetId,asset]));
  const grouped=new Map();
  const rejected=[];
  for(const [index,item] of result.candidates.entries()){
    const shot=shots.get(item?.sceneId),asset=assets.get(item?.assetId);
    const start=item?.start,end=item?.end;
    const evidence=typeof item?.evidence==='string'?item.evidence.trim().slice(0,240):'';
    const list=grouped.get(item?.sceneId)||[];
    let reason;
    if(!shot)reason='分镜不存在或已锁原画';
    else if(!asset)reason='素材不在当前产品的干净区间列表';
    else if(!Number.isFinite(start)||!Number.isFinite(end)||end-start+1e-6<shot.duration)reason='裁切时间不正确或时长不足';
    else if(!asset.ranges.some(range=>start>=range.start-1e-6&&end<=range.end+1e-6))reason='超出已确认的干净素材区间';
    else if(!evidence)reason='缺少完整动作的画面依据';
    else if(list.length>=3||list.some(range=>range.assetId===asset.assetId&&frame(range.start)===frame(start)))reason='候选重复或超过每镜上限';
    if(reason){rejected.push({index:index+1,reason});continue;}
    const evidenceTimes=Array.isArray(item.evidenceTimes)?[...new Set(item.evidenceTimes.filter(time=>
      Number.isFinite(time)&&time>=start&&time<end))].slice(0,3):[];
    list.push({assetId:asset.assetId,start,end,evidence,evidenceTimes});
    grouped.set(shot.sceneId,list);
  }
  return {byScene:Object.fromEntries(grouped),accepted:[...grouped.values()].reduce((count,list)=>count+list.length,0),rejected};
}

module.exports={taskFor,validateResult};
