"""v3: content U-Net + multi-scale AdaIN statistics from reference glyphs.

Key differences from v2:
- Style is represented by per-channel mean/std statistics of the reference
  glyphs at four resolutions (64/32/16/8), i.e. AdaIN-style conditioning.
- Each decoder stage is modulated by the statistics of the matching scale.
- Training uses ink-ratio loss so stroke weight follows the reference instead
  of drifting to a bold prior; BCE has no positive-class up-weighting.
"""
import argparse
import json
import math
import os
import random
import sys
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
import train_style_transfer as base  # noqa: E402

SIZE = base.SIZE
NREF = base.NREF


def cb(cin, cout, stride=1):
    return nn.Sequential(
        nn.Conv2d(cin, cout, 3, stride=stride, padding=1, bias=False),
        nn.BatchNorm2d(cout),
        nn.ReLU(inplace=True),
    )


class ResBlock(nn.Module):
    def __init__(self, c):
        super().__init__()
        self.c1 = nn.Conv2d(c, c, 3, 1, 1, bias=False)
        self.b1 = nn.BatchNorm2d(c)
        self.c2 = nn.Conv2d(c, c, 3, 1, 1, bias=False)
        self.b2 = nn.BatchNorm2d(c)

    def forward(self, x):
        h = F.relu(self.b1(self.c1(x)), inplace=True)
        return F.relu(x + self.b2(self.c2(h)), inplace=True)


class RefStatsEncoder(nn.Module):
    """Reference glyphs -> multi-scale channel mean/std statistics."""

    def __init__(self, b):
        super().__init__()
        self.b = b
        self.l0 = cb(1, b, 2)          # /2 -> 64
        self.l1 = cb(b, b * 2, 2)      # /4 -> 32
        self.l2 = cb(b * 2, b * 3, 2)  # /8 -> 16
        self.l3 = cb(b * 3, b * 4, 2)  # /16 -> 8

    def forward(self, refs):
        # refs: [N*NREF, 1, H, W]
        feats = []
        h = refs
        for layer in (self.l0, self.l1, self.l2, self.l3):
            h = layer(h)
            feats.append(h)
        stats = []
        for f in feats:
            m = f.mean((2, 3))
            v = f.var((2, 3), unbiased=False)
            stats.append(torch.cat([m, torch.sqrt(v + 1e-5)], 1))
        return stats, feats[-1]  # stats list [N*NREF, 2C], bottleneck [N*NREF, 4b, 8, 8]


def avg_over_refs(t, nref):
    return t.reshape(-1, nref, t.shape[-1]).mean(1)


class AdaIN(nn.Module):
    """Per-sample feature normalization + affine predicted from style stats."""

    def __init__(self, c):
        super().__init__()
        self.c = c
        self.fc = nn.Linear(c * 2, c * 2)
        nn.init.zeros_(self.fc.weight)
        nn.init.zeros_(self.fc.bias)
    def forward(self, x, stats):
        g, b = self.fc(stats).chunk(2, 1)
        return x * (1.0 + g[:, :, None, None]) + b[:, :, None, None]


class CrossAttn(nn.Module):
    """Content tokens attend to local reference-feature tokens (MX-Font style)."""

    def __init__(self, c, d=64, heads=4):
        super().__init__()
        self.heads = heads
        self.d = d
        self.q = nn.Conv2d(c, d, 1)
        self.k = nn.Conv2d(c, d, 1)
        self.v = nn.Conv2d(c, d, 1)
        self.out = nn.Conv2d(d, c, 1)
        nn.init.zeros_(self.out.weight)
        nn.init.zeros_(self.out.bias)

    def forward(self, m, ref_feat, nref):
        # m: [N,C,8,8]; ref_feat: [N*NREF,C,8,8]
        n, c, h, w = m.shape
        d = self.d
        hw = h * w
        q = self.q(m).flatten(2).transpose(1, 2)  # N,64,d
        # keep batch dimension dynamic as -1 for ONNX export
        k = self.k(ref_feat).flatten(2).transpose(1, 2)  # N*NREF,64,d
        v = self.v(ref_feat).flatten(2).transpose(1, 2)  # N*NREF,64,d
        k = k.reshape(-1, nref * hw, d)
        v = v.reshape(-1, nref * hw, d)
        att = torch.softmax(q @ k.transpose(1, 2) / math.sqrt(d), dim=-1)  # N,64,nref*64
        o = att @ v  # N,64,d
        o = o.transpose(1, 2).reshape(-1, d, h, w)
        return m + self.out(o)


class StyleTransferV3(nn.Module):
    def __init__(self, b=24):
        super().__init__()
        self.b = b
        self.ref = RefStatsEncoder(b)
        # content encoder
        self.c0 = cb(1, b)               # 128
        self.c1 = cb(b, b * 2, 2)        # 64
        self.c2 = cb(b * 2, b * 3, 2)    # 32
        self.c3 = cb(b * 3, b * 4, 2)    # 16
        self.c4 = cb(b * 4, b * 4, 2)    # 8
        self.c5 = ResBlock(b * 4)        # 8
        # style stats dims: l0=2b(/2), l1=4b(/4), l2=6b(/8), l3=8b(/16)
        self.nmid = AdaIN(b * 4)
        # decoder
        self.d3 = cb(b * 4 + b * 4, b * 3)   # 16: c5 + c3
        self.n3 = AdaIN(b * 3)
        self.d2 = cb(b * 3 + b * 3, b * 2)   # 32: up + c2
        self.n2 = AdaIN(b * 2)
        self.d1 = cb(b * 2 + b * 2, b)       # 64: up + c1
        self.n1 = AdaIN(b)
        self.d0 = cb(b + b, b)               # 128: up + c0
        self.n0 = AdaIN(b)
        self.refine = ResBlock(b)
        self.out = nn.Conv2d(b, 1, 1)
        self.cross = CrossAttn(b * 4, d=64, heads=4)

    def forward(self, x):
        n = x.shape[0]
        content = x[:, :1]
        refs = x[:, 1:1 + NREF].reshape(n * NREF, 1, x.shape[2], x.shape[3])
        rs, rf = self.ref(refs)
        rs = [avg_over_refs(s, NREF) for s in rs]

        a = self.c0(content)     # 128
        b1 = self.c1(a)          # 64
        b2 = self.c2(b1)         # 32
        b3 = self.c3(b2)         # 16
        b4 = self.c4(b3)         # 8
        m = self.c5(b4)
        m = self.cross(m, rf, NREF)
        m = self.nmid(m, rs[3])

        u = F.interpolate(m, scale_factor=2, mode="bilinear", align_corners=False)
        u = self.n3(self.d3(torch.cat([u, b3], 1)), rs[2])
        u = F.interpolate(u, scale_factor=2, mode="bilinear", align_corners=False)
        u = self.n2(self.d2(torch.cat([u, b2], 1)), rs[1])
        u = F.interpolate(u, scale_factor=2, mode="bilinear", align_corners=False)
        u = self.n1(self.d1(torch.cat([u, b1], 1)), rs[0])
        u = F.interpolate(u, scale_factor=2, mode="bilinear", align_corners=False)
        u = self.n0(self.d0(torch.cat([u, a], 1)), rs[0])
        return self.out(self.refine(u))


class ExportWrapper(nn.Module):
    def __init__(self, net):
        super().__init__()
        self.net = net

    def forward(self, x):
        return torch.sigmoid(self.net(x))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--epochs", type=int, default=12)
    ap.add_argument("--batch", type=int, default=16)
    ap.add_argument("--base", type=int, default=24)
    ap.add_argument("--samples-per-font", type=int, default=260)
    ap.add_argument("--val-samples", type=int, default=120)
    ap.add_argument("--val-batches", type=int, default=2)
    ap.add_argument("--steps-per-epoch", type=int, default=180)
    ap.add_argument("--lr", type=float, default=2.4e-3)
    ap.add_argument("--dice-weight", type=float, default=0.45)
    ap.add_argument("--ink-weight", type=float, default=0.5)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--out", default="/tmp/neural3/style_transfer_v3.pt")
    ap.add_argument("--cache", default="/tmp/neural2/dataset_v2.pkl")
    ap.add_argument("--rebuild", action="store_true")
    ap.add_argument("--time-limit", type=float, default=0.0)
    ap.add_argument("--smoke", action="store_true")
    ap.add_argument("--resume", default="")
    ap.add_argument("--start-epoch", type=int, default=1)
    args = ap.parse_args()
    if args.smoke:
        args.epochs = 1
        args.steps_per_epoch = 3
        args.time_limit = 0
        args.out = "/tmp/neural3/smoke.pt"
    random.seed(args.seed); np.random.seed(args.seed); torch.manual_seed(args.seed)
    torch.set_num_threads(int(os.environ.get("TORCH_THREADS", "2")))
    t0 = time.time()
    content_of, styles = base.build_dataset(args)
    train_styles = [s for s in styles if s["split"] == "train"]
    val_styles = [s for s in styles if s["split"] == "val"]
    print(f"dataset: {len(train_styles)} train, {len(val_styles)} val ({time.time()-t0:.1f}s)", flush=True)
    net = StyleTransferV3(args.base)
    if args.resume and os.path.exists(args.resume):
        ck = torch.load(args.resume, map_location="cpu", weights_only=False)
        net.load_state_dict(ck["model"])
        print(f"resumed from {args.resume} (epoch {ck.get('epoch')})", flush=True)
    nparams = sum(p.numel() for p in net.parameters())
    print(f"model v3 params: {nparams/1000:.1f}k base={args.base} size={SIZE}", flush=True)
    opt = torch.optim.AdamW(net.parameters(), lr=args.lr, weight_decay=1e-4)
    total_steps = args.steps_per_epoch
    n_ep = max(1, args.epochs - args.start_epoch + 1)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=max(1, n_ep * total_steps), eta_min=args.lr * 0.04)
    rng = random.Random(args.seed + 11)
    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    best_iou = -1.0
    hist = []
    for ep in range(args.start_epoch, args.epochs + 1):
        net.train()
        te = time.time(); run = 0.0
        for step in range(total_steps):
            X, T = base.make_batch(train_styles, content_of, rng, batch=args.batch, train=True)
            logits = net(X)
            bce = F.binary_cross_entropy_with_logits(logits, T)
            P = torch.sigmoid(logits)
            inter = (P * T).sum((1, 2, 3))
            dice = (2 * inter + 1.0) / (P.sum((1, 2, 3)) + T.sum((1, 2, 3)) + 1.0)
            ink = (P.mean((1, 2, 3)) - T.mean((1, 2, 3))).abs().mean()
            loss = (1 - args.dice_weight) * bce + args.dice_weight * (1 - dice).mean() + args.ink_weight * ink
            opt.zero_grad(); loss.backward()
            torch.nn.utils.clip_grad_norm_(net.parameters(), 2.0)
            opt.step(); sched.step()
            run += loss.item()
            if (step + 1) % max(10, total_steps // 3) == 0:
                print(f"ep {ep}/{args.epochs} step {step+1}/{total_steps} loss {run/(step+1):.4f} ({time.time()-te:.0f}s)", flush=True)
        if args.smoke:
            break
        ev = base.evaluate(net, val_styles, content_of, args)
        # ink is only meaningful after evaluate; save_preview uses threshold .6
        rec = {"epoch": ep, "loss": run / max(1, total_steps), "val_iou": ev["val_iou"],
               "val_dice": ev["val_dice"], "val_mae": ev["val_mae"], "seconds": round(time.time() - te, 1)}
        hist.append(rec)
        print("EPOCH", json.dumps(rec), flush=True)
        for n, m in ev["per_style"].items():
            print(f"  {n:24s} iou={m['iou']:.4f} dice={m['dice']:.4f} ink={m['ink_pred']:.3f}/{m['ink_target']:.3f}", flush=True)
        base.save_preview(net, val_styles, content_of, str(Path(args.out).with_name(f"preview_ep{ep}.png")))
        if ev["val_iou"] >= best_iou:
            best_iou = ev["val_iou"]
            torch.save({"model": net.state_dict(), "arch": "v3", "base": args.base, "resolution": SIZE,
                        "epoch": ep, "val_iou": ev["val_iou"], "val_dice": ev["val_dice"],
                        "val_mae": ev["val_mae"], "per_style": ev["per_style"], "args": vars(args)}, args.out)
            print("saved", args.out, "val_iou", round(ev["val_iou"], 4), flush=True)
        json.dump(hist, open(str(Path(args.out).with_suffix(".json")), "w"), indent=2)
        if args.time_limit and time.time() - t0 > args.time_limit:
            print("time limit reached", flush=True)
            break


if __name__ == "__main__":
    main()