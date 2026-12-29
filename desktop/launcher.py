#!/usr/bin/env python3
"""InkFont Studio desktop launcher (Windows / macOS / Linux).

Serves the bundled UI on a free localhost port and opens a native desktop
window via PyWebView (falling back to the default browser).  By default the
window runs in fully offline mode (?offline=1): OCR, IDS composition, local
style completion and TTF/WOFF export all execute inside the UI, so no network
and no Python backend API calls are needed.  Pass --server-mode to use the
optional Python backend API instead.  Offline project data lives in the
WebView/browser IndexedDB on the local device.
"""
from __future__ import annotations

import argparse
import os
import platform
import socket
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path

IDS_URL = "https://raw.githubusercontent.com/cjkvi/cjkvi-ids/master/ids.txt"


def resource_root() -> Path:
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        return Path(sys._MEIPASS)
    return Path(__file__).resolve().parent.parent


def user_data_dir() -> Path:
    system = platform.system()
    if system == "Windows":
        base = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
        return base / "InkFontStudio"
    if system == "Darwin":
        return Path.home() / "Library" / "Application Support" / "InkFontStudio"
    base = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share")
    return base / "inkfont-studio"


def download_ids(dest: Path, timeout: float = 6.0) -> bool:
    """Fetch the optional full IDS table (GPLv2 data, not bundled)."""
    try:
        dest.parent.mkdir(parents=True, exist_ok=True)
        req = urllib.request.Request(IDS_URL, headers={"User-Agent": "InkFontStudio/launcher"})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = resp.read()
        if len(data) < 100_000:
            return False
        tmp = dest.with_suffix(".tmp")
        tmp.write_bytes(data)
        tmp.replace(dest)
        return True
    except Exception:
        return False


def free_port(host: str) -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind((host, 0))
        return s.getsockname()[1]


def wait_health(host: str, port: int, timeout: float = 30.0) -> bool:
    url = f"http://{host}:{port}/api/health"
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=1.0) as r:
                if r.status == 200:
                    return True
        except Exception:
            time.sleep(0.15)
    return False


class QuietServer:
    """Thin wrapper so uvicorn runs in a worker thread without signal handlers."""

    def __new__(cls, config):
        import uvicorn

        class Server(uvicorn.Server):
            def install_signal_handlers(self):  # noqa: D401
                return None

        return Server(config)


def main() -> int:
    parser = argparse.ArgumentParser(description="InkFont Studio desktop launcher")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=0, help="0 = pick a free port automatically")
    parser.add_argument("--no-window", action="store_true", help="serve only (for servers / smoke tests)")
    parser.add_argument("--server-mode", action="store_true", help="use the optional Python backend API instead of the built-in offline engine")
    parser.add_argument("--no-ids-download", action="store_true", help="do not try to fetch full IDS table on first run (server mode only)")
    parser.add_argument("--token", default=os.environ.get("INKFONT_API_TOKEN", ""), help="optional API bearer token (recommended with --host 0.0.0.0)")
    args = parser.parse_args()

    root = resource_root()
    data_dir = user_data_dir()
    data_dir.mkdir(parents=True, exist_ok=True)
    os.environ.setdefault("INKFONT_RUNTIME", str(data_dir / "runtime"))

    ids_path = data_dir / "ids.tsv"
    # Prefer the full IDS table bundled with the offline web engine; fall back to data/ids.tsv.
    for cand in (root / "data" / "ids.tsv", root / "web" / "offline" / "ids.tsv"):
        if not ids_path.exists() and cand.exists():
            try:
                ids_path.write_bytes(cand.read_bytes())
            except Exception:
                pass
    if args.server_mode and not args.no_ids_download and not ids_path.exists():
        # Optional server mode only: best-effort first-run download.  Offline mode ships the full IDS table in web/offline/ids.tsv.
        download_ids(ids_path)
    os.environ.setdefault("INKFONT_IDS_FILE", str(ids_path))

    if str(root) not in sys.path:
        sys.path.insert(0, str(root))

    import uvicorn

    loopback_hosts = {"127.0.0.1", "localhost", "::1", "0:0:0:0:0:0:0:1"}
    if args.host in loopback_hosts:
        os.environ["INKFONT_ENFORCE_LOCAL_HOST"] = "1"
    else:
        # Explicit non-loopback bind: allow LAN browser origins, warn if unauthenticated.
        os.environ.setdefault("INKFONT_ALLOWED_ORIGINS", "*")
        if not args.token:
            print("WARNING: serving on non-loopback interface without --token; anyone on the network can access projects.", file=sys.stderr)
    if args.token:
        os.environ["INKFONT_API_TOKEN"] = args.token

    port = args.port or free_port(args.host)
    config = uvicorn.Config("fontstudio.app:app", host=args.host, port=port, log_level="warning", access_log=False)
    server = QuietServer(config)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    if not wait_health(args.host, port):
        print("InkFont Studio backend failed to start", file=sys.stderr)
        return 1
    if args.server_mode:
        url = f"http://{args.host}:{port}/"
    else:
        url = f"http://{args.host}:{port}/?offline=1"
    if args.token and (args.server_mode or not args.host in loopback_hosts):
        from urllib.parse import quote
        url += ("&" if "?" in url else "?") + "token=" + quote(args.token, safe="")
    print(f"InkFont Studio: {url}", flush=True)
    if args.no_window:
        try:
            while thread.is_alive():
                thread.join(0.5)
        except KeyboardInterrupt:
            server.should_exit = True
        return 0

    try:
        import webview
        webview.create_window("InkFont Studio · 手写字体工坊", url, width=1320, height=900, min_size=(960, 640))
        webview.start()
    except Exception as e:  # PyWebView missing / no GUI backend -> browser
        print(f"Native window unavailable ({e}); opening default browser instead.", flush=True)
        webbrowser.open(url)
        try:
            while thread.is_alive():
                thread.join(0.5)
        except KeyboardInterrupt:
            pass
    finally:
        server.should_exit = True
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
