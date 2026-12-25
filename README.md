# InkFont Studio · 手写字体工坊

把自己写的字变成可安装的电脑/手机字体。支持**中英文、数字、标点、日文假名**，覆盖 **GB2312 / GBK / CJK** 等主流字库；支持数位板、Apple Pencil、安卓触控笔压感，支持照片识别成字形、手动微调、AI 补全，以及「写少量部件 → IDS 部首合成 → 推广到整个字库」。

仓库地址（待推送）：`https://github.com/A-A-RON01/inkfont-studio`

> **许可提示**：本项目采用 **MITNC-1.1（MIT + No Capture）**。官方文本自述为 *Source-Available License (Not OSI Open Source)*：它保留了 MIT 的宽松授权（允许商用、修改、分发），但额外排除从事「非对称限制 / VIP 封闭访问」基础模型业务的 Excluded Party。它**不是** AGPL，也**不是**带 NC（非商用）条款的协议。详见 [LICENSE](LICENSE) 与下文「许可」一节。

![InkFont Demo 演示字体](examples/demo_preview.png)

*上图：`scripts/demo.py` 用 21 个简笔部件经 IDS 部件合成出的 18 个汉字（非真实手写扫描件，用于快速试玩全流程）。*

---

## 1. 它解决什么问题

| 你的需求 | InkFont Studio 的做法 |
| --- | --- |
| 创建自己的字体，中英文/数字/主流字库 | 手写板采集笔画 → 压感变宽轮廓 → 导出 `.ttf` / `.woff`，字符集含 Latin、CJK 标点、假名、GB2312、GBK、CJK、全部约 2.2 万字 |
| 安卓 / 苹果 / Windows | 响应式 Web/PWA（手机、平板、桌面浏览器，可「安装到主屏幕/桌面」）+ 本机 Python 后端；手机通过同一局域网/服务器地址访问 |
| 数位板 / Apple Pencil / 安卓笔压感 | 前端用 Pointer Events 读取 `pointerType === "pen"` 的 `pressure`，按压力逐点改变笔画宽度；支持 `activePointer` 防手掌误触、倾斜/速度兜底 |
| 照片识别字形 | 拍照/上传 → 网格切分或自动连通域切分 → 模板字串或 Tesseract OCR 给初识别 → 自动描摹轮廓入库，可勾选、可改字、可批量设置部首位置 |
| 微调修改 | 每个字形支持横向/纵向缩放、位移、旋转、备注、部首位置、删除变体；实时轮廓预览；支持单笔反向（笔画方向） |
| AI 补全，少写推广全库 | 两条路线：① 内置**汉字部件合成**（IDS 拆解，离线、确定）；② 可插拔 **AI 补全 HTTP 接口**（自带风格参考字形，返回 PNG 后自动矢量化） |
| 中文字体特化：部首推广且位置形态不同 | 使用 CJKVI IDS（如 `好 = ⿰女 子`、`草 = ⿱艹 早`）。每个部件可按 `default / left / right / top / bottom / middle / inside / enclosing / overlay` 保存不同变体；合成时按子节点位置挑选对应变体（例：`林` 左侧用「木·left」，右侧用「木·default」） |
| 整库手写 + 部分补充 | 任一字符既可整字手写，也可只写部件由系统合成；合成支持递归拆解（`草 → 艹 + 早`），也支持系统字体兜底（`hybrid`）；手写字形永不被自动合成覆盖 |
| 一个字对应多个字体随机出现 | 同一字符可保存 1–8 个变体；导出时生成 OpenType `rand`（AlternateSubst，随机选变体）与 `calt`（相邻同字交替，`base → a1 → a2 → a1…`，相邻不重复） |
| 笔画方向 | 采集时记录每笔点序（方向），画布上标注笔顺编号与方向箭头；可单笔反向；方向决定笔画起止与轮廓几何，而非仅装饰 |

---

## 2. 快速开始

环境要求：**Python 3.10+**，现代浏览器（Chrome / Edge / Safari 15+ / Firefox）。

```bash
git clone https://github.com/A-A-RON01/inkfont-studio.git
cd inkfont-studio
python -m venv .venv && source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt

# 可选 1：下载完整 IDS 拆解表（约 2.1 MB，88,938 条；不下载时使用内置 72 条样例，只能合成少量汉字）
python scripts/download_ids.py

# 可选 2：复用本机系统字体兜底（需要系统装有 Noto Sans/Serif CJK 等 CJK 字体；也可通过 INKFONT_FALLBACK_FONT 指定）
# 可选 3：安装 tesseract（带 chi_sim + eng 语言包）以启用照片 OCR 初识别
#         macOS: brew install tesseract tesseract-lang ；Debian/Ubuntu: sudo apt install tesseract-ocr tesseract-ocr-chi-sim

python server.py
# 浏览器打开 http://127.0.0.1:8000
```

- 手机/平板访问：确保手机与电脑在同一 Wi-Fi，用电脑局域网 IP 访问 `http://<电脑IP>:8000`。
- **PWA 安装**（主屏幕/桌面图标、离线缓存静态页面）需要 **HTTPS** 或 `localhost`。局域网 HTTP 下页面可正常使用，但 Service Worker 与「安装」按钮会被浏览器禁用；正式部署请放在 HTTPS 反向代理后面。
- 想立刻看效果：`python scripts/demo.py --build` 会创建一个「InkFont 演示」项目并重建 `examples/InkFont-Demo-Regular.*`，在页面顶部项目下拉框选中它即可看到 18 个合成汉字与导出的字体。

### 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `INKFONT_RUNTIME` | `./runtime` | 工程、上传图片、导出字体的存放根目录 |
| `INKFONT_IDS_FILE` | `data/ids.tsv`（不存在则 `data/ids_sample.tsv`） | 完整 IDS 文件路径 |
| `INKFONT_FALLBACK_FONT` | 自动探测 Noto CJK / 文泉驿 / 微软雅黑 / 苹方等 | 系统回退字体路径 |
| `INKFONT_AI_BASE_URL` | 空（关闭 AI 补全） | AI 补全服务根地址，例如 `https://your-host/v1` |
| `INKFONT_AI_API_KEY` | 空 | 以 `Authorization: Bearer <key>` 发送 |
| `INKFONT_AI_MODEL` | 空 | 透传给服务端的模型名 |
| `INKFONT_AI_TIMEOUT` | `60` | 请求超时秒数 |

---

## 3. 界面截图

> 截图由仓库测试中的 headless Chromium 实际运行生成，展示桌面与手机视口；截图文件位于 `docs/screenshots/`。

| 手写 · 压感 · 笔顺方向 | 照片识别 · 切字与导入 |
| --- | --- |
| ![手写界面](docs/screenshots/desktop-write.png) | ![照片识别](docs/screenshots/desktop-photo.png) |

| 部件推广 · IDS 解释 | 导出 · 多变体 font-feature |
| --- | --- |
| ![部件推广](docs/screenshots/desktop-radical.png) | ![导出](docs/screenshots/desktop-export.png) |

| 微调与笔画反向 | AI 补全 |
| --- | --- |
| ![微调](docs/screenshots/desktop-tune.png) | ![AI 补全](docs/screenshots/desktop-ai.png) |

| 手机 · 手写 | 手机 · 导出 |
| --- | --- |
| ![手机手写](docs/screenshots/mobile-write.png) | ![手机导出](docs/screenshots/mobile-export.png) |

---

## 4. 使用流程（六个页签）

1. **手写**：选字（可输入任意字符或从字符集选下一个未写的字）→ 在米字格里用鼠标/手指/触控笔书写。工具栏可切笔宽、撤销、清空、保存；支持 `pointerType=pen` 的真实压感（Apple Pencil / S Pen / Wacom 笔），也支持鼠标与触摸兜底；右侧显示队列、常用部首快捷键、每个笔画的笔顺号与方向箭头、已保存变体缩略图（可点选继续写同字另一变体）。「下一字」会自动跳到当前字库里下一个未保存的字。
2. **照片识别**：拖入或选择手写照片 → 选「网格切分」（行×列）或「自动切分」（连通域聚类）→ 填模板字串（如 `永和九岁`）或勾选 OCR 初识别 → 检查每个字格：可改识别出的字、单独勾选/取消、给某格指定部首位置（如 `left`）→ 一键导入为 `photo` 字形，自动矢量化。已导入的格子会取消勾选。
3. **部件推广**：选字符集（如 GB2312）或输入指定汉字（如 `好明林`）→ 点「开始合成」。系统逐字查 IDS、按位置挑部件变体、合成整字；已手写的字不会被覆盖。结果显示成功/失败数、缺失部件统计，并可「去写」缺失部件。右侧「拆解检查」可以输入单字查看结构、每个叶子部件是否就位以及实际用了哪个变体。
4. **AI 补全**：查看 AI 配置状态（未配置时给出环境变量提示）；输入一批字符，按下方契约调用外部服务，返回结果自动描摹入库为 `ai` 字形（不覆盖手写）。
5. **微调管理**：搜索/筛选字形，切换变体，滑杆调整 `sx / sy / dx / dy / rot` 并实时预览轮廓；设置部首位置、备注；删除变体；查看每个笔画的起止方向并「反向」单笔（`POST .../reverse`）。
6. **导出**：设置字体家族名、样式、字库范围（内置字符集或自定义字符）、每字最多变体数、是否包含系统回退、是否允许系统混合补全 → 构建。页面实时展示统计（总字数、变体字形数、多字形字数、缺失清单、来源分布、GSUB 特性是否启用）并提供 TTF / WOFF 下载与 FontFace 实时预览。

---

## 5. 关键实现说明

### 5.1 压感与笔画轮廓
- 画布监听 Pointer Events，保存每笔 `{points: [[x, y, pressure], ...], width}`（坐标归一化到 0–1，y 向上）。
- `fontstudio/strokes.py` 将折线按点压力变宽：每点局部半径 `width * (0.35 + 1.3 * pressure)`（钳制范围内），用圆角连接/端点生成顺时针多边形轮廓；单点触笔生成圆点。
- 鼠标/触摸事件的压力固定为 0.5（或浏览器给出的 `pressure`）；`pointerType=pen` 会记录真实压力并在界面显示「触控笔 · 压感 0.xx」。
- 轮廓在导出时自动放置到 1000 UPM 字身框（保留 6% 边距），并按字体 ascender/descender 设定度量。

### 5.2 IDS 部首合成与位置变体
- 数据格式：`U+XXXX<TAB>字符<TAB>IDS 表达式`，支持 `⿰ ⿱ ⿲ ⿳ ⿴ ⿵ ⿶ ⿷ ⿸ ⿹ ⿺ ⿻` 及三元 IDS（`⿲木木木` 等）。递归拆解到单字叶子；遇到无法继续拆的部件即视为叶子。
- 位置映射：`⿰` → left/right；`⿱` → top/bottom；`⿲` → left/middle/right；`⿳` → top/middle/bottom；`⿴` → enclosing/inside；`⿵ ⿶ ⿷` → enclosing + inside（按上/下/右包围分别微调内框比例）；`⿸ ⿹` → 左上/右上包围 + inside；`⿺` → 左下包围 + inside；`⿻` → overlay。
- 选择变体：`pick_component_variant` 优先按「子节点位置」精确匹配 `position`，否则用 `default`，再否则回退；`manual` 手写变体优先于自动合成变体。可选的系统兜底（`allow_system=True`）在缺少部件时从回退字体裁出对应部件轮廓，结果来源记为 `hybrid`。
- 合成是**非破坏性**的：每个字符最多保留一个 `auto=true` 的自动变体，重复运行时刷新它；存在任意手写/照片/AI 变体时跳过不覆盖（`skipped_hand` 计数）。
- 公开接口：`GET /api/idinfo/{字符}` 查 IDS 信息；`GET /api/projects/{pid}/explain/{字符}` 查看拆解树与部件是否就位；`GET /api/projects/{pid}/components` 查看部件库。

### 5.3 多字形与随机/交替出现
- 每个字符保存 1–8 个变体（`variants_per_char`），导出时第一个变体作为基础字形，其余生成 `.a1`、`.a2`… 备用字形。
- **`rand`**（`GSUB` AlternateSubst）：`sub base from [alt1 alt2 ...]`，支持该特性的排版引擎会在备用字形中任选。随机性由排版引擎控制，**不同浏览器/软件支持程度不同**（部分环境可能忽略 `rand` 或表现固定）。
- **`calt`**（Contextual Alternates）作为高兼容兜底：`fontstudio/fontbuilder.py` 为每个字符生成独立的顺序 lookup（避免 fontTools 合并规则导致只用到两个字形），相邻相同字符依次呈现 `base → a1 → a2 → a1 → …`，**相邻绝不重复**；对 2 个变体即 `base ↔ a1` 交替。变体数 ≥ 3 时 `calt` 至少循环使用前三个变体，更多变体由 `rand` 覆盖。
- 已用 HarfBuzz 0.57 实际整形验证（`tests/test_fontbuilder.py`）：3 变体时 `女女女女` → `uni5973, uni5973.a1, uni5973.a2, uni5973.a1`；关闭 `calt` 时 `rand` 输出备用字形。

### 5.4 照片识别
- `POST /api/projects/{pid}/photo/segment`（multipart）：接收图片、`rows`、`cols`、`template`、`use_ocr`。
  - 网格模式（`rows>0 and cols>0`）：等分切格，逐格按自适应阈值/OTSU 取墨迹包围盒。
  - 自动模式：二值化 → 形态学膨胀 → 连通域 → 过滤噪点 → 按行聚类、再按 x 排序，自动给出 bbox。
  - 字符初值：模板按网格顺序分配；否则若 tesseract 可用则逐格 OCR（`chi_sim+eng`）；都没有时空着由用户填写。手写 OCR 准确率有限，它只是「初识别」，**必须由用户核对/改正**。
- `POST .../photo/import`：对每个勾选的 bbox 用 `cv2.findContours` + Douglas-Peucker 化简描摹轮廓，归一化后入库为 `photo` 变体；返回 `added / failed / summary`。
- 支持上传的图片类型由 OpenCV 解码（PNG/JPG/BMP 等）；单文件上限 40 MB。

### 5.5 AI 补全接口契约
本仓库**不内置模型、不发送任何密钥到第三方**。配置 `INKFONT_AI_BASE_URL` 等环境变量后，后端向 `<BASE_URL>/complete` 发送：

```json
{
  "task": "glyph_style_transfer",
  "chars": ["永", "和"],
  "style_refs": [{ "char": "永", "contours": [[[0,0],[0,1], ...]] }],
  "canvas": 512,
  "format": "png_base64"
}
```

服务端任选以下两种响应之一（HTTP 200）：

```json
{ "glyphs": { "永": "<PNG 的 base64>", "和": { "png_base64": "<PNG 的 base64>" } } }
```

```json
{ "images": [{ "char": "永", "image_base64": "<PNG 的 base64>" }, { "char": "和", "image_base64": "<PNG 的 base64>" }] }
```

返回的 PNG 必须是该字风格化后的字形图（建议白底黑字或透明底黑字）。后端自动阈值化、取最大轮廓、描摹为矢量轮廓并以 `source="ai"` 入库（同样不覆盖手写）。未配置时接口返回 `{"ok": false, "hint": ...}`，前端显示配置指引。`style_refs` 当前发送最多前几个参考字的轮廓坐标数组，调用方也可忽略。

### 5.6 导出与回退
- `POST /api/projects/{pid}/build`：接受 `charset`（`latin`, `cjk_punct`, `kana`, `gb2312`, `gbk`, `cjk`, `all`, `custom`）、`custom_chars`、`family`、`style`、`include_fallback`、`allow_hybrid`、`variants_max`。
- 生成顺序：手写/照片/AI 变体优先 → 自动合成（按 `settings.synth_enabled`，默认开启）→ 若允许回退，用系统 CJK 字体补齐缺失字符（`source="fallback"`）。每个字最多取 `variants_max` 个变体（1–8，默认 3）。
- 产品：`runtime/fonts/<pid>/<Family>-<Style>.ttf`、同名 `.woff`、以及 `<Family>-<Style>.report.json`（统计、来源、特性、URL）。名称表（name ID 13/14）写入 `Licensed under MITNC-1.1 (MIT + No Capture License). See LICENSE.` 与上游 MITNC 链接。
- 不依赖 `brotli` 因此暂不产出 WOFF2；TTF/WOFF 可直接用于 Windows/macOS/Android/iOS 系统安装或网页 `@font-face`。

---

## 6. 测试与演示

```bash
pip install -r requirements-dev.txt
python -m pytest tests -q        # 16 个用例：笔画几何 / IDS 合成 / 字体构建与 GSUB / API 全流程
python scripts/demo.py --build   # 创建演示项目并重建 examples/InkFont-Demo-Regular.{ttf,woff}
```

测试覆盖要点：
- 压感越大笔画越宽；单点触笔成圆点；轮廓均为顺时针；变换（缩放/平移/旋转）数值正确。
- IDS 查询；缺少部件时给出 `{char, position}` 缺失报告；`林` 左右 `木` 选中不同变体；不覆盖手写；重复合成只保留一个自动变体并会刷新；系统字体 `hybrid` 兜底；拆解解释。
- 3 变体导出：字符集/缺失统计、`rand` 与 `calt` 特性存在、HarfBuzz 整形结果、名称表许可字段；回退字体补齐。
- API：项目/字形/微调/单笔反向/导出下载/字体文件内容；照片网格 2×3 与自动切分、按位置导入、错误 tile 报告；AI 未配置时优雅返回。

演示字体与简笔数据：
- `examples/demo_strokes.json`：21 个部件的简笔笔画（女、子、木 default+left、日、月、口、氵、艹、亻、十、寸、马、田、力、竹、毛、小、大、土、工、巴）。
- `examples/InkFont-Demo-Regular.ttf / .woff`：由 `好明林李休杏呆时江妈吧苗笔尖尘早男` 18 字合成，字形仅作流程演示，不代表真实手写水平。
- `examples/demo_preview.png`：演示字体渲染预览。

---

## 7. 平台现状（如实说明）

| 目标 | 当前状态 |
| --- | --- |
| Windows / macOS / Linux 桌面 | ✅ 浏览器打开本机 `http://127.0.0.1:8000` 完整使用；可安装为 PWA/桌面快捷方式（HTTPS 或 localhost） |
| Android | ✅ 手机 Chrome 访问后端地址，可作为 PWA 添加到主屏幕；安卓触控笔通过 Pointer Events `pressure` 采集（已做合成 `pointerType=pen` 事件测试，未在真实机型逐一手测） |
| iOS / iPadOS | ✅ Safari 访问后端地址，可「添加到主屏幕」全屏使用；Apple Pencil 压感依赖 iPadOS 13+ Safari Pointer Events（已按规范实现，**未在真机 iPad 上实测**） |
| 独立原生安装包 | ⚠️ **本仓库未包含 APK / IPA / EXE 构建产物**。后端是 Python/FastAPI，手机端需要能访问该后端（同 Wi-Fi 或公网部署）。项目 `/api/info` 预留了 Tauri（Windows 外壳）与 Capacitor（Android/iOS 外壳）的平台标识，后续可作为打包方向；壳内仍需解决 Python 后端的承载方式（内置或远程）。 |
| 离线 | 🔌 前端静态资源由 Service Worker 缓存；手写绘制可离线进行，但保存/合成/导出需要连接后端。 |

**未在真实设备/服务上验证的项**：Apple Pencil 实机压感、安卓 S Pen 实机、Wacom 数位板实机、真实 AI 服务端点、Tesseract 对真实手写照片的识别准确率（仅用合成印刷样张测试）、大字符集（GBK/CJK 全量）的完整构建耗时（建议先用常用字/自定义字符集分批构建；完整 IDS 下载后合成 2 万字属于可预期但未做性能基准的场景）。

---

## 8. 目录结构

```text
inkfont-studio/
├── fontstudio/            # FastAPI 后端
│   ├── app.py             # 路由与请求模型（/api/*）
│   ├── config.py          # 路径、环境变量、回退字体探测
│   ├── storage.py         # 项目/字形/变体 JSON 存储
│   ├── strokes.py         # 压感折线 → 多边形轮廓、变换
│   ├── charsets.py        # latin / cjk_punct / kana / gb2312 / gbk / cjk / all
│   ├── ids_data.py        # IDS 表读取、拆解、位置解析
│   ├── synth.py           # 部件合成、位置变体选择、解释、部件库
│   ├── fallback.py        # 系统 CJK 字体回退（fontTools 读取）
│   ├── imaging.py         # 图片解码、网格/自动切字、OCR、轮廓描摹
│   ├── ai.py              # 可选 AI 补全客户端（HTTP 契约）
│   └── fontbuilder.py     # TTF/WOFF 构建、GSUB rand/calt、报告
├── web/                   # 原生 JS PWA（无构建步骤）
│   ├── index.html / styles.css / app.js
│   ├── manifest.webmanifest / sw.js / icons/
├── scripts/
│   ├── download_ids.py    # 下载完整 IDS（GPLv2 数据，运行期获取，不入库）
│   └── demo.py            # 生成演示项目与演示字体
├── data/ids_sample.tsv    # 72 条内置样例（完整 data/ids.tsv 被忽略）
├── examples/              # 演示笔画、演示字体、预览图
├── tests/                 # pytest（16 个用例）
├── server.py              # python server.py / uvicorn server:app
├── requirements.txt / requirements-dev.txt
├── LICENSE                # MITNC-1.1（版权署名 A-A-RON01）
├── THIRD_PARTY_NOTICES.md
└── README.md
```

---

## 9. API 速览

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/api/health` | 健康检查 |
| GET | `/api/info` | 版本、字符集列表、IDS 是否完整、回退字体、AI/OCR 状态 |
| GET/POST | `/api/projects` | 列出/新建工程 |
| GET/PATCH/DELETE | `/api/projects/{pid}` | 读取/改名与设置/删除工程 |
| GET | `/api/projects/{pid}/glyphs` | 字形与变体摘要 |
| POST | `/api/projects/{pid}/glyphs/{ch}` | 保存一个手写/照片字形变体（自动生成轮廓） |
| PUT/DELETE | `/api/projects/{pid}/glyphs/{ch}/variants/{vid}` | 微调（变换、位置、备注等）/ 删除变体 |
| POST | `/api/projects/{pid}/glyphs/{ch}/variants/{vid}/reverse` | 将指定笔画的点序反向（`{"stroke": 0}`） |
| POST | `/api/projects/{pid}/synthesize` | 按字符列表或字符集批量 IDS 合成 |
| GET | `/api/projects/{pid}/explain/{ch}` | 查看某字的 IDS 拆解、部件是否就位 |
| GET | `/api/projects/{pid}/components` | 当前部件库（按字符+位置可用的变体） |
| GET | `/api/idinfo/{ch}` | 查询单个字符的 IDS 原始信息 |
| POST | `/api/projects/{pid}/photo/segment` | 上传照片并切字（multipart） |
| POST | `/api/projects/{pid}/photo/import` | 将选中的字格描摹入库 |
| GET | `/api/ai/status` | AI 补全配置状态 |
| POST | `/api/projects/{pid}/ai/complete` | 调用外部 AI 补全接口 |
| POST | `/api/projects/{pid}/build` | 构建 TTF/WOFF 字体并返回统计与下载链接 |
| GET | `/api/fonts/{pid}/{filename}` | 下载字体文件、WOFF 或报告 JSON |

---

## 10. 许可（MITNC-1.1）

- 本仓库**源代码**采用 **MIT + No Capture License (MITNC-1.1)**，SPDX：`LicenseRef-MITNC-1.1`。版权行已按模板改为 `Copyright (c) 2026 A-A-RON01`，其余条款保持官方原文（见 `LICENSE`）。
- 它**不是 OSI 认可的开源协议**，官方标题即写明 *Source-Available License (Not OSI Open Source)*；对未被排除的主体，权利与 MIT 基本一致：可免费使用、复制、修改、合并、发布、分发、再许可和/或销售，但必须保留版权声明、完整许可文本、SPDX 标识与归属信息（Section 1）。
- **Excluded Party**（Section 2）：指对公开第三方作品训练/后训练/委托训练通用或基础 AI 模型，且（i）对外公开模型通过策略/分类器/能力上限压制合法的科研（含 AI/ML 预训练、架构、分词器、优化器、扩展研究）而保留内部不受限版本；或（ii）对外仅以邀请/审查/政府指定/独家伙伴方式提供前沿通用模型或能力档位，同时不按公开、非歧视条款向公众提供实质同等能力的主体，及其控制集团、代理人、相关托管/分发中间商。被排除主体的使用许可自触发起终止，公开可验证地纠正连续 30 天后可自动恢复后续版本的权利。
- 与 NC（非商用）的区别：MITNC **不禁止一般商业使用**；它限制的是上述特定 AI 基础模型主体的「抓取/训练/蒸馏/评测/生成」等行为。若你需要的是「禁止一切商业使用」，MITNC 并不等价于 CC BY-NC；本仓库不另行附加 NC 条款。
- 第三方数据：完整 IDS 表来自 [cjkvi-ids](https://github.com/cjkvi/cjkvi-ids)（基于 CHISE），上游为 **GPLv2**，因此**不随本仓库分发**，由 `scripts/download_ids.py` 在运行期下载到被忽略的 `data/ids.tsv`。仓库内只包含自写的 72 条样例 `data/ids_sample.tsv`。更多见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
- 用户导出的自有字体：用户自己的字形数据归用户所有；若开启系统回退/混合补全，成品中来自回退字体的部分需遵守该字体的许可。

---

## 11. 致谢与参考

- IDS 数据：[cjkvi/cjkvi-ids](https://github.com/cjkvi/cjkvi-ids)（GPLv2，运行期下载）
- MITNC 模板：[the-shop/mitnc](https://github.com/the-shop/mitnc)
- 字体技术：[fontTools](https://fonttools.readthedocs.io/)、HarfBuzz、OpenCV、FastAPI