# 第三方组件与数据说明 / Third-Party Notices

InkFont Studio 的**源代码**以 MITNC-1.1 发布（见 `LICENSE`）。以下第三方组件/数据不包含在本仓库源码的许可授权范围内，它们各自遵循上游许可：

| 组件 | 用途 | 是否随仓库分发 | 许可 |
| --- | --- | --- | --- |
| [cjkvi-ids](https://github.com/cjkvi/cjkvi-ids) 的 `ids.txt`（源自 CHISE IDS） | 汉字 IDS 结构拆解（部件推广） | **否**。仓库仅带 72 条手写样例 `data/ids_sample.tsv`；完整表由 `scripts/download_ids.py` 在运行时下载到 `data/ids.tsv`（已被 `.gitignore` 忽略） | GPLv2（上游数据） |
| [RapidOCR](https://github.com/RapidAI/RapidOCR) (`rapidocr_onnxruntime`) 及内置 PP-OCRv4 检测/识别/方向模型 | 照片字格的中文/英文/数字自动识别（默认 OCR 引擎，本地离线） | 否，通过 pip 安装 `rapidocr_onnxruntime`，模型随 pip 包内置（约 16 MB） | Apache-2.0（RapidOCR 与 PP-OCRv4 模型） |
| ONNX Runtime、Pyclipper、Shapely 等 RapidOCR 依赖 | 本地 OCR 推理与后处理 | 否，通过 pip 自动安装 | MIT / 其他开源许可（见各包） |
| Tesseract OCR（可选外部命令兜底） | RapidOCR 不可用时照片字格字符识别兜底 | 否，需用户自行安装 | Apache-2.0 |
| 系统回退字体（如 Noto Sans/Serif CJK、文泉驿等） | 导出字体时补全未手写字符的兜底轮廓 | 否，运行期读取本机字体 | 各字体自身许可（如 SIL OFL-1.1） |
| Python 依赖（FastAPI、fontTools、OpenCV、NumPy、Pillow、httpx 等） | 运行后端 | 否，通过 pip 安装 | 各项目自身许可（MIT/BSD/Apache 等） |

## 关于导出的字体文件

- 用户自己手写、拍摄、微调或由部件合成的字形，其权利归用户所有；本仓库的 MITNC-1.1 许可不强制适用于用户产出的字体成品（是否附带相同许可由用户自行决定）。
- 「本地 AI 风格补全」和「系统回退」会用运行机器上的系统基础字体（如 Noto CJK，SIL OFL）生成轮廓：默认开启本地风格补全时，补全字形由系统基础字形经风格迁移而来，导出的字体成品在商用/再分发前请自行核对基础字体的许可；若关闭回退与风格补全，则只打包用户手写、照片与部件合成字形。
- RapidOCR 的 PP-OCRv4 模型仅在本地推理用户上传的照片，不会上传到任何服务器；其 Apache-2.0 许可不影响本仓库源码采用的 MITNC-1.1。
- `scripts/demo.py` 生成的演示字体（`examples/InkFont-Demo-Regular.*`）由仓库内的简笔部件演示数据生成，随本仓库以 MITNC-1.1 分发。
