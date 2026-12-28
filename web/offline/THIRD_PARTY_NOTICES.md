# 第三方组件与数据声明（离线模式）

InkFont Studio 主程序采用 MITNC-1.1 许可（Source-Available，非 OSI 开源）。离线模式随包内置以下独立组件/数据，它们保留各自的上游许可，不因随主程序分发而改为 MITNC：

| 组件（离线路径） | 用途 | 许可 / 来源 |
|---|---|---|
| `ids.tsv`、`ids_sample.tsv`（cjkvi-ids 衍生 CHISE IDS 数据） | 汉字 IDS 部首拆解，用于部件推广与位置形态合成 | **GPLv2**（cjkvi-ids / CHISE IDS Database）；作为独立数据文件分发，详见同目录 [`IDS_NOTICE.md`](IDS_NOTICE.md)（仓库内 `data/IDS_NOTICE.md`） |
| `ocr/rec.onnx`（PP-OCRv4 中文识别模型，约 10.8 MB） | 离线手写/印刷单字识别 | Apache License 2.0（PaddleOCR / RapidOCR 分发的 `ch_PP-OCRv4_rec_infer.onnx`） |
| `ocr/keys.txt`（6623 个字符字典） | OCR CTC 解码字典 | Apache License 2.0（随 PP-OCRv4 模型提供） |
| `ocr/vendor/ort.wasm.min.js`、`ort-wasm-simd-threaded.wasm`、`ort-wasm-simd-threaded.mjs` | ONNX Runtime Web 1.20.1（WASM 推理引擎） | MIT License，Copyright (c) Microsoft Corporation |
| `charsets.js` | 字符集索引（拉丁/中文标点/假名/GB2312/GBK/CJK/全量） | 由本项目脚本基于 Unicode 码位与公开字符集范围生成，随主程序 MITNC-1.1 |

说明：

1. MITNC-1.1 是“MIT + No Capture”许可（禁止用于抓取/训练通用 AI 模型；**不是**“禁止商用”的 NC 条款）。全文见仓库根目录 `LICENSE`。
2. 第三方源码/数据/模型二进制均未修改；GPLv2 数据文件与主程序独立分发，若再分发离线包请保留本声明与 GPLv2 文本。
3. 本地 AI 风格补全与系统回退会读取设备上的系统字体（如 Noto CJK、微软雅黑、苹方）；导出的字体若包含系统字体轮廓，再分发时请自行核对该系统字体许可。
