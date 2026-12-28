"""Built-in local AI style completion engine (few-shot glyph style transfer).

No external model or API key is required.  The engine learns a compact style
profile from the user's own hand-written / photo / AI glyphs:

    slant       overall lean of vertical strokes
    thickness   typical pen thickness (relative to the em square)
    aspect      average width / height proportion
    roughness   pressure variation / hand-drawn roughness
    jitter      edge irregularity

and then synthesises arbitrary characters (Chinese, Latin, digits, kana, ...)
from a base outline font by rasterising the base glyph, warping it with the
learned slant/aspect, morphing its weight with a signed distance field, adding
deterministic organic edge variation, and tracing the result back to vector
contours.  Combined with IDS radical synthesis it lets a small amount of
handwriting cover a full GB2312/GBK character set offline.
"""
from __future__ import annotations

import math
import statistics
import sys
import threading
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

from .fallback import get_fallback
from .imaging import trace_tile
from .strokes import bounds, pressure_factor, signed_area, variant_contours

DEFAULT_PARAMS = {
    "slant": 0.0,
    "thickness": 0.072,
    "aspect": 1.0,
    "roughness": 0.45,
    "jitter": 0.45,
}

PARAM_RANGES = {
    "slant": (-0.35, 0.35),
    "thickness": (0.03, 0.15),
    "aspect": (0.80, 1.20),
    "roughness": (0.0, 1.0),
    "jitter": (0.0, 1.0),
}

_RENDER_LOCK = threading.Lock()
_RENDER_SIZE = 392


@lru_cache(maxsize=16)
def _pil_font(path: str, face_index: int, px: int):
    return ImageFont.truetype(path, px, index=face_index)


def clean_params(params: dict | None) -> dict:
    out = dict(DEFAULT_PARAMS)
    if not isinstance(params, dict):
        return out
    for k, (lo, hi) in PARAM_RANGES.items():
        if k in params and params[k] is not None:
            try:
                out[k] = max(lo, min(hi, float(params[k])))
            except (TypeError, ValueError):
                pass
    return out


def _mask_from_contours(contours, size: int = 256) -> np.ndarray | None:
    """Rasterise trace_tile-style contours (outer clockwise, holes CCW)."""
    if not contours:
        return None
    ordered = sorted(contours, key=lambda c: abs(signed_area(c)), reverse=True)
    mask = np.zeros((size, size), dtype=np.uint8)
    for c in ordered:
        if len(c) < 3:
            continue
        pts = np.array([[int(round(float(p[0]) * (size - 1))), int(round((1.0 - float(p[1])) * (size - 1)))] for p in c],
                       dtype=np.int32)
        cv2.fillPoly(mask, [pts], 255 if signed_area(c) < 0 else 0)
    return mask if mask.any() else None


def _estimate_mask_thickness(mask: np.ndarray) -> float:
    dt = cv2.distanceTransform(mask, cv2.DIST_L2, 5)
    vals = dt[mask > 0]
    if vals.size == 0:
        return 0.0
    h = mask.shape[0]
    return float(2.0 * np.percentile(vals, 85) / h)


def analyze_style(project: dict, limit: int = 80) -> dict:
    """Learn a style profile from the user's non-auto glyph variants."""
    thickness, slants, aspects, roughs = [], [], [], []
    used = 0
    for ch, g in (project.get("glyphs") or {}).items():
        if used >= limit:
            break
        for v in g.get("variants", []):
            if v.get("auto") or v.get("source") in ("system", "component", "hybrid", "style"):
                continue
            contours = variant_contours(v)
            if not contours:
                continue
            b = bounds(contours)
            if not b:
                continue
            gw, gh = max(1e-6, b[2] - b[0]), max(1e-6, b[3] - b[1])
            if gw < 0.08 or gh < 0.08:
                continue
            used += 1
            aspects.append(gw / gh)
            strokes = v.get("strokes") or []
            if strokes:
                widths, pvals, leans = [], [], []
                for s in strokes:
                    base_w = float(s.get("width", 0.07) or 0.07)
                    pts = s.get("points") or []
                    for pt in pts:
                        if len(pt) >= 2:
                            p = float(pt[2]) if len(pt) > 2 else 0.5
                            widths.append(base_w * pressure_factor(p))
                            pvals.append(pressure_factor(p))
                    if len(pts) >= 2:
                        dx = float(pts[-1][0]) - float(pts[0][0])
                        dy = float(pts[-1][1]) - float(pts[0][1])
                        if abs(dy) > 0.16 and abs(dx) < 0.55 * abs(dy):
                            leans.append(dx / dy)
                if widths:
                    thickness.append(float(statistics.median(widths)))
                    mean_p = statistics.mean(pvals)
                    if mean_p > 1e-6:
                        roughs.append(statistics.pstdev(pvals) / mean_p)
                if leans:
                    slants.append(float(statistics.median(leans)))
            else:
                mask = _mask_from_contours(contours, 256)
                if mask is not None:
                    t = _estimate_mask_thickness(mask)
                    if t > 0.01:
                        thickness.append(t)
                        # boundary roughness proxy: perimeter² / area (lower = smoother)
                        cnts, _ = cv2.findContours(mask, cv2.RETR_LIST, cv2.CHAIN_APPROX_NONE)
                        per = sum(cv2.arcLength(c, True) for c in cnts)
                        area = float((mask > 0).sum())
                        if area > 0:
                            roughs.append(min(0.9, max(0.2, per / (2.0 * math.sqrt(area * math.pi)) * 0.4)))
            break  # one variant per character is enough
    n = used
    if not n:
        return {"ready": False, "sample_count": 0, "params": dict(DEFAULT_PARAMS), "summary": "尚无手写样本，将使用默认风格参数"}
    params = {
        "slant": statistics.median(slants) if slants else 0.0,
        "thickness": statistics.median(thickness) if thickness else DEFAULT_PARAMS["thickness"],
        "aspect": 1.0,
        "roughness": statistics.median(roughs) if roughs else DEFAULT_PARAMS["roughness"],
        "jitter": statistics.median(roughs) if roughs else DEFAULT_PARAMS["jitter"],
    }
    if aspects:
        params["aspect"] = (statistics.median(aspects) / 0.84) if statistics.median(aspects) > 0 else 1.0
    params = clean_params(params)
    summary = (
        f"已从 {n} 个手写字形学习风格：倾斜 {params['slant']:+.2f} · 笔宽 {params['thickness']:.3f} · "
        f"宽高比 {params['aspect']:.2f} · 手写质感 {params['roughness']:.2f}"
    )
    return {"ready": True, "sample_count": n, "params": params, "summary": summary,
            "style_refs": len(collect_style_refs(project)), "neural": neural_model_info()}


def _render_base_mask(fb, ch: str, size: int = _RENDER_SIZE):
    """Rasterise a base glyph from the fallback font with PIL/FreeType."""
    if not fb.available or not fb.path or not fb.has_char(ch):
        return None
    try:
        font = _pil_font(fb.path, int(getattr(fb, "face_index", 0) or 0), int(size * 0.9))
        img = Image.new("L", (size, size), 0)
        draw = ImageDraw.Draw(img)
        bb = font.getbbox(ch)
        w, h = bb[2] - bb[0], bb[3] - bb[1]
        if w <= 0 or h <= 0:
            return None
        x = size / 2.0 - (bb[0] + bb[2]) / 2.0
        y = size / 2.0 - (bb[1] + bb[3]) / 2.0
        draw.text((x, y), ch, font=font, fill=255)
        arr = np.array(img, dtype=np.uint8)
        if arr.max() == 0:
            return None
        return arr
    except Exception:
        return None


def _render_styled_mask(fb, ch: str, params: dict, size: int = _RENDER_SIZE):
    base = _render_base_mask(fb, ch, size)
    if base is None:
        return None
    p = clean_params(params)
    aspect, slant, rough, jitter = p["aspect"], p["slant"], p["roughness"], p["jitter"]
    thick = p["thickness"]

    # 1) aspect scaling (horizontal stretch / squeeze) about the centre
    if abs(aspect - 1.0) > 1e-3:
        m_aspect = np.float32([[aspect, 0, size * (1 - aspect) / 2], [0, 1, 0]])
        base = cv2.warpAffine(base, m_aspect, (size, size), flags=cv2.INTER_LINEAR)
    # 2) shear for slant: x' = x + slant * (y - cy)
    if abs(slant) > 1e-3:
        cy = size / 2.0
        m_shear = np.float32([[1, slant, -slant * cy], [0, 1, 0]])
        base = cv2.warpAffine(base, m_shear, (size, size), flags=cv2.INTER_LINEAR)
    mask = (base > 127).astype(np.uint8) * 255
    if not mask.any():
        return None

    # 3) weight morphing with a signed distance field (sub-pixel, no blocky kernels)
    dt_in = cv2.distanceTransform(mask, cv2.DIST_L2, 5)
    dt_out = cv2.distanceTransform(255 - mask, cv2.DIST_L2, 5)
    base_thick = float(2.0 * np.percentile(dt_in[mask > 0], 85) / size)
    scale = size / 384.0
    delta = float(np.clip((thick - base_thick) * size, -5.5 * scale, 8.5 * scale))
    sdf = dt_in - dt_out
    sdf = cv2.GaussianBlur(sdf, (0, 0), 0.75 + 0.9 * rough)

    # 4) deterministic organic edge perturbation (same char -> same outline)
    seed = (ord(ch[0]) * 2654435761 + 12345) & 0xFFFFFFFF
    rng = np.random.default_rng(seed)
    low = rng.normal(0, 1, (24, 24)).astype(np.float32)
    noise = cv2.resize(low, (size, size), interpolation=cv2.INTER_CUBIC)
    noise = cv2.GaussianBlur(noise, (0, 0), 1.1)
    noise = noise / (float(noise.std()) + 1e-6)
    amp = (0.35 + 1.5 * rough + 0.7 * jitter) * scale
    out = ((sdf + noise * amp) > -delta).astype(np.uint8) * 255

    # 5) drop isolated dust pixels
    n, labels, stats, _ = cv2.connectedComponentsWithStats(out, 8)
    for i in range(1, n):
        if stats[i, cv2.CC_STAT_AREA] < 6:
            out[labels == i] = 0
    return out if out.any() else None


def style_transfer_glyph(project: dict, ch: str, fallback=None, params: dict | None = None,
                         size: int = _RENDER_SIZE, allow_neural: bool = True, refs=None):
    """Generate vector contours for ``ch`` in the user's learned style.

    Prefers the few-shot neural AdaIN + cross-attention U-Net when handwritten references exist and the
    ONNX model is bundled; otherwise falls back to the parametric SDF style.
    """
    if not ch:
        return None
    fb = fallback or get_fallback((project.get("settings") or {}).get("fallback_font"))
    if allow_neural:
        contours = neural_style_glyph(project, ch, fb, refs=refs)
        if contours:
            return contours
    with _RENDER_LOCK:
        if params is None:
            params = analyze_style(project).get("params")
        mask = _render_styled_mask(fb, ch[0], params or DEFAULT_PARAMS, size=size)
        if mask is None:
            return None
        gray = 255 - mask  # trace_tile expects dark ink on light background
        try:
            contours = trace_tile(gray, pad=0.05)
        except Exception:
            contours = None
        return contours or None


# ---------------------------------------------------------------------------
# Few-shot neural style transfer (ONNX, shared with the offline web/APK engine)
# ---------------------------------------------------------------------------
_NEURAL_LOCK = threading.Lock()
_NEURAL_STATE = {"checked": False, "session": None, "name": None}
_NEURAL_SIZE = 128
_NEURAL_MARGIN = 12
_NEURAL_REFS = 4
_NEURAL_THRESHOLD = 0.5
_ROOT = Path(__file__).resolve().parent.parent


def _neural_asset() -> Path:
    candidates = [_ROOT / "web" / "offline" / "models" / "style_transfer.onnx"]
    try:
        meipass = getattr(sys, "_MEIPASS", None)
        if meipass:
            candidates.append(Path(meipass) / "web" / "offline" / "models" / "style_transfer.onnx")
    except Exception:
        pass
    for c in candidates:
        if c.exists():
            return c
    return candidates[0]


def _neural_model():
    """Lazily load the bundled ONNX few-shot style-transfer U-Net."""
    if _NEURAL_STATE["checked"]:
        return _NEURAL_STATE["session"]
    with _NEURAL_LOCK:
        if not _NEURAL_STATE["checked"]:
            try:
                import onnxruntime as ort
                path = _neural_asset()
                if not path.exists():
                    raise FileNotFoundError(str(path))
                sess = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
                _NEURAL_STATE["session"] = sess
                _NEURAL_STATE["name"] = sess.get_inputs()[0].name
            except Exception:
                _NEURAL_STATE["session"] = None
            _NEURAL_STATE["checked"] = True
    return _NEURAL_STATE["session"]


def neural_model_info() -> dict:
    ok = _neural_model() is not None
    return {
        "available": ok,
        "engine": "神经网络风格迁移 (ONNX 多尺度 AdaIN + 局部交叉注意力 U-Net)",
        "model": "web/offline/models/style_transfer.onnx" if ok else None,
        "resolution": _NEURAL_SIZE,
        "references": _NEURAL_REFS,
    }


def _fit_mask96(crop01: np.ndarray) -> np.ndarray | None:
    """Tight-fit a 0..1 ink crop into the 128×128 (104 px content, 12 px margin) layout."""
    h, w = crop01.shape[:2]
    if h < 2 or w < 2:
        return None
    side = _NEURAL_SIZE - _NEURAL_MARGIN * 2
    scale = min(side / w, side / h)
    nw, nh = max(1, int(round(w * scale))), max(1, int(round(h * scale)))
    res = cv2.resize(crop01.astype(np.float32), (nw, nh), interpolation=cv2.INTER_LINEAR)
    res = np.clip(res, 0.0, 1.0)
    out = np.zeros((_NEURAL_SIZE, _NEURAL_SIZE), dtype=np.float32)
    ox, oy = (_NEURAL_SIZE - nw) // 2, (_NEURAL_SIZE - nh) // 2
    out[oy:oy + nh, ox:ox + nw] = res
    return out


def _contours_to_mask96(contours) -> np.ndarray | None:
    raw = _mask_from_contours(contours, size=192)
    if raw is None:
        return None
    ys, xs = np.where(raw > 0)
    if xs.size < 12:
        return None
    crop = (raw[ys.min():ys.max() + 1, xs.min():xs.max() + 1] > 0).astype(np.float32)
    return _fit_mask96(crop)


def collect_style_refs(project: dict, max_refs: int = _NEURAL_REFS) -> list[np.ndarray]:
    """Collect up to 4 genuine handwritten reference glyph masks (128×128 float ink)."""
    found = []
    order = 0
    for ch, g in (project.get("glyphs") or {}).items():
        if not isinstance(g, dict):
            continue
        picked = None
        for v in g.get("variants", []) or []:
            if not isinstance(v, dict) or v.get("auto"):
                continue
            if v.get("source") in ("system", "component", "hybrid", "style", "fallback"):
                continue
            c = variant_contours(v)
            if not c:
                continue
            picked = _contours_to_mask96(c)
            if picked is not None:
                break
        if picked is not None:
            cp = ord(ch[0]) if ch else 0
            found.append({"char": ch, "mask": picked, "cjk": cp >= 0x2E80, "order": order})
        order += 1
    # Prefer CJK references (training distribution is primarily CJK), keep insertion order.
    found.sort(key=lambda r: (0 if r["cjk"] else 1, r["order"]))
    return [r["mask"] for r in found[:max_refs]]


def _content_mask96(fb, ch: str) -> np.ndarray | None:
    """Render a base glyph tight-fitted into 128×128 exactly like training did."""
    if not fb or not getattr(fb, "available", False) or not fb.path or not fb.has_char(ch):
        return None
    try:
        font = _pil_font(fb.path, int(getattr(fb, "face_index", 0) or 0), 196)
        bb = font.getbbox(ch)
        if not bb or bb[2] <= bb[0] or bb[3] <= bb[1]:
            return None
        w, h = bb[2] - bb[0], bb[3] - bb[1]
        pad = 14
        canvas = Image.new("L", (w + pad * 2, h + pad * 2), 255)
        ImageDraw.Draw(canvas).text((pad - bb[0], pad - bb[1]), ch, font=font, fill=0)
        arr = np.asarray(canvas, dtype=np.uint8)
        ys, xs = np.where(arr < 245)
        if xs.size < 6:
            return None
        crop = 1.0 - arr[ys.min():ys.max() + 1, xs.min():xs.max() + 1].astype(np.float32) / 255.0
        return _fit_mask96(np.clip(crop, 0.0, 1.0))
    except Exception:
        return None


def _neural_threshold(project: dict) -> float:
    try:
        v = float(((project or {}).get("settings") or {}).get("style_threshold", _NEURAL_THRESHOLD))
    except Exception:
        v = _NEURAL_THRESHOLD
    return max(0.35, min(0.65, v))


def neural_style_glyph(project: dict, ch: str, fallback=None, refs: list[np.ndarray] | None = None):
    """Run the neural style-transfer U-Net and trace its output into contours."""
    threshold = _neural_threshold(project)
    if not ch:
        return None
    sess = _neural_model()
    if sess is None:
        return None
    fb = fallback or get_fallback((project.get("settings") or {}).get("fallback_font"))
    try:
        if refs is None:
            refs = collect_style_refs(project)
        if not refs:
            return None
        content = _content_mask96(fb, ch[0])
        if content is None:
            return None
        refs_use = refs
        if len(refs_use) > _NEURAL_REFS:
            start = sum(ord(c) for c in ch[:1]) % len(refs_use)
            refs_use = [refs_use[(start + k) % len(refs_use)] for k in range(_NEURAL_REFS)]
        x = np.stack([content] + [refs_use[k % len(refs_use)] for k in range(_NEURAL_REFS)], axis=0)[None].astype(np.float32)
        with _NEURAL_LOCK:
            pred = sess.run(None, {_NEURAL_STATE["name"]: x})[0][0, 0]
        pred = np.clip(pred.astype(np.float32), 0.0, 1.0)
        frac = float((pred >= threshold).mean())
        if frac < 0.012 or frac > 0.62:
            return None
        T = 256
        up = cv2.resize(pred, (T, T), interpolation=cv2.INTER_LINEAR)
        up = cv2.GaussianBlur(up, (0, 0), 0.85)
        mask = ((up >= threshold).astype(np.uint8)) * 255
        frac2 = float((mask > 0).mean())
        if frac2 < 0.012 or frac2 > 0.62:
            return None
        gray = 255 - mask
        try:
            contours = trace_tile(gray, pad=0.05)
        except Exception:
            contours = None
        return contours or None
    except Exception:
        return None


def _has_manual(project: dict, ch: str) -> bool:
    g = (project.get("glyphs") or {}).get(ch)
    if not g:
        return False
    return any(not v.get("auto") and v.get("source") != "system" for v in g.get("variants", []))


def _drop_auto_variants(project: dict, ch: str):
    g = (project.get("glyphs") or {}).get(ch)
    if g:
        g["variants"] = [v for v in g.get("variants", []) if not v.get("auto")]


def _has_generated_auto(project: dict, ch: str) -> bool:
    """True when ch already has an auto variant produced by IDS or local style."""
    g = (project.get("glyphs") or {}).get(ch)
    vs = g.get("variants", []) if g else []
    return any(v.get("auto") and v.get("source") in ("component", "hybrid", "style") for v in vs)


def style_complete(project: dict, chars: list[str], *, use_ids: bool = True, limit: int = 3000,
                   overrides: dict | None = None, fallback=None,
                   skip_existing: bool = False) -> dict:
    """Fill the requested characters using IDS synthesis first, then local style AI.

    Hand-written / photo / AI-manual variants are never overwritten.  When
    ``skip_existing`` is true, characters that already have a generated
    component/style variant are skipped without consuming the batch limit, so
    repeated calls progress through a whole charset.  Otherwise existing auto
    variants are refreshed.  Returns statistics for the API / UI.
    """
    from . import storage, synth  # local imports avoid cycles at module load

    fb = fallback or get_fallback((project.get("settings") or {}).get("fallback_font"))
    style_info = analyze_style(project)
    params = clean_params({**style_info["params"], **(overrides or {})})
    try:
        style_refs = collect_style_refs(project)
    except Exception:
        style_refs = []
    neural_ready = bool(style_refs) and _neural_model() is not None
    chars_all = [c for c in dict.fromkeys(chars) if isinstance(c, str) and len(c) == 1 and not c.isspace()]
    skipped_hand = 0
    skipped_auto = 0
    work: list[str] = []
    for ch in chars_all:
        if _has_manual(project, ch):
            skipped_hand += 1
        elif skip_existing and _has_generated_auto(project, ch):
            skipped_auto += 1
        else:
            work.append(ch)
    truncated = max(0, len(work) - limit)
    work = work[:limit]
    stats = {
        "requested": len(chars_all),
        "completed": 0,
        "completed_chars": [],
        "component": 0,
        "local_style": 0,
        "neural_style": 0,
        "heuristic_style": 0,
        "style_refs": len(style_refs),
        "neural_ready": neural_ready,
        "engine": "neural_style" if neural_ready else "local_style",
        "skipped_hand": skipped_hand,
        "skipped_auto": skipped_auto,
        "failed": [],
        "failed_count": 0,
        "truncated": truncated,
        "style": params,
        "style_ready": bool(style_info.get("ready")),
    }
    settings = project.get("settings") or {}
    synth_on = bool(settings.get("synth_enabled", True))
    for ch in work:
        done = False
        if use_ids and synth_on:
            res = synth.synthesize_variant(project, ch, allow_system=False, fallback=fb)
            if res and not res.get("error") and res.get("contours"):
                _drop_auto_variants(project, ch)
                v = storage.add_variant(project, ch, {
                    "source": res["source"], "contours": res["contours"], "auto": True,
                    "note": "IDS radical synthesis", "engine": "ids",
                })
                v["leaves"] = res.get("leaves", [])
                stats["component"] += 1
                stats["completed"] += 1
                stats["completed_chars"].append(ch)
                done = True
        if done:
            continue
        contours = None
        neural_used = False
        if neural_ready:
            contours = neural_style_glyph(project, ch, fb, refs=style_refs)
            neural_used = bool(contours)
        if not contours:
            contours = style_transfer_glyph(project, ch, fb, params, allow_neural=False)
        if contours:
            _drop_auto_variants(project, ch)
            storage.add_variant(project, ch, {
                "source": "style", "contours": contours, "auto": True,
                "note": "neural few-shot style transfer (AdaIN + cross-attention U-Net)" if neural_used else "local parametric style fallback",
                "engine": "neural_style" if neural_used else "local_style",
            })
            stats["local_style"] += 1
            stats["neural_style" if neural_used else "heuristic_style"] += 1
            stats["completed"] += 1
            stats["completed_chars"].append(ch)
        else:
            stats["failed"].append({"char": ch, "reason": "基础字体不含该字符且无法拆解" if not fb.has_char(ch) else "风格化描摹失败"})
    stats["failed_count"] = len(stats["failed"])
    stats["failed"] = stats["failed"][:40]
    return stats