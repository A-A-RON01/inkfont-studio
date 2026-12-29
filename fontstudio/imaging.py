"""Photo import: grid/auto segmentation, OCR hinting and bitmap tracing."""
from __future__ import annotations

import subprocess
import tempfile
import threading
import uuid
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np

from .strokes import fit_contours_to_box, signed_area


def decode_image(data: bytes):
    arr = np.frombuffer(data, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("无法读取图片")
    return img


_OCR_LOCK = threading.Lock()
_OCR_STATE = {"checked": False, "session": None, "keys": None, "input": None, "output": None, "error": None}
_ROOT = Path(__file__).resolve().parent.parent


def _ocr_asset_paths() -> tuple[Path, Path]:
    candidates = [_ROOT / "web" / "offline" / "ocr"]
    try:
        import sys
        meipass = getattr(sys, "_MEIPASS", None)
        if meipass:
            candidates.append(Path(meipass) / "web" / "offline" / "ocr")
    except Exception:
        pass
    for d in candidates:
        if (d / "rec.onnx").exists() and (d / "keys.txt").exists():
            return d / "rec.onnx", d / "keys.txt"
    return candidates[0] / "rec.onnx", candidates[0] / "keys.txt"


def _ocr_model():
    """Lazily load the bundled offline PP-OCRv6 recognition ONNX model.

    The same rec.onnx / keys.txt shipped for the browser WASM engine are used
    here via onnxruntime (CPU), so backend and offline mode recognise with the
    identical handwriting-enhanced model.  Returns the state dict or None.
    """
    if _OCR_STATE["checked"]:
        return _OCR_STATE if _OCR_STATE["session"] is not None else None
    with _OCR_LOCK:
        if not _OCR_STATE["checked"]:
            try:
                import onnxruntime as ort
                model_path, keys_path = _ocr_asset_paths()
                if not model_path.exists():
                    raise FileNotFoundError(str(model_path))
                sess = ort.InferenceSession(str(model_path), providers=["CPUExecutionProvider"])
                md = sess.get_modelmeta().custom_metadata_map or {}
                if md.get("character"):
                    chars = md["character"].split("\n")
                else:
                    chars = keys_path.read_text(encoding="utf-8").split("\n")
                _OCR_STATE.update({
                    "session": sess,
                    "keys": [""] + chars + [" "],
                    "input": sess.get_inputs()[0].name,
                    "output": sess.get_outputs()[0].name,
                })
            except Exception as e:
                _OCR_STATE["error"] = str(e)
                _OCR_STATE["session"] = None
            _OCR_STATE["checked"] = True
    return _OCR_STATE if _OCR_STATE["session"] is not None else None


def _first_text_char(text: str) -> str:
    text = "".join(str(text or "").split())
    if not text:
        return ""
    for ch in text:
        if ch.isalnum() or "\u4e00" <= ch <= "\u9fff":
            return ch
    return text[0]


def ocr_engine_info() -> dict:
    """Describe the local OCR engine (bundled PP-OCRv6 ONNX; Tesseract fallback)."""
    if _ocr_model() is not None:
        return {"available": True, "engine": "PP-OCRv6 (ONNX，手写增强)", "langs": "中文 / 英文 / 数字 / 欧洲拉丁扩展 / 希腊字母 / 日文假名（韩文与西里尔字母可手动填字）", "bundled": True}
    langs = _tesseract_langs()
    if langs:
        return {"available": True, "engine": "Tesseract", "langs": langs, "bundled": False}
    return {"available": False, "engine": None, "langs": "", "bundled": False}


def _ctc_decode(prob: np.ndarray, keys: list[str]) -> tuple[str, float]:
    """Greedy CTC decode of [T, C] probabilities using the PP-OCR dictionary."""
    idx = prob.argmax(axis=1)
    conf = prob.max(axis=1)
    text, scores, prev = [], [], -1
    for i, c in zip(idx.tolist(), conf.tolist()):
        if i != prev and i != 0:
            if i < len(keys):
                text.append(keys[i])
                scores.append(float(c))
        prev = i
    return "".join(text), (float(np.mean(scores)) if scores else 0.0)


def ocr_tile_rapid(gray: np.ndarray) -> tuple[str | None, float | None]:
    """Recognise a single character tile with the bundled PP-OCRv6 ONNX model."""
    st = _ocr_model()
    if st is None:
        return None, None
    try:
        g = np.asarray(gray)
        if g.ndim == 3:
            g = cv2.cvtColor(g, cv2.COLOR_BGR2GRAY)
        h, w = g.shape[:2]
        if h < 6 or w < 6:
            return None, None
        blur = cv2.GaussianBlur(g, (3, 3), 0)
        thr, _ = cv2.threshold(blur, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
        ink = blur < float(thr)
        if float(ink.mean()) > 0.55:
            ink = ~ink
            g = 255 - g
        ys, xs = np.where(ink)
        if len(xs) < 3:
            return None, None
        y0, y1, x0, x1 = int(ys.min()), int(ys.max()), int(xs.min()), int(xs.max())
        crop = g[y0:y1 + 1, x0:x1 + 1]
        bh, bw = crop.shape
        side = max(bh, bw)
        pad = max(8, int(round(side * 0.18)))
        canvas = np.full((side + 2 * pad, side + 2 * pad), 255, dtype=np.uint8)
        oy = (canvas.shape[0] - bh) // 2
        ox = (canvas.shape[1] - bw) // 2
        canvas[oy:oy + bh, ox:ox + bw] = crop
        # PP-OCR rec expects height 48; a square padded tile works best for single glyphs.
        img48 = cv2.resize(canvas, (48, 48), interpolation=cv2.INTER_LINEAR)
        rgb = cv2.cvtColor(img48, cv2.COLOR_GRAY2RGB).astype(np.float32) / 255.0
        rgb = (rgb - 0.5) / 0.5
        tensor = rgb.transpose(2, 0, 1)[None, :, :, :]
        with _OCR_LOCK:
            out = st["session"].run([st["output"]], {st["input"]: tensor})[0]
        pred = np.asarray(out)[0].astype(np.float64)  # [T, C]
        # The exported PaddleOCR ONNX graph already ends with softmax; only
        # normalise when the output looks like raw logits.
        row_sums = pred.sum(axis=1)
        if float(pred.min()) < -1e-4 or float(np.median(row_sums)) < 0.9 or float(np.median(row_sums)) > 1.1:
            pred = pred - pred.max(axis=1, keepdims=True)
            pred = np.exp(pred)
            pred = pred / np.maximum(1e-9, pred.sum(axis=1, keepdims=True))
        text, conf = _ctc_decode(pred, st["keys"])
        ch = _first_text_char(text)
        if not ch:
            return None, None
        return ch, conf
    except Exception:
        return None, None


@lru_cache(maxsize=1)
def _tesseract_langs() -> str | None:
    try:
        out = subprocess.run(["tesseract", "--list-langs"], capture_output=True, text=True, timeout=10)
    except Exception:
        return None
    if out.returncode != 0:
        return None
    langs = set(out.stdout.split())
    chosen = [l for l in ("chi_sim", "eng") if l in langs]
    if not chosen and langs:
        chosen = [sorted(langs)[0]]
    return "+".join(chosen) if chosen else None


def ocr_tile(gray: np.ndarray) -> tuple[str | None, float | None]:
    ch, conf = ocr_tile_rapid(gray)
    if ch:
        return ch, conf
    langs = _tesseract_langs()
    if not langs:
        return None, None
    try:
        h, w = gray.shape
        scale = max(1.0, 160.0 / max(h, 1))
        if scale > 1:
            gray = cv2.resize(gray, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_CUBIC)
        _, bw = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
        bw = cv2.copyMakeBorder(bw, 24, 24, 24, 24, cv2.BORDER_CONSTANT, value=255)
        with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as f:
            tmp = f.name
        cv2.imwrite(tmp, bw)
        res = subprocess.run(
            ["tesseract", tmp, "stdout", "-l", langs, "--psm", "10"],
            capture_output=True, text=True, timeout=25,
        )
        Path(tmp).unlink(missing_ok=True)
        text = "".join(ch for ch in res.stdout if not ch.isspace())
        if text:
            return text[0], None
    except Exception:
        pass
    return None, None


def _grid_tiles(w: int, h: int, rows: int, cols: int, margin: float = 0.05):
    tiles = []
    idx = 0
    for r in range(rows):
        for c in range(cols):
            x0 = int(c * w / cols)
            x1 = int((c + 1) * w / cols)
            y0 = int(r * h / rows)
            y1 = int((r + 1) * h / rows)
            mx = int((x1 - x0) * margin)
            my = int((y1 - y0) * margin)
            tiles.append({"index": idx, "bbox": [x0 + mx, y0 + my, x1 - mx, y1 - my]})
            idx += 1
    return tiles


def _auto_tiles(gray: np.ndarray):
    h, w = gray.shape[:2]
    blur = cv2.GaussianBlur(gray, (5, 5), 0)
    _, bw = cv2.threshold(blur, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    if float((bw > 0).mean()) > 0.5:
        bw = 255 - bw
    k = max(3, int(min(h, w) / 80) | 1)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k * 2 + 1, k * 2 + 1))
    dil = cv2.dilate(bw, kernel, iterations=1)
    num, labels, stats, _ = cv2.connectedComponentsWithStats(dil, 8)
    boxes = []
    for i in range(1, num):
        x, y, bwid, bhei, area = stats[i]
        if area < 0.0004 * w * h:
            continue
        if bwid > 0.92 * w or bhei > 0.92 * h:
            continue
        # trim the dilation padding a bit
        pad = int(k * 1.2)
        x0 = max(0, x - pad)
        y0 = max(0, y - pad)
        x1 = min(w, x + bwid + pad)
        y1 = min(h, y + bhei + pad)
        boxes.append([int(x0), int(y0), int(x1), int(y1)])
    # sort roughly row by row
    boxes.sort(key=lambda b: (int((b[1] + b[3]) / 2 / max(h * 0.08, 1)), b[0]))
    return [{"index": i, "bbox": b} for i, b in enumerate(boxes)]


def segment_image(img, rows: int | None = None, cols: int | None = None,
                  template: str | None = None, use_ocr: bool = False) -> dict:
    h, w = img.shape[:2]
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    if rows and cols and rows > 0 and cols > 0:
        tiles = _grid_tiles(w, h, int(rows), int(cols))
        source = "grid"
    else:
        tiles = _auto_tiles(gray)
        source = "auto"
    template = (template or "").strip()
    for t in tiles:
        x0, y0, x1, y1 = t["bbox"]
        t["char"] = None
        t["method"] = None
        if template and t["index"] < len(template):
            t["char"] = template[t["index"]]
            t["method"] = "template"
        elif use_ocr:
            crop = gray[max(0, y0):y1, max(0, x0):x1]
            ch, conf = ocr_tile(crop)
            t["char"] = ch
            t["confidence"] = conf
            t["method"] = "ocr" if ch else None
            if ch:
                t["ocr_engine"] = ocr_engine_info().get("engine")
    return {"width": w, "height": h, "segmentation": source, "tiles": tiles}


def trace_tile(gray: np.ndarray, pad: float = 0.04) -> list[list[list[float]]]:
    """Trace a cropped grayscale tile to normalised y-up contours (with holes)."""
    h, w = gray.shape[:2]
    if h < 4 or w < 4:
        return []
    blur = cv2.GaussianBlur(gray, (3, 3), 0)
    _, bw = cv2.threshold(blur, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    if float((bw > 0).mean()) > 0.55:
        bw = 255 - bw
    # remove dust
    n, labels, stats, _ = cv2.connectedComponentsWithStats(bw, 8)
    for i in range(1, n):
        if stats[i, cv2.CC_STAT_AREA] < 8:
            bw[labels == i] = 0
    contours, hier = cv2.findContours(bw, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
    if not contours or hier is None:
        return []
    hier = hier[0]
    max_area = max(cv2.contourArea(c) for c in contours) or 1.0
    out = []
    for i, c in enumerate(contours):
        area = cv2.contourArea(c)
        if area < max(6.0, max_area * 0.012):
            continue
        eps = 0.0016 * cv2.arcLength(c, True)
        approx = cv2.approxPolyDP(c, eps, True).reshape(-1, 2)
        if len(approx) < 3:
            continue
        pts = [[float(x) / w, 1.0 - float(y) / h] for x, y in approx]
        is_hole = hier[i][3] != -1
        a = signed_area(pts)
        # outer: clockwise (negative), hole: counter-clockwise (positive)
        if (not is_hole and a > 0) or (is_hole and a < 0):
            pts.reverse()
        out.append(pts)
    if not out:
        return []
    return fit_contours_to_box(out, (pad, pad, 1 - pad, 1 - pad))


def trace_region(img, bbox) -> list[list[list[float]]]:
    x0, y0, x1, y1 = [int(v) for v in bbox]
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    crop = gray[max(0, y0):min(gray.shape[0], y1), max(0, x0):min(gray.shape[1], x1)]
    return trace_tile(crop)


def save_upload(project_dir: Path, data: bytes) -> str:
    """Persist uploaded photo; returns image_id."""
    image_id = "img_" + uuid.uuid4().hex[:10]
    d = project_dir / "uploads"
    d.mkdir(parents=True, exist_ok=True)
    (d / f"{image_id}.bin").write_bytes(data)
    return image_id


def load_upload(project_dir: Path, image_id: str) -> bytes | None:
    if not image_id or not image_id.startswith("img_") or "/" in image_id or ".." in image_id:
        return None
    p = project_dir / "uploads" / f"{image_id}.bin"
    return p.read_bytes() if p.exists() else None