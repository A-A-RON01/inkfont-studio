import io

from fastapi.testclient import TestClient
from PIL import Image, ImageDraw
from fontTools.ttLib import TTFont

from fontstudio.app import app

client = TestClient(app)


def _strokes():
    return [
        {"width": 0.07, "points": [[0.25, 0.55, 0.5], [0.75, 0.55, 0.5]]},
        {"width": 0.07, "points": [[0.5, 0.9, 0.6], [0.5, 0.1, 0.6]]},
    ]


def _new_project(name):
    r = client.post("/api/projects", json={"name": name})
    assert r.status_code == 200
    return r.json()["id"]


def _png(img, fmt="PNG"):
    buf = io.BytesIO()
    img.save(buf, format=fmt)
    return buf.getvalue()


def test_meta_endpoints():
    assert client.get("/api/health").json()["ok"] is True
    info = client.get("/api/info").json()
    assert info["ids"]["is_full"] is False and info["ids"]["entries"] >= 70  # tests force sample table
    names = {c["id"] for c in info["charsets"]}
    assert {"gb2312", "gbk", "cjk", "latin", "cjk_punct", "kana", "all"} <= names
    assert client.get("/api/idinfo/好").json()["has_ids"] is True


def test_full_workflow_project_glyph_synth_tune_build_download():
    pid = _new_project("API 流程")
    assert client.get("/api/projects").json()["projects"]
    # save hand variants
    r = client.post(f"/api/projects/{pid}/glyphs/女", json={"strokes": _strokes()})
    assert r.status_code == 200
    vid = r.json()["variant"]["id"]
    assert client.post(f"/api/projects/{pid}/glyphs/子", json={"strokes": _strokes()}).status_code == 200
    r = client.post(f"/api/projects/{pid}/glyphs/女", json={"strokes": _strokes()})
    assert r.status_code == 200
    # bad glyph payload rejected
    assert client.post(f"/api/projects/{pid}/glyphs/女", json={"strokes": []}).status_code == 400

    # explain before synthesis: 女,子 available
    ex = client.get(f"/api/projects/{pid}/explain/好").json()
    assert ex["has_ids"] and all(l["available"] for l in ex["leaves"])
    comps = client.get(f"/api/projects/{pid}/components").json()["components"]
    assert any(c["char"] == "女" for c in comps)

    # synthesize
    st = client.post(f"/api/projects/{pid}/synthesize", json={"chars": "好明"}).json()
    assert st["synthesized"] == 1 and st["failed"] == 1
    glyphs = {g["char"]: g for g in client.get(f"/api/projects/{pid}/glyphs").json()["glyphs"]}
    assert glyphs["好"]["primary"] == "component" and glyphs["好"]["variants"][0]["auto"] is True

    # tune: transform + position + note via PUT
    r = client.put(f"/api/projects/{pid}/glyphs/女/variants/{vid}", json={
        "transform": {"sx": 1.2, "sy": 0.9, "dx": 0.05, "dy": -0.02, "rot": 5},
        "note": "微调", "position": "left"})
    assert r.status_code == 200
    v = r.json()["variant"]
    assert abs(v["transform"]["sx"] - 1.2) < 1e-6 and v["position"] == "left" and v["note"] == "微调"
    # stroke direction reverse
    before = [p[:2] for p in v["strokes"][0]["points"]]
    r = client.post(f"/api/projects/{pid}/glyphs/女/variants/{vid}/reverse", json={"stroke": 0})
    assert r.status_code == 200
    after = [p[:2] for p in r.json()["variant"]["strokes"][0]["points"]]
    assert after == list(reversed(before))

    # build + download
    r = client.post(f"/api/projects/{pid}/build", json={
        "charset": "custom", "custom_chars": "好女子A", "family": "API Ink", "style": "Regular",
        "include_fallback": False, "allow_hybrid": False})
    assert r.status_code == 200
    res = r.json()
    assert res["ok"] and res["total"] == 3 and res["features"]["rand"] and res["features"]["calt"]
    assert res["missing_count"] == 1
    f = client.get(res["url"])
    assert f.status_code == 200 and f.headers["content-type"].startswith("font/ttf")
    font = TTFont(io.BytesIO(f.content))
    assert 0x597D in font.getBestCmap()
    assert client.get(res["woff_url"]).status_code == 200
    assert client.get(f"/api/fonts/{pid}/../x.ttf").status_code in (400, 404)

    # delete variant and project
    assert client.delete(f"/api/projects/{pid}/glyphs/女/variants/{vid}").status_code == 200
    assert client.delete(f"/api/projects/{pid}").status_code == 200
    assert client.get(f"/api/projects/{pid}").status_code == 404


def test_photo_segment_grid_import_and_auto():
    pid = _new_project("API 照片")
    # 2x2 grid sheet with a solid square in every cell
    img = Image.new("RGB", (800, 400), "white")
    d = ImageDraw.Draw(img)
    for r in range(2):
        for c in range(2):
            x0, y0 = c * 400, r * 200
            d.rectangle([x0 + 110, y0 + 40, x0 + 290, y0 + 160], fill="black")
    files = {"file": ("sheet.png", _png(img), "image/png")}
    data = {"rows": "2", "cols": "2", "template": "永和九岁", "use_ocr": "false"}
    r = client.post(f"/api/projects/{pid}/photo/segment", files=files, data=data)
    assert r.status_code == 200, r.text
    seg = r.json()
    assert len(seg["tiles"]) == 4
    assert "".join(t["char"] for t in seg["tiles"]) == "永和九岁"
    assert all(t["char"] for t in seg["tiles"]) and seg["image_id"]

    # import only first two tiles
    tiles = [dict(t, position=("left" if i == 0 else "default")) for i, t in enumerate(seg["tiles"][:2])]
    r = client.post(f"/api/projects/{pid}/photo/import", json={
        "image_id": seg["image_id"], "tiles": tiles, "position": "default"})
    assert r.status_code == 200
    res = r.json()
    assert len(res["added"]) == 2 and not res["failed"]
    assert [a["char"] for a in res["added"]] == ["永", "和"]
    assert res["summary"]["by_source"]["photo"] == 2
    glyphs = client.get(f"/api/projects/{pid}/glyphs").json()["glyphs"]
    assert [g["variants"][0]["position"] for g in glyphs if g["char"] == "永"] == ["left"]

    # one invalid tile is reported, valid ones still imported
    r = client.post(f"/api/projects/{pid}/photo/import", json={
        "image_id": seg["image_id"], "tiles": [{"index": 2, "bbox": seg["tiles"][2]["bbox"], "char": "AB"}]})
    assert r.status_code == 200 and len(r.json()["failed"]) == 1 and not r.json()["added"]

    # missing image -> 404
    assert client.post(f"/api/projects/{pid}/photo/import", json={"image_id": "nope", "tiles": []}).status_code == 404

    # auto segmentation with two separated shapes (template optional); checks JSON-safe bbox ints
    auto_img = Image.new("RGB", (640, 240), "white")
    da = ImageDraw.Draw(auto_img)
    da.rectangle([60, 40, 200, 190], fill="black")
    da.rectangle([400, 50, 560, 200], fill="black")
    r = client.post(f"/api/projects/{pid}/photo/segment",
                    files={"file": ("auto.png", _png(auto_img), "image/png")},
                    data={"rows": "0", "cols": "0", "template": "", "use_ocr": "false"})
    assert r.status_code == 200, r.text
    seg2 = r.json()
    assert seg2["segmentation"] == "auto"
    assert len(seg2["tiles"]) == 2
    assert all(isinstance(x, int) for t in seg2["tiles"] for x in t["bbox"])


def test_ai_complete_local_engine_without_config():
    import pytest
    pid = _new_project("API AI")
    status = client.get("/api/ai/status").json()
    assert "local_available" in status
    if not status["local_available"]:
        pytest.skip("no system fallback font for local style engine")
    assert status["enabled"] is True and status["external_enabled"] is False
    r = client.post(f"/api/projects/{pid}/ai/complete", json={"chars": "永"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ok"] is True and body["engine"] == "local_style"
    assert body["completed"] == ["永"]
    assert body["local_style_count"] == 1
    assert client.post(f"/api/projects/{pid}/ai/complete", json={"chars": ""}).status_code == 400
    # brush style is accepted and persisted
    r2 = client.post(f"/api/projects/{pid}/glyphs/好", json={
        "strokes": [{"width": 0.07, "points": [[0.2, 0.5, 0.5], [0.8, 0.5, 0.5]]}],
        "brush_style": "brush",
    })
    assert r2.status_code == 200, r2.text
    assert r2.json()["variant"]["brush"] == "brush"
