"""Tiny JSON-file project store (one directory per project)."""
from __future__ import annotations

import json
import re
import time
import uuid
from pathlib import Path

from .config import PROJECTS_DIR
from .strokes import clean_brush

_PID_RE = re.compile(r"^[A-Za-z0-9_-]{4,40}$")


class ProjectNotFound(KeyError):
    pass


def _now() -> float:
    return time.time()


def _project_dir(pid: str) -> Path:
    if not _PID_RE.match(pid):
        raise ProjectNotFound(pid)
    return PROJECTS_DIR / pid


def project_file(pid: str) -> Path:
    return _project_dir(pid) / "project.json"


def create_project(name: str = "My Handwriting") -> dict:
    pid = "p" + uuid.uuid4().hex[:10]
    project = {
        "id": pid,
        "name": (name or "My Handwriting").strip()[:60],
        "created": _now(),
        "updated": _now(),
        "settings": {
            "family": "InkFont",
            "style": "Regular",
            "upm": 1000,
            "synth_enabled": True,
            "fallback_enabled": True,
            "style_fill_enabled": True,
            "fallback_font": None,
            "variants_per_char": 3,
            "style_threshold": 0.5,
        },
        "glyphs": {},   # char -> {"variants": [...]}
        "meta": {"schema": 1},
    }
    save_project(project)
    return project


def list_projects() -> list[dict]:
    out = []
    if not PROJECTS_DIR.exists():
        return out
    for d in sorted(PROJECTS_DIR.iterdir()):
        f = d / "project.json"
        if f.exists():
            try:
                p = json.loads(f.read_text(encoding="utf-8"))
                out.append({
                    "id": p["id"],
                    "name": p.get("name", p["id"]),
                    "updated": p.get("updated", 0),
                    "glyph_count": len(p.get("glyphs", {})),
                })
            except Exception:
                continue
    out.sort(key=lambda x: x.get("updated", 0), reverse=True)
    return out


def load_project(pid: str) -> dict:
    f = project_file(pid)
    if not f.exists():
        raise ProjectNotFound(pid)
    return json.loads(f.read_text(encoding="utf-8"))


def save_project(project: dict) -> None:
    pid = project["id"]
    d = _project_dir(pid)
    d.mkdir(parents=True, exist_ok=True)
    project["updated"] = _now()
    tmp = d / "project.json.tmp"
    tmp.write_text(json.dumps(project, ensure_ascii=False), encoding="utf-8")
    tmp.replace(d / "project.json")


def delete_project(pid: str) -> None:
    d = _project_dir(pid)
    if d.exists():
        for item in sorted(d.rglob("*"), reverse=True):
            try:
                if item.is_file():
                    item.unlink()
                elif item.is_dir():
                    item.rmdir()
            except OSError:
                pass
        d.rmdir()


def get_glyph(project: dict, ch: str) -> dict | None:
    return project.get("glyphs", {}).get(ch)


def ensure_glyph(project: dict, ch: str) -> dict:
    g = project["glyphs"].get(ch)
    if g is None:
        g = {"char": ch, "variants": []}
        project["glyphs"][ch] = g
    return g


def _next_variant_id(variants: list[dict]) -> str:
    n = 0
    for v in variants:
        m = re.match(r"^v(\d+)$", str(v.get("id", "")))
        if m:
            n = max(n, int(m.group(1)))
    return f"v{n + 1}"


VALID_POSITIONS = [
    "default", "left", "right", "top", "bottom", "middle",
    "inside", "enclosing", "overlay",
]


def clean_position(pos) -> str:
    return pos if pos in VALID_POSITIONS else "default"


def add_variant(project: dict, ch: str, variant: dict) -> dict:
    """Append a new variant to glyph ch and return it. Does not save."""
    if not ch or len(ch) != 1:
        raise ValueError("char must be a single unicode character")
    g = ensure_glyph(project, ch)
    v = {
        "id": _next_variant_id(g["variants"]),
        "source": variant.get("source", "hand"),
        "strokes": variant.get("strokes", []),
        "contours": variant.get("contours", []),
        "width": float(variant.get("width", 0.07)),
        "brush": clean_brush(variant.get("brush", "pen")),
        "engine": variant.get("engine"),
        "advance": variant.get("advance"),
        "position": clean_position(variant.get("position")),
        "transform": variant.get("transform", {"sx": 1.0, "sy": 1.0, "dx": 0.0, "dy": 0.0, "rot": 0.0}),
        "auto": bool(variant.get("auto", False)),
        "note": variant.get("note", ""),
        "created": _now(),
    }
    g["variants"].append(v)
    return v


def find_variant(project: dict, ch: str, vid: str) -> dict | None:
    g = project.get("glyphs", {}).get(ch)
    if not g:
        return None
    for v in g["variants"]:
        if v.get("id") == vid:
            return v
    return None


def remove_variant(project: dict, ch: str, vid: str) -> bool:
    g = project.get("glyphs", {}).get(ch)
    if not g:
        return False
    before = len(g["variants"])
    g["variants"] = [v for v in g["variants"] if v.get("id") != vid]
    if not g["variants"]:
        # keep the empty glyph entry? remove it to keep stats clean
        project["glyphs"].pop(ch, None)
    return len(g["variants"]) != before or ch not in project.get("glyphs", {})