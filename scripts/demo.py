#!/usr/bin/env python3
"""Create a ready-to-try demo project (and optionally a demo font).

Usage:
    python scripts/demo.py                # create project "InkFont 演示" in runtime/
    python scripts/demo.py --build        # also build examples/InkFont-Demo-Regular.*
    python scripts/demo.py --name "我的演示" --build

The demo uses simple stroke data from examples/demo_strokes.json (not a real
handwriting scan).  It writes component variants, runs IDS radical synthesis,
and packs them into a font so you can try the whole workflow immediately.
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from fontstudio import storage, synth  # noqa: E402
from fontstudio.config import FONTS_DIR  # noqa: E402
from fontstudio.fontbuilder import build_font  # noqa: E402


def create_demo(name: str, build: bool) -> dict:
    data = json.loads((ROOT / "examples" / "demo_strokes.json").read_text(encoding="utf-8"))
    width = float(data.get("stroke_width", 0.072))
    pressure = float(data.get("pressure", 0.62))

    project = storage.create_project(name)
    project["settings"]["family"] = "InkFont Demo"
    project["settings"]["style"] = "Regular"
    count = 0
    for ch, entries in data["components"].items():
        for entry in entries:
            strokes = []
            for polyline in entry["strokes"]:
                strokes.append({
                    "width": width,
                    "points": [[float(x), float(y), pressure] for x, y in polyline],
                })
            storage.add_variant(project, ch, {
                "source": "hand",
                "strokes": strokes,
                "width": width,
                "position": entry.get("position", "default"),
                "note": "demo stroke data",
            })
            count += 1

    chars = "".join(dict.fromkeys(data.get("demo_chars", "")))
    stats = synth.synthesize_into_project(project, list(chars), allow_system=False)
    storage.save_project(project)

    print(f"演示项目已创建：{project['id']}（{name}）")
    print(f"  写入部件变体 {count} 个，覆盖 {len(data['components'])} 个部件")
    print(f"  部件推广：请求 {stats['requested']} 字，成功 {stats['synthesized']} 字，失败 {stats['failed']} 字")
    if stats["missing_components"]:
        missing = "、".join(f"{m['char']}({m['position']}×{m['count']})" for m in stats["missing_components"][:12])
        print(f"  缺少部件：{missing}")
    print(f"  打开应用后在下拉框选择「{name}」即可查看。")

    if build:
        res = build_font(project, charset="custom", custom_chars=chars, family="InkFont Demo",
                         style="Regular", include_fallback=False, allow_hybrid=False)
        src = FONTS_DIR / project["id"] / res["file"]
        out_dir = ROOT / "examples"
        shutil.copyfile(src, out_dir / res["file"])
        if res.get("woff_url"):
            shutil.copyfile(FONTS_DIR / project["id"] / res["woff"], out_dir / res["woff"])
        print(f"  已导出 {out_dir / res['file']}（{res['total']} 字 / {res['variant_glyphs']} 个字形 / {res['size']} bytes）")
        if res.get("woff"):
            print(f"  已导出 {out_dir / res['woff']}")
    return project


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--name", default="InkFont 演示", help="演示项目名称")
    ap.add_argument("--build", action="store_true", help="同时导出演示字体到 examples/")
    args = ap.parse_args()
    create_demo(args.name, args.build)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
