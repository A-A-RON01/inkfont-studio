#!/usr/bin/env python3
"""Export the trained few-shot style-transfer network to ONNX for offline WASM/Python inference."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import torch

from train_style_transfer import StyleTransferNet, ExportWrapper, SIZE, REF_POOL, NREF, ROOT
from train_v3 import StyleTransferV3, ExportWrapper as ExportWrapperV3


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--ckpt", default="/tmp/neural3/style_transfer_v3.pt")
    ap.add_argument("--out", default=str(ROOT / "web" / "offline" / "models" / "style_transfer.onnx"))
    ap.add_argument("--opset", type=int, default=17)
    args = ap.parse_args()
    ck = torch.load(args.ckpt, map_location="cpu", weights_only=False)
    base = int(ck.get("base", 20))
    res = int(ck.get("resolution", SIZE))
    arch = ck.get("arch", "v2")
    if arch == "v3":
        net = StyleTransferV3(base)
        net.load_state_dict(ck["model"])
        wrapper = ExportWrapperV3(net).eval()
    else:
        style_dim = int(ck.get("style_dim", 112))
        net = StyleTransferNet(base, style_dim)
        net.load_state_dict(ck["model"])
        wrapper = ExportWrapper(net).eval()
    net.eval()
    dummy = torch.rand(1, 5, res, res)
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    torch.onnx.export(
        wrapper, dummy, str(out_path),
        input_names=["input"], output_names=["prob"],
        opset_version=args.opset,
        do_constant_folding=True,
    )
    # Embed weights into a single .onnx file (the browser fetches one asset).
    import onnx
    _m = onnx.load(str(out_path))
    onnx.save_model(_m, str(out_path), save_as_external_data=False)
    Path(str(out_path) + ".data").unlink(missing_ok=True)
    # Numerical equivalence (inference always runs one glyph per call) + metadata
    with torch.no_grad():
        ref = wrapper(dummy).numpy()
    import onnxruntime as ort
    sess = ort.InferenceSession(str(out_path), providers=["CPUExecutionProvider"])
    got = sess.run(None, {"input": dummy.numpy()})[0]
    err = float(np.abs(ref - got).max())
    meta = {
        "arch": "v3-adain-crossattn" if arch == "v3" else "v2-film-unet",
        "epoch": ck.get("epoch"),
        "val_iou": ck.get("val_iou"),
        "val_dice": ck.get("val_dice"),
        "val_mae": ck.get("val_mae"),
        "base": base,
        "resolution": res,
        "input_channels": 5,
        "batch": 1,
        "references": NREF,
        "ref_pool": REF_POOL,
        "params": sum(p.numel() for p in net.parameters()),
        "opset": args.opset,
        "max_abs_diff": err,
        "size_bytes": out_path.stat().st_size,
    }
    if arch != "v3":
        meta["style_dim"] = int(ck.get("style_dim", 112))
    out_path.with_suffix(".json").write_text(json.dumps(meta, indent=2))
    print(json.dumps(meta))
    assert err < 1e-4, err


if __name__ == "__main__":
    main()