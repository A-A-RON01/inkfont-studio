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
