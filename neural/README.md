# 少样本神经网络字形风格迁移（InkFont Studio 0.5.0）

本目录包含 0.5.0 的**离线神经网络风格迁移**训练与导出代码。它在 Web/PWA、Android APK、Windows 便携版与 Linux 桌面版中以 ONNX Runtime（浏览器内为 WASM，Python 后端为 onnxruntime）本地推理，**全程不联网**；未引入任何第三方预训练权重。

## 0.5.0 相对 0.4.0 的改动

| 项目 | 0.4.0 | 0.5.0 |
|---|---|---|
| 训练字体 | 16 个训练 + 3 个留出验证 | **53 个训练 + 10 个留出验证**（共 63 个开放许可字体，覆盖中文硬笔/毛笔/圆体、日文手写与 18 种拉丁手写体） |
| 输入 | 96×96 | **128×128**（内容字与参考字统一紧贴 104 px 居中） |
| 结构 | 条件 U-Net + 单一 112 维 FiLM | **内容 U-Net + 多尺度 AdaIN 参考统计 + 8×8 局部交叉注意力**（参考字在 64/32/16/8 四个尺度的通道均值/方差逐级调制解码器；4 个参考字的 8×8 特征图作为局部风格 token 被内容查询） |
| 参数量 / ONNX | 253,721 / 1,053,930 B | **548,013 / 2,372,542 B**（单文件、固定 batch=1，opset 17） |
| 损失 | BCE(pos_weight=2) + Dice | **BCE(不加正样本权重) + 0.45·Dice + 0.5·墨量比例 L1**，减少“一律写粗”的偏置 |
| 数据增强 | 内容与目标分别变换 | **内容与目标共享同一套随机仿射**（旋转 ±4°、切变 ±0.08、缩放 ±5%、平移 ±2%），参考字小幅独立抖动；目标与参考同步膨胀/腐蚀及参考噪声 |

## 模型

- `StyleTransferV3`（`neural/train_v3.py`）：
  - `RefStatsEncoder`：1→20→40→60→80 通道，在 64/32/16/8 分辨率输出均值/方差统计（仅使用标准卷积 + BatchNorm，不额外做会抹平笔宽差异的实例归一化）
  - 内容编码器 1→20→40→60→80→80（8×8 经 ResBlock）
  - **CrossAttn**：内容 8×8（64 个 token）对 4 个参考字的 8×8 局部特征（256 个 token）做 4 头注意力（d=64）
  - 解码器 4 级上采样 + 跳连，每级用同尺度参考统计做 FiLM 仿射，输出 1 通道 logits
  - 参数量 548,013
- 输入：`[1, 5, 128, 128]`；通道 0 为系统衬线字体（Noto Serif CJK SC）的内容字骨架，通道 1–4 为 4 个用户手写/字体参考字（不足 4 个重复使用）
- 输出：`[1, 1, 128, 128]`，sigmoid 后的字形概率图
- 导出：`web/offline/models/style_transfer.onnx`（单文件 2,372,542 字节，opset 17，batch=1）与 `style_transfer.json`（元数据）
- 推理后处理：128×128 概率图双线性上采样到 256×256 → σ=0.85 高斯平滑 → 阈值 0.5 → 二值化 → 描摹为矢量轮廓（保留孔洞、去小噪点并归一化到字框）

## 训练数据（63 个开放许可字体，字体文件不入库）

实际参与训练/验证的 63 个字体（`FONT_SPECS`）；`neural/fonts/` 中已有 65 个下载的 TTF（316 MB，`.gitignore` 忽略），另使用系统安装字体。**所有字体文件均未打包进仓库或客户端**，仅用于离线训练栅格化。

- **SIL OFL 1.1 —— Latin 手写体（18，全部训练）**：Architects Daughter、Bad Script、Covered By Your Grace、Gloria Hallelujah、Gochi Hand、Handlee、Indie Flower、Kalam（Regular/Light）、Marck Script、Mali、Nanum Pen Script、Neucha、Patrick Hand、Reenie Beanie、Sacramento、Itim、Sriracha（来自 Google Fonts）
- **SIL OFL 1.1 —— 中文/日文手写与书法体（43）**
  - 训练（35）：AR PL UKai CN、AR PL KaitiM GB（系统安装，Arphic Public License）、LXGW WenKai GB/TC、LXGW ZhenKai Slab GB、Xiaolai、Yozai、LXGW Marker Gothic、Iansui、Klee One（Regular/SemiBold）、Yuji Mai/Syuku/Boku、Yusei Magic、Kaisei Decol（Regular/Bold）、Hina Mincho、Kiwi Maru、Zen Kurenaido、Hachi Maru Pop、Potta One、New Tegomin、Zen Antique、ZCOOL XiaoWei、ZCOOL QingKe HuangYou、Zhi Mang Xing、Liu Jian Mao Cao、JasonHandwriting 1–7
  - 留出验证（10，训练时未见）：**Ma Shan Zheng、Long Cang、ZCOOL KuaiLe、JasonHandwriting 8、JasonHandwriting 9、Yomogi**（CJK/日文），**Caveat、Dancing Script、Shadows Into Light、Kalam Bold**（拉丁手写）
- 内容骨架字体：Noto Serif CJK SC Regular（系统安装，SIL OFL 1.1），不作为训练目标样式

每个训练字体采样 260 个字符（GB2312 一级常用字随机 + 全部 62 个 ASCII 字母数字），验证字体 120 个 CJK + 62 个 ASCII；所有字形按墨迹紧密裁剪并等比放大到 104×104，居中放入 128×128，留边 12 px。训练增强：内容与目标共享同一套仿射；参考字独立小幅抖动；25% 同步膨胀 1 px、35% 同步腐蚀 1 px（3×3 最大/最小池化）；参考图加 σ=0.02 高斯噪声；参考字数量在 1–4 个间随机重复。

## 复现

```bash
# 1) 训练（CPU 2 核，batch 12 / base 20 约 2 分钟/epoch，12 个 epoch 约 25 分钟）
python3 neural/train_v3.py --epochs 12 --steps-per-epoch 180 --batch 12 --base 20 \
  --lr 2.4e-3 --samples-per-font 260 --val-samples 120 \
  --cache /tmp/neural2/dataset_v2.pkl --out /tmp/neural3/style_transfer_v3.pt

# 2) 导出单文件 ONNX + 元数据并做数值一致性校验（max_abs_diff ≈ 4e-7）
python3 neural/export_onnx.py --ckpt /tmp/neural3/style_transfer_v3.pt \
  --out web/offline/models/style_transfer.onnx
```

依赖：`torch`、`onnx`、`onnxruntime`、`fonttools`、`pillow`、`numpy`、`scikit-image`（可选，评估用）。字体放到 `neural/fonts/` 或安装到系统；缺字体时 `FONT_SPECS` 中对应项会被跳过。

## 本次训练结果（2026-12-28）

- 训练：53 个字体、12 个 epoch（从 epoch 3 以 1.8e-3 cosine 续训，`batch_12 × 180 steps`），最佳 checkpoint 为 **epoch 5**（按验证 IoU@0.5 选择）；训练损失 0.48 → 0.41（续训第 12 轮最低 0.394）
- **同 10 个留出验证字体、同一评测脚本**（每风格 2×16 样本，阈值扫描 0.30–0.60）：
  - 0.4.0 旧模型：best IoU **0.3325** @th=0.50，Dice 0.4861，MAE 0.2537
  - 0.5.0 新模型：**IoU 0.3759** @th=0.50，Dice 0.5339，MAE 0.2045（相对 +13.1% IoU，MAE −19.4%）
- 逐风格 IoU（0.4.0 → 0.5.0）：Ma Shan Zheng 0.3202 → 0.3837；Long Cang 0.2554 → 0.3000；ZCOOL KuaiLe 0.5214 → 0.5311；JasonHandwriting 8 0.3021 → 0.3169；JasonHandwriting 9 0.3397 → 0.3443；Yomogi 0.3633 → 0.3550；Caveat 0.2810 → 0.3541；Dancing Script 0.2271 → 0.2602；Shadows Into Light 0.2573 → 0.3302；Kalam Bold 0.4574 → 0.5839
- 与 0.4.0 同样在 10 个留出风格上评测，新模型在 9/10 风格上 IoU 提升（Yomogi 略降），拉丁连笔/粗体与草书风格提升最明显；同样参数量级别（0.25M→0.55M）下，模型对笔宽差异的响应和笔画完整度好于旧模型
- 视觉对比图：`../InkFont-Studio-0.5.0-comparison.png`（项目目录）（每列同一字符，四组分别为 Ma Shan Zheng / JasonHandwriting 8 / ZCOOL KuaiLe / Kalam Bold，每组三行：target、0.4.0、0.5.0）

## 已知局限

- 仍然只是**小型离线模型**（548K 参数、128×128）：留出验证 IoU 约 0.3759，对极细的连笔/草书（Dancing Script、Long Cang）仍会写得偏粗或丢失连接；它保证的是“可辨认内容骨架 + 可见笔宽/倾斜/圆润度风格迁移”，不是照片级笔迹复刻
- 对粗笔/毛笔/圆体/Bold 效果明显；对极细硬笔会把笔画写得偏粗（`ink_pred/ink_target ≈ 1.4–2.0`），这是当前小模型容量的主要瓶颈
- 0.5.0 的本机客户端推理耗时与 0.4.0 同级（128×128、548K 参数，桌面 Python 单字约 19.4 ms），浏览器 WASM 约 65.4 ms/字（200 字批量约 13.1 s）
- 开源方案调研（0.5.0 前完成）：One-DM（代码 MIT，但模型权重限非商业且依赖扩散 VAE/ResNet OCR，体积与算力不适合离线客户端）、zi2zi（预训练 generator 仅 27 个固定字体，不是任意手写参考模型）、MX-Font（代码 MIT，但其 `modules.py` 源自 FUNIT 的 CC BY-NC-SA 4.0 部分，预训练权重 87 MB/22.8M 参数，移动端 WASM 不可行）。因此本轮不引入第三方权重，仍采用自训练的轻量模型。

## 训练脚本参数（`neural/train_v3.py`）

- `--epochs`、`--start-epoch`、`--steps-per-epoch`、`--batch`、`--base`（默认 20）
- `--samples-per-font`、`--val-samples`、`--val-batches`、`--cache`、`--rebuild`
- `--lr`、`--dice-weight`（0.45）、`--ink-weight`（0.5）、`--seed`
- `--resume`、`--out`、`--time-limit`、`--smoke`