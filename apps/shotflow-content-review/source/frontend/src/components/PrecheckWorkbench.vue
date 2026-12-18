<script setup>
import { computed, onMounted, ref } from 'vue'
import { api } from '../api'
const props=defineProps({user:{type:Object,required:true},mode:{type:String,default:'tools'}})
const text=ref(''), result=ref(null), samples=ref([]), rules=ref([]), ruleHistory=ref([]), inputAt=ref(''), rulesLabel=ref(''), inputSource=ref('粘贴文本')
const busy=ref(false), error=ref(''), notice=ref(''), reviewed=ref(false), samplesOpen=ref(false), selfCheckResult=ref(null)
const form=ref({ruleId:'',keyword:'',matchType:'keyword',category:'',level:'中',reason:'',replacement:'',enabled:true,testRule:false})
const includeTestRules=ref(true)
const isAdmin=computed(()=>props.user?.role==='ADMIN')
const findings=computed(()=>result.value?.findings||[])
const selectedOverlap=computed(()=>{
 const edits=findings.value.filter(x=>x.decision==='accept'||x.decision==='manual')
 return edits.some((a,i)=>edits.slice(i+1).some(b=>a.start<b.end&&b.start<a.end))
})
const allDecided=computed(()=>findings.value.every(x=>x.decision&&x.decision!=='pending'&&(x.decision!=='manual'||x.custom?.trim()))&&!selectedOverlap.value)
const remainingFindings=computed(()=>{
 if(!selfCheckResult.value)return []
 const originalCounts=new Map()
 for(const x of findings.value){const key=x.ruleId+'|'+x.text;originalCounts.set(key,(originalCounts.get(key)||0)+1)}
 return selfCheckResult.value.findings.map(x=>{
  const key=x.ruleId+'|'+x.text,count=originalCounts.get(key)||0
  if(count>0){originalCounts.set(key,count-1);return {...x,resolution:'原风险仍命中'}}
  return {...x,resolution:'复查新增命中'}
 })
})
const ruleVersionChanged=computed(()=>!!selfCheckResult.value&&!!result.value&&selfCheckResult.value.ruleVersion!==result.value.ruleVersion)
const repairStats=computed(()=>({
 resolved:findings.value.length-remainingFindings.value.filter(x=>x.resolution==='原风险仍命中').length,
 remaining:remainingFindings.value.filter(x=>x.resolution==='原风险仍命中').length,
 added:remainingFindings.value.filter(x=>x.resolution==='复查新增命中').length
}))
const finalText=computed(()=>{
 if(!result.value)return ''
 const edits=findings.value.filter(x=>x.decision==='accept'||x.decision==='manual').map(x=>({...x,replacementText:x.decision==='manual'?x.custom:x.replacement})).filter(x=>x.replacementText).sort((a,b)=>a.start-b.start||b.end-a.end)
 let out='',cursor=0
 for(const x of edits){if(x.start<cursor)continue;out+=text.value.slice(cursor,x.start)+x.replacementText;cursor=x.end}
 return out+text.value.slice(cursor)
})
const highlightParts=computed(()=>{
 const spans=findings.value.map(x=>[x.start,x.end]).sort((a,b)=>a[0]-b[0]), merged=[]
 for(const [a,b] of spans){const last=merged.at(-1);if(last&&a<=last[1])last[1]=Math.max(last[1],b);else merged.push([a,b])}
 const parts=[];let cursor=0
 for(const [a,b] of merged){if(a>cursor)parts.push({text:text.value.slice(cursor,a),risky:false});parts.push({text:text.value.slice(a,b),risky:true});cursor=b}
 if(cursor<text.value.length)parts.push({text:text.value.slice(cursor),risky:false})
 return parts
})
const finalHighlightParts=computed(()=>{
 const source=finalText.value, spans=(selfCheckResult.value?.findings||[]).map(x=>[x.start,x.end]).sort((a,b)=>a[0]-b[0]), merged=[]
 for(const [a,b] of spans){const last=merged.at(-1);if(last&&a<=last[1])last[1]=Math.max(last[1],b);else merged.push([a,b])}
 const parts=[];let cursor=0
 for(const [a,b] of merged){if(a>cursor)parts.push({text:source.slice(cursor,a),risky:false});parts.push({text:source.slice(a,b),risky:true});cursor=b}
 if(cursor<source.length)parts.push({text:source.slice(cursor),risky:false})
 return parts
})
const counts=computed(()=>({high:findings.value.filter(x=>x.level==='高').length,medium:findings.value.filter(x=>x.level==='中').length,low:findings.value.filter(x=>x.level==='低').length}))
onMounted(async()=>{try{samples.value=(await api('/api/tools/samples')).samples||[]}catch{};try{const r=await api('/api/tools/rules');rulesLabel.value=r.label||'';if(props.mode==='rules')rules.value=r.rules||[]}catch{};if(props.mode==='rules'&&isAdmin.value)loadRules()})
async function runPrecheck(){
 if(!text.value.trim()){error.value='请先输入或载入文案。';return}
 busy.value=true;error.value='';notice.value='';reviewed.value=false;selfCheckResult.value=null
 try{inputAt.value=new Date().toISOString();result.value=await api(`/api/tools/precheck?includeTestRules=${includeTestRules.value}`,{method:'POST',data:{text:text.value}})}
 catch(e){error.value=e.message}finally{busy.value=false}
}
function chooseSample(x){if(!x)return;samplesOpen.value=false;selfCheckResult.value=null;inputSource.value='虚构演示样例 '+x.id;text.value=x.text;result.value=null;reviewed.value=false;notice.value='已载入虚构演示文案。'}
async function uploadText(e){const f=e.target.files?.[0];e.target.value='';if(!f)return;if(!f.name.toLowerCase().endsWith('.txt')||f.size>100000){error.value='\u4ec5\u652f\u6301 100 KB \u4ee5\u5185\u7684 TXT \u6587\u4ef6\u3002';return}const content=await f.text();if(content.length>10000){error.value='TXT \u6587\u672c\u8d85\u8fc7 10,000 \u5b57\uff0c\u8bf7\u5148\u7cbe\u7b80\u3002';return}text.value=content;inputSource.value='\u672c\u673a TXT \u6587\u4ef6';selfCheckResult.value=null;result.value=null;notice.value='\u5df2\u8f7d\u5165\u672c\u673a TXT \u6587\u4ef6\u3002'}
function decision(i,d){result.value.findings[i]={...result.value.findings[i],decision:d};selfCheckResult.value=null;reviewed.value=false}
function custom(i,v){result.value.findings[i]={...result.value.findings[i],custom:v,decision:'manual'};selfCheckResult.value=null;reviewed.value=false}
function download(name,content,type){const u=URL.createObjectURL(new Blob([content],{type})),a=document.createElement('a');a.href=u;a.download=name;a.click();URL.revokeObjectURL(u)}
async function checkFinal(){if(!result.value)return;busy.value=true;error.value='';reviewed.value=false;try{selfCheckResult.value=await api(`/api/tools/precheck?includeTestRules=${includeTestRules.value}`,{method:'POST',data:{text:finalText.value}})}catch(e){error.value=e.message}finally{busy.value=false}}
async function exportReviewed(){
 if(!allDecided.value||!selfCheckResult.value||ruleVersionChanged.value||!reviewed.value){error.value='请处理全部风险、使用同一规则版本复查确认稿，并勾选已人工复核。';return}
 busy.value=true;error.value=''
 try{
  const decisionNames={accept:'\u91c7\u7eb3\u5efa\u8bae',manual:'\u624b\u52a8\u4fee\u6539',reject:'\u4e0d\u91c7\u7eb3\u5efa\u8bae'};const decisions=findings.value.map(x=>x.ruleId+':'+decisionNames[x.decision])
  const handling=findings.value.map((x,i)=>({finding:i+1,ruleId:x.ruleId,matchedText:x.text,sentence:x.sentence,category:x.category,level:x.level,decision:decisionNames[x.decision],replacement:x.decision==='accept'?x.replacement:x.decision==='manual'?x.custom:null}))
  const record=await api('/api/tools/export-record',{method:'POST',data:{inputAt:inputAt.value,inputSource:inputSource.value,ruleVersion:result.value.ruleVersion,initialHitCount:findings.value.length,selfCheckCount:selfCheckResult.value.findings.length,resolvedCount:repairStats.value.resolved,remainingCount:repairStats.value.remaining,addedCount:repairStats.value.added,method:'本地规则模板 + 人工逐条确认',decisions}})
  download('确认文案.txt',finalText.value,'text/plain;charset=utf-8')
  download('预审操作记录.json',JSON.stringify({label:'本机人工复核记录；此下载文件包含文案正文，请按公司要求保管',inputAt:inputAt.value,inputSource:inputSource.value,exportedAt:record.exportedAt,ruleVersion:record.ruleVersion,initialHitCount:findings.value.length,selfCheckCount:selfCheckResult.value.findings.length,resolvedCount:repairStats.value.resolved,remainingCount:repairStats.value.remaining,addedCount:repairStats.value.added,toolVersion:'0.1.0',workflowVersion:'rule-template-v3',model:'未调用模型',promptVersion:'不适用（本地规则模板）',method:'本地规则模板 + 人工逐条确认',originalText:text.value,confirmedText:finalText.value,originalFindings:handling,remainingFindings:selfCheckResult.value.findings.map(x=>({ruleId:x.ruleId,matchedText:x.text,sentence:x.sentence,category:x.category,level:x.level,reason:x.reason})),humanReviewed:true},null,2),'application/json;charset=utf-8')
  notice.value='已导出确认稿和完整复核记录。复核记录含原文与确认稿，仅供本机下载，请按公司要求保管。投放前请再次人工复核。'
 }catch(e){error.value=e.message}finally{busy.value=false}
}
async function loadRules(){busy.value=true;error.value='';try{const data=await api('/api/tools/rules');rules.value=data.rules||[];rulesLabel.value=data.label||'';ruleHistory.value=await api('/api/admin/rules/history')}catch(e){error.value=e.message}finally{busy.value=false}}
async function saveRule(){busy.value=true;error.value='';notice.value='';try{const r=await api('/api/admin/rules',{method:'POST',data:form.value});notice.value=r.message+' 当前版本：'+r.version;form.value={ruleId:'',keyword:'',matchType:'keyword',category:'',level:'中',reason:'',replacement:'',enabled:true,testRule:false};await loadRules()}catch(e){error.value=e.message}finally{busy.value=false}}
function exportRulesCsv(){window.location.assign('/api/admin/rules/export')}
async function importRulesCsv(event){const file=event.target.files?.[0];event.target.value='';if(!file)return;if(!file.name.toLowerCase().endsWith('.csv')||file.size>2_000_000){error.value='仅支持 2MB 以内的 CSV 文件。';return}busy.value=true;error.value='';notice.value='';try{const csrf=await api('/api/auth/csrf');const formData=new FormData();formData.append('file',file);const response=await fetch('/api/admin/rules/import',{method:'POST',credentials:'same-origin',headers:{[csrf.headerName]:csrf.token,Accept:'application/json'},body:formData});const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.message||`导入失败（${response.status}）`);notice.value=data.message+' 当前版本：'+data.version;await loadRules()}catch(e){error.value=e.message}finally{busy.value=false}}
function editRule(x){form.value={matchType:'keyword',...x};window.scrollTo({top:0,behavior:'smooth'})}
</script>
<template>
 <template v-if="mode==='tools'">
  <section class="card precheck-intro"><div><div class="eyebrow">本机规则 · 人工复核</div><h1>短视频文案预审</h1><p>按当前本地规则提示文字风险，请结合产品资料核对。</p></div><span v-if="rulesLabel" class="tag tag-warning">{{rulesLabel}}</span></section>
  <div v-if="error||notice" class="inline-message" :class="error?'is-error':'is-success'" role="status">{{error||notice}}</div>
  <section class="card input-card"><div class="section-heading"><div><h2>1. 输入脚本或口播文案</h2><span class="small muted">最多 10,000 字；仅在本机处理</span></div></div><label class="small muted"><input type="checkbox" v-model="includeTestRules"> 检测时包含已标记的测试规则</label>
   <div class="sample-row"><details class="sample-menu" :open="samplesOpen" @toggle="samplesOpen=$event.target.open"><summary>虚构演示样例 · 选择一条</summary><div class="sample-options" role="list"><button v-for="s in samples" :key="s.id" type="button" @click="chooseSample(s)"><strong>{{s.id}}</strong><span>{{s.text}}</span></button></div></details><label class="file-button">导入 TXT<input type="file" accept=".txt,text/plain" @change="uploadText"></label><span class="small muted">均为虚构文案</span></div>
   <textarea v-model="text" rows="6" maxlength="10000" aria-label="待预审文案" placeholder="粘贴短视频脚本或口播文案…" @input="inputSource='粘贴文本';result=null;selfCheckResult=null;reviewed=false"></textarea>
   <div class="form-footer"><span class="small muted">{{text.length}} / 10000</span><button class="primary" :disabled="busy||!text.trim()" @click="runPrecheck">{{busy?'正在检查…':'开始预审'}}</button></div>
  </section>
  <template v-if="result">
   <div class="result-heading"><div><div class="eyebrow">2. 风险结果</div><h2>共发现 {{findings.length}} 处规则命中</h2></div><div class="risk-counts"><span class="tag tag-error">高 {{counts.high}}</span><span class="tag tag-warning">中 {{counts.medium}}</span><span class="tag tag-neutral">低 {{counts.low}}</span></div></div>
   <div class="caution-banner">{{result.notice}}</div>
   <section class="card original-card"><div class="section-heading"><h2>原文风险高亮</h2><span class="small muted">按句序定位</span></div><p class="highlighted-copy"><template v-for="(part,i) in highlightParts" :key="i"><mark v-if="part.risky">{{part.text}}</mark><span v-else>{{part.text}}</span></template></p></section>
   <div v-if="selectedOverlap" class="inline-message is-error" role="alert">有多个已采纳的改写覆盖了同一段原文。请保留一条改写，或在一条风险点中手动合并完整表达；确认稿复查前需要先解决重叠。</div>
   <div class="finding-list"><article v-for="(x,i) in findings" :key="x.ruleId+'-'+x.start" class="card finding-card">
    <div class="finding-top"><strong>风险点 {{i+1}} · 第 {{x.sentence}} 句</strong><span class="tag" :class="x.level==='高'?'tag-error':x.level==='中'?'tag-warning':'tag-neutral'">{{x.level}}风险</span></div>
    <div class="finding-quote">“{{x.text}}”</div><div class="finding-meta"><span>{{x.ruleId}}</span><span>{{x.category}}</span></div>
    <p><b>命中原因：</b>{{x.reason}}</p><p class="basis"><b>建议依据：</b>{{x.basis}}</p><p class="small muted">建议只替换命中片段；请复核整句是否通顺，并确认替换后的描述有产品资料或事实依据。</p>
    <div class="suggestion-grid"><div class="suggestion"><span>建议 A：{{x.replacement}}</span><button class="weak" @click="decision(i,'accept')">采纳 A</button></div><div class="suggestion"><span>建议 B：{{x.alternative}}</span><button class="weak" @click="custom(i,x.alternative)">采纳 B</button></div></div>
    <div class="finding-actions"><label><input type="radio" :name="'decision-'+i" :checked="x.decision==='reject'" @change="decision(i,'reject')"> 不采纳</label><label><input type="radio" :name="'decision-'+i" :checked="x.decision==='accept'" @change="decision(i,'accept')"> 采纳建议 A</label><label><input type="radio" :name="'decision-'+i" :checked="x.decision==='manual'" @change="decision(i,'manual')"> 手动修改</label><input class="manual-edit" :value="x.custom" placeholder="输入已确认的替换文字" @input="custom(i,$event.target.value)"></div>
    <div v-if="x.decision" class="decision-result"><strong>本条处理结果</strong><del> {{x.text}}</del><span> → </span><span>{{x.decision==='reject'?'保留原文（未采纳）':x.decision==='manual'?x.custom:x.replacement}}</span></div>
   </article><p v-if="findings.length&&!allDecided" class="small muted">请逐条选择采纳、不采纳或完成手动修改。</p></div>
   <div v-if="!findings.length" class="card no-risk"><strong>当前规则库未命中关键词或正则表达式。</strong><p>这不代表文案没有风险；请人工检查资质、证据和具体语境。</p></div>
   <div class="comparison-grid"><section class="card"><div class="section-heading"><h2>原文</h2><span class="small muted">输入版本 · {{result.ruleVersion}}</span></div><pre>{{text}}</pre></section><section class="card"><div class="section-heading"><h2>确认稿预览</h2><span class="small muted">按已采纳项替换</span></div><pre><template v-for="(part,i) in finalHighlightParts" :key="i"><mark v-if="part.risky">{{part.text}}</mark><span v-else>{{part.text}}</span></template></pre></section></div>
   <section class="card self-check-card"><div class="section-heading"><div><h2>确认稿再次预审</h2><span class="small muted">使用当前规则库检查已合成的确认稿</span></div><button class="weak" :disabled="busy||!allDecided" @click="checkFinal">{{busy?'检查中…':'复查确认稿'}}</button></div>
    <p v-if="selectedOverlap" class="small muted">请先解决上方重叠改写，系统才能准确合成并复查确认稿。</p>
    <p v-else-if="!allDecided" class="small muted">请逐条处理所有风险点后，再复查确认稿。</p>
    <template v-if="selfCheckResult"><div class="repair-summary"><strong>本地规则命中变化</strong><span>初稿 {{findings.length}} 处 → 确认稿 {{selfCheckResult.findings.length}} 处</span><span>原命中已消除 {{repairStats.resolved}} 处 · 仍命中 {{repairStats.remaining}} 处 · 复查新增 {{repairStats.added}} 处</span><span class="small muted">这是本地规则库的文字命中变化，不代表平台审核结论或通过率。</span></div>
     <div v-if="remainingFindings.length" class="remaining-findings"><h3>确认稿仍需处理或判断的命中</h3><article v-for="(x,i) in remainingFindings" :key="x.ruleId+'-'+x.start+'-'+i" class="remaining-finding"><div class="finding-top"><strong>{{x.resolution}} · 第 {{x.sentence}} 句</strong><span class="tag" :class="x.level==='高'?'tag-error':x.level==='中'?'tag-warning':'tag-neutral'">{{x.level}}风险</span></div><div class="finding-quote">“{{x.text}}”</div><div class="finding-meta"><span>{{x.ruleId}}</span><span>{{x.category}}</span></div><p>{{x.reason}}</p></article></div>
     <p v-else class="self-check-result no-hits">当前规则库没有发现命中；仍需人工检查整段语义、产品备案和证据。</p>
     <div v-if="ruleVersionChanged" class="inline-message is-error" role="alert">复查期间规则库版本发生变化。为避免漏看新规则，请重新预审原文并再次确认所有建议。<button class="weak" @click="runPrecheck">按当前规则重新预审</button></div>
    </template>
    <p v-else-if="allDecided" class="small muted">逐条改写并复核完整句意后，点击“复查确认稿”。</p></section>
   <section class="card export-card"><label class="review-check"><input type="checkbox" v-model="reviewed" :disabled="!selfCheckResult||ruleVersionChanged"> 我已查看确认稿复查结果并完成必要的人工复核</label><button class="primary" :disabled="busy||!allDecided||!selfCheckResult||ruleVersionChanged||!reviewed" @click="exportReviewed">导出确认文案 + 完整复核记录</button><span class="small muted">JSON记录包含原文和确认稿，仅在你点击下载时保存到本机，请妥善保管。</span></section>
  </template>
 </template>
 <template v-else-if="mode==='rules'&&isAdmin">
  <div v-if="error||notice" class="inline-message" :class="error?'is-error':'is-success'" role="status">{{error||notice}}</div>
  <section class="card precheck-intro"><div><div class="eyebrow">管理员功能 · 本机文件</div><h1>规则库管理</h1><p>新增或更新规则会记录版本、修改时间和规则快照。</p></div><span v-if="rulesLabel" class="tag tag-warning">{{rulesLabel}}</span></section>
  <section class="card csv-card"><div><h2>CSV 批量导入 / 导出</h2><p class="small muted">字段顺序：ruleId、keyword、matchType、category、level、reason、replacement、enabled、testRule。兼容导入旧版 8 列 CSV。导入前会校验全部行；失败时不会部分写入。成功后生成一个版本快照。</p></div><div class="sample-row"><button class="weak" :disabled="busy" @click="exportRulesCsv">导出当前规则 CSV</button><label class="file-button">导入 CSV<input type="file" accept=".csv,text/csv" :disabled="busy" @change="importRulesCsv"></label></div></section>
  <section class="card rule-form-card"><div class="section-heading"><h2>新增或更新规则</h2><span class="small muted">相同规则编号会更新</span></div>
   <form class="rule-form" @submit.prevent="saveRule"><label>规则编号<input v-model="form.ruleId" required maxlength="40" placeholder="例如 TEAM-001"></label><label>匹配方式<select v-model="form.matchType"><option value="keyword">关键词</option><option value="regex">正则表达式</option></select></label><label>关键词或表达式<input v-model="form.keyword" required maxlength="100" :placeholder="form.matchType==='regex'?'例如 (?:三天|马上)见效':'例如 立刻见效'"></label><p class="wide small muted">关键词适合明确固定的说法；正则可一次匹配多种写法。正则规则保存前会校验格式，建议先用虚构样例验证。</p><label>风险类别<input v-model="form.category" required maxlength="60"></label><fieldset class="level-field"><legend>风险等级</legend><label v-for="level in ['高','中','低']" :key="level"><input v-model="form.level" type="radio" :value="level"> {{level}}</label></fieldset><label class="wide">命中原因<textarea v-model="form.reason" required maxlength="300" rows="2"></textarea></label><label class="wide">建议替换表述<textarea v-model="form.replacement" required maxlength="200" rows="2"></textarea></label><label class="enabled-check"><input type="checkbox" v-model="form.enabled"> 启用此规则</label><label class="enabled-check"><input type="checkbox" v-model="form.testRule"> 测试规则（预审可一键排除）</label><button class="primary" :disabled="busy">{{busy?'保存中…':'保存规则并生成版本'}}</button></form>
  </section>
  <section class="card table-card"><div class="section-heading"><h2>当前规则（{{rules.length}}）</h2><button class="weak" :disabled="busy" @click="loadRules">刷新</button></div><div class="rule-table"><article v-for="r in rules" :key="r.ruleId" class="rule-row"><div><strong>{{r.ruleId}} · {{r.keyword}}</strong><span class="small muted">{{r.matchType==='regex'?'正则表达式':'关键词'}} · {{r.category}} · {{r.level}}风险 <b v-if="r.testRule" class="test-rule-tag">测试规则</b></span><p>{{r.reason}}</p></div><button class="weak" @click="editRule(r)">编辑</button></article></div></section>
  <section class="card table-card"><div class="section-heading"><h2>规则变更历史（{{ruleHistory.length}}）</h2></div><div v-if="ruleHistory.length" class="rule-table"><article v-for="(entry,i) in [...ruleHistory].reverse()" :key="entry.version+'-'+i" class="rule-row"><div><strong>{{entry.version}} · {{entry.ruleId}} · {{entry.action}}</strong><span class="small muted">{{new Date(entry.updatedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})}} · {{entry.actor}}</span></div></article></div><p v-else class="small muted">暂无人工修改历史。初始规则为演示文件中的虚构样例。</p></section>
 </template>
</template>
