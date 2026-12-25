#!/usr/bin/env python3
"""Download the full CJKVI IDS decomposition table into data/ids.tsv.

Source : https://github.com/cjkvi/cjkvi-ids  (ids.txt, based on CHISE IDS)
License: GPLv2 (upstream data).  For that reason the file is NOT bundled in
         this MITNC-licensed repository; this script downloads it on demand.
Usage  : python scripts/download_ids.py [--out data/ids.tsv] [--url URL] [--force]
Then restart InkFont Studio; /api/info will show `ids.is_full = true`.
"""
from __future__ import annotations

import argparse
import shutil
import sys
import tempfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_URL = "https://raw.githubusercontent.com/cjkvi/cjkvi-ids/master/ids.txt"
DEFAULT_OUT = ROOT / "data" / "ids.tsv"


def download(url: str, out: Path, force: bool = False) -> int:
    if out.exists() and not force:
        lines = sum(1 for line in out.open(encoding="utf-8", errors="replace") if line.startswith("U+"))
        print(f"[skip] {out} 已存在（{lines} 条，{out.stat().st_size / 1e6:.2f} MB）。使用 --force 重新下载。")
        return lines
    out.parent.mkdir(parents=True, exist_ok=True)
    print(f"下载 {url} ...")
    req = urllib.request.Request(url, headers={"User-Agent": "inkfont-studio/0.1 (+https://github.com/cjkvi/cjkvi-ids)"})
    tmp_path = None
    try:
        with urllib.request.urlopen(req, timeout=120) as resp, tempfile.NamedTemporaryFile(
                "wb", delete=False, dir=str(out.parent), prefix="ids-", suffix=".tmp") as tmp:
            tmp_path = Path(tmp.name)
            shutil.copyfileobj(resp, tmp)
        count = bad = 0
        with tmp_path.open(encoding="utf-8", errors="replace") as f:
            for line in f:
                if not line.strip() or line.startswith("#"):
                    continue
                parts = line.rstrip("\r\n").split("\t")
                if len(parts) >= 3 and parts[0].startswith("U+") and parts[1]:
                    count += 1
                else:
                    bad += 1
        if count < 1000:
            raise RuntimeError(f"下载内容看起来不完整：只解析到 {count} 条有效记录")
        tmp_path.replace(out)
    finally:
        if tmp_path is not None and tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
    print(f"已保存 {out}")
    print(f"  有效记录 {count} 条，忽略 {bad} 行，文件大小 {out.stat().st_size / 1e6:.2f} MB")
    return count


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--url", default=DEFAULT_URL, help="IDS 文本下载地址")
    ap.add_argument("--out", default=str(DEFAULT_OUT), help="输出路径（默认 data/ids.tsv）")
    ap.add_argument("--force", action="store_true", help="已存在时强制重新下载")
    args = ap.parse_args()
    try:
        download(args.url, Path(args.out), args.force)
    except Exception as e:  # noqa: BLE001
        print(f"[error] 下载 IDS 失败：{e}", file=sys.stderr)
        print("可以手动下载 ids.txt 放到 data/ids.tsv，或用环境变量 INKFONT_IDS_FILE 指向已有文件。", file=sys.stderr)
        return 1
    print("\n完成。数据为 GPLv2（cjkvi-ids），仅作为运行期数据，不随 InkFont Studio 的 MITNC 源码分发。")
    print("下一步：重启 InkFont Studio（python server.py），/api/info 的 ids.is_full 会变为 true。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
