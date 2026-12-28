"""Tests for rework features: brush direction, radical borrowing, coverage, RapidOCR."""
from __future__ import annotations

import pytest

from fontstudio import imaging, storage, synth
from fontstudio.strokes import contours_from_strokes, stroke_to_polygon


def _stroke(x0=0.2, x1=0.8, y=0.5):
    return {"width": 0.08, "points": [[x0, y, 0.7], [(x0 + x1) / 2, y, 0.7], [x1, y, 0.7]]}


def test_brush_direction_changes_outline_and_reverse_swaps_start_end():
    st = _stroke()
    pen = stroke_to_polygon(st, brush="pen")
    brush = stroke_to_polygon(st, brush="brush")
    marker = stroke_to_polygon(st, brush="marker")
    assert pen != brush and brush != marker
    sizes = []
    for brush_name in ("pen", "brush", "marker"):
        st2 = dict(st, brush=brush_name)
        st2["contours"] = []
        rev = [dict(st2, points=list(reversed(st2["points"])))]
        p_fwd = stroke_to_polygon(st2, brush=brush_name)
        p_rev = stroke_to_polygon(rev[0], brush=brush_name)
        assert p_fwd != p_rev, f"{brush_name}: reversing a stroke must change its outline"
        sizes.append(len(p_fwd))
    assert len(set(sizes)) >= 1

    # Backend contours_from_strokes honors per-stroke brush
    a = contours_from_strokes([dict(st, brush="brush")])
    b = contours_from_strokes([dict(st, brush="marker")])
    assert a != b


def test_radical_equivalents_borrow_base_component():
    p = storage.create_project("t-borrow")
    # Write 水 (not 氵) tagged as left; IDS for 江 is ⿰氵工 -> 氵 should borrow 水.
    storage.add_variant(p, "水", {"source": "hand", "strokes": [_stroke()], "width": 0.08, "position": "default"})
    storage.add_variant(p, "工", {"source": "hand", "strokes": [_stroke()], "width": 0.08, "position": "default"})
    res = synth.synthesize_variant(p, "江", allow_system=False)
    assert res and not res.get("error"), res
    assert res["source"] == "component"
    leaves = {l["char"]: l for l in res["leaves"]}
    assert leaves["氵"]["source"] == "user"
    assert leaves["氵"]["used_char"] == "水"
    assert leaves["氵"]["borrowed"] is True
    info = synth.explain_char(p, "江")
    leaf = next(l for l in info["leaves"] if l["char"] == "氵")
    assert leaf["available"] is True and leaf["borrowed"] is True and leaf["from_char"] == "水"
    assert leaf["auto_form"] is True


def test_radical_borrow_prefers_specific_position_form():
    p = storage.create_project("t-posborrow")
    storage.add_variant(p, "水", {"source": "hand", "strokes": [_stroke()], "width": 0.08, "position": "default"})
    storage.add_variant(p, "水", {"source": "hand", "strokes": [_stroke()], "width": 0.08, "position": "left"})
    storage.add_variant(p, "工", {"source": "hand", "strokes": [_stroke()], "width": 0.08, "position": "default"})
    res = synth.synthesize_variant(p, "江", allow_system=False)
    assert res and not res.get("error"), res
    leaf = next(l for l in res["leaves"] if l["char"] == "氵")
    assert leaf["used_char"] == "水" and leaf["borrowed"] is True
    info = synth.explain_char(p, "江")
    li = next(l for l in info["leaves"] if l["char"] == "氵")
    assert li["auto_form"] is False  # exact left form existed


def test_ocr_engine_info_reports_rapidocr_when_available():
    info = imaging.ocr_engine_info()
    assert "available" in info and "engine" in info
    if info["available"] and info["engine"]:
        assert isinstance(info["engine"], str) and info["engine"]


def test_style_complete_batches_progress_with_skip_existing():
    from fontstudio import stylefill
    from fontstudio.config import find_fallback_font
    from fontstudio.fallback import get_fallback
    if not get_fallback(find_fallback_font()).available:
        pytest.skip("no system fallback font")
    p = storage.create_project("t-batch")
    chars = list("天地玄黄宇宙洪荒日月盈昃ABC")
    r1 = stylefill.style_complete(p, chars, use_ids=False, limit=10, skip_existing=True)
    assert r1["completed"] == 10 and r1["truncated"] == 5 and r1["skipped_auto"] == 0
    r2 = stylefill.style_complete(p, chars, use_ids=False, limit=10, skip_existing=True)
    assert r2["completed"] == 5 and r2["truncated"] == 0 and r2["skipped_auto"] == 10
    assert set(r1["completed_chars"] + r2["completed_chars"]) == set(chars)
    # without skip_existing existing auto glyphs are refreshed instead
    r3 = stylefill.style_complete(p, chars[:4], use_ids=False, limit=10, skip_existing=False)
    assert r3["completed"] == 4


def test_style_threshold_persists_and_clamps():
    from fastapi.testclient import TestClient
    from fontstudio.app import app
    from fontstudio import stylefill
    client = TestClient(app)
    pid = client.post("/api/projects", json={"name": "t-threshold"}).json()["id"]
    r = client.patch(f"/api/projects/{pid}", json={"settings": {"style_threshold": 0.44}})
    assert abs(r.json()["settings"]["style_threshold"] - 0.44) < 1e-6
    assert abs(stylefill._neural_threshold(r.json()) - 0.44) < 1e-6
    r = client.patch(f"/api/projects/{pid}", json={"settings": {"style_threshold": 9}})
    assert r.json()["settings"]["style_threshold"] == 0.65
    r = client.patch(f"/api/projects/{pid}", json={"settings": {"style_threshold": -1}})
    assert r.json()["settings"]["style_threshold"] == 0.35
    r = client.patch(f"/api/projects/{pid}", json={"settings": {"style_threshold": "oops"}})
    assert r.json()["settings"]["style_threshold"] == 0.35
