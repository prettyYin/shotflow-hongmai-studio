# API｜现有接口

统一前缀 `/api`，服务只绑定 `127.0.0.1`。浏览器 Cookie Session (`TOOLSESSION`) + CSRF token；写请求需先 `GET /api/auth/csrf`，将响应指定的 `headerName`/`token` 作为请求头。管理员接口要求 `ROLE_ADMIN`；其余需登录。首次改密期间仅允许 `/api/auth/me`、`/api/auth/account`、登出及 CSRF。

| 方法 | 路径 | 入参 | 成功出参 | 错误 |
|---|---|---|---|---|
| GET | `/api/health` | 无 | `{status:UP}` | 500 |
| GET | `/api/auth/csrf` | 无 | `{token,headerName}` | 500 |
| POST | `/api/auth/login` | form `username,password` | `{message}` | 401 账号密码错误；429 登录频率限制 |
| POST | `/api/auth/logout` | CSRF | `{message}` | 403 CSRF；401 会话失效 |
| GET | `/api/auth/me` | Cookie | `{username,role,mustChangePassword}` | 401 |
| POST | `/api/auth/register` | JSON `{username,password}` | 201 `{message}` | 400 校验；403 关闭注册；409 重复账号 |
| POST | `/api/auth/account` | JSON `{username?,currentPassword,newPassword}` | `{message}` 并清会话 | 400 校验/旧密码；401 会话过期；409 重名 |
| GET | `/api/admin/users` | 无 | 用户摘要数组 | 401/403 |
| POST | `/api/admin/users` | JSON `{username,password}` | 201 `{message}` | 400/403/409 |
| GET | `/api/admin/logs` | 无 | 审计事件数组 | 401/403 |
| GET | `/api/tools/rules` | 无 | 规则 JSON、版本 | 401 |
| GET | `/api/admin/rules/history` | 无 | 版本历史数组 | 401/403 |
| GET | `/api/tools/samples` | 无 | 示例文案数组 | 401 |
| POST | `/api/tools/precheck?includeTestRules=true` | JSON `{text}` | 风险点、建议、原文高亮数据 | 400/401/500 |
| POST | `/api/admin/rules` | JSON 单规则对象 | 201 新规则版本 | 400/401/403/409 |
| GET | `/api/admin/rules/export` | 无 | CSV 下载 | 401/403 |
| POST | `/api/admin/rules/import` | multipart `file` CSV | 导入计数和规则版本 | 400 格式/字段错误；401/403 |
| POST | `/api/tools/export-record` | JSON 确认/采纳/规则版本数据 | `{recordId}` | 400/401 |
| GET | `/api/video/environment` | 无 | FFmpeg、ffprobe 版本与可调用状态 | 401 |
| POST | `/api/video/analyze` | multipart `file`, `fps` | 视频元数据、帧时间/原因、耗时 | 400 文件限制；401；500 |
| GET | `/api/video/text-environment` | 无 | Whisper、RapidOCR 自检结果 | 401 |
| POST | `/api/video/text-precheck` | multipart 视频、规则选项、OCR 区域 | ASR/OCR 片段、规则命中、时间轴、耗时 | 400/401/422 组件不可用/500 |
| POST | `/api/video/text-precheck-partial` | multipart 视频、窗口、检测选项 | 局部复检结果与耗时 | 400/401/422/500 |
| GET | `/api/video/ignore-rules` | 无 | OCR 忽略规则 | 401 |
| POST | `/api/video/ignore-rules` | JSON 忽略规则数组 | 更新状态/版本 | 400/401/500 |
| POST | `/api/video/manual-mark` | JSON `{timeMs,ruleId,category,note}` | 人工标记事件 | 400/401/500 |
| GET | `/api/video/manual-marks` | 无 | 人工标记数组 | 401 |
| POST | `/api/video/repair` | multipart 视频、事件/动作 JSON、替代字幕/修复选项 | 修复ID、视频、复检结果与风险数 | 400/401/422 需人工处理/500 |
| GET | `/api/video/repairs/{id}/file` | 修复ID | `video/mp4` | 401/404 |
| POST | `/api/video/repairs/{id}/clear` | 修复ID | 清理结果 | 401/404 |
| GET | `/api/tools/example` | 无 | 示例消息 | 401 |
| POST | `/api/tools/example` | JSON `{text}` | 示例结果 | 400/401 |

错误码以 HTTP status 为主：`400` 输入校验、`401` 未登录/会话过期、`403` 权限或首次改密限制、`404` 资源不存在、`409` 冲突、`413` 上传过大、`422` 组件/修复受限需人工处理、`429` 登录频控、`500` 未预期服务错误。部分历史接口尚未使用统一错误对象；融合前建议统一 `{code,message,traceId}`。

> 本文件按当前控制器生成。以源代码注解为准；异步任务接口属于未来融合设计，见 INTEGRATION.md，当前 API 不含通用异步任务队列。
