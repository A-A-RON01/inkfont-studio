"""Character sets used by the font builder (latin / GB2312 / GBK / CJK)."""
from __future__ import annotations

from functools import lru_cache

CJK_RANGES = [
    (0x4E00, 0x9FFF),
    (0x3400, 0x4DBF),
    (0xF900, 0xFAFF),
    (0x20000, 0x2A6DF),
]


def is_cjk(ch: str) -> bool:
    if not ch:
        return False
    cp = ord(ch)
    return any(a <= cp <= b for a, b in CJK_RANGES)


@lru_cache(maxsize=8)
def _gb2312() -> tuple[str, ...]:
    out = []
    for hi in range(0xA1, 0xF8):
        for lo in range(0xA1, 0xFF):
            try:
                ch = bytes([hi, lo]).decode("gb2312")
            except UnicodeDecodeError:
                continue
            out.append(ch)
    return tuple(dict.fromkeys(out))


@lru_cache(maxsize=8)
def _gbk() -> tuple[str, ...]:
    out = []
    for hi in range(0x81, 0xFF):
        for lo in list(range(0x40, 0x7F)) + list(range(0x80, 0xFF)):
            try:
                ch = bytes([hi, lo]).decode("gbk")
            except UnicodeDecodeError:
                continue
            out.append(ch)
    return tuple(dict.fromkeys(out))


@lru_cache(maxsize=8)
def _cjk() -> tuple[str, ...]:
    return tuple(chr(cp) for cp in range(0x4E00, 0xA000))


@lru_cache(maxsize=8)
def _latin() -> tuple[str, ...]:
    chars = [chr(cp) for cp in range(0x20, 0x7F)]
    chars += [chr(cp) for cp in range(0xA0, 0x100)]
    chars += list("–—‘’“”…•·€£¥©®™°±×÷")
    return tuple(dict.fromkeys(chars))


@lru_cache(maxsize=8)
def _kana() -> tuple[str, ...]:
    chars = [chr(cp) for cp in range(0x3041, 0x3097)]  # Hiragana
    chars += [chr(cp) for cp in range(0x30A1, 0x30FB)]  # Katakana
    chars += list("ー・")
    return tuple(dict.fromkeys(chars))


@lru_cache(maxsize=8)
def _cjk_punct() -> tuple[str, ...]:
    out = [chr(cp) for cp in range(0x3000, 0x3040)]
    out += [chr(cp) for cp in range(0xFF00, 0xFFF0)]
    out += list("《》「」『』【】〈〉〔〕～")
    return tuple(dict.fromkeys(out))


CHARSET_NAMES = {
    "latin": "拉丁字母 / 数字 / 标点（ASCII + Latin-1）",
    "cjk_punct": "中日韩标点",
    "kana": "日文假名（平假名 + 片假名）",
    "gb2312": "GB2312（6763 汉字 + 符号）",
    "gbk": "GBK（21886 汉字 + 符号）",
    "cjk": "CJK 统一汉字（U+4E00–U+9FFF，20992 字）",
    "all": "全部（Latin + GBK + CJK）",
}


@lru_cache(maxsize=16)
def get_charset(name: str) -> tuple[str, ...]:
    name = (name or "gb2312").lower()
    if name == "latin":
        return _latin()
    if name == "cjk_punct":
        return _cjk_punct()
    if name == "kana":
        return _kana()
    if name == "gb2312":
        return tuple(dict.fromkeys(_gb2312() + _latin() + _cjk_punct()))
    if name == "gbk":
        return tuple(dict.fromkeys(_gbk() + _latin() + _cjk_punct()))
    if name == "cjk":
        return tuple(dict.fromkeys(_cjk() + _cjk_punct()))
    if name == "all":
        return tuple(dict.fromkeys(_latin() + _cjk_punct() + _gbk() + _cjk()))
    # unknown -> treat as custom literal string
    return tuple(dict.fromkeys(name))


def charset_info() -> list[dict]:
    out = []
    for k, desc in CHARSET_NAMES.items():
        try:
            n = len(get_charset(k))
        except Exception:
            n = 0
        out.append({"id": k, "desc": desc, "count": n})
    return out