#!/usr/bin/env python3
"""Export the trained few-shot style-transfer network to ONNX for offline WASM/Python inference."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import torch

from train_style_transfer import StyleTransferNet, ExportWrapper, SIZE, ROOT


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--ckpt", default="/tmp/neural/style_transfer.pt")
    ap.add_argument("--out", default=str(ROOT / "web" / "offline" / "models" / "style_transfer.onnx"))
    ap.add_argument("--opset", type=int, default=17)
    args = ap.parse_args()
    ck = torch.load(args.ckpt, map_location="cpu", weights_only=False)
    base = int(ck.get("base", 20))
    net = StyleTransferNet(base)
    net.load_state_dict(ck["model"])
    net.eval()
    wrapper = ExportWrapper(net).eval()
    dummy = torch.rand(1, 5, SIZE, SIZE)
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    torch.onnx.export(
        wrapper, dummy, str(out_path),
        input_names=["input"], output_names=["prob"],
        opset_version=args.opset,
        do_constant_folding=True,
        dynamic_axes={"input": {0: "batch"}, "prob": {0: "batch"}},
    )
    # Embed weights into a single .onnx file (the browser fetches one 1 MB asset).
    import onnx
    _m = onnx.load(str(out_path))
    onnx.save_model(_m, str(out_path), save_as_external_data=False)
    Path(str(out_path) + ".data").unlink(missing_ok=True)
    # Numerical equivalence + metadata
    with torch.no_grad():
        ref = wrapper(dummy).numpy()
    import onnxruntime as ort
    sess = ort.InferenceSession(str(out_path), providers=["CPUExecutionProvider"])
    got = sess.run(None, {"input": dummy.numpy()})[0]
    err = float(np.abs(ref - got).max())
    meta = {
        "epoch": ck.get("epoch"), "val_iou": ck.get("val_iou"), "base": base, "resolution": SIZE,
        "input_channels": 5, "references": 4, "params": sum(p.numel() for p in net.parameters()),
        "opset": args.opset, "max_abs_diff": err, "size_bytes": out_path.stat().st_size,
    }
    out_path.with_suffix(".json").write_text(json.dumps(meta, indent=2))
    print(json.dumps(meta))
    assert err < 1e-4, err


if __name__ == "__main__":
    main()
