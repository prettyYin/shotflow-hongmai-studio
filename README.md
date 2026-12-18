# 镜策 ShotFlow 12.3.0

本仓库包含 Windows 与 macOS 工作台源码、内容预审修复模块和星图反馈扩展。默认分支为 `master`。Windows 运行时、模型、个人配置、业务数据和媒体素材需在本机准备。

## 打开工作台

- Windows 10 / 11 x64 请先看 [Windows 准备说明](README-WINDOWS.txt)。备好运行环境后双击 `START-SHOTFLOW.bat`，从 3250 端口的产品工作台进入[镜策](http://127.0.0.1:3260/)。退出时执行 `STOP-SHOTFLOW.bat`。
- macOS 安装 Node.js、FFmpeg 和 FFprobe 后，双击 [启动镜策.command](apps/shotflow-4/启动镜策.command)，或在仓库根目录执行 `node apps/shotflow-4/studio-v11.js`，访问 [本机工作台](http://127.0.0.1:3263/)。验证时使用了 Node.js 26。切换代码副本前，请先停止占用对应端口的旧服务。
- 从成片预览选择「送去预审」，新页面会按商品和任务编号读取成片副本及同版 SRT 或分镜字幕。也可从「更多 → 内容预审修复」直接选择视频。修复版单独生成，下载前请复检。
- 星图反馈台支持手动登记。使用[星图审核助手 0.3.0](xingtu/使用说明.md)时，仅在已获授权的浏览器中加载 `xingtu/星图跟踪扩展`，打开同一浏览器内的镜策预审页。扩展读取本机反馈的页面限于 127.0.0.1 的 3260 和 3263 端口及指定路径。实际平台操作、客服发送和声音克隆均需另行授权。

## 2026 年 12 月 18 日交接更新

- 在星图反馈台可分栏查看商业审核和人工补录的千川、客服意见。核对成片时长与版本后，可以从反馈时间点打开选镜建议。加入修复清单、导出和重新上传仍需人工确认。
- 更新扩展时请保留原安装路径，在浏览器扩展管理页重新加载并确认版本为 0.3.0。独立客服框的浏览器权限与单条作品的发送授权分开确认。仅做只读跟踪时无需开启客服权限。
- Windows 可通过 `START-REVIEW.bat` 直接进入预审。使用便携数据副本时，先备份数据，再用 `START-ON-DESKTOP.bat` 按迁移清单恢复本地路径。普通启动不改写迁移清单。
- [千川只读联调](apps/shotflow-4/千川只读联调说明.txt)和 [Qwen 本机模型](apps/shotflow-4/qwen-local/使用说明.txt)均为可选组件。千川工具优先读取当前工作台的 `state-v11.json`，兼容旧的 `state.json`。

## 目录与配置

| 目录 | 用途 |
| --- | --- |
| [apps/shotflow-4](apps/shotflow-4) | 工作台、编排、成片库、预审、修复和复检 |
| [apps/v3-voice-clone](apps/v3-voice-clone) | 产品工作区、配音与去字幕服务 |
| [apps/shotflow-content-review](apps/shotflow-content-review) | 可选的独立预审应用，需要自行配置数据库和本机环境 |
| [xingtu](xingtu) | 星图扩展及离线自测 |
| [integration](integration) | 4.2.0 交接说明及原始接入方案，两次交接的原始 ZIP 均保留在仓库根目录 |

模型与工具路径可通过 `FFMPEG_BIN`、`FFPROBE_BIN`、`WHISPER_BIN`、`WHISPER_MODEL_PATH`、`SHOTFLOW_OCR_PYTHON` 设置。OCR 需要 OpenCV、NumPy 和 rapidocr_onnxruntime。未安装 Small 模型时，预审页面选择 Base 模式。模型清单见[原始交接方案](integration/MERGE.md)。

换机或升级前请备份业务数据。可用 `SHOTFLOW_DATA_ROOT` 和 `SHOTFLOW_WORKSPACES_ROOT` 指定本机数据目录和产品工作区。请勿把密钥、数据库密码、用户素材、模型或缓存提交到 Git。

## 离线验证

在仓库根目录执行 `node check-handoff.cjs`。如果 Python 不在系统路径中，将解释器路径作为第一个参数传入。在原始 ZIP 解压目录执行该脚本时，还会核对 SHA256 清单。

在 `apps/shotflow-4` 目录执行以下命令。完整媒体测试需将环境变量 `SHOTFLOW_MEDIA_TESTS` 设为 `1`，并配置支持字幕的 FFmpeg 与 OCR Python。另设 `SHOTFLOW_REVIEW_OCR_TEST=1` 可在合成视频上实测预审时间轴。

```sh
node --test tests/*.test.js
python3 -B -m unittest discover -s tests -p '*_test.py'
```
