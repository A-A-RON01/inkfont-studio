"""AI completion adapter: built-in local style engine + optional external model.

By default completion runs fully offline through ``stylefill.py`` (learns a
style profile from your own handwriting and transfers it to arbitrary glyphs).
If you configure an external glyph-generation endpoint it is used instead:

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
variant with source="ai".  Without a configured endpoint the built-in local
style engine is used, so AI completion works out of the box offline.
"""
from __future__ import annotations

import base64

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
    ext = ai_enabled()
    try:
        from .config import find_fallback_font
        from .fallback import get_fallback
        local_ok = bool(get_fallback(find_fallback_font()).available)
    except Exception:
        local_ok = False
    try:
        from .stylefill import neural_model_info
        neural = neural_model_info()
    except Exception:
        neural = {"available": False}
    if ext:
        hint = "外部模型端点已配置：" + cfg["base_url"] + "；内置神经网络风格迁移也可离线使用。"
    elif local_ok:
        hint = "内置神经网络风格迁移（ONNX）已就绪（无需密钥/联网）；配置 INKFONT_AI_BASE_URL 后可切换外部模型端点。"
    else:
        hint = "未找到可用的基础字体，本地风格引擎不可用；请设置 INKFONT_FALLBACK_FONT。"
    return {
        "enabled": bool(ext or local_ok),
        "external_enabled": ext,
        "local_available": local_ok,
        "engine": "neural_style",
        "neural": neural,
        "local": {
            "available": local_ok,
            "name": "神经网络风格迁移（多尺度 AdaIN + 局部交叉注意力 U-Net，ONNX）",
            "hint": "内置离线神经网络：以至多 4 个手写字为风格参考，把任意字骨架迁移成你的笔迹；"
                    "无手写样本时回退参数化风格；手写/部件合成的字优先，不会覆盖手写字形。",
        },
        "external": {
            "enabled": ext,
            "base_url": cfg["base_url"] or None,
            "model": cfg["model"] or None,
        },
        "base_url": cfg["base_url"] or None,
        "model": cfg["model"] or None,
        "hint": hint,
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


def _complete_local(project: dict, chars: list[str], overrides: dict | None = None,
                    use_ids: bool = True, limit: int = 3000, skip_existing: bool = False) -> dict:
    from .stylefill import style_complete
    stats = style_complete(project, chars, use_ids=use_ids, limit=limit, overrides=overrides,
                           skip_existing=skip_existing)
    ok_chars = stats.pop("completed_chars", [])
    failed = stats.get("failed", [])
    return {
        "ok": True,
        "engine": stats.get("engine", "local_style"),
        "completed": ok_chars,
        "count": len(ok_chars),
        "failed": failed,
        "failed_count": len(failed),
        "skipped_hand": stats.get("skipped_hand", 0),
        "component_count": stats.get("component", 0),
        "local_style_count": stats.get("local_style", 0),
        "neural_style_count": stats.get("neural_style", 0),
        "heuristic_style_count": stats.get("heuristic_style", 0),
        "style_refs": stats.get("style_refs", 0),
        "neural_ready": stats.get("neural_ready", False),
        "skipped_auto": stats.get("skipped_auto", 0),
        "truncated": stats.get("truncated", 0),
        "style": stats.get("style"),
        "style_ready": stats.get("style_ready"),
    }


def complete_with_ai(project: dict, chars: list[str], overrides: dict | None = None,
                     use_ids: bool = True, force_local: bool = False,
                     skip_existing: bool = False) -> dict:
    """Complete glyphs: external HTTP model when configured, else built-in local engine."""
    chars = [c for c in dict.fromkeys(chars) if isinstance(c, str) and len(c) == 1]
    if not chars:
        return {"ok": False, "error": "没有指定要补全的字符"}
    if force_local or not ai_enabled():
        return _complete_local(project, chars, overrides=overrides, use_ids=use_ids,
                               skip_existing=skip_existing)

    cfg = ai_config()
    if len(chars) > 200:
        chars = chars[:200]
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
        # External endpoint unreachable: fall back to the built-in local engine.
        st = status()
        if st.get("local_available"):
            res = _complete_local(project, chars, overrides=overrides, use_ids=use_ids,
                                  skip_existing=skip_existing)
            if res.get("ok"):
                res["warning"] = f"外部端点调用失败，已改用本地风格引擎：{e}"
                return res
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
        storage.add_variant(project, ch, {"source": "ai", "contours": contours, "note": "AI completion", "engine": "external"})
        ok.append(ch)
    return {"ok": True, "engine": "external", "completed": ok, "failed": failed, "count": len(ok)}