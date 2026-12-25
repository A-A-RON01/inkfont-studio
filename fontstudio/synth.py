"""Radical / IDS-based Chinese glyph synthesis.

Idea
----
The user writes a handful of radicals / components (e.g. 氵 as "left",
艹 as "top", 女 as "default").  For every other character we look up its
IDS decomposition (e.g. 好 = ⿰女 子), recursively lay out the components in
position-specific boxes, and reuse the *position-tagged* component variant
when one exists (氵-left ≠ 氵-right).  Missing components fall back to the
system font if hybrid mode is allowed.
"""
from __future__ import annotations

from collections import Counter

from . import storage
from .fallback import get_fallback
from .ids_data import DB, Leaf, OP_POSITIONS, iter_leaves
from .strokes import fit_contours_to_box, variant_contours

# Layout templates: list of boxes (x0, y0, x1, y1) in font-normalised coords,
# one per child; order matches the IDS operator's operand order.
LAYOUTS = {
    "⿰": [(0.02, 0.05, 0.49, 0.95), (0.51, 0.05, 0.98, 0.95)],
    "⿱": [(0.05, 0.52, 0.95, 0.98), (0.05, 0.02, 0.95, 0.48)],
    "⿲": [(0.02, 0.05, 0.335, 0.95), (0.3325, 0.05, 0.6675, 0.95), (0.665, 0.05, 0.98, 0.95)],
    "⿳": [(0.05, 0.68, 0.95, 0.98), (0.05, 0.35, 0.95, 0.66), (0.05, 0.02, 0.95, 0.32)],
    "⿴": [(0.02, 0.02, 0.98, 0.98), (0.17, 0.17, 0.83, 0.83)],
    "⿵": [(0.02, 0.02, 0.98, 0.98), (0.17, 0.04, 0.83, 0.70)],
    "⿶": [(0.02, 0.02, 0.98, 0.98), (0.17, 0.30, 0.83, 0.96)],
    "⿷": [(0.02, 0.02, 0.98, 0.98), (0.28, 0.12, 0.96, 0.88)],
    "⿸": [(0.02, 0.02, 0.98, 0.98), (0.28, 0.06, 0.96, 0.80)],
    "⿹": [(0.02, 0.02, 0.98, 0.98), (0.04, 0.06, 0.72, 0.80)],
    "⿺": [(0.02, 0.02, 0.98, 0.98), (0.24, 0.22, 0.96, 0.94)],
    "⿻": [(0.05, 0.05, 0.95, 0.95), (0.05, 0.05, 0.95, 0.95)],
}
TOP_BOX = (0.01, 0.01, 0.99, 0.99)

# Writing a full base character can stand in for its radical form.  Example:
# the user writes 水 once; characters whose IDS uses 氵 (江, 河, 清 ...) borrow
# 水's hand glyph and automatically squeeze/shear it into the left-position box.
RADICAL_EQUIVALENTS = {
    "氵": ["水"], "忄": ["心"], "扌": ["手"], "讠": ["言"], "亻": ["人"],
    "犭": ["犬"], "钅": ["金"], "饣": ["食"], "纟": ["糸"], "灬": ["火"],
    "爫": ["爪"], "⺗": ["心"], "⺘": ["手"], "⺡": ["水"], "⺨": ["犬"],
    "⻊": ["足"], "⺮": ["竹"],
    # traditional radical forms in IDS data -> simplified base characters
    "飠": ["食"], "糹": ["糸"], "釒": ["金"], "車": ["车"], "馬": ["马"],
    "門": ["门"], "貝": ["贝"], "見": ["见"], "頁": ["页"], "魚": ["鱼"],
    "鳥": ["鸟"], "龍": ["龙"], "風": ["风"], "韋": ["韦"],
}


def _user_variants(project: dict, ch: str) -> list[dict]:
    g = project.get("glyphs", {}).get(ch)
    if not g:
        return []
    return [v for v in g.get("variants", []) if v.get("source") != "system"]


def _has_hand(project: dict, ch: str) -> bool:
    return any(not v.get("auto") for v in _user_variants(project, ch))


def pick_component_variant(project: dict, comp: str, position: str | None, allow_auto=False):
    """Pick a component variant for a given position.

    Priority: exact position tag -> 'default' tag -> an untagged hand glyph.
    """
    variants = _user_variants(project, comp)
    if not allow_auto:
        manual = [v for v in variants if not v.get("auto")]
        if manual:
            variants = manual
    if not variants:
        return None
    if position:
        for v in variants:
            if v.get("position") == position:
                return v
    for v in variants:
        if v.get("position") in ("default", None, ""):
            return v
    return variants[0]


def _render_leaf(project, ch, position, box, allow_system, fallback, out_meta, depth):
    v = pick_component_variant(project, ch, position)
    borrowed_from = None
    if v is None:
        # Borrow the base character's handwritten glyph for a radical form,
        # e.g. write 水 once -> 氵 leaves in 江/河/清.
        for base in RADICAL_EQUIVALENTS.get(ch, []):
            cand = pick_component_variant(project, base, position)
            if cand is not None:
                v = cand
                borrowed_from = base
                break
    if v is not None:
        c = variant_contours(v)
        if c:
            out_meta.append({
                "char": ch, "position": position, "source": "user", "variant": v.get("id"),
                "used_char": borrowed_from or ch, "used_position": v.get("position", "default"),
                "auto_form": (v.get("position", "default") != position),
                "borrowed": bool(borrowed_from),
            })
            return fit_contours_to_box(c, box)
    if allow_system and fallback is not None and fallback.available and fallback.has_char(ch):
        c = fallback.raw_contours(ch)
        if c:
            out_meta.append({"char": ch, "position": position, "source": "system", "auto_form": True})
            return fit_contours_to_box(c, box)
    raise LookupError(f"missing component {ch!r} at {position!r}")


def _render_node(project, node, box, position, allow_system, fallback, out_meta, depth, seen):
    if depth > 10:
        raise LookupError("IDS recursion too deep")
    if isinstance(node, Leaf):
        return _render_leaf(project, node.char, position, box, allow_system, fallback, out_meta, depth)
    op = node.op
    boxes = LAYOUTS.get(op)
    if not boxes or len(boxes) != len(node.children):
        raise LookupError(f"unsupported IDS operator {op}")
    positions = OP_POSITIONS.get(op, ["other"] * len(node.children))
    contours = []
    for i, child in enumerate(node.children):
        if isinstance(child, Leaf) and child.char in seen:
            raise LookupError("cyclic IDS")
        child_seen = seen | ({child.char} if isinstance(child, Leaf) else set())
        contours.extend(_render_node(project, child, boxes[i], positions[i], allow_system, fallback, out_meta, depth + 1, child_seen))
    return contours


def synthesize_variant(project: dict, ch: str, allow_system: bool = False, fallback=None):
    """Return an auto variant dict (not yet saved) or None if it cannot be built.

    Result: {"source": "component"|"hybrid", "contours": [...], "auto": True,
             "leaves": [...]}
    """
    node = DB.tree(ch)
    if node is None:
        return None
    fb = fallback or get_fallback(project.get("settings", {}).get("fallback_font"))
    meta: list[dict] = []
    try:
        contours = _render_node(project, node, TOP_BOX, None, allow_system, fb, meta, 0, {ch})
    except LookupError as e:
        return {"error": str(e), "missing": _missing_from_error(str(e))}
    if not contours:
        return None
    src = "hybrid" if any(m["source"] == "system" for m in meta) else "component"
    return {"source": src, "contours": contours, "auto": True, "leaves": meta}


def _missing_from_error(msg: str):
    # "missing component 'X' at 'left'"
    try:
        part = msg.split("missing component ", 1)[1]
        ch = part.split(" ", 1)[0].strip("'\"")
        pos = part.split(" at ", 1)[1].strip("'\"") if " at " in part else ""
        return {"char": ch, "position": pos}
    except Exception:
        return None


def synthesize_into_project(project: dict, chars: list[str], allow_system: bool = False) -> dict:
    """Compute + store auto variants for the given chars.

    Never overwrites hand-written variants. Existing auto variants are refreshed.
    """
    fb = get_fallback(project.get("settings", {}).get("fallback_font"))
    stats = {"requested": len(chars), "synthesized": 0, "hybrid": 0, "skipped_hand": 0,
             "failed": 0, "missing_components": Counter(), "examples": []}
    for ch in chars:
        if not ch or len(ch) != 1:
            continue
        if _has_hand(project, ch):
            stats["skipped_hand"] += 1
            continue
        res = synthesize_variant(project, ch, allow_system, fb)
        if not res:
            stats["failed"] += 1
            continue
        if res.get("error"):
            stats["failed"] += 1
            m = res.get("missing")
            if m:
                stats["missing_components"][(m["char"], m["position"])] += 1
            continue
        # remove previous auto variants
        g = project["glyphs"].get(ch)
        if g:
            g["variants"] = [v for v in g["variants"] if not v.get("auto")]
        v = storage.add_variant(project, ch, {
            "source": res["source"], "contours": res["contours"], "auto": True,
            "note": "IDS radical synthesis",
        })
        v["leaves"] = res.get("leaves", [])
        stats["synthesized"] += 1
        if res["source"] == "hybrid":
            stats["hybrid"] += 1
        if len(stats["examples"]) < 12:
            stats["examples"].append({"char": ch, "source": res["source"]})
    stats["missing_components"] = [
        {"char": c, "position": p, "count": n}
        for (c, p), n in stats["missing_components"].most_common(30)
    ]
    return stats


def explain_char(project: dict, ch: str) -> dict:
    """Return IDS tree + per-leaf component availability for UI."""
    node = DB.tree(ch)
    info = {"char": ch, "has_ids": node is not None, "has_hand": _has_hand(project, ch)}
    if node is None:
        return info
    leaves = []
    for leaf, pos in iter_leaves(node):
        av = pick_component_variant(project, leaf, pos)
        used_char = leaf
        borrowed = False
        if av is None:
            for base in RADICAL_EQUIVALENTS.get(leaf, []):
                cand = pick_component_variant(project, base, pos)
                if cand is not None:
                    av = cand
                    used_char = base
                    borrowed = True
                    break
        leaves.append({
            "char": leaf, "position": pos,
            "available": av is not None,
            "from_variant": av.get("id") if av else None,
            "from_position": av.get("position") if av else None,
            "from_char": used_char if av else None,
            "borrowed": borrowed,
            "auto_form": bool(av is not None and av.get("position", "default") != pos),
            "equivalents": RADICAL_EQUIVALENTS.get(leaf, []),
        })
    info["leaves"] = leaves
    info["raw"] = DB.raw(ch)[:2]
    return info


def component_library(project: dict) -> list[dict]:
    """All characters usable as components, with their position tags."""
    out = []
    for ch, g in project.get("glyphs", {}).items():
        vs = [v for v in g.get("variants", []) if v.get("source") != "system"]
        if not vs:
            continue
        positions = sorted({v.get("position", "default") for v in vs})
        out.append({"char": ch, "variants": len(vs), "positions": positions})
    out.sort(key=lambda x: (0 if "default" not in x["positions"] else 1, x["char"]))
    return out