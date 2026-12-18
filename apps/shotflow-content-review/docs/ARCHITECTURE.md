# ARCHITECTURE｜架构和数据流

```mermaid
flowchart LR
  UI[本机 Vue 工作台] --> API[Spring Boot API / 127.0.0.1]
  API --> Rules[本地 JSON 规则库]
  API --> Video[FFmpeg 抽帧与修复]
  Video --> ASR[whisper.cpp 可替换适配器]
  Video --> OCR[RapidOCR + ONNX 可替换适配器]
  ASR --> Match[规则匹配与时间轴组装]
  OCR --> Match
  Match --> UI
  API --> DB[(MySQL 8.4: 账号/审计)]
  API --> Temp[临时工作目录，任务结束清除]
```

## 数据流
1. 浏览器提交本机视频到后端；后端检查 MP4、时长/大小/分辨率并临时保存。
2. FFmpeg 按配置抽帧，抽帧时间戳记录来源；相似帧去重、场景变化补帧。
3. Whisper 产出口播分段；OCR 对裁剪帧识别屏幕文字；两路统一为识别片段后匹配 JSON 规则库。
4. 结果页按来源展示时间轴和风险；人工确认修复动作，FFmpeg 生成修复媒体，限定窗口复检并导出报告。
5. 临时媒资清理；用户主动下载的修复视频/报告由用户自行保管。账号、审计记录使用 MySQL。

## 风险时间轴事件
```json
{
  "eventId":"uuid",
  "groupId":"uuid-or-null",
  "startMs":6500,
  "endMs":8200,
  "sourceLayer":"SPEECH|SUBTITLE|SCREEN_TEXT|VISUAL_MANUAL",
  "originalText":"示例宣称",
  "ruleId":"EXAMPLE-001",
  "ruleVersion":"rules-v3",
  "category":"功效宣称",
  "level":"HIGH|MEDIUM|LOW",
  "confidence":null,
  "confidenceStatus":"UNAVAILABLE|LOW|REVIEWED",
  "sourceFrames":[{"timestampMs":7000,"frameId":"frame-14"}],
  "manualReviewRequired":true,
  "actions":[]
}
```
`groupId` 用于关联口播与同步字幕；匹配不确定时必须人工确认。时间单位统一毫秒。未来修复动作作为独立对象挂载，描述动作类型、目标时间窗口、字幕区域、替换文案、复检任务ID与结果。

## 主要模块边界
- 前端：`source/frontend` Vue 页面和人工确认交互。
- API/账号/审计/规则：`source/backend/src/main/java`。
- ASR/OCR worker：`source/workers`；适配器返回统一分段结构，不耦合模型厂商。
- 规则：`samples/rules.example.json` 只是演示数据；生产团队规则需另外人工导入。
- 存储：MySQL 只保存账号和审计；本地 JSON 文件保存规则/忽略项；媒体临时文件为短期工作数据。
