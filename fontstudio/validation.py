"""Input sanitisation and resource limits shared by HTTP routes and imports.

All helpers are defensive against untrusted JSON / multipart input:
NaN/Infinity, nested non-lists, oversized arrays, negative grid counts and
extreme coordinates are clamped or rejected before they reach geometry,
fontTools or disk storage.
"""
from __future__ import annotations

import math
import re
from typing import Any

UPM_MIN, UPM_MAX, UPM_DEFAULT = 256, 4096, 1000
VARIANTS_MIN, VARIANTS_MAX = 1, 8
MAX_FAMILY_LEN, MAX_STYLE_LEN, MAX_PROJECT_NAME_LEN = 64, 32, 80
MAX_GRID_SIDE = 200
MAX_GRID_TILES = 10_000
MAX_IMPORT_TILES = 10_000
MAX_BUILD_CHARS = 20_000

# Coordinate bounds (normalised glyph space). [-2*upm, 3*upm] stays well inside
# int16 glyf deltas even at upm=4096 (max adjacent delta = 5*4096 = 20480).
POINT_MIN, POINT_MAX = -3.0, 4.0
MAX_CONTOURS_PER_VARIANT = 256
MAX_POINTS_PER_CONTOUR = 2000
MAX_STROKES_PER_VARIANT = 256
MAX_POINTS_PER_STROKE = 4096
MAX_VARIANTS_PER_GLYPH = 64
MAX_GLYPHS_PER_PROJECT = 100_000

VALID_SOURCES = {"hand", "photo", "ai", "style", "component", "hybrid", "system", "fallback"}
VALID_BRUSHES = {"pen", "brush", "marker"}

_CTRL_RE = re.compile(r"[\x00-\x1f\x7f-\x9f]")


def finite_float(value: Any, default: float) -> float:
    try:
        if isinstance(value, bool):
            return default
        f = float(value)
    except (TypeError, ValueError, OverflowError):
        return default
    if not math.isfinite(f):
        return default
    return f


def clamp_float(value: Any, lo: float, hi: float, default: float) -> float:
    return max(lo, min(hi, finite_float(value, default)))


def clamp_int(value: Any, lo: int, hi: int, default: int) -> int:
    try:
        if isinstance(value, bool):
            return default
        n = int(value)
    except (TypeError, ValueError, OverflowError):
        return default
    return max(lo, min(hi, n))


def clean_text(value: Any, max_len: int, default: str = "") -> str:
    if not isinstance(value, str):
        return default
    s = _CTRL_RE.sub("", value).strip()
    return s[:max_len] or default


def clean_upm(value: Any) -> int:
    return clamp_int(value, UPM_MIN, UPM_MAX, UPM_DEFAULT)


def clean_variants_per_char(value: Any) -> int:
    return clamp_int(value, VARIANTS_MIN, VARIANTS_MAX, 3)


def clean_advance(value: Any) -> float | None:
    if value is None:
        return None
    f = finite_float(value, float("nan"))
    if not math.isfinite(f):
        return None
    return max(0.1, min(3.0, f))


def clean_width(value: Any) -> float:
    return clamp_float(value, 0.005, 0.4, 0.07)


def clean_brush(value: Any) -> str:
    return value if isinstance(value, str) and value in VALID_BRUSHES else "pen"


def clean_position(value: Any) -> str:
    if not isinstance(value, str):
        return "default"
    s = value.strip()[:24]
    return s or "default"


def clean_char(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    chars = [c for c in value if c not in "\r\n\t\x00"]
    if len(chars) != 1:
        return None
    cp = ord(chars[0])
    if cp < 0x20 or cp == 0x7F or 0xD800 <= cp <= 0xDFFF:
        return None
    return chars[0]


def clean_strokes(strokes: Any) -> list[dict]:
    if not isinstance(strokes, list):
        return []
    out: list[dict] = []
    for s in strokes[:MAX_STROKES_PER_VARIANT]:
        if not isinstance(s, dict):
            continue
        raw_pts = s.get("points")
        if not isinstance(raw_pts, list):
            continue
        pts = []
        for p in raw_pts[:MAX_POINTS_PER_STROKE]:
            if not isinstance(p, (list, tuple)) or len(p) < 2:
                continue
            x = finite_float(p[0], float("nan"))
            y = finite_float(p[1], float("nan"))
            if not (math.isfinite(x) and math.isfinite(y)):
                continue
            pr = finite_float(p[2], 0.5) if len(p) > 2 and p[2] is not None else 0.5
            pts.append([
                round(max(POINT_MIN, min(POINT_MAX, x)), 5),
                round(max(POINT_MIN, min(POINT_MAX, y)), 5),
                round(max(0.0, min(1.0, pr)), 4),
            ])
        if len(pts) >= 1:
            out.append({
                "points": pts,
                "width": clean_width(s.get("width")),
                "brush": clean_brush(s.get("brush")),
            })
    return out


def clean_contours(contours: Any) -> list[list[list[float]]]:
    if not isinstance(contours, list):
        return []
    out: list[list[list[float]]] = []
    for c in contours[:MAX_CONTOURS_PER_VARIANT]:
        if not isinstance(c, (list, tuple)):
            continue
        pts = []
        last = None
        for p in c[:MAX_POINTS_PER_CONTOUR]:
            if not isinstance(p, (list, tuple)) or len(p) < 2:
                continue
            x = finite_float(p[0], float("nan"))
            y = finite_float(p[1], float("nan"))
            if not (math.isfinite(x) and math.isfinite(y)):
                continue
            q = (round(max(POINT_MIN, min(POINT_MAX, x)), 5),
                 round(max(POINT_MIN, min(POINT_MAX, y)), 5))
            if last is None or q != last:
                pts.append([q[0], q[1]])
                last = q
        if len(pts) >= 3:
            out.append(pts)
    return out


def clean_transform(tr: Any) -> dict | None:
    if not isinstance(tr, dict) or not tr:
        return None
    return {
        "sx": round(clamp_float(tr.get("sx"), 0.1, 5.0, 1.0), 4),
        "sy": round(clamp_float(tr.get("sy"), 0.1, 5.0, 1.0), 4),
        "dx": round(clamp_float(tr.get("dx"), -2.0, 2.0, 0.0), 4),
        "dy": round(clamp_float(tr.get("dy"), -2.0, 2.0, 0.0), 4),
        "rot": round(clamp_float(tr.get("rot"), -180.0, 180.0, 0.0), 2),
    }


def clean_variant(raw: Any, vid: str = "v1") -> dict | None:
    if not isinstance(raw, dict):
        return None
    strokes = clean_strokes(raw.get("strokes"))
    contours = clean_contours(raw.get("contours"))
    if not strokes and not contours:
        return None
    source = raw.get("source") if isinstance(raw.get("source"), str) else "hand"
    if source not in VALID_SOURCES:
        source = "hand"
    v = {
        "id": clean_text(raw.get("id"), 32, vid) or vid,
        "source": source,
        "position": clean_position(raw.get("position")),
        "strokes": strokes,
        "contours": contours,
        "transform": clean_transform(raw.get("transform")),
        "width": clean_width(raw.get("width", 0.07)),
        "brush": clean_brush(raw.get("brush")),
        "auto": bool(raw.get("auto", False)),
        "created": clamp_float(raw.get("created"), 0.0, 4102444800.0, 0.0),
    }
    adv = clean_advance(raw.get("advance"))
    if adv is not None:
        v["advance"] = adv
    note = clean_text(raw.get("note"), 80, "")
    if note:
        v["note"] = note
    return v


def _num_or_none(value: Any) -> float | None:
    try:
        if isinstance(value, bool):
            return None
        f = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return f if math.isfinite(f) else None


def clean_settings_patch(patch: Any, base: dict) -> dict:
    """Apply a partial settings update onto a copy of `base` with strict bounds.

    Numeric fields ignore non-numeric input (preserving the user's current value)
    and clamp numeric out-of-range values to safe bounds.
    """
    out = dict(base or {})
    if not isinstance(patch, dict):
        patch = {}
    if "family" in patch:
        out["family"] = clean_text(patch["family"], MAX_FAMILY_LEN, out.get("family") or "InkFont")
    if "style" in patch:
        out["style"] = clean_text(patch["style"], MAX_STYLE_LEN, out.get("style") or "Regular")
    if "upm" in patch:
        n = _num_or_none(patch["upm"])
        if n is not None:
            out["upm"] = clamp_int(n, UPM_MIN, UPM_MAX, UPM_DEFAULT)
    if "variants_per_char" in patch:
        n = _num_or_none(patch["variants_per_char"])
        if n is not None:
            out["variants_per_char"] = clamp_int(n, VARIANTS_MIN, VARIANTS_MAX, 3)
    if "style_threshold" in patch:
        n = _num_or_none(patch["style_threshold"])
        if n is not None:
            out["style_threshold"] = max(0.35, min(0.65, n))
    for k in ("synth_enabled", "fallback_enabled", "style_fill_enabled"):
        if k in patch:
            out[k] = bool(patch[k])
    if "fallback_font" in patch:
        out["fallback_font"] = clean_text(patch["fallback_font"], 200, "") or None

    # Normalise resulting values so old/extreme saves cannot linger.
    out["upm"] = clean_upm(out.get("upm"))
    out["variants_per_char"] = clean_variants_per_char(out.get("variants_per_char"))
    out["family"] = clean_text(out.get("family"), MAX_FAMILY_LEN, "InkFont")
    out["style"] = clean_text(out.get("style"), MAX_STYLE_LEN, "Regular")
    out["style_threshold"] = clamp_float(out.get("style_threshold"), 0.35, 0.65, 0.5)
    return out


def clean_grid_params(rows: Any, cols: Any, margin: Any = 0.05) -> tuple[int, int, float]:
    """Validate manual grid segmentation parameters or raise ValueError."""
    r = clamp_int(rows, 0, MAX_GRID_SIDE + 1, 0)
    c = clamp_int(cols, 0, MAX_GRID_SIDE + 1, 0)
    if r < 1 or c < 1:
        raise ValueError("网格行数和列数必须大于等于 1")
    if r > MAX_GRID_SIDE or c > MAX_GRID_SIDE or r * c > MAX_GRID_TILES:
        raise ValueError(f"网格规模过大（上限每边 {MAX_GRID_SIDE}、总格数 {MAX_GRID_TILES}）")
    m = clamp_float(margin, 0.0, 0.4, 0.05)
    return r, c, m


def clean_bbox(bbox: Any, width: int, height: int) -> list[int] | None:
    if not isinstance(bbox, (list, tuple)) or len(bbox) < 4:
        return None
    vals = [finite_float(v, float("nan")) for v in bbox[:4]]
    if not all(math.isfinite(v) for v in vals):
        return None
    x0 = max(0, min(int(width), int(round(vals[0]))))
    y0 = max(0, min(int(height), int(round(vals[1]))))
    x1 = max(0, min(int(width), int(round(vals[2]))))
    y1 = max(0, min(int(height), int(round(vals[3]))))
    if x1 <= x0 or y1 <= y0:
        return None
    # Avoid tracing 1px noise boxes.
    if (x1 - x0) < 2 or (y1 - y0) < 2:
        return None
    return [x0, y0, x1, y1]


def clean_custom_chars(raw: Any) -> str:
    """Normalise a custom character string and cap its size."""
    if raw is None:
        return ""
    if not isinstance(raw, str):
        raw = str(raw)
    chars: list[str] = []
    seen: set[str] = set()
    for ch in raw:
        if ch.isspace() or ord(ch) < 0x20 or ord(ch) == 0x7F:
            continue
        if ch not in seen:
            seen.add(ch)
            chars.append(ch)
            if len(chars) > MAX_BUILD_CHARS:
                raise ValueError(f"自定义字符数超过上限 {MAX_BUILD_CHARS}")
    return "".join(chars)


def sanitize_backup_project(raw: Any, new_id: str, name_override: str | None = None) -> dict:
    """Validate a full project payload from an uploaded backup file.

    Never trusts ids, nested arrays or sizes from the file: everything passes
    through the cleaners above and a fresh project id is assigned.
    """
    import time

    if not isinstance(raw, dict):
        raise ValueError("备份文件内容不是有效的项目对象")
    raw_glyphs = raw.get("glyphs")
    if raw_glyphs is not None and not isinstance(raw_glyphs, dict):
        raise ValueError("备份文件中的 glyphs 格式不正确")
    if raw_glyphs and len(raw_glyphs) > MAX_GLYPHS_PER_PROJECT:
        raise ValueError(f"字形数量超过上限 {MAX_GLYPHS_PER_PROJECT}")

    base_settings = {
        "family": "InkFont", "style": "Regular", "upm": 1000,
        "synth_enabled": True, "fallback_enabled": True, "style_fill_enabled": True,
        "fallback_font": None, "variants_per_char": 3, "style_threshold": 0.5,
    }
    if isinstance(raw.get("settings"), dict):
        base_settings.update(raw["settings"])
    settings = clean_settings_patch(base_settings, base_settings)

    now = time.time()
    glyphs: dict[str, dict] = {}
    for key, entry in (raw_glyphs or {}).items():
        ch = clean_char(key)
        if ch is None or not isinstance(entry, dict):
            continue
        raw_vars = entry.get("variants")
        if not isinstance(raw_vars, list):
            continue
        variants = []
        used_ids: set[str] = set()
        for i, rv in enumerate(raw_vars[:MAX_VARIANTS_PER_GLYPH]):
            v = clean_variant(rv, f"v{i + 1}")
            if not v:
                continue
            vid = v["id"]
            if vid in used_ids:
                vid = f"v{i + 1}_{len(used_ids)}"
            v["id"] = vid[:32]
            used_ids.add(v["id"])
            variants.append(v)
        if variants:
            glyphs[ch] = {"char": ch, "variants": variants}

    name_src = name_override if isinstance(name_override, str) and name_override.strip() else raw.get("name")
    return {
        "id": new_id,
        "name": clean_text(name_src, MAX_PROJECT_NAME_LEN, "导入的字体项目"),
        "created": now,
        "updated": now,
        "settings": settings,
        "glyphs": glyphs,
        "meta": {"schema": 1, "imported_from_backup": True},
    }
