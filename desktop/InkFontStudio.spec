# -*- mode: python ; coding: utf-8 -*-
# PyInstaller spec for InkFont Studio desktop app (Windows / macOS / Linux).
# Build from repo root:  pyinstaller desktop/InkFontStudio.spec --noconfirm
import sys
from pathlib import Path
from PyInstaller.utils.hooks import collect_all, collect_submodules, copy_metadata

ROOT = Path(SPECPATH).resolve().parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

datas = [
    (str(ROOT / "web"), "web"),
    (str(ROOT / "data" / "ids_sample.tsv"), "data"),
    (str(ROOT / "data" / "IDS_NOTICE.md"), "data"),
    (str(ROOT / "examples" / "demo_strokes.json"), "examples"),
    (str(ROOT / "README.md"), "."),
    (str(ROOT / "LICENSE"), "."),
    (str(ROOT / "THIRD_PARTY_NOTICES.md"), "."),
]
binaries = []
hiddenimports = (
    collect_submodules("fontstudio")
    + collect_submodules("uvicorn")
    + collect_submodules("fastapi")
    + collect_submodules("starlette")
)

for pkg in ("onnxruntime", "fontTools", "cv2"):
    try:
        d, b, h = collect_all(pkg)
        datas += d
        binaries += b
        hiddenimports += h
    except Exception:
        pass

for dist in ("fastapi", "uvicorn", "starlette", "pydantic", "python-multipart", "onnxruntime"):
    try:
        datas += copy_metadata(dist)
    except Exception:
        pass

a = Analysis(
    [str(ROOT / "desktop" / "launcher.py")],
    pathex=[str(ROOT)],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=["tkinter", "matplotlib", "torch", "torchvision", "transformers", "pandas", "scipy", "jedi", "IPython", "sympy", "pytest", "playwright", "onnxscript"],
    noarchive=False,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="InkFontStudio",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    console=False,
    disable_windowed_traceback=False,
)
coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=True,
    upx_exclude=[],
    name="InkFontStudio",
)

# macOS .app bundle (PyInstaller only creates it on macOS).
if sys.platform == "darwin":
    import json
    from PyInstaller.building.osx import BUNDLE

    _pkg = ROOT / "mobile" / "package.json"
    _ver = json.loads(_pkg.read_text(encoding="utf-8")).get("version", "0.6.0") if _pkg.exists() else "0.6.0"
    _parts = [int(x) for x in _ver.split(".")[:3] if x.isdigit()]
    _build = str(_parts[0] * 100 + (_parts[1] if len(_parts) > 1 else 0)) if _parts else "1"
    app = BUNDLE(
        coll,
        name="InkFont Studio.app",
        icon=str(ROOT / "desktop" / "icon.icns"),
        bundle_identifier="studio.inkfont.app",
        info_plist={
            "CFBundleDisplayName": "InkFont Studio",
            "CFBundleName": "InkFont Studio",
            "CFBundleShortVersionString": _ver,
            "CFBundleVersion": _build,
            "NSHighResolutionCapable": True,
            "LSMinimumSystemVersion": "11.0",
            "ITSAppUsesNonExemptEncryption": False,
        },
    )
