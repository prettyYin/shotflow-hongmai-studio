# COMPONENTS｜组件清单（本地值来自当前机器记录）

交接包只含本文件、锁文件、下载/校验脚本，不含可执行程序、模型权重或安装缓存。版本和摘要为准备交接的开发机清单值；接收机应重新计算 SHA-256 并运行 `scripts/verify-components.ps1`。体积以字节为准；未实际核验的本地文件明确标注未核验。

| 组件 | 版本 / 来源 | 体积 | 许可证 | 本机 SHA-256 / 状态 |
|---|---|---:|---|---|
| FFmpeg Windows x64 Essentials | 9.1；[gyan.dev builds](https://www.gyan.dev/ffmpeg/builds/) | ZIP 119,467,219；`ffmpeg.exe` 110,590,976 | GPL-3.0-or-later（`--enable-gpl`） | ZIP `B9BBBB3ACECE000CBEEC994F856649354E52C773807841E78908374B24D658FD`；EXE `ED8F66CB877087A96F5BBB40A2944F0E764F2AD8870D5CB647360D912E62BC07` |
| ffprobe | 随 FFmpeg 9.1 Essentials | 110,374,912 | GPL-3.0-or-later build | `DF0199F606FAA88E9AD192732A7C3987ACFB647663534C297772E17730611A08` |
| whisper.cpp CLI | 1.9.5 / b5454；[GitHub release](https://github.com/ggml-org/whisper.cpp/releases/tag/b5454) | CLI 479,744；release ZIP 8,928,640 | MIT | CLI `331DBA46D6427105D2B802CDBC7EAE916EA1C5ABF9B0D3B5CFE460D8DB8E4366`；release ZIP `6BA69E3482D7826214F90A6A9C84CA07782AEC1E1D0C6A7C30C994FD5D816CCB` |
| Whisper multilingual small q5_1 | ggml-small-q5_1；[Hugging Face](https://huggingface.co/ggerganov/whisper.cpp) | 190,085,487 | MIT | `AE85E4A935D7A567BD102FE55AFC16BB595BDB618E11B2FC7591BC08120411BB` |
| RapidOCR | 3.10.0；[PyPI](https://pypi.org/project/rapidocr/3.10.0/) | Windows universal wheel 27.3 MB | Apache-2.0 | 本机安装锁记录 wheel SHA-256 `2fc34e26cd0f48514804a94f8832283039c7334076bff60768b1fed9ad068050`；交接机须重新下载并比对 |
| ONNX Runtime CPU | 1.32.0；[PyPI](https://pypi.org/project/onnxruntime/1.32.0/) | CPython 3.13 / Windows x64 wheel 16.7 MB | MIT | 本机安装锁记录 wheel SHA-256 `c7f9aa98036ba2a47aa041a4a8c6d0a1f7bfe1bde44c131dcd15ce334f2f148d`；交接机须重新下载并比对 |
| RapidOCR model weights | RapidOCR default model registry | 未纳入交接包 | 每个模型随自身许可，需按模型清单复核 | 当前交接素材不含模型；当前项目未形成可信逐模型本机哈希清单 |
| MeloTTS 配音替换模块 | 开发中；源代码候选 0.1.2 | 模型权重未纳入交接包 | 模型/代码许可须逐项复核 | 开发机下载暂停状态记录保留在项目 `.local/tools/melotts/download-state.json`（不进入交接包） |
| MeloTTS 源码归档（暂停状态） | 0.1.2 / pinned commit `209145371cff8fc3bd60d7be902ea69cbdb7965a`；[GitHub](https://github.com/myshell-ai/MeloTTS) | 5,905,962 bytes | MIT | `3EDF1B2AB60E777691AB2EC5FBA837E278F60761C296BC5D753DA5AB8AB5754E`；仅保留在开发机，不入包 |
| MeloTTS 中文 checkpoint（暂停状态） | revision `af5d207a364ea4208c6f589c89f57f88414bdd16`；[Hugging Face](https://huggingface.co/myshell-ai/MeloTTS-Chinese) | 207,770,124 bytes，当前为 3 个已下载分片，未合并 | MIT | 完整模型预期 SHA-256 `A74E9EADFFFF065C75EB6DFA040EFA72CAD23E72CFEA70D39190BC174FB97093`；每片本机 SHA-256 记录于开发机 `download-state.json`，不入包 |
| multilingual BERT 权重（暂停状态） | revision `7cbf9a625e29989f6b9c6c2fa68234c304f7e38f`；[Hugging Face](https://huggingface.co/google-bert/bert-base-multilingual-uncased) | 672,247,920 bytes expected；当前一片未完成 | Apache-2.0 | 完整模型尚无可用 SHA-256；已下载分片本机 SHA-256 记录于开发机 `download-state.json`，不入包 |
| Python embeddable | 3.13.17；[Python.org](https://www.python.org/downloads/release/python-31317/) | `python.exe` 105,696 bytes；运行时目录不入包 | PSF-2.0 | `7C2FC2B303A4EE3CC14CC17B47BC6E8BCA98C78792EDD123B846A560DA44B203` |
| Eclipse Temurin JDK | 17.0.21.1+2；[Adoptium](https://adoptium.net/temurin/releases/?version=17) | `java.exe` 50,296 bytes；JDK 目录不入包 | GPL-2.0 + Classpath Exception | `5FB34863F076D9478F4B0E0C0501296323D07DCA7F3181C579A95FEA1F8408E6` |
| Apache Maven | 3.9.16；[Apache](https://maven.apache.org/download.cgi) | `mvn.cmd` 6,995 bytes；Maven 目录不入包 | Apache-2.0 | `5F9B8EAC523030CD9818DAA0EB337635E06137D0DA95A66A0A5425D668050E12` |
| Node.js | 22.23.5；[nodejs.org](https://nodejs.org/dist/v22.23.5/) | `node.exe` 87,077,704 bytes | MIT (Node.js project) | `247E9693D316DA9857E44990E5E11709F596F18112251B8026EC6EED80BDF38A` |
| npm | 与 Node.js 22.23.5 同目录 | `npm.cmd` 538 bytes | Artistic-2.0 / MIT components | `21B46C69AD6E2F231F02A9E120F4BA6C8E75FEF5A45637103002EAB99F888AB8` |
| MySQL Community Server | 8.4.13；[MySQL downloads](https://dev.mysql.com/downloads/mysql/) | `mysql.exe` 7,179,384 bytes；`mysqld.exe` 51,644,544 bytes；数据目录不入包 | GPL-2.0 | CLI `4617A66BF7509891D3A7BE522D78A141B1D4DC16936C5077DDF119F7DD264B88`；Server `7A976874EF3974D612081960B1C193C663B4434692B6257382352C587E367AD6` |

### Python依赖锁
`requirements-rapidocr.lock.txt` 固定 RapidOCR/OCR Python 环境所有直接与传递包版本及 PyPI wheel SHA-256；锁文件面向 Windows x64 / CPython 3.13。安装总空间受 wheel、ONNX OCR 模型和运行缓存影响，接收机应预留至少 1 GB；当前交接压缩包不含上述环境。Java Maven 依赖由 `backend/pom.xml` 约束，npm 依赖由 `frontend/package-lock.json` 完整锁定。

开发机上 Python、JDK、Maven、Node.js 和 MySQL 的便携工具链合计占用 **1,713,888,170 bytes**（2,950 个文件；MySQL 数据目录、应用构建缓存和模型未计入）。这些文件不在交接包内；接收机应以企业批准的运行时为准。

### 许可证提醒
FFmpeg 是 GPL 构建。对外分发或多人部署前需重新评估许可。源码交接不包含 FFmpeg/识别器可执行文件。MeloTTS 配音替换模块：开发中，模型权重未纳入交接包；不能以当前接口说明代表已验证的合成能力。
