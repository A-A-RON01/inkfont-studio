"""Pytest configuration: isolate runtime state and force the bundled sample IDS."""
from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

_TMP = Path(tempfile.mkdtemp(prefix="inkfont-tests-"))
os.environ["INKFONT_RUNTIME"] = str(_TMP / "runtime")
# Force tests to use the bundled sample table regardless of whether the user
# has downloaded the full data/ids.tsv into the working tree.
os.environ["INKFONT_IDS_FILE"] = str(_TMP / "missing_ids.tsv")
