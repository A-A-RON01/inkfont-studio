# 第三方组件与数据声明（离线模式）

InkFont Studio 主程序采用 MITNC-1.1 许可（Source-Available，非 OSI 开源）。离线模式随包内置以下独立组件/数据，它们保留各自的上游许可，不因随主程序分发而改为 MITNC：

| 组件（离线路径） | 用途 | 许可 / 来源 |
|---|---|---|
| `ids.tsv`、`ids_sample.tsv`（cjkvi-ids 衍生 CHISE IDS 数据） | 汉字 IDS 部首拆解，用于部件推广与位置形态合成 | **GPLv2**（cjkvi-ids / CHISE IDS Database）；作为独立数据文件分发，详见同目录 [`IDS_NOTICE.md`](IDS_NOTICE.md)（仓库内 `data/IDS_NOTICE.md`） |
| `ocr/rec.onnx`（PP-OCRv6_rec_small 手写增强识别模型，约 21 MB） | 离线手写/印刷单字识别（CASIA-HWDB 真实手写行实测 CER 2.55%） | Apache License 2.0（PaddleOCR / RapidOCR 分发的 `PP-OCRv6_rec_small.onnx`） |
| `ocr/keys.txt`（18,708 个字符字典，含中文/英文/数字/假名/符号） | OCR CTC 解码字典 | Apache License 2.0（随 PP-OCRv6_rec_small 模型 metadata 提供） |
| `models/style_transfer.onnx`、`models/style_transfer.json`（约 1.0 MB，253,721 参数） | 离线少样本神经网络字形风格迁移（输入 96×96 内容字+4 个手写参考字，输出同风格字形概率图） | 本项目用开放许可字体自训练的权重，随主程序以 MITNC-1.1 分发（训练字体清单见 `neural/README.md`） |
| `ocr/vendor/ort.wasm.min.js`、`ort-wasm-simd-threaded.wasm`、`ort-wasm-simd-threaded.mjs` | ONNX Runtime Web 1.20.1（WASM 推理引擎） | MIT License，Copyright (c) Microsoft Corporation |
| `charsets.js` | 字符集索引（拉丁/中文标点/假名/GB2312/GBK/CJK/全量） | 由本项目脚本基于 Unicode 码位与公开字符集范围生成，随主程序 MITNC-1.1 |

说明：

1. MITNC-1.1 是“MIT + No Capture”许可（禁止用于抓取/训练通用 AI 模型；**不是**“禁止商用”的 NC 条款）。全文见仓库根目录 `LICENSE`。
2. 第三方源码/数据/模型二进制均未修改；GPLv2 数据文件与主程序独立分发，若再分发离线包请保留本声明与 GPLv2 文本。
3. 神经网络风格迁移与系统回退会读取设备上的系统字体（如 Noto CJK、微软雅黑、苹方）作为内容骨架；导出的字体若包含系统字体轮廓，再分发时请自行核对该系统字体许可。
