"""Ideographic Description Sequence (IDS) data: parsing and queries.

The full dataset (ids.txt, derived from CHISE) is GPLv2-licensed and is NOT
bundled in this repository.  Run ``python scripts/download_ids.py`` to fetch
it, or set INKFONT_IDS_FILE.  A small hand-written sample (data/ids_sample.tsv)
is bundled so that the demo works out of the box.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

from .config import IDS_FILE, IDS_SAMPLE_FILE

# Ideographic description operators and their arity / positional slots
OP_ARITY = {
    "⿰": 2, "⿱": 2, "⿲": 3, "⿳": 3,
    "⿴": 2, "⿵": 2, "⿶": 2, "⿷": 2,
    "⿸": 2, "⿹": 2, "⿺": 2, "⿻": 2,
}
OP_POSITIONS = {
    "⿰": ["left", "right"],
    "⿱": ["top", "bottom"],
    "⿲": ["left", "middle", "right"],
    "⿳": ["top", "middle", "bottom"],
    "⿴": ["enclosing", "inside"],
    "⿵": ["enclosing", "inside"],
    "⿶": ["enclosing", "inside"],
    "⿷": ["enclosing", "inside"],
    "⿸": ["enclosing", "inside"],
    "⿹": ["enclosing", "inside"],
    "⿺": ["enclosing", "inside"],
    "⿻": ["overlay", "overlay"],
}
_CIRCLED = set("①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳")
_TAG_RE = re.compile(r"\[[A-Za-z]+\]$")


@dataclass
class Leaf:
    char: str
    kind: str = "leaf"


@dataclass
class Node:
    op: str
    children: list = field(default_factory=list)
    kind: str = "node"


def _parse_at(s: str, i: int):
    if i >= len(s):
        raise ValueError("unexpected end")
    c = s[i]
    if c in OP_ARITY:
        n = OP_ARITY[c]
        node = Node(c)
        j = i + 1
        for _ in range(n):
            child, j = _parse_at(s, j)
            node.children.append(child)
        return node, j
    if c in " \t[]()（）":
        raise ValueError("bad char")
    return Leaf(c), i + 1


def parse_ids(s: str):
    """Parse one IDS string into a Node tree, or return None."""
    if not s:
        return None
    s = _TAG_RE.sub("", s.strip())
    if not s:
        return None
    if any(c in _CIRCLED for c in s):
        return None
    if "？" in s or "?" in s or "&" in s:
        return None
    try:
        node, j = _parse_at(s, 0)
    except Exception:
        return None
    if j != len(s):
        return None
    return node


def tree_to_dict(node) -> dict:
    if isinstance(node, Leaf):
        return {"type": "leaf", "char": node.char}
    pos = OP_POSITIONS[node.op]
    return {
        "type": "node",
        "op": node.op,
        "children": [
            {"pos": pos[i] if i < len(pos) else "other", "node": tree_to_dict(c)}
            for i, c in enumerate(node.children)
        ],
    }


def iter_leaves(node, position=None):
    """Yield (leaf_char, immediate_position) for each leaf."""
    if isinstance(node, Leaf):
        yield node.char, position
        return
    pos = OP_POSITIONS[node.op]
    for i, child in enumerate(node.children):
        p = pos[i] if i < len(pos) else "other"
        yield from iter_leaves(child, p)


def _read(path: Path) -> dict[str, list[str]]:
    data: dict[str, list[str]] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line or line.startswith("#"):
            continue
        cols = line.split("\t")
        if len(cols) < 3:
            continue
        try:
            cp = int(cols[0].replace("U+", ""), 16)
            ch = chr(cp)
        except Exception:
            continue
        data[ch] = cols[2:]
    return data


class IDSDatabase:
    def __init__(self):
        self._raw: dict[str, list[str]] | None = None
        self._cache: dict[str, Node | None] = {}
        self.source: Path | None = None
        self.is_full = False

    def _ensure(self):
        if self._raw is not None:
            return
        path = IDS_FILE if IDS_FILE.exists() else IDS_SAMPLE_FILE
        self.source = path
        self.is_full = path == IDS_FILE
        self._raw = _read(path) if path.exists() else {}

    def raw(self, ch: str) -> list[str]:
        self._ensure()
        return self._raw.get(ch, [])

    def tree(self, ch: str):
        if ch in self._cache:
            return self._cache[ch]
        self._ensure()
        node = None
        for cand in self._raw.get(ch, []):
            node = parse_ids(cand)
            if node is not None:
                break
        self._cache[ch] = node
        return node

    def has_decomposition(self, ch: str) -> bool:
        return self.tree(ch) is not None

    def info(self, ch: str) -> dict:
        node = self.tree(ch)
        return {
            "char": ch,
            "has_ids": node is not None,
            "raw": self.raw(ch)[:3],
            "tree": tree_to_dict(node) if node else None,
        }

    def source_info(self) -> dict:
        self._ensure()
        return {
            "source": str(self.source) if self.source else None,
            "is_full": bool(self.is_full),
            "entries": len(self._raw or {}),
            "hint": None if self.is_full else
                    "当前使用内置样例字表（仅几十个汉字）。运行 python scripts/download_ids.py 下载完整 IDS 数据后可覆盖 GB2312/GBK 全部汉字。",
        }


DB = IDSDatabase()


def ids_info(ch: str) -> dict:
    return DB.info(ch)


def ids_source_info() -> dict:
    return DB.source_info()