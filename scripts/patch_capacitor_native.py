#!/usr/bin/env python3
"""Patch generated Capacitor Android/iOS projects for InkFont Studio.

- Android: adds android:usesCleartextTraffic="true" to <application>, syncs
  versionName/versionCode with mobile/package.json.
- iOS: adds ATS keys + local network usage description to Info.plist, syncs
  MARKETING_VERSION/CURRENT_PROJECT_VERSION with mobile/package.json, removes
  the legacy armv7-only capability requirement, marks export compliance and
  installs the InkFont Studio app icon.
Run after `npx cap add android` / `npx cap add ios` and `npx cap sync`.
"""
from __future__ import annotations

import json
import plistlib
import re
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MOBILE = ROOT / "mobile"


def _version_info() -> tuple[str, int]:
    pkg = MOBILE / "package.json"
    ver = "0.8.0"
    code = 8
    if pkg.exists():
        ver = json.loads(pkg.read_text(encoding="utf-8")).get("version", ver)
        parts = [int(x) for x in ver.split(".")[:3] if x.isdigit()]
        if parts:
            code = parts[0] * 100 + (parts[1] if len(parts) > 1 else 0)
    return ver, code


def patch_android() -> None:
    manifest = MOBILE / "android" / "app" / "src" / "main" / "AndroidManifest.xml"
    if manifest.exists():
        text = manifest.read_text(encoding="utf-8")
        if "usesCleartextTraffic" not in text:
            text2 = re.sub(r"<application\b", '<application android:usesCleartextTraffic="true"', text, count=1)
            if text2 != text:
                manifest.write_text(text2, encoding="utf-8")
                print("Patched AndroidManifest.xml (usesCleartextTraffic=true)")
    # Keep the generated Android version in sync with mobile/package.json.
    gradle = MOBILE / "android" / "app" / "build.gradle"
    if gradle.exists():
        ver, code = _version_info()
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
    ver, code = _version_info()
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
    data["CFBundleDisplayName"] = "InkFont Studio"
    data["CFBundleShortVersionString"] = ver
    data["CFBundleVersion"] = str(code)
    data["ITSAppUsesNonExemptEncryption"] = False
    # Legacy Capacitor template requires armv7; modern iOS is arm64-only.
    data.pop("UIRequiredDeviceCapabilities", None)
    with plist.open("wb") as f:
        plistlib.dump(data, f)
    print(f"Patched iOS Info.plist (version={ver}, build={code}, ATS + local network)")

    # Keep Xcode build settings in sync so the version also shows on the home screen.
    pbx = MOBILE / "ios" / "App" / "App.xcodeproj" / "project.pbxproj"
    if pbx.exists():
        text = pbx.read_text(encoding="utf-8")
        text2 = re.sub(r"MARKETING_VERSION = [^;]+;", f"MARKETING_VERSION = {ver};", text)
        text2 = re.sub(r"CURRENT_PROJECT_VERSION = [^;]+;", f"CURRENT_PROJECT_VERSION = {code};", text2)
        if text2 != text:
            pbx.write_text(text2, encoding="utf-8")
            print(f"Patched project.pbxproj (MARKETING_VERSION={ver}, CURRENT_PROJECT_VERSION={code})")

    # Install the app icon into the Capacitor asset catalog when available.
    icon = ROOT / "desktop" / "icon.png"
    icon_target = MOBILE / "ios" / "App" / "App" / "Assets.xcassets" / "AppIcon.appiconset" / "AppIcon-512@2x.png"
    if icon.exists() and icon_target.parent.exists():
        shutil.copyfile(icon, icon_target)
        print("Patched iOS AppIcon-512@2x.png")


if __name__ == "__main__":
    patch_android()
    patch_ios()
