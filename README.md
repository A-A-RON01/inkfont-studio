# InkFont Studio · 手写字体工坊

把亲手写的字变成可安装的电脑/手机字体：压感手写 → 照片 OCR 识别并描摹 → IDS 部首/位置形态推广 → 本地 AI 风格补全 → 逐字微调 → 多字形随机变体 → TTF / WOFF。

**0.3.0 起为“完全离线”版本**：OCR、IDS 完整字表、风格补全、字体构建与导出全部在浏览器/WebView 的纯前端引擎内运行；默认不连接任何服务器，也不在首次使用时联网下载模型或数据。手机 App / 桌面窗口 / 安装后的 PWA 都能断网独立工作。

- 版本：`0.3.0`
- 许可：**MITNC-1.1**（Source-Available，全文见 [`LICENSE`](LICENSE)；第三方组件与数据许可见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) 与 [`data/IDS_NOTICE.md`](data/IDS_NOTICE.md)）
- 技术栈：纯前端离线引擎（原生 JS + IndexedDB + Canvas 2D + ONNX Runtime Web WASM，无需构建步骤）；可选 Python 3.10+ / FastAPI 后端（服务器模式）；PyWebView 桌面壳；Capacitor 6 移动壳

---

## 一、需求对照表（0.3.0 做了什么、怎么验证）

| 需求 | 实现 | 本机验证 |
| --- | --- | --- |
| 自建字体，覆盖中英文、数字及其他主流字库 | 内置字符集：`latin`(201) / `cjk_punct`(304) / `kana`(178) / `gb2312`(7808) / `gbk`(22135) / `cjk`(21296) / `all`(22225)；纯 JS 生成标准 TrueType（`glyf`/`cmap`/`hmtx`/`name`/`OS/2`/`GSUB` 等）与 WOFF | 浏览器 E2E 导出 TTF 并用 fontTools 校验表结构、7 字 cmap 与全部字形坐标；PIL 实际渲染正确（修复了 glyf 短向量符号位 bug 并逐字核对 bbox）；WOFF 可读 |
| Android / iOS / Windows 可用，且**完全离线** | ① **PWA**：Service Worker 预缓存全部离线资产（约 24 MB，26 项缓存），断网可重开；安装后 standalone 自动进入离线引擎；② **Windows/macOS/Linux 桌面壳**：`desktop/launcher.py`（PyWebView）+ PyInstaller spec，默认打开 `?offline=1`，**不再联网下载 IDS**；③ **Android/iOS 原生壳**：`mobile/` Capacitor 6，随包内置离线引擎与全部资产（`scripts/sync_mobile.py` 同步 24 MB），无需连接电脑/服务器 | PWA：启动静态服务→SW 缓存完成→**关闭服务并切断网络**→重载、OCR、导出全部成功；桌面启动器冒烟通过（默认离线 URL）；`sync_mobile.py` 确认 `mobile/www/offline` 完整；**本机无 Android SDK/Xcode/PyInstaller，APK/IPA/EXE 未在本机编译或真机验收**，由 GitHub Actions 构建 |
| 数位板、Apple Pencil、安卓笔压感 | 画布监听 Pointer Events，逐点记录 `pressure`（`pointerType=pen` 时读取真实压感，鼠标/触摸为 0.5），写入笔画轮廓宽度；可关闭压感；浏览器/WebView 均走同一套路径 | 自动化测试覆盖压力→轮廓算法与鼠标/触摸回退；**无实体数位板/Apple Pencil/安卓笔，真机压感需用户实测** |
| 导入自己的字的照片，识别字符并形成矢量字形 | 本地离线 OCR：**ONNX Runtime Web (WASM) + PP-OCRv4 识别模型（随包内置，约 10.8 MB）**；自动连通域切分（重叠框合并、行聚类+行内排序）或网格切分；可填模板预填；逐格修改字符/位置/勾选；`traceTileGray` 描摹为矢量轮廓 | 样张 `/tmp/ink-sheet.jpg`（楷体 11 字 `永和九岁在癸全能龍A9`）：网格切分 11/11 正确（2.49 s 含模型加载），自动切分合并/排序 11/11 正确；E2E 照片导入后成功导出 TTF。**PP-OCRv4 主要面向印刷/工整字，潦草手写识别率有限，可模板预填并逐格改字** |
| 支持自己微调修改 | 单字缩放 X/Y、位移 X/Y、旋转、部件位置、备注、切换笔锋类型、单笔反向、删除字形；变换不破坏原始笔画，轮廓实时重算 | 后端单测 + 离线 API/E2E：切换笔锋同步重算并保存 `brush` |
| AI 补全：写少量字体推广到所有字库 | **内置本地风格引擎**（`web/offline/style.js`，Python 版 `fontstudio/stylefill.py` 的 JS 移植）：从手写/照片字形估计倾斜、笔宽/字高、宽高比、质感与抖动，对基础字形做仿射变换 + 有符号距离场(SDF)调粗细 + 平滑噪声扰动后重新矢量化；**不联网、无密钥、无外部模型**。每批最多 3000 字，可重复点击补完整个字符集，已手写/自动字形可跳过 | 离线浏览器实测：60 字风格补全 1.82 s，500 字 14.4 s（约 29 ms/字，失败 0），500 字构建字体 97 ms、IndexedDB 回读 20 ms；按此外推 GB2312(7808) 约 4 分钟（分 3 批）。**说明：这是“系统字形骨架 + 风格迁移”，不是神经网络凭空生成新字形** |
| 中文特化：写部首推广到整字，不同位置形态不同 | 随包内置完整 IDS 表（**88,937 条**）；结构树按位置槽位（left/right/top/bottom/middle/inside/enclosing/overlay）取对应位置部件；同一部件可分别写左部/上部/包围等形态；缺某位置形态时按 20+ 组常见对应自动借用并缩放变形（氵←水、忄←心、扌←手、讠←言、亻←人、钅←金、纟←糸、灬←火、⺮←竹、飠←食、車←车、馬←马…）；拆解检查显示“借自某字/自动变形” | 离线 API 实测：写「水」→ 合成「江」(⿰氵工，borrowed=true, from_char=水)；写「手」→ 合成「打」(扌借自手)；`/explain` 文本与 Python 版一致 |
| 全字库手写对应 + 部分写补充结合 | 手写页可按字符集「载入未写字」到队列；`/coverage` 统计 manual/component/style/missing 与 next_unwritten；导出优先级：手写/照片 → IDS 合成（可混合系统补齐）→ 本地风格补全 → 系统原样回退（可分别关闭） | 离线 API 实测 `gb2312` coverage 7808 字统计正常；导出结果按来源分项统计（手写/照片/部件/风格/回退/缺失） |
| 一个字对应多个字形随机出现 | 同字可保存任意多变体（最多打包 1–6 个）；写入 OpenType `rand`（随机候选 AlternateSubst）与 `calt`（相邻相同字循环轮换，链式上下文查表） | HarfBuzz 验证离线导出字体 `calt`：2 变体「永」→ gid `[1,2,1]` 轮换；3 变体「女」→ `[1,2,3]`。不同排版引擎对 `rand` 支持不一，`calt` 在主流浏览器生效 |
| 支持笔画方向 | 记录每笔落笔→收笔顺序；笔锋预设：硬笔（起笔 1.16 / 收笔 0.88）、毛笔（起笔 1.48 / 收笔 0.44 出锋）、马克笔（等宽）；轮廓随笔画方向与压感变化；单笔反向交换起收笔并重算 | 单测断言三种笔锋反向前后轮廓不同；离线 E2E 以 `brush=brush` 保存笔画并导出 |
| MITNC 协议上传到 GitHub（A-A-RON01），先调整好待确认再开源 | 本地仓库含 `LICENSE`（MITNC-1.1）；**尚未创建远端仓库/未推送**，等待用户明确确认后再推送 | Git 提交历史待最终确认后整理 |

---

## 二、快速开始（全部离线）

### 1. 任意静态托管 / PWA（Windows、macOS、Linux、Android、iOS 浏览器均可）

无需安装 Python，也不需要任何后端：

```bash
python3 -m http.server 8780 --directory web
# 浏览器打开 http://127.0.0.1:8780/
```

- 默认即进入**离线本地模式**（左下角显示「离线本地」）；不需要在地址后加参数。旧入口 `?offline=1` 仍兼容；`?offline=0` 或在“后端服务”按钮输入地址可主动切到可选的 Python 后端模式。
- 首次打开时 Service Worker 会把外壳、完整 IDS、OCR 模型、ONNX Runtime WASM 预缓存（约 24 MB）；等待状态栏「本地就绪」后，即使关闭静态服务、手机开飞行模式，也能从桌面图标重新打开并完成全部功能。
- 手机/电脑浏览器菜单「安装应用 / 添加到主屏幕」即可作为 PWA 使用；安装后以独立窗口打开时会自动判定为离线模式。
- 离线项目数据保存在本设备浏览器/WebView 的 IndexedDB（库名 `inkfont-studio-offline`，store `projects`）；可在项目下拉框里新建/切换项目。

### 2. 桌面端（Windows / macOS / Linux）

```bash
pip install -r requirements-desktop.txt
python desktop/launcher.py                 # 默认完全离线（打开 /?offline=1）；PyWebView 原生窗口，缺 WebView 自动用默认浏览器
python desktop/launcher.py --no-window     # 仅提供本地静态服务（离线模式，仍不联网）
python desktop/launcher.py --server-mode   # 可选：使用 Python 后端 API（功能同旧版）
```

打包（在对应系统上执行，或直接跑 GitHub Actions）：

```bash
pyinstaller desktop/InkFontStudio.spec --noconfirm
# 产物：dist/InkFontStudio/InkFontStudio(.exe)
```

- `desktop/launcher.py` 默认**不下载 IDS、不请求外网**；离线引擎直接使用随 `web/offline/` 打包的完整 IDS、OCR 模型和 WASM。
- `.github/workflows/build-desktop.yml`：Windows / macOS / Linux 三端自动构建并上传产物（本机 Linux 容器未安装 PyInstaller，未在本机生成 EXE/二进制）。
- 桌面离线模式的数据同样存于 WebView/浏览器本机 IndexedDB；如清空 WebView 数据会丢失项目，请先导出字体或备份。

### 3. Android / iOS

**方式 A（零打包）**：手机浏览器打开静态托管的 `web/`（如局域网静态服务器或任意 PWA 托管），安装为 PWA。首次联网加载并完成缓存后即可完全离线使用；压感通过 Pointer Events 获取（iOS Safari 的 Apple Pencil、Android Chrome 的 S Pen/安卓笔）。注意：**首次安装/首次缓存仍需要把 24 MB 静态包放到设备可访问的位置（本地文件、局域网静态服务器或托管站点）**；装好之后不再依赖该服务器。

**方式 B（Capacitor 原生壳，App 随包离线）**：

```bash
cd mobile
npm install
npm run add:android    # 需要 Android SDK / Android Studio；生成 mobile/android
npm run add:ios        # 需要 macOS / Xcode；生成 mobile/ios
npm run patch:native
npx cap open android   # 或 npx cap open ios
```

- `scripts/sync_mobile.py` 会把整个 `web/`（含 `web/offline/` 的 IDS、OCR 模型、ORT WASM，约 24 MB）复制进 `mobile/www`，并移除仅用于站点托管的 `sw.js`；Capacitor 原生平台自动命中 `window.Capacitor.isNativePlatform()` → 离线引擎，**不需要填写后端地址，不再需要电脑/服务器**。
- `.github/workflows/build-android.yml`：自动生成 Android 工程并产出 debug APK。
- `.github/workflows/build-ios.yml`：在 macOS runner 产出无签名模拟器 App；真机需自行签名。
- **本机构建限制（如实披露）**：当前环境是无 GUI Linux 容器，没有 Android SDK、Xcode、macOS，因此未在本机编译或真机安装 APK/IPA；已验证同步后的 `mobile/www` 资产完整、浏览器端离线 E2E 与 Capacitor 配置逻辑。安装包由 GitHub Actions 或你的本地 Android Studio/Xcode 生成。

---

## 三、核心工作流

1. **手写**：输入字符或按字库「载入未写字」→ 选笔锋（硬笔/毛笔/马克笔）→ 在米字格书写（压感、撤销、笔顺箭头）→ 保存。同一字可多次书写形成多个变体，也可选「部件位置」标记左/右/上/下/包围等；写部首时选择对应位置形态会用于整字合成。
2. **照片识别**：上传纸稿 → 自动切分或网格切分 → 模板预填或内置 RapidOCR（本地 WASM，默认勾选）识别中英文/数字 → 核对/修改字符与位置 → 导入并描摹为矢量。字格会显示 OCR/模板/手动来源与置信度。
3. **部件推广**：选择字符集或指定字符，按 IDS 结构树调用已写部件合成；缺位置部件时自动尝试部首等价借用并变形；可选混合模式用系统字形补齐缺失部件。
4. **AI 补全**：选择「只补全输入字符」或「整个字符集」；汉字优先 IDS 合成，合成不了则本地风格迁移；一次最多处理 3000 个新字符，已手写与已生成的自动字形会跳过，重复点击可继续补完大字符集；不覆盖手写字形。
5. **微调管理**：缩放/位移/旋转、部件位置、备注、切换笔锋、逐笔反向、删除；拆解检查面板标注「借自某字」「自动变形适配位置」。
6. **导出**：选择字符集、变体数、补齐与本地风格补全开关 → 纯 JS 生成 TTF/WOFF → 实时预览（连续重复字观察 `calt` 轮换）→ 下载。

离线模式与 Python 后端模式使用**同一套前端 UI 和同一套 `/api/*` 语义**：`web/offline/api.js` 在浏览器内拦截 `InkOffline.request(path, init)` 并路由到本地引擎；离线模式下字体 URL 为 `blob:`，不会追加缓存破坏参数。

---

## 四、离线引擎架构（`web/offline/`）

| 模块 | 职责 |
| --- | --- |
| `api.js` | `window.InkOffline`：IndexedDB 存储、离线 `/api/*` 路由（项目/字形/照片/合成/解释/风格/AI/覆盖/构建）、字体 Blob URL、配额错误提示 |
| `ocr.js` | 懒加载 ONNX Runtime Web 与 `rec.onnx`/`keys.txt`；Otsu 紧裁→48×48 归一化→CTC 贪心解码；`autoTiles`（连通域、重叠框迭代合并、行聚类+行内排序）与 `gridTiles`；长边限 2400 |
| `ids.js` | 解析 88,937 条 IDS；位置槽位与形态表；部首等价借用表；`synthesizeVariant`/`explainChar`/`components`（错误格式与 Python 版一致） |
| `geom.js` | `window.InkGeom`：有向面积/笔锋方向与压感轮廓、变体仿射、位图描摹、精确欧氏距离变换（EDT）、连通域、模糊/Otsu、确定性噪声、二值掩膜栅格化等 |
| `style.js` | Canvas 2D 系统字体栅格化（多字体栈）、风格分析、SDF 调粗细+噪声扰动+描摹的本地风格迁移、系统原样轮廓回退；渲染尺寸 288 px（较 392 px 速度约 1.85×，轮廓仍为归一化矢量） |
| `font.js` | `window.InkFontBuilder`：`glyf`（短向量+repeat 压缩）、`cmap` format 4、`hmtx`/`head`/`hhea`/`maxp`/`OS/2`/`name`/`post`、`GSUB`（`rand` AlternateSubst + `calt` 链式上下文）组表、WOFF（`CompressionStream('deflate')`） |
| `charsets.js` | 字符集索引（`window.InkCharsets`） |
| `ids.tsv` / `ids_sample.tsv` | 完整 IDS 表 / 72 条样例（GPLv2 数据，声明见 `IDS_NOTICE.md`） |
| `ocr/rec.onnx`、`ocr/keys.txt`、`ocr/vendor/*` | PP-OCRv4 识别模型、字典、ONNX Runtime Web 1.20.1 运行时（Apache-2.0 / MIT） |
| `THIRD_PARTY_NOTICES.md`、`IDS_NOTICE.md` | 离线包内第三方许可与 GPLv2 数据声明 |

离线模式下的 `info` 返回版本 `0.3.0`、IDS 完整度、OCR/AI 状态与字符集列表；`sw.js`（`inkfont-shell-v4`）预缓存全部外壳与离线资产（单项失败不阻断安装），导航请求网络优先并回退缓存，`/api/*` 永不缓存。

---

## 五、可选 Python 后端（服务器模式 / 开发）

仍保留 0.2.0 的 Python FastAPI 实现，用于桌面 `--server-mode`、开发调试或与旧接口对照：

```bash
python3 -m venv .venv && source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
python scripts/download_ids.py                       # 可选：下载完整 IDS 到 data/ids.tsv（运行时副本；web/offline/ids.tsv 已随仓库）
python server.py                                     # http://127.0.0.1:8000/?offline=0
```

- 服务器模式地址：`http://127.0.0.1:8000/?offline=0`（或页面左下角“后端服务”按钮输入地址）。
- 后端模块：`fontstudio/{app,synth,stylefill,imaging,fontbuilder,fallback,strokes,ai,storage,charsets,ids_data}.py`。

### 环境变量（仅后端/服务器模式）

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `INKFONT_RUNTIME` | 项目、上传图片、导出字体保存目录 | 仓库 `runtime/`；桌面端为系统用户数据目录 |
| `INKFONT_IDS_FILE` | 完整 IDS 表路径（后端模式） | `data/ids.tsv`，不存在时回退 `data/ids_sample.tsv` |
| `INKFONT_FALLBACK_FONT` | 系统基础字体（hybrid / 风格补全 / 原样回退） | 自动探测 Noto CJK / 微软雅黑 / 苹方 等 |
| `INKFONT_AI_BASE_URL` | 可选外部字形生成端点（配置后优先使用） | 空（使用内置本地风格引擎） |
| `INKFONT_AI_API_KEY` / `INKFONT_AI_MODEL` / `INKFONT_AI_TIMEOUT` | 外部端点鉴权、模型名、超时秒数 | 空 / 空 / 120 |

### HTTP API 摘要（后端模式；离线 `api.js` 实现同名路由）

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

交互式文档：后端启动后访问 `/docs`。

---

## 六、测试与验证记录（0.3.0 离线版）

```bash
pip install -r requirements-dev.txt
python -m pytest tests -q          # Python 后端回归用例（21 个）
python scripts/demo.py --build     # 可选：后端演示项目 + examples/InkFont-Demo-Regular.*
```

本机（2026-12-28，Linux 容器，Chromium/Playwright）实际执行的离线验证：

- **静态 smoke / 默认离线**：`http://127.0.0.1:8780/index.html`（无参数）自动 `state.localMode=true`，显示「离线本地 / 88937 条 · 完整 / 本地就绪」，无 JS 报错。
- **离线 UI 端到端**（`/tmp/test_offline_ui.py`）：毛笔笔锋在画布写 3 笔 → 保存 `永`（`source=hand, brush=brush`，3 条轮廓）→ 照片网格 1×11 OCR 识别 `永和九岁在癸全能龍A9` 全对（2.49 s）→ 导入 11 个 `photo` 字形 → AI 补全 `清晴明`（3 字 0.41–0.53 s，本地风格 3）→ 自定义字符导出 `永和九岁A9清`：7 字、8 字形、1 个多字形字、0 缺失、TTF 5.0 KB → 点击下载得到 `InkFont-Regular.ttf`（5,128 B）。
- **离线字体质量校验**：fontTools 读取 TTF 表完整、`numGlyphs=9`、cmap 7 字、name `离线手写体 Regular`、GSUB 含 `calt`/`rand`；修复 glyf 短向量符号位后，cmap 全部 7 字解码 bbox 与头部一致、0 mismatch；PIL 以 160 px 实际渲染 `永和九岁A9清` 正确；uharfbuzz 塑形 `永永永A` 得 gid `[1,2,1,6]`（2 变体轮换）。
- **离线 OCR 专项**（`/tmp/test_ocr_browser.py`）：网格 1×11 与自动切分（连通域 + 重叠框合并 + 行聚类排序）均 11/11 正确、顺序一致、无需模板；置信度 0.990–1.000。
- **离线 API 专项**（`/tmp/test_engine_api.py`）：手写 3 个「女」变体 + A → 构建 `女A9`（2 字 4 字形）；「江」由 `水` 借用合成（`borrowed=true`）；写「手」后「打」合成成功并解释 `扌` 借自手；`gb2312` coverage 7808 字统计正常；本地 AI 补全 7 字（跳过已手写 A）0.5 s，二次 `skip_existing` 只补新增字；GB2312 前 500 字风格补全 14.4 s（0 失败）、构建 97 ms、IndexedDB 回读 20 ms。
- **真正断网 PWA**（`/tmp/test_offline_pwa.py`）：启动独立静态服务 → 加载页面等待 SW 缓存 26 项（含 `ids.tsv`、`rec.onnx`、ORT wasm/mjs、JS 模块）→ **终止静态服务并 `context.set_offline(True)`** → 重载仍显示「88937 条 · 完整 / 本地就绪 / 离线本地」→ 断网状态下照片 OCR 11/11 正确、导出 4 字成功、无报错。
- **移动视口**：390×844 触屏模拟下各标签页横向溢出 0，离线模式正常；更新后的移动截图见 `docs/screenshots/mobile-write.png`。
- **移动端资源同步**：`python3 scripts/sync_mobile.py` 后 `mobile/www` 含 `offline/ids.tsv`、`offline/ocr/rec.onnx`、`offline/ocr/vendor/*` 等共 25 个文件、24 MB，`sw.js` 已移除。
- **桌面启动器**：`python3 desktop/launcher.py --no-window --no-ids-download --port 8790` 输出 `http://127.0.0.1:8790/?offline=1`（离线默认），`/offline/ids.tsv` 可访问（88,939 行）；`/api/info` 返回版本 `0.3.0`。
- **未在本机完成**：完整 GB2312 7808 字一次性风格补全的端到端计时（按 29 ms/字推算约 4 分钟，已验证 500 字）；真实手机/触控笔压感；APK/IPA/Windows EXE 编译与真机安装（环境无 SDK/Xcode/PyInstaller）。

---

## 七、目录结构

```
fontstudio/              Python 后端（可选服务器模式）
  app.py                 FastAPI 路由
  strokes.py             压感 + 笔画方向笔锋轮廓
  synth.py               IDS 结构拆解、位置形态选择、部首借用、合成
  stylefill.py           内置本地 AI 风格学习与风格迁移（Python 版）
  imaging.py             切字、RapidOCR/Tesseract OCR、位图描摹
  ai.py                  本地引擎 + 可选外部 HTTP 模型适配
  fontbuilder.py         TTF/WOFF 生成、GSUB rand/calt、风格补全集成
  storage.py / charsets.py / ids_data.py / fallback.py
web/                     原生 JS PWA（手写/照片/部件/AI/微调/导出）
  offline/               ★ 纯前端离线引擎（api/ocr/ids/geom/style/font/charsets + 资产）
    ids.tsv              完整 IDS 表 88,937 条（GPLv2，独立数据）
    ocr/rec.onnx         PP-OCRv4 识别模型（Apache-2.0）
    ocr/vendor/          ONNX Runtime Web 1.20.1 WASM（MIT）
    IDS_NOTICE.md / THIRD_PARTY_NOTICES.md
  sw.js                  Service Worker（inkfont-shell-v4，预缓存离线资产）
  manifest.webmanifest   PWA 清单
desktop/                 PyWebView 启动器（默认离线）+ PyInstaller spec
mobile/                  Capacitor 6 配置与 npm 脚本（sync:web 复制离线引擎；android/ios/www 不入库）
scripts/                 IDS 下载、演示、移动端同步、原生工程补丁
tests/                   pytest 用例（21 个，后端）
data/ids_sample.tsv      72 条手写 IDS 样例（完整表在 web/offline/ids.tsv）
data/IDS_NOTICE.md       IDS 数据 GPLv2 来源与许可声明
examples/                演示笔画数据与演示字体
docs/screenshots/        界面截图
.github/workflows/       桌面三端、Android APK、iOS 模拟器构建工作流
```

---

## 八、已知边界（如实说明）

- **完全离线与系统字体**：离线模式不联网，但本地风格补全/系统回退会通过 Canvas 2D 读取设备上的系统字体（Windows 的微软雅黑/宋体、macOS/iOS 的苹方/宋体、Android 的 Noto CJK 等）。不同设备系统字体不同，风格补全结果会有差异；若目标设备缺少可用 CJK 字体，则只能用已手写/照片/IDS 合成字形，未覆盖字符会在导出统计中列为缺失。若导出字体用于商业再分发，请核对基础字体的许可，或关闭回退与本地风格补全。
- **“AI 补全”的实质**：内置的是本地风格迁移（学习倾斜、粗细、宽高比、抖动，对系统字形/IDS 骨架做变形与质感处理），不是神经网络生成模型；好处是完全离线、无密钥、速度快，局限是未覆盖字符的字形骨架来自系统字体，不是凭空创作。
- **OCR 的局限**：PP-OCRv4 识别模型面向印刷体/工整字；潦草连笔手写可能识别错误，可用“按顺序预填字符”模板并逐格修改。离线模型为识别（rec）单字模型，自动切分依赖连通域，粘连严重的整页照片建议用网格切分。
- **IDS 数据许可**：`web/offline/ids.tsv` 为 cjkvi-ids/CHISE 的 GPLv2 数据，作为独立数据文件随包分发，不改变主程序 MITNC-1.1；再分发请保留 `IDS_NOTICE.md`、上游版权头与 GPLv2 文本。`data/ids.tsv` 是本地下载副本（gitignore），仓库/离线包实际使用的是 `web/offline/ids.tsv`。
- **`rand` 特性**：不同排版引擎支持不一致；`calt` 在主流浏览器中生效更稳定。
- **安装包构建**：当前环境无 Android SDK / Xcode / macOS / PyInstaller，未在本地编译 APK、IPA 或 Windows EXE；已提供 Capacitor/PyInstaller 配置与 GitHub Actions 工作流，需在对应系统或 CI 上生成并做真机验收。首次安装 PWA 仍需一次联网/本地静态加载来缓存约 24 MB 资产；原生 App 安装包则已内置全部资产，装上即离线。
- **体量**：离线资产约 24 MB（完整 IDS 2.1 MB + PP-OCRv4 10.8 MB + ORT WASM 11 MB），仓库因此增加约 24 MB 二进制文件。

---

## 许可

源代码以 **MITNC-1.1** 许可发布（Source-Available License，非 OSI 开源；全文见 [`LICENSE`](LICENSE)，`SPDX-License-Identifier: LicenseRef-MITNC-1.1`）。

- 第三方组件/数据：cjkvi-ids/CHISE IDS 数据（**GPLv2**，独立数据文件，见 [`data/IDS_NOTICE.md`](data/IDS_NOTICE.md)）、PP-OCRv4 模型（Apache-2.0）、ONNX Runtime Web（MIT）、RapidOCR/Tesseract、系统字体等，详见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。
- 用户手写、拍摄、微调或部件合成的字形权利归用户所有；开启回退/本地风格补全时，导出成品中来自系统字体的部分需遵守对应字体许可。
