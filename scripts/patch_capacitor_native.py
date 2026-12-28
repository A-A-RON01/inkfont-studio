#!/usr/bin/env python3
"""Patch generated Capacitor Android/iOS projects so the local UI can talk to an HTTP InkFont backend.

- Android: adds android:usesCleartextTraffic="true" to <application>
- iOS: adds ATS keys + local network usage description to Info.plist
Run after `npx cap add android` / `npx cap add ios`.
"""
from __future__ import annotations

import plistlib
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MOBILE = ROOT / "mobile"


def patch_android() -> None:
    manifest = MOBILE / "android" / "app" / "src" / "main" / "AndroidManifest.xml"
    if not manifest.exists():
        return
    text = manifest.read_text(encoding="utf-8")
    if "usesCleartextTraffic" in text:
        return
    text2 = re.sub(r"<application\b", '<application android:usesCleartextTraffic="true"', text, count=1)
    if text2 != text:
        manifest.write_text(text2, encoding="utf-8")
        print("Patched AndroidManifest.xml (usesCleartextTraffic=true)")
    # Keep the generated Android version in sync with mobile/package.json.
    gradle = MOBILE / "android" / "app" / "build.gradle"
    pkg = MOBILE / "package.json"
    if gradle.exists() and pkg.exists():
        import json
        ver = json.loads(pkg.read_text(encoding="utf-8")).get("version", "0.4.0")
        parts = [int(x) for x in ver.split(".")[:3] if x.isdigit()]
        code = parts[0] * 10000 + (parts[1] if len(parts) > 1 else 0) * 100 + (parts[2] if len(parts) > 2 else 0)
        g = gradle.read_text(encoding="utf-8")
        g2 = re.sub(r"versionCode \d+", f"versionCode {code}", g, count=1)
        g2 = re.sub(r'versionName "[^"]*"', f'versionName "{ver}"', g2, count=1)
        if g2 != g:
            gradle.write_text(g2, encoding="utf-8")
            print(f"Patched build.gradle (versionName={ver}, versionCode={code})")


def patch_ios() -> None:
    plist = MOBILE / "ios" / "App" / "App" / "Info.plist"
    if not plist.exists():
        return
    with plist.open("rb") as f:
        data = plistlib.load(f)
    ats = data.get("NSAppTransportSecurity") or {}
    ats.update({
        "NSAllowsArbitraryLoads": True,
        "NSAllowsArbitraryLoadsInWebContent": True,
        "NSAllowsLocalNetworking": True,
    })
    data["NSAppTransportSecurity"] = ats
    data.setdefault("NSLocalNetworkUsageDescription", "连接同一局域网内运行 InkFont Studio 后端的电脑")
    with plist.open("wb") as f:
        plistlib.dump(data, f)
    print("Patched iOS Info.plist (ATS + local network)")


if __name__ == "__main__":
    patch_android()
    patch_ios()
