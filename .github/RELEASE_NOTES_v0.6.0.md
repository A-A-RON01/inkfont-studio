# InkFont Studio 0.6.0 — macOS / iOS

完全离线的手写字体工坊：把个人手写变成可安装的 TTF/WOFF 字体。

## 下载

| 平台 | 文件 | 说明 |
|---|---|---|
| macOS Apple Silicon | `InkFontStudio-0.6.0-macOS-arm64.zip` | 解压后运行 `InkFont Studio.app`，适用于 M1/M2/M3/M4 等 arm64 Mac |
| macOS Intel | `InkFontStudio-0.6.0-macOS-x86_64.zip` | 解压后运行 `InkFont Studio.app`，适用于 Intel Mac |
| iOS / iPadOS（未签名） | `InkFontStudio-0.6.0-ios-unsigned.ipa` | 真机 arm64 未签名包，需要用自己的 Apple ID 重签（Xcode / Sideloadly / AltStore）后安装 |
| iOS Simulator | `InkFontStudio-0.6.0-ios-simulator.zip` | 解压得到 `App.app`，拖入 Simulator 或 `xcrun simctl install booted App.app` |

## 安装说明

- **macOS**：应用未做 Developer ID 签名与公证，首次打开请右键 → 打开，或执行：
  `xattr -dr com.apple.quarantine "/Applications/InkFont Studio.app"`
- **iOS**：仓库未配置 Apple Developer 证书与描述文件，因此不提供可直接安装的签名 IPA。把 `InkFontStudio-0.6.0-ios-unsigned.ipa` 交给 Xcode 或重签工具用你自己的 Apple ID 签名即可；如需 App Store / TestFlight 分发，需要自行配置 Apple Developer 账号并添加证书 secrets。
- **完全离线**：OCR、IDS 部首、神经风格迁移与 TTF/WOFF 导出均在本机运行，无需联网或账号。

## 许可

源代码采用 MITNC 协议（MIT + 禁止用于 Claude / Anthropic 相关用途）。详见仓库 `LICENSE` 与 `README.md`。
