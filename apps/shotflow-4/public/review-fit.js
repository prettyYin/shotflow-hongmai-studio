(function(root){
const clean=s=>s.normalize('NFKC').replace(/[\s\p{P}]/gu,'');
function shorten(text,span,percent){
 const n=clean(text).length, seconds=span*(1+percent/100),target=Math.floor(n*1.09/(1+percent/100));
 let s=text.trim();const choices=[];
 const rules=[
 [/^首先(?=化妆|上妆|遮瑕|眼周)/,'先'],[/^先(化妆|上妆)一定要学会/,'$1先学会'],[/^它就是/,'它是'],[/^这就是/,'这是'],[/^它是(?=.{3,}(?:的|是))/,''],
 [/^(?:嗯+|呃+|咱们就是说|家人们|姐妹们|朋友们|各位宝宝们|宝宝们|大家好)[，,、\s]*/g,''],
 [/^(?:接下来|今天)?(?:我来|我给大家|咱们来|我们来|带大家|给大家)(?:一起)?(?:看一下|看一看|看看|介绍一下|介绍下)/,'看看'],
 [/^(?:接下来|现在呢|然后呢|那么呢)[，, ]+/,''],
 [/^(?:今天|现在)给大家分享一下/,'分享'],[/^(?:咱们|我们)可以看到/,'看'],[/^(?:大家|你们)可以看一下/,'看看'],[/这款产品里面含有/g,'这款含有'],[/这款产品里面添加了/g,'这款添加了'],[/里面含有/g,'含有'],[/使用的过程当中/g,'使用时'],[/使用的过程中/g,'使用时'],[/看一下|看一看/g,'看看'],[/这款产品的/g,'这款的'],[/使用起来/g,'用起来'],[/涂抹在/g,'涂在'],[/在使用的时候/g,'使用时'],[/的时候/g,'时'],[/非常非常/g,'非常'],[/拿出来看一下/g,'拿出看看'],
 [/([呀啦哦呢哈啊])(?=[，。！,!.]|$)/g,''],[/^(?:看看|介绍一下)(这款|这个)/,'$1'],[/^(这款|这个)(?=[一-鿿]{3,})/,'']
 ];
 for(const [re,to] of rules){
   s=s.replace(re,to).trim();const size=clean(s).length;
   const protectedWords=t=>t.match(/[\dA-Za-z.%％]+|[不没未仅无勿禁需限最多至少每]/g)?.join('|')||'';
   if(protectedWords(text)===protectedWords(s)&&size>=3&&size<n&&size<=target&&size/n*seconds>=span*.63&&!choices.some(x=>x.text===s))choices.push({text:s,estimate:(seconds*size/n).toFixed(2)});
   if(choices.length===2)break;
 }
 return choices;
}
function contextual(text,frames){
 const out=[],ctx=clean(text+' '+frames.join(' '));
 for(const [re,a,b] of [
 [/精华|成分|护肤|面膜/,'胶原多态','胶原多肽'],[/精华|成分|护肤|面膜/,'椒圆多态','胶原多肽'],
 [/眼周|黑眼圈|眼下|底妆|刷头/,'遮暇','遮瑕'],[/遮瑕|眼部|眼下|眼周/,'黑眼劝','黑眼圈'],
 [/遮瑕|眼部|眼周|眼下|底妆/,'持装','持妆'],[/遮瑕|眼部|眼周|眼下|底妆/,'卡分','卡粉'],
 [/面膜|膜粉|调膜|敷脸|揭膜/,'软磨','软膜'],[/精华|成分|护肤|面膜/,'玻尿算','玻尿酸'],[/胶原|成分|精华|面膜/,'玻色音','玻色因'],
 [/成分|精华|面膜|多肽/,'交原蛋白','胶原蛋白'],[/敷脸|面膜|调膜/,'摸粉','膜粉'],[/护肤|精华|面膜/,'烟先胺','烟酰胺'],
 [/皮肤|面膜|精华|补水/,'保湿锁睡','保湿锁水'],[/皮肤|面膜|精华|补水/,'抗跨','抗垮'],[/面膜|面部|肌肤/,'法令文','法令纹']
 ])if(text.includes(a)&&re.test(ctx))out.push({a,b,context:true});
 for(const line of frames){
  const t=clean(line);
  if(!/^[一-鿿]{5,32}$/.test(t))continue;
  for(const match of text.matchAll(/[一-鿿]{5,40}/g)){
   const a=match[0];if(a===t||Math.abs(a.length-t.length)>1)continue;
   let i=0,j=0;while(i<Math.min(a.length,t.length)&&a[i]===t[i])i++;
   while(j<Math.min(a.length,t.length)-i&&a.at(-j-1)===t.at(-j-1))j++;
   const delta=a.slice(i,a.length-j)+t.slice(i,t.length-j);
   if(i+j>=Math.max(4,Math.ceil(.72*Math.max(a.length,t.length)))&&delta.length<=4&&!/[零一二三四五六七八九十百千万亿两不无非没未有可需能仅最勿别禁]/.test(delta))out.push({a,b:t,compare:true});
  }
 }
 return out.filter(p=>!out.some(q=>q.a===p.a&&q.b!==p.b))
}
root.ReviewFit={clean,shorten,contextual}
})(globalThis);