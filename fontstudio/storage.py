"""JSON-file project store with per-project locking and atomic writes."""
from __future__ import annotations

import json
import re
import shutil
import threading
import time
import uuid
from pathlib import Path

from .config import FONTS_DIR, PROJECTS_DIR
from .strokes import clean_brush
from .validation import clean_advance, clean_text, clean_transform, clean_width

_PID_RE = re.compile(r"^[A-Za-z0-9_-]{4,40}$")
_LOCKS_GUARD = threading.Lock()
_LOCKS: dict[str, threading.RLock] = {}


class ProjectNotFound(KeyError):
    pass


def project_lock(pid: str) -> threading.RLock:
    """Process-wide re-entrant lock for read-modify-write cycles on one project."""
    key = str(pid)
    with _LOCKS_GUARD:
        lk = _LOCKS.get(key)
        if lk is None:
            lk = threading.RLock()
            _LOCKS[key] = lk
        return lk


def _now() -> float:
    return time.time()


def _project_dir(pid: str) -> Path:
    if not isinstance(pid, str) or not _PID_RE.match(pid):
        raise ProjectNotFound(pid)
    return PROJECTS_DIR / pid


def project_file(pid: str) -> Path:
    return _project_dir(pid) / "project.json"


def default_settings() -> dict:
    return {
        "family": "InkFont",
        "style": "Regular",
        "upm": 1000,
        "synth_enabled": True,
        "fallback_enabled": True,
        "style_fill_enabled": True,
        "fallback_font": None,
        "variants_per_char": 3,
        "style_threshold": 0.5,
    }


def create_project(name: str = "My Handwriting") -> dict:
    pid = "p" + uuid.uuid4().hex[:10]
    project = {
        "id": pid,
        "name": clean_text(name, 80, "My Handwriting"),
        "created": _now(),
        "updated": _now(),
        "settings": default_settings(),
        "glyphs": {},   # char -> {"variants": [...]}
        "meta": {"schema": 1},
    }
    save_project(project)
    return project


def _read_json_with_fallback(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            return data
    except Exception:
        pass
    bak = path.with_suffix(".json.bak")
    if bak.exists():
        data = json.loads(bak.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            return data
    raise ValueError(f"项目文件损坏: {path}")


def list_projects() -> list[dict]:
    out = []
    if not PROJECTS_DIR.exists():
        return out
    for d in sorted(PROJECTS_DIR.iterdir()):
        f = d / "project.json"
        if not d.is_dir() or not f.exists():
            continue
        try:
            p = _read_json_with_fallback(f)
            if not isinstance(p, dict) or not _PID_RE.match(str(p.get("id", ""))):
                continue
            out.append({
                "id": p["id"],
                "name": p.get("name", p["id"]),
                "updated": p.get("updated", 0),
                "glyph_count": len(p.get("glyphs", {}) or {}),
            })
        except Exception:
            continue
    out.sort(key=lambda x: x.get("updated", 0), reverse=True)
    return out


def load_project(pid: str) -> dict:
    f = project_file(pid)
    with project_lock(pid):
        if not f.exists() and not f.with_suffix(".json.bak").exists():
            raise ProjectNotFound(pid)
        return _read_json_with_fallback(f)


def _save_project_unlocked(project: dict) -> None:
    pid = project["id"]
    if not isinstance(pid, str) or not _PID_RE.match(pid):
        raise ValueError("非法的项目 id")
    d = _project_dir(pid)
    d.mkdir(parents=True, exist_ok=True)
    project["updated"] = _now()
    target = d / "project.json"
    payload = json.dumps(project, ensure_ascii=False, allow_nan=False)
    tmp = d / f"project.{uuid.uuid4().hex[:8]}.tmp"
    tmp.write_text(payload, encoding="utf-8")
    if target.exists():
        bak_tmp = d / f"project.{uuid.uuid4().hex[:8]}.bak.tmp"
        shutil.copyfile(target, bak_tmp)
        bak_tmp.replace(target.with_suffix(".json.bak"))
    tmp.replace(target)


def save_project(project: dict) -> None:
    pid = project.get("id")
    if not isinstance(pid, str):
        raise ValueError("项目缺少 id")
    with project_lock(pid):
        _save_project_unlocked(project)


def mutate_project(pid: str, fn):
    """Atomically load a project, apply fn(project) and save.

    Returns (fn_result, saved_project). Serialises concurrent read-modify-write
    cycles so two simultaneous stroke saves cannot overwrite each other.
    """
    with project_lock(pid):
        project = load_project(pid)
        result = fn(project)
        _save_project_unlocked(project)
        return result, project


def delete_project(pid: str) -> None:
    with project_lock(pid):
        d = _project_dir(pid)
        fdir = FONTS_DIR / pid
        if d.exists():
            shutil.rmtree(d, ignore_errors=False)
        if fdir.exists() and fdir.resolve().parent == FONTS_DIR.resolve():
            shutil.rmtree(fdir, ignore_errors=True)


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
    tr = clean_transform(variant.get("transform")) or {"sx": 1.0, "sy": 1.0, "dx": 0.0, "dy": 0.0, "rot": 0.0}
    v = {
        "id": _next_variant_id(g["variants"]),
        "source": str(variant.get("source", "hand") or "hand")[:24],
        "strokes": variant.get("strokes") if isinstance(variant.get("strokes"), list) else [],
        "contours": variant.get("contours") if isinstance(variant.get("contours"), list) else [],
        "width": clean_width(variant.get("width", 0.07)),
        "brush": clean_brush(variant.get("brush", "pen")),
        "engine": str(variant.get("engine"))[:40] if variant.get("engine") else None,
        "advance": clean_advance(variant.get("advance")),
        "position": clean_position(variant.get("position")),
        "transform": tr,
        "auto": bool(variant.get("auto", False)),
        "note": str(variant.get("note", "") or "")[:200],
        "created": _now(),
    }
    g["variants"].append(v)
    return v


def find_variant(project: dict, ch: str, vid: str) -> dict | None:
    g = project.get("glyphs", {}).get(ch)
    if not g:
        return None
    for v in g.get("variants", []):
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
        project["glyphs"].pop(ch, None)
    return len(g["variants"]) != before or ch not in project.get("glyphs", {})
