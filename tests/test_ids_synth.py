import pytest

from fontstudio import storage, synth
from fontstudio.config import find_fallback_font
from fontstudio.fallback import get_fallback
from fontstudio.ids_data import DB


def _variant(project, ch, pos="default", width=0.07):
    strokes = [{"width": width, "points": [[0.2, 0.5, 0.5], [0.8, 0.5, 0.5]]},
               {"width": width, "points": [[0.5, 0.9, 0.5], [0.5, 0.1, 0.5]]}]
    return storage.add_variant(project, ch, {"source": "hand", "strokes": strokes, "width": width, "position": pos})


def test_ids_info_and_parse():
    info = DB.info("好")
    assert info["has_ids"] is True
    assert "⿰女子" in info["raw"]
    assert DB.info("A")["has_ids"] is False


def test_synthesize_requires_components_and_reports_missing():
    p = storage.create_project("t-missing")
    _variant(p, "女")
    res = synth.synthesize_variant(p, "好", allow_system=False)
    assert res and "error" in res
    assert res["missing"]["char"] == "子" and res["missing"]["position"] == "right"
    stats = synth.synthesize_into_project(p, ["好", "明"])
    assert stats["synthesized"] == 0 and stats["failed"] == 2
    missing = {(m["char"], m["position"]) for m in stats["missing_components"]}
    assert ("子", "right") in missing
    # synthesis stops at the first missing component of a character
    assert ("日", "left") in missing


def test_synthesize_component_only_and_position_specific_selection():
    p = storage.create_project("t-pos")
    _variant(p, "女")
    _variant(p, "子")
    v_mu_default = _variant(p, "木", "default")
    v_mu_left = _variant(p, "木", "left")
    res = synth.synthesize_into_project(p, ["好", "林"])
    assert res["synthesized"] == 2 and res["failed"] == 0
    assert p["glyphs"]["好"]["variants"][0]["source"] == "component"
    lin = p["glyphs"]["林"]["variants"][0]
    assert [(l["char"], l["position"], l["variant"]) for l in lin["leaves"]] == [
        ("木", "left", v_mu_left["id"]),
        ("木", "right", v_mu_default["id"]),
    ]


def test_synthesis_does_not_overwrite_hand_glyph_and_refreshes_auto():
    p = storage.create_project("t-refresh")
    _variant(p, "女")
    _variant(p, "子")
    hand = storage.add_variant(p, "好", {"source": "hand", "strokes": [{"width": 0.07, "points": [[0.3, 0.3, 0.5], [0.7, 0.7, 0.5]]}], "width": 0.07})
    res = synth.synthesize_into_project(p, ["好"])
    assert res["skipped_hand"] == 1
    assert [v["id"] for v in p["glyphs"]["好"]["variants"]] == [hand["id"]]
    # auto synthesis twice keeps exactly one auto variant
    _variant(p, "日")
    _variant(p, "月")
    synth.synthesize_into_project(p, ["明"])
    _variant(p, "日", "left")
    r2 = synth.synthesize_into_project(p, ["明"])
    assert r2["synthesized"] == 1
    autos = [v for v in p["glyphs"]["明"]["variants"] if v["auto"]]
    assert len(autos) == 1
    assert p["glyphs"]["明"]["variants"][0]["id"] == "v1"


def test_hybrid_uses_system_fallback_for_missing_component():
    if not get_fallback(find_fallback_font()).available:
        pytest.skip("no system CJK fallback font on this machine")
    p = storage.create_project("t-hybrid")
    _variant(p, "女")
    res = synth.synthesize_variant(p, "好", allow_system=True)
    assert res and not res.get("error")
    assert res["source"] == "hybrid"
    leaves = {(l["char"], l["source"]) for l in res["leaves"]}
    assert ("女", "user") in leaves and ("子", "system") in leaves


def test_explain_char():
    p = storage.create_project("t-explain")
    _variant(p, "女")
    info = synth.explain_char(p, "好")
    assert info["has_ids"] is True
    leaves = {l["char"]: l for l in info["leaves"]}
    assert leaves["女"]["available"] is True and leaves["女"]["position"] == "left"
    assert leaves["子"]["available"] is False and leaves["子"]["position"] == "right"
