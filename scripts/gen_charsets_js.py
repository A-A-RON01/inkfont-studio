#!/usr/bin/env python3
"""Generate web/offline/charsets.js from fontstudio/charsets.py."""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from fontstudio import charsets  # noqa: E402


def main() -> None:
    names = {}
    data = {}
    for item in charsets.charset_info():
        k = item["id"]
        names[k] = item["desc"]
        data[k] = "".join(charsets.get_charset(k))
    out = ROOT / "web" / "offline" / "charsets.js"
    payload = (
        "/* Generated from fontstudio/charsets.py — character sets for offline mode. */\n"
        "window.InkCharsets = {\n"
        "  names: " + json.dumps(names, ensure_ascii=False) + ",\n"
        "  data: {\n"
    )
    for k, v in data.items():
        payload += f"    {json.dumps(k)}: {json.dumps(v, ensure_ascii=False)},\n"
    payload += "  }\n};\n"
    out.write_text(payload, encoding="utf-8")
    print(f"wrote {out} ({out.stat().st_size / 1024:.1f} KB, {len(data)} charsets)")


if __name__ == "__main__":
    main()
