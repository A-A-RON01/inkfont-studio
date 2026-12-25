"""Extract glyph outlines from a system fallback font (via fontTools)."""
from __future__ import annotations

import math

from fontTools.pens.basePen import decomposeQuadraticSegment
from fontTools.pens.recordingPen import DecomposingRecordingPen
from fontTools.ttLib import TTCollection, TTFont

from .config import find_fallback_font


def _sample_quad(p0, p1, p2, steps=6):
    out = []
    for i in range(1, steps + 1):
        t = i / steps
        mt = 1 - t
        x = mt * mt * p0[0] + 2 * mt * t * p1[0] + t * t * p2[0]
        y = mt * mt * p0[1] + 2 * mt * t * p1[1] + t * t * p2[1]
        out.append([x, y])
    return out


def _sample_cubic(p0, p1, p2, p3, steps=8):
    out = []
    for i in range(1, steps + 1):
        t = i / steps
        mt = 1 - t
        x = mt**3 * p0[0] + 3 * mt * mt * t * p1[0] + 3 * mt * t * t * p2[0] + t**3 * p3[0]
        y = mt**3 * p0[1] + 3 * mt * mt * t * p1[1] + 3 * mt * t * t * p2[1] + t**3 * p3[1]
        out.append([x, y])
    return out


def flatten_recording(ops) -> list[list[list[float]]]:
    """Flatten fontTools pen recording ops to polygon contours."""
    contours: list[list[list[float]]] = []
    cur: list[list[float]] = []
    last = None
    for op, args in ops:
        if op == "moveTo":
            if cur:
                contours.append(cur)
            last = args[0]
            cur = [[float(last[0]), float(last[1])]]
        elif op == "lineTo":
            p = args[0]
            cur.append([float(p[0]), float(p[1])])
            last = p
        elif op == "curveTo":
            pts = list(args)
            for i in range(0, len(pts) - 2, 3):
                c1, c2, p3 = pts[i], pts[i + 1], pts[i + 2]
                cur.extend(_sample_cubic(last, c1, c2, p3))
                last = p3
        elif op == "qCurveTo":
            pts = list(args)
            try:
                segs = decomposeQuadraticSegment(pts)
            except Exception:
                segs = []
            for ctrl, end in segs:
                if ctrl is None:
                    cur.append([float(end[0]), float(end[1])])
                else:
                    cur.extend(_sample_quad(last, ctrl, end))
                last = end
        elif op in ("closePath", "endPath"):
            if cur:
                # drop duplicated closing point
                if len(cur) > 1 and cur[0] == cur[-1]:
                    cur.pop()
                if len(cur) >= 3:
                    contours.append(cur)
            cur = []
            last = None
    if len(cur) >= 3:
        contours.append(cur)
    return contours


def _choose_face_index(path: str) -> int:
    """For TTC collections prefer the Simplified Chinese face when present.

    Noto Sans/Serif CJK collections put the JP face at index 0 and the SC face
    at index 2.  Loading face 0 would emit Japanese glyph variants for some
    simplified characters, so we scan face names for an SC/CN/GB marker.
    """
    if not str(path).lower().endswith((".ttc", ".otc")):
        return 0
    try:
        col = TTCollection(path, lazy=True)
        for i, f in enumerate(col.fonts):
            names = f["name"]
            fam = f"{names.getDebugName(1) or ''} {names.getDebugName(4) or ''}"
            if any(tag in fam for tag in (" CJK SC", " SC", " CN", "Simplified", "GB")):
                return i
    except Exception:
        pass
    return 0


class FallbackFont:
    def __init__(self, path: str | None = None):
        self.path = path or find_fallback_font()
        self.font = None
        self.cmap = {}
        self.upm = 1000
        self.glyphset = None
        self.face_index = 0
        self._collection = None
        self._cache: dict[str, list | None] = {}
        if self.path:
            try:
                self.face_index = _choose_face_index(self.path)
                if self.face_index > 0:
                    self._collection = TTCollection(self.path, lazy=True)
                    self.font = self._collection.fonts[self.face_index]
                else:
                    self.font = TTFont(self.path, fontNumber=0, lazy=True)
                self.cmap = self.font.getBestCmap() or {}
                self.upm = int(self.font["head"].unitsPerEm) or 1000
                self.glyphset = self.font.getGlyphSet()
            except Exception:
                self.font = None

    @property
    def available(self) -> bool:
        return self.font is not None

    def has_char(self, ch: str) -> bool:
        return ord(ch) in self.cmap if self.font is not None else False

    def raw_contours(self, ch: str):
        """Contours in em-normalised coordinates (1.0 == one em), y up."""
        if self.font is None:
            return None
        if ch in self._cache:
            return self._cache[ch]
        name = self.cmap.get(ord(ch))
        if not name or name not in self.glyphset:
            self._cache[ch] = None
            return None
        try:
            pen = DecomposingRecordingPen(self.glyphset)
            self.glyphset[name].draw(pen)
            contours = flatten_recording(pen.value)
            s = 1.0 / float(self.upm)
            contours = [[[p[0] * s, p[1] * s] for p in c] for c in contours]
        except Exception:
            contours = None
        self._cache[ch] = contours
        return contours


_fallback_singleton: FallbackFont | None = None
_fallback_path: str | None = None


def get_fallback(path: str | None = None) -> FallbackFont:
    global _fallback_singleton, _fallback_path
    p = path or find_fallback_font()
    if _fallback_singleton is None or _fallback_path != p:
        _fallback_singleton = FallbackFont(p)
        _fallback_path = p
    return _fallback_singleton