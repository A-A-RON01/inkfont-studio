# 第三方组件与数据说明 / Third-Party Notices

InkFont Studio 的**源代码**以 MITNC-1.1 发布（见 `LICENSE`）。以下第三方组件/数据不包含在本仓库源码的许可授权范围内，它们各自遵循上游许可：

| 组件 | 用途 | 是否随仓库/离线包分发 | 许可 |
| --- | --- | --- | --- |
| [cjkvi-ids](https://github.com/cjkvi/cjkvi-ids) 的 `ids.txt`（源自 CHISE IDS） | 汉字 IDS 结构拆解（部件推广与位置形态） | **是**。离线完整表 `web/offline/ids.tsv`（88,937 条，2.1 MB）随仓库/离线包分发；`data/ids.tsv` 为本地下载副本（gitignore）；另有 72 条样例 `data/ids_sample.tsv`。完整声明见 [`data/IDS_NOTICE.md`](data/IDS_NOTICE.md)（离线包内 `web/offline/IDS_NOTICE.md`） | **GPLv2**（作为独立数据文件分发，不受主程序 MITNC 限制） |
| [PaddleOCR / RapidOCR](https://github.com/RapidAI/RapidOCR) 的 PP-OCRv6_rec_small 手写增强识别模型 | 照片字格的中文/英文/数字/假名/符号自动识别 | **离线包与 APK/桌面端内置** `web/offline/ocr/rec.onnx`（`PP-OCRv6_rec_small.onnx`，21 MB）与字典 `keys.txt`（18,708 字）；Python 后端通过 `onnxruntime` 直接加载同一模型 | Apache-2.0（PaddleOCR / RapidOCR 与 PP-OCRv6 模型） |
| InkFont Studio 自训练少样本风格迁移模型 | 用至多 4 个用户手写字参考，把系统骨架字迁移成用户笔迹（离线神经网络推理） | **是**。`web/offline/models/style_transfer.onnx`（2,372,542 字节，548,013 参数，128×128 输入、5 通道；多尺度 AdaIN + 8×8 局部交叉注意力 U-Net） | 训练权重随本项目以 MITNC-1.1 分发；仅用 53 个开放许可字体（10 个留出验证）自训练，未引入任何第三方预训练权重；字体清单/许可见 `neural/README.md`，字体文件不入库 |
| [ONNX Runtime Web](https://onnxruntime.ai/) 1.20.1 | 在浏览器/WebView 内用 WASM 运行 OCR 与神经网络风格迁移模型 | **是**。`web/offline/ocr/vendor/ort.wasm.min.js`、`ort-wasm-simd-threaded.wasm`、`ort-wasm-simd-threaded.mjs` | MIT（Copyright (c) Microsoft Corporation） |
| ONNX Runtime（Python，推理 OCR 与风格迁移 ONNX 模型）及其他 Python 依赖 | Python 后端/桌面服务模式的推理 | 否，通过 pip 自动安装 | MIT / 其他开源许可（见各包） |
| Tesseract OCR（可选外部命令兜底，仅后端模式） | PP-OCRv6 不可用时照片字格识别兜底 | 否，需用户自行安装 | Apache-2.0 |
| 系统回退字体（如 Noto Sans/Serif CJK、微软雅黑、苹方、文泉驿等） | 导出字体时补全未手写字符的基础轮廓（神经网络/参数化风格迁移的内容骨架与原样回退） | 否，运行期读取设备本机字体（离线模式通过 Canvas 2D 读取） | 各字体自身许可（如 SIL OFL-1.1） |
| Python 依赖（FastAPI、uvicorn、fontTools、OpenCV、NumPy、Pillow、httpx 等） | 可选的 Python 后端/桌面服务/测试 | 否，通过 pip 安装 | 各项目自身许可（MIT/BSD/Apache 等） |

## 离线包内置资产清单

| 文件 | 大小 | 许可 |
| --- | --- | --- |
| `web/offline/ids.tsv` / `ids_sample.tsv` | 2.1 MB / 2 KB | GPLv2（cjkvi-ids / CHISE） |
| `web/offline/ocr/rec.onnx` | 21 MB | Apache-2.0（PaddleOCR PP-OCRv6_rec_small 手写增强） |
| `web/offline/ocr/keys.txt` | 240 KB（18,708 字） | Apache-2.0（随 PP-OCRv6 模型 metadata 提供） |
| `web/offline/models/style_transfer.onnx` / `.json` | 2.37 MB | 本项目自训练权重（548,013 参数，128×128，无第三方权重），MITNC-1.1 |
| `web/offline/ocr/vendor/*` | 约 11 MB（wasm）/ 73 KB（js+mjs） | MIT（ONNX Runtime Web 1.20.1） |
| `web/offline/charsets.js` | 217 KB | 随主程序 MITNC-1.1 |

## 关于导出的字体文件

- 用户自己手写、拍摄、微调或由部件合成的字形，其权利归用户所有；本仓库的 MITNC-1.1 许可不强制适用于用户产出的字体成品（是否附带相同许可由用户自行决定）。
- 「神经网络风格迁移」「参数化风格兜底」和「系统回退」会用运行设备上的系统基础字体（如 Noto CJK，SIL OFL）生成内容骨架：默认开启风格迁移时，补全字形由系统基础字形经神经网络/参数化迁移而来，导出的字体成品在商用/再分发前请自行核对基础字体的许可；若关闭回退与风格补全，则只打包用户手写、照片与部件合成字形。
- 风格迁移模型为本项目从零自训练（53 个训练字体 + 10 个留出验证字体，均为 SIL OFL 1.1 或 Arphic Public License，仅用于训练栅格化、不随包分发）；未使用 One-DM、zi2zi、MX-Font 等第三方权重（其中 One-DM 权重限非商业、MX-Font 部分源自 FUNIT 的 CC BY-NC-SA 4.0，均不适合本项目的 MITNC-1.1 分发）。
- PP-OCRv6 模型仅在设备本地推理用户上传的照片，不会上传到任何服务器；其 Apache-2.0 许可不影响本仓库源码采用的 MITNC-1.1。
- GPLv2 数据文件与主程序是独立作品，聚合分发不改变各自许可；再分发离线包请保留 `THIRD_PARTY_NOTICES.md`、`IDS_NOTICE.md` 与 GPLv2 文本。
- `scripts/demo.py` 生成的演示字体（`examples/InkFont-Demo-Regular.*`）由仓库内的简笔部件演示数据生成，随本仓库以 MITNC-1.1 分发。
