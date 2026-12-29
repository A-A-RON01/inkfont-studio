/* InkFont Studio — offline OCR & photo tiling.
 * Uses PP-OCRv6 rec-small (bundled ONNX, ~21MB, handwriting-enhanced,
 * 18,708-character dictionary: Chinese/English/digits/symbols) via onnxruntime-web WASM.
 * Model files live under web/offline/ocr/; nothing is fetched from network.
 */
(function (root) {
  'use strict';
  const G = root.InkGeom;
  const state = { ready: null, session: null, keys: null, loading: null, error: null, base: null };

  function baseUrl() {
    if (state.base) return state.base;
    let base = 'offline/';
    try {
      const scripts = Array.from(document.querySelectorAll('script[src]'));
      const hit = scripts.find((s) => /offline\/(ocr\.js|api\.js)/.test(s.src));
      if (hit) base = new URL('../offline/', hit.src).href;
      else base = new URL('offline/', document.baseURI).href;
    } catch (e) { base = 'offline/'; }
    if (!base.endsWith('/')) base += '/';
    state.base = base;
    return base;
  }

  function makeCanvas(w, h) {
    if (typeof OffscreenCanvas !== 'undefined' && typeof document === 'undefined') return new OffscreenCanvas(w, h);
    const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
  }

  function rgbaToGray(data, w, h) {
    const gray = new Float32Array(w * h);
    for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
      gray[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    }
    return gray;
  }

  function otsuThreshold(gray) {
    const hist = new Float64Array(256);
    for (let i = 0; i < gray.length; i++) hist[Math.max(0, Math.min(255, gray[i] | 0))]++;
    return G.otsu(hist, gray.length);
  }

  /* Ensure ORT script + model + keys are loaded. Returns a promise. */
  async function ensureLoaded(onStatus) {
    if (state.ready) return state.ready;
    if (state.loading) return state.loading;
    state.loading = (async () => {
      const B = baseUrl();
      const status = (t) => { if (typeof onStatus === 'function') { try { onStatus(t); } catch (e) {} } };
      status('正在加载离线 OCR 引擎…');
      if (typeof root.ort === 'undefined') {
        await new Promise((resolve, reject) => {
          const sc = document.createElement('script');
          sc.src = B + 'ocr/vendor/ort.wasm.min.js';
          sc.async = true;
          sc.onload = () => resolve();
          sc.onerror = () => reject(new Error('无法加载离线 OCR 引擎脚本'));
          document.head.appendChild(sc);
        });
      }
      const ort = root.ort;
      if (!ort) throw new Error('离线 OCR 引擎未初始化');
      try {
        ort.env.wasm.wasmPaths = B + 'ocr/vendor/';
        ort.env.wasm.numThreads = 1;
        ort.env.wasm.simd = true;
        if (ort.env.logLevel != null) ort.env.logLevel = 'error';
      } catch (e) { /* older builds */ }
      status('正在加载识别模型（约 21MB，仅首次）…');
      const [modelResp, keysResp] = await Promise.all([
        fetch(B + 'ocr/rec.onnx'),
        fetch(B + 'ocr/keys.txt'),
      ]);
      if (!modelResp.ok) throw new Error('离线 OCR 模型缺失：' + modelResp.status);
      if (!keysResp.ok) throw new Error('离线 OCR 字典缺失：' + keysResp.status);
      const modelBuf = await modelResp.arrayBuffer();
      const keysText = await keysResp.text();
      const keys = keysText.split(/\r?\n/);
      status('正在启动识别会话…');
      const session = await ort.InferenceSession.create(modelBuf, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
      state.session = session;
      state.keys = ['', ...keys, ' '];
      state.ready = { inputName: session.inputNames[0], outputName: session.outputNames[0] };
      state.error = null;
      return state.ready;
    })().catch((e) => {
      state.error = String(e.message || e);
      state.loading = null;
      throw e;
    });
    return state.loading;
  }

  /* Recognise one single-character tile from an RGBA crop. */
  async function recognizeGrayTile(gray, w, h) {
    if (w < 6 || h < 6) return { char: null, confidence: null };
    await ensureLoaded();
    const ort = root.ort;
    const thr = otsuThreshold(gray);
    let x0 = w, y0 = h, x1 = -1, y1 = -1, ink = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (gray[y * w + x] < thr) {
          ink++;
          if (x < x0) x0 = x; if (x > x1) x1 = x;
          if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
      }
    }
    if (x1 < x0 || ink < 3) return { char: null, confidence: null };
    // If the tile is mostly dark, invert (white ink on dark board).
    let inverted = false;
    if (ink / (w * h) > 0.55) { inverted = true; }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    const pad = Math.max(8, Math.round(Math.max(bw, bh) * 0.18));
    const side = Math.max(bw, bh) + 2 * pad;
    const canvas = makeCanvas(side, side);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, side, side);
    const img = ctx.createImageData(side, side);
    const d = img.data;
    for (let y = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++) {
        let v = gray[(y + y0) * w + (x + x0)];
        if (inverted) v = 255 - v;
        const o = (((y + pad) * side + (x + pad)) * 4);
        d[o] = d[o + 1] = d[o + 2] = v; d[o + 3] = 255;
      }
    }
    // Fill the rest white.
    for (let i = 0; i < d.length; i += 4) { if (!d[i + 3]) { d[i] = d[i + 1] = d[i + 2] = 255; d[i + 3] = 255; } }
    ctx.putImageData(img, 0, 0);
    // Resize to 48 × 48
    const S = 48;
    const small = makeCanvas(S, S);
    const sctx = small.getContext('2d');
    sctx.imageSmoothingEnabled = true; sctx.imageSmoothingQuality = 'high';
    sctx.drawImage(canvas, 0, 0, side, side, 0, 0, S, S);
    const sd = sctx.getImageData(0, 0, S, S).data;
    const input = new Float32Array(3 * S * S);
    for (let i = 0, p = 0; i < S * S; i++, p += 4) {
      const v = (0.299 * sd[p] + 0.587 * sd[p + 1] + 0.114 * sd[p + 2]) / 255;
      const z = (v - 0.5) / 0.5;
      input[i] = z; input[S * S + i] = z; input[2 * S * S + i] = z;
    }
    const feeds = {};
    feeds[state.ready.inputName] = new ort.Tensor('float32', input, [1, 3, S, S]);
    const results = await state.session.run(feeds);
    const out = results[state.ready.outputName] || results[Object.keys(results)[0]];
    const dims = out.dims; // [1, T, C]
    const T = dims[1], C = dims[2];
    const data = out.data;
    const seq = [];
    const probs = [];
    let prev = -1;
    for (let t = 0; t < T; t++) {
      let best = 0, bestV = -Infinity;
      const off = t * C;
      for (let c = 0; c < C; c++) {
        const v = data[off + c];
        if (v > bestV) { bestV = v; best = c; }
      }
      if (best !== prev && best !== 0) {
        const ch = state.keys[best] != null ? state.keys[best] : '';
        seq.push(ch); probs.push(bestV);
      }
      prev = best;
    }
    let text = seq.join('').trim();
    if (!text) return { char: null, confidence: null };
    // keep the first non-space character
    let ch = '';
    for (const c of Array.from(text)) { if (!/\s/.test(c)) { ch = c; break; } }
    if (!ch) return { char: null, confidence: null };
    const conf = probs.length ? probs.reduce((a, b) => a + b, 0) / probs.length : null;
    return { char: ch, confidence: conf != null ? Math.max(0, Math.min(1, conf)) : null };
  }

  async function recognizeTileRGBA(data, w, h) {
    const gray = rgbaToGray(data, w, h);
    return recognizeGrayTile(gray, w, h);
  }

  /* Grid / auto tiling mirroring fontstudio.imaging.segment_image. */
  function autoTiles(gray, w, h) {
    const blur = G.blurGray(gray, w, h, 1.2);
    const hist = new Float64Array(256);
    for (let i = 0; i < gray.length; i++) hist[Math.max(0, Math.min(255, Math.round(blur[i])))]++;
    const thr = G.otsu(hist, gray.length);
    const mask = new Uint8Array(w * h);
    let ink = 0;
    for (let i = 0; i < gray.length; i++) { if (blur[i] < thr) { mask[i] = 1; ink++; } }
    if (ink / (w * h) > 0.5) { for (let i = 0; i < mask.length; i++) mask[i] = mask[i] ? 0 : 1; }
    const k = Math.max(3, Math.floor(Math.min(h, w) / 80) | 1);
    const dil = G.dilateEllipse(mask, w, h, k);
    const cc = G.connectedComponents(dil, w, h);
    const minArea = 0.0004 * w * h;
    const boxes = [];
    for (let i = 1; i <= cc.count; i++) {
      const c = cc.comps[i];
      const bw = c.x1 - c.x0 + 1, bh = c.y1 - c.y0 + 1;
      if (c.area < minArea) continue;
      if (bw > 0.92 * w || bh > 0.92 * h) continue;
      const pad = Math.round(k * 1.2);
      boxes.push([
        Math.max(0, c.x0 - pad), Math.max(0, c.y0 - pad),
        Math.min(w, c.x1 + 1 + pad), Math.min(h, c.y1 + 1 + pad),
      ]);
    }
    // Merge overlapping boxes: detached dots/radicals of one character often
    // pass the dilation step as separate components but their boxes overlap the
    // main body (e.g. the top dot of 永). Iterate until stable.
    let merged = true;
    while (merged) {
      merged = false;
      outer: for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i], b = boxes[j];
          const ix = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
          const iy = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
          if (ix > 0 && iy > 0) {
            boxes[i] = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
            boxes.splice(j, 1);
            merged = true;
            break outer;
          }
        }
      }
    }
    // Row clustering by vertical overlap, then left-to-right within each row.
    // (A fixed pixel-row bucket scrambles characters when glyph heights vary.)
    const items = boxes.map((bbox) => ({ bbox, cy: (bbox[1] + bbox[3]) / 2, x: bbox[0], hgt: bbox[3] - bbox[1] }));
    const hs = items.map((it) => it.hgt).sort((a, b) => a - b);
    const medH = hs.length ? hs[Math.floor(hs.length / 2)] : h * 0.1;
    const tol = Math.max(4, medH * 0.6);
    items.sort((a, b) => a.cy - b.cy || a.x - b.x);
    const rows = [];
    for (const it of items) {
      const last = rows[rows.length - 1];
      if (last && Math.abs(it.cy - last.cyRef) <= tol) last.items.push(it);
      else rows.push({ cyRef: it.cy, items: [it] });
    }
    const ordered = [];
    for (const row of rows) {
      row.items.sort((a, b) => a.x - b.x);
      for (const it of row.items) ordered.push(it.bbox);
    }
    return ordered.map((bbox, i) => ({ index: i, bbox }));
  }

  function gridTiles(w, h, rows, cols, margin) {
    margin = margin == null ? 0.05 : Math.max(0, Math.min(0.4, Number(margin) || 0));
    rows = Math.floor(Number(rows)); cols = Math.floor(Number(cols));
    if (!Number.isFinite(rows) || !Number.isFinite(cols) || rows < 1 || cols < 1 || rows > 200 || cols > 200 || rows * cols > 10000) {
      throw new Error('网格行/列数无效或超出上限（每边 1–200、总数 ≤10000）');
    }
    const tiles = [];
    let idx = 0;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x0 = Math.floor(c * w / cols), x1 = Math.floor((c + 1) * w / cols);
        const y0 = Math.floor(r * h / rows), y1 = Math.floor((r + 1) * h / rows);
        const mx = Math.floor((x1 - x0) * margin), my = Math.floor((y1 - y0) * margin);
        tiles.push({ index: idx++, bbox: [x0 + mx, y0 + my, x1 - mx, y1 - my] });
        if (x1 - mx <= x0 + mx || y1 - my <= y0 + my) tiles[tiles.length - 1].bbox = [x0, y0, x1, y1];
      }
    }
    return tiles;
  }

  /* Main entry: segment an uploaded image. `imageData` is ImageData of the
   * full image at its natural size. opts: {rows, cols, template, use_ocr, onStatus}. */
  async function segmentImage(imageData, opts) {
    opts = opts || {};
    const w = imageData.width, h = imageData.height;
    const gray = rgbaToGray(imageData.data, w, h);
    let tiles, source;
    const r = Math.floor(Number(opts.rows) || 0), c = Math.floor(Number(opts.cols) || 0);
    if (r !== 0 || c !== 0) {
      tiles = gridTiles(w, h, r, c, opts.margin);
      source = 'grid';
    } else {
      tiles = autoTiles(gray, w, h);
      source = 'auto';
    }
    const template = String(opts.template || '').trim();
    let ocrError = null;
    if (opts.use_ocr && !template) {
      try {
        await ensureLoaded(opts.onStatus);
      } catch (e) { ocrError = String(e.message || e); }
    }
    for (const t of tiles) {
      const [x0, y0, x1, y1] = t.bbox;
      t.char = null; t.method = null;
      if (template && t.index < template.length) {
        t.char = Array.from(template)[t.index]; t.method = 'template';
      } else if (opts.use_ocr) {
        if (ocrError) { t.method = null; }
        else {
          const tw = Math.max(1, x1 - x0), th = Math.max(1, y1 - y0);
          const crop = new Float32Array(tw * th);
          for (let y = 0; y < th; y++) {
            const sy = Math.max(0, Math.min(h - 1, y0 + y));
            for (let x = 0; x < tw; x++) {
              const sx = Math.max(0, Math.min(w - 1, x0 + x));
              crop[y * tw + x] = gray[sy * w + sx];
            }
          }
          try {
            const r = await recognizeGrayTile(crop, tw, th);
            if (r.char) {
              t.char = r.char; t.confidence = r.confidence; t.method = 'ocr';
              t.ocr_engine = 'PP-OCRv6 离线 (WASM，手写增强)';
            }
          } catch (e) { ocrError = String(e.message || e); }
        }
      }
      if (t.method == null) t.char = t.char || null;
    }
    return { width: w, height: h, segmentation: source, tiles, ocr_error: ocrError };
  }

  function ocrInfo() {
    return { available: true, engine: 'PP-OCRv6 离线 (WASM，手写增强)', langs: '中文 / 英文 / 数字 / 欧洲拉丁扩展 / 希腊字母 / 日文假名（韩文与西里尔字母可手动填字）', bundled: true };
  }

  const api = { ensureLoaded, recognizeGrayTile, recognizeTileRGBA, autoTiles, gridTiles, segmentImage, ocrInfo, rgbaToGray };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.InkOcr = api;
})(typeof window !== 'undefined' ? window : globalThis);
