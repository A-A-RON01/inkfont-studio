"""Optional AI completion adapter (few-shot glyph style transfer).

InkFont Studio does NOT ship a large generative model.  Instead it defines a
small HTTP contract so you can plug in a local or remote glyph-generation
model.  Configure via env vars:

    INKFONT_AI_BASE_URL=http://127.0.0.1:8188
    INKFONT_AI_API_KEY=...        (optional, sent as Bearer token)
    INKFONT_AI_MODEL=...          (optional)

Request sent to  POST {base_url}/complete  (JSON):
    {
      "task": "glyph_style_transfer",
      "chars": ["好", "学"],
      "style_refs": [{"char": "你", "contours": [[[x,y], ...], ...]}, ...],
      "canvas": 512,
      "format": "png_base64"
    }

Response accepted:
    {"glyphs": {"好": "<base64 png>", "学": {"png_base64": "..."}}}
or
    {"images": [{"char": "好", "image_base64": "..."}]}

Every returned PNG is thresholded/traced into vector contours and stored as a
variant with source="ai".  Without a configured endpoint the API returns a
clear error instead of pretending to be an AI.
"""
from __future__ import annotations

import base64
import io

import cv2
import numpy as np
import httpx

from . import storage
from .config import ai_config, ai_enabled
from .imaging import trace_tile
from .strokes import variant_contours


def _style_refs(project: dict, limit: int = 8) -> list[dict]:
    refs = []
    for ch, g in project.get("glyphs", {}).items():
        for v in g.get("variants", []):
            if v.get("auto") or v.get("source") == "system":
                continue
            c = variant_contours(v)
            if c:
                # keep payload small: round to 4 decimals
                refs.append({
                    "char": ch,
                    "contours": [[[round(p[0], 4), round(p[1], 4)] for p in contour] for contour in c],
                })
                break
        if len(refs) >= limit:
            break
    return refs


def status() -> dict:
    cfg = ai_config()
    return {
        "enabled": ai_enabled(),
        "base_url": cfg["base_url"] or None,
        "model": cfg["model"] or None,
        "hint": ("已配置 AI 端点 " + cfg["base_url"]) if ai_enabled() else
                "未配置 AI 补全端点。可在环境变量设置 INKFONT_AI_BASE_URL / INKFONT_AI_API_KEY / INKFONT_AI_MODEL；"
                "未配置时请使用「部首/结构补全」。",
    }


def _decode_b64(data: str) -> bytes | None:
    if not data:
        return None
    if "," in data and data.strip().startswith("data:"):
        data = data.split(",", 1)[1]
    try:
        return base64.b64decode(data)
    except Exception:
        return None


def _collect_glyphs(payload: dict) -> dict[str, str]:
    out: dict[str, str] = {}
    glyphs = payload.get("glyphs")
    if isinstance(glyphs, dict):
        for ch, val in glyphs.items():
            if isinstance(val, str):
                out[ch[0]] = val
            elif isinstance(val, dict):
                out[ch[0]] = val.get("png_base64") or val.get("image_base64") or val.get("b64") or ""
    images = payload.get("images")
    if isinstance(images, list):
        for item in images:
            if isinstance(item, dict):
                ch = item.get("char") or ""
                b64 = item.get("image_base64") or item.get("png_base64") or item.get("b64") or ""
                if ch:
                    out[ch[0]] = b64
    return out


def complete_with_ai(project: dict, chars: list[str]) -> dict:
    if not ai_enabled():
        return {"ok": False, "error": status()["hint"]}
    cfg = ai_config()
    chars = [c for c in dict.fromkeys(chars) if c and len(c) == 1]
    if not chars:
        return {"ok": False, "error": "没有指定要补全的字符"}
    body = {
        "task": "glyph_style_transfer",
        "chars": chars,
        "style_refs": _style_refs(project),
        "canvas": 512,
        "format": "png_base64",
    }
    headers = {"Content-Type": "application/json"}
    if cfg["api_key"]:
        headers["Authorization"] = "Bearer " + cfg["api_key"]
    if cfg["model"]:
        body["model"] = cfg["model"]
    url = cfg["base_url"] + "/complete"
    try:
        r = httpx.post(url, json=body, headers=headers, timeout=cfg["timeout"])
        r.raise_for_status()
        payload = r.json()
    except Exception as e:
        return {"ok": False, "error": f"调用 AI 端点失败: {e}"}

    glyphs = _collect_glyphs(payload)
    ok, failed = [], []
    for ch in chars:
        b64 = glyphs.get(ch)
        data = _decode_b64(b64) if b64 else None
        if not data:
            failed.append({"char": ch, "reason": "端点未返回图像"})
            continue
        arr = np.frombuffer(data, dtype=np.uint8)
        img = cv2.imdecode(arr, cv2.IMREAD_GRAYSCALE)
        if img is None:
            failed.append({"char": ch, "reason": "返回的图像无法解码"})
            continue
        if img.mean() < 127:
            img = 255 - img  # dark background -> light background
        try:
            contours = trace_tile(img)
        except Exception as e:
            failed.append({"char": ch, "reason": f"描摹失败: {e}"})
            continue
        if not contours:
            failed.append({"char": ch, "reason": "描摹结果为空"})
            continue
        storage.add_variant(project, ch, {"source": "ai", "contours": contours, "note": "AI completion"})
        ok.append(ch)
    return {"ok": True, "completed": ok, "failed": failed, "count": len(ok)}