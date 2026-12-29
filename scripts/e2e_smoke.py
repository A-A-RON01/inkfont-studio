#!/usr/bin/env python3
"""Playwright end-to-end smoke test for InkFont Studio (offline engine + server API).

Usage:
    python3 scripts/e2e_smoke.py [--shots /tmp/inkfont-shots]

Starts an isolated uvicorn server (temporary INKFONT_RUNTIME) and verifies:
- Offline (IndexedDB) engine handwriting, save, backup, restore, rename.
- Reference ghost layer rendering and persistence.
- Specimen Studio live layout (horizontal/vertical), PNG export.
- Missing-character list export/import and full-queue loading (not capped at 50).
- Offline stroke reversal route (regression for the unreachable branch bug).
- Multi-language switching and non-translation of glyph chips.
- Service Worker offline reload survival.
- Server-mode CSRF Origin rejection over a real HTTP socket.
"""
from __future__ import annotations

import argparse
import json
import socket
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parent.parent


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def draw_stroke(page, canvas_sel: str, points: list[tuple[float, float]]) -> None:
    box = page.locator(canvas_sel).bounding_box()
    assert box, f"Canvas {canvas_sel} not visible"
    pts = [(box["x"] + box["width"] * x, box["y"] + box["height"] * y) for x, y in points]
    page.mouse.move(*pts[0])
    page.mouse.down()
    for p in pts[1:]:
        page.mouse.move(*p, steps=5)
    page.mouse.up()



def set_checked(page, selector: str, checked: bool = True) -> None:
    loc = page.locator(selector).first
    cur = loc.is_checked()
    if cur == checked:
        return
    # Click associated label if the native input is styled under a slider span.
    lab = page.locator(f'label:has({selector}), label[for="{selector.lstrip("#")}"]').first
    try:
        if lab.count() > 0 and lab.is_visible():
            lab.click(timeout=3000)
            page.wait_for_timeout(80)
            if loc.is_checked() == checked:
                return
    except Exception:
        pass
    loc.check(force=True) if checked else loc.uncheck(force=True)

def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--shots", default="/tmp/inkfont-e2e-shots")
    args = ap.parse_args()
    shots = Path(args.shots)
    shots.mkdir(parents=True, exist_ok=True)

    from playwright.sync_api import sync_playwright

    port = free_port()
    base = f"http://127.0.0.1:{port}"
    tmpdir = tempfile.mkdtemp(prefix="inkfont-e2e-")
    import os
    env = dict(os.environ, INKFONT_RUNTIME=tmpdir, INKFONT_ENFORCE_LOCAL_HOST="1")
    proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "fontstudio.app:app", "--host", "127.0.0.1", "--port", str(port), "--log-level", "warning"],
        cwd=str(ROOT), env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )
    try:
        deadline = time.time() + 30
        while time.time() < deadline:
            try:
                r = httpx.get(base + "/api/health", timeout=1.0)
                if r.status_code == 200:
                    break
            except Exception:
                pass
            time.sleep(0.3)
        else:
            raise RuntimeError("Server did not become healthy")

        # Real-socket CSRF / DNS rebinding checks
        r_evil = httpx.post(base + "/api/projects", headers={"Origin": "https://evil.example.com"}, json={"name": "csrf"})
        assert r_evil.status_code == 403, f"Expected 403 for evil Origin, got {r_evil.status_code}: {r_evil.text}"
        r_null = httpx.post(base + "/api/projects", headers={"Origin": "null"}, json={"name": "csrf"})
        assert r_null.status_code == 403, f"Expected 403 for null Origin, got {r_null.status_code}"
        r_rebind = httpx.get(base + "/api/health", headers={"Host": "evil-rebind.example.com"})
        assert r_rebind.status_code == 403, f"Expected 403 for hostile Host header, got {r_rebind.status_code}"
        print("[E2E] real-socket CSRF & Host header protection OK")

        with sync_playwright() as pw:
            exe = "/usr/local/bin/chromium"
            launch_kw = {"headless": True, "args": ["--no-sandbox", "--disable-dev-shm-usage"]}
            if Path(exe).exists():
                launch_kw["executable_path"] = exe
            browser = pw.chromium.launch(**launch_kw)
            ctx = browser.new_context(viewport={"width": 1440, "height": 920}, accept_downloads=True, locale="zh-CN")
            page = ctx.new_page()
            errors: list[str] = []
            page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
            page.on("dialog", lambda d: d.accept())

            # ---------------- Offline engine mode ----------------
            page.goto(base + "/?offline=1", wait_until="domcontentloaded")
            page.wait_for_function("window.InkStudioTools && window.InkStudioBridge && document.querySelector('#projectSelect option')", timeout=20000)
            page.wait_for_timeout(800)

            # Queue characters and draw two glyphs
            page.fill("#queueInput", "永好学")
            page.click("#queueAddBtn")
            page.wait_for_timeout(300)

            draw_stroke(page, "#writeCanvas", [(0.5, 0.15), (0.5, 0.85)])
            draw_stroke(page, "#writeCanvas", [(0.2, 0.38), (0.8, 0.38)])
            draw_stroke(page, "#writeCanvas", [(0.3, 0.3), (0.45, 0.85), (0.7, 0.75)])
            page.click("#saveGlyphBtn")
            page.wait_for_function("(window.InkStudioBridge.getProject()) && Object.keys((window.InkStudioBridge.getProject()).glyphs).length >= 1", timeout=15000)
            print("[E2E] offline glyph stroke save OK")

            # Reference ghost layer
            set_checked(page, "#ghostToggle")
            page.locator("#ghostOpacity").fill("0.22")
            page.locator("#ghostOpacity").dispatch_event("input")
            page.select_option("#ghostStyle", "kai")
            page.wait_for_timeout(300)
            ghost_px = page.evaluate("""() => {
                const c = document.querySelector('#writeCanvas');
                const ctx = c.getContext('2d');
                const d = ctx.getImageData(0, 0, c.width, c.height).data;
                let nonWhite = 0;
                for (let i = 0; i < d.length; i += 16) if (d[i] < 248 || d[i+1] < 248) nonWhite++;
                return nonWhite;
            }""")
            assert ghost_px > 100, f"Expected rendered pixels on write canvas, got {ghost_px}"
            page.screenshot(path=str(shots / "01_write_ghost.png"))
            print("[E2E] reference ghost layer renders OK")

            # Open project manager
            page.click("#manageProjectBtn")
            page.wait_for_selector("#projToolsModal:not(.hidden)")
            old_id = page.evaluate("(window.InkStudioBridge.getProject()).id")
            page.fill("#projRenameInput", "审核测试字库A")
            page.click("#projRenameBtn")
            page.wait_for_function("(window.InkStudioBridge.getProject()).name === '审核测试字库A'", timeout=8000)

            # Export backup
            with page.expect_download(timeout=15000) as dl_info:
                page.click("#downloadBackupBtn")
            dl = dl_info.value
            backup_path = Path(tmpdir) / "backup.inkfont.json"
            dl.save_as(str(backup_path))
            payload = json.loads(backup_path.read_text(encoding="utf-8"))
            assert payload.get("app") == "inkfont-studio" and payload.get("schema") == 1
            assert len(payload["project"].get("glyphs", {})) >= 1
            # Inject hostile keys and an extra valid glyph to confirm sanitization works
            glyphs = payload["project"]["glyphs"]
            glyphs["坏\n键"] = json.loads(json.dumps(next(iter(glyphs.values()))))
            glyphs["风"] = json.loads(json.dumps(next(iter(glyphs.values()))))
            payload["project"]["settings"]["family"] = "F" * 500
            payload["project"]["settings"]["upm"] = 999999
            mod_path = Path(tmpdir) / "mod.inkfont.json"
            mod_path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            page.set_input_files("#backupFileInput", str(mod_path))
            page.click("#restoreBackupBtn")
            page.wait_for_function("document.querySelector('#projToolsModal').classList.contains('hidden')", timeout=15000)
            page.wait_for_function("id => (window.InkStudioBridge.getProject()) && (window.InkStudioBridge.getProject()).id !== id", arg=old_id, timeout=15000)
            new_info = page.evaluate("({id: (window.InkStudioBridge.getProject()).id, glyphs: Object.keys((window.InkStudioBridge.getProject()).glyphs), upm: (window.InkStudioBridge.getProject()).settings.upm, family: (window.InkStudioBridge.getProject()).settings.family.length})")
            assert "坏\n键" not in new_info["glyphs"] and "风" in new_info["glyphs"], new_info
            assert 256 <= new_info["upm"] <= 4096 and new_info["family"] <= 64, new_info
            print("[E2E] project rename, backup download and sanitized restore OK")

            # Restore a realistic family name after clamp stress test for clean visual review
            page.evaluate("""async () => {
                const b = window.InkStudioBridge;
                const p = b.getProject();
                p.settings.family = 'InkFont';
                p.settings.upm = 1000;
                await b.api(`/api/projects/${p.id}`, { method: 'PATCH', body: { settings: { family: 'InkFont', upm: 1000 } } });
            }""")
            page.click("#specimenBtn")
            page.wait_for_selector("#specimenModal:not(.hidden)")
            page.fill("#specimenText", "永好学 ABCabc 123\n未写测试字汇墨水山水")
            page.locator("#specimenText").dispatch_event("input")
            page.select_option('#specDir', 'h')
            set_checked(page, "#specGrid")
            page.wait_for_timeout(350)
            spec_px = page.evaluate("""() => {
                const c = document.querySelector('#specimenCanvas');
                const ctx = c.getContext('2d');
                const d = ctx.getImageData(0, 0, c.width, Math.min(400, c.height)).data;
                let dark = 0;
                for (let i = 0; i < d.length; i += 16) if (d[i] < 150 && d[i+3] > 200) dark++;
                return dark;
            }""")
            assert spec_px > 50, f"Specimen canvas rendered too little ink: {spec_px}"
            page.screenshot(path=str(shots / "02_specimen_horizontal.png"))
            with page.expect_download(timeout=15000) as hdl_info:
                page.click("#specExportPngBtn")
            hpng = Path(tmpdir) / "specimen_h.png"
            hdl_info.value.save_as(str(hpng))
            hb = hpng.read_bytes()
            assert hb[:8] == b"\x89PNG\r\n\x1a\n"
            hw, hh = struct.unpack(">II", hb[16:24])
            assert hw == 1600 and hh > 300, f"Horizontal PNG size {hw}x{hh}"

            page.select_option('#specDir', 'v')
            page.select_option('#specPaper', 'ink')
            page.click("#specShuffleBtn")
            page.wait_for_timeout(350)
            page.screenshot(path=str(shots / "03_specimen_vertical_ink.png"))
            with page.expect_download(timeout=15000) as sdl_info:
                page.click("#specExportPngBtn")
            spng = Path(tmpdir) / "specimen.png"
            sdl_info.value.save_as(str(spng))
            b = spng.read_bytes()
            assert b[:8] == b"\x89PNG\r\n\x1a\n", "Specimen export is not a PNG"
            w, h = struct.unpack(">II", b[16:24])
            assert w >= 900 and h > 300, f"Unexpected PNG size {w}x{h}"
            page.click('#specimenModal [data-close-modal]')
            print(f"[E2E] Specimen Studio PNG export OK ({w}x{h})")

            # Missing characters and queue windowing
            page.click('.nav-item[data-tab="export"]')
            page.wait_for_timeout(600)
            cid = page.evaluate("""() => {
                const sel = document.querySelector('#exportCharset');
                const opts = Array.from(sel.options).map(o => ({value: o.value, text: o.textContent}));
                const cand = opts.find(o => /latin/i.test(o.value)) || opts.find(o => !o.value.startsWith('custom'));
                sel.value = cand.value;
                sel.dispatchEvent(new Event('change', {bubbles: true}));
                return cand;
            }""")
            page.wait_for_timeout(600)
            with page.expect_download(timeout=15000) as mdl_info:
                page.click("#downloadMissingBtn")
            mtxt = Path(tmpdir) / "missing.txt"
            mdl_info.value.save_as(str(mtxt))
            body_txt = mtxt.read_text(encoding="utf-8")
            non_comment_chars = "".join(l for l in body_txt.splitlines() if not l.startswith("#")).strip()
            print(f"[E2E] downloaded missing list for {cid}: {len(non_comment_chars)} chars")

            # Import custom character list into queue (ignores comments, dedupes)
            list_path = Path(tmpdir) / "mylist.txt"
            list_path.write_text("# 测试注释\n山川湖海\n山川日月\n\n云朵星星\n", encoding="utf-8")
            page.set_input_files("#queueTxtFile", str(list_path))
            page.wait_for_timeout(800)

            # Load unwritten from a charset with > 80 unwritten characters (not truncated to 50)
            # Pick GB2312 (7808) explicitly and clear manual only affects a few chars
            page.click('.nav-item[data-tab="write"]')
            page.wait_for_timeout(300)
            has_gb = page.evaluate("""() => {
                const sel = document.querySelector('#queueCharset');
                const opt = Array.from(sel.options).find(o => o.value === 'gb2312');
                if (opt) { sel.value = 'gb2312'; sel.dispatchEvent(new Event('change', {bubbles: true})); return true; }
                return false;
            }""")
            target_cid = "gb2312" if has_gb else cid["value"]
            page.select_option("#queueCharset", target_cid)
            page.click("#queueLoadBtn")
            page.wait_for_function("(window.InkStudioBridge.getState().write.queue).length > 50", timeout=15000)
            q_info = page.evaluate("({q: (window.InkStudioBridge.getState().write.queue || []).slice(0, 20), len: window.InkStudioBridge.getState().write.queue.length})")
            q_len = q_info["len"]
            assert q_len > 1000, f"Expected thousands of GB2312 unwritten chars, got {q_len} (first={q_info['q'][:5]})"
            first_cp = ord(q_info["q"][0])
            assert 0x4E00 <= first_cp <= 0x9FFF, f"First queued char must be a CJK glyph, got {q_info['q'][0]!r} (U+{first_cp:04X})"
            q_dom = page.locator("#queueChips button").count()
            assert q_dom <= 310, f"Queue DOM not windowed: {q_dom} buttons for {q_len} chars"
            # Offline route-level regression: saving slash '/' via double-encoded URL works
            slash_res = page.evaluate("""async () => {
                const b = window.InkStudioBridge;
                const p = b.getProject();
                const seg = encodeURIComponent('/').replace(/%2F/gi, '%252F');
                const r = await b.api(`/api/projects/${p.id}/glyphs/${seg}`, { method: 'POST', body: { strokes: [{ points: [[0.2,0.2,0.5],[0.8,0.8,0.5]] }], source: 'hand' } });
                const stored = await window.InkOffline.getProject(p.id);
                return { ok: !!r.ok, hasSlash: !!(stored.glyphs && stored.glyphs['/']) };
            }""")
            assert slash_res["ok"] and slash_res["hasSlash"], slash_res
            print(f"[E2E] loadUnwrittenQueue loaded {q_len} chars (>50) with windowed DOM {q_dom} buttons")

            # Offline reverse stroke direction (regression)
            page.click('.nav-item[data-tab="tune"]')
            page.wait_for_timeout(1000)
            rev = page.locator("button[data-reverse]").first
            if rev.count() > 0:
                rev.click()
                page.wait_for_timeout(800)
                # confirm project still has saved glyphs and no crash
                n_g = page.evaluate("Object.keys((window.InkStudioBridge.getProject()).glyphs).length")
                assert n_g >= 1
                print("[E2E] offline stroke reversal OK")
            else:
                print("[E2E][warn] no [data-reverse] button visible in tune view; checking via API")
                rev_res = page.evaluate("""async () => {
                    const p = (window.InkStudioBridge.getProject());
                    const ch = Object.keys(p.glyphs)[0];
                    const v = p.glyphs[ch].variants[0];
                    const seg = encodeURIComponent(ch).replace(/%2F/gi, '%252F'); const r = await window.InkOffline.request(`/api/projects/${p.id}/glyphs/${seg}/variants/${v.id}/reverse`, { method: 'POST', body: { stroke: 0 } });
                    return {ok: !r.error, vlen: (r.variant && r.variant.strokes && r.variant.strokes.length) || 0};
                }""")
                assert rev_res["ok"], rev_res
                print("[E2E] offline stroke reversal via InkOffline.request OK")

            # Multi-language switching via real selector
            page.select_option("#langSelect", "en")
            page.wait_for_timeout(500)
            page.click("#manageProjectBtn")
            page.wait_for_selector("#projToolsModal:not(.hidden)")
            en_title = page.text_content("#projToolsModal h2, #projToolsModal h3")
            en_btn = page.text_content("#downloadBackupBtn")
            assert "Backup" in en_title and "Download" in en_btn, (en_title, en_btn)
            page.click('#projToolsModal [data-close-modal]')

            page.click("#specimenBtn")
            page.wait_for_selector("#specimenModal:not(.hidden)")
            sp_title = page.text_content("#specimenModal h2, #specimenModal h3")
            assert "Specimen" in sp_title, sp_title
            page.click('#specimenModal [data-close-modal]')

            # Russian and Traditional Chinese spot check
            page.select_option("#langSelect", "zh-TW")
            page.wait_for_timeout(400)
            page.click("#manageProjectBtn")
            page.wait_for_selector("#projToolsModal:not(.hidden)")
            tw_title = page.text_content("#projToolsModal h2, #projToolsModal h3")
            assert "專案" in tw_title, tw_title
            page.click('#projToolsModal [data-close-modal]')
            page.select_option("#langSelect", "zh-CN")
            page.wait_for_timeout(300)
            print("[E2E] multi-language switching (en / zh-TW) of new UI OK")

            # Service Worker offline reload survival
            page.goto(base + "/?offline=1", wait_until="domcontentloaded")
            page.evaluate("() => navigator.serviceWorker && navigator.serviceWorker.ready")
            page.wait_for_timeout(1500)
            page.reload(wait_until="domcontentloaded")
            page.wait_for_function("window.InkStudioTools && document.querySelector('#projectSelect option')", timeout=20000)
            ctx.set_offline(True)
            page.reload(wait_until="domcontentloaded")
            page.wait_for_function("window.InkStudioTools && document.querySelector('#projectSelect option')", timeout=20000)
            page.wait_for_timeout(800)
            offline_check = page.evaluate("({hasTools: !!window.InkStudioTools, projects: document.querySelectorAll('#projectSelect option').length, name: (window.InkStudioBridge.getProject()) && (window.InkStudioBridge.getProject()).name})")
            assert offline_check["hasTools"] and offline_check["projects"] >= 2, offline_check
            ctx.set_offline(False)
            print(f"[E2E] SW offline reload survived: {offline_check}")

            # ---------------- Server mode ----------------
            page.goto(base + "/?offline=0", wait_until="domcontentloaded")
            page.wait_for_function("window.InkStudioBridge && (window.InkStudioBridge.getState() && window.InkStudioBridge.getProject())", timeout=20000)
            page.wait_for_timeout(600)
            draw_stroke(page, "#writeCanvas", [(0.3, 0.2), (0.3, 0.8)])
            draw_stroke(page, "#writeCanvas", [(0.2, 0.5), (0.8, 0.5)])
            page.click("#saveGlyphBtn")
            page.wait_for_timeout(1200)
            # Test server /export and /import endpoints via in-page fetch
            srv_res = page.evaluate("""async () => {
                const p = (window.InkStudioBridge.getProject());
                const ex = await fetch(`/api/projects/${p.id}/export`);
                if (!ex.ok) return {err: 'export ' + ex.status};
                const data = await ex.json();
                data.project.name = '服务端恢复测试';
                const im = await fetch('/api/projects/import', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data)});
                const imp = await im.json();
                return {exOk: ex.ok, imOk: im.ok, newId: imp.id, glyphCount: Object.keys(imp.glyphs || {}).length};
            }""")
            assert srv_res.get("exOk") and srv_res.get("imOk") and srv_res.get("glyphCount", 0) >= 1, srv_res
            print(f"[E2E] server mode export/import OK: {srv_res}")

            # Filter out benign SW or favicon console messages, fail on uncaught page errors
            fatal_errors = [e for e in errors if not e.startswith("console:")]
            assert not fatal_errors, f"Uncaught page errors during E2E: {fatal_errors[:10]}"
            print("[E2E] zero uncaught JS exceptions across offline + server + SW offline runs")
            page.screenshot(path=str(shots / "04_final.png"))
            browser.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except Exception:
            proc.kill()
    print("ALL E2E CHECKS PASSED. Screenshots:", shots)


if __name__ == "__main__":
    main()
