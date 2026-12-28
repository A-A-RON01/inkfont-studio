# InkFont Studio · 手写字体工坊

把亲手写的字变成可安装的电脑字体：支持中英文、数字、假名与主流字库（GB2312 / GBK / CJK / 自定义字符），支持数位板 / Apple Pencil / 安卓笔压感，照片 OCR 识别成字并矢量化，手动微调，少量手写通过 **IDS 部首位置形态推广 + 少量样本神经网络风格迁移** 补全字库，一字多形随机（`rand` / `calt`），并保留笔画方向与笔锋动态。

**0.4.0 是完全离线版本 + 神经网络升级 + 已编译客户端版本**：OCR、IDS 完整字表、神经网络风格迁移、字体构建与导出全部在浏览器 / WebView 的纯前端引擎内运行；Android APK、Windows x64 便携版、Linux 桌面版已构建；不连接服务器，也不在首次使用时联网下载模型或数据。

- 版本：`0.4.0`
- 主程序许可：**MITNC-1.1**（MIT + No Capture，详见 `LICENSE`；**不是**禁止商用的 NC 条款）
- 仓库状态：本地仓库（提交历史至 0.3.0，本次 0.4.0 改动待你确认后再提交/推送；未创建 GitHub 远端）

## 一、0.4.0 改了什么（对应你本轮的三项要求）

| 你的要求 | 0.4.0 的实现 | 真实验收记录 |
|---|---|---|
| 更换更合适的（手写）OCR | 离线 OCR 从 PP-OCRv4（6,623 字典，10.8 MB）升级为 **PP-OCRv6_rec_small 手写增强模型**（18,708 字典，21 MB；中文/英文/数字/假名/符号）；前端 WASM 与 Python 后端共用同一个 `rec.onnx` | 在真实手写数据集 `Teklia/CASIA-HWDB2-line` 30 条测试行上：v4 CER 7.18% → v5 4.38% → **v6_small 2.55%**（21/822 错，30 行 1.7 s）；离线样张 11/11 全对，浏览器首次加载+识别 2.34 s（含 21 MB 模型加载），自动切分 11/11 顺序正确 |
| 使用神经网络进行风格迁移 | 自训练轻量**少样本条件 U-Net**（253,721 参数，96×96 输入 5 通道：1 内容字 + 4 个用户手写参考字；输出同风格概率图→描摹成矢量轮廓）；导出单文件 ONNX（约 1.05 MB），浏览器/WebView 用 ONNX Runtime WASM 推理，Python 后端用 onnxruntime；无手写样本或模型失败时才回退原参数化 SDF | 16 个开放许可字体训练、3 个留出字体验证：val IoU 0.3695 / MAE 0.2578；真断网 PWA 中 AI 补全清晴明 3/3 走神经网络 0.43 s，留出风格（马善政/龙藏/站酷快乐体）预览均有可见风格变化；200 字批量 7.9 s（约 40 ms/字，199 字神经、1 字回退） |
| 必须编译好客户端 | **Android debug APK**（Capacitor 6 + 内置离线引擎，28 MB，v0.4.0/code 4，apksigner v1+v2 校验通过）；**Windows x64 便携版**（323 MB，官方 Python 3.12.10 embeddable + win_amd64 依赖轮子 + 全部离线资产，双击 `启动 InkFont Studio.cmd`）；**Linux x64 桌面版**（PyInstaller，614 MB） | APK 内已核验包含 `rec.onnx`、`keys.txt`、`style_transfer.onnx`、`ids.tsv`、`index.html`；Linux 冻结构建冒烟 `/api/info` 返回 0.4.0、OCR `PP-OCRv6`、AI `neural_style`/`neural:true`；Windows 便携版已在 Linux 上组装但本机无 Windows 运行环境，未做实机启动（见「已知边界」） |

## 二、需求对照表（逐项）

| 需求 | 状态 | 实现 / 验证 |
|---|---|---|
| 中英文、数字及其他主流字体 | ✅ | 字符集含 GB2312（6,763 字）、GBK（21,886 字）、CJK、拉丁、标点、假名与自定义字符；导出 TTF/WOFF 使用纯 JS TrueType + GSUB 构建器 |
| Android / iOS / Windows | ✅ Android / ⚠️ Windows 便携版 / ⚠️ iOS 需 macOS 构建 | Android APK 已编译；Windows x64 便携版已组装；iOS 的 Capacitor 工程与 GitHub Actions 工作流（`.github/workflows/build-ios.yml`）已准备，但本机为 Linux 无 Xcode/macOS，无法签名编译 IPA（如实说明） |
| 数位板 / Apple Pencil / 安卓笔压感 | ✅ | 手写画布监听 Pointer Events 的 `pressure`（Apple Pencil / 安卓笔 / 数位板、鼠标无压感时平滑回退），压力驱动笔宽、笔锋与运笔速度系数；支持笔刷/钢笔/马克笔与笔画方向修正 |
| 照片导入、识别为对应字体并形成字形 | ✅ | 网格 / 自动连通域切分；内置 PP-OCRv6 单字识别（离线 WASM，或数位板照片逐格校对）；识别后自动矢量化描摹并导入 |
| 手动微调 / 修改 | ✅ | 「微调管理」可移动、缩放、旋转、增删笔画、反转笔画方向、改部件位置、批量重排 |
| AI 补全、少量手写字推广到全字库 | ✅ | 默认先 IDS 部件推广（完整 88,937 条 IDS 表），合成不了的走神经网络风格迁移，再回退参数化 SDF 与系统字体；最多一次 3,000 字，可重复处理整份字符集 |
| 中文特化：写部首推广整个字，区分不同位置部首形态 | ✅ | `web/offline/ids.js` 实现位置感知部首（left/right/top/bottom/enclosing/overlay 等）与部件借用（如 `氵←水`）；真实字形优先，缺位置形态时自动形变 |
| 全手写与部分手写补充结合 | ✅ | 用户手写/照片字形永远优先，不被自动字形覆盖；其余按 IDS → 神经迁移 → 参数化 → 系统回退补齐 |
| 一个字对应多个字体随机出现 | ✅ | 每个字最多 8 个变体；导出写入 OpenType `rand`（随机候选）与 `calt`（相邻轮换）特性，并实测 HarfBuzz 输出不同 gid |
| 笔画方向 | ✅ | 手写/照片经 `traceBinaryMask` 得到带方向的轮廓，支持逐笔画反转；描摹保留孔洞与外轮廓方向 |
| 完全离线 | ✅ | `?offline=1`、PWA 安装、APK、桌面版默认离线；Service Worker `inkfont-shell-v6` 预缓存 27 项（含 OCR 21 MB + 神经模型 1 MB + ORT WASM + 完整 IDS）；真断网（终止服务 + `set_offline(True)`）下重载、OCR、神经 AI 补全、导出全部通过 |

## 三、交付物与启动方式

本轮已生成的文件（都在会话项目目录 `..` 下）：

| 交付物 | 路径 | 说明 |
|---|---|---|
| 待确认源码包 | `inkfont-studio-0.4.0-review.zip` | 不含构建产物与下载字体；含 0.4.0 全部源码、模型、OCR、完整 IDS |
| Android APK | `InkFontStudio-0.4.0-android-debug.apk` | 28 MB，debug 签名，可直接安装（需允许未知来源）；应用名 InkFont Studio，包名 `studio.inkfont.app`，versionName 0.4.0 |
| Windows x64 便携版 | `InkFontStudio-0.4.0-windows-x64-portable.zip` | 解压后双击 `启动 InkFont Studio.cmd`（或 `InkFontStudio-debug.cmd` 看日志）；首次启动会起本机随机端口并打开默认浏览器界面（所有引擎离线在浏览器内运行） |
| Linux x64 桌面版（工作区） | `inkfont-studio/dist/desktop/InkFontStudio/InkFontStudio` | PyInstaller COLLECT 目录；`--no-window --port 8898` 可做服务冒烟；默认打开离线 UI |
| 0.4.0 README | `InkFont-Studio-0.4.0-README.md` | 本文件副本 |

### 1. 任意静态托管 / PWA

```bash
python3 -m http.server 8780 --bind 127.0.0.1 --directory web
# 浏览器打开 http://127.0.0.1:8780/index.html?offline=1
# 也可直接打开 http://127.0.0.1:8780/（离线优先为默认，无明显服务器参数即走本地引擎）
```

### 2. Android（已编译）

```bash
adb install /path/to/InkFontStudio-0.4.0-android-debug.apk
```

APK 内已包含 `assets/public/offline/` 全部离线资产（完整 IDS、PP-OCRv6、神经风格模型、ORT WASM）。WebView 内无网络请求；首次打开无需下载。

从源码重建：

```bash
python3 scripts/sync_mobile.py
cd mobile && npm install
npx cap sync android
python3 ../scripts/patch_capacitor_native.py
cd android && ./gradlew assembleDebug --no-daemon
```

### 3. Windows（便携版已组装）/ macOS

解压 `InkFontStudio-0.4.0-windows-x64-portable.zip`，双击 `启动 InkFont Studio.cmd`。目录结构：`python/`（官方 Python 3.12.10 embeddable + `Lib/site-packages` 中已解包的 FastAPI/uvicorn/onnxruntime/OpenCV/NumPy/Pillow/fontTools 等 win_amd64 轮子）、`desktop/launcher.py`、`fontstudio/`、`web/`（含全部离线模型）。没有打包 `pywebview`，因此无原生窗口时自动使用系统默认浏览器显示本机界面（与 Linux 版回退逻辑一致）。

从源码构建原生单文件 EXE（需要 Windows 机器或 GitHub Actions）：

```bash
pip install -r requirements-desktop.txt
pyinstaller desktop/InkFontStudio.spec --noconfirm
# 产物：dist/InkFontStudio/InkFontStudio.exe
```

> 本机是 Linux，无法运行或交叉编译 PyInstaller 的 Windows EXE；因此本轮交付的是「官方 Windows Python 运行时 + 预装 win_amd64 轮子 + 离线资产」的便携客户端（不是 PyInstaller EXE）。仓库已带 `.github/workflows/build-desktop.yml`（Windows runner 可生成 EXE）。

### 4. Linux 桌面版（已编译）

```bash
./dist/desktop/InkFontStudio/InkFontStudio            # 默认离线模式，尝试 PyWebView，无 GUI 时回退默认浏览器
./dist/desktop/InkFontStudio/InkFontStudio --no-window --port 8898   # 服务冒烟
```

从源码重建：`pip install -r requirements-desktop.txt && pyinstaller desktop/InkFontStudio.spec --noconfirm`（spec 已排除 torch/pandas/scipy/jedi 等非必要模块，内置 `web/` 全部离线资产）。

### 5. iOS

本机无法编译 IPA。仓库内已有 Capacitor iOS 平台支持（`mobile/package.json`）、原生补丁脚本 `scripts/patch_capacitor_native.py` 与 GitHub Actions 工作流 `.github/workflows/build-ios.yml`；在 macOS + Xcode 环境执行：

```bash
python3 scripts/sync_mobile.py && cd mobile && npm install && npx cap add ios && npx cap sync ios
npx cap open ios   # 在 Xcode 中签名并 Archive
```

## 四、常见工作流

1. **手写**：选择钢笔/毛笔/马克笔与字格，支持压感与运笔速度；写错可撤销/清空，保存为手写变体。
2. **照片识别**：上传照片 → 选网格（行×列）或自动切分 → 内置 PP-OCRv6 识别（或模板预填）→ 逐格校对 → 描摹并导入为照片变体；每格可标注部件位置。
3. **部件推广**：基于完整 IDS 表，写一个部首（如 氵、木、讠）推广到整字；区分左右上下包围等位置形态并优先使用真实手写字形。
4. **AI 补全**：手写至少 1 个字即可作为神经网络风格参考（建议 4 个不同结构字）；汉字先用 IDS 部件合成，合成不了的走神经网络风格迁移；补全结果保存为「神经迁移」自动字形，不覆盖手写。
5. **微调**：对任意字形进行位置/缩放/旋转、笔画增删、方向反转、部件位置修改。
6. **导出**：选择 GB2312 / GBK / CJK / 自定义字符，设置字体名与每字变体数，导出 TTF + WOFF，并可在页面内预览（含随机/轮换多字形）。

## 五、离线引擎架构（`web/offline/`）

| 文件 / 资产 | 说明 |
|---|---|
| `charsets.js` | 字符集数据（GB2312、GBK、CJK、拉丁、标点、假名等） |
| `geom.js` | 几何/轮廓/距离变换/模糊/Otsu/连通域/描摹（纯 JS） |
| `ids.js` + `ids.tsv` | 位置感知 IDS 部首合成，完整表 88,937 条（GPLv2 独立数据，声明见 `IDS_NOTICE.md`） |
| `style.js` | 手写风格分析（参数化兜底）+ **神经网络风格迁移**（加载 `models/style_transfer.onnx`，共享 ORT WASM；4 个手写参考字→内容骨架迁移→阈值 0.6→描摹） |
| `font.js` | 纯 JS OpenType/TrueType 构建（glyf/loca/cmap/hmtx/name/OS/2/post/GSUB rand+calt）与 WOFF 封装 |
| `ocr.js` + `ocr/rec.onnx` + `ocr/keys.txt` | **PP-OCRv6_rec_small** 手写增强单字识别（18,708 字典，21 MB，Apache-2.0）；网格/自动切分 |
| `ocr/vendor/*` | ONNX Runtime Web 1.20.1（WASM，MIT） |
| `models/style_transfer.onnx` + `.json` | 自训练少样本条件 U-Net，253,721 参数，1,053,930 字节，opset 17 |
| `api.js` | IndexedDB 项目存储 + 与后端同名的 `/api/*` 路由（浏览器内实现） |
| `web/sw.js` | Service Worker `inkfont-shell-v6`，预缓存 27 项离线资产 |

## 六、可选 Python 后端（服务器模式 / 开发）

默认离线模式不需要 Python 后端；`desktop/launcher.py --server-mode`（或 `uvicorn fontstudio.app:app`）可启用 FastAPI 后端（`fontstudio/`）。0.4.0 起：

- OCR：`fontstudio/imaging.py` 直接用 `onnxruntime` 加载同一个 `web/offline/ocr/rec.onnx` + `keys.txt`（不再依赖 `rapidocr_onnxruntime`；模型不可用时才回退 Tesseract）
- 风格迁移：`fontstudio/stylefill.py` 先用同一个 `models/style_transfer.onnx` 对真实手写参考做神经迁移；无参考字或预测塌缩时回退参数化 SDF
- 依赖见 `requirements.txt`（`onnxruntime>=1.17`、FastAPI、uvicorn、fontTools、OpenCV、NumPy、Pillow 等）

### 环境变量（仅后端/服务器模式）

| 变量 | 作用 |
|---|---|
| `INKFONT_FALLBACK_FONT` | 指定系统基础字体文件路径 |
| `INKFONT_IDS_FILE` | 指定 IDS 表（默认自动定位 `web/offline/ids.tsv`） |
| `INKFONT_RUNTIME` | 运行时目录（项目/上传/临时文件） |
| `INKFONT_AI_BASE_URL` / `INKFONT_AI_API_KEY` / `INKFONT_AI_MODEL` | 可选外部字形生成模型端点（默认关闭） |

## 七、测试与验证记录（0.4.0 实测）

- **后端 pytest**：`python3 -m pytest tests -q` → `21 passed, 1 warning`
- **离线 UI 端到端**（Chromium Playwright，`?offline=1`）：毛笔写「永」保存 → 照片 1×11 网格 OCR 得到 `永和九岁在癸全能龍A9`（2.34 s）→ 导入 11 字 → AI 补全「清晴明」3/3 神经网络迁移 0.40 s → 导出含 8 字形的 TTF（4.0 KB）下载成功；无页面错误
- **真断网 PWA**（终止 HTTP 服务 + `context.set_offline(True)` 后重载）：SW 缓存 27 项无缺失；断网 OCR 11/11（2.25 s）；断网神经网络 AI 补全 3/3（0.43 s，风格参考 4 个手写字）；断网导出 6 字 0 缺失；无页面错误
- **OCR 浏览器测试**：样张 1×11 全对（1.95 s，含模型加载）；自动切分 11/11 顺序正确；候选模型在 CASIA-HWDB2 手写行：v4 7.18%、v5 4.38%、v6_tiny 4.87%、**v6_small 2.55%**（30 行 CPU 1.7 s）
- **神经网络风格迁移**：留出风格（Ma Shan Zheng / Long Cang / ZCOOL KuaiLe）与 UKai 预览均产生对应的笔形/笔宽变化；200 字批量 7.9 s（199 神经 + 1 参数兜底，约 40 ms/字）
- **引擎 API 与移动视口**：`/api/info` 版本 0.4.0，`ocr=PP-OCRv6 (ONNX，手写增强)`，`ai.engine=neural_style, neural.available=true`；桌面默认离线；390×844 视口宽度 390、无横向溢出、照片/AI/导出三页 overflow 均为 0
- **Python 后端神经路径**：构造 4 个手写参考字后调用 `style_complete(['清','晴','明'], use_ids=False)` 返回 `engine=neural_style, neural_style=3`，每个字均产生轮廓
- **Android**：`./gradlew assembleDebug --no-daemon` BUILD SUCCESSFUL；`apksigner verify` v1/v2 通过；`aapt dump badging` 显示 `versionName='0.4.0' versionCode='4'`；APK 内 `assets/public/offline/models/style_transfer.onnx` 1,053,930 字节、`ocr/rec.onnx` 21,234,383 字节、`keys.txt` 74,946 字节
- **Linux 桌面**：PyInstaller 构建成功（614 MB）；冻结程序 `--no-window --port 8898` 冒烟通过，`/api/info` 与 `/offline/models/style_transfer.onnx`、`/offline/ocr/rec.onnx` 均 200
- **Windows 便携版**：组装完成（323 MB，未压缩；官方 Python 3.12.10 embeddable + 26 个 win_amd64/纯 Python 轮子，依赖顶层目录已核对含 `onnxruntime/uvicorn/fastapi/cv2/numpy/fontTools/PIL/multipart/pydantic`）；**未在 Windows 真机运行**（本机为 Linux）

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
├── .github/workflows/           # Android / Desktop / iOS CI 构建工作流
├── README.md
├── LICENSE                      # MITNC-1.1
└── THIRD_PARTY_NOTICES.md
```

## 九、已知边界（如实说明）

1. **iOS**：无 macOS/Xcode，本轮无法编译签名 IPA；仅提供 Capacitor iOS 工程配置与 CI 工作流。
2. **Windows 客户端形态**：当前交付为便携版（`启动 InkFont Studio.cmd` + 内置 Python 运行时，自动打开默认浏览器），**不是** PyInstaller 单文件 EXE；且未在 Windows 真机运行验证。仓库的 `.github/workflows/build-desktop.yml` 可在 Windows runner 生成真正的 `InkFontStudio.exe`。
3. **神经网络风格迁移质量**：模型仅 253,721 参数，留出风格验证 IoU 0.3695；对粗笔/毛笔/圆润体效果明显，对极细手写体笔画会偏粗或局部粘连；200 字中约 1/200 会因输出塌缩回退参数化风格。它只迁移**风格**（笔宽/倾斜/曲率/质感），不改变内容字结构；内容骨架来自设备系统衬线字体（Noto Serif CJK / 宋体 / SimSun）。
4. **Android APK** 为 debug 签名（可安装测试，不适合直接上架），release 签名需你的 keystore。
5. **桌面/便携版默认运行离线 UI**；`--server-mode` 才走 Python 后端（可用但非默认）。
6. **网络与外部接口**：完全离线模式下零网络请求；`sw.js` 仅缓存同源静态资源，`/api/*` 永不缓存。
7. **风格迁移训练字体**：`neural/fonts/*.ttf` 与 `.pt` 检查点不入库；训练字体许可清单见 `neural/README.md`，再分发模型前请核对字体许可。

## 许可

主程序源码与自训练模型权重采用 **MITNC-1.1**（`LICENSE`）。第三方组件与数据（IDS GPLv2 数据、PP-OCRv6 Apache-2.0 模型、ONNX Runtime MIT、系统字体等）保留各自许可，详见 `THIRD_PARTY_NOTICES.md` 与 `web/offline/THIRD_PARTY_NOTICES.md`、`web/offline/IDS_NOTICE.md`。用户自己手写/拍摄/微调或由部件合成的字形权利归用户所有；导出的字体成品在商用/再分发前请核对系统基础字体与第三方许可。
