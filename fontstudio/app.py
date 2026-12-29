"""InkFont Studio — FastAPI backend (serves the PWA and the JSON API)."""
from __future__ import annotations

import base64
import re
from urllib.parse import unquote
import time
from collections import Counter
from pathlib import Path

import json
import uuid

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
from .security import LocalApiSecurityMiddleware, cors_options
from .validation import (
    MAX_IMPORT_TILES, clean_advance, clean_char, clean_contours, clean_custom_chars,
    clean_grid_params, clean_settings_patch, clean_strokes, clean_text,
    clean_transform, clean_width, sanitize_backup_project,
)

app = FastAPI(title="InkFont Studio", version=__version__)
app.add_middleware(CORSMiddleware, **cors_options())
app.add_middleware(LocalApiSecurityMiddleware)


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
    if not isinstance(body, dict):
        return []
    chars = body.get("chars")
    if isinstance(chars, str):
        raw = list(dict.fromkeys(chars))[:30000]
        out = [c for c in (clean_char(x) for x in raw) if c]
    elif isinstance(chars, list):
        out = []
        for x in chars[:30000]:
            c = clean_char(x)
            if c and c not in out:
                out.append(c)
    elif isinstance(body.get("charset"), str) and len(body["charset"]) <= 32:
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
    return clean_transform(t) or {"sx": 1.0, "sy": 1.0, "dx": 0.0, "dy": 0.0, "rot": 0.0}


def _clean_strokes(strokes) -> list:
    return clean_strokes(strokes)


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
    _load(pid)
    if not isinstance(body, dict):
        raise HTTPException(400, "请求体格式不正确")

    def _apply(p):
        if "name" in body and isinstance(body["name"], str):
            p["name"] = clean_text(body["name"], 80, p.get("name") or "项目")
        if isinstance(body.get("settings"), dict):
            p["settings"] = clean_settings_patch(body["settings"], p.get("settings") or {})

    _, p = storage.mutate_project(pid, _apply)
    p["summary"] = _summary(p)
    return p


@app.get("/api/projects/{pid}/export")
def project_export(pid: str):
    """Export the full editable project (strokes, variants, settings) as a backup JSON."""
    p = _load(pid)
    return {
        "app": "inkfont-studio",
        "schema": 1,
        "version": __version__,
        "exported_at": time.time(),
        "project": p,
    }


def _unique_project_name(base: str, max_len: int = 80) -> str:
    base = (base or "导入的字体项目").strip()[:max_len] or "导入的字体项目"
    try:
        existing = {str(x.get("name") or "") for x in storage.list_projects()}
    except Exception:
        existing = set()
    if base not in existing:
        return base
    n = 1
    while True:
        suffix = " 副本" if n == 1 else f" 副本 {n}"
        cand = base[:max(1, max_len - len(suffix))] + suffix
        if cand not in existing:
            return cand
        n += 1


@app.post("/api/projects/import")
def project_import(body: dict):
    """Import a backup file as a NEW project (never overwrites existing projects)."""
    if not isinstance(body, dict):
        raise HTTPException(400, "备份格式不正确")
    raw_proj = None
    name_hint = None
    if isinstance(body.get("project"), dict):
        raw_proj = body["project"]
        name_hint = body.get("name") if isinstance(body.get("name"), str) else None
    elif "glyphs" in body or "settings" in body:
        raw_proj = body
    if raw_proj is None:
        raise HTTPException(400, "备份文件中没有 project 数据")
    try:
        if len(json.dumps(body, ensure_ascii=False).encode("utf-8")) > 64 * 1024 * 1024:
            raise ValueError("备份文件过大（上限 64 MB）")
        new_id = "p" + uuid.uuid4().hex[:10]
        project = sanitize_backup_project(raw_proj, new_id, name_override=name_hint)
        project["name"] = _unique_project_name(project.get("name") or "导入的字体项目")
    except ValueError as e:
        raise HTTPException(400, f"备份文件校验未通过：{e}")
    storage.save_project(project)
    project["summary"] = _summary(project)
    return project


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
    ch = unquote(ch)
    ch = clean_char(ch)
    if not ch:
        raise HTTPException(400, "char 必须是单个有效字符")
    _load(pid)
    if not isinstance(body, dict):
        raise HTTPException(400, "请求体格式不正确")
    strokes = _clean_strokes(body.get("strokes"))
    contours = clean_contours(body.get("contours"))
    brush = clean_brush(body.get("brush_style", body.get("brush", "pen")))
    if strokes:
        contours = contours_from_strokes(strokes, brush)
        contours = clean_contours(contours)
    if not contours and not strokes:
        raise HTTPException(400, "没有有效的笔画或轮廓")

    def _do(p):
        return storage.add_variant(p, ch, {
            "source": body.get("source", "hand"),
            "strokes": strokes,
            "contours": contours if body.get("contours") else [],
            "width": clean_width(body.get("width", 0.07)),
            "brush": brush,
            "advance": clean_advance(body.get("advance")),
            "position": body.get("position", "default"),
            "transform": _clean_transform(body.get("transform")),
            "auto": bool(body.get("auto", False)),
            "note": clean_text(body.get("note", ""), 200, ""),
            "engine": clean_text(body.get("engine", ""), 40, "") or None,
        })

    v, p = storage.mutate_project(pid, _do)
    return {"ok": True, "variant": v, "summary": _summary(p)}


@app.put("/api/projects/{pid}/glyphs/{ch}/variants/{vid}")
def glyph_update_variant(pid: str, ch: str, vid: str, body: dict):
    ch = unquote(ch)
    _load(pid)
    if not isinstance(body, dict):
        raise HTTPException(400, "请求体格式不正确")

    def _do(p):
        v = storage.find_variant(p, ch, vid)
        if not v:
            raise HTTPException(404, "variant not found")
        if "strokes" in body:
            v["strokes"] = _clean_strokes(body.get("strokes"))
            v["contours"] = []
        if "brush" in body or "brush_style" in body:
            v["brush"] = clean_brush(body.get("brush_style", body.get("brush")))
            if v.get("strokes"):
                v["contours"] = []
        if "contours" in body and body["contours"]:
            cleaned = clean_contours(body["contours"])
            if not cleaned and not v.get("strokes"):
                raise HTTPException(400, "轮廓数据无效")
            v["contours"] = cleaned
        if "width" in body:
            v["width"] = clean_width(body["width"])
        if "position" in body:
            v["position"] = storage.clean_position(body["position"])
        if "advance" in body:
            v["advance"] = clean_advance(body["advance"])
        if "transform" in body:
            v["transform"] = _clean_transform(body.get("transform"))
        if "note" in body and isinstance(body["note"], str):
            v["note"] = body["note"][:200]
        if "source" in body and isinstance(body["source"], str):
            v["source"] = body["source"][:24] or v.get("source", "hand")
        return v

    with storage.project_lock(pid):
        v, p = storage.mutate_project(pid, _do)
    return {"ok": True, "variant": v, "summary": _summary(p)}


@app.delete("/api/projects/{pid}/glyphs/{ch}/variants/{vid}")
def glyph_delete_variant(pid: str, ch: str, vid: str):
    ch = unquote(ch)
    _load(pid)

    def _do(p):
        if not storage.remove_variant(p, ch, vid):
            raise HTTPException(404, "variant not found")

    _, p = storage.mutate_project(pid, _do)
    return {"ok": True, "summary": _summary(p)}


@app.post("/api/projects/{pid}/glyphs/{ch}/variants/{vid}/reverse")
def glyph_reverse_strokes(pid: str, ch: str, vid: str, body: dict | None = None):
    ch = unquote(ch)
    """Reverse the point order of one stroke (stroke direction support)."""
    _load(pid)

    def _do(p):
        v = storage.find_variant(p, ch, vid)
        if not v:
            raise HTTPException(404, "variant not found")
        try:
            idx = int((body or {}).get("stroke", 0))
        except (TypeError, ValueError):
            raise HTTPException(400, "stroke 索引无效")
        strokes = v.get("strokes") or []
        if 0 <= idx < len(strokes):
            strokes[idx]["points"] = list(reversed(strokes[idx]["points"]))
            v["strokes"] = strokes
            v["contours"] = []
        return v

    v, _ = storage.mutate_project(pid, _do)
    return {"ok": True, "variant": v}


# ---------------------------------------------------------------------------
# synthesis / explain / components
# ---------------------------------------------------------------------------
@app.post("/api/projects/{pid}/synthesize")
def synthesize(pid: str, body: dict):
    _load(pid)
    chars = _chars_from_body(body)
    if not chars:
        raise HTTPException(400, "请提供 chars 或 charset")
    allow_system = bool(body.get("allow_system", False))
    with storage.project_lock(pid):
        p = _load(pid)
        stats = synth.synthesize_into_project(p, chars, allow_system=allow_system)
        storage.save_project(p)
    stats["summary"] = _summary(p)
    return stats


@app.get("/api/projects/{pid}/explain/{ch}")
def explain(pid: str, ch: str):
    ch = unquote(ch)
    p = _load(pid)
    return synth.explain_char(p, ch)


@app.get("/api/projects/{pid}/components")
def components(pid: str):
    p = _load(pid)
    return {"components": synth.component_library(p)}


@app.get("/api/idinfo/{ch}")
def idinfo(ch: str):
    ch = unquote(ch)
    return DB.info(ch)


# ---------------------------------------------------------------------------
# photo import
# ---------------------------------------------------------------------------
@app.post("/api/projects/{pid}/photo/segment")
async def photo_segment(pid: str, file: UploadFile = File(...), rows: int = Form(0), cols: int = Form(0),
                        template: str = Form(""), use_ocr: bool = Form(False), margin: float = Form(0.05)):
    _load(pid)
    grid_rows = grid_cols = None
    if rows != 0 or cols != 0:
        try:
            grid_rows, grid_cols, _m = clean_grid_params(rows, cols, margin)
        except ValueError as e:
            raise HTTPException(400, str(e))
    data = await file.read()
    if len(data) > imaging.MAX_IMAGE_BYTES:
        raise HTTPException(413, "图片过大（上限 40MB）")
    try:
        raw_img = imaging.decode_image(data)
        img, work_png = imaging.prepare_working_image(raw_img)
    except Exception as e:
        raise HTTPException(400, str(e))
    # Store the working-resolution PNG so returned bboxes and later trace_region
    # crops are in the exact same coordinate space. Old uploads are bounded.
    image_id = imaging.save_upload(PROJECTS_DIR / pid, work_png)
    template_s = (template or "")[:10000]
    try:
        res = imaging.segment_image(img, grid_rows, grid_cols, template_s, bool(use_ocr))
        if len(res.get("tiles", [])) > MAX_IMPORT_TILES:
            res["tiles"] = res["tiles"][:MAX_IMPORT_TILES]
            res["truncated"] = True
    except Exception as e:
        raise HTTPException(400, f"切字失败: {e}")
    res["image_id"] = image_id
    res["thumb_meta"] = {"width": res["width"], "height": res["height"]}
    return res


@app.post("/api/projects/{pid}/photo/import")
def photo_import(pid: str, body: dict):
    _load(pid)
    if not isinstance(body, dict):
        raise HTTPException(400, "请求体格式不正确")
    image_id = body.get("image_id", "") if isinstance(body.get("image_id"), str) else ""
    tiles = body.get("tiles")
    if tiles is None:
        tiles = []
    if not isinstance(tiles, list):
        raise HTTPException(400, "tiles 必须是数组")
    if len(tiles) > MAX_IMPORT_TILES:
        raise HTTPException(400, f"单次导入字格数量超过上限 {MAX_IMPORT_TILES}")
    data = imaging.load_upload(PROJECTS_DIR / pid, image_id)
    if not data:
        raise HTTPException(404, "上传的图片不存在（可能已过期）")
    try:
        img = imaging.decode_image(data)
    except ValueError as e:
        raise HTTPException(400, str(e))
    added, failed = [], []
    default_position = storage.clean_position(body.get("position", "default"))
    with storage.project_lock(pid):
        p = _load(pid)
        for t in tiles:
            if not isinstance(t, dict):
                failed.append({"index": None, "reason": "字格格式无效"})
                continue
            ch = clean_char((t.get("char") or "").strip() if isinstance(t.get("char"), str) else None)
            if not ch:
                failed.append({"index": t.get("index"), "reason": "字符为空或不是单个字符"})
                continue
            bbox = t.get("bbox")
            if not imaging.clean_bbox(bbox, img.shape[1], img.shape[0]):
                failed.append({"index": t.get("index"), "reason": "bbox 无效或超出图片范围"})
                continue
            try:
                contours = imaging.trace_region(img, bbox)
                contours = clean_contours(contours)
            except Exception as e:
                failed.append({"index": t.get("index"), "reason": f"描摹失败: {e}"})
                continue
            if not contours:
                failed.append({"index": t.get("index"), "reason": "该区域没有可描摹的笔画"})
                continue
            v = storage.add_variant(p, ch, {
                "source": "photo",
                "contours": contours,
                "position": t.get("position") if isinstance(t.get("position"), str) else default_position,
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
    with storage.project_lock(pid):
        p = _load(pid)
        res = ai.complete_with_ai(p, chars, overrides=overrides, use_ids=use_ids, force_local=force_local,
                                  skip_existing=bool(skip_existing))
        if res.get("ok"):
            storage.save_project(p)
    if res.get("ok"):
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
    with storage.project_lock(pid):
        p = _load(pid)
        res = ai.complete_with_ai(p, chars, overrides=overrides, use_ids=bool(body.get("use_ids", True)),
                                  force_local=True, skip_existing=bool(skip_existing))
        if res.get("ok"):
            storage.save_project(p)
    if res.get("ok"):
        res["summary"] = _summary(p)
    return res


@app.get("/api/projects/{pid}/coverage")
def coverage(pid: str, charset: str = "gb2312", limit: int = 80):
    from .validation import clamp_int
    limit = clamp_int(limit, 0, 20000, 80)
    p = _load(pid)
    charset = (charset or "gb2312")[:32]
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
            if len(preferred) < limit:
                preferred.append(ch)
        elif not ch.isspace() and len(others) < limit:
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
    if not isinstance(body, dict):
        raise HTTPException(400, "请求体格式不正确")
    charset = body.get("charset") if isinstance(body.get("charset"), str) else "gb2312"
    charset = charset[:32] or "gb2312"
    custom = body.get("custom_chars")
    try:
        custom = clean_custom_chars(custom) if custom is not None else ""
    except ValueError as e:
        raise HTTPException(400, str(e))
    if charset == "custom" and not custom:
        raise HTTPException(400, "charset=custom 时必须提供 custom_chars")
    family = clean_text(body.get("family"), 64, "") or None
    style = clean_text(body.get("style"), 32, "") or None
    try:
        res = build_font(
            p,
            charset=charset if charset != "custom" else "custom",
            custom_chars=custom if charset == "custom" else None,
            family=family,
            style=style,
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
    if not re.fullmatch(r"[A-Za-z0-9_-]{4,40}", pid or ""):
        raise HTTPException(400, "bad project id")
    if "/" in filename or ".." in filename or "\\" in filename:
        raise HTTPException(400, "bad filename")
    if not filename.lower().endswith((".ttf", ".woff", ".json")):
        raise HTTPException(400, "unsupported font file type")
    base = (FONTS_DIR / pid).resolve()
    path = (base / filename).resolve()
    if path.parent != base or not path.is_file():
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