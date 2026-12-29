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
def _latin_ext() -> tuple[str, ...]:
    """Latin-1 + Extended-A/B + Additional, covering most European Latin scripts."""
    chars = list(_latin())
    chars += [chr(cp) for cp in range(0x0100, 0x0250)]  # Latin Extended-A/B
    chars += [chr(cp) for cp in range(0x1E00, 0x1F00)]  # Latin Extended Additional
    chars += list("ŒœŠšŽžŸƒĲĳŉǄǅǆǇǈǉǊǋǌ")
    return tuple(dict.fromkeys(chars))


@lru_cache(maxsize=8)
def _cyrillic() -> tuple[str, ...]:
    chars = list(_latin())
    chars += [chr(cp) for cp in range(0x0400, 0x0530)]  # Cyrillic + Supplement
    chars += list("«»„“”‘’–—…")
    return tuple(dict.fromkeys(chars))


@lru_cache(maxsize=8)
def _greek() -> tuple[str, ...]:
    chars = list(_latin())
    chars += [chr(cp) for cp in range(0x0370, 0x0400)]  # Greek and Coptic
    return tuple(dict.fromkeys(chars))


@lru_cache(maxsize=8)
def _japanese() -> tuple[str, ...]:
    """Kana + JIS X 0208 characters (symbols, kana and 6,355 kanji) + Latin."""
    out = list(_latin()) + list(_kana()) + list(_cjk_punct())
    for hi in range(0xA1, 0xFF):
        for lo in range(0xA1, 0xFF):
            try:
                ch = bytes([hi, lo]).decode("euc_jp")
            except UnicodeDecodeError:
                continue
            out.append(ch)
    return tuple(dict.fromkeys(out))


@lru_cache(maxsize=8)
def _korean() -> tuple[str, ...]:
    """KS X 1001 common Hangul syllables (2,350) + modern jamo + Latin/punctuation."""
    out = list(_latin()) + list(_cjk_punct())
    out += [chr(cp) for cp in range(0x3131, 0x318F)]  # Hangul Compatibility Jamo
    for hi in range(0xB0, 0xC9):
        for lo in range(0xA1, 0xFF):
            try:
                ch = bytes([hi, lo]).decode("euc_kr")
            except UnicodeDecodeError:
                continue
            out.append(ch)
    return tuple(dict.fromkeys(out))


@lru_cache(maxsize=8)
def _european() -> tuple[str, ...]:
    return tuple(dict.fromkeys(_latin() + _latin_ext() + _greek() + _cyrillic() + _cjk_punct()))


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
    "latin_ext": "欧洲拉丁扩展（Latin-1 / Extended-A/B / Additional）",
    "cyrillic": "西里尔字母（俄语 / 乌克兰语 / 保加利亚语等）",
    "greek": "希腊字母",
    "japanese": "日语（平假名 / 片假名 / JIS X 0208 常用汉字）",
    "korean": "韩语（KS X 1001 常用音节 + 字母）",
    "european": "欧洲语言合集（拉丁扩展 + 希腊 + 西里尔）",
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
    if name == "latin_ext":
        return _latin_ext()
    if name == "cyrillic":
        return _cyrillic()
    if name == "greek":
        return _greek()
    if name == "japanese":
        return _japanese()
    if name == "korean":
        return _korean()
    if name == "european":
        return _european()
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