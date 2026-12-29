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

    ordered: list[str] = []
    seen: set[str] = set()
    for s in old_sources + found + list(overrides.keys()):
        s = _norm(s)
        if _is_ui_candidate(s) and s not in seen:
            seen.add(s)
            ordered.append(s)

    missing = []
    for s in ordered:
        for lg in LANGS:
            val = (overrides.get(s) or {}).get(lg)
            if isinstance(val, str) and val.strip():
                continue
            prev = (old_langs.get(lg) or {}).get(s)
            if isinstance(prev, str) and prev.strip():
                continue
            missing.append(s)
            break

    new_trans = translate_missing(missing) if missing else {}
    # Reviewed fallback translations embedded here for offline environments
    # where Argos is not installed (keys overridden by i18n_overrides.json).
    builtin_fallback = json.loads((ROOT / "scripts" / "i18n_builtin_fallback.json").read_text(encoding="utf-8")) \
        if (ROOT / "scripts" / "i18n_builtin_fallback.json").exists() else {}

    langs_out = {lg: {} for lg in LANGS}
    for s in ordered:
        for lg in LANGS:
            ov = (overrides.get(s) or {}).get(lg)
            if isinstance(ov, str) and ov.strip():
                val = ov.strip()
            elif lg in (old_langs) and isinstance((old_langs[lg] or {}).get(s), str) and old_langs[lg][s].strip():
                val = old_langs[lg][s]
            elif lg in (builtin_fallback.get(s) or {}):
                val = builtin_fallback[s][lg]
            else:
                val = (new_trans.get(s) or {}).get(lg, "")
            if not isinstance(val, str) or not val.strip():
                raise SystemExit(f"Missing translation for {lg}: {s!r}")
            # Enforce {n} placeholder parity for overridden strings.
            for ph in re.findall(r"\{\d+\}", s):
                if ph not in val:
                    raise SystemExit(f"Placeholder {ph} missing in {lg} translation of {s!r}: {val}")
            langs_out[lg][s] = val

    out_text = prefix + "window.InkI18nData = " + json.dumps(
        {"sources": ordered, "langs": langs_out}, ensure_ascii=False, separators=(",", ":")
    ) + ";\n"
    (WEB / "i18n-data.js").write_text(out_text, encoding="utf-8")
    print(f"[i18n] wrote {len(ordered)} source strings x {len(LANGS)} languages; newly translated={len(missing)}")


if __name__ == "__main__":
    main()
