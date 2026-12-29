"""Regression tests for UI localization dictionary quality and safety."""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import i18n_build as build  # noqa: E402


def _load_dict():
    raw = (ROOT / "web" / "i18n-data.js").read_text(encoding="utf-8")
    return json.loads(raw.split("window.InkI18nData =", 1)[1].strip().rstrip(";"))


def test_all_languages_complete_and_consistent():
    data = _load_dict()
    sources = data["sources"]
    langs = data["langs"]
    assert len(sources) >= 600
    assert len(sources) == len(set(sources)), "duplicate source strings"
    for s in sources:
        assert len(s) >= 2, f"single-char UI string must not be auto-translated: {s!r}"
        for lg in build.LANGS:
            v = langs[lg].get(s)
            assert isinstance(v, str) and v.strip(), f"empty translation [{lg}] for {s!r}"
            assert build.placeholders_ok(s, v), f"placeholder mismatch [{lg}] {s!r} -> {v!r}"
            assert build.numbers_ok(s, v), f"number mismatch [{lg}] {s!r} -> {v!r}"
            assert not re.search(r"%[sd]", v) or re.search(r"%[sd]", s)
            assert "`" not in v and "Syria" not in v and "Protests" not in v


def test_english_has_no_known_mt_hallucinations_or_wrong_terms():
    data = _load_dict()
    en = data["langs"]["en"]
    bad_en_tokens = ("Nervous", "Tagalog", "widget", "Widget", "Never Better", "twilight",
                     "Could not close", "Syria", "Kwangup", "85 million", "300 words", "pseudonyms")
    for s, v in en.items():
        for tok in bad_en_tokens:
            assert tok not in v, f"bad English term {tok!r} in {s!r} -> {v!r}"
    assert en["米字格"].startswith("Mi grid")
    assert en["田字格"].startswith("Tian grid")
    assert en["部件"] == "Component"
    assert en["神经"] == "Neural"


def test_quality_gate_rejects_hallucinated_mt():
    assert not build.quality_ok("3000 字", "300 words", "en")
    assert not build.quality_ok("8.5 万行", "85 million lines", "en")
    assert build.quality_ok("8.5 万行", "about 85,000 lines", "en")
    assert not build.quality_ok("已导入", "Could not close temporary folder: %s", "en")
    assert not build.quality_ok("保存部件", "This post is part of our special coverage Syria Protests 2011.", "en")
