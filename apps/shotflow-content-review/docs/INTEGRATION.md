# INTEGRATION｜与镜策 ShotFlow 融合方案

## 三种方式比较
| 方案 | 优点 | 风险/成本 | 结论 |
|---|---|---|---|
| A 独立服务 + API | 生命周期独立、模型/规则可单独迭代、ShotFlow 只需调用接口、故障隔离 | 需任务鉴权、队列/存储、版本治理；需要服务化部署审批 | **推荐**。先用本机演示 API contract，正式融合时部署在公司批准的受控内部服务环境 |
| B 页面组件级合并 | 单一页面体验、可复用风险列表/时间轴 | UI 框架/状态管理耦合，视频处理仍需后端；升级需协调发版 | 后续可把时间轴/风险面板拆成共享组件，不建议作为首期融合入口 |
| C 源码级合并 | 调用链少、单体部署 | 数据模型、依赖、权限、构建全面耦合；ShotFlow 升级易冲突，许可审计范围扩大 | 暂不推荐，除非双方确认长期同仓维护和统一技术栈 |

## A 方案 API 草案
版本前缀 `/integration/v1`。采用公司服务身份/OAuth2 client credentials 或 mTLS，短时签名请求；禁止把账号密码写入配置。文件使用内部授权对象存储引用或短时上传 URL；目前工具仅本机，不含此服务/队列/存储实现。每个任务带 `idempotencyKey`、`sourceJobId`、`traceId`、`policyVersion` 和数据保留策略。

| 方法/路径 | 请求 | 响应 | 耗时预算（60s视频，CPU本机测值/预期，不是 SLA） |
|---|---|---|---|
| POST `/integration/v1/tasks` | `{sourceJobId,video:{uploadId|url,sha256},fps:2,policyVersion,callbackUrl?,idempotencyKey}` | `202 {taskId,status:"QUEUED",pollAfterMs:1000}` | 上传/接收取决于文件大小；本机文件读取与校验约 1–3 秒 |
| GET `/integration/v1/tasks/{taskId}` | 无 | `{status,stage,progress,createdAt,updatedAt,stepTimingsMs,error:{code,message}}` | 轮询响应通常 <200ms |
| GET `/integration/v1/tasks/{taskId}/timeline` | `?layer=&level=` | `{taskId,ruleVersion,events:[timeline event]}` | 60s OCR 历史样本按区域/去重约 5.2 秒/20.2 秒全帧对照；60s预计 10–20 秒。ASR CPU预计 10–60 秒，视机器/说话密度；首次模型载入另计 |
| POST `/integration/v1/tasks/{taskId}/repairs` | `{eventIds,action,window:{startMs,endMs},replacementText?,subtitleStyle?,reviewer}` | `202 {repairId,status:"PROCESSING"}` | 输出视频重编码约 2–20 秒/60s，按分辨率/编码器变化 |
| GET `/integration/v1/tasks/{taskId}/repairs/{repairId}` | 无 | `{status,video:{downloadUrl,expiresAt},before:{riskCounts},after:{riskCounts},recheck:{events,stepTimingsMs},manualReviewRequired}` | 复检目标窗口前后各 1 秒；OCR约 1–5 秒、ASR约 2–15 秒；不确定时需整条重测/人工处理 |
| GET `/integration/v1/tasks/{taskId}/report` | 无 | PDF/JSON `{ruleVersion,actions,before,after,timings,reviewer,confirmedAt,aiVoice}` | 通常 <1 秒 |

错误统一 `{code,message,retryable,traceId}`。状态 `QUEUED → VALIDATING → EXTRACTING → TRANSCRIBING/OCR → MATCHING → READY_FOR_REVIEW → REPAIRING → RECHECKING → COMPLETED|NEEDS_HUMAN|FAILED|CANCELLED`。异步任务接口尚未存在于当前源码；耗时为基于有限本机样例的估算，不构成 SLA。

## ShotFlow 批量成片调用流
1. ShotFlow 批量渲染每条成片后，按策略自动 POST tasks；幂等键采用 `shotflowJobId + assetVersion`，附校验值和只读授权媒资引用。
2. ShotFlow 轮询状态或订阅 callback；预审服务返回风险时间轴、规则版本和耗时。调用方不得将模型结果直接当最终平台判定。
3. 无风险任务由运营确认后写入完成状态；有风险任务进入 ShotFlow 人工工作台，运营按事件/组选择修复方式，保留原资产。
4. 修复后调用复检；存在新增风险、置信度低、组关联不确定、音画偏差超阈值或其他限制时状态为 `NEEDS_HUMAN`，不允许自动放行。
5. 人工确认通过后报告和修复视频引用回传 ShotFlow：`callback {sourceJobId,taskId,result,ruleVersion,reviewer,confirmedAt,artifactRef,reportRef}`。ShotFlow 按资产版本登记结果、原片与修复版映射。失败/取消可以安全重试，重复请求不重复修复。
6. 所有传输通过企业批准的服务网格/对象存储；配置加密、最小权限、审计和短保留策略。不连接生产环境，先使用虚构样例的隔离验收环境。

## 配音接口对接草案（不实现）
交接源码 `source/backend/.../VoiceRenderProvider.java` 固定了接口形状：`render({replacementText,voiceSample,targetDurationMs,writtenConsentConfirmed,consentReference}) → {audioFile,durationMs,sampleRate,provider,modelVersion}`。ShotFlow 有声音克隆/渲染引擎时，将其包装为 `VoiceRenderProvider`，传入替代文案、经授权音色样本引用和目标时长，返回受控临时音频；不得把音频二进制写进日志。调用前必须校验样本书面授权和授权范围，审计记录音色授权引用；无达人/明星预置音色。若生成时长偏差要求超过 ±10% 或无法满足原句时间窗，则 `NEEDS_HUMAN`，不自动放片。之后按窗口混音/替换、字幕同步、ASR 内容一致性验证、规则复检和人工确认。该接口只有类型定义，本交接包未启用渲染实现。当前配音替换模块：开发中，模型权重未纳入交接包。

## MySQL 去除评估（仅评估，不修改）
账号、审计目前通过 Spring JDBC `JdbcTemplate` 访问 MySQL，结构约为 `app_user`、`audit_event` 两表；JSON 规则/忽略规则、修复任务文件另存本地。改 SQLite 可保留 SQL/JDBC 大部分业务代码，换依赖、连接配置、DDL（自增主键/时间类型/锁与事务语义）、初始化/迁移和本机并发校验，预计 2–4 人日加回归；离线打包体积可减少 MySQL 服务约数百 MB且无需独立进程。改为文件存储预计 3–5 人日，需要原子写、文件锁、备份/恢复、并发与审计一致性，不建议在多人使用时采用。仅单机演示优先评估 SQLite；不得在本交接中直接切换。
