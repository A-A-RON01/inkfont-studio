"""Global configuration and path resolution for InkFont Studio."""
from __future__ import annotations

import glob
import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
WEB_DIR = BASE_DIR / "web"
DATA_DIR = BASE_DIR / "data"

RUNTIME_DIR = Path(os.environ.get("INKFONT_RUNTIME", str(BASE_DIR / "runtime")))
PROJECTS_DIR = RUNTIME_DIR / "projects"
FONTS_DIR = RUNTIME_DIR / "fonts"
UPLOADS_DIR = RUNTIME_DIR / "uploads"

for _d in (RUNTIME_DIR, PROJECTS_DIR, FONTS_DIR, UPLOADS_DIR):
    _d.mkdir(parents=True, exist_ok=True)

# IDS data: INKFONT_IDS_FILE > data/ids.tsv > data/ids_sample.tsv
IDS_FILE = Path(os.environ.get("INKFONT_IDS_FILE", str(DATA_DIR / "ids.tsv")))
IDS_SAMPLE_FILE = DATA_DIR / "ids_sample.tsv"

# ---------------------------------------------------------------------------
# Fallback system font auto-detection (CJK first, then Latin)
# ---------------------------------------------------------------------------
_FALLBACK_PATTERNS = [
    # Windows
    "C:/Windows/Fonts/msyh.ttc",
    "C:/Windows/Fonts/msyh.ttf",
    "C:/Windows/Fonts/simhei.ttf",
    "C:/Windows/Fonts/simsun.ttc",
    "C:/Windows/Fonts/simkai.ttf",
    # macOS
    "/System/Library/Fonts/PingFang.ttc",
    "/System/Library/Fonts/STHeiti Light.ttc",
    "/System/Library/Fonts/Hiragino Sans GB.ttc",
    "/System/Library/Fonts/Supplemental/Songti.ttc",
    # Linux
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
    "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
    "/usr/share/fonts/truetype/arphic/uming.ttc",
    "/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf",
]

_FALLBACK_GLOBS = [
    "/usr/share/fonts/**/*CJK*Regular*",
    "/usr/share/fonts/**/NotoSansSC*",
    "/usr/share/fonts/**/wqy*",
    "/Library/Fonts/*",
]


def find_fallback_font() -> str | None:
    """Return the path of a usable fallback font, or None."""
    env = os.environ.get("INKFONT_FALLBACK_FONT")
    if env and Path(env).exists():
        return env
    for p in _FALLBACK_PATTERNS:
        if Path(p).exists():
            return p
    for pat in _FALLBACK_GLOBS:
        hits = sorted(glob.glob(pat, recursive=True))
        if hits:
            return hits[0]
    return None


# ---------------------------------------------------------------------------
# Optional AI completion endpoint (OpenAI-compatible / custom HTTP)
# ---------------------------------------------------------------------------
def ai_config() -> dict:
    return {
        "base_url": os.environ.get("INKFONT_AI_BASE_URL", "").rstrip("/"),
        "api_key": os.environ.get("INKFONT_AI_API_KEY", ""),
        "model": os.environ.get("INKFONT_AI_MODEL", ""),
        "timeout": float(os.environ.get("INKFONT_AI_TIMEOUT", "120")),
    }


def ai_enabled() -> bool:
    return bool(ai_config()["base_url"])