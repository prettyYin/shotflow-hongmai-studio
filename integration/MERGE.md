> 以下是 4.2.0 的历史交接说明。主线已接入星图助手 0.3.0。启动与测试见[主分支说明](../README.md)。

# 面向镜策开发同事的融合顺序

应用根目录为 `apps/shotflow-4/`。以下路径相对这个目录。建议按下面的顺序分开提交，出现问题可以单独回退。

## 一、先合入星图反馈台

1. 对照 `public/content-review-lite.html`，加入 `xt-board.css`、`xt-repair.js` 和 `xt-board.js`。保留原有加载顺序，先初始化 `desk.js`、时间轴与修复逻辑，再加载修复关联，最后加载反馈台。保留 `main > .desk`、`videoInput`、`renderOutput`、`downloadVideo` 等节点和入口锚点 `#xt-board`。
2. 让扩展目录独立保留，不要发布在 public。Manifest V3 仅匹配 xingtu.cn 和 www.xingtu.cn 的任务详情，以及本机 `127.0.0.1 的 3260 和 3263 端口的 /content-review-lite.html 及查询参数`。必须同一浏览器配置。换域名、端口或页面路径时要同步审查 manifest、bridge 与 worker 的来源限制。不要扩大到所有站点。
3. `bridge.js` 只向同源页面提供登记数据。页面发 `shotflow.xt.read.v2`，接收 `shotflow.xt.data.v2` 的 records。页面不负责授权或发送客服消息。授权只通过扩展弹窗确认，按作品版本隔离。
4. 视频版本键为 `taskId@uploadedAt`，上传时间精确到秒，另核对 `itemId`。同秒不同 ID、身份不清、原文不全时交人工核对。编号用字符串，不能转成 JS 数值。只跟踪最新上传，保留旧版。每轮调度最多处理一条到期任务，通常每 10 分钟复查。真实客服自动发送仍待隔离联调。
5. 本机手动登记与人工判断在 `shotflow.xt.local.v2`，原片及修复版关联使用 `shotflow.xt.repair.1:` 前缀。跟踪与发送记录还依赖浏览器扩展存储。融合时保持扩展身份和路径稳定。禁止用重新安装、第二个浏览器或清空存储测试重复发送。多电脑不会同步，也没有跨设备去重。

## 二、接入裂变结果

参照 [上游入口片段](upstream-entry.js.txt) 在成片预览中加入「送去预审」。保留团队版 `public/app.js`。用 URLSearchParams 传 `workspace`、`product`、`fromTask`。同一台镜策根据成片任务号读取当前商品内的任务输出，不从 URL 接受任意视频路径。不同电脑直接传 MP4 和同版 SRT。单独传 MP4 无法复原完整的上游标签。

| 标识 | 指向 | 联调注意 |
| --- | --- | --- |
| fromTask / sourceTaskId | 裂变输出任务 | 与 workspaceId 一起核对 |
| reviewId / reviewTaskId | 预审原片与时间轴 | 从镜策原片识别结果取得，手动确认绑定 |
| outputId / outputTaskId | 本次修复版输出 | 生成并复检后登记，保留原版 |
| 星图 taskId、itemId、uploadedAt | 平台任务、作品和上传时刻 | 与镜策任务号分别保存，不能靠文件名推断 |

建议下一版上游同时输出版本号、同版脚本、SRT、镜头起止时间和商品标签。当前 `review-brain.js` 读取 task.subtitle 的 SRT 或 task.manifest 中 timeline 的 subtitles。跨机时建议另存经授权的交接清单，禁止把本机绝对路径当作可移植标识。

## 三、合并预审、渲染与复检

- 页面以 `public/content-review-lite.html` 的引用顺序为准。按功能比较 `content-review-lite.js`、`desk.*`、`quality.js`、`public/review-*`、`softmask-review.js` 和 `qc-entry.js`。状态页及公共样式保留团队版并逐项比较。空历史模板只用于新环境，禁止覆盖现有库。
- 后端在 `server.js` 搜索 `/api/content-review/`、`reviewLocalApi`、`transcribeContentReviewVideo`、`renderContentReviewVideo`。连同工作区校验、预览与输出文件校验、任务恢复和模块初始化一起比对。宿主共享脚本供服务启动及对照，严禁整包覆盖上游代码。
- 核心处理在根目录的 `review-*.js`、`review-*.py`、`content-review-recheck.js`、`zipvoice_windows.py`。语音及画面识别与 `recognition*` 共用宿主环境。服务只绑定 127.0.0.1。工作区切换出现 409 时刷新并核对商品，禁止移除工作区校验。

| /api/content-review/ 下的接口 | 用法 |
| --- | --- |
| POST handoff，POST transcribe | 前者传 JSON 的 id 取现有成片，后者传 MP4 字节和文件名等请求头 |
| GET timeline，GET preview，GET scene-cues | 用预审任务号查看时间轴、原片和画面线索 |
| POST local-text，POST shot-cues，POST candidate | 本机文案建议、片内候选镜头、外部替换镜头 |
| POST render，POST recheck | 只提交确认的修复动作，复检传 outputTaskId，整片复检再设 full 为 true |
| GET recent，GET resume，GET status | 查看本工作区历史、恢复结果及环境状态 |
| POST feedback，GET platform | 手选表格查询或读取已授权的本机千川快照。千川同步另见 qc-sync.py，须先授权 |

请保留原客户端的 `X-ShotFlow-Workspace`、`X-ShotFlow-Local` 及来源检查。上表为导航，字段以源码为准。旧入口 start、open-folder 依赖同级历史应用。包内含该应用和 v3-voice-clone 源码，运行时需自行准备。

## 四、模型与运行环境

| 功能 | 使用已有环境 |
| --- | --- |
| 视频 | FFMPEG_BIN、FFPROBE_BIN |
| 口播 | WHISPER_BIN、WHISPER_MODEL_PATH，Small 模式用 models/ggml-small-q5_1.bin |
| 字幕、画面与表格 | SHOTFLOW_OCR_PYTHON，识别还需 OpenCV、NumPy、rapidocr_onnxruntime |
| 本机整句建议 | Qwen2.5 7B Instruct Q4_K_M，127.0.0.1:18089，llama.cpp CPU。qwen-local 下含校验清单、下载脚本、离线服务及虚构测试，需按 lock.json 和 cpu-lock.json 配齐两个 GGUF 分片、原始 llama.zip 与解压后的 cpu 目录。启动前先核对清单，勿将原文件入库 |
| 局部声音修复 | 宿主 runtime/python、zipvoice-libs、sherpa-onnx-zipvoice-distill-int8-zh-en-emilia 与授权参考音频。声道结构会影响伴奏保留，超出变速限制需人工调整 |

## 五、合并验收

先运行根目录检查脚本。然后在团队开发副本用虚构成片验证同版 SRT、跨商品隔离、只校对不重配、确认修改一处、镜头替换补字幕、修复后复检和原片不变。最后在用户允许的星图任务做只读观察，核对一次自然复查与一次新版本归档。自动客服操作另行取得每版授权，在确认能接受真实外发的场景下验证。未收到明确回复时保持待核对。
