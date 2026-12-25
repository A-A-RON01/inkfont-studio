#!/usr/bin/env python3
"""Copy the web front-end into mobile/www for Capacitor builds."""
from __future__ import annotations

import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "web"
DST = ROOT / "mobile" / "www"


def main() -> None:
    if DST.exists():
        shutil.rmtree(DST)
    shutil.copytree(SRC, DST)
    # The service worker is only useful for same-origin PWA hosting, not inside the native shell.
    sw = DST / "sw.js"
    if sw.exists():
        sw.unlink()
    print(f"Synced {SRC} -> {DST}")


if __name__ == "__main__":
    main()
