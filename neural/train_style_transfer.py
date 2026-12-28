#!/usr/bin/env python3
"""Train InkFont Studio's lightweight few-shot neural glyph style-transfer model.

Architecture (PyTorch -> ONNX, ~0.3M parameters, works fully offline in WASM):
  input  = [content glyph mask (1ch), 4 style-reference glyph masks (4ch)] at 96x96
  output = target glyph mask in the reference handwriting style at 96x96 (sigmoid logits)
The model is a small U-Net trained across open-licensed CJK fonts covering brush,
cursive, Kai, rounded, serif/sans etc.  At runtime the user's handwritten samples
are rasterised into the 4 reference channels; the network transfers stroke weight,
slant, curvature and brush texture to any system/IDS glyph skeleton.

Training data are rasterised on the fly from fonts installed/downloaded on the
build machine (see neural/README.md for the font list and licenses).  Prepared
model is exported to web/offline/models/style_transfer.onnx by export_onnx.py.
"""
from __future__ import annotations

import argparse, json, math, os, random, time
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFont
import torch
import torch.nn as nn
import torch.nn.functional as F

ROOT = Path(__file__).resolve().parent.parent
SIZE = 96
CONTENT_MARGIN = 8  # tight glyph fits into 80x80 inside 96x96

# (name, path, ttc_index, split).  Only existing paths are used.
FONT_SPECS = [
    ("Noto Serif CJK SC", "/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc", 2, "train"),
    ("Noto Serif CJK SC Bold", "/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc", 2, "train"),
    ("Noto Sans CJK SC", "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", 2, "train"),
    ("Noto Sans CJK SC Bold", "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", 2, "train"),
    ("AR PL UKai CN", "/usr/share/fonts/truetype/arphic/ukai.ttc", 0, "train"),
    ("AR PL KaitiM GB", "/usr/share/fonts/truetype/arphic-gkai00mp/gkai00mp.ttf", 0, "train"),
    ("AR PL UMing CN", "/usr/share/fonts/truetype/arphic/uming.ttc", 0, "train"),
    ("WenQuanYi Zen Hei", "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc", 0, "train"),
    ("LXGW WenKai TC", "fonts/LXGWWenKaiTC-Regular.ttf", 0, "train"),
    ("ZCOOL XiaoWei", "fonts/ZCOOLXiaoWei-Regular.ttf", 0, "train"),
    ("ZCOOL QingKe HuangYou", "fonts/ZCOOLQingKeHuangYou-Regular.ttf", 0, "train"),
    ("Zhi Mang Xing", "fonts/ZhiMangXing-Regular.ttf", 0, "train"),
    ("Liu Jian Mao Cao", "fonts/LiuJianMaoCao-Regular.ttf", 0, "train"),
    ("Yuji Boku", "fonts/YujiBoku-Regular.ttf", 0, "train"),
    ("Zen Kurenaido", "fonts/ZenKurenaido-Regular.ttf", 0, "train"),
    ("Hachi Maru Pop", "fonts/HachiMaruPop-Regular.ttf", 0, "train"),
    # held-out styles, never seen during training (generalisation check)
    ("Ma Shan Zheng", "fonts/MaShanZheng-Regular.ttf", 0, "val"),
    ("Long Cang", "fonts/LongCang-Regular.ttf", 0, "val"),
    ("ZCOOL KuaiLe", "fonts/ZCOOLKuaiLe-Regular.ttf", 0, "val"),
]
CONTENT_FONT = ("Noto Serif CJK SC", "/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc", 2)


def gb2312_level1() -> list[str]:
    out = []
    for hi in range(0xB0, 0xD8):
        for lo in range(0xA1, 0xFF):
            try:
                out.append(bytes([hi, lo]).decode("gb2312"))
            except Exception:
                pass
    return out


COMMON_POOL = (
    "的一是不了人我在有他这为之大来以个中上们到说国和地也子时道出而要于就下得可你年生自会那后能对着事其里所去行过家十用发天如然作方成者多日都三小军二无同么经法当起与好看学进种将还分此心前面又定见只主没公从"
    "永和九岁在癸全能龙清晴明江河湖海打提抱花草树木风雨雷电山川日月水火木金土石田口目耳手足身体心意力气音声色光"
)


def font_path(p: str) -> str:
    p = Path(p)
    return str(p if p.is_absolute() else ROOT / "neural" / p)


class FontRaster:
    def __init__(self, path: str, index: int = 0):
        self.path, self.index = path, index
        self._cache: dict[int, ImageFont.FreeTypeFont] = {}
        from fontTools.ttLib import TTFont, TTCollection
        f = TTCollection(path).fonts[index] if path.endswith(".ttc") else TTFont(path)
        self.cmap = set((f.getBestCmap() or {}).keys())

    def font(self, px: int = 168):
        if px not in self._cache:
            self._cache[px] = ImageFont.truetype(self.path, px, index=self.index)
        return self._cache[px]

    def has(self, ch: str) -> bool:
        return ord(ch) in self.cmap

    def render(self, ch: str, size: int = SIZE, margin: int = CONTENT_MARGIN) -> np.ndarray | None:
        """Render one glyph, tight-crop and fit (aspect preserved) into a size×size em box.
        Returns float32 ink mask in [0,1] (1 = ink), or None if empty/missing."""
        px = 168
        f = self.font(px)
        try:
            bbox = f.getbbox(ch)
        except Exception:
            return None
        if not bbox or bbox[2] <= bbox[0] or bbox[3] <= bbox[1]:
            return None
        w, h = bbox[2] - bbox[0], bbox[3] - bbox[1]
        pad = 12
        canvas = Image.new("L", (w + pad * 2, h + pad * 2), 255)
        ImageDraw.Draw(canvas).text((pad - bbox[0], pad - bbox[1]), ch, font=f, fill=0)
        arr = np.asarray(canvas, dtype=np.uint8)
        ys, xs = np.where(arr < 245)
        if len(xs) < 6:
            return None
        crop = arr[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
        side = size - margin * 2
        ch_, cw_ = crop.shape
        scale = min(side / cw_, side / ch_)
        nw, nh = max(1, int(round(cw_ * scale))), max(1, int(round(ch_ * scale)))
        pil = Image.fromarray(crop, mode="L").resize((nw, nh), Image.LANCZOS)
        out = Image.new("L", (size, size), 255)
        out.paste(pil, ((size - nw) // 2, (size - nh) // 2))
        ink = 1.0 - np.asarray(out, dtype=np.float32) / 255.0
        return np.clip(ink, 0.0, 1.0)


def build_dataset(args):
    rng = random.Random(args.seed)
    pool = [c for c in COMMON_POOL if ord(c) > 0x2E80]
    extra = [c for c in gb2312_level1() if c not in pool]
    rng.shuffle(extra)
    candidate_chars = pool + extra
    ascii_chars = list("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789")
    content_r = FontRaster(font_path(CONTENT_FONT[1]), CONTENT_FONT[2])
    content_cache: dict[str, np.ndarray | None] = {}

    def content_of(ch: str):
        if ch not in content_cache:
            content_cache[ch] = content_r.render(ch)
        return content_cache[ch]

    styles = []
    for name, path, idx, split in FONT_SPECS:
        p = font_path(path)
        if not os.path.exists(p):
            continue
        try:
            r = FontRaster(p, idx)
        except Exception as e:
            print("skip font", name, e)
            continue
        n_target = args.samples_per_font if split == "train" else args.val_samples
        chars = []
        for ch in candidate_chars:
            if len(chars) >= n_target:
                break
            if r.has(ch) and content_of(ch) is not None:
                ink = r.render(ch)
                if ink is not None and ink.sum() > 15:
                    chars.append((ch, ink))
        for ch in ascii_chars[: max(6, n_target // 12)]:
            if r.has(ch) and content_of(ch) is not None:
                ink = r.render(ch)
                if ink is not None and ink.sum() > 6:
                    chars.append((ch, ink))
        if len(chars) < 12:
            print("skip font (too few glyphs)", name, len(chars))
            continue
        styles.append({"name": name, "split": split, "chars": chars, "index_by_char": {c: i for i, (c, _) in enumerate(chars)}})
        print(f"{split:5s} font {name:24s} chars={len(chars)}")
    return content_of, styles


class StyleTransferNet(nn.Module):
    def __init__(self, base: int = 20):
        super().__init__()
        def cb(cin, cout, stride=1):
            return nn.Sequential(nn.Conv2d(cin, cout, 3, stride=stride, padding=1, bias=False), nn.BatchNorm2d(cout), nn.ReLU(inplace=True))
        self.stem = cb(5, base)
        self.enc1 = cb(base, base * 2, 2)
        self.enc2 = cb(base * 2, base * 3, 2)
        self.enc3 = cb(base * 3, base * 4, 2)
        self.mid = cb(base * 4, base * 4)
        self.dec1 = cb(base * 4 + base * 3, base * 3)
        self.dec2 = cb(base * 3 + base * 2, base * 2)
        self.dec3 = cb(base * 2 + base, base)
        self.out = nn.Conv2d(base, 1, 1)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        a = self.stem(x)
        b = self.enc1(a); c = self.enc2(b); d = self.enc3(c); m = self.mid(d)
        u = F.interpolate(m, scale_factor=2, mode="bilinear", align_corners=False)
        u = self.dec1(torch.cat([u, c], 1))
        u = F.interpolate(u, scale_factor=2, mode="bilinear", align_corners=False)
        u = self.dec2(torch.cat([u, b], 1))
        u = F.interpolate(u, scale_factor=2, mode="bilinear", align_corners=False)
        u = self.dec3(torch.cat([u, a], 1))
        return self.out(u)  # logits


class ExportWrapper(nn.Module):
    def __init__(self, net: StyleTransferNet):
        super().__init__(); self.net = net
    def forward(self, x): return torch.sigmoid(self.net(x))


def affine_theta(n, rng, max_rot=6.0, max_shear=0.14, max_scale=0.07, max_shift=0.035, jitter=0.0):
    theta = torch.zeros(n, 2, 3)
    for i in range(n):
        rot = math.radians(rng.uniform(-max_rot, max_rot) * (1 + jitter))
        shear = rng.uniform(-max_shear, max_shear) * (1 + jitter)
        sc = 1.05 * rng.uniform(1 - max_scale, 1 + max_scale) * (1 + jitter * rng.uniform(-0.3, 0.3))
        tx = rng.uniform(-max_shift, max_shift) * (1 + jitter * 2)
        ty = rng.uniform(-max_shift, max_shift) * (1 + jitter * 2)
        ca, sa = math.cos(rot), math.sin(rot)
        # inverse mapping matrix for grid_sample (same conventions as torch affine_grid)
        a = (ca / sc); b = (-sa / sc) + shear; c = (sa / sc); d = (ca / sc)
        theta[i] = torch.tensor([[a, b, tx], [c, d, ty]])
    return theta


def warp(x, theta):
    grid = F.affine_grid(theta, x.shape, align_corners=False)
    return F.grid_sample(x, grid, align_corners=False, padding_mode="zeros")


def make_batch(style, content_of, rng, batch=16, n_refs=4, train=True):
    n = len(style["chars"])
    cs, rs, ts = [], [], []
    for _ in range(batch):
        ti = rng.randrange(n)
        tch, tmask = style["chars"][ti]
        c = content_of(tch)
        # refs: sample distinct chars from the same style (exclude target)
        pool = [j for j in range(n) if j != ti]
        rng.shuffle(pool)
        # sometimes use fewer unique refs (simulates users with 1-3 samples)
        kuniq = rng.randint(1, min(4, len(pool))) if train else 4
        chosen = [pool[j % len(pool)] for j in range(kuniq)]
        refs = []
        for j in range(n_refs):
            refs.append(style["chars"][chosen[j % len(chosen)]][1])
        cs.append(c); rs.append(refs); ts.append(tmask)
    C = torch.from_numpy(np.stack(cs)[:, None]).float()
    R = torch.from_numpy(np.stack([np.stack(r) for r in rs]))[:, :, None].float()  # B,4,1,H,W
    T = torch.from_numpy(np.stack(ts)[:, None]).float()  # B,1,H,W
    R = R.squeeze(2)  # B,4,H,W
    if train:
        theta = affine_theta(batch, rng)
        T = warp(T, theta)
        # separate minor jitter for each reference is approximated by 4 different thetas
        rthetas = theta.repeat_interleave(n_refs, 0) + affine_theta(batch * n_refs, rng, max_rot=2.5, max_shear=0.06, max_scale=0.04, max_shift=0.02)
        R = warp(R.reshape(batch * n_refs, 1, SIZE, SIZE), rthetas).reshape(batch, n_refs, SIZE, SIZE)
        # stroke-weight augmentation applied consistently to target + refs
        p = rng.random()
        if p < 0.30:
            T = F.max_pool2d(T, 3, 1, 1)
            R = F.max_pool2d(R.reshape(batch * n_refs, 1, SIZE, SIZE), 3, 1, 1).reshape(batch, n_refs, SIZE, SIZE)
        elif p < 0.60:
            T = -F.max_pool2d(-T, 3, 1, 1)
            R = -F.max_pool2d(-R.reshape(batch * n_refs, 1, SIZE, SIZE), 3, 1, 1).reshape(batch, n_refs, SIZE, SIZE)
        R = torch.clamp(R + 0.02 * torch.randn_like(R), 0, 1)
    X = torch.cat([C, R], dim=1)
    return X, T


@torch.no_grad()
def evaluate(net, val_styles, content_of, rng, args):
    net.eval()
    ious, maes = [], []
    for st in val_styles:
        for _ in range(args.val_batches):
            X, T = make_batch(st, content_of, rng, batch=args.batch, train=False)
            P = torch.sigmoid(net(X))
            pb = (P > 0.5).float(); tb = (T > 0.5).float()
            inter = (pb * tb).sum((1, 2, 3)); union = ((pb + tb) > 0).sum((1, 2, 3)) + 1e-6
            ious.extend((inter / union).tolist())
            maes.extend((P - T).abs().mean((1, 2, 3)).tolist())
    net.train()
    return float(np.mean(ious)), float(np.mean(maes))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--epochs", type=int, default=12)
    ap.add_argument("--batch", type=int, default=16)
    ap.add_argument("--base", type=int, default=20)
    ap.add_argument("--samples-per-font", type=int, default=180)
    ap.add_argument("--val-samples", type=int, default=120)
    ap.add_argument("--val-batches", type=int, default=3)
    ap.add_argument("--steps-per-epoch", type=int, default=0)
    ap.add_argument("--lr", type=float, default=1.2e-3)
    ap.add_argument("--pos-weight", type=float, default=2.0)
    ap.add_argument("--dice-weight", type=float, default=0.45)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--out", default="/tmp/neural/style_transfer.pt")
    ap.add_argument("--resume", default="")
    args = ap.parse_args()
    random.seed(args.seed); np.random.seed(args.seed); torch.manual_seed(args.seed)
    torch.set_num_threads(int(os.environ.get("TORCH_THREADS", "2")))
    t0 = time.time()
    content_of, styles = build_dataset(args)
    train_styles = [s for s in styles if s["split"] == "train"]
    val_styles = [s for s in styles if s["split"] == "val"]
    print(f"dataset: {len(train_styles)} train styles, {len(val_styles)} val styles, built in {time.time()-t0:.1f}s", flush=True)
    assert train_styles, "no training fonts found"
    net = StyleTransferNet(args.base)
    nparams = sum(p.numel() for p in net.parameters())
    print(f"model params: {nparams/1000:.1f}k", flush=True)
    if args.resume and os.path.exists(args.resume):
        ck = torch.load(args.resume, map_location="cpu", weights_only=False)
        net.load_state_dict(ck["model"])
        print("resumed", args.resume, flush=True)
    opt = torch.optim.Adam(net.parameters(), lr=args.lr)
    total_steps = args.steps_per_epoch or ((sum(len(s["chars"]) for s in train_styles) // args.batch) + 1)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=args.epochs * total_steps, eta_min=args.lr * 0.05)
    rng = random.Random(args.seed + 7)
    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    best_iou = -1.0
    hist = []
    for ep in range(1, args.epochs + 1):
        net.train()
        te = time.time(); run_loss = 0.0; steps = 0
        for step in range(total_steps):
            st = train_styles[(ep * 131 + step) % len(train_styles)]
            X, T = make_batch(st, content_of, rng, batch=args.batch, train=True)
            logits = net(X)
            bce = F.binary_cross_entropy_with_logits(logits, T, pos_weight=torch.tensor(args.pos_weight))
            P = torch.sigmoid(logits)
            inter = (P * T).sum((1, 2, 3)); dice = (2 * inter + 1.0) / (P.sum((1, 2, 3)) + T.sum((1, 2, 3)) + 1.0)
            loss = (1 - args.dice_weight) * bce + args.dice_weight * (1 - dice).mean()
            opt.zero_grad(); loss.backward(); torch.nn.utils.clip_grad_norm_(net.parameters(), 2.0); opt.step(); sched.step()
            run_loss += float(loss); steps += 1
            if (step + 1) % max(10, total_steps // 4) == 0:
                print(f"ep {ep}/{args.epochs} step {step+1}/{total_steps} loss {run_loss/steps:.4f} ({time.time()-te:.0f}s)", flush=True)
        v_iou, v_mae = (0.0, 0.0)
        if val_styles:
            vr = random.Random(1234 + ep)
            v_iou, v_mae = evaluate(net, val_styles, content_of, vr, args)
        rec = {"epoch": ep, "loss": run_loss / max(1, steps), "val_iou": v_iou, "val_mae": v_mae, "seconds": round(time.time() - te, 1)}
        hist.append(rec)
        print("EPOCH", json.dumps(rec), flush=True)
        if v_iou >= best_iou or ep == args.epochs:
            if v_iou >= best_iou: best_iou = v_iou
            torch.save({"model": net.state_dict(), "base": args.base, "epoch": ep, "val_iou": v_iou, "args": vars(args)}, args.out)
            print("saved", args.out, "val_iou", round(v_iou, 4), flush=True)
    json.dump(hist, open(str(Path(args.out).with_suffix(".json")), "w"), indent=2)


if __name__ == "__main__":
    main()
