"""Build a TrueType font (plus WOFF) from a project using fontTools."""
from __future__ import annotations

import json
import re
import time
from collections import Counter

from fontTools.feaLib.builder import addOpenTypeFeaturesFromString
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

from .charsets import get_charset, is_cjk
from .config import FONTS_DIR
from . import stylefill
from .fallback import get_fallback
from .storage import add_variant  # noqa: F401  (kept for API symmetry)
from .strokes import bounds, variant_contours
from .synth import synthesize_variant

FALLBACK_SOURCE = "fallback"


def _slug(s: str) -> str:
    s = re.sub(r"[^A-Za-z0-9]+", "-", s).strip("-")
    return s or "InkFont"


def _glyph_from_contours(contours, upm: int):
    import math as _math
    lo, hi = int(-2 * upm), int(3 * upm)
    pen = TTGlyphPen(None)
    any_path = False
    for contour in (contours or [])[:256]:
        if not isinstance(contour, (list, tuple)):
            continue
        pts = []
        for p in contour[:2000]:
            if not isinstance(p, (list, tuple)) or len(p) < 2:
                continue
            try:
                fx, fy = float(p[0]), float(p[1])
            except (TypeError, ValueError, OverflowError):
                continue
            if not (_math.isfinite(fx) and _math.isfinite(fy)):
                continue
            px = max(lo, min(hi, int(round(fx * upm))))
            py = max(lo, min(hi, int(round(fy * upm))))
            pts.append((px, py))
        # strip consecutive duplicates
        clean = []
        for p in pts:
            if not clean or p != clean[-1]:
                clean.append(p)
        if len(clean) > 1 and clean[0] == clean[-1]:
            clean.pop()
        if len(clean) < 3:
            continue
        pen.moveTo(clean[0])
        for p in clean[1:]:
            pen.lineTo(p)
        pen.closePath()
        any_path = True
    if not any_path:
        return TTGlyphPen(None).glyph()
    return pen.glyph()


def _advance_and_lsb(ch: str, contours, variant: dict, upm: int):
    import math as _math
    b = bounds(contours)
    xmin = b[0] if b and _math.isfinite(b[0]) else 0.0
    xmax = b[2] if b and _math.isfinite(b[2]) else 0.0
    xmin = max(-2.0, min(3.0, xmin))
    xmax = max(-2.0, min(3.0, xmax))
    if ch == " ":
        return 300, 0
    if is_cjk(ch):
        return upm, int(round(xmin * upm))
    if variant.get("advance") is not None:
        try:
            adv = int(round(float(variant["advance"]) * upm))
            adv = max(int(0.1 * upm), min(upm, adv))
        except Exception:
            adv = int(round((xmax + 0.08) * upm))
    else:
        adv = int(round((xmax + 0.08) * upm))
    adv = max(200, min(upm, adv))
    return adv, int(round(xmin * upm))


def _fea_for_variants(variant_map: dict[str, list[str]]) -> str:
    """Generate GSUB code.

    * rand : OpenType ``rand`` feature (AlternateSubst) -> random alternate.
    * calt : deterministic cycle for consecutive identical characters
             (v1 -> v2 -> v3 -> v1 ...) using chained contextual substitutions.
    """
    if not variant_map:
        return ""
    lines = ["feature rand {"]
    for base, alts in variant_map.items():
        lines.append(f"    sub {base} from [{' '.join(alts)}];")
    lines.append("} rand;")

    # NOTE: every calt rule gets its own *named* lookup on purpose.  If the
    # rules are left in one feature block fontTools merges them into a single
    # contextual lookup, in which backtrack glyphs are matched against the
    # original (unsubstituted) sequence -- so only the first rule would ever
    # fire and 3+ variants would collapse to base/a1 alternation.  Separate
    # lookups run one after another, giving base -> a1 -> a2 -> a3 ... and
    # never two identical neighbours.
    calt_lookups: list[str] = []
    for gi, (base, alts) in enumerate(variant_map.items()):
        seq = [base] + alts
        for j in range(len(alts)):
            prev = seq[j]
            nxt = alts[j]
            lname = f"calt_{gi}_{j}"
            lines.append(f"lookup {lname} {{")
            lines.append(f"    sub {prev} {base}' by {nxt};")
            lines.append(f"}} {lname};")
            calt_lookups.append(lname)
    lines.append("feature calt {")
    for lname in calt_lookups:
        lines.append(f"    lookup {lname};")
    lines.append("} calt;")
    return "\n".join(lines) + "\n"


def build_font(project: dict, *, charset: str = "gb2312", custom_chars: str | None = None,
               family: str | None = None, style: str | None = None,
               include_fallback: bool | None = None, allow_hybrid: bool = True,
               variants_max: int | None = None, style_fill: bool | None = None) -> dict:
    settings = project.get("settings", {}) or {}
    from .validation import clean_upm, clamp_int as _clamp_int, clean_custom_chars as _clean_chars
    upm = clean_upm(settings.get("upm"))
    family = (family or settings.get("family") or "InkFont").strip() or "InkFont"
    style = (style or settings.get("style") or "Regular").strip() or "Regular"
    fallback = get_fallback(settings.get("fallback_font"))
    if include_fallback is None:
        include_fallback = bool(settings.get("fallback_enabled", True))
    if style_fill is None:
        style_fill = bool(settings.get("style_fill_enabled", True))
    style_fill = bool(style_fill)
    style_params = None
    synth_enabled = bool(settings.get("synth_enabled", True))
    variants_max = _clamp_int(variants_max if variants_max is not None else settings.get("variants_per_char"), 1, 8, 3)

    if custom_chars:
        chars = list(dict.fromkeys(_clean_chars(custom_chars)))
    else:
        chars = list(get_charset(charset))

    glyph_order = [".notdef"]
    glyf = {".notdef": TTGlyphPen(None).glyph()}
    hmtx = {".notdef": (500, 0)}
    cmap: dict[int, str] = {}
    variant_map: dict[str, list[str]] = {}
    stats = Counter()
    missing: list[str] = []
    missing_reasons = Counter()

    for ch in chars:
        cp = ord(ch)
        if cp < 0x20 or cp == 0x7F:
            continue
        if cp in cmap:
            continue

        # 1) collect user variants (hand / photo / ai / stored synthesis)
        g = project.get("glyphs", {}).get(ch)
        variants = []
        if g:
            for v in g.get("variants", []):
                if v.get("source") == "system":
                    continue
                if not variant_contours(v):
                    continue
                variants.append(v)
        variants = variants[:variants_max]

        # 2) on-the-fly radical synthesis if nothing hand-made exists
        source_for_stats = None
        if not variants and synth_enabled:
            res = synthesize_variant(project, ch, allow_system=allow_hybrid and include_fallback, fallback=fallback)
            if res and not res.get("error") and res.get("contours"):
                variants = [{"source": res["source"], "contours": res["contours"], "auto": True}]

        # 3) built-in local AI style completion for chars that still have no glyph
        if (not variants and include_fallback and style_fill and fallback.available
                and fallback.has_char(ch)):
            try:
                if style_params is None:
                    style_params = stylefill.analyze_style(project).get("params") or dict(stylefill.DEFAULT_PARAMS)
                sc = stylefill.style_transfer_glyph(project, ch, fallback, style_params)
            except Exception:
                sc = None
            if sc:
                variants = [{"source": "style", "contours": sc, "auto": True,
                             "engine": "local_style", "advance": None, "transform": None}]

        # 4) raw whole-glyph fallback to the system font
        if not variants and include_fallback and fallback.available and fallback.has_char(ch):
            fc = fallback.raw_contours(ch)
            if fc:
                variants = [{"source": FALLBACK_SOURCE, "contours": fc, "auto": True,
                             "advance": None, "transform": None}]

        if not variants:
            stats["skipped"] += 1
            missing.append(ch)
            if ch == " ":
                missing_reasons["space"] += 1
            elif synth_enabled:
                missing_reasons["无拆解/缺部件/无回退字体"] += 1
            else:
                missing_reasons["无字形且未开回退"] += 1
            continue

        names = []
        counts_for_char = 0
        for i, v in enumerate(variants):
            contours = variant_contours(v)
            if not contours:
                continue
            base = f"uni{cp:04X}"
            name = base if not names else f"{base}.a{len(names)}"
            glyph = _glyph_from_contours(contours, upm)
            adv, lsb = _advance_and_lsb(ch, contours, v, upm)
            glyph_order.append(name)
            glyf[name] = glyph
            hmtx[name] = (adv, lsb)
            names.append(name)
            src = v.get("source", "hand")
            stats[src] += 1
            stats["variant_glyphs"] += 1
            counts_for_char += 1
            if source_for_stats is None:
                source_for_stats = src
        if not names:
            stats["skipped"] += 1
            missing.append(ch)
            missing_reasons["轮廓为空"] += 1
            continue
        cmap[cp] = names[0]
        stats["total"] += 1
        if len(names) > 1:
            variant_map[names[0]] = names[1:]
            stats["chars_with_variants"] += 1

    # Ensure ".space" semantics: if space absent but requested, add a blank space
    if 0x20 not in cmap and any(ch == " " for ch in chars):
        glyph_order.append("uni0020")
        glyf["uni0020"] = TTGlyphPen(None).glyph()
        hmtx["uni0020"] = (300, 0)
        cmap[0x20] = "uni0020"

    fbld = FontBuilder(upm, isTTF=True)
    fbld.setupGlyphOrder(glyph_order)
    fbld.setupCharacterMap(cmap)
    fbld.setupGlyf(glyf)
    fbld.setupHorizontalMetrics(hmtx)
    fbld.setupHorizontalHeader(ascent=int(round(upm * 0.88)), descent=-int(round(upm * 0.12)), lineGap=0)
    ps_family = _slug(family).replace("-", "")
    ps_style = _slug(style).replace("-", "")
    ps_name = f"{ps_family}-{ps_style}"[:63]
    fbld.setupNameTable({
        "familyName": family,
        "styleName": style,
        "uniqueFontIdentifier": f"{family} {style}; InkFont Studio",
        "fullName": f"{family} {style}",
        "psName": ps_name,
        "version": "Version 1.0",
        "copyright": "Generated with InkFont Studio",
        "licenseDescription": "Licensed under MITNC-1.1 (MIT + No Capture License). See LICENSE.",
        "licenseInfoURL": "https://github.com/the-shop/mitnc",
    })
    fbld.setupOS2(
        sTypoAscender=int(round(upm * 0.88)), sTypoDescender=-int(round(upm * 0.12)), sTypoLineGap=0,
        usWinAscent=int(round(upm * 0.88)), usWinDescent=int(round(upm * 0.12)),
        sxHeight=int(round(upm * 0.5)), sCapHeight=int(round(upm * 0.7)),
    )
    fbld.setupPost()
    font = fbld.font

    fea = _fea_for_variants(variant_map)
    fea_ok = False
    if fea:
        try:
            addOpenTypeFeaturesFromString(font, fea)
            fea_ok = True
        except Exception:
            # A malformed feature should never block exporting a usable TTF.
            fea_ok = False

    out_dir = FONTS_DIR / project["id"]
    out_dir.mkdir(parents=True, exist_ok=True)
    file_base = f"{_slug(family)}-{_slug(style)}"
    ttf_path = out_dir / f"{file_base}.ttf"
    woff_path = out_dir / f"{file_base}.woff"
    font.save(str(ttf_path))
    try:
        font.flavor = "woff"
        font.save(str(woff_path))
        font.flavor = None
    except Exception:
        woff_path = None

    result = {
        "ok": True,
        "family": family,
        "style": style,
        "charset": charset,
        "requested": len(chars),
        "total": stats["total"],
        "variant_glyphs": stats["variant_glyphs"],
        "chars_with_variants": stats["chars_with_variants"],
        "by_source": {
            "hand": stats["hand"],
            "photo": stats["photo"],
            "ai": stats["ai"],
            "style": stats["style"],
            "component": stats["component"],
            "hybrid": stats["hybrid"],
            "fallback": stats["fallback"],
        },
        "skipped": stats["skipped"],
        "missing_count": len(missing),
        "missing_preview": missing[:60],
        "missing_reasons": dict(missing_reasons),
        "features": {"rand": fea_ok, "calt": fea_ok},
        "style_fill": style_fill,
        "file": ttf_path.name,
        "woff": woff_path.name if woff_path else None,
        "url": f"/api/fonts/{project['id']}/{ttf_path.name}",
        "woff_url": f"/api/fonts/{project['id']}/{woff_path.name}" if woff_path else None,
        "size": ttf_path.stat().st_size,
        "built_at": time.time(),
    }
    (out_dir / f"{file_base}.report.json").write_text(
        json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    return result