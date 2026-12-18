镜策 ShotFlow 4.2 · Windows 10 / 11 x64

首次运行
1. 把整个 ZIP 解压到本地磁盘的新目录，例如 D:\ShotFlow。
2. 如旧版正在运行，先到旧目录双击 STOP-SHOTFLOW.bat，再启动新版。
3. 建议先双击 CHECK-SHOTFLOW.bat。它会用一段随包中文音频测试 Whisper，并实际运行本地 OCR。详细结果在 logs\diagnostics.txt。
4. 双击 START-SHOTFLOW.bat。浏览器会打开 http://127.0.0.1:3250/ 。也可直接访问镜策 4.2 的 http://127.0.0.1:3260/ 。
5. 在 Windows 上选一次自己的素材目录。工作区、任务、素材索引和默认成片都在解压目录的 data 下。

本地识别
包内含 Windows 版 Node.js、FFmpeg / FFprobe、Whisper 中文识别模型、Python 与 OCR 模型。普通使用无需自行下载这些组件。
可把一段有清晰口播的视频拖到 CHECK-SHOTFLOW.bat 上测试。它会识别前 20 秒，识别文字保存在 logs\speech-check.txt。
如果 Windows 提示缺少 MSVCP140.dll、VCRUNTIME140.dll 或 VCRUNTIME140_1.dll，安装微软官方 Visual C++ x64 运行库后再重试。
https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist

云端与配音
方舟画面识别、智能复核和火山 MediaKit 去字幕需要网络及各自有权限的 Key，请通过软件配置。
本包适用原声保留和 Windows 系统配音。Mac 上的 Apple MLX 原声克隆需要单独适配 Windows。
独立高级预审工作台源码在 apps\shotflow-content-review\source，部署方式见该目录的说明。

数据
包内没有个人密钥、视频素材、已有草稿或任务。升级时保留旧目录的 data，完成验证后再迁移，素材目录更换后需要重新选取。
