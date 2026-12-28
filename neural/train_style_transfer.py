#!/usr/bin/env python3
"""Train InkFont Studio's lightweight few-shot neural glyph style-transfer model (v2).

Key improvements over the 0.4.0 prototype:
  * Aligned augmentation: content skeleton and target glyph receive the SAME
    affine transform, so the task stays well-posed (the old version warped the
    target independently and forced the network to guess where strokes go).
  * Explicit style encoder + FiLM conditioning: up to 4 reference glyphs are
    encoded by a shared CNN into a global style vector which modulates every
    decoder scale (stroke weight/slant/curvature become controllable features).
  * 128x128 output resolution (was 96) with a 64x64 reference branch for speed.
  * 36 CJK calligraphy/handwriting styles + 18 Latin handwriting styles (was 16
    mixed print/handwriting fonts), all sampled with full ASCII+digits and GB2312.
  * Hold-out validation on 10 unseen handwriting styles (CJK + Latin).

Architecture: PyTorch -> single-file ONNX (~0.6M params, offline WASM/CPU).
Input  : [N, 5, 128, 128] = 1 content glyph mask + 4 reference glyph masks.
Output : [N, 1, 128, 128] = target glyph ink probability (sigmoid).
"""
from __future__ import annotations

import argparse
import json
import math
import os
import pickle
import random
import time
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont
import torch
import torch.nn as nn
import torch.nn.functional as F

ROOT = Path(__file__).resolve().parent.parent
SIZE = 128
CONTENT_MARGIN = 12
REF_POOL = 64
NREF = 4
STYLE_DIM = 112
MODEL_BASE = 24

# (name, path, ttc_index, split).  Only existing paths are used.
FONT_SPECS = [
    # ---- CJK / brush / pen / marker training styles (OFL or Arphic) ----
    ("AR PL UKai CN", "/usr/share/fonts/truetype/arphic/ukai.ttc", 0, "train"),
    ("AR PL KaitiM GB", "/usr/share/fonts/truetype/arphic-gkai00mp/gkai00mp.ttf", 0, "train"),
    ("LXGW WenKai TC", "fonts/LXGWWenKaiTC-Regular.ttf", 0, "train"),
    ("LXGW WenKai GB", "fonts/LXGWWenKaiGB-Regular.ttf", 0, "train"),
    ("LXGW ZhenKai Slab GB", "fonts/LXGWZhenKaiSlabGB-Regular.ttf", 0, "train"),
    ("Xiaolai", "fonts/Xiaolai-Regular.ttf", 0, "train"),
    ("Yozai", "fonts/Yozai-Regular.ttf", 0, "train"),
    ("LXGW Marker Gothic", "fonts/LXGWMarkerGothic-Regular.ttf", 0, "train"),
    ("Iansui", "fonts/Iansui-Regular.ttf", 0, "train"),
    ("Klee One", "fonts/KleeOne-Regular.ttf", 0, "train"),
    ("Klee One SemiBold", "fonts/KleeOne-SemiBold.ttf", 0, "train"),
    ("Yuji Mai", "fonts/YujiMai-Regular.ttf", 0, "train"),
    ("Yuji Syuku", "fonts/YujiSyuku-Regular.ttf", 0, "train"),
    ("Yuji Boku", "fonts/YujiBoku-Regular.ttf", 0, "train"),
    ("Yusei Magic", "fonts/YuseiMagic-Regular.ttf", 0, "train"),
    ("Kaisei Decol", "fonts/KaiseiDecol-Regular.ttf", 0, "train"),
    ("Kaisei Decol Bold", "fonts/KaiseiDecol-Bold.ttf", 0, "train"),
    ("Hina Mincho", "fonts/HinaMincho-Regular.ttf", 0, "train"),
    ("Kiwi Maru", "fonts/KiwiMaru-Regular.ttf", 0, "train"),
    ("Zen Kurenaido", "fonts/ZenKurenaido-Regular.ttf", 0, "train"),
    ("Hachi Maru Pop", "fonts/HachiMaruPop-Regular.ttf", 0, "train"),
    ("Potta One", "fonts/PottaOne-Regular.ttf", 0, "train"),
    ("New Tegomin", "fonts/NewTegomin-Regular.ttf", 0, "train"),
    ("Zen Antique", "fonts/ZenAntique-Regular.ttf", 0, "train"),
    ("ZCOOL XiaoWei", "fonts/ZCOOLXiaoWei-Regular.ttf", 0, "train"),
    ("ZCOOL QingKe HuangYou", "fonts/ZCOOLQingKeHuangYou-Regular.ttf", 0, "train"),
    ("Zhi Mang Xing", "fonts/ZhiMangXing-Regular.ttf", 0, "train"),
    ("Liu Jian Mao Cao", "fonts/LiuJianMaoCao-Regular.ttf", 0, "train"),
    # 7 authentic ballpoint styles from JasonHandwriting (OFL)
    ("JasonHandwriting 1", "fonts/JasonHandwriting1.ttf", 0, "train"),
    ("JasonHandwriting 2", "fonts/JasonHandwriting2.ttf", 0, "train"),
    ("JasonHandwriting 3", "fonts/JasonHandwriting3.ttf", 0, "train"),
    ("JasonHandwriting 4", "fonts/JasonHandwriting4.ttf", 0, "train"),
    ("JasonHandwriting 5", "fonts/JasonHandwriting5.ttf", 0, "train"),
    ("JasonHandwriting 6", "fonts/JasonHandwriting6.ttf", 0, "train"),
    ("JasonHandwriting 7", "fonts/JasonHandwriting7.ttf", 0, "train"),
    # ---- Latin handwriting training styles (OFL) ----
    ("Architects Daughter", "fonts/ArchitectsDaughter-Regular.ttf", 0, "train"),
    ("Bad Script", "fonts/BadScript-Regular.ttf", 0, "train"),
    ("Covered By Your Grace", "fonts/CoveredByYourGrace.ttf", 0, "train"),
    ("Gloria Hallelujah", "fonts/GloriaHallelujah.ttf", 0, "train"),
    ("Gochi Hand", "fonts/GochiHand-Regular.ttf", 0, "train"),
    ("Handlee", "fonts/Handlee-Regular.ttf", 0, "train"),
    ("Indie Flower", "fonts/IndieFlower-Regular.ttf", 0, "train"),
    ("Kalam", "fonts/Kalam-Regular.ttf", 0, "train"),
    ("Kalam Light", "fonts/Kalam-Light.ttf", 0, "train"),
    ("Marck Script", "fonts/MarckScript-Regular.ttf", 0, "train"),
    ("Mali", "fonts/Mali-Regular.ttf", 0, "train"),
    ("Nanum Pen Script", "fonts/NanumPenScript-Regular.ttf", 0, "train"),
    ("Neucha", "fonts/Neucha.ttf", 0, "train"),
    ("Patrick Hand", "fonts/PatrickHand-Regular.ttf", 0, "train"),
    ("Reenie Beanie", "fonts/ReenieBeanie.ttf", 0, "train"),
    ("Sacramento", "fonts/Sacramento-Regular.ttf", 0, "train"),
    ("Itim", "fonts/Itim-Regular.ttf", 0, "train"),
    ("Sriracha", "fonts/Sriracha-Regular.ttf", 0, "train"),
    # ---- held-out validation styles (never train on these) ----
    ("Ma Shan Zheng", "fonts/MaShanZheng-Regular.ttf", 0, "val"),
    ("Long Cang", "fonts/LongCang-Regular.ttf", 0, "val"),
    ("ZCOOL KuaiLe", "fonts/ZCOOLKuaiLe-Regular.ttf", 0, "val"),
    ("JasonHandwriting 8", "fonts/JasonHandwriting8.ttf", 0, "val"),
    ("JasonHandwriting 9", "fonts/JasonHandwriting9.ttf", 0, "val"),
    ("Yomogi", "fonts/Yomogi-Regular.ttf", 0, "val"),
    ("Caveat", "fonts/Caveat.ttf", 0, "val"),
    ("Dancing Script", "fonts/DancingScript.ttf", 0, "val"),
    ("Shadows Into Light", "fonts/ShadowsIntoLight.ttf", 0, "val"),
    ("Kalam Bold", "fonts/Kalam-Bold.ttf", 0, "val"),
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
ASCII_CHARS = list("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789")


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

    def font(self, px: int = 196):
        if px not in self._cache:
            self._cache[px] = ImageFont.truetype(self.path, px, index=self.index)
        return self._cache[px]

    def has(self, ch: str) -> bool:
        return ord(ch) in self.cmap

    def render(self, ch: str, size: int = SIZE, margin: int = CONTENT_MARGIN) -> np.ndarray | None:
        """Tight-crop + fit into a size×size em box (aspect preserved). Returns float ink 0..1."""
        px = 196
        f = self.font(px)
        try:
            bbox = f.getbbox(ch)
        except Exception:
            return None
        if not bbox or bbox[2] <= bbox[0] or bbox[3] <= bbox[1]:
            return None
        w, h = bbox[2] - bbox[0], bbox[3] - bbox[1]
        pad = 14
        canvas = Image.new("L", (w + pad * 2, h + pad * 2), 255)
        ImageDraw.Draw(canvas).text((pad - bbox[0], pad - bbox[1]), ch, font=f, fill=0)
        arr = np.asarray(canvas, dtype=np.uint8)
        ys, xs = np.where(arr < 245)
        if len(xs) < 8:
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
    cache = Path(args.cache) if args.cache else None
    if cache and cache.exists() and not args.rebuild:
        with open(cache, "rb") as fh:
            data = pickle.load(fh)
        if data.get("size") == SIZE and data.get("n_cjk") == args.samples_per_font and data.get("val") == args.val_samples:
            print(f"loaded dataset cache {cache}: {len(data['styles'])} styles", flush=True)
            return data["content_cache"], data["styles"]
    rng = random.Random(args.seed)
    pool = [c for c in COMMON_POOL if ord(c) > 0x2E80]
    seen = set(pool)
    extra = []
    for c in gb2312_level1():
        if c not in seen:
            seen.add(c); extra.append(c)
    rng.shuffle(extra)
    candidate_chars = pool + extra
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
            print("skip missing font", name, p, flush=True)
            continue
        try:
            r = FontRaster(p, idx)
        except Exception as e:
            print("skip broken font", name, e, flush=True)
            continue
        n_target = args.samples_per_font if split == "train" else args.val_samples
        chars = []
        for ch in candidate_chars:
            if len(chars) >= n_target:
                break
            if r.has(ch) and content_of(ch) is not None:
                ink = r.render(ch)
                if ink is not None and float(ink.sum()) > 18:
                    chars.append((ch, np.clip(ink * 255.0 + 0.5, 0, 255).astype(np.uint8)))
        for ch in ASCII_CHARS:
            if r.has(ch) and content_of(ch) is not None:
                ink = r.render(ch)
                if ink is not None and float(ink.sum()) > 8:
                    chars.append((ch, np.clip(ink * 255.0 + 0.5, 0, 255).astype(np.uint8)))
        min_need = 50 if split == "train" else 40
        if len(chars) < min_need:
            print(f"skip font (too few glyphs) {name}: {len(chars)}", flush=True)
            continue
        n_cjk = sum(1 for c, _ in chars if ord(c) > 0x2E80)
        styles.append({"name": name, "split": split, "chars": chars,
                       "index_by_char": {c: i for i, (c, _) in enumerate(chars)},
                       "n_cjk": n_cjk, "n_ascii": len(chars) - n_cjk})
        print(f"{split:5s} {name:26s} glyphs={len(chars):3d} (cjk={n_cjk}, ascii={len(chars)-n_cjk})", flush=True)
    if cache:
        cache.parent.mkdir(parents=True, exist_ok=True)
        with open(cache, "wb") as fh:
            pickle.dump({"size": SIZE, "n_cjk": args.samples_per_font, "val": args.val_samples,
                         "styles": styles,
                         "content_cache": {k: v for k, v in content_cache.items() if v is not None}}, fh)
        print(f"saved dataset cache {cache}", flush=True)
    return content_cache, styles


def cb(cin, cout, stride=1):
    return nn.Sequential(
        nn.Conv2d(cin, cout, 3, stride=stride, padding=1, bias=False),
        nn.BatchNorm2d(cout),
        nn.ReLU(inplace=True),
    )


class FiLM(nn.Module):
    def __init__(self, style_dim: int, channels: int):
        super().__init__()
        self.fc = nn.Linear(style_dim, channels * 2)
        nn.init.zeros_(self.fc.weight)
        nn.init.zeros_(self.fc.bias)

    def forward(self, x: torch.Tensor, s: torch.Tensor) -> torch.Tensor:
        g, b = self.fc(s).chunk(2, 1)
        return x * (1.0 + g[:, :, None, None]) + b[:, :, None, None]


class StyleEncoder(nn.Module):
    """Shared reference-glyph encoder -> global style embedding."""

    def __init__(self, base: int, style_dim: int):
        super().__init__()
        b = base
        self.net = nn.Sequential(
            cb(1, b),             # 64
            cb(b, b * 2, 2),      # 32
            cb(b * 2, b * 3, 2),  # 16
            cb(b * 3, b * 4, 2),  # 8
            cb(b * 4, b * 4, 2),  # 4
            nn.AdaptiveAvgPool2d(1),
            nn.Flatten(),
            nn.Linear(b * 4, style_dim),
            nn.ReLU(inplace=True),
        )

    def forward(self, r: torch.Tensor) -> torch.Tensor:
        return self.net(r)


class StyleTransferNet(nn.Module):
    def __init__(self, base: int = MODEL_BASE, style_dim: int = STYLE_DIM):
        super().__init__()
        b = base
        self.base, self.style_dim = base, style_dim
        self.style_encoder = StyleEncoder(b, style_dim)
        self.stem = cb(1, b)
        self.enc1 = cb(b, b * 2, 2)
        self.enc2 = cb(b * 2, b * 3, 2)
        self.enc3 = cb(b * 3, b * 4, 2)
        self.mid = cb(b * 4, b * 4, 2)
        self.f_mid = FiLM(style_dim, b * 4)
        self.dec1 = cb(b * 4 + b * 4, b * 3)
        self.f1 = FiLM(style_dim, b * 3)
        self.dec2 = cb(b * 3 + b * 3, b * 2)
        self.f2 = FiLM(style_dim, b * 2)
        self.dec3 = cb(b * 2 + b * 2, b)
        self.f3 = FiLM(style_dim, b)
        self.dec4 = cb(b + b, b)
        self.f4 = FiLM(style_dim, b)
        self.refine = cb(b, b)
        self.out = nn.Conv2d(b, 1, 1)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        n = x.shape[0]
        content = x[:, :1]
        refs = x[:, 1:1 + NREF].reshape(n * NREF, 1, x.shape[2], x.shape[3])
        if refs.shape[-1] != REF_POOL:
            refs = F.avg_pool2d(refs, refs.shape[-1] // REF_POOL)
        s = self.style_encoder(refs).reshape(n, NREF, -1).mean(1)

        a = self.stem(content)
        b = self.enc1(a)
        c = self.enc2(b)
        d = self.enc3(c)
        m = self.f_mid(self.mid(d), s)
        u = F.interpolate(m, scale_factor=2, mode="bilinear", align_corners=False)
        u = self.f1(self.dec1(torch.cat([u, d], 1)), s)
        u = F.interpolate(u, scale_factor=2, mode="bilinear", align_corners=False)
        u = self.f2(self.dec2(torch.cat([u, c], 1)), s)
        u = F.interpolate(u, scale_factor=2, mode="bilinear", align_corners=False)
        u = self.f3(self.dec3(torch.cat([u, b], 1)), s)
        u = F.interpolate(u, scale_factor=2, mode="bilinear", align_corners=False)
        u = self.f4(self.dec4(torch.cat([u, a], 1)), s)
        return self.out(self.refine(u))  # logits


class ExportWrapper(nn.Module):
    def __init__(self, net: StyleTransferNet):
        super().__init__()
        self.net = net

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return torch.sigmoid(self.net(x))


def affine_theta(batch, rng, max_rot=4.0, max_shear=0.08, max_scale=0.05, max_shift=0.02):
    theta = torch.zeros(batch, 2, 3)
    for i in range(batch):
        rot = math.radians(rng.uniform(-max_rot, max_rot))
        shear = rng.uniform(-max_shear, max_shear)
        sc = rng.uniform(1 - max_scale, 1 + max_scale)
        tx = rng.uniform(-max_shift, max_shift)
        ty = rng.uniform(-max_shift, max_shift)
        ca, sa = math.cos(rot), math.sin(rot)
        # inverse-mapping matrix for grid_sample
        a = ca / sc
        b = -sa / sc + shear
        c = sa / sc
        d = ca / sc
        theta[i] = torch.tensor([[a, b, tx], [c, d, ty]])
    return theta


def warp(x, theta):
    grid = F.affine_grid(theta, x.shape, align_corners=False)
    return F.grid_sample(x, grid, align_corners=False, padding_mode="zeros")


def _glyph_tensor(chars, idx):
    return torch.from_numpy(chars[idx][1].astype(np.float32) / 255.0)[None]


def make_batch(styles, content_of, rng, batch=16, train=True, style_pool=None):
    """Build a batch; if style_pool is None, each sample draws a random style."""
    cs, refs_all, ts = [], [], []
    for _ in range(batch):
        st = rng.choice(styles if style_pool is None else style_pool)
        n = len(st["chars"])
        ti = rng.randrange(n)
        tch, _ = st["chars"][ti]
        c = content_of.get(tch)
        if c is None:
            c = np.zeros((SIZE, SIZE), dtype=np.float32)
        pool = [j for j in range(n) if j != ti]
        rng.shuffle(pool)
        kuniq = rng.randint(1, min(NREF, len(pool))) if train else NREF
        chosen = [pool[j % len(pool)] for j in range(kuniq)]
        refs = [_glyph_tensor(st["chars"], chosen[j % len(chosen)]) for j in range(NREF)]
        cs.append(torch.from_numpy(c.astype(np.float32))[None])
        refs_all.append(refs)
        ts.append(_glyph_tensor(st["chars"], ti))
    C = torch.stack(cs)  # B,1,H,W
    T = torch.stack(ts)  # B,1,H,W
    R = torch.stack([torch.stack(r) for r in refs_all])  # B,4,1,H,W
    R = R.reshape(batch * NREF, 1, SIZE, SIZE)
    if train:
        # ---- KEY FIX: content and target share one geometry transform ----
        theta = affine_theta(batch, rng)
        C = warp(C, theta)
        T = warp(T, theta)
        # references get only small independent jitter (they are different glyphs)
        rtheta = affine_theta(batch * NREF, rng, max_rot=3.0, max_shear=0.05, max_scale=0.035, max_shift=0.012)
        R = warp(R, rtheta)
        # consistent pen-width augmentation for target + references
        p = rng.random()
        if p < 0.25:
            T = F.max_pool2d(T, 3, 1, 1)
            R = F.max_pool2d(R, 3, 1, 1)
        elif p < 0.60:
            T = torch.clamp(-F.max_pool2d(-T, 3, 1, 1), 0, 1)
            R = torch.clamp(-F.max_pool2d(-R, 3, 1, 1), 0, 1)
        R = torch.clamp(R + 0.02 * torch.randn_like(R), 0, 1)
    X = torch.cat([C, R.reshape(batch, NREF, SIZE, SIZE)], dim=1)
    return X, T


@torch.no_grad()
def evaluate(net, val_styles, content_of, args, threshold=0.5):
    net.eval()
    all_ious, all_dices, all_maes = [], [], []
    per_style = {}
    for st in val_styles:
        s_ious, s_maes, ink_p, ink_t, s_dices = [], [], [], [], []
        vr = random.Random(9001)
        for _ in range(args.val_batches):
            X, T = make_batch([st], content_of, vr, batch=args.batch, train=False, style_pool=[st])
            P = torch.sigmoid(net(X))
            pb = (P > threshold).float()
            tb = (T > 0.5).float()
            inter = (pb * tb).sum((1, 2, 3))
            union = ((pb + tb) > 0).sum((1, 2, 3)) + 1e-6
            iou = inter / union
            dice = (2 * inter + 1e-6) / (pb.sum((1, 2, 3)) + tb.sum((1, 2, 3)) + 1e-6)
            mae = (P - T).abs().mean((1, 2, 3))
            s_ious.extend(iou.tolist()); s_dices.extend(dice.tolist())
            s_maes.extend(mae.tolist())
            ink_p.append(float(pb.mean())); ink_t.append(float(tb.mean()))
        per_style[st["name"]] = {
            "iou": round(float(np.mean(s_ious)), 4),
            "dice": round(float(np.mean(s_dices)), 4),
            "mae": round(float(np.mean(s_maes)), 4),
            "ink_pred": round(float(np.mean(ink_p)), 4),
            "ink_target": round(float(np.mean(ink_t)), 4),
        }
        all_ious.extend(s_ious); all_dices.extend(s_dices); all_maes.extend(s_maes)
    net.train()
    return {
        "val_iou": float(np.mean(all_ious)),
        "val_dice": float(np.mean(all_dices)),
        "val_mae": float(np.mean(all_maes)),
        "per_style": per_style,
    }


@torch.no_grad()
def save_preview(net, val_styles, content_of, path, threshold=0.6, n_chars=8):
    net.eval()
    rows = []
    for st in val_styles[:4]:
        cjk = [i for i, (c, _) in enumerate(st["chars"]) if ord(c) > 0x2E80][:n_chars]
        if not cjk:
            cjk = list(range(min(n_chars, len(st["chars"]))))
        row = []
        for ti in cjk:
            tch, timg = st["chars"][ti]
            c = content_of.get(tch)
            if c is None:
                c = np.zeros((SIZE, SIZE), dtype=np.float32)
            n = len(st["chars"])
            pool = [j for j in range(n) if j != ti]
            refs = [_glyph_tensor(st["chars"], pool[j % len(pool)]) for j in range(NREF)]
            X = torch.cat([torch.from_numpy(c.astype(np.float32))[None, None],
                           torch.stack(refs).reshape(1, NREF, SIZE, SIZE)], 1)
            P = torch.sigmoid(net(X))[0, 0].numpy()
            pred = (P >= threshold)
            tgt = timg > 127
            # each cell: target top, prediction bottom
            cell = np.ones((SIZE * 2 + 4, SIZE + 4), dtype=np.uint8) * 255
            cell[:SIZE, 2:2 + SIZE] = np.where(tgt, 0, 255)
            cell[SIZE + 4:, 2:2 + SIZE] = np.where(pred, 0, 255)
            row.append(cell)
        rows.append(np.concatenate(row, axis=1))
    if rows:
        Image.fromarray(np.concatenate(rows, axis=0)).save(path)
    net.train()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--epochs", type=int, default=12)
    ap.add_argument("--batch", type=int, default=16)
    ap.add_argument("--base", type=int, default=MODEL_BASE)
    ap.add_argument("--style-dim", type=int, default=STYLE_DIM)
    ap.add_argument("--samples-per-font", type=int, default=260)
    ap.add_argument("--val-samples", type=int, default=120)
    ap.add_argument("--val-batches", type=int, default=2)
    ap.add_argument("--steps-per-epoch", type=int, default=180)
    ap.add_argument("--lr", type=float, default=1.6e-3)
    ap.add_argument("--pos-weight", type=float, default=1.25)
    ap.add_argument("--dice-weight", type=float, default=0.5)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--out", default="/tmp/neural2/style_transfer_v2.pt")
    ap.add_argument("--resume", default="")
    ap.add_argument("--cache", default="/tmp/neural2/dataset_v2.pkl")
    ap.add_argument("--rebuild", action="store_true")
    ap.add_argument("--time-limit", type=float, default=0.0, help="stop after this many seconds (0=off)")
    args = ap.parse_args()
    random.seed(args.seed); np.random.seed(args.seed); torch.manual_seed(args.seed)
    torch.set_num_threads(int(os.environ.get("TORCH_THREADS", "2")))
    t0 = time.time()
    content_of, styles = build_dataset(args)
    train_styles = [s for s in styles if s["split"] == "train"]
    val_styles = [s for s in styles if s["split"] == "val"]
    print(f"dataset: {len(train_styles)} train styles, {len(val_styles)} val styles ({time.time()-t0:.1f}s)", flush=True)
    assert train_styles and val_styles, "missing train/val fonts"
    net = StyleTransferNet(args.base, args.style_dim)
    nparams = sum(p.numel() for p in net.parameters())
    print(f"model params: {nparams/1000:.1f}k size={SIZE} base={args.base} style_dim={args.style_dim}", flush=True)
    start_ep = 1
    if args.resume and os.path.exists(args.resume):
        ck = torch.load(args.resume, map_location="cpu", weights_only=False)
        net.load_state_dict(ck["model"])
        start_ep = int(ck.get("epoch", 0)) + 1
        print("resumed", args.resume, "from epoch", start_ep, flush=True)
    opt = torch.optim.AdamW(net.parameters(), lr=args.lr, weight_decay=1e-4)
    total_steps = args.steps_per_epoch
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=max(1, (args.epochs - start_ep + 1) * total_steps), eta_min=args.lr * 0.05)
    rng = random.Random(args.seed + 7)
    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    best_iou = -1.0
    hist = []
    for ep in range(start_ep, args.epochs + 1):
        net.train()
        te = time.time(); run_loss = 0.0; steps = 0
        for step in range(total_steps):
            X, T = make_batch(train_styles, content_of, rng, batch=args.batch, train=True)
            logits = net(X)
            bce = F.binary_cross_entropy_with_logits(logits, T, pos_weight=torch.tensor(args.pos_weight))
            P = torch.sigmoid(logits)
            inter = (P * T).sum((1, 2, 3))
            dice = (2 * inter + 1.0) / (P.sum((1, 2, 3)) + T.sum((1, 2, 3)) + 1.0)
            loss = (1 - args.dice_weight) * bce + args.dice_weight * (1 - dice).mean()
            opt.zero_grad(); loss.backward()
            torch.nn.utils.clip_grad_norm_(net.parameters(), 2.0)
            opt.step(); sched.step()
            run_loss += loss.item(); steps += 1
            if (step + 1) % max(10, total_steps // 3) == 0:
                print(f"ep {ep}/{args.epochs} step {step+1}/{total_steps} loss {run_loss/steps:.4f} ({time.time()-te:.0f}s)", flush=True)
        ev = evaluate(net, val_styles, content_of, args)
        rec = {"epoch": ep, "loss": run_loss / max(1, steps), "val_iou": ev["val_iou"],
               "val_dice": ev["val_dice"], "val_mae": ev["val_mae"], "seconds": round(time.time() - te, 1)}
        hist.append(rec)
        print("EPOCH", json.dumps(rec), flush=True)
        for n, m in ev["per_style"].items():
            print(f"  {n:24s} iou={m['iou']:.4f} dice={m['dice']:.4f} ink={m['ink_pred']:.3f}/{m['ink_target']:.3f}", flush=True)
        save_preview(net, val_styles, content_of, str(Path(args.out).with_name(f"preview_ep{ep}.png")))
        improved = ev["val_iou"] >= best_iou or ep == args.epochs
        if ev["val_iou"] >= best_iou:
            best_iou = ev["val_iou"]
        if improved:
            torch.save({
                "model": net.state_dict(), "base": args.base, "style_dim": args.style_dim,
                "resolution": SIZE, "epoch": ep, "val_iou": ev["val_iou"], "val_dice": ev["val_dice"],
                "val_mae": ev["val_mae"], "per_style": ev["per_style"], "args": vars(args),
            }, args.out)
            print("saved", args.out, "val_iou", round(ev["val_iou"], 4), "dice", round(ev["val_dice"], 4), flush=True)
        json.dump(hist, open(str(Path(args.out).with_suffix(".json")), "w"), indent=2)
        if args.time_limit and time.time() - t0 > args.time_limit:
            print("time limit reached, stopping", flush=True)
            break


if __name__ == "__main__":
    main()