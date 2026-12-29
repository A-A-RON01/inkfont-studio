"""Stroke -> outline conversion, pressure model and small geometry helpers.

All coordinates are normalised to the em square: x and y in [0, 1], y pointing
UP (font convention).  Front-end canvas coordinates (y down) are flipped by the
browser before they are sent to the API.
"""
from __future__ import annotations

import math

CAP_SEGMENTS = 6
MIN_PRESSURE_FACTOR = 0.38
MAX_PRESSURE_FACTOR = 1.45

# Direction-aware brush dynamics.
# A stroke is stored from start (起笔, t=0) to end (收笔, t=1).  Each model
# modulates the half-width along the stroke so that reversing the point order
# (笔画反向) really changes the rendered outline, not just the arrow badge.
BRUSH_PRESETS = {
    "pen":    {"name": "硬笔",   "head": 1.16, "tail": 0.88, "mid": 1.00},
    "brush":  {"name": "毛笔",   "head": 1.48, "tail": 0.44, "mid": 1.00},
    "marker": {"name": "马克笔", "head": 1.00, "tail": 1.00, "mid": 1.00},
}
BRUSH_NAMES = tuple(BRUSH_PRESETS)


def clean_brush(name) -> str:
    return name if name in BRUSH_PRESETS else "pen"


def direction_factor(t: float, brush: str = "pen") -> float:
    """Width multiplier along the stroke (t=0 start, t=1 end).

    pen   : slight 起笔/收笔 taper (default for tablets / Apple Pencil)
    brush : strong 起笔顿笔 (head) and 收笔出锋 (tail)
    marker: uniform width
    """
    preset = BRUSH_PRESETS.get(brush) or BRUSH_PRESETS["pen"]
    if brush == "marker":
        return 1.0
    t = clamp(float(t), 0.0, 1.0)
    # head bump decays quickly, then mild mid body, then taper toward the tail
    f = preset["mid"] + (preset["head"] - preset["mid"]) * (1.0 - t) ** 3 + (preset["tail"] - preset["mid"]) * (t ** 2)
    return clamp(f, 0.25, 1.8)


def clamp(v, lo, hi):
    return lo if v < lo else hi if v > hi else v


def pressure_factor(p: float) -> float:
    """Map raw pressure [0,1] to a stroke-width multiplier.

    A mouse / finger event usually reports 0.5, which maps to 1.0.
    Apple Pencil, S-Pen and Wacom pens report real pressure in [0,1].
    """
    return clamp(0.55 + 0.9 * clamp(p, 0.0, 1.0), MIN_PRESSURE_FACTOR, MAX_PRESSURE_FACTOR)


def signed_area(poly) -> float:
    a = 0.0
    n = len(poly)
    for i in range(n):
        x1, y1 = poly[i][0], poly[i][1]
        x2, y2 = poly[(i + 1) % n][0], poly[(i + 1) % n][1]
        a += x1 * y2 - x2 * y1
    return a * 0.5


def _clean_points(points, default_pressure=0.5):
    out = []
    if not isinstance(points, (list, tuple)):
        return out
    for p in points[:4096]:
        if isinstance(p, (list, tuple)) and len(p) >= 2:
            try:
                x = float(p[0])
                y = float(p[1])
                pr = float(p[2]) if len(p) > 2 and p[2] is not None else default_pressure
            except (TypeError, ValueError, OverflowError):
                continue
            if not (math.isfinite(x) and math.isfinite(y) and math.isfinite(pr)):
                continue
            out.append((clamp(x, -5.0, 6.0), clamp(y, -5.0, 6.0), clamp(pr, 0.0, 1.0)))
    return out


def stroke_to_polygon(stroke: dict, brush: str = "pen") -> list[list[float]] | None:
    """Convert one direction-aware, pressure-aware stroke into an outline.

    The ribbon half-width at each sample is
        base/2 * pressure_factor(p) * direction_factor(t, brush)
    where t is the position along the point order (0 = 起笔, 1 = 收笔).
    Round caps are scaled by the directional factor at each end too, so
    reversing a stroke visibly swaps the heavy entry and the tapered exit.
    The polygon is clockwise (negative signed area), ready for TrueType.
    """
    brush = clean_brush(brush)
    pts = _clean_points(stroke.get("points"))
    from .validation import clean_width
    base = clean_width(stroke.get("width", 0.07))
    if not pts:
        return None

    if len(pts) == 1:
        x, y, pr = pts[0]
        hw = 0.5 * base * pressure_factor(pr) * direction_factor(0.0, brush)
        poly = []
        for k in range(20):
            ang = -2 * math.pi * k / 20
            poly.append([x + hw * math.cos(ang), y + hw * math.sin(ang)])
        return poly

    n = len(pts)
    left, right = [], []
    angles = []
    for i, (x, y, pr) in enumerate(pts):
        t = i / max(1, n - 1)
        df = direction_factor(t, brush)
        if i == 0:
            dx, dy = pts[1][0] - x, pts[1][1] - y
        elif i == n - 1:
            dx, dy = x - pts[i - 1][0], y - pts[i - 1][1]
        else:
            dx, dy = pts[i + 1][0] - pts[i - 1][0], pts[i + 1][1] - pts[i - 1][1]
        ln = math.hypot(dx, dy)
        if ln < 1e-9:
            dx, dy, ln = 0.0, 1.0, 1.0
        tx, ty = dx / ln, dy / ln
        nx, ny = -ty, tx
        hw = 0.5 * base * pressure_factor(pr) * df
        left.append([x + nx * hw, y + ny * hw])
        right.append([x - nx * hw, y - ny * hw])
        angles.append(math.atan2(ny, nx))

    poly = [list(p) for p in left]

    # end cap: sweep clockwise from +normal to -normal (passes through tangent)
    a_end = angles[-1]
    ex, ey, ep = pts[-1]
    hw_end = 0.5 * base * pressure_factor(ep) * direction_factor(1.0, brush)
    for k in range(1, CAP_SEGMENTS):
        ang = a_end - math.pi * k / CAP_SEGMENTS
        poly.append([ex + hw_end * math.cos(ang), ey + hw_end * math.sin(ang)])

    poly.extend([list(p) for p in reversed(right)])

    # start cap: start at -normal, sweep clockwise through -tangent back to +normal
    a_start = angles[0]
    sx, sy, sp = pts[0]
    hw_start = 0.5 * base * pressure_factor(sp) * direction_factor(0.0, brush)
    for k in range(1, CAP_SEGMENTS):
        ang = a_start - math.pi - math.pi * k / CAP_SEGMENTS
        poly.append([sx + hw_start * math.cos(ang), sy + hw_start * math.sin(ang)])

    if signed_area(poly) > 0:
        poly.reverse()
    return poly


def contours_from_strokes(strokes: list[dict], brush: str = "pen") -> list[list[list[float]]]:
    brush = clean_brush(brush)
    out = []
    for s in strokes or []:
        try:
            poly = stroke_to_polygon(s, s.get("brush") or brush)
        except Exception:
            poly = None
        if poly and len(poly) >= 3:
            out.append(poly)
    return out


def bounds(contours: list) -> tuple[float, float, float, float] | None:
    xs, ys = [], []
    for c in contours or []:
        for pt in c:
            xs.append(pt[0])
            ys.append(pt[1])
    if not xs:
        return None
    return min(xs), min(ys), max(xs), max(ys)


def translate_contours(contours, dx, dy):
    return [[[p[0] + dx, p[1] + dy] for p in c] for c in contours]


def scale_contours(contours, sx, sy, cx=0.5, cy=0.5):
    return [[[cx + (p[0] - cx) * sx, cy + (p[1] - cy) * sy] for p in c] for c in contours]


def fit_contours_to_box(contours, box, padding=0.0):
    """Uniformly scale+centre contours so that their bbox fits inside box.

    box = (x0, y0, x1, y1) in normalised coords.
    """
    b = bounds(contours)
    if not b:
        return []
    x0, y0, x1, y1 = b
    w, h = max(x1 - x0, 1e-6), max(y1 - y0, 1e-6)
    bx0, by0, bx1, by1 = box
    bx0 += padding
    by0 += padding
    bx1 -= padding
    by1 -= padding
    bw, bh = max(bx1 - bx0, 1e-6), max(by1 - by0, 1e-6)
    s = min(bw / w, bh / h)
    ox = bx0 + (bw - w * s) / 2 - x0 * s
    oy = by0 + (bh - h * s) / 2 - y0 * s
    return [[[p[0] * s + ox, p[1] * s + oy] for p in c] for c in contours]


def apply_variant_transform(contours, tr: dict | None):
    """Apply user fine-tuning transform: scale, rotate (deg), translate."""
    if not tr or not contours:
        return contours
    from .validation import clean_transform
    tr = clean_transform(tr) or {}
    sx = tr.get("sx", 1.0)
    sy = tr.get("sy", 1.0)
    dx = tr.get("dx", 0.0)
    dy = tr.get("dy", 0.0)
    rot = math.radians(tr.get("rot", 0.0))
    if abs(sx - 1) < 1e-9 and abs(sy - 1) < 1e-9 and abs(dx) < 1e-9 and abs(dy) < 1e-9 and abs(rot) < 1e-9:
        return contours
    c, s = math.cos(rot), math.sin(rot)
    out = []
    for contour in contours:
        nc = []
        for x, y in contour:
            x = (x - 0.5) * sx
            y = (y - 0.5) * sy
            xr = x * c - y * s
            yr = x * s + y * c
            nc.append([xr + 0.5 + dx, yr + 0.5 + dy])
        out.append(nc)
    return out


def variant_contours(variant: dict, with_transform: bool = True):
    """Return true outline contours for a variant (hand strokes or stored contours)."""
    contours = variant.get("contours") or []
    if not contours and variant.get("strokes"):
        contours = contours_from_strokes(variant["strokes"], variant.get("brush", "pen"))
    if with_transform:
        contours = apply_variant_transform(contours, variant.get("transform"))
    return contours