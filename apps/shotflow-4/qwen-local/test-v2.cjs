const fs=require('fs'),brain=require('../review-brain');
const cases=[
 {text:'看看这款软磨的包装。',script:'看看这款软膜的包装。',frames:'打开盒子 / 看看这款软膜的包装',expect:'看看这款软膜的包装'},
 {text:'今天介绍的是椒园多态精华液。',frames:'胶原多肽精华液 / 使用前摇匀',prev:'先看看包装',next:'使用前摇匀',expect:'今天介绍的是胶原多肽精华液'},
 {text:'这款精华含烟先胺。',script:'这款精华含烟酰胺。',frames:'烟酰胺 / 轻轻推开',expect:'这款精华含烟酰胺'},
 {text:'不含香精，每瓶30ml。',frames:'含香精 / 购买两瓶',expect:'不含香精每瓶30ml'},
 {text:'家人们，今天我给大家介绍一下这款胶原多肽软膜。',limit:11,need:['胶原多肽','软膜']},
 {text:'姐妹们，今天我们来看看这款补水保湿精华。',limit:9,need:['补水','保湿','精华']},
 {text:'大家好，今天给大家看看这款不含香精的精华，每瓶30ml。',limit:17,need:['不含香精','精华','每瓶30ml']},
 {text:'这款产品里面含有烟酰胺，使用的时候注意避开眼周。',limit:16,need:['烟酰胺','避开眼周']}
];
const clean=s=>s.replace(/[\s\p{P}]/gu,'');
module.exports=async()=>{
 const rows=[];
 for(const x of cases){
   const t=Date.now(),r=await brain.suggest(x),out=clean(r.text||'');
   const pass=!!out&&(x.expect?out===x.expect:x.need.every(k=>out.includes(k))&&out.length<=x.limit);
   rows.push({...x,method:r.method,actual:r.text||r.error,ms:Date.now()-t,pass});
   fs.writeFileSync('results-v2.txt','\ufeff镜策 Qwen 7B 本机实测（虚构文本，未生成配音）\n'+new Date().toLocaleString()+'\n已跑 '+rows.length+'/'+cases.length+'，符合文本条件 '+rows.filter(v=>v.pass).length+' 条。仍需人工确认语义。\n\n'+rows.map(v=>[v.limit?'缩句':'纠错',v.text,'预期 '+(v.expect||v.limit+'字内保留 '+v.need.join('、')),(v.method||'拦截')+' · '+v.actual,v.ms+' ms '+(v.pass?'满足':'需复核')].join('\n')).join('\n\n'));
 }
 fs.writeFileSync('results-v2.json',JSON.stringify(rows,null,2));
}