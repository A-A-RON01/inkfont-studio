#!/usr/bin/env python3
"""Rebuild web/i18n-data.js from HTML/JS UI strings, existing translations and
manual overrides (scripts/i18n_overrides.json).

- Preserves every existing reviewed translation and never overwrites an entry
  already present in overrides or previous dictionaries.
- Never adds single-character strings (so individual glyphs / radicals in the UI
  can never be swapped by language switching).
- Skips <script>, <style>, <code>, <pre>, <textarea> text content.
- New unreviewed strings are translated offline with Argos Translate + OpenCC
  when those packages are installed locally (optional; Latin tokens like TTF,
  WOFF, OCR, PNG, JSON, InkFont and {n} placeholders are protected).
"""
from __future__ import annotations

import json
import re
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
LANGS = ["zh-TW", "en", "ko", "es", "fr", "de", "ru"]
SKIP_TAGS = {"script", "style", "code", "pre", "textarea"}
PROTECT_TOKENS = [
    "InkFont Studio", "InkFont", "TTF", "WOFF", "PNG", "JSON", "OCR", "API", "SVG",
    "GB2312", "GBK", "IDS", "CJK", "AI", "URL", "HTTP", "https", "KB", "MB", "OpenType",
    ".txt", ".json", ".png", "Pangram", "pangram",
]


class UIExtractor(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.skip = 0
        self.skip_attr = False
        self.items: list[str] = []

    def handle_starttag(self, tag, attrs):
        if tag in SKIP_TAGS:
            self.skip += 1
            return
        if self.skip:
            return
        d = dict(attrs)
        cls = (d.get("class") or "")
        if "no-i18n" in cls.split() or tag in ("option",) and d.get("lang"):
            self.skip_attr = True
        for a in ("placeholder", "title", "aria-label", "alt"):
            v = d.get(a)
            if v and _is_ui_candidate(v):
                self.items.append(_norm(v))

    def handle_endtag(self, tag):
        if tag in SKIP_TAGS and self.skip:
            self.skip -= 1
        self.skip_attr = False

    def handle_data(self, data):
        if self.skip or self.skip_attr:
            return
        t = _norm(data)
        if _is_ui_candidate(t):
            self.items.append(t)


def _norm(s: str) -> str:
    return re.sub(r"\s+", " ", s or "").strip()


def _is_ui_candidate(t: str, allow_legacy: bool = False) -> bool:
    if not t:
        return False
    if not allow_legacy and not re.search(r"[\u4e00-\u9fff]", t):
        return False
    if len(t) < 2:
        return False
    # Skip embedded JSON / env configuration snippets.
    if '"glyphs"' in t or '"task"' in t or '"char"' in t and '"contours"' in t:
        return False
    if "INKFONT_AI_" in t:
        return False
    return True


def extract_js_tr(src: str) -> list[str]:
    out = []
    for m in re.finditer(r"\btr\(\s*'((?:[^'\\]|\\.)*)'", src):
        raw = m.group(1).replace("\\'", "'").replace("\\n", " ")
        t = _norm(raw)
        if _is_ui_candidate(t):
            out.append(t)
    return out


def protect(text: str):
    slots: list[str] = []
    t = text
    # Protect {0}, {1} etc. placeholders as well.
    def save_tok(tok: str) -> str:
        slots.append(tok)
        return f" QZXQ{len(slots) - 1}QXZ "

    t = re.sub(r"\{\d+\}", lambda m: save_tok(m.group(0)), t)
    for tok in sorted(PROTECT_TOKENS, key=len, reverse=True):
        if tok in t:
            t = t.replace(tok, save_tok(tok))
    return t, slots


def unprotect(text: str, slots: list[str]) -> str:
    out = text
    for i, tok in enumerate(slots):
        # Tolerate spacing inserted by MT around the synthetic token.
        pat = r"QZXQ\s*" + str(i) + r"\s*QXZ"
        out = re.sub(pat, tok, out, flags=re.I)
    return re.sub(r"\s{2,}", " ", out).strip()


def translate_missing(missing: list[str]) -> dict[str, dict[str, str]]:
    result: dict[str, dict[str, str]] = {s: {} for s in missing}
    import functools
    _orig_load = None
    try:
        import torch
        _orig_load = torch.load
        torch.load = functools.partial(_orig_load, weights_only=False)
        import argostranslate.translate as at
    except Exception as e:
        print(f"[i18n] Argos Translate unavailable ({e}); leaving new strings untranslated until overrides provided.")
        return result

    def tr_one(src: str, tgt: str) -> str:
        protected, slots = protect(src)
        try:
            out = at.translate(protected, "zh", "en") if tgt == "en" else at.translate(at.translate(protected, "zh", "en"), "en", tgt)
        except Exception:
            out = src
        out = unprotect(out, slots)
        # Fallback if placeholders were dropped.
        for ph in re.findall(r"\{\d+\}", src):
            if ph not in out:
                return ""
        return out

    try:
        import opencc
        cc = opencc.OpenCC("s2twp")
    except Exception:
        cc = None

    for i, s in enumerate(missing, 1):
        if cc:
            result[s]["zh-TW"] = cc.convert(s)
        else:
            result[s]["zh-TW"] = s
        for lg in ("en", "ko", "es", "fr", "de", "ru"):
            result[s][lg] = tr_one(s, lg)
        if i % 20 == 0:
            print(f"[i18n] translated {i}/{len(missing)} new strings")
    if _orig_load is not None:
        import torch
        torch.load = _orig_load
    return result


BAD_SUBSTRINGS = (
    "syria", "protest", "could not close", "temporary folder", "never better",
    "tagalog", "modelend", "kwangup", "twilight", "poignant", "qzxq", "qxz",
    "`", "mackerel", "backslides", "crunchs",
)
TECH_WORDS_OK = {
    "inkfont", "opentype", "apple", "pencil", "pointer", "events", "wacom", "latin",
    "extended", "ascii", "json", "png", "ttf", "woff", "ids", "ocr", "onnx", "wasm",
    "comfyui", "http", "https", "local", "canvas", "shift", "enter", "ctrl", "sans",
    "unicode", "cjk", "gb2312", "hanzi", "kana", "adain", "runtime", "spatial",
}


def _numbers_list(s: str) -> list[float]:
    t = re.sub(r"\{\d+\}", " ", s or "")
    t = re.sub(r"https?://\S+", " ", t)
    t = re.sub(r"U\+[0-9A-Fa-f]+", " ", t)
    vals = []
    for tok in re.findall(r"(?<![\w.])\d+(?:,\d{3})*(?:\.\d+)?", t):
        try:
            vals.append(float(tok.replace(",", "")))
        except ValueError:
            pass
    return vals


def placeholders_ok(src: str, val: str) -> bool:
    return sorted(re.findall(r"\{\d+\}", src)) == sorted(re.findall(r"\{\d+\}", val))


def numbers_ok(src: str, val: str) -> bool:
    clean_src = re.sub(r"\{\d+\}", " ", src or "")
    s_vals = _numbers_list(src)
    v_vals = _numbers_list(val)
    allowed = list(s_vals)
    for m in re.finditer(r"(\d+(?:\.\d+)?)\s*万", clean_src):
        allowed.append(float(m.group(1)) * 10000.0)
    for ch, num in (("一", 1.0), ("二", 2.0), ("两", 2.0), ("三", 3.0), ("四", 4.0),
                    ("五", 5.0), ("六", 6.0), ("七", 7.0), ("八", 8.0), ("九", 9.0),
                    ("十", 10.0), ("半", 0.5)):
        if ch in clean_src:
            allowed.append(num)
    def has_num(pool, target):
        return any(abs(a - target) < 1e-6 for a in pool)
    for v in v_vals:
        if not has_num(allowed, v):
            return False
    for s_v in set(s_vals):
        if not has_num(v_vals, s_v) and not has_num(v_vals, s_v * 10000.0):
            return False
    return True


def quality_ok(src: str, val: str, lg: str) -> bool:
    if not isinstance(val, str) or not val.strip():
        return False
    v = val.strip()
    low = v.lower()
    if any(b in low for b in BAD_SUBSTRINGS):
        return False
    if re.search(r"%[sd]", v) and not re.search(r"%[sd]", src):
        return False
    if not placeholders_ok(src, v) or not numbers_ok(src, v):
        return False
    s_len = len(re.sub(r"\s+", "", src))
    v_len = len(re.sub(r"\s+", "", v))
    if s_len >= 8 and lg != "zh-TW":
        if v_len < s_len * 0.25 or v_len > s_len * 3.5 + 30:
            return False
    if lg == "ko":
        for w in re.findall(r"[A-Za-z]{5,}", v):
            if w.lower() not in TECH_WORDS_OK:
                return False
    return True


def to_zh_tw(src: str) -> str:
    try:
        import opencc
        cc = opencc.OpenCC("s2twp")
        out = cc.convert(src)
    except Exception:
        out = src
    return out.replace("引數", "參數")


def main() -> None:
    data_js = (WEB / "i18n-data.js").read_text(encoding="utf-8")
    prefix = data_js.split("window.InkI18nData =", 1)[0]
    obj = json.loads(data_js.split("window.InkI18nData =", 1)[1].strip().rstrip(";"))

    old_sources = [s for s in obj.get("sources", []) if _is_ui_candidate(s, allow_legacy=True) and s != "共"]
    old_langs = obj.get("langs", {})

    html_src = (WEB / "index.html").read_text(encoding="utf-8")
    ex = UIExtractor()
    ex.feed(html_src)
    found = list(ex.items)
    for jsname in ("app.js", "studio-tools.js"):
        found.extend(extract_js_tr((WEB / jsname).read_text(encoding="utf-8")))

    overrides_path = ROOT / "scripts" / "i18n_overrides.json"
    overrides = json.loads(overrides_path.read_text(encoding="utf-8")) if overrides_path.exists() else {}
    en_reviewed_path = ROOT / "scripts" / "i18n_en_reviewed.json"
    en_reviewed = json.loads(en_reviewed_path.read_text(encoding="utf-8")) if en_reviewed_path.exists() else {}

    ordered: list[str] = []
    seen: set[str] = set()
    for s in old_sources + found + list(overrides.keys()) + list(en_reviewed.keys()):
        s = _norm(s)
        if _is_ui_candidate(s) and s not in seen:
            seen.add(s)
            ordered.append(s)

    missing = []
    for s in ordered:
        for lg in LANGS:
            if lg == "zh-TW":
                continue
            val = (overrides.get(s) or {}).get(lg) or (en_reviewed.get(s) if lg == "en" else None)
            if isinstance(val, str) and val.strip():
                continue
            prev = (old_langs.get(lg) or {}).get(s)
            if isinstance(prev, str) and prev.strip() and quality_ok(s, prev, lg):
                continue
            missing.append(s)
            break

    # Only newly added, never-seen source strings are sent to MT; bad MT output
    # is filtered by quality_ok afterwards and falls back to English.
    old_only_missing = [s for s in missing if s not in old_sources and s not in en_reviewed]
    new_trans = translate_missing(old_only_missing) if old_only_missing else {}
    builtin_fallback = json.loads((ROOT / "scripts" / "i18n_builtin_fallback.json").read_text(encoding="utf-8")) \
        if (ROOT / "scripts" / "i18n_builtin_fallback.json").exists() else {}

    langs_out = {lg: {} for lg in LANGS}
    stats = {"en_fallback": 0, "dropped_dirty": 0}

    for s in ordered:
        # 1. English: overrides > en_reviewed > clean old > builtin_fallback > clean MT > source-free fallback
        en_candidates = [
            (overrides.get(s) or {}).get("en"),
            en_reviewed.get(s),
            (old_langs.get("en") or {}).get(s),
            (builtin_fallback.get(s) or {}).get("en"),
            (new_trans.get(s) or {}).get("en"),
        ]
        en_val = None
        for cand in en_candidates:
            if isinstance(cand, str) and cand.strip():
                c = cand.strip()
                if quality_ok(s, c, "en"):
                    en_val = c
                    break
                if cand == en_reviewed.get(s) or cand == (overrides.get(s) or {}).get("en"):
                    raise SystemExit(f"Manual English fails quality check: {s!r} -> {c!r}")
        if not en_val:
            raise SystemExit(f"No clean English available for {s!r} (old={old_langs.get('en', {}).get(s)!r})")
        langs_out["en"][s] = en_val

        # 2. zh-TW: manual override if clean, else OpenCC s2twp from simplified source (exact parity).
        tw_ov = (overrides.get(s) or {}).get("zh-TW")
        if isinstance(tw_ov, str) and tw_ov.strip() and quality_ok(s, tw_ov.strip(), "zh-TW"):
            langs_out["zh-TW"][s] = tw_ov.strip()
        else:
            langs_out["zh-TW"][s] = to_zh_tw(s)

        # 3. Other languages: manual override > clean legacy > clean builtin > clean MT > English fallback.
        for lg in ("ko", "es", "fr", "de", "ru"):
            cands = [
                (overrides.get(s) or {}).get(lg),
                (old_langs.get(lg) or {}).get(s),
                (builtin_fallback.get(s) or {}).get(lg),
                (new_trans.get(s) or {}).get(lg),
            ]
            chosen = None
            for idx, cand in enumerate(cands):
                if isinstance(cand, str) and cand.strip() and quality_ok(s, cand.strip(), lg):
                    chosen = cand.strip()
                    break
            if chosen:
                langs_out[lg][s] = chosen
            else:
                langs_out[lg][s] = en_val
                stats["en_fallback"] += 1
                if cands[0] or cands[1]:
                    stats["dropped_dirty"] += 1

        # Final hard assertions across every language
        for lg in LANGS:
            val = langs_out[lg][s]
            if not placeholders_ok(s, val):
                raise SystemExit(f"Placeholder mismatch [{lg}] {s!r} -> {val!r}")
            if not numbers_ok(s, val):
                raise SystemExit(f"Number mismatch [{lg}] {s!r} -> {val!r}")
            if any(b in val.lower() for b in BAD_SUBSTRINGS):
                raise SystemExit(f"Bad substring [{lg}] {s!r} -> {val!r}")

    out_text = prefix + "window.InkI18nData = " + json.dumps(
        {"sources": ordered, "langs": langs_out}, ensure_ascii=False, separators=(",", ":")
    ) + ";\n"
    (WEB / "i18n-data.js").write_text(out_text, encoding="utf-8")
    print(f"[i18n] wrote {len(ordered)} source strings x {len(LANGS)} languages; "
          f"non-en fallback to English slots={stats['en_fallback']} (dirty replaced={stats['dropped_dirty']})")


if __name__ == "__main__":
    main()
