"""Local API hardening: Origin/Host checks, optional bearer token, safe CORS.

Threat model: the desktop app listens on 127.0.0.1 on a random port. Without
server-side Origin/Host checks, any malicious website open in the user's
browser can issue cross-site POSTs (CSRF, e.g. deleting projects or flooding
the segmenter) or read local API responses via CORS ``*``. DNS rebinding can
also present a non-loopback Host header.
"""
from __future__ import annotations

import hmac
import json
import os
import re
from typing import Iterable

from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

# Browser origins that legitimately talk to the local API:
# - loopback HTTP(S) origins (web app, pywebview, desktop launcher)
# - Capacitor native WebView origins (iOS capacitor://localhost, Android http://localhost)
_LOCAL_ORIGIN_RE = re.compile(r"^https?://(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$", re.I)
_NATIVE_ORIGINS = {"capacitor://localhost", "ionic://localhost", "app://localhost"}
_LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}


def configured_extra_origins() -> set[str]:
    raw = os.environ.get("INKFONT_ALLOWED_ORIGINS", "") or ""
    return {o.strip().rstrip("/") for o in raw.split(",") if o.strip()}


def allow_all_origins() -> bool:
    return "*" in configured_extra_origins()


def is_origin_allowed(origin: str | None) -> bool:
    if origin is None or origin == "":
        # Non-browser clients (curl, Python requests) omit Origin.
        return True
    o = origin.strip().rstrip("/")
    if allow_all_origins():
        return True
    if o in _NATIVE_ORIGINS or o in configured_extra_origins():
        return True
    return bool(_LOCAL_ORIGIN_RE.match(o))


def host_header_hostname(host_header: str) -> str:
    h = (host_header or "").strip().lower()
    if h.startswith("["):
        end = h.find("]")
        return h[1:end] if end > 0 else h
    if ":" in h:
        return h.split(":", 1)[0]
    return h


def is_host_header_allowed(host_header: str) -> bool:
    if allow_all_origins():
        return True
    h = host_header_hostname(host_header)
    if h in _LOOPBACK_HOSTS:
        return True
    extra = configured_extra_origins()
    for item in extra:
        m = re.match(r"^https?://([^/:]+|\[[^\]]+\])", item, re.I)
        if m and host_header_hostname(m.group(1)) == h:
            return True
    return False


class LocalApiSecurityMiddleware:
    """Pure ASGI middleware guarding /api routes without buffering bodies."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path = scope.get("path", "")
        headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope.get("headers", [])}
        is_api = path == "/api" or path.startswith("/api/")
        error_status: int | None = None
        error_detail = ""

        if is_api:
            max_body_mb = 64
            try:
                max_body_mb = max(8, min(512, int(os.environ.get("INKFONT_MAX_BODY_MB", "64"))))
            except ValueError:
                pass
            cl = headers.get("content-length", "")
            too_large = False
            if cl.isdigit() and int(cl) > max_body_mb * 1024 * 1024:
                too_large = True
            if too_large:
                error_status, error_detail = 413, f"请求体过大（上限 {max_body_mb} MB）"
            elif not is_origin_allowed(headers.get("origin")):
                error_status, error_detail = 403, "已拒绝跨站来源访问本地接口（Origin 校验失败）"
            else:
                enforce_host = bool(getattr(scope.get("app"), "state", None) and getattr(scope["app"].state, "enforce_loopback_host", False))
                if os.environ.get("INKFONT_ENFORCE_LOCAL_HOST") == "1":
                    enforce_host = True
                if enforce_host and not is_host_header_allowed(headers.get("host", "")):
                    error_status, error_detail = 403, "已拒绝非本机 Host 访问（防止 DNS rebinding）"
                else:
                    token = os.environ.get("INKFONT_API_TOKEN", "")
                    if token and path != "/api/health":
                        supplied = ""
                        auth = headers.get("authorization", "")
                        if auth.lower().startswith("bearer "):
                            supplied = auth[7:].strip()
                        elif headers.get("x-inkfont-token"):
                            supplied = headers["x-inkfont-token"].strip()
                        if not supplied or not hmac.compare_digest(supplied.encode("utf-8"), token.encode("utf-8")):
                            error_status, error_detail = 401, "需要有效的 API 访问令牌（Authorization: Bearer …）"

        if error_status is not None:
            body = json.dumps({"detail": error_detail}, ensure_ascii=False).encode("utf-8")
            resp_headers = [
                (b"content-type", b"application/json; charset=utf-8"),
                (b"content-length", str(len(body)).encode("ascii")),
                (b"x-content-type-options", b"nosniff"),
                (b"cache-control", b"no-store"),
            ]
            if error_status == 401:
                resp_headers.append((b"www-authenticate", b'Bearer realm="InkFont Studio"'))
            await send({"type": "http.response.start", "status": error_status, "headers": resp_headers})
            await send({"type": "http.response.body", "body": body})
            return

        async def send_wrapper(message: Message) -> None:
            if message["type"] == "http.response.start":
                mh = MutableHeaders(scope=message)
                mh["x-content-type-options"] = "nosniff"
                if not is_api:
                    mh.setdefault("referrer-policy", "no-referrer")
                else:
                    # Never let browsers serve stale project JSON from heuristic cache.
                    mh["cache-control"] = "no-store"
            await send(message)

        await self.app(scope, receive, send_wrapper)


def cors_options() -> dict:
    """CORS kwargs for FastAPI CORSMiddleware (replaces wildcard CORS)."""
    extra = configured_extra_origins()
    if "*" in extra:
        # Explicit user opt-out only; Origin middleware still protects unless user
        # intentionally set wildcard (is_origin_allowed allows it in that case).
        return {
            "allow_origins": ["*"],
            "allow_methods": ["*"],
            "allow_headers": ["*"],
            "allow_credentials": False,
        }
    origins = sorted(set(_NATIVE_ORIGINS) | {o for o in extra})
    # Note: CORSMiddleware matches allow_origins exactly; loopback with any port
    # is handled via regex as well.
    return {
        "allow_origins": origins,
        "allow_origin_regex": r"^https?://(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$",
        "allow_methods": ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        "allow_headers": ["Content-Type", "Authorization", "X-InkFont-Token"],
        "allow_credentials": False,
        "max_age": 600,
    }
