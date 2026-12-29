# InkFont Studio · 手写字体工坊

把亲手写的字变成可安装的电脑字体：支持中英文、数字、假名、韩文、西里尔、希腊与欧洲语字符集，支持数位板 / Apple Pencil / 安卓笔压感，照片 OCR 识别成字并矢量化，手动微调，少量手写通过 **IDS 部首位置形态推广 + 少样本神经网络风格迁移** 补全字库，一字多形随机（`rand` / `calt`），并保留笔画方向与笔锋动态。

**0.8.0 是安全审核与创作工具增强版（完全离线、MITNC-1.1）**：① 本地服务安全加固（Origin/Host 校验防 CSRF 与 DNS rebinding、可选 Token 鉴权、请求体上限）；② 图片解压炸弹与网格切分 DoS 防护、全链路参数与轮廓清洗、TTF 轮廓 int16 溢出与 `upm` 设置生效修复；③ 并发写锁 + 原子写入 + `.bak` 回退保护；④ 四项新功能：工程备份/恢复/重命名、手写参考底字、实时字样试排室、缺字清单与整库书写队列（20000 字上限 + 窗口化渲染）；⑤ 深度修复离线 `coverage` 参数错位、离线笔画方向反转 404、IndexedDB 写失败静默丢字、斜杠 `/` 字符无法保存等核心缺陷。

**0.7.0 引入了多语言与扩展字符集能力**：：① 界面本地化：内置简体中文、繁體中文、English、한국어、Español、Français、Deutsch、Русский 共 8 种，并提供「自定义语言」编辑器（导入/导出 JSON 模板、离线保存、刷新持久化），可让作者接入任意语种；② 字体与字符集扩展：新增拉丁扩展、西里尔、希腊、日文（JIS X 0208 汉字 + 假名）、韩文（KS X 1001 音节 + 字母）、欧洲综合 6 个字符集，共 13 个可选字符集；③ 界面与 OCR / 字符集提示、动态文案均随语言切换，Service Worker 缓存升级到 `inkfont-shell-v10`。

**0.6.0 是使用体验、精准度与 UI 升级版（完全离线）**：沿用 0.5.0 重新训练并通过公平评测的神经网络模型（128×128、多尺度 AdaIN + 局部交叉注意力 U-Net）与 PP-OCRv6 离线 OCR；重做桌面工作区与移动端导航，补充手写撤销/重做/防抖/格线，照片低置信度复核筛选，AI 参考字可视化与可持久化笔画阈值，微调居中/适配/方向键微调，导出前覆盖就绪度与部件推广覆盖环。

- 版本：`0.8.0`（Android versionCode 8，iOS build 8；最新 Release 记录见下文 0.7.0 发版历史）
- 主程序许可：**MITNC-1.1**（MIT + No Capture，详见 `LICENSE`；**不是**禁止商用的 NC 条款）
- 仓库地址：<https://github.com/A-A-RON01/inkfont-studio>（公开仓库；`0.7.0` 已推送并发布）
- GitHub Release（最新）：[v0.7.0](https://github.com/A-A-RON01/inkfont-studio/releases/tag/v0.7.0)（macOS Apple Silicon / Intel、iOS 未签名 IPA、iOS Simulator）
- 历史版本：[v0.6.0](https://github.com/A-A-RON01/inkfont-studio/releases/tag/v0.6.0)
- 离线缓存：Service Worker `inkfont-shell-v10` 预缓存 29 项（含 OCR 21 MB + 神经模型 2.37 MB + ORT WASM + 完整 IDS + 多语言数据）

## 〇、0.8.0 安全审核、实用新功能与深度修复

### 1. 四项新功能

- **工程备份 / 恢复 / 重命名**（侧栏项目栏「⋯」按钮）：导出完整 `.inkfont.json` 工程（包含每一笔原始笔画、压感、笔顺方向、全部变体与项目设置，而不只是编译后的 TTF 轮廓）；从 JSON 恢复时强制分配**新项目 ID** 绝不覆盖现有项目，并做全字段清洗，重名时自动追加「副本」「副本 2」便于区分；移动端支持调用系统分享面板直接「存储到文件」。接口：`GET /api/projects/{pid}/export`、`POST /api/projects/import`（服务端与纯离线 IndexedDB 引擎均支持）。
- **手写参考底字**：手写画布上方新增开关、深浅（浓度 6%–40%）与宋体 / 黑体 / 楷体风格选择，在半透明米字格下显示当前字的参考字形便于临摹间架结构；偏好保存在本地，切换项目不丢失。
- **实时字样试排室（顶栏「字样预览」）**：不生成 TTF，直接用手写轮廓实时排版，验证整段文字的视觉效果与「一字多形」随机变体。支持横排（固定 1600px 宽自动折行）与**传统竖排（从右到左列排，满列自动折列且不漏字）**、10 种语言示例文本、字号/字距/行距调节、未写字虚线框（空格不标框）与浅色占位、宣纸米白 / 纯白 / 墨底反白三种纸张底色，一键导出高清 PNG。
- **缺字清单与整库书写队列**（导出页「导出范围覆盖检查」卡片）：下载缺字清单 `.txt`（带注释头）、一键「去手写未写字 →」、从 `.txt`/`.json` 导入自定义字符清单到书写队列（忽略 `#` 注释行并去重）。修复「载入未写字」原先最多只载入 50 字的截断问题，队列上限提升至 **20000 字**，并对队列 chips 做窗口化渲染（当前字前后窗口，数千字队列在手机上也不卡顿）。

### 2. 安全与可靠性审核修复摘要

- **本地服务安全**（`fontstudio/security.py`）：移除 `CORS allow_origins=["*"]`，默认仅放行回环来源、`capacitor://localhost` 等 App 容器来源与 `INKFONT_ALLOWED_ORIGINS`；回环监听时强制校验 `Host` 防 DNS rebinding；支持 `INKFONT_API_TOKEN` 令牌鉴权与 `INKFONT_MAX_BODY_MB` 请求体大小限制（默认 64 MB）；API 响应统一 `cache-control: no-store`。
- **DoS 与输入边界**：照片网格 `rows`/`cols` 限 1–200 且总格数 ≤ 10000（消除除零 500 与超大网格 OOM）；解码前解析图片头部像素数，超过 4000 万像素直接拒绝防解压炸弹，超大图等比缩至长边 2400 保证切分 bbox 与轮廓坐标系一致；每项目服务端上传缓存限 10 张。所有笔画/轮廓/变换参数过滤 `NaN`/`Infinity` 并限制范围。
- **字体构建正确性**：TTF `upm` 真实读取项目设置（256–4096，Python 与离线 JS 双端），`head`/`hhea`/`OS/2` 指标随 `upm` 比例设置，点坐标约束防止 `glyf` 16 位 delta 溢出回绕损坏字形。
- **存储并发与离线落盘**：后端项目级可重入锁 + `mutate_project` 原子读改写 + `.bak` 自动回退；删除项目同时清理字体目录。离线 IndexedDB 写入失败明确抛错不再静默丢字、同项目串行写入、删除失败不再导致刷新后项目“复活”。
- **核心功能 bug 修复**：
  - 离线 `/coverage` 路由误把正则捕获的项目 ID（`m[1]`）当成 `charset` 传入统计函数，导致离线「载入未写字」只载入项目 ID 里的几个字母（如 `p1a6890bd`）、覆盖进度统计全错——已修复并加严格防回归测试。
  - 离线 `/variants/{vid}/reverse` 条件嵌套错误导致「反转笔画方向」永远 404——已拆出独立路由分支并实测通过。
  - 斜杠 `/` 字符在 URL 路径中变成路径分隔符导致手写保存返回 405——前后端与离线引擎统一支持 `/` 二次编码与单字符安全解码，`/`、`%`、`\`、`?` 均可正常建档与导出。
  - 多语言自动翻译跳过单字符文本节点（仅显式 `data-i18n` 可翻译单字），彻底防止部首按钮、字格标签误撞词典被替换。

## 〇、0.7.0 多语言能力

### 1. 界面语言（8 种内置 + 自定义）

- 顶栏右侧语言下拉：`简体中文`、`繁體中文`、`English`、`한국어`、`Español`、`Français`、`Deutsch`、`Русский`，首次访问按 `localStorage → navigator.language → 中文/英文` 自动选择，切换即时生效并记忆。
- 覆盖侧栏导航、顶部状态栏、手写/照片识别/部件推广/AI 补全/微调/导出 6 个页面、全部弹窗、占位符、按钮 title/aria-label、动态状态提示；字符集名称与 OCR 说明也随语言更新。
- **自定义语言**：下拉选「+ 自定义语言」，填写语言名与 2–12 位代码（如 `it` / `pt` / `ja`），编辑 `{中文源串: 译文}` JSON；支持下载模板、导入 JSON、编辑已有自定义语言、删除，保存于 `localStorage['inkfont.customLangs']`，刷新后仍生效；空译文自动回退英文。
- 中文源串共 657 条 × 7 个目标语言；技术术语人工校准，长帮助段落为离线 Argos Translate 草稿 + 术语表覆盖（简体→英文→各语种），不联网、无外部服务。

### 2. 字体字符集与 OCR 说明

| 新增字符集 id | 名称 | 字符数 | 说明 |
|---|---|---|---|
| `latin_ext` | 欧洲拉丁（Latin-1 / Extended-A/B / Additional） | 793 | 覆盖西欧、中欧、北欧、土耳其等拉丁扩展字符 |
| `cyrillic` | 西里尔字母 | 506 | 俄语、乌克兰语、保加利亚语等 |
| `greek` | 希腊字母 | 345 | 希腊语字母与多调扩展 |
| `japanese` | 日文（平假名 / 片假名 / JIS X 0208 汉字） | 7,261 | EUC-JP 解出的 JIS X 0208 字符 + 假名 |
| `korean` | 韩文（KS X 1001 音节 + 字母） | 2,949 | 2350 个常用音节 + 兼容字母 |
| `european` | 欧洲综合（Latin Extended + Greek + Cyrillic） | 1,546 | 欧洲多语种快速选择 |

- 原有 `latin`、`cjk_punct`、`kana`、`gb2312`、`gbk`、`cjk`、`all` 保持兼容。
- **OCR 如实边界**：内置 PP-OCRv6 字典（18,708 字）覆盖中文、英文、数字、欧洲拉丁扩展、希腊字母与日文假名/汉字，但**不含韩文与西里尔字母**；韩文与西里尔可通过手写、AI 补全、模板预填与手动填字完成。界面 OCR 说明已同步标注。

## 一、0.6.0 改了什么（针对“大幅提高使用体验、精准度、UI”）

| 方向 | 0.5.0 | 0.6.0（本次） | 实测 / 说明 |
|---|---|---|---|
| 工作区框架 | 深色侧栏 + 每页大段说明；960 高桌面写画布保存按钮在首屏外 | 顶部粘性状态栏（步骤、离线状态、字库覆盖、使用说明、快捷导出）；侧栏新增**覆盖进度环**（手写 / 部件 / 神经 / 缺字）与变体数；说明收进可展开“详细说明”；收紧版式后 **1440×960 首屏完整看到画布、工具与保存按钮** | 截图对比见 `InkFont-Studio-0.6.0-comparison.png` |
| 移动端 | 顶部横向导航需横滑、画布占满首屏、主操作不可见 | ≤940px 改为 **6 项固定底部导航**（图标 + 中文 + 安全区），顶部精简品牌/项目栏；手写页新增**悬浮“保存字形”按钮**（仅手写页显示）；移动端隐藏冗余提示 | 390×844 实测离线截图与自动点击保存通过 |
| 手写精准度 | 仅撤销、固定米字格、无轨迹防抖、笔数不显示 | 新增**重做**（`Ctrl+Y` / `Ctrl+Shift+Z`）、**格线选择**（米字 / 田字 / 空白，localStorage 记忆）、**鼠标/手指防抖**（EMA 平滑，触控笔保持原始采样）、笔数实时显示；撤销/重做栈保留笔锋与压感点 | 离线 E2E：落笔 1 笔 → 撤销 0 → 重做 1 → 保存成功 |
| 照片识别复核 | 只有字符格，低置信度无法筛选 | 顶部复核进度条“已填 x/y · 可导入 n 格”；**全部 / 低置信 / 未填** 筛选 chips 与计数；OCR 置信度 <85% 的字格标黄；**Enter 确认并跳到下一格**，已核对后显示“已核对”并移出低置信告警 | 离线 OCR 合成手写页 6/6 识别（97–100%）；模拟 2 个低置信格可筛出，Enter 核对后计数与告警同步更新 |
| AI 补全可控性 | 参考字只显示数量；阈值硬编码 0.5 | 展示实际送入网络的 1–4 个**手写参考字缩略图**；新增**笔画精细度滑块 0.40–0.60（默认 0.50）**，保存到项目设置并同时生效于 JS/Python 双端神经迁移 | 设置持久化与 0.35–0.65 边界钳制 pytest 通过；离线补全“清 水”2/2 神经迁移 |
| 微调精度 | 仅滑块，难以判断字形位置 | 画布实时显示**绿色包围盒 + 中心十字**与“宽/高/中心/范围”读数；新增**居中**、**适配字号（等比缩放到 0.84 安全区并居中）**；画布可聚焦，**方向键每次移动 0.005（Shift 0.01）** | 离线 E2E：适配与方向键修改 dx 成功，重置/保存兼容 |
| 导出就绪度 | 生成后才知道缺多少字 | 导出前显示当前字库**覆盖百分比 + 手写/部件/神经/缺字明细 + 进度条**；缺口可一键跳到 AI 页对应字库 | 覆盖 `3 / 7808` 与导出 4 字 0 缺失一致 |

### 精准度专项审计（如实记录）

本轮先测量再决定是否改模型，避免“为了改而改”导致回退：

- **OCR 输入尺寸扫描**（8 个 CJK 手写字库、760 样本、按应用当前单字切块）：输入宽 W=48 准确率 **94.74%**（conf 0.957）最高；W=64 94.61%、W=96 93.95%、W=128 94.34%、W=160 93.42%、W=256 91.32%、W=320 87.76%。**保持 48×48 正方形输入，不改宽**。
- **OCR 边距/对比度扫描**（1,040 样本）：padfrac 0.05/0.10 91.44%、0.15 92.12%、**0.18（当前实现）91.83%**、0.22 91.44%、0.28 91.15%、0.35 90.48%；对比度 1.15/1.3/1.5 降至 91.25/90.96/90.77%。0.15 与 0.18 差异在样本波动范围内，**保留当前 18% 边距与不做对比增强**，精准度提升放在人工复核流程。
- **神经风格多参考集成**（2 组各 4 参考平均，6 个有效风格）：单参考 IoU 0.3888 / MAE 0.2232，双集成 0.3855 / 0.2218，互有升降且耗时翻倍，**不采用集成**。
- **阈值扫描（0.5.0 模型）**：0.30 IoU 0.3624、0.35 0.3682、0.40 0.3724、0.45 0.3749、**0.50 0.3759 最佳**、0.55 0.3753；阈值越高笔画越细。因此把阈值做成项目级可调项，默认仍为最优的 0.50。
- 结论：**0.6.0 不改动 0.5.0 已评测的最优模型与 OCR 预处理**；精准度收益来自可调阈值、低置信度复核、实时包围盒与居中/适配工具。

## 二、核心能力对照表

| 需求 | 状态 | 实现 / 验证 |
|---|---|---|
| 中英文、数字及其他主流字体 | ✅ | 0.7.0 字符集含 GB2312 / GBK / CJK / 拉丁 / 拉丁扩展 / 西里尔 / 希腊 / 日文 JIS X 0208 / 韩文 KS X 1001 / 欧洲综合 / 自定义字符；导出 TTF/WOFF 使用纯 JS TrueType + GSUB 构建器 |
| Android / iOS / Windows / macOS | ✅ Android / ✅ macOS（arm64 + x86_64）/ ⚠️ iOS 未签名构建 / ⚠️ Windows 便携版 | Android APK、macOS `.app`（Apple Silicon + Intel）与 iOS 未签名 IPA / Simulator 包均由 GitHub Actions macOS runner 编译；iOS 真机安装需用自有 Apple ID 重签；Windows x64 便携版已组装但未做真机验证 |
| 数位板 / Apple Pencil / 安卓笔压感 | ✅ | 手写画布监听 Pointer Events 的 `pressure`（Apple Pencil / 安卓笔 / 数位板、鼠标无压感时平滑回退），压力驱动笔宽、笔锋与运笔速度系数；支持硬笔/毛笔/马克笔与笔画方向修正 |
| 照片导入、识别为对应字体并形成字形 | ✅ | 网格 / 自动连通域切分；内置 PP-OCRv6 单字识别（离线 WASM）；低置信度高亮、筛选与逐格校对后自动矢量化描摹导入 |
| 手动微调 / 修改 | ✅ | 「微调管理」可移动、缩放、旋转、居中、适配字号、方向键微调、增删笔画、反转笔画方向、改部件位置 |
| AI 补全、少量手写字推广到全字库 | ✅ | 默认先 IDS 部件推广（完整 88,937 条 IDS 表），合成不了的走神经网络风格迁移，再回退参数化 SDF 与系统字体；最多一次 3,000 字，可重复处理整份字符集 |
| 中文特化：写部首推广整个字，区分不同位置部首形态 | ✅ | `web/offline/ids.js` 实现位置感知部首（left/right/top/bottom/enclosing/overlay 等）与部件借用（如 `氵←水`）；真实字形优先，缺位置形态时自动形变 |
| 全手写与部分手写补充结合 | ✅ | 用户手写/照片字形永远优先，不被自动字形覆盖；其余按 IDS → 神经迁移 → 参数化 → 系统回退补齐 |
| 一个字对应多个字体随机出现 | ✅ | 每个字最多 8 个变体；导出写入 OpenType `rand`（随机候选）与 `calt`（相邻轮换）特性 |
| 笔画方向 | ✅ | 手写/照片经 `traceBinaryMask` 得到带方向的轮廓，支持逐笔画反转；描摹保留孔洞与外轮廓方向 |
| 完全离线 | ✅ | 静态站点、PWA、APK、桌面版默认离线；`inkfont-shell-v9` 真断网预缓存 27 项；OCR、神经 AI、导出、字体预览均无网络请求 |

## 三、交付物与启动方式（0.6.0）

交付文件在会话项目目录（`inkfont-studio/` 的上一级）：

| 交付物 | 文件 | 说明 |
|---|---|---|
| 待确认源码包 | `inkfont-studio-0.6.0-review.zip` | 源码、模型、OCR、完整 IDS、`neural/train_v3.py`；不含构建产物与训练字体 |
| Android APK | `InkFontStudio-0.6.0-android-debug.apk` | 约 29 MB，debug 签名（v1/v2 校验通过），包名 `studio.inkfont.app`，versionName `0.6.0` / versionCode `6` |
| Windows x64 便携版 | `InkFontStudio-0.6.0-windows-x64-portable.zip` | 约 123 MiB（解压约 324 MB）；解压后双击 `启动 InkFont Studio.cmd`（或 `InkFontStudio-debug.cmd` 看日志） |
| Linux x64 桌面版（工作区） | `inkfont-studio/dist/desktop/InkFontStudio/InkFontStudio` | PyInstaller COLLECT 目录；`--no-window --port 8898` 可做服务冒烟；默认打开离线 UI |
| 0.6.0 README | `InkFont-Studio-0.6.0-README.md` | 本文件副本 |
| UI 对比图 | `InkFont-Studio-0.6.0-comparison.png` | 0.5.0 / 0.6.0 桌面与移动端对比 |
| macOS Apple Silicon | [InkFontStudio-0.6.0-macOS-arm64.zip](https://github.com/A-A-RON01/inkfont-studio/releases/download/v0.6.0/InkFontStudio-0.6.0-macOS-arm64.zip) | 约 102 MB；解压后运行 `InkFont Studio.app`（M 系列芯片） |
| macOS Intel | [InkFontStudio-0.6.0-macOS-x86_64.zip](https://github.com/A-A-RON01/inkfont-studio/releases/download/v0.6.0/InkFontStudio-0.6.0-macOS-x86_64.zip) | 约 124 MB；解压后运行 `InkFont Studio.app`（Intel Mac） |
| iOS 未签名 IPA | [InkFontStudio-0.6.0-ios-unsigned.ipa](https://github.com/A-A-RON01/inkfont-studio/releases/download/v0.6.0/InkFontStudio-0.6.0-ios-unsigned.ipa) | 真机 arm64 未签名包；需用 Xcode / Sideloadly / AltStore + 自有 Apple ID 重签后安装 |
| iOS Simulator | [InkFontStudio-0.6.0-ios-simulator.zip](https://github.com/A-A-RON01/inkfont-studio/releases/download/v0.6.0/InkFontStudio-0.6.0-ios-simulator.zip) | 解压得到 `App.app`，可用 `xcrun simctl install booted App.app` 安装到已启动的模拟器 |

### 1. 任意静态托管 / PWA

```bash
python3 -m http.server 8780 --bind 127.0.0.1 --directory web
# 浏览器打开 http://127.0.0.1:8780/index.html
```

### 2. Android

```bash
adb install /path/to/InkFontStudio-0.6.0-android-debug.apk
```

APK 已内置 `assets/public/offline/` 全部离线资产（完整 IDS、PP-OCRv6、神经风格模型、ORT WASM），WebView 内无网络请求。

从源码重建（需要 JDK 17、Android SDK 34）：

```bash
python3 scripts/sync_mobile.py
cd mobile && npm install
npx cap sync android
python3 ../scripts/patch_capacitor_native.py
cd android && ./gradlew assembleDebug --no-daemon
```

### 3. Windows（便携版）/ macOS

**Windows**：解压 `InkFontStudio-0.6.0-windows-x64-portable.zip`，双击 `启动 InkFont Studio.cmd`。目录结构：`python/`（官方 Python 3.12.10 embeddable + `Lib/site-packages` 中已解包的 win_amd64 轮子）、`desktop/launcher.py`、`fontstudio/`、`web/`（含全部离线模型）。没有打包 `pywebview`，因此无原生窗口时自动使用系统默认浏览器显示本机界面。Windows 便携版为 Linux 上组装，未在 Windows 真机运行验证。

**macOS**：从 [v0.6.0 Release](https://github.com/A-A-RON01/inkfont-studio/releases/tag/v0.6.0) 下载对应架构的 zip（`arm64` 或 `x86_64`），解压后运行 `InkFont Studio.app`。应用未做 Developer ID 签名与公证，首次打开需右键 → 打开，或执行：

```bash
xattr -dr com.apple.quarantine "/Applications/InkFont Studio.app"
```

macOS 版由 `.github/workflows/build-macos-ios.yml` 在 GitHub Actions 的 `macos-15` / `macos-15-intel` runner 上用 PyInstaller `BUNDLE` 构建，并在打包前通过内置离线 HTTP 引擎冒烟测试。

### 4. Linux 桌面版

```bash
./dist/desktop/InkFontStudio/InkFontStudio            # 默认离线模式
./dist/desktop/InkFontStudio/InkFontStudio --no-window --port 8898   # 服务冒烟
```

从源码重建：`pip install -r requirements-desktop.txt && pyinstaller desktop/InkFontStudio.spec --noconfirm`。

### 5. iOS

`v0.6.0` Release 提供两份构建产物：

- `InkFontStudio-0.6.0-ios-unsigned.ipa`：真机 arm64、Release、未签名（`CODE_SIGNING_ALLOWED=NO`）。仓库不包含 Apple Developer 证书/描述文件，因此安装前需用你自己的 Apple ID 重签（例如 Sideloadly / AltStore，或在 Xcode 中打开工程选择你的 Team 后 Run）。
- `InkFontStudio-0.6.0-ios-simulator.zip`：模拟器 Release 构建，解压后 `xcrun simctl install booted App.app`。

从源码重建（在 macOS + Xcode 上）：

```bash
python3 scripts/sync_mobile.py
cd mobile && npm ci && npx cap add ios && npx cap sync ios
python3 ../scripts/patch_capacitor_native.py
cd ios/App && pod install
xcodebuild -workspace App.xcworkspace -scheme App -configuration Release -sdk iphoneos \
  -derivedDataPath build-device CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO build
```

若需要 App Store / TestFlight 正式签名，在 GitHub 仓库 Secrets 配置 `IOS_CERTIFICATE_P12`、`IOS_CERTIFICATE_PASSWORD`、`IOS_PROVISIONING_PROFILE` 与 `IOS_TEAM_ID` 后，可把上述命令改为 `-allowProvisioningUpdates` 并导入证书；当前 Release 未包含已签名 IPA。

## 四、常见工作流

1. **手写**：选择硬笔/毛笔/马克笔与格线类型，打开/关闭防抖（触控笔自动跳过防抖），压感逐点生效；写错可撤销/重做/清空，保存后自动跳到下一个未手写字。
2. **照片识别**：上传照片 → 网格（行×列）或自动切分 → PP-OCRv6 识别（或模板预填）→ 用“低置信/未填”筛选优先核对，Enter 确认并下一格 → 描摹并导入为照片变体。
3. **部件推广**：基于完整 IDS 表，写一个部首（如 氵、木、讠）推广到整字；区分左右上下包围等位置形态并优先使用真实手写字形。
4. **AI 补全**：手写 1–4 个参考字即可；右侧缩略图会显示实际参考字，拖动“笔画精细度”可让输出更细或更厚（保存到项目）。汉字先用 IDS 部件合成，合成不了的走神经迁移。
5. **微调**：实时包围盒读数；用“居中”“适配字号”快速校准，方向键微调位置；支持旋转、笔画方向反转、部件位置与备注。
6. **导出**：先看覆盖检查，缺字可一键跳到 AI 补全；选择 GB2312 / GBK / CJK / 自定义字符，生成并预览 TTF + WOFF（含 `rand`/`calt` 多字形）。

## 五、离线引擎架构（`web/offline/`）

- `api.js`：浏览器内 IndexedDB 项目/字形存储与 `/api/*` 兼容路由；导出、覆盖统计、神经/部件补全调度。
- `ocr.js`：PP-OCRv6 检测/识别 ONNX（ORT WASM）本地推理，输出字符与置信度。
- `style.js`：多尺度 AdaIN + 局部交叉注意力 U-Net（128×128），按项目 `style_threshold`（0.35–0.65 钳制，UI 暴露 0.40–0.60）二值化上采样并描摹。
- `ids.js`：完整 IDS 解析、位置感知部首选择与部件借用合成。
- `geom.js` / `font.js`：轮廓布尔/仿射、TTF/WOFF 构建、GSUB `rand`/`calt`。
- `charsets.js`：GB2312 / GBK / CJK / 拉丁 / 拉丁扩展 / 西里尔 / 希腊 / 日文 / 韩文 / 欧洲综合 / 标点 / 假名 / 自定义字符集（`scripts/gen_charsets_js.py` 从 `fontstudio/charsets.py` 生成）。
- `i18n.js` / `i18n-data.js`：离线 DOM i18n 引擎（精确匹配 + `{0}` 模板 + MutationObserver 动态翻译 + `data-i18n`）与 657 条源串 × 7 语种词典；支持自定义语言 JSON。

可选 Python 后端（`fontstudio/`）使用相同模型与预处理；`fontstudio/stylefill.py::_neural_threshold` 与 JS 端保持同一项目设置语义。

## 六、环境变量（服务端模式）

| 变量 | 说明 |
|---|---|
| `INKFONT_FALLBACK_FONT` | 指定系统基础字体文件路径 |
| `INKFONT_IDS_FILE` | 指定 IDS 表（默认自动定位 `web/offline/ids.tsv`） |
| `INKFONT_RUNTIME` | 运行时目录（项目/上传/临时文件） |
| `INKFONT_AI_BASE_URL` / `INKFONT_AI_API_KEY` / `INKFONT_AI_MODEL` | 可选外部字形生成模型端点（默认关闭） |
| `INKFONT_API_TOKEN` | 可选 API 访问令牌；设置后 `/api/*`（`/api/health` 除外）须携带 `Authorization: Bearer <token>` 或 `X-InkFont-Token` |
| `INKFONT_ALLOWED_ORIGINS` | 额外允许的跨域来源列表（英文逗号分隔；`/` 开头接口之外的非本机网页默认 403） |
| `INKFONT_ENFORCE_LOCAL_HOST` | 设为 `1` 时强制校验 `Host` 为回环地址（防 DNS rebinding；`desktop/launcher.py` 在回环监听时自动开启） |
| `INKFONT_MAX_BODY_MB` | 单次 API 请求体上限（MB，范围 8–512，默认 64） |

桌面启动器令牌用法：`python3 desktop/launcher.py --token`（自动生成随机令牌并打开带 `?token=` 的本机地址）；局域网共享部署 `python3 desktop/launcher.py --host 0.0.0.0 --token 你的密钥`（强烈建议设置强令牌，不要把无鉴权端口直接暴露到公网）。

## 七、测试与验证记录（0.8.0 实测 + 0.7.0 / 0.6.0 基线）

### 0.8.0 审核与端到端验收

- **后端 + Node 离线引擎测试**：`python3 -m pytest -q tests` → **35 passed**（含 Origin/Host/Token 拦截、请求体上限、图片解压炸弹伪造头拦截、网格参数边界、16 线程并发写零丢失、备份恢复清洗与重名避让、TTF `upm` 与轮廓坐标 fontTools 结构校验、Node 离线 `upm` 生成 TTF 校验、离线 `coverage` 字库参数与竖排零吞字纯函数回归、真实 uvicorn 下 `/`、`%` 字符保存）。
- **真实浏览器端到端验收**：`python3 scripts/e2e_smoke.py`（Playwright + Chromium，独立临时运行目录）覆盖：真实 HTTP socket 恶意 Origin/`null`/非法 Host 全返回 403；纯离线模式手写保存、参考底字像素验证、重命名/备份下载/清洗恢复为新项目、试排室横排（1600px 宽）与竖排 PNG 导出校验 IHDR、缺字清单下载/导入、GB2312「载入未写字」一次正确载入数千汉字（实测 6823 个未写汉字）且 DOM 按钮数窗口化在 301 个以内、离线反转笔画方向、英文与繁体中文切换新弹窗完整翻译、Service Worker 真断网刷新后数据与新模块存活、服务器模式导出/导入往返，全程 **0 未捕获 JS 异常**。
- **词典完整性**：657 条源串 × 7 个目标语言 0 缺失，`{0}`/`{1}` 占位符与源串逐一一致；词典生成脚本 `scripts/i18n_build.py` 与人工校准术语表 `scripts/i18n_overrides.json` 已入库。


### 0.7.0 多语言验收

- **翻译数据完整性**：576 条源串 × 7 个目标语言（zh-TW / en / ko / es / fr / de / ru）逐条检查缺失 0 条。
- **Playwright 离线 UI 验收**（Chromium，`?offline=1`，零页面错误）：初始加载、切换 zh-CN / zh-TW / en / ko / es / fr / de / ru、自定义语言创建 + 保存 + 刷新持久化；Service Worker 真断网后重载，中文标题「手写捕捉」与英文标题「Handwriting」均可显示，语言下拉 9 项（8 内置 + 自定义）正常。
- **布局修复**：英文/韩文侧栏导航不拆词、目标字标签水平显示、`GB2312 · 0 / 7808 chars (0%)` 不再出现单字误译；截图覆盖 1440×960 桌面与 390×844 移动端。
- **字符集计数核对**：13 个字符集 Python 与 `web/offline/charsets.js` 一致（见上表与 `fontstudio/charsets.py`）。
- **后端回归**：`python3 -m pytest -q tests` → **22 passed, 1 warning**。
- **0.7.0 构建与发布**：GitHub Actions `Build macOS & iOS` 运行成功（macOS arm64、macOS x86_64、iOS 未签名 IPA + Simulator）；`v0.7.0` Release 资产见 GitHub Release。

### 0.6.0 基线实测

- **后端 pytest**：`python3 -m pytest -q tests` → **22 passed, 1 warning**（新增 `style_threshold` 持久化与 0.35–0.65 钳制测试）。
- **模型/OCR 准确度审计**：见第一节“精准度专项审计”；模型与 OCR 文件未改动（`style_transfer.onnx` 2,372,542 字节、`rec.onnx` 21,234,383 字节）。
- **真断网 PWA（Chromium Playwright，`context.set_offline(True)` 后重载）**：从 Service Worker `inkfont-shell-v9` 加载成功；落笔/撤销/重做/保存、`gridStyle`、AI 参考缩略图与阈值 0.56 保存、离线 AI 补全“清 水”2/2 神经迁移、微调适配与方向键、导出 4 字 0 缺失并生成 TTF/WOFF，页面错误 0。
- **离线照片 OCR**：上传 2×3 手写字体样张，网格切出 6 格，PP-OCRv6 离线识别 6/6（置信度 97–100%），逐格编辑、Enter 跳转、筛选、导入 6 字形全部通过；模拟低置信度 2 格可被“低置信”筛出，Enter 核对后告警与计数更新。
- **移动端**：390×844 触控视口下底部 6 项导航正常、手写页悬浮保存按钮可点击并保存成功（“已保存「永」· v1”），切到导出页自动隐藏。
- **Android**：`./gradlew assembleDebug --no-daemon` BUILD SUCCESSFUL；`aapt dump badging` 显示 `versionName='0.6.0' versionCode='6'`；`apksigner verify` v1/v2 通过；APK 内 `assets/public/index.html` 版本 0.6.0，模型/OCR 资产完整。
- **Linux 桌面**：PyInstaller 重新构建并冒烟（见下）；冻结程序 `--no-window --port 8898`，`/api/info` 返回 `0.6.0`。
- **Windows 便携版**：替换为 0.6.0 的 `web/`、`fontstudio/`、`desktop/` 与文档后重新压缩；**未在 Windows 真机运行**。
- **macOS**：GitHub Actions `Build macOS & iOS` #3 通过；arm64 与 x86_64 `.app` 均完成 PyInstaller 构建与离线健康检查 `/api/health`，分别上传 `InkFontStudio-macOS-arm64`（102 MB）与 `InkFontStudio-macOS-x86_64`（124 MB）。
- **iOS**：同一工作流通过 Xcode workspace 构建 Release `iphoneos` 未签名 IPA 与 `iphonesimulator` App，打包为 `InkFontStudio-iOS` artifact（49.2 MB），版本 `0.6.0` / build `6`。**未在 iOS 真机运行，需用户重签后安装**。

## 八、目录结构

```text
inkfont-studio/
├── web/                         # 前端 + 完全离线引擎（APK/桌面/PWA 共用）
│   ├── offline/{style,ocr,ids,geom,font,api,charsets}.js
│   ├── offline/ocr/{rec.onnx,keys.txt,vendor/*}
│   ├── offline/models/{style_transfer.onnx,style_transfer.json}
│   ├── offline/{ids.tsv,IDS_NOTICE.md,THIRD_PARTY_NOTICES.md}
│   └── sw.js
├── fontstudio/                  # 可选 Python FastAPI 后端（同模型/同 OCR）
├── desktop/{launcher.py,InkFontStudio.spec}
├── mobile/                      # Capacitor 6 Android/iOS 壳
├── neural/                      # 风格迁移训练/导出/说明（字体与 .pt 不入库）
├── scripts/                     # sync_mobile.py、patch_capacitor_native.py 等
├── tests/                       # pytest 后端测试
├── data/                        # IDS 样例与 GPLv2 声明
├── examples/                    # 演示笔画与演示字体
├── README.md
├── LICENSE                      # MITNC-1.1
└── THIRD_PARTY_NOTICES.md
```

## 九、已知边界（如实说明）

1. **iOS 签名**：已编译未签名 IPA 与 Simulator 包，但仓库没有 Apple Developer 证书与 Provisioning Profile，因此没有可直接安装的签名 IPA，也没有上架 App Store/TestFlight；真机需自行重签。未在 iOS 真机运行验证。
2. **Windows 客户端形态**：当前交付为便携版（`启动 InkFont Studio.cmd` + 内置 Python 运行时，自动打开默认浏览器），**不是** PyInstaller 单文件 EXE；且未在 Windows 真机运行验证。
3. **神经网络风格迁移质量**：沿用 0.5.0 模型（548,013 参数、128×128），10 个留出字体公平对比 IoU 0.3759（旧 0.4.0 为 0.3325）、MAE 0.2045；对极细连笔/草书（Dancing Script、Long Cang）仍会偏粗或丢失连接；约 1/200 字塌缩回退参数化风格。它只迁移风格，不改变内容字结构。
4. **OCR 精准度**：PP-OCRv6 离线模型对清晰手写样张 6/6；严重连笔、低对比照片仍需人工核对，本轮通过低置信度高亮/筛选/Enter 流程降低漏检风险，未替换模型。
5. **Android APK** 为 debug 签名（可安装测试，不适合直接上架），release 签名需你的 keystore。
6. **桌面/便携版默认运行离线 UI**；`--server-mode` 才走 Python 后端。
7. **网络与外部接口**：完全离线模式下零网络请求；`sw.js` 只缓存同源静态资源，`/api/*` 永不缓存。
8. **风格迁移训练字体**：`neural/fonts/*.ttf` 与 `.pt` 检查点不入库；训练字体许可清单见 `neural/README.md`。

## 许可

主程序源码与自训练模型权重采用 **MITNC-1.1**（`LICENSE`）。第三方组件与数据（IDS GPLv2 数据、PP-OCRv6 Apache-2.0 模型、ONNX Runtime MIT、系统字体等）保留各自许可，详见 `THIRD_PARTY_NOTICES.md`、`web/offline/THIRD_PARTY_NOTICES.md`、`web/offline/IDS_NOTICE.md`。
