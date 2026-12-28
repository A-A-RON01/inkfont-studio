# IDS 数据来源与许可声明（`ids.tsv`）

`data/ids.tsv`（离线随包副本：`web/offline/ids.tsv`；精简样例：`data/ids_sample.tsv` / `web/offline/ids_sample.tsv`）是汉字表意文字描述序列（Ideographic Description Sequence, IDS）数据表，用于把汉字拆解为部首/部件并在离线引擎中做位置形态合成。

## 来源

- 上游项目：**cjkvi-ids** — <https://github.com/cjkvi/cjkvi-ids>
- 上游文件：`ids.txt`（约 88,939 行，含 `# Copyright (c) 2014-2017 CJKVI Database / Based on CHISE IDS Database` 文件头）
- 更上游：**CHISE IDS Database**（CHISE Project）— <https://www.chise.org/ids/> / <https://gitlab.chise.org/CHISE/ids>
- 本仓库中的 TSV 由上游 `ids.txt` 转换而来：每行 `U+XXXX<TAB>字符<TAB>IDS 表达式`，保留原版权头与全部条目，未改变拆解内容。

## 许可

- `ids.txt` 派生自 CHISE 项目，按其条款以 **GNU General Public License v2.0（GPLv2）** 分发；cjkvi-ids 其余数据亦为 GPLv2。
- GPLv2 全文：<https://www.gnu.org/licenses/old-licenses/gpl-2.0.html>
- 因此 `ids.tsv` / `ids_sample.tsv` 作为**独立的数据文件**遵循 GPLv2，**不受**本项目主程序的 MITNC-1.1 许可约束；主程序源码作为独立作品仍按 MITNC-1.1 分发。二者随安装包/仓库聚合分发，不改变各自许可。
- 再分发本数据文件时请保留本声明、上游版权头与 GPLv2 文本，并提供对应源码（即上游 `ids.txt` 或本仓库的等价副本）。

## 离线包内的位置

- `web/offline/ids.tsv`：完整 88,937 条有效拆解（2.1 MB），供离线 IDS 部件合成使用。
- `web/offline/ids_sample.tsv`：72 条精简样例，仅在完整表加载失败时回退。
- `web/offline/IDS_NOTICE.md`：本声明的离线副本。

## 与 RapidOCR / ONNX Runtime 等其它第三方组件的关系

其它第三方组件（PP-OCRv4 识别模型、ONNX Runtime Web、Tesseract 可选后端等）各自保留上游许可，见仓库根目录 `THIRD_PARTY_NOTICES.md` 与 `web/offline/THIRD_PARTY_NOTICES.md`。
