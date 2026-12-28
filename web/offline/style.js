/* InkFont Studio — offline local AI style completion & system-font fallback.
 * JS port of fontstudio/stylefill.py + raster fallback used by fontbuilder.
 * Uses only Canvas 2D + typed arrays (no Python, no OpenCV, no external API).
 */
(function (root) {
  'use strict';
  const G = root.InkGeom;
  const DEFAULT_PARAMS = { slant: 0.0, thickness: 0.072, aspect: 1.0, roughness: 0.45, jitter: 0.45 };
  const PARAM_RANGES = { slant: [-0.35, 0.35], thickness: [0.03, 0.15], aspect: [0.80, 1.20], roughness: [0, 1], jitter: [0, 1] };
  const RENDER_SIZE = 288; // 288 px keeps contours crisp while ~1.85x faster than 392 px for full-GB2312 batches
  const FONT_STACKS = [
    '"Noto Serif CJK SC", "Noto Serif CJK", "Source Han Serif SC", "Source Han Serif CN", "Songti SC", "STSong", "SimSun", "AR PL UMing CN"',
    '"Noto Sans CJK SC", "Noto Sans CJK", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", "Heiti SC", "WenQuanYi Micro Hei"',
    'serif',
  ];
  let chosenStack = null;
  let canvas = null, ctx = null;
  const baseCache = new Map();

  function getCtx(size) {
    if (!canvas) {
      if (typeof OffscreenCanvas !== 'undefined' && typeof document === 'undefined') {
        canvas = new OffscreenCanvas(size, size);
      } else {
        canvas = document.createElement('canvas');
        canvas.width = size; canvas.height = size;
      }
      ctx = canvas.getContext('2d', { willReadFrequently: true });
    }
    if (canvas.width !== size || canvas.height !== size) { canvas.width = size; canvas.height = size; }
    return ctx;
  }

  function cleanParams(params) {
    const out = Object.assign({}, DEFAULT_PARAMS);
    if (!params || typeof params !== 'object') return out;
    for (const k of Object.keys(PARAM_RANGES)) {
      if (params[k] != null && Number.isFinite(Number(params[k]))) {
        const [lo, hi] = PARAM_RANGES[k];
        out[k] = Math.max(lo, Math.min(hi, Number(params[k])));
      }
    }
    return out;
  }

  /* Rasterise one base glyph from a system font into a size×size Uint8 mask. */
  function renderBaseMask(ch, size, stack) {
    const c = getCtx(size);
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, size, size);
    c.fillStyle = '#000';
    c.textBaseline = 'alphabetic';
    c.textAlign = 'left';
    const px = Math.round(size * 0.9);
    c.font = `${px}px ${stack}`;
    let x = size / 2, y = size * 0.8;
    try {
      const m = c.measureText(ch);
      if (m && Number.isFinite(m.actualBoundingBoxLeft) && (m.actualBoundingBoxLeft || m.actualBoundingBoxRight || m.actualBoundingBoxAscent || m.actualBoundingBoxDescent)) {
        const left = -m.actualBoundingBoxLeft, right = m.actualBoundingBoxRight;
        const asc = m.actualBoundingBoxAscent, desc = m.actualBoundingBoxDescent;
        x = size / 2 - (left + right) / 2;
        y = size / 2 + (asc - desc) / 2;
      } else {
        const w = m && m.width ? m.width : px;
        x = size / 2 - w / 2;
        y = size / 2 + px * 0.36;
      }
    } catch (e) { /* use defaults */ }
    // If the advance is far smaller than an em (missing glyph box), treat as missing.
    let advance = 0;
    try { const mm = c.measureText(ch); advance = mm.width || 0; } catch (e) {}
    if (ch !== ' ' && advance > 0 && advance < px * 0.15) return null;
    c.fillText(ch, x, y);
    let img;
    try { img = c.getImageData(0, 0, size, size).data; } catch (e) { return null; }
    const mask = new Uint8Array(size * size);
    let ink = 0;
    for (let i = 0, p = 3; i < mask.length; i++, p += 4) {
      if (img[p] > 127) { mask[i] = 1; ink++; }
    }
    if (!ink) return null;
    return mask;
  }

  function pickFontStack() {
    if (chosenStack) return chosenStack;
    if (typeof document === 'undefined') { chosenStack = FONT_STACKS[0]; return chosenStack; }
    const probe = document.createElement('canvas').getContext('2d');
    const test = '永A';
    const widths = FONT_STACKS.map((st) => {
      probe.font = `64px ${st}`;
      return probe.measureText(test).width;
    });
    // Choose the stack whose glyph advance differs most from the generic serif
    // base (a rough but reliable "this font actually exists" probe).
    let idx = 0;
    for (let i = 0; i < FONT_STACKS.length - 1; i++) {
      if (Math.abs(widths[i] - widths[FONT_STACKS.length - 1]) > 0.5) { idx = i; break; }
    }
    chosenStack = idx === 0 ? FONT_STACKS[0] + ', ' + FONT_STACKS[1] + ', serif' : FONT_STACKS[idx] + ', serif';
    return chosenStack;
  }

  function baseMask(ch, size) {
    const key = ch + '@' + size;
    if (baseCache.has(key)) return baseCache.get(key);
    let mask = null;
    try { mask = renderBaseMask(ch, size, pickFontStack()); } catch (e) { mask = null; }
    if (baseCache.size > 48) baseCache.clear();
    baseCache.set(key, mask);
    return mask;
  }

  /* Aspect + slant warp with bilinear sampling (matches cv2.warpAffine). */
  function warpMask(base, size, aspect, slant) {
    if (Math.abs(aspect - 1) < 1e-3 && Math.abs(slant) < 1e-3) return base;
    const out = new Uint8Array(size * size);
    const off = size * (1 - aspect) / 2;
    const cy = size / 2;
    for (let dy = 0; dy < size; dy++) {
      const sy = dy + 0.5;
      for (let dx = 0; dx < size; dx++) {
        let sx = dx + 0.5;
        if (Math.abs(slant) >= 1e-3) sx -= slant * (dy - cy);
        if (Math.abs(aspect - 1) >= 1e-3) sx = (sx - off) / aspect;
        const x0 = Math.floor(sx - 0.5), y0 = Math.floor(sy - 0.5);
        const fx = (sx - 0.5) - x0, fy = (sy - 0.5) - y0;
        if (x0 < -1 || y0 < -1 || x0 >= size || y0 >= size) continue;
        const xa = Math.max(0, Math.min(size - 1, x0)), xb = Math.max(0, Math.min(size - 1, x0 + 1));
        const ya = Math.max(0, Math.min(size - 1, y0)), yb = Math.max(0, Math.min(size - 1, y0 + 1));
        const v = base[ya * size + xa] * (1 - fx) * (1 - fy) + base[ya * size + xb] * fx * (1 - fy) +
                  base[yb * size + xa] * (1 - fx) * fy + base[yb * size + xb] * fx * fy;
        if (v > 0.5) out[dy * size + dx] = 1;
      }
    }
    return out;
  }

  function hashString(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }

  /* Mirror of stylefill._render_styled_mask. Returns Float32/Uint8 binary mask. */
  function styledMask(ch, params, size) {
    size = size || RENDER_SIZE;
    const base = baseMask((ch || '')[0], size);
    if (!base) return null;
    const p = cleanParams(params);
    const { aspect, slant, roughness: rough, jitter, thickness: thick } = p;
    let mask = warpMask(base, size, aspect, slant);
    let ink = 0;
    for (let i = 0; i < mask.length; i++) ink += mask[i];
    if (!ink) return null;
    const dtIn = G.distanceInside(mask, size, size);
    const dtOut = G.distanceOutside(mask, size, size);
    const inside = [];
    for (let i = 0; i < mask.length; i++) if (mask[i]) inside.push(dtIn[i]);
    const baseThick = 2 * G.percentile(inside, 0.85) / size;
    const scale = size / 384.0;
    const delta = Math.max(-5.5 * scale, Math.min(8.5 * scale, (thick - baseThick) * size));
    const sdf = new Float32Array(size * size);
    for (let i = 0; i < sdf.length; i++) sdf[i] = dtIn[i] - dtOut[i];
    const sdfBlur = G.blurGray(sdf, size, size, 0.75 + 0.9 * rough);
    // deterministic organic edge noise: 24×24 normal → resize → blur → normalise
    const seed = (hashString(ch) ^ 0x9E3779B9) >>> 0;
    const low = G.gaussianNoise(24, seed);
    let noise = G.resizeBilinear(low, 24, 24, size, size);
    noise = G.blurGray(noise, size, size, 1.1);
    let mean = 0; for (let i = 0; i < noise.length; i++) mean += noise[i];
    mean /= noise.length;
    let variance = 0; for (let i = 0; i < noise.length; i++) { const d = noise[i] - mean; variance += d * d; }
    const std = Math.sqrt(variance / noise.length) || 1e-6;
    const amp = (0.35 + 1.5 * rough + 0.7 * jitter) * scale;
    const out = new Uint8Array(size * size);
    let any = 0;
    for (let i = 0; i < out.length; i++) {
      const nn = (noise[i] - mean) / std;
      if (sdfBlur[i] + nn * amp > -delta) { out[i] = 1; any++; }
    }
    if (!any) return null;
    // drop dust components < 6 px
    const cc = G.connectedComponents(out, size, size);
    for (let i = 1; i <= cc.count; i++) {
      if (cc.comps[i].area < 6) {
        for (let j = 0; j < out.length; j++) if (cc.labels[j] === i) out[j] = 0;
      }
    }
    for (let i = 0; i < out.length; i++) if (out[i]) { any = 1; break; }
    return any ? out : null;
  }

  /* Vector contours in the user's learned style (or null). */
  function styleTransferGlyph(ch, params, size) {
    if (!ch) return null;
    size = size || RENDER_SIZE;
    const mask = styledMask(ch[0], params || DEFAULT_PARAMS, size);
    if (!mask) return null;
    const gray = new Float32Array(size * size);
    for (let i = 0; i < gray.length; i++) gray[i] = mask[i] ? 0 : 255;
    try {
      const c = G.traceTileGray(gray, size, size, 0.05);
      return c && c.length ? c : null;
    } catch (e) { return null; }
  }

  /* Raw system glyph contours, normalised to a 1-em square box. */
  function fallbackRawContours(ch, size) {
    size = size || 256;
    const mask = baseMask((ch || '')[0], size);
    if (!mask) return null;
    // Tight-crop the glyph, then trace and normalise into the em box.
    let x0 = size, y0 = size, x1 = -1, y1 = -1;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (mask[y * size + x]) {
          if (x < x0) x0 = x; if (x > x1) x1 = x;
          if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
      }
    }
    if (x1 < x0) return null;
    // Use a uniform square crop so aspect is preserved, with padding.
    const cw = x1 - x0 + 1, chh = y1 - y0 + 1;
    const side = Math.max(cw, chh) + Math.max(8, Math.round(Math.max(cw, chh) * 0.12));
    const ox = Math.round((x0 + x1) / 2 - side / 2), oy = Math.round((y0 + y1) / 2 - side / 2);
    const gray = new Float32Array(side * side);
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const sx = x + ox, sy = y + oy;
        const on = sx >= 0 && sx < size && sy >= 0 && sy < size && mask[sy * size + sx];
        gray[y * side + x] = on ? 0 : 255;
      }
    }
    try {
      const c = G.traceTileGray(gray, side, side, 0.04);
      return c && c.length ? c : null;
    } catch (e) { return null; }
  }

  /* ------------------- neural few-shot style transfer (ONNX) ---------------- */
  /* A content U-Net conditioned by multi-scale AdaIN reference statistics and
   * 8×8 local cross-attention, trained on 53 open-licensed
   * handwritten/calligraphy styles (see neural/):
   * input  [1, 5, 128, 128] = system-font content glyph + 4 user handwriting
   *                           reference glyphs (tight-fit ink masks)
   * output [1, 1, 128, 128] = target glyph ink probability in the user's style
   * It runs fully offline in the WebView/PWA through onnxruntime-web WASM.
   */
  const NSIZE = 128, NMARGIN = 12, NREF = 4, NTHRESH = 0.5;
  const NEURAL_ENGINE = 'neural_style';
  let neuralLoading = null, neuralSession = null, neuralNames = null;
  let glyphCanvas = null, gctx = null, fitCanvas = null, fctx = null;

  function neuralBaseUrl() {
    let base = 'offline/';
    try {
      const hit = Array.from(document.querySelectorAll('script[src]')).find((s) => /offline\/(style\.js|api\.js|ocr\.js)/.test(s.src));
      base = new URL(hit ? '../offline/' : 'offline/', hit ? hit.src : document.baseURI).href;
    } catch (e) { base = 'offline/'; }
    if (!base.endsWith('/')) base += '/';
    return base;
  }

  async function ensureOrt(B) {
    if (typeof root.ort === 'undefined') {
      if (!root.__inkOrtPromise) {
        root.__inkOrtPromise = new Promise((resolve, reject) => {
          const sc = document.createElement('script');
          sc.src = B + 'ocr/vendor/ort.wasm.min.js';
          sc.async = true;
          sc.onload = () => resolve();
          sc.onerror = () => { root.__inkOrtPromise = null; reject(new Error('无法加载离线神经网络运行时')); };
          document.head.appendChild(sc);
        });
      }
      await root.__inkOrtPromise;
    }
    const ort = root.ort;
    if (!ort) throw new Error('离线神经网络运行时未初始化');
    try {
      ort.env.wasm.wasmPaths = B + 'ocr/vendor/';
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.simd = true;
      if (ort.env.logLevel != null) ort.env.logLevel = 'error';
    } catch (e) { /* older builds */ }
    return ort;
  }

  /* Load the bundled style-transfer ONNX model once (shares ORT WASM with OCR). */
  function ensureModel(onStatus) {
    if (neuralSession) return Promise.resolve(neuralNames);
    if (neuralLoading) return neuralLoading;
    neuralLoading = (async () => {
      const B = neuralBaseUrl();
      const status = (t) => { if (typeof onStatus === 'function') { try { onStatus(t); } catch (e) {} } };
      status('正在加载离线神经网络风格迁移模型…');
      const ort = await ensureOrt(B);
      const resp = await fetch(B + 'models/style_transfer.onnx');
      if (!resp.ok) throw new Error('风格迁移模型缺失：' + resp.status);
      const buf = await resp.arrayBuffer();
      if (typeof navigator !== 'undefined' && navigator.storage && navigator.storage.persist) { try { navigator.storage.persist(); } catch (e) {} }
      const sess = await ort.InferenceSession.create(buf, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
      neuralSession = sess;
      neuralNames = { inputName: sess.inputNames[0], outputName: sess.outputNames[0] };
      return neuralNames;
    })().catch((e) => { neuralLoading = null; throw e; });
    return neuralLoading;
  }

  function neuralInfo() {
    return {
      available: true,
      loaded: !!neuralSession,
      engine: '神经网络风格迁移 (ONNX 多尺度 AdaIN + 局部交叉注意力 U-Net)',
      model: 'models/style_transfer.onnx',
      references: NREF,
      resolution: NSIZE,
    };
  }

  /* Fit a tight cropped ink mask (values 0..1) into the 128×128 training layout. */
  function fitMask96(crop, cw, ch) {
    if (!cw || !ch) return null;
    const side = NSIZE - NMARGIN * 2;
    const scale = Math.min(side / cw, side / ch);
    const nw = Math.max(1, Math.round(cw * scale)), nh = Math.max(1, Math.round(ch * scale));
    const res = G.resizeBilinear(crop, cw, ch, nw, nh);
    const out = new Float32Array(NSIZE * NSIZE);
    const ox = Math.floor((NSIZE - nw) / 2), oy = Math.floor((NSIZE - nh) / 2);
    for (let y = 0; y < nh; y++) {
      for (let x = 0; x < nw; x++) {
        const v = res[y * nw + x];
        out[(y + oy) * NSIZE + (x + ox)] = v < 0 ? 0 : (v > 1 ? 1 : v);
      }
    }
    return out;
  }

  /* Rasterise hand-drawn contour variants into a tight 128×128 ink mask. */
  function contoursToMask96(contours) {
    if (!contours || !contours.length) return null;
    const S = 192;
    let raw;
    try { raw = G.rasterizeContours(contours, S); } catch (e) { return null; }
    let x0 = S, y0 = S, x1 = -1, y1 = -1, ink = 0;
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        if (raw[y * S + x]) {
          ink++;
          if (x < x0) x0 = x; if (x > x1) x1 = x;
          if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
      }
    }
    if (ink < 12 || x1 < x0 || y1 < y0) return null;
    const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
    const crop = new Float32Array(cw * ch);
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) crop[y * cw + x] = raw[(y + y0) * S + (x + x0)] ? 1 : 0;
    }
    return fitMask96(crop, cw, ch);
  }

  /* Collect up to 4 genuine handwritten reference glyphs from the project. */
  function collectStyleRefs(project, maxRefs) {
    maxRefs = maxRefs || NREF;
    const found = [];
    let idx = 0;
    for (const [ch, g] of Object.entries((project && project.glyphs) || {})) {
      if (!g || !Array.isArray(g.variants)) { idx++; continue; }
      let picked = null;
      for (const v of g.variants) {
        if (!v || v.auto) continue;
        if (['system', 'component', 'hybrid', 'style', 'fallback'].includes(v.source)) continue;
        const contours = G.variantContours(v);
        if (!contours || !contours.length) continue;
        const mask = contoursToMask96(contours);
        if (mask) { picked = mask; break; }
      }
      if (picked) {
        const cp = (ch || '').codePointAt(0) || 0;
        found.push({ char: ch, mask: picked, cjk: cp >= 0x2E80, order: idx });
      }
      idx++;
    }
    // Prefer CJK references (the model's training distribution is ~92% CJK),
    // then keep the user's insertion order so the same project yields the same style.
    found.sort((a, b) => (a.cjk === b.cjk ? a.order - b.order : (a.cjk ? -1 : 1)));
    return found.slice(0, maxRefs);
  }

  /* Render the content glyph tightly-fitted exactly like the training rasteriser. */
  function contentMask96(ch) {
    if (typeof document === 'undefined') return null;
    try {
      if (!glyphCanvas) {
        glyphCanvas = document.createElement('canvas'); glyphCanvas.width = 336; glyphCanvas.height = 336;
        gctx = glyphCanvas.getContext('2d', { willReadFrequently: true });
        fitCanvas = document.createElement('canvas'); fitCanvas.width = NSIZE; fitCanvas.height = NSIZE;
        fctx = fitCanvas.getContext('2d', { willReadFrequently: true });
      }
      const px = 196;
      gctx.setTransform(1, 0, 0, 1, 0, 0);
      gctx.fillStyle = '#ffffff'; gctx.fillRect(0, 0, 336, 336);
      gctx.fillStyle = '#000000';
      gctx.textBaseline = 'alphabetic'; gctx.textAlign = 'left';
      gctx.font = `${px}px ${FONT_STACKS[0]}, serif`;
      let advance = 0;
      try { advance = gctx.measureText(ch).width || 0; } catch (e) {}
      if (ch !== ' ' && advance > 0 && advance < px * 0.15) return null;
      gctx.fillText(ch, 35, 250);
      const data = gctx.getImageData(0, 0, 336, 336).data;
      let x0 = 336, y0 = 336, x1 = -1, y1 = -1, ink = 0;
      for (let y = 0; y < 336; y++) {
        for (let x = 0; x < 336; x++) {
          if (data[(y * 336 + x) * 4] < 200) {
            ink++;
            if (x < x0) x0 = x; if (x > x1) x1 = x;
            if (y < y0) y0 = y; if (y > y1) y1 = y;
          }
        }
      }
      if (ink < 6 || x1 < x0 || y1 < y0) return null;
      const cw = x1 - x0 + 1, chh = y1 - y0 + 1;
      const side = NSIZE - NMARGIN * 2;
      const scale = Math.min(side / cw, side / chh);
      const nw = Math.max(1, Math.round(cw * scale)), nh = Math.max(1, Math.round(chh * scale));
      fctx.setTransform(1, 0, 0, 1, 0, 0);
      fctx.fillStyle = '#ffffff'; fctx.fillRect(0, 0, NSIZE, NSIZE);
      fctx.imageSmoothingEnabled = true; fctx.imageSmoothingQuality = 'high';
      fctx.drawImage(glyphCanvas, x0, y0, cw, chh, Math.floor((NSIZE - nw) / 2), Math.floor((NSIZE - nh) / 2), nw, nh);
      const fd = fctx.getImageData(0, 0, NSIZE, NSIZE).data;
      const out = new Float32Array(NSIZE * NSIZE);
      for (let i = 0, p = 0; i < out.length; i++, p += 4) out[i] = 1 - fd[p] / 255;
      return out;
    } catch (e) { return null; }
  }

  function modelInputTensor(ort, content, refs) {
    const C = NSIZE * NSIZE;
    const input = new Float32Array(5 * C);
    input.set(content, 0);
    for (let k = 0; k < NREF; k++) input.set(refs[k % refs.length], (k + 1) * C);
    return new ort.Tensor('float32', input, [1, 5, NSIZE, NSIZE]);
  }

  /* Async neural style transfer: returns vector contours, or null to fall back. */
  async function neuralStyleTransferGlyph(ch, refs, size, threshold) {
    if (!ch || typeof document === 'undefined') return null;
    let th = Number(threshold);
    th = isFinite(th) ? Math.max(0.35, Math.min(0.65, th)) : NTHRESH;
    let models = (refs || []).map((r) => (r && r.mask ? r.mask : r)).filter((m) => m && m.length === NSIZE * NSIZE);
    if (!models.length) return null;
    const names = await ensureModel();
    const content = contentMask96(ch[0]);
    if (!content) return null;
    // If more than 4 refs exist, vary which 4 are used per character so a
    // multi-variant project can show slight natural variety; else repeat refs.
    if (models.length > NREF) {
      const start = hashString(ch) % models.length;
      models = Array.from({ length: NREF }, (_, k) => models[(start + k) % models.length]);
    }
    const ort = root.ort;
    const feeds = {};
    feeds[names.inputName] = modelInputTensor(ort, content, models);
    const results = await neuralSession.run(feeds);
    const out = results[names.outputName] || results[Object.keys(results)[0]];
    const C = NSIZE * NSIZE;
    if (!out || !out.data || out.data.length < C) return null;
    const probs = new Float32Array(C);
    let inkProb = 0;
    for (let i = 0; i < C; i++) {
      const v = out.data[i];
      probs[i] = v < 0 ? 0 : (v > 1 ? 1 : v);
      if (probs[i] >= th) inkProb++;
    }
    const frac = inkProb / C;
    if (frac < 0.012 || frac > 0.62) return null; // reject collapsed predictions
    // Upsample the 128×128 probability map, smooth pixel stairs, threshold, trace.
    const T = Math.max(192, Math.min(320, size || 256));
    let up = G.resizeBilinear(probs, NSIZE, NSIZE, T, T);
    up = G.blurGray(up, T, T, 0.85);
    const gray = new Float32Array(T * T);
    let ink = 0;
    for (let i = 0; i < gray.length; i++) {
      if (up[i] >= th) { gray[i] = 0; ink++; } else gray[i] = 255;
    }
    if (ink / (T * T) < 0.012 || ink / (T * T) > 0.62) return null;
    let contours = [];
    try { contours = G.traceTileGray(gray, T, T, 0.05); } catch (e) { contours = []; }
    return contours && contours.length ? contours : null;
  }

  /* Port of stylefill.analyze_style. */
  function analyzeStyle(project, limit) {
    limit = limit || 80;
    const thickness = [], slants = [], aspects = [], roughs = [];
    let used = 0;
    for (const [ch, g] of Object.entries((project && project.glyphs) || {})) {
      if (used >= limit) break;
      for (const v of (g.variants || [])) {
        if (v.auto || ['system', 'component', 'hybrid', 'style'].includes(v.source)) continue;
        const contours = G.variantContours(v);
        if (!contours || !contours.length) continue;
        const b = G.bounds(contours);
        if (!b) continue;
        const gw = Math.max(1e-6, b[2] - b[0]), gh = Math.max(1e-6, b[3] - b[1]);
        if (gw < 0.08 || gh < 0.08) continue;
        used++;
        aspects.push(gw / gh);
        const strokes = v.strokes || [];
        if (strokes.length) {
          const widths = [], pvals = [], leans = [];
          for (const s of strokes) {
            const baseW = Number(s.width) || 0.07;
            const pts = s.points || [];
            for (const pt of pts) {
              if (pt && pt.length >= 2) {
                const p = pt.length > 2 && pt[2] != null ? Number(pt[2]) : 0.5;
                const pf = G.pressureFactor(p);
                widths.push(baseW * pf); pvals.push(pf);
              }
            }
            if (pts.length >= 2) {
              const dx = Number(pts[pts.length - 1][0]) - Number(pts[0][0]);
              const dy = Number(pts[pts.length - 1][1]) - Number(pts[0][1]);
              if (Math.abs(dy) > 0.16 && Math.abs(dx) < 0.55 * Math.abs(dy)) leans.push(dx / dy);
            }
          }
          if (widths.length) {
            thickness.push(G.median(widths));
            const mp = G.mean(pvals);
            if (mp > 1e-6) roughs.push(G.pstdev(pvals) / mp);
          }
          if (leans.length) slants.push(G.median(leans));
        } else {
          const S = 256;
          const mask = G.rasterizeContours(contours, S);
          let ink = 0; for (let i = 0; i < mask.length; i++) if (mask[i]) ink++;
          if (!ink) { used--; aspects.pop(); break; }
          const bin = new Uint8Array(S * S);
          for (let i = 0; i < bin.length; i++) bin[i] = mask[i] ? 1 : 0;
          const dt = G.distanceInside(bin, S, S);
          const vals = []; for (let i = 0; i < bin.length; i++) if (bin[i]) vals.push(dt[i]);
          const t = 2 * G.percentile(vals, 0.85) / S;
          if (t > 0.01) {
            thickness.push(t);
            let per = 0;
            for (const c of contours) {
              for (let j = 0; j < c.length; j++) {
                const p = c[j], q = c[(j + 1) % c.length];
                per += Math.hypot((q[0] - p[0]) * (S - 1), (q[1] - p[1]) * (S - 1));
              }
            }
            roughs.push(Math.min(0.9, Math.max(0.2, per / (2 * Math.sqrt(ink * Math.PI)) * 0.4)));
          }
        }
        break;
      }
    }
    const n = used;
    if (!n) return { ready: false, sample_count: 0, params: Object.assign({}, DEFAULT_PARAMS), summary: '尚无手写样本，将使用默认风格参数' };
    const params = {
      slant: slants.length ? G.median(slants) : 0.0,
      thickness: thickness.length ? G.median(thickness) : DEFAULT_PARAMS.thickness,
      aspect: 1.0,
      roughness: roughs.length ? G.median(roughs) : DEFAULT_PARAMS.roughness,
      jitter: roughs.length ? G.median(roughs) : DEFAULT_PARAMS.jitter,
    };
    if (aspects.length) {
      const med = G.median(aspects);
      params.aspect = med > 0 ? med / 0.84 : 1.0;
    }
    const cleaned = cleanParams(params);
    const sign = cleaned.slant >= 0 ? '+' : '';
    return {
      ready: true, sample_count: n, params: cleaned,
      summary: `已从 ${n} 个手写字形学习风格：倾斜 ${sign}${cleaned.slant.toFixed(2)} · 笔宽 ${cleaned.thickness.toFixed(3)} · 宽高比 ${cleaned.aspect.toFixed(2)} · 手写质感 ${cleaned.roughness.toFixed(2)}`,
    };
  }

  const api = {
    DEFAULT_PARAMS, PARAM_RANGES, RENDER_SIZE, cleanParams, renderBaseMask,
    baseMask, styledMask, styleTransferGlyph, fallbackRawContours, analyzeStyle,
    ensureModel, neuralInfo, collectStyleRefs, neuralStyleTransferGlyph, NEURAL_ENGINE,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.InkStyle = api;
})(typeof window !== 'undefined' ? window : globalThis);