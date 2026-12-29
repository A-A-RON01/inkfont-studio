"""Security, input validation, concurrency and backup/restore regression tests."""
from __future__ import annotations

import io
import json
import math
import struct
import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from fontTools.ttLib import TTFont

from fontstudio import storage
from fontstudio.app import app
from fontstudio.config import FONTS_DIR, PROJECTS_DIR
from fontstudio import imaging


@pytest.fixture()
def client():
    with TestClient(app, headers={"Origin": "http://127.0.0.1:8000"}) as c:
        yield c


def _png_bytes(w=240, h=160):
    import numpy as np
    import cv2
    img = np.full((h, w, 3), 255, dtype=np.uint8)
    cv2.putText(img, "永", (40, 120), cv2.FONT_HERSHEY_SIMPLEX, 3, (20, 20, 20), 4)
    ok, buf = cv2.imencode(".png", img)
    assert ok
    return buf.tobytes()


def _fake_bomb_png(w, h):
    sig = b"\x89PNG\r\n\x1a\n"
    ihdr_len = struct.pack(">I", 13)
    ihdr_type = b"IHDR"
    ihdr_data = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    return sig + ihdr_len + ihdr_type + ihdr_data + b"\x00" * 16


def test_cors_and_origin_protection(client):
    r = client.get("/api/projects", headers={"Origin": "https://evil.example"})
    assert r.status_code == 403
    r = client.post("/api/projects", json={"name": "hack"}, headers={"Origin": "https://evil.example"})
    assert r.status_code == 403
    assert r.headers.get("cache-control") == "no-store"
    r = client.get("/api/projects", headers={"Origin": "null"})
    assert r.status_code == 403
    for good in ("http://127.0.0.1:51234", "http://localhost:5173", "capacitor://localhost"):
        r = client.get("/api/projects", headers={"Origin": good})
        assert r.status_code == 200
        assert r.headers.get("access-control-allow-origin") != "*"
    # Preflight from an untrusted origin must not be granted CORS permission.
    r = client.options("/api/projects", headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "POST"})
    assert r.headers.get("access-control-allow-origin") in (None, "")


def test_dns_rebinding_host_protection(client):
    app.state.enforce_loopback_host = True
    try:
        r = client.get("/api/projects", headers={"Host": "evil-rebind.example.com"})
        assert r.status_code == 403
        r = client.get("/api/projects", headers={"Host": "127.0.0.1:43210"})
        assert r.status_code == 200
    finally:
        app.state.enforce_loopback_host = False


def test_optional_bearer_token(client, monkeypatch):
    monkeypatch.setenv("INKFONT_API_TOKEN", "s3cret-token-value")
    assert client.get("/api/health").status_code == 200
    assert client.get("/api/projects").status_code == 401
    assert client.get("/api/projects", headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert client.get("/api/projects", headers={"Authorization": "Bearer s3cret-token-value"}).status_code == 200
    assert client.get("/api/projects", headers={"X-InkFont-Token": "s3cret-token-value"}).status_code == 200


def test_request_body_size_limit(client, monkeypatch):
    monkeypatch.setenv("INKFONT_MAX_BODY_MB", "8")
    r = client.post("/api/projects", data=b"x" * (9 * 1024 * 1024), headers={"Content-Type": "application/json"})
    assert r.status_code == 413


def test_grid_segmentation_limits_and_photo_safety(client):
    p = client.post("/api/projects", json={"name": "照片安全测试"}).json()
    pid = p["id"]
    try:
        png = _png_bytes(300, 200)
        for rows, cols in ((0, 5), (5, 0), (-2, 5), (50000, 50000), (201, 2), (300, 40)):
            r = client.post(f"/api/projects/{pid}/photo/segment", files={"file": ("t.png", png, "image/png")},
                            data={"rows": str(rows), "cols": str(cols)})
            assert r.status_code == 400, f"expected 400 for {rows}x{cols}, got {r.status_code}"

        # Oversized pixel header rejected BEFORE decoding pixels.
        t0 = time.time()
        bomb = _fake_bomb_png(100000, 100000)
        r = client.post(f"/api/projects/{pid}/photo/segment", files={"file": ("bomb.png", bomb, "image/png")},
                        data={"rows": "2", "cols": "2"})
        assert r.status_code == 400
        assert time.time() - t0 < 2.0

        # Valid grid segmentation works and returns consistent image_id/dims.
        r = client.post(f"/api/projects/{pid}/photo/segment", files={"file": ("ok.png", png, "image/png")},
                        data={"rows": "4", "cols": "5"})
        assert r.status_code == 200
        seg = r.json()
        assert len(seg["tiles"]) == 20

        # Malformed tiles never cause 500.
        bad_tiles = [
            "not-a-dict", None, 123,
            {"char": 123, "bbox": [0, 0, 50, 50]},
            {"char": "AB", "bbox": [0, 0, 50, 50]},
            {"char": "永", "bbox": ["NaN", 0, 50, 50]},
            {"char": "永", "bbox": [5000, 5000, 100, 100]},
            {"char": "永", "bbox": [-500, -500, -100, -100]},
        ]
        r = client.post(f"/api/projects/{pid}/photo/import", json={"image_id": seg["image_id"], "tiles": bad_tiles})
        assert r.status_code == 200
        assert r.json()["added"] == []
        assert len(r.json()["failed"]) == len(bad_tiles)
        assert client.post(f"/api/projects/{pid}/photo/import", json={"tiles": "oops"}).status_code == 400

        # Legit crop import works end-to-end.
        good_box = [30, 10, 150, 180]
        r = client.post(f"/api/projects/{pid}/photo/import", json={"image_id": seg["image_id"], "tiles": [{"char": "永", "bbox": good_box}]})
        assert r.status_code == 200

        # Old uploads bounded per project.
        udir = PROJECTS_DIR / pid / "uploads"
        for i in range(imaging.MAX_UPLOADS_PER_PROJECT + 5):
            imaging.save_upload(udir.parent, png)
        files = list((PROJECTS_DIR / pid / "uploads").glob("img_*.bin"))
        assert len(files) <= imaging.MAX_UPLOADS_PER_PROJECT
    finally:
        client.delete(f"/api/projects/{pid}")


def test_input_sanitization_on_glyphs_and_settings(client):
    p = client.post("/api/projects", json={"name": "输入清洗"}).json()
    pid = p["id"]
    try:
        # Extreme & non-numeric settings: out-of-range numbers clamp, garbage strings preserve current.
        r = client.patch(f"/api/projects/{pid}", json={"settings": {"upm": 999999, "variants_per_char": 999, "family": "A\nB" + "z" * 200}})
        s = r.json()["settings"]
        assert s["upm"] == 4096 and s["variants_per_char"] == 8 and len(s["family"]) <= 64
        r = client.patch(f"/api/projects/{pid}", json={"settings": {"upm": 1200, "style_threshold": 0.41}})
        assert r.json()["settings"]["upm"] == 1200
        r = client.patch(f"/api/projects/{pid}", json={"settings": {"upm": "oops", "style_threshold": "oops"}})
        assert r.json()["settings"]["upm"] == 1200 and abs(r.json()["settings"]["style_threshold"] - 0.41) < 1e-6

        # Raw NaN / Infinity JSON literals must never reach stored contours.
        raw_json = (
            '{"contours":[[[-100,99999],[0,0],[0.5,0.6]],[[NaN,0.1],[0.3,0.4],[Infinity,1]]],'
            '"width":"abc","advance":"NaN","transform":{"sx":"bad","dx":99999},"source":"photo"}'
        )
        r = client.post(f"/api/projects/{pid}/glyphs/永", content=raw_json.encode("utf-8"),
                        headers={"Content-Type": "application/json"})
        assert r.status_code == 200, r.text
        v = r.json()["variant"]
        assert len(v["contours"]) >= 1
        for c in v["contours"]:
            for x, y in c:
                assert math.isfinite(x) and math.isfinite(y) and -3 <= x <= 4 and -3 <= y <= 4
        assert v["width"] > 0 and (v["advance"] is None or math.isfinite(v["advance"]))

        # Invalid char paths rejected cleanly.
        assert client.post(f"/api/projects/{pid}/glyphs/%0A", json={"contours": [[[0, 0], [1, 0], [1, 1]]]}).status_code == 400
        assert client.post(f"/api/projects/{pid}/glyphs/%00", json={"contours": [[[0, 0], [1, 0], [1, 1]]]}).status_code in (400, 404, 422)

        # Variant PUT with bad advance / contours handled safely.
        vid = v["id"]
        r = client.put(f"/api/projects/{pid}/glyphs/永/variants/{vid}", json={"advance": {"bad": 1}, "transform": {"sx": "Infinity"}})
        assert r.status_code == 200
        assert r.json()["variant"]["advance"] is None
    finally:
        client.delete(f"/api/projects/{pid}")


def test_concurrent_variant_saves_are_atomic():
    p = storage.create_project("并发测试")
    pid = p["id"]
    try:
        def worker(tid):
            for k in range(8):
                def _add(proj, tid=tid, k=k):
                    storage.add_variant(proj, "永", {"source": "hand", "strokes": [{"points": [[0.1, 0.1], [0.8, 0.8]], "width": 0.07}], "width": 0.07})
                storage.mutate_project(pid, _add)
        with ThreadPoolExecutor(max_workers=16) as ex:
            list(ex.map(worker, range(16)))
        loaded = storage.load_project(pid)
        assert len(loaded["glyphs"]["永"]["variants"]) == 16 * 8
        # No leftover temp files from concurrent writes.
        leftovers = list((PROJECTS_DIR / pid).glob("*.tmp"))
        assert leftovers == []
        # Corrupted primary json falls back to .bak.
        (PROJECTS_DIR / pid / "project.json").write_text("{broken json", encoding="utf-8")
        recovered = storage.load_project(pid)
        assert recovered["id"] == pid
    finally:
        storage.delete_project(pid)


def test_delete_project_cleans_generated_fonts(client):
    p = client.post("/api/projects", json={"name": "级联删除"}).json()
    pid = p["id"]
    fdir = FONTS_DIR / pid
    fdir.mkdir(parents=True, exist_ok=True)
    (fdir / "InkFont-Regular.ttf").write_bytes(b"dummy-font")
    assert fdir.exists()
    r = client.delete(f"/api/projects/{pid}")
    assert r.status_code == 200
    assert not (PROJECTS_DIR / pid).exists()
    assert not fdir.exists()


def test_export_import_backup_roundtrip_and_cleaning(client):
    p = client.post("/api/projects", json={"name": "备份原项目"}).json()
    pid = p["id"]
    p2 = client.post("/api/projects", json={"name": "不可被覆盖的受害者"}).json()
    pid2 = p2["id"]
    try:
        client.patch(f"/api/projects/{pid}", json={"settings": {"upm": 1500, "family": "MyHand"}})
        client.post(f"/api/projects/{pid}/glyphs/永", json={"strokes": [{"points": [[0.2, 0.2, 0.7], [0.8, 0.8, 0.4]], "width": 0.08}]})
        exp = client.get(f"/api/projects/{pid}/export")
        assert exp.status_code == 200
        payload = exp.json()
        assert payload["app"] == "inkfont-studio" and payload["project"]["glyphs"]["永"]

        # Attacker tampers id to collide with victim project and adds dirty fields.
        payload["project"]["id"] = pid2
        payload["project"]["glyphs"]["AB"] = {"variants": [{"contours": [[[0, 0], [1, 0], [1, 1]]]}]}
        payload["project"]["settings"]["upm"] = 99999999

        imp = client.post("/api/projects/import", json=payload)
        assert imp.status_code == 200
        np = imp.json()
        assert np["id"] not in (pid, pid2)
        assert np["settings"]["upm"] == 4096
        assert "AB" not in np["glyphs"] and "永" in np["glyphs"]

        # Original projects untouched.
        assert client.get(f"/api/projects/{pid}").json()["settings"]["upm"] == 1500
        assert client.get(f"/api/projects/{pid2}").json()["name"] == "不可被覆盖的受害者"
        client.delete(f"/api/projects/{np['id']}")
    finally:
        client.delete(f"/api/projects/{pid}")
        client.delete(f"/api/projects/{pid2}")


def test_fontbuilder_upm_and_coordinate_safety():
    p = storage.create_project("字体upm测试")
    try:
        p["settings"]["upm"] = 1500
        p["settings"]["synth_enabled"] = False
        storage.save_project(p)
        storage.mutate_project(p["id"], lambda proj: storage.add_variant(proj, "永", {
            "source": "hand",
            "contours": [[[-20.0, -20.0], [20.0, 0.0], [0.0, 20.0]]],
            "strokes": [],
            "width": 0.07,
        }))
        from fontstudio.fontbuilder import build_font
        res = build_font(storage.load_project(p["id"]), custom_chars="永", include_fallback=False, style_fill=False, allow_hybrid=False)
        ttf_files = list((FONTS_DIR / p["id"]).glob("*.ttf"))
        assert ttf_files, f"no TTF written: {res.keys()}"
        font = TTFont(ttf_files[0])
        assert font["head"].unitsPerEm == 1500
        glyf = font["glyf"]
        for gname in font.getGlyphOrder():
            g = glyf[gname]
            if hasattr(g, "coordinates"):
                for x, y in g.coordinates:
                    assert -32768 <= x <= 32767 and -32768 <= y <= 32767
    finally:
        storage.delete_project(p["id"])


def test_node_offline_engine_and_js_ttf_validity():
    root = Path(__file__).resolve().parent.parent
    proc = subprocess.run(["node", str(root / "tests" / "node_offline_test.cjs")], capture_output=True, text=True, timeout=90)
    assert proc.returncode == 0, f"node failed:\n{proc.stdout}\n{proc.stderr}"
    line = [ln for ln in proc.stdout.splitlines() if ln.startswith("__RESULT__")]
    assert line, proc.stdout[-500:]
    import base64
    data = json.loads(line[0][len("__RESULT__"):])
    for key, expected_upm in (("ttf2048", 2048), ("ttf256", 256)):
        raw = base64.b64decode(data[key])
        font = TTFont(io.BytesIO(raw))
        assert font["head"].unitsPerEm == expected_upm
        glyf = font["glyf"]
        for gname in font.getGlyphOrder():
            g = glyf[gname]
            if hasattr(g, "coordinates"):
                coords = list(g.coordinates)
                assert coords, f"glyph {gname} unexpectedly empty"
                for x, y in coords:
                    assert -32768 <= x <= 32767 and -32768 <= y <= 32767



def test_slash_char_save_and_coverage_charset_real_uvicorn():
    """Use a real uvicorn socket (TestClient's transport unquotes path twice)."""
    import socket, threading, time, uvicorn, httpx
    from urllib.parse import quote
    with socket.socket() as sk:
        sk.bind(("127.0.0.1", 0))
        port = sk.getsockname()[1]
    config = uvicorn.Config("fontstudio.app:app", host="127.0.0.1", port=port, log_level="error")
    server = uvicorn.Server(config)
    t = threading.Thread(target=server.run, daemon=True)
    t.start()
    base = f"http://127.0.0.1:{port}"
    try:
        for _ in range(80):
            if server.started:
                break
            time.sleep(0.05)
        pid = httpx.post(base + "/api/projects", json={"name": "slash-test"}, timeout=5).json()["id"]
        for ch in ("永", "/", "%", "\\", "?"):
            enc = quote(ch, safe="").replace("%2F", "%252F")
            r = httpx.post(f"{base}/api/projects/{pid}/glyphs/{enc}",
                           json={"strokes": [{"points": [[0.2, 0.2, 0.5], [0.8, 0.8, 0.5]]}], "source": "hand"}, timeout=5)
            assert r.status_code == 200, f"{ch!r} failed: {r.status_code} {r.text}"
        got = httpx.get(f"{base}/api/projects/{pid}", timeout=5).json()
        for ch in ("/", "%", "永"):
            assert ch in got["glyphs"], f"missing glyph {ch!r}"
        cov = httpx.get(f"{base}/api/projects/{pid}/coverage?charset=gb2312&limit=200", timeout=5).json()
        assert cov["total"] > 6000 and len(cov["next_unwritten"]) == 200
    finally:
        server.should_exit = True
        t.join(timeout=5)


def test_import_backup_avoids_duplicate_names(client):
    src = client.post("/api/projects", json={"name": "我的字库"}).json()
    b = client.get(f"/api/projects/{src['id']}/export").json()
    a1 = client.post("/api/projects/import", json=b).json()
    a2 = client.post("/api/projects/import", json=b).json()
    a3 = client.post("/api/projects/import", json=b).json()
    names = {a1["name"], a2["name"], a3["name"], src["name"]}
    assert len(names) == 4, f"Expected 4 distinct project names, got {[src['name'], a1['name'], a2['name'], a3['name']]}"
    assert all(len(x["name"]) <= 80 for x in (a1, a2, a3))
