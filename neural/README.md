# 少样本神经网络字形风格迁移（InkFont Studio）

本目录包含 0.4.0 新增的**离线神经网络风格迁移**的训练与导出代码。它取代了 0.3.0 中基于 SDF/统计参数的“AI 补全”，在 Web/PWA、Android APK、Windows 便携版与 Linux 桌面版中均以 ONNX Runtime（浏览器内为 WASM，Python 后端为 onnxruntime）本地推理，**全程不联网**。

## 模型

- 结构：轻量条件 U-Net（`StyleTransferNet`，base=20，6 层编码/解码，253,721 参数）
- 输入：`[N, 5, 96, 96]`，通道 0 为系统衬线字体的内容字骨架；通道 1–4 为至多 4 个用户手写字参考（不足 4 个时重复使用；训练时覆盖 1–4 个参考字）
- 输出：`[N, 1, 96, 96]`，用户笔迹风格的字形概率图（sigmoid）
- 导出：`web/offline/models/style_transfer.onnx`（单文件 1,053,930 字节，opset 17）与 `style_transfer.json`（元数据）
- 推理后处理：96×96 概率图双线性上采样到 256×256 → σ=0.85 高斯平滑 → 阈值 0.6 → 二值化 → 描摹为矢量轮廓（保留孔洞、去除小噪点并归一化到字框）

## 训练数据

训练字形由本机/下载的开放许可字体即时栅格化（96×96，内容字紧贴 80×80 放入 96×96 字框），不使用任何版权字体文件入库。每轮从每个字体取约 195 个字符（含 GB2312 一级常用字与 ASCII/数字），并做旋转/切变/缩放/位移、参考字独立抖动、笔画膨胀/腐蚀、参考噪声等增强。

| 字体 | 来源/许可（请以发布时上游为准） | 用途 |
|---|---|---|
| Noto Serif CJK SC Regular/Bold、Noto Sans CJK SC Regular/Bold | SIL OFL 1.1（系统安装） | 训练；其中 Noto Serif CJK SC Regular 为内容骨架字体 |
| AR PL UKai CN、AR PL KaitiM GB、AR PL UMing CN | Arphic Public License（系统安装） | 训练 |
| WenQuanYi Zen Hei | GPLv2 + 字体嵌入例外（系统安装） | 训练 |
| LXGW WenKai TC、ZCOOL XiaoWei、ZCOOL QingKe HuangYou、Zhi Mang Xing、Liu Jian Mao Cao、Yuji Boku、Zen Kurenaido、Hachi Maru Pop | Google Fonts，SIL OFL 1.1（下载至 `neural/fonts/`，不入库） | 训练 |
| Ma Shan Zheng、Long Cang、ZCOOL KuaiLe | Google Fonts，SIL OFL 1.1（`neural/fonts/`，不入库） | **留出验证**（训练时未见） |

下载字体只需放到 `neural/fonts/`（`*.ttf` 已被 `.gitignore` 忽略）；缺少时训练脚本会自动使用系统已有字体子集。

## 复现

```bash
# 训练（CPU 约 2 分钟/epoch；CPU 2 核约 20 分钟跑完 12 epochs）
python3 neural/train_style_transfer.py --epochs 12 --samples-per-font 180 --val-samples 120 \
  --batch 16 --base 20 --out /tmp/neural/style_transfer.pt

# 导出单文件 ONNX + 元数据并做数值一致性校验（max_abs_diff ≈ 3e-7）
python3 neural/export_onnx.py --ckpt /tmp/neural/style_transfer.pt \
  --out web/offline/models/style_transfer.onnx
```

依赖：`torch`、`torchvision`、`onnx`、`onnxscript`、`onnxruntime`、`fonttools`、`pillow`、`numpy`。

## 本次训练结果

- 16 个训练字体 + 3 个留出验证字体；12 epochs，batch 16，Adam lr 1.2e-3 cosine，损失 `0.55·BCE(pos_weight=2)+0.45·(1−Dice)`
- 最终模型（epoch 12）：验证集（Ma Shan Zheng / Long Cang / ZCOOL KuaiLe，3×3×16 样本）像素 IoU **0.3695**，MAE **0.2578**；在留出字体上能观察到笔宽、倾斜、圆润/毛笔等风格的明显变化（见 `docs/screenshots` 或本地测试预览）
- 浏览器推理（ONNX Runtime WASM，单线程）：3 字补全 0.4 s（含首次模型加载）；200 字批量补全 7.9 s（约 40 ms/字，199/200 走神经网络，1 字因输出塌缩回退参数化风格）
- 已知局限：验证 IoU 仍不高，生成笔画偏粗；对极细手写体可能笔画粘连；可通过 `--pos-weight` 调整再训练，或在 `web/offline/style.js` / `fontstudio/stylefill.py` 中调整阈值（当前 0.6）。

## 训练脚本参数

- `--epochs`、`--batch`、`--base`、`--samples-per-font`、`--val-samples`、`--val-batches`、`--steps-per-epoch`
- `--lr`、`--pos-weight`（BCE 正样本权重）、`--dice-weight`、`--resume`、`--out`
