import math

from fontstudio.strokes import (
    apply_variant_transform, bounds, contours_from_strokes, signed_area,
    stroke_to_polygon, variant_contours,
)


def _line(y=0.5, p=0.5, width=0.07):
    return {"width": width, "points": [[0.2, y, p], [0.5, y, p], [0.8, y, p]]}


def test_pressure_changes_stroke_width():
    thin = stroke_to_polygon(_line(p=0.1))
    thick = stroke_to_polygon(_line(p=0.95))
    bt, bk = bounds([thin]), bounds([thick])
    assert bt and bk
    assert (bk[3] - bk[1]) > (bt[3] - bt[1]) * 1.5
    # both are clockwise (negative signed area)
    assert signed_area(thin) < 0 and signed_area(thick) < 0


def test_single_point_stroke_and_contours_from_strokes():
    dot = stroke_to_polygon({"width": 0.08, "points": [[0.5, 0.5, 0.8]]})
    assert dot and len(dot) == 20
    assert signed_area(dot) < 0
    contours = contours_from_strokes([_line(), {"width": 0.05, "points": [[0.3, 0.3, 0.4]]}])
    assert len(contours) == 2


def test_transform_scale_translate_rotate():
    c = [[[0.1, 0.1], [0.3, 0.1], [0.3, 0.5], [0.1, 0.5]]]
    moved = apply_variant_transform(c, {"sx": 2.0, "sy": 1.0, "dx": 0.1, "dy": 0.0, "rot": 0})
    b = bounds(moved)
    assert abs((b[2] - b[0]) - 0.4) < 1e-6
    assert abs(b[0] + 0.2) < 1e-6  # (0.1-0.5)*2+0.5+0.1
    rot = apply_variant_transform([[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0]]], {"rot": 90})
    # rotation is around the glyph box centre (0.5, 0.5):
    # (0,0)->(1,0), (1,0)->(1,1), (1,1)->(0,1)
    assert abs(rot[0][0][0] - 1.0) < 1e-6 and abs(rot[0][0][1] - 0.0) < 1e-6
    assert abs(rot[0][1][0] - 1.0) < 1e-6 and abs(rot[0][1][1] - 1.0) < 1e-6
    assert abs(rot[0][2][0] - 0.0) < 1e-6 and abs(rot[0][2][1] - 1.0) < 1e-6


def test_variant_contours_uses_strokes_and_transform():
    v = {"strokes": [_line()], "contours": [], "transform": {"sx": 1.0, "sy": 1.0, "dx": 0.1, "dy": 0.0, "rot": 0}}
    c1 = variant_contours(v, with_transform=False)
    c2 = variant_contours(v, with_transform=True)
    b1, b2 = bounds(c1), bounds(c2)
    assert abs((b2[0] - b1[0]) - 0.1) < 1e-6
