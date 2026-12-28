"""InkFont Studio — FastAPI backend (serves the PWA and the JSON API)."""
from __future__ import annotations

import base64
import re
import time
from collections import Counter
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from . import __version__, ai, charsets, imaging, storage, stylefill, synth
from .config import FONTS_DIR, PROJECTS_DIR, WEB_DIR, ai_enabled, find_fallback_font
from .fallback import get_fallback
from .fontbuilder import build_font
from .ids_data import DB, ids_source_info
from .strokes import clean_brush, contours_from_strokes, variant_contours

app = FastAPI(title="InkFont Studio", version=__version__)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------
def _load(pid: str) -> dict:
    try:
        return storage.load_project(pid)
    except storage.ProjectNotFound:
        raise HTTPException(404, "project not found")


def _chars_from_body(body: dict) -> list[str]:
    """Accept {"chars": "字符串"} or {"chars": ["列","表"]} or {"charset": "gb2312"}."""
    chars = body.get("chars")
    if isinstance(chars, str):
        out = list(dict.fromkeys(chars))
    elif isinstance(chars, list):
        out = [c for c in dict.fromkeys(chars) if isinstance(c, str) and len(c) == 1]
    elif body.get("charset"):
        out = list(charsets.get_charset(body["charset"]))
    else:
        out = []
    return out


def _summary(project: dict) -> dict:
    counts = Counter()
    variants_total = 0
    for ch, g in project.get("glyphs", {}).items():
        vs = g.get("variants", [])
        variants_total += len(vs)
        if not vs:
            continue
        # primary source: prefer manual (non-auto) variant, else first
        primary = next((v for v in vs if not v.get("auto")), vs[0])
        counts[primary.get("source", "hand")] += 1
    return {
        "chars": len(project.get("glyphs", {})),
        "variants": variants_total,
        "by_source": {k: counts.get(k, 0) for k in ("hand", "photo", "ai", "style", "component", "hybrid", "system")},
    }


def _clean_transform(t: dict | None) -> dict:
    t = t or {}
    try:
        return {
            "sx": max(0.1, min(5.0, float(t.get("sx", 1.0)))),
            "sy": max(0.1, min(5.0, float(t.get("sy", 1.0)))),
            "dx": max(-1.0, min(1.0, float(t.get("dx", 0.0)))),
            "dy": max(-1.0, min(1.0, float(t.get("dy", 0.0)))),
            "rot": max(-180.0, min(180.0, float(t.get("rot", 0.0)))),
        }
    except Exception:
        return {"sx": 1.0, "sy": 1.0, "dx": 0.0, "dy": 0.0, "rot": 0.0}


def _clean_strokes(strokes) -> list:
    out = []
    for s in strokes or []:
        if not isinstance(s, dict):
            continue
        pts = []
        for p in s.get("points") or []:
            if isinstance(p, (list, tuple)) and len(p) >= 2:
                try:
                    pts.append([float(p[0]), float(p[1]), float(p[2]) if len(p) > 2 else 0.5])
                except Exception:
                    continue
        w = s.get("width", 0.07)
        try:
            w = max(0.005, min(0.4, float(w)))
        except Exception:
            w = 0.07
        if pts:
            out.append({"points": pts, "width": w})
    return out


# ---------------------------------------------------------------------------
# meta
# ---------------------------------------------------------------------------
@app.get("/api/health")
def health():
    return {"ok": True, "name": "InkFont Studio", "version": __version__, "time": time.time()}


@app.get("/api/info")
def info():
    fb_path = find_fallback_font()
    fb = get_fallback(fb_path)
    ocr_info = imaging.ocr_engine_info()
    return {
        "version": __version__,
        "charsets": charsets.charset_info(),
        "ids": ids_source_info(),
        "fallback": {"path": fb_path, "available": fb.available},
        "ai": ai.status(),
        "ocr": ocr_info,
        "platforms": ["Web/PWA (Android/iOS/Windows)", "Windows 桌面壳 (PyWebView)", "Android/iOS 封壳 (Capacitor)"],
    }


# ---------------------------------------------------------------------------
# projects
# ---------------------------------------------------------------------------
@app.get("/api/projects")
def projects_list():
    return {"projects": storage.list_projects()}


@app.post("/api/projects")
def projects_create(body: dict):
    name = (body or {}).get("name") or "My Handwriting"
    p = storage.create_project(name)
    p["summary"] = _summary(p)
    return p


@app.get("/api/projects/{pid}")
def project_get(pid: str):
    p = _load(pid)
    p["summary"] = _summary(p)
    return p


@app.patch("/api/projects/{pid}")
def project_update(pid: str, body: dict):
    p = _load(pid)
    if "name" in body and isinstance(body["name"], str):
        p["name"] = body["name"].strip()[:60] or p["name"]
    if isinstance(body.get("settings"), dict):
        s = p.setdefault("settings", {})
        for k, v in body["settings"].items():
            if k in ("family", "style", "fallback_font"):
                s[k] = v if isinstance(v, str) else s.get(k)
            elif k in ("upm", "variants_per_char"):
                try:
                    s[k] = int(v)
                except Exception:
                    pass
            elif k == "style_threshold":
                try:
                    s[k] = max(0.35, min(0.65, float(v)))
                except Exception:
                    pass
            elif k in ("synth_enabled", "fallback_enabled", "style_fill_enabled"):
                s[k] = bool(v)
    storage.save_project(p)
    p["summary"] = _summary(p)
    return p


@app.delete("/api/projects/{pid}")
def project_delete(pid: str):
    _load(pid)
    storage.delete_project(pid)
    return {"ok": True}


# ---------------------------------------------------------------------------
# glyphs & variants
# ---------------------------------------------------------------------------
@app.get("/api/projects/{pid}/glyphs")
def glyphs_list(pid: str):
    p = _load(pid)
    out = []
    for ch, g in p.get("glyphs", {}).items():
        vs = g.get("variants", [])
        out.append({
            "char": ch,
            "variants": [
                {"id": v.get("id"), "source": v.get("source"), "position": v.get("position", "default"),
                 "auto": bool(v.get("auto")), "strokes": len(v.get("strokes") or []),
                 "contours": len(v.get("contours") or [])}
                for v in vs
            ],
            "primary": next((v.get("source") for v in vs if not v.get("auto")), vs[0].get("source") if vs else None),
        })
    out.sort(key=lambda x: ord(x["char"]))
    return {"glyphs": out, "summary": _summary(p)}


@app.post("/api/projects/{pid}/glyphs/{ch}")
def glyph_add_variant(pid: str, ch: str, body: dict):
    if len(ch) != 1:
        raise HTTPException(400, "char 必须是单个字符")
    p = _load(pid)
    strokes = _clean_strokes(body.get("strokes"))
    contours = body.get("contours") or []
    brush = clean_brush(body.get("brush_style", body.get("brush", "pen")))
    if not contours and strokes:
        contours = contours_from_strokes(strokes, brush)
    if not contours:
        raise HTTPException(400, "没有有效的笔画或轮廓")
    v = storage.add_variant(p, ch, {
        "source": body.get("source", "hand"),
        "strokes": strokes,
        "contours": contours if body.get("contours") else [],  # strokes are source of truth; outlines recomputed
        "width": body.get("width", 0.07),
        "brush": brush,
        "advance": body.get("advance"),
        "position": body.get("position", "default"),
        "transform": _clean_transform(body.get("transform")),
        "auto": bool(body.get("auto", False)),
        "note": body.get("note", ""),
        "engine": body.get("engine"),
    })
    storage.save_project(p)
    return {"ok": True, "variant": v, "summary": _summary(p)}


@app.put("/api/projects/{pid}/glyphs/{ch}/variants/{vid}")
def glyph_update_variant(pid: str, ch: str, vid: str, body: dict):
    p = _load(pid)
    v = storage.find_variant(p, ch, vid)
    if not v:
        raise HTTPException(404, "variant not found")
    if "strokes" in body:
        v["strokes"] = _clean_strokes(body.get("strokes"))
        v["contours"] = []  # strokes are source of truth again
    if "brush" in body or "brush_style" in body:
        v["brush"] = clean_brush(body.get("brush_style", body.get("brush")))
        if v.get("strokes"):
            v["contours"] = []
    if "contours" in body and body["contours"]:
        v["contours"] = body["contours"]
    if "width" in body:
        try:
            v["width"] = max(0.005, min(0.4, float(body["width"])))
        except Exception:
            pass
    if "position" in body:
        v["position"] = storage.clean_position(body["position"])
    if "advance" in body:
        v["advance"] = body["advance"]
    if "transform" in body:
        v["transform"] = _clean_transform(body.get("transform"))
    if "note" in body and isinstance(body["note"], str):
        v["note"] = body["note"][:200]
    v["source"] = body.get("source", v.get("source", "hand"))
    storage.save_project(p)
    return {"ok": True, "variant": v, "summary": _summary(p)}


@app.delete("/api/projects/{pid}/glyphs/{ch}/variants/{vid}")
def glyph_delete_variant(pid: str, ch: str, vid: str):
    p = _load(pid)
    ok = storage.remove_variant(p, ch, vid)
    if not ok:
        raise HTTPException(404, "variant not found")
    storage.save_project(p)
    return {"ok": True, "summary": _summary(p)}


@app.post("/api/projects/{pid}/glyphs/{ch}/variants/{vid}/reverse")
def glyph_reverse_strokes(pid: str, ch: str, vid: str, body: dict | None = None):
    """Reverse the point order of one stroke (stroke direction support)."""
    p = _load(pid)
    v = storage.find_variant(p, ch, vid)
    if not v:
        raise HTTPException(404, "variant not found")
    idx = int((body or {}).get("stroke", 0))
    strokes = v.get("strokes") or []
    if 0 <= idx < len(strokes):
        strokes[idx]["points"] = list(reversed(strokes[idx]["points"]))
        v["strokes"] = strokes
        v["contours"] = []
    storage.save_project(p)
    return {"ok": True, "variant": v}


# ---------------------------------------------------------------------------
# synthesis / explain / components
# ---------------------------------------------------------------------------
@app.post("/api/projects/{pid}/synthesize")
def synthesize(pid: str, body: dict):
    p = _load(pid)
    chars = _chars_from_body(body)
    if not chars:
        raise HTTPException(400, "请提供 chars 或 charset")
    if len(chars) > 30000:
        chars = chars[:30000]
    allow_system = bool(body.get("allow_system", False))
    stats = synth.synthesize_into_project(p, chars, allow_system=allow_system)
    storage.save_project(p)
    stats["summary"] = _summary(p)
    return stats


@app.get("/api/projects/{pid}/explain/{ch}")
def explain(pid: str, ch: str):
    p = _load(pid)
    return synth.explain_char(p, ch)


@app.get("/api/projects/{pid}/components")
def components(pid: str):
    p = _load(pid)
    return {"components": synth.component_library(p)}


@app.get("/api/idinfo/{ch}")
def idinfo(ch: str):
    return DB.info(ch)


# ---------------------------------------------------------------------------
# photo import
# ---------------------------------------------------------------------------
@app.post("/api/projects/{pid}/photo/segment")
async def photo_segment(pid: str, file: UploadFile = File(...), rows: int = Form(0), cols: int = Form(0),
                        template: str = Form(""), use_ocr: bool = Form(False)):
    p = _load(pid)
    data = await file.read()
    if len(data) > 40 * 1024 * 1024:
        raise HTTPException(413, "图片过大（上限 40MB）")
    try:
        img = imaging.decode_image(data)
    except Exception as e:
        raise HTTPException(400, str(e))
    image_id = imaging.save_upload(PROJECTS_DIR / pid, data)
    try:
        res = imaging.segment_image(img, rows or None, cols or None, template, use_ocr)
    except Exception as e:
        raise HTTPException(400, f"切字失败: {e}")
    res["image_id"] = image_id
    res["thumb_meta"] = {"width": res["width"], "height": res["height"]}
    return res


@app.post("/api/projects/{pid}/photo/import")
def photo_import(pid: str, body: dict):
    p = _load(pid)
    image_id = body.get("image_id", "")
    tiles = body.get("tiles") or []
    data = imaging.load_upload(PROJECTS_DIR / pid, image_id)
    if not data:
        raise HTTPException(404, "上传的图片不存在（可能已过期）")
    img = imaging.decode_image(data)
    added, failed = [], []
    default_position = storage.clean_position(body.get("position", "default"))
    for t in tiles:
        ch = (t.get("char") or "").strip()
        if len(ch) != 1:
            failed.append({"index": t.get("index"), "reason": "字符为空或不是单个字符"})
            continue
        bbox = t.get("bbox")
        if not isinstance(bbox, (list, tuple)) or len(bbox) != 4:
            failed.append({"index": t.get("index"), "reason": "bbox 无效"})
            continue
        try:
            contours = imaging.trace_region(img, bbox)
        except Exception as e:
            failed.append({"index": t.get("index"), "reason": f"描摹失败: {e}"})
            continue
        if not contours:
            failed.append({"index": t.get("index"), "reason": "该区域没有可描摹的笔画"})
            continue
        v = storage.add_variant(p, ch, {
            "source": "photo",
            "contours": contours,
            "position": t.get("position") or default_position,
            "note": f"photo:{image_id}",
        })
        added.append({"index": t.get("index"), "char": ch, "variant": v["id"]})
    storage.save_project(p)
    return {"ok": True, "added": added, "failed": failed, "summary": _summary(p)}


# ---------------------------------------------------------------------------
# AI completion / local style engine / coverage
# ---------------------------------------------------------------------------
@app.get("/api/ai/status")
def ai_status():
    return ai.status()


@app.post("/api/projects/{pid}/ai/complete")
def ai_complete(pid: str, body: dict):
    p = _load(pid)
    chars = _chars_from_body(body)
    if not chars:
        raise HTTPException(400, "请提供要补全的字符（chars 或 charset）")
    if len(chars) > 3000:
        chars = chars[:3000]
    overrides = body.get("overrides") if isinstance(body.get("overrides"), dict) else None
    use_ids = bool(body.get("use_ids", True))
    force_local = bool(body.get("force_local", False))
    skip_existing = body.get("skip_existing")
    if skip_existing is None:
        skip_existing = "charset" in body and "chars" not in body
    res = ai.complete_with_ai(p, chars, overrides=overrides, use_ids=use_ids, force_local=force_local,
                              skip_existing=bool(skip_existing))
    if res.get("ok"):
        storage.save_project(p)
        res["summary"] = _summary(p)
    return res


@app.get("/api/projects/{pid}/style/analyze")
def style_analyze(pid: str):
    p = _load(pid)
    info = stylefill.analyze_style(p)
    fb = get_fallback(p.get("settings", {}).get("fallback_font"))
    info["fallback_available"] = bool(fb.available)
    return info


@app.post("/api/projects/{pid}/style/complete")
def style_complete(pid: str, body: dict):
    p = _load(pid)
    chars = _chars_from_body(body)
    if not chars:
        raise HTTPException(400, "请提供要补全的字符（chars 或 charset）")
    if len(chars) > 3000:
        chars = chars[:3000]
    overrides = body.get("overrides") if isinstance(body.get("overrides"), dict) else None
    skip_existing = body.get("skip_existing")
    if skip_existing is None:
        skip_existing = "charset" in body and "chars" not in body
    res = ai.complete_with_ai(p, chars, overrides=overrides, use_ids=bool(body.get("use_ids", True)),
                              force_local=True, skip_existing=bool(skip_existing))
    if res.get("ok"):
        storage.save_project(p)
        res["summary"] = _summary(p)
    return res


@app.get("/api/projects/{pid}/coverage")
def coverage(pid: str, charset: str = "gb2312"):
    p = _load(pid)
    chars = list(charsets.get_charset(charset))
    counts = Counter()
    preferred = []   # letters / digits / CJK first, punctuation only when those are done
    others = []
    for ch in chars:
        g = (p.get("glyphs") or {}).get(ch)
        vs = g.get("variants", []) if g else []
        if any(not v.get("auto") and v.get("source") != "system" for v in vs):
            counts["manual"] += 1
            continue
        if charsets.is_cjk(ch) or ("a" <= ch <= "z") or ("A" <= ch <= "Z") or ("0" <= ch <= "9"):
            if len(preferred) < 80:
                preferred.append(ch)
        elif not ch.isspace() and len(others) < 80:
            others.append(ch)
        if any(v.get("source") in ("component", "hybrid") for v in vs):
            counts["component"] += 1
        elif any(v.get("source") == "style" or v.get("engine") == "local_style" for v in vs):
            counts["style"] += 1
        else:
            counts["missing"] += 1
    next_unwritten = preferred if preferred else others
    fb = get_fallback(p.get("settings", {}).get("fallback_font"))
    return {
        "charset": charset,
        "total": len(chars),
        "manual": counts["manual"],
        "component": counts["component"],
        "style": counts["style"],
        "missing": counts["missing"],
        "covered": counts["manual"] + counts["component"] + counts["style"],
        "fallback_available": bool(fb.available),
        "next_unwritten": "".join(next_unwritten),
    }


# ---------------------------------------------------------------------------
# build / fonts
# ---------------------------------------------------------------------------
@app.post("/api/projects/{pid}/build")
def build(pid: str, body: dict):
    p = _load(pid)
    charset = body.get("charset") or "gb2312"
    custom = body.get("custom_chars")
    if charset == "custom" and not custom:
        raise HTTPException(400, "charset=custom 时必须提供 custom_chars")
    try:
        res = build_font(
            p,
            charset=charset if charset != "custom" else "custom",
            custom_chars=custom if charset == "custom" else None,
            family=body.get("family"),
            style=body.get("style"),
            include_fallback=body.get("include_fallback"),
            allow_hybrid=bool(body.get("allow_hybrid", True)),
            variants_max=body.get("variants_max"),
            style_fill=body.get("style_fill"),
        )
    except Exception as e:
        raise HTTPException(500, f"生成字体失败: {e}")
    return res


@app.get("/api/fonts/{pid}/{filename}")
def font_file(pid: str, filename: str):
    if "/" in filename or ".." in filename or "\\" in filename:
        raise HTTPException(400, "bad filename")
    path = FONTS_DIR / pid / filename
    if not path.exists():
        raise HTTPException(404, "font not found")
    media = "font/ttf"
    if filename.endswith(".woff"):
        media = "font/woff"
    elif filename.endswith(".json"):
        media = "application/json"
    return FileResponse(path, media_type=media, filename=filename)


# ---------------------------------------------------------------------------
# static PWA (mounted last so /api/* keeps priority)
# ---------------------------------------------------------------------------
if WEB_DIR.exists():
    app.mount("/", StaticFiles(directory=str(WEB_DIR), html=True), name="web")