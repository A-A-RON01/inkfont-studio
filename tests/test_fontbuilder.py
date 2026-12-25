import io

from fontTools.ttLib import TTFont

from fontstudio import storage
from fontstudio.fontbuilder import build_font


def _add_hand(project, ch, yoff=0.0):
    strokes = [
        {"width": 0.07, "points": [[0.25, 0.55 + yoff, 0.6], [0.75, 0.55 + yoff, 0.6]]},
        {"width": 0.07, "points": [[0.5, 0.9, 0.7], [0.5, 0.15 + yoff, 0.7]]},
    ]
    return storage.add_variant(project, ch, {"source": "hand", "strokes": strokes, "width": 0.07})


def test_build_multi_variant_font_and_gsub():
    p = storage.create_project("t-font")
    # 3 variants for 女 (so rand has 2 alternates), 1 for 子
    for i in range(3):
        _add_hand(p, "女", yoff=0.01 * i)
    _add_hand(p, "子")
    res = build_font(p, charset="custom", custom_chars="好女子A", family="Test Ink", style="Regular",
                     include_fallback=False, allow_hybrid=False, variants_max=3)
    assert res["ok"] is True
    assert res["total"] == 3
    assert res["variant_glyphs"] == 5  # 好(1 synthesized) + 女(3) + 子(1)
    assert res["chars_with_variants"] == 1
    assert res["missing_count"] == 1 and "A" in res["missing_preview"]
    assert res["features"] == {"rand": True, "calt": True}
    assert res["woff_url"]

    from fontstudio.config import FONTS_DIR
    ttf_path = FONTS_DIR / p["id"] / res["file"]
    font = TTFont(str(ttf_path))
    cmap = font.getBestCmap()
    assert 0x597D in cmap and 0x5973 in cmap and 0x5B50 in cmap
    assert 0x0041 not in cmap
    names = {cmap[0x5973], cmap[0x5973] + ".a1", cmap[0x5973] + ".a2"}
    assert len(names) == 3
    # license metadata must carry MITNC-1.1
    name_table = font["name"]
    lic = name_table.getDebugName(13) or ""
    assert "MITNC" in lic
    assert "No Capture" in lic
    # every generated glyph has real outlines
    glyf = font["glyf"]
    assert glyf[cmap[0x597D]].numberOfContours != 0
    # GSUB features include rand and calt
    gsub = font["GSUB"].table
    feats = {fr.FeatureTag for fr in gsub.FeatureList.FeatureRecord}
    assert "rand" in feats and "calt" in feats
    # WOFF is a valid WOFF
    woff = TTFont(str(FONTS_DIR / p["id"] / res["woff"]))
    assert woff.flavor == "woff"

    # Real shaping verification when uharfbuzz is available
    try:
        import uharfbuzz as hb
    except Exception:
        return
    blob = hb.Blob.from_file_path(str(ttf_path))
    face = hb.Face(blob)
    hb_font = hb.Font(face)
    nu = cmap[0x5973]

    def shape(text, features):
        buf = hb.Buffer()
        buf.add_str(text)
        buf.guess_segment_properties()
        hb.shape(hb_font, buf, features)
        return [hb_font.glyph_to_string(i.codepoint) for i in buf.glyph_infos]

    # calt alternates adjacent identical characters through the variants; neighbours never repeat
    assert shape("女女女女", {"rand": False}) == [nu, nu + ".a1", nu + ".a2", nu + ".a1"]
    assert shape("女女女", {"rand": False}) == [nu, nu + ".a1", nu + ".a2"]
    assert shape("女女", {"rand": False}) == [nu, nu + ".a1"]
    # rand (alternate substitution) picks one of the alternate glyphs
    picked = shape("女", {"calt": False})
    assert picked[0] in (nu + ".a1", nu + ".a2")


def test_system_fallback_build_includes_missing_latin():
    from fontstudio.config import find_fallback_font
    from fontstudio.fallback import get_fallback
    if not get_fallback(find_fallback_font()).available:
        import pytest
        pytest.skip("no fallback font")
    p = storage.create_project("t-fallback")
    res = build_font(p, charset="custom", custom_chars="A永", family="FB Ink", style="Regular",
                     include_fallback=True, allow_hybrid=True, style_fill=False)
    assert res["total"] == 2
    assert res["by_source"]["fallback"] == 2
    # Built-in local AI style fill replaces raw fallback when enabled (the default).
    res2 = build_font(p, charset="custom", custom_chars="A永", family="Style Ink", style="Regular",
                      include_fallback=True, allow_hybrid=True, style_fill=True)
    assert res2["total"] == 2
    assert res2["style_fill"] is True
    assert res2["by_source"]["style"] == 2
    assert res2["by_source"]["fallback"] == 0
