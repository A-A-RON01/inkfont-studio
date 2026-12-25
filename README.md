# InkFont Studio · 手写字体工坊

把亲手写的字变成可安装的电脑/手机字体：压感手写 → 照片 OCR 识别 → IDS 部首位置推广 → 内置本地 AI 风格补全 → 逐字微调 → 多字形随机变体 → TTF / WOFF。

- 版本：`0.2.0`
- 许可：**MITNC-1.1**（Source-Available，全文见 [`LICENSE`](LICENSE)；第三方组件与数据许可见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)）
- 技术栈：Python 3.10+ / FastAPI / fontTools / RapidOCR (PP-OCRv4 ONNX) / 原生 JS PWA（无前端构建步骤）/ PyWebView 桌面壳 / Capacitor 移动壳

---

## 一、需求对照表（这一版做了什么、怎么验证）

| 需求 | 实现 | 本机验证 |
| --- | --- | --- |
| 自建字体，覆盖中英文、数字及其他主流字库 | 字符集 `latin`(201) / `cjk_punct`(304) / `kana`(178) / `gb2312`(7808) / `gbk`(22135) / `cjk`(21296) / `all`(22225)；导出 TTF + WOFF | 导出并渲染中文、拉丁、数字、假名、符号 |
| Android / iOS / Windows 可用 | ① PWA：三端浏览器打开即可安装到桌面/主屏；② Windows/macOS/Linux 桌面壳：`desktop/launcher.py`（PyWebView 原生窗口）+ PyInstaller spec；③ Android/iOS 壳：`mobile/`（Capacitor 6），提供 GitHub Actions 构建工作流 | 桌面壳后端启动冒烟通过；Capacitor Android/iOS 工程生成成功；编译器/真机限制见下方「跨平台说明」 |
| 数位板、Apple Pencil、安卓笔压感 | 画布监听 Pointer Events，逐点记录 `pressure` 并写入笔画轮廓宽度；鼠标/手指按 0.5 处理；可关闭压感 | 单元测试覆盖压力曲线与轮廓生成；无头环境无法接真实手写笔，需真机体验确认 |
| 导入自己的字照片，识别字符并形成矢量字形 | 网格/自动连通域切分；默认内置 **RapidOCR (PP-OCRv4)**，中英文/数字本地离线识别（无需装 Tesseract）；模板预填可覆盖 OCR；逐格手动校对；`trace_tile` 描摹成矢量轮廓 | 测试样张 6 格「永和九岁在癸」全部识别正确（100% / 99.9%）；照片导入生成字形并通过导出 |
| 支持自己微调修改 | 单字缩放 X/Y、位移 X/Y、旋转、部件位置、备注、切换笔锋类型、单笔反向、删除字形；变换参数不破坏原始笔画 | 前端与 API 端到端测试通过 |
| AI 补全：写少量推广到全字库 | **内置本地 AI 风格引擎**（`fontstudio/stylefill.py`）：从你的手写/照片字形自动估计倾斜、笔宽/字高、宽高比、手写质感与抖动，将基础字形经仿射变换 + 有符号距离场(SDF)调粗细 + 平滑噪声扰动后重新矢量化；不联网、不要密钥；也保留可选外部 HTTP 模型适配器 | 演示项目自动学到 21 个字风格，补全 26/26（含 `天地玄黄…ABCabc123あいう`）；约 4.6 ms/字，GB2312 全量约 31 秒（按 3000 字/批） |
| 中文特化：写部首推广到整字，不同位置形态不同 | IDS 结构树按位置槽位（left/right/top/bottom/middle/inside/enclosing/overlay）选取对应位置部件；同一部件可分别写左部/上部/包围等形态；未写的位置形态按 20+ 组常见对应自动借用并缩放变形（如 氵←水、忄←心、扌←手、讠←言、亻←人、钅←金、纟←糸、灬←火、⺮←竹、飠←食、車←车、馬←马…） | 单测：写「水」→合成「江」并标记借用与自动变形；`/explain` 显示「借自水 / 自动变形适配位置」 |
| 全字库手写对应 + 部分写补充结合 | 手写页可按字符集「载入未写字」到队列（优先汉字/字母/数字）；`/coverage` 统计 manual/component/style/missing；导出按优先级补齐：手写/照片/外部AI → 部件合成 → 本地 AI 风格补全 → 系统原样回退（可关闭回退与风格补全） | 覆盖接口与 50 字队列载入测试通过；导出结果按来源分项统计 |
| 一个字对应多个字形随机出现 | 同字可保存任意多字形变体；导出写入 OpenType `rand`（随机候选）与 `calt`（相邻轮换）GSUB 特性；每字最多打包 1–6 个变体 | HarfBuzz 验证 `calt`：女×4 → `uni5973, .a1, .a2, .a1` |
| 支持笔画方向 | 记录每笔落笔→收笔顺序；笔锋预设有硬笔（起笔 1.16 / 收笔 0.88）、毛笔（起笔 1.48 / 收笔 0.44 出锋）、马克笔（等宽）；轮廓随笔画方向与压感变化；单笔反向会交换起收笔形态并重新生成轮廓 | 单测断言三种笔锋反向前后轮廓不同；前端画布实时渲染笔锋 |
| MITNC 协议上传到 GitHub（A-A-RON01），先调整好待确认再开源 | 本地仓库已含 `LICENSE`（MITNC-1.1）；**尚未创建远端仓库/未推送**，等待维护者确认后再推送 | Git 本地提交见仓库历史 |

---

## 二、快速开始

### 1. 本机 / 局域网运行（Windows、macOS、Linux、Android Termux 均可）

```bash
python3 -m venv .venv && source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
python scripts/download_ids.py                       # 可选：下载完整 IDS 表（GPLv2 数据，不入库）
python server.py                                     # http://127.0.0.1:8000
```

- 电脑浏览器打开 `http://127.0.0.1:8000`；手机同一 Wi-Fi 打开 `http://<电脑IP>:8000`，浏览器菜单「安装应用 / 添加到主屏幕」即可作为 PWA 使用。
- 首次使用建议在「手写」页写 2–10 个不同结构的字，再使用「AI 补全」；本地风格引擎会自动学习你的倾斜、笔宽与质感。
- 完整 IDS 表不随仓库分发（上游 GPLv2）；也可自行指定 `INKFONT_IDS_FILE=/path/to/ids.tsv`。

### 2. 桌面端（Windows / macOS / Linux）

```bash
pip install -r requirements-desktop.txt
python desktop/launcher.py                # 原生窗口（PyWebView）；缺少 WebView 时自动改用默认浏览器
python desktop/launcher.py --no-window    # 仅启动本地服务
```

打包（在对应系统上执行，或直接跑 GitHub Actions）：

```bash
pyinstaller desktop/InkFontStudio.spec --noconfirm
# 产物：dist/InkFontStudio/InkFontStudio(.exe)
```

- `desktop/launcher.py` 会在系统用户数据目录创建 `InkFontStudio/runtime`，首次启动尝试下载完整 IDS 表（失败仍可用内置样例离线启动）。
- `.github/workflows/build-desktop.yml`：Windows / macOS / Linux 三端自动构建并上传产物。

### 3. Android / iOS

**方式 A（最简单）**：手机浏览器直接访问电脑/服务器上的 InkFont Studio，并安装为 PWA。压感通过浏览器 Pointer Events 获取（iOS Safari 的 Apple Pencil、Android Chrome 的 S Pen/安卓笔均支持）。

**方式 B（Capacitor 原生壳）**：

```bash
cd mobile
npm install
npm run add:android    # 需要 Android SDK / Android Studio；生成 mobile/android
npm run add:ios        # 需要 macOS / Xcode；生成 mobile/ios
npm run patch:native   # 允许 App 访问局域网 HTTP 后端（Android cleartext / iOS ATS）
npx cap open android   # 或 npx cap open ios
```

- App 内是本地 UI 包，首次打开后点击侧栏「后端服务」填写后端地址（如 `http://192.168.1.20:8000`）；留空表示同源。
- `.github/workflows/build-android.yml`：自动生成 Android 工程并产出 debug APK。
- `.github/workflows/build-ios.yml`：在 macOS runner 上产出**无签名模拟器 App**；装到真机需用自己的 Apple 开发者签名在 Xcode 中运行。

**跨平台说明（如实披露）**：

- 本仓库的构建环境是无 GUI 的 Linux 容器：没有 Android SDK、Xcode、macOS，因此**没有在本机编译/真机验证 APK、IPA 和 Windows EXE**；已验证桌面启动器后端、Capacitor Android/iOS 工程生成、全部 HTTP 接口与浏览器端 E2E。安装包由上述 GitHub Actions 在对应系统上生成。
- 手机原生壳目前承载前端，AI 补全、OCR、字体构建在后端执行；没有把 Python 后端塞进 APK/IPA。需要完全离线手机端时，可在电脑/Termux/局域网服务器运行后端，再由手机连接。Termux 示例：`pkg install python; pip install -r requirements.txt; python server.py`。
- 真机压感（Apple Pencil / S Pen / Wacom / 安卓笔）依赖浏览器/WebView 与系统驱动上报 `PointerEvent.pressure`；无头测试环境只能验证压力数据到轮廓的算法与鼠标路径。

---

## 三、核心工作流

1. **手写**：输入字符或按字库「载入未写字」→ 选笔锋（硬笔/毛笔/马克笔）→ 在米字格书写（支持压感、撤销、笔顺箭头）→ 保存。同一字可多次书写形成多个变体，也可选「部件位置」标记左/右/上/下/包围等。
2. **照片识别**：上传纸稿 → 自动/网格切分 → 模板预填或内置 RapidOCR 识别（默认勾选）→ 核对/修改字符与位置 → 导入并描摹为矢量。置信度与识别引擎会显示在字格下方。
3. **部件推广**：选择字符集或指定字符，按 IDS 结构树调用已写部件合成；缺某个位置的部件时自动尝试部首等价借用；勾选混合模式可在缺部件时用系统字形补齐（hybrid）。
4. **AI 补全**：选择「只补全输入字符」或「整个字符集」；汉字优先部件合成，合成不了则本地风格迁移；一次最多处理 3000 个新字符，已手写与已生成的自动字形会跳过，重复点击可继续补完整个大字符集。已手写字形不会被覆盖。
5. **微调管理**：缩放/位移/旋转、部件位置、备注、切换笔锋、逐笔反向、删除；拆解检查面板会标注「借自某字」「自动变形适配位置」。
6. **导出**：选择字符集、变体数、回退与本地 AI 风格补全开关 → 生成 TTF/WOFF → 实时预览（可输入重复字观察 `calt` 轮换）→ 下载。

---

## 四、环境变量

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `INKFONT_RUNTIME` | 项目、上传图片、导出字体保存目录 | 仓库 `runtime/`；桌面端为系统用户数据目录 |
| `INKFONT_IDS_FILE` | 完整 IDS 表路径 | `data/ids.tsv`，不存在时回退 `data/ids_sample.tsv` |
| `INKFONT_FALLBACK_FONT` | 系统基础字体（hybrid / 风格补全 / 原样回退） | 自动探测 Noto CJK / 微软雅黑 / 苹方 等 |
| `INKFONT_AI_BASE_URL` | 可选外部字形生成端点（配置后优先使用） | 空（使用内置本地风格引擎） |
| `INKFONT_AI_API_KEY` / `INKFONT_AI_MODEL` / `INKFONT_AI_TIMEOUT` | 外部端点鉴权、模型名、超时秒数 | 空 / 空 / 120 |

---

## 五、API 摘要

| 方法 & 路径 | 说明 |
| --- | --- |
| `GET /api/health`、`GET /api/info` | 健康检查；版本、字符集、IDS、回退字体、OCR 引擎、AI 引擎 |
| `GET/POST /api/projects`，`GET/PATCH/DELETE /api/projects/{pid}` | 项目管理；`PATCH settings` 可改 family/style/variants_per_char/synth_enabled/fallback_enabled/style_fill_enabled 等 |
| `GET /api/projects/{pid}/glyphs` | 字形列表 |
| `POST /api/projects/{pid}/glyphs/{ch}` | 新增变体；支持 `strokes`、`brush_style`(pen/brush/marker)、`position`、`source`、`contours`、`transform`、`auto`、`note` |
| `PUT/DELETE /api/projects/{pid}/glyphs/{ch}/variants/{vid}` | 修改/删除变体（可改 `brush` 触发重算轮廓） |
| `POST .../variants/{vid}/reverse` | `{stroke: i}` 反转第 i 笔方向并重算轮廓 |
| `POST /api/projects/{pid}/synthesize` | IDS 部件推广（charset/custom_chars/allow_system） |
| `GET /api/projects/{pid}/explain/{ch}` | IDS 拆解与部件可用性（含 from_char / borrowed / auto_form / equivalents） |
| `GET /api/projects/{pid}/components`、`GET /api/idinfo/{ch}` | 可用部件库；单字 IDS 信息 |
| `POST /api/projects/{pid}/photo/segment` | 上传照片切字 + 可选 OCR（返回每格 char/confidence/ocr_engine） |
| `POST /api/projects/{pid}/photo/import` | 将核对后的字格描摹导入 |
| `GET /api/ai/status` | 本地风格引擎可用性 + 外部端点配置 |
| `POST /api/projects/{pid}/ai/complete` | `chars` 或 `charset`，`use_ids`、`overrides`、`force_local`；返回 completed/component_count/local_style_count/failed/style |
| `GET /api/projects/{pid}/style/analyze` | 从当前手写样本估计风格参数 |
| `POST /api/projects/{pid}/style/complete` | 仅用本地风格引擎+IDS 补全 |
| `GET /api/projects/{pid}/coverage?charset=gb2312` | manual/component/style/missing 覆盖统计 + `next_unwritten` 未写字符 |
| `POST /api/projects/{pid}/build` | 生成 TTF/WOFF；`style_fill` 控制本地风格补全 |
| `GET /api/fonts/{pid}/{filename}` | 下载生成字体 |

交互式文档：启动后访问 `/docs`。

---

## 六、测试与验证命令

```bash
pip install -r requirements-dev.txt
python -m pytest tests -q          # 21 passed
python scripts/demo.py --build     # 创建演示项目 + 生成 examples/InkFont-Demo-Regular.*
```

本次返工在本机的验证记录：

- `pytest`：21 个用例通过，覆盖笔锋方向与反向轮廓变化、部首等价借用、位置形态优先、本地风格补全与分批推进（`skip_existing`）、导出风格补全、API、RapidOCR 引擎信息。
- RapidOCR 实测：`/tmp/ink-sheet.jpg`（1200×800，2×3）切 6 格：永/和/九/岁/在/癸 全部命中，置信度 0.998–1.0，首格约 2.8 秒（含引擎加载），后续整页约 2–3 秒。
- 本地 AI 风格补全：21 个演示手写部件学到参数后，26 个字（中文+拉丁+数字+假名）全部生成矢量轮廓，平均 4.6 ms/字；导出 `by_source.style=26`，浏览器字体预览加载成功；API 按 `charset=latin` 一次补全 198 个拉丁字符约 1.3 秒。
- 浏览器 E2E（Playwright/Chromium，桌面 1440×1040 + 移动 390×844）：毛笔书写保存并持久化 `brush=brush`、队列载入未写字从「啊阿埃…」开始、RapidOCR 照片识别并导入、拆解提示「写 手 可自动借用」、本地 AI 补全、多字形导出（13 字打包 14 个字形，`rand` 与 `calt` 均启用）与下载，无控制台错误、无横向溢出。
- 桌面启动器：`python desktop/launcher.py --no-window --no-ids-download --port 8790` 健康检查 / `/api/info` 正常。

---

## 七、目录结构

```
fontstudio/              Python 后端
  app.py                 FastAPI 路由
  strokes.py             压感 + 笔画方向笔锋轮廓
  synth.py               IDS 结构拆解、位置形态选择、部首借用、合成
  stylefill.py           内置本地 AI 风格学习与风格迁移
  imaging.py             切字、RapidOCR/Tesseract OCR、位图描摹
  ai.py                  本地引擎 + 可选外部 HTTP 模型适配
  fontbuilder.py         TTF/WOFF 生成、GSUB rand/calt、风格补全集成
  storage.py / charsets.py / ids_data.py / fallback.py
web/                     原生 JS PWA（手写/照片/部件/AI/微调/导出）
desktop/                 PyWebView 启动器 + PyInstaller spec
mobile/                  Capacitor 6 配置与 npm 脚本（android/ios 生成物不入库）
scripts/                 IDS 下载、演示、移动端同步、原生工程补丁
tests/                   pytest 用例（21 个）
data/ids_sample.tsv      72 条手写 IDS 样例（完整表运行时下载，不入库）
examples/                演示笔画数据与演示字体
docs/screenshots/        界面截图
.github/workflows/       桌面三端、Android APK、iOS 模拟器构建工作流
```

---

## 八、已知边界

- **系统基础字体**：本地风格补全、hybrid 与系统回退依赖机器上的 CJK 字体（如 Noto CJK、微软雅黑、苹方）。若导出字体用于商业再分发，请核对基础字体的许可；也可以关闭回退与本地风格补全，只打包自己的手写字形。
- **完整 IDS 表**：上游为 GPLv2 数据，不随 MITNC 仓库分发；不下载时内置 72 条样例仅覆盖常见字。
- **OCR**：RapidOCR 对工整手写/印刷体效果最好；潦草手写请用模板预填并在字格中手动修改。
- **`rand` 特性**：不同排版引擎支持不一致；`calt` 在主流浏览器中生效更稳定。
- **本机构建限制**：如「跨平台说明」所述，APK/IPA/EXE 由 GitHub Actions 在对应系统构建，本机 Linux 容器未安装 Android SDK/Xcode，未做安装包实机验收。

---

## 许可

源代码以 **MITNC-1.1** 许可发布（Source-Available License，非 OSI 开源；全文见 [`LICENSE`](LICENSE)，`SPDX-License-Identifier: LicenseRef-MITNC-1.1`）。

- 第三方组件/数据（cjkvi-ids GPLv2、RapidOCR/PP-OCRv4 Apache-2.0、Tesseract Apache-2.0、系统字体、Python 依赖等）各自遵循上游许可，详见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。
- 用户手写、拍摄、微调或部件合成的字形权利归用户所有；开启回退/本地风格补全时，导出成品中来自系统字体的部分需遵守对应字体许可。