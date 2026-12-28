/* InkFont Studio — fully offline backend implemented in the browser.
 * Replaces the Python FastAPI server for Android/iOS Capacitor builds and for
 * browser PWA offline mode (?offline=1): projects live in IndexedDB, glyph
 * synthesis / local AI / OCR / TTF building all run inside the WebView.
 */
(function (root) {
  'use strict';
  const G = root.InkGeom, Ids = root.InkIds, Style = root.InkStyle, FB = root.InkFontBuilder, Ocr = root.InkOcr;

  const DB_NAME = 'inkfont-studio-offline';
  const STORE = 'projects';
  const VALID_POS = ['default', 'left', 'right', 'top', 'bottom', 'middle', 'inside', 'enclosing', 'overlay'];
  const state = {
    ready: false, loading: null, ids: null, mem: new Map(), db: null, dbFailed: false,
    uploads: new Map(), fontUrls: [], base: null, version: '0.6.0',
  };

  function nowSec() { return Date.now() / 1000; }
  function clone(x) { return typeof structuredClone === 'function' ? structuredClone(x) : JSON.parse(JSON.stringify(x)); }
  function sleep0() { return new Promise((r) => setTimeout(r, 0)); }
  function err(status, detail) { const e = new Error(detail); e.status = status; e.detail = detail; return e; }
  function offlineBase() {
    if (state.base) return state.base;
    let b = 'offline/';
    try {
      const hit = Array.from(document.querySelectorAll('script[src]')).find((s) => /offline\/(api\.js|ocr\.js)/.test(s.src));
      b = new URL(hit ? '../offline/' : 'offline/', hit ? hit.src : document.baseURI).href;
    } catch (e) { b = 'offline/'; }
    if (!b.endsWith('/')) b += '/';
    state.base = b;
    return b;
  }
  function rid(prefix, len) {
    let s = prefix;
    const chars = 'abcdef0123456789';
    for (let i = 0; i < len; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return s;
  }
  function cleanPosition(p) { return VALID_POS.includes(p) ? p : 'default'; }
  function cleanBrush(b) { return ['pen', 'brush', 'marker'].includes(b) ? b : 'pen'; }
  function cleanTransform(t) {
    t = t || {};
    const f = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
    return { sx: f(t.sx, 1.0, 0.1, 5), sy: f(t.sy, 1.0, 0.1, 5), dx: f(t.dx, 0, -1, 1), dy: f(t.dy, 0, -1, 1), rot: f(t.rot, 0, -180, 180) };
  }
  function cleanStrokes(strokes, fallbackBrush) {
    const out = [];
    for (const s of strokes || []) {
      if (!s || typeof s !== 'object') continue;
      const pts = [];
      for (const p of s.points || []) {
        if (Array.isArray(p) && p.length >= 2) {
          const x = Number(p[0]), y = Number(p[1]), pr = p.length > 2 && p[2] != null ? Number(p[2]) : 0.5;
          if (Number.isFinite(x) && Number.isFinite(y)) pts.push([x, y, Number.isFinite(pr) ? Math.max(0, Math.min(1, pr)) : 0.5]);
        }
      }
      let w = Number(s.width); w = Number.isFinite(w) ? Math.max(0.005, Math.min(0.4, w)) : 0.07;
      if (pts.length) {
        const item = { points: pts, width: w };
        if (s.brush) item.brush = cleanBrush(s.brush);
        else if (fallbackBrush) item.brush = fallbackBrush;
        out.push(item);
      }
    }
    return out;
  }
  function contoursFromStrokes(strokes, brush) {
    const out = [];
    for (const s of strokes || []) {
      const poly = G.strokeToPolygon(Object.assign({}, s, { brush: s.brush || brush }));
      if (poly && poly.length >= 3) out.push(poly);
    }
    return out;
  }

  /* ------------------------------ IndexedDB -------------------------------- */
  function openDb() {
    if (state.db) return Promise.resolve(state.db);
    if (state.dbFailed || typeof indexedDB === 'undefined') return Promise.resolve(null);
    return new Promise((resolve) => {
      let req;
      try { req = indexedDB.open(DB_NAME, 1); } catch (e) { state.dbFailed = true; resolve(null); return; }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
      };
      req.onsuccess = () => { state.db = req.result; resolve(state.db); };
      req.onerror = () => { state.dbFailed = true; resolve(null); };
      req.onblocked = () => { state.dbFailed = true; resolve(null); };
    });
  }
  function idbReq(mode, fn) {
    return openDb().then((db) => {
      if (!db) return null;
      return new Promise((resolve, reject) => {
        let tx;
        try { tx = db.transaction(STORE, mode); } catch (e) { reject(e); return; }
        const store = tx.objectStore(STORE);
        let result;
        try { result = fn(store); } catch (e) { reject(e); return; }
        tx.oncomplete = () => resolve(result && 'result' in result ? result.result : true);
        tx.onerror = () => reject(tx.error || new Error('IndexedDB 事务失败'));
        tx.onabort = () => reject(tx.error || new Error('IndexedDB 事务中止（可能存储空间不足）'));
      });
    });
  }

  /* ------------------------------- boot / info ------------------------------ */
  async function init() {
    if (state.ready) return;
    if (state.loading) return state.loading;
    state.loading = (async () => {
      const B = offlineBase();
      const db = new Ids.IDSDatabase();
      let full = false;
      try {
        const r = await fetch(B + 'ids.tsv');
        if (r.ok) {
          const txt = await r.text();
          db.loadTsv(txt, true);
          full = db.entries > 1000;
        }
      } catch (e) { /* fall through to sample */ }
      if (!full) {
        try {
          const rs = await fetch(B + 'ids_sample.tsv');
          if (rs.ok) db.loadTsv(await rs.text(), false);
        } catch (e) { /* empty */ }
      }
      state.ids = db;
      await openDb();
      state.ready = true;
    })();
    try { await state.loading; } catch (e) { state.loading = null; throw e; }
  }

  function charsetsInfo() {
    const names = root.InkCharsets ? root.InkCharsets.names : {};
    const data = root.InkCharsets ? root.InkCharsets.data : {};
    return Object.entries(names).map(([id, desc]) => ({ id, desc, count: Array.from(data[id] || '').length }));
  }
  function getCharset(name) {
    const k = String(name || 'gb2312').toLowerCase();
    const s = root.InkCharsets && root.InkCharsets.data[k];
    return s ? Array.from(new Set(Array.from(s))) : Array.from(new Set(Array.from(name || '')));
  }
  function aiStatus() {
    const ni = (Style && Style.neuralInfo) ? Style.neuralInfo() : { engine: '神经网络风格迁移', model: 'models/style_transfer.onnx' };
    return {
      enabled: true, external_enabled: false, local_available: true,
      engine: 'neural_style',
      local: {
        available: true,
        name: '神经网络风格迁移（多尺度 AdaIN + 局部交叉注意力 U-Net，ONNX）',
        hint: '内置离线神经网络：以你手写的至多 4 个字形为风格参考，把任意字的骨架迁移为你的笔迹（笔宽、倾斜、曲率、质感）；无手写样本时回退到参数化风格。',
      },
      external: { enabled: false, base_url: null, model: null },
      base_url: null, model: null, neural: ni,
      hint: '完全离线模式下使用内置神经网络风格迁移模型（ONNX，无需网络/密钥）。',
    };
  }
  function idsInfo() {
    if (!state.ids) return { source: null, is_full: false, entries: 0, hint: 'IDS 尚未加载' };
    const info = state.ids.sourceInfo();
    return Object.assign({}, info, { source: 'offline/' + info.source });
  }
  function info() {
    return {
      version: state.version,
      offline: true,
      charsets: charsetsInfo(),
      ids: idsInfo(),
      fallback: { path: '系统字体（Canvas 2D）', available: true },
      ai: aiStatus(),
      ocr: Ocr ? Ocr.ocrInfo() : { available: false },
      platforms: ['Android / iOS 原生离线（Capacitor + 内置离线引擎）', 'Web/PWA 离线模式 (?offline=1)', 'Windows/Linux/macOS 桌面壳体（Python 本地服务）'],
    };
  }

  /* -------------------------------- projects ------------------------------- */
  function defaultSettings() {
    return {
      family: 'InkFont', style: 'Regular', upm: 1000, synth_enabled: true,
      fallback_enabled: true, style_fill_enabled: true, fallback_font: null, variants_per_char: 3, style_threshold: 0.5,
    };
  }
  function newProject(name) {
    const t = nowSec();
    return {
      id: rid('p', 10), name: String(name || 'My Handwriting').trim().slice(0, 60) || 'My Handwriting',
      created: t, updated: t, settings: defaultSettings(), glyphs: {}, meta: { schema: 1, offline: true },
    };
  }
  function summary(project) {
    const counts = {};
    const keys = ['hand', 'photo', 'ai', 'style', 'component', 'hybrid', 'system'];
    for (const k of keys) counts[k] = 0;
    let variantsTotal = 0;
    for (const g of Object.values(project.glyphs || {})) {
      const vs = g.variants || [];
      variantsTotal += vs.length;
      if (!vs.length) continue;
      const primary = vs.find((v) => !v.auto) || vs[0];
      const src = primary.source || 'hand';
      counts[src] = (counts[src] || 0) + 1;
    }
    return { chars: Object.keys(project.glyphs || {}).length, variants: variantsTotal, by_source: counts };
  }
  async function getProject(pid) {
    if (state.mem.has(pid)) return state.mem.get(pid);
    let p = null;
    try { p = await idbReq('readonly', (s) => s.get(pid)); } catch (e) { p = null; }
    if (p) state.mem.set(pid, p);
    return p || null;
  }
  async function saveProject(p) {
    p.updated = nowSec();
    state.mem.set(p.id, p);
    try { await idbReq('readwrite', (s) => s.put(p)); } catch (e) {
      // Keep working in memory but tell the caller storage is constrained.
      if (e && /quota|space|存储/i.test(String(e.message || e))) throw err(507, '离线存储空间不足：请删除旧项目或减少自动字形数量后重试');
    }
    return p;
  }
  function requireProject(pid) {
    return getProject(pid).then((p) => { if (!p) throw err(404, 'project not found'); return p; });
  }
  async function listProjects() {
    const map = new Map();
    try {
      const arr = await idbReq('readonly', (s) => s.getAll());
      if (Array.isArray(arr)) for (const p of arr) map.set(p.id, p);
    } catch (e) { /* memory only */ }
    for (const [id, p] of state.mem) map.set(id, p);
    return Array.from(map.values()).sort((a, b) => (b.updated || 0) - (a.updated || 0)).map((p) => ({
      id: p.id, name: p.name || p.id, updated: p.updated || 0, glyph_count: Object.keys(p.glyphs || {}).length,
    }));
  }
  function ensureGlyph(p, ch) {
    let g = p.glyphs[ch];
    if (!g) { g = { char: ch, variants: [] }; p.glyphs[ch] = g; }
    return g;
  }
  function nextVariantId(variants) {
    let n = 0;
    for (const v of variants) { const m = /^v(\d+)$/.exec(String(v.id || '')); if (m) n = Math.max(n, parseInt(m[1], 10)); }
    return 'v' + (n + 1);
  }
  function addVariant(p, ch, data) {
    if (!ch || Array.from(ch).length !== 1) throw err(400, 'char must be a single unicode character');
    const g = ensureGlyph(p, ch);
    const v = {
      id: nextVariantId(g.variants), source: data.source || 'hand',
      strokes: data.strokes || [], contours: data.contours || [],
      width: Number.isFinite(Number(data.width)) ? Number(data.width) : 0.07,
      brush: cleanBrush(data.brush || 'pen'), engine: data.engine == null ? null : data.engine,
      advance: data.advance == null ? null : data.advance,
      position: cleanPosition(data.position), transform: cleanTransform(data.transform),
      auto: !!data.auto, note: data.note || '', created: nowSec(),
    };
    if (data.leaves) v.leaves = data.leaves;
    g.variants.push(v);
    return v;
  }
  function findVariant(p, ch, vid) {
    const g = (p.glyphs || {})[ch];
    if (!g) return null;
    return (g.variants || []).find((v) => v.id === vid) || null;
  }
  function removeAutoVariants(p, ch) {
    const g = (p.glyphs || {})[ch];
    if (g) g.variants = (g.variants || []).filter((v) => !v.auto);
  }
  function hasManual(p, ch) {
    const g = (p.glyphs || {})[ch];
    return !!(g && (g.variants || []).some((v) => !v.auto && v.source !== 'system'));
  }
  function hasGeneratedAuto(p, ch) {
    const g = (p.glyphs || {})[ch];
    return !!(g && (g.variants || []).some((v) => v.auto && ['component', 'hybrid', 'style'].includes(v.source)));
  }
  function charsFromBody(body) {
    body = body || {};
    if (typeof body.chars === 'string') return Array.from(new Set(Array.from(body.chars)));
    if (Array.isArray(body.chars)) return Array.from(new Set(body.chars.filter((c) => typeof c === 'string' && Array.from(c).length === 1)));
    if (body.charset) return getCharset(body.charset);
    return [];
  }
  function fallbackRaw(ch) {
    try { return Style.fallbackRawContours(ch); } catch (e) { return null; }
  }

  /* --------------------------- synthesis / explain -------------------------- */
  async function synthesizeProject(p, chars, allowSystem) {
    const stats = { requested: chars.length, synthesized: 0, hybrid: 0, skipped_hand: 0, failed: 0, missing_components: [], examples: [] };
    const missing = new Map();
    let idx = 0;
    for (const ch of chars) {
      if (++idx % 300 === 0) await sleep0();
      if (!ch || Array.from(ch).length !== 1) continue;
      if (Ids.hasHand(p, ch)) { stats.skipped_hand++; continue; }
      const res = Ids.synthesizeVariant(p, ch, allowSystem, fallbackRaw, state.ids);
      if (!res) { stats.failed++; continue; }
      if (res.error) {
        stats.failed++;
        if (res.missing) {
          const key = res.missing.char + '\u0000' + res.missing.position;
          const cur = missing.get(key) || { char: res.missing.char, position: res.missing.position, count: 0 };
          cur.count++; missing.set(key, cur);
        }
        continue;
      }
      removeAutoVariants(p, ch);
      const v = addVariant(p, ch, { source: res.source, contours: res.contours, auto: true, note: 'IDS radical synthesis', engine: 'ids' });
      v.leaves = res.leaves || [];
      stats.synthesized++;
      if (res.source === 'hybrid') stats.hybrid++;
      if (stats.examples.length < 12) stats.examples.push({ char: ch, source: res.source });
    }
    stats.missing_components = Array.from(missing.values()).sort((a, b) => b.count - a.count).slice(0, 30);
    return stats;
  }

  /* ------------------------------- AI completion --------------------------- */
  async function styleComplete(p, chars, opts) {
    opts = opts || {};
    const useIds = opts.use_ids !== false;
    const limit = 3000;
    const skipExisting = !!opts.skip_existing;
    const overrides = opts.overrides && typeof opts.overrides === 'object' ? opts.overrides : null;
    const styleInfo = Style.analyzeStyle(p);
    const params = Style.cleanParams(Object.assign({}, styleInfo.params || {}, overrides || {}));
    let styleRefs = [];
    let neuralReady = false;
    try { styleRefs = Style.collectStyleRefs(p); } catch (e) { styleRefs = []; }
    if (styleRefs.length) {
      try { await Style.ensureModel(); neuralReady = true; } catch (e) { neuralReady = false; }
    }
    const charsAll = Array.from(new Set(chars)).filter((c) => typeof c === 'string' && Array.from(c).length === 1 && !/^\s$/.test(c) && !/\s/.test(c));
    let skippedHand = 0, skippedAuto = 0;
    const workAll = [];
    for (const ch of charsAll) {
      if (hasManual(p, ch)) skippedHand++;
      else if (skipExisting && hasGeneratedAuto(p, ch)) skippedAuto++;
      else workAll.push(ch);
    }
    const truncated = Math.max(0, workAll.length - limit);
    const work = workAll.slice(0, limit);
    const out = {
      requested: charsAll.length, completed: 0, completed_chars: [], component: 0, local_style: 0,
      neural_style: 0, heuristic_style: 0, style_refs: styleRefs.length, neural_ready: neuralReady,
      engine: neuralReady && styleRefs.length ? 'neural_style' : 'local_style',
      skipped_hand: skippedHand, skipped_auto: skippedAuto, failed: [], failed_count: 0,
      truncated, style: params, style_ready: !!styleInfo.ready,
    };
    const synthOn = p.settings ? p.settings.synth_enabled !== false : true;
    let idx = 0;
    for (const ch of work) {
      if (++idx % 20 === 0) await sleep0();
      let done = false;
      if (useIds && synthOn) {
        const res = Ids.synthesizeVariant(p, ch, false, fallbackRaw, state.ids);
        if (res && !res.error && res.contours && res.contours.length) {
          removeAutoVariants(p, ch);
          const v = addVariant(p, ch, { source: res.source, contours: res.contours, auto: true, note: 'IDS radical synthesis', engine: 'ids' });
          v.leaves = res.leaves || [];
          out.component++; out.completed++; out.completed_chars.push(ch); done = true;
        }
      }
      if (done) continue;
      let contours = null, neuralUsed = false;
      if (neuralReady && styleRefs.length) {
        try {
          const styleThreshold = Math.max(0.35, Math.min(0.65, Number((p.settings || {}).style_threshold ?? 0.5) || 0.5));
          contours = await Style.neuralStyleTransferGlyph(ch, styleRefs, 256, styleThreshold);
          neuralUsed = !!(contours && contours.length);
        } catch (e) { contours = null; neuralUsed = false; }
      }
      if (!contours) {
        try { contours = Style.styleTransferGlyph(ch, params); } catch (e) { contours = null; }
      }
      if (contours && contours.length) {
        removeAutoVariants(p, ch);
        addVariant(p, ch, {
          source: 'style', contours, auto: true,
          note: neuralUsed ? 'neural few-shot style transfer (AdaIN + cross-attention U-Net)' : 'local parametric style fallback',
          engine: neuralUsed ? 'neural_style' : 'local_style',
        });
        out.local_style++;
        out[neuralUsed ? 'neural_style' : 'heuristic_style']++;
        out.completed++; out.completed_chars.push(ch);
      } else {
        out.failed.push({ char: ch, reason: '风格迁移失败' });
      }
    }
    out.failed_count = out.failed.length;
    out.failed = out.failed.slice(0, 40);
    return out;
  }

  /* --------------------------------- photo -------------------------------- */
  function loadImageFile(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('无法解码图片')); };
      img.src = url;
    });
  }
  async function decodeImageFile(file) {
    if (!file) throw err(400, '缺少图片文件（请重新选择照片）');
    try {
      if (typeof createImageBitmap === 'function') {
        const bmp = await createImageBitmap(file);
        return { source: bmp, width: bmp.width, height: bmp.height, close: () => { try { bmp.close(); } catch (e) {} } };
      }
    } catch (e) { /* fall back to <img> */ }
    const img = await loadImageFile(file);
    return { source: img, width: img.naturalWidth || img.width, height: img.naturalHeight || img.height, close: () => {} };
  }
  async function photoSegment(p, body) {
    const file = body.get('file');
    const rows = parseInt(body.get('rows') || '0', 10) || 0;
    const cols = parseInt(body.get('cols') || '0', 10) || 0;
    const template = String(body.get('template') || '');
    const useOcr = String(body.get('use_ocr') || '') === 'true';
    const dec = await decodeImageFile(file);
    const MAX_SIDE = 2400;
    let scale = Math.min(1, MAX_SIDE / Math.max(dec.width, dec.height));
    const w = Math.max(1, Math.round(dec.width * scale)), h = Math.max(1, Math.round(dec.height * scale));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h);
    ctx.drawImage(dec.source, 0, 0, w, h);
    let imageData;
    try { imageData = ctx.getImageData(0, 0, w, h); } catch (e) { dec.close(); throw err(400, '读取图片像素失败：' + (e.message || e)); }
    dec.close();
    const gray = Ocr.rgbaToGray(imageData.data, w, h);
    const imageId = rid('img_', 10);
    state.uploads.set(imageId, { pid: p.id, width: w, height: h, gray });
    let res;
    try {
      res = await Ocr.segmentImage(imageData, { rows, cols, template, use_ocr: useOcr });
    } catch (e) {
      throw err(400, '切字失败: ' + (e.message || e));
    }
    res.image_id = imageId;
    res.thumb_meta = { width: res.width, height: res.height };
    return res;
  }
  async function photoImport(p, body) {
    const up = state.uploads.get(body.image_id);
    if (!up || up.pid !== p.id) throw err(404, '上传的图片不存在（可能已过期，请重新加载照片并切字）');
    const added = [], failed = [];
    const defaultPos = cleanPosition(body.position || 'default');
    for (const t of body.tiles || []) {
      const ch = String(t.char || '').trim();
      if (Array.from(ch).length !== 1) { failed.push({ index: t.index, reason: '字符为空或不是单个字符' }); continue; }
      const bbox = t.bbox;
      if (!Array.isArray(bbox) || bbox.length !== 4) { failed.push({ index: t.index, reason: 'bbox 无效' }); continue; }
      const x0 = Math.max(0, Math.floor(bbox[0])), y0 = Math.max(0, Math.floor(bbox[1]));
      const x1 = Math.min(up.width, Math.ceil(bbox[2])), y1 = Math.min(up.height, Math.ceil(bbox[3]));
      const cw = x1 - x0, chh = y1 - y0;
      if (cw < 2 || chh < 2) { failed.push({ index: t.index, reason: '该区域没有可描摹的笔画' }); continue; }
      const crop = new Float32Array(cw * chh);
      for (let y = 0; y < chh; y++) {
        const sy = y0 + y;
        for (let x = 0; x < cw; x++) crop[y * cw + x] = up.gray[sy * up.width + x0 + x];
      }
      let contours = [];
      try { contours = G.traceTileGray(crop, cw, chh, 0.04); } catch (e) { contours = []; }
      if (!contours || !contours.length) { failed.push({ index: t.index, reason: '该区域没有可描摹的笔画' }); continue; }
      const v = addVariant(p, ch, { source: 'photo', contours, position: t.position || defaultPos, note: 'photo:' + body.image_id });
      added.push({ index: t.index, char: ch, variant: v.id });
    }
    return { ok: true, added, failed, summary: summary(p) };
  }

  /* -------------------------------- coverage ------------------------------- */
  function coverage(p, charset) {
    const chars = getCharset(charset);
    let manual = 0, component = 0, style = 0, missing = 0;
    const preferred = [], others = [];
    const isCjk = (ch) => { const cp = ch.codePointAt(0); return (cp >= 0x4E00 && cp <= 0x9FFF) || (cp >= 0x3400 && cp <= 0x4DBF) || (cp >= 0xF900 && cp <= 0xFAFF); };
    for (const ch of chars) {
      const g = (p.glyphs || {})[ch];
      const vs = g ? (g.variants || []) : [];
      if (vs.some((v) => !v.auto && v.source !== 'system')) { manual++; continue; }
      const alnum = (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9');
      if (isCjk(ch) || alnum) { if (preferred.length < 80) preferred.push(ch); }
      else if (!/\s/.test(ch) && others.length < 80) others.push(ch);
      if (vs.some((v) => v.source === 'component' || v.source === 'hybrid')) component++;
      else if (vs.some((v) => v.source === 'style' || v.engine === 'local_style')) style++;
      else missing++;
    }
    const next = preferred.length ? preferred : others;
    return {
      charset, total: chars.length, manual, component, style, missing, covered: manual + component + style,
      fallback_available: true, next_unwritten: next.join(''),
    };
  }

  /* ------------------------------- build fonts ----------------------------- */
  function cleanProjectForBuild(p) {
    // structuredClone-friendly plain object
    return clone(p);
  }
  async function buildProject(p, body) {
    const charset = body.charset || 'gb2312';
    const custom = body.custom_chars;
    if (charset === 'custom' && !custom) throw err(400, 'charset=custom 时必须提供 custom_chars');
    const res = await FB.buildFont(cleanProjectForBuild(p), {
      charset: charset === 'custom' ? 'custom' : charset,
      custom_chars: charset === 'custom' ? custom : null,
      family: body.family, style: body.style,
      include_fallback: body.include_fallback, allow_hybrid: body.allow_hybrid !== undefined ? !!body.allow_hybrid : true,
      variants_max: body.variants_max, style_fill: body.style_fill,
    }, state.ids);
    // Blob URLs for download & @font-face preview; revoke on next build to free memory.
    for (const u of state.fontUrls) { try { URL.revokeObjectURL(u); } catch (e) {} }
    state.fontUrls = [];
    const ttfUrl = URL.createObjectURL(new Blob([res.ttf], { type: 'font/ttf' }));
    state.fontUrls.push(ttfUrl);
    let woffUrl = null;
    if (res.woff) { woffUrl = URL.createObjectURL(new Blob([res.woff], { type: 'font/woff' })); state.fontUrls.push(woffUrl); }
    const report = res.report;
    report.url = ttfUrl;
    report.woff_url = woffUrl;
    report.offline = true;
    delete report.glyph_count;
    return report;
  }

  async function fontLookup(pid, filename) {
    // Fonts are kept as blob URLs returned by /build; re-building is cheap and
    // no filesystem endpoint is needed offline. This stub keeps route parity.
    throw err(404, '离线模式下请使用「生成字体」结果里的下载按钮');
  }

  function treeToDict(node) {
    if (!node) return null;
    if (node.type === 'leaf') return { type: 'leaf', char: node.char };
    const pos = Ids.OP_POSITIONS[node.op] || [];
    return { type: 'node', op: node.op, children: node.children.map((c, i) => ({ pos: pos[i] || 'other', node: treeToDict(c) })) };
  }

  /* -------------------------------- router --------------------------------- */
  async function request(path, init) {
    await init_ready();
    const initObj = init || {};
    const method = String(initObj.method || 'GET').toUpperCase();
    let rawBody = initObj.body;
    let json = null;
    if (rawBody && !(typeof FormData !== 'undefined' && rawBody instanceof FormData)) {
      if (typeof rawBody === 'string') { try { json = JSON.parse(rawBody); } catch (e) { json = {}; } }
      else json = rawBody;
    }
    const u = new URL(path, 'http://offline.local');
    const pathname = decodeURIComponent(u.pathname);
    const query = u.searchParams;
    let m;

    if (pathname === '/api/health') return { ok: true, name: 'InkFont Studio (offline)', version: state.version, offline: true, time: nowSec() };
    if (pathname === '/api/info') return info();
    if (pathname === '/api/ai/status') return aiStatus();
    if ((m = /^\/api\/idinfo\/(.+)$/.exec(pathname))) {
      const ch = Array.from(m[1])[0] || '';
      const node = state.ids.tree(ch);
      return { char: ch, has_ids: !!node, raw: state.ids.raw(ch).slice(0, 3), tree: node ? treeToDict(node) : null };
    }
    if (pathname === '/api/projects' && method === 'GET') return { projects: await listProjects() };
    if (pathname === '/api/projects' && method === 'POST') {
      const p = newProject((json && json.name) || 'My Handwriting');
      await saveProject(p);
      const out = clone(p); out.summary = summary(p); return out;
    }
    if ((m = /^\/api\/projects\/([^/]+)$/.exec(pathname))) {
      const pid = m[1];
      if (method === 'GET') { const p = await requireProject(pid); const out = clone(p); out.summary = summary(p); return out; }
      if (method === 'PATCH') {
        const p = await requireProject(pid);
        if (json && typeof json.name === 'string' && json.name.trim()) p.name = json.name.trim().slice(0, 60);
        if (json && json.settings && typeof json.settings === 'object') {
          p.settings = p.settings || defaultSettings();
          for (const [k, v] of Object.entries(json.settings)) {
            if (['family', 'style', 'fallback_font'].includes(k)) { if (typeof v === 'string') p.settings[k] = v; }
            else if (['upm', 'variants_per_char'].includes(k)) { const n = parseInt(v, 10); if (Number.isFinite(n)) p.settings[k] = n; }
            else if (k === 'style_threshold') { const n = Number(v); if (Number.isFinite(n)) p.settings[k] = Math.max(0.35, Math.min(0.65, n)); }
            else if (['synth_enabled', 'fallback_enabled', 'style_fill_enabled'].includes(k)) p.settings[k] = !!v;
          }
        }
        await saveProject(p);
        const out = clone(p); out.summary = summary(p); return out;
      }
      if (method === 'DELETE') {
        await requireProject(pid);
        state.mem.delete(pid);
        try { await idbReq('readwrite', (s) => s.delete(pid)); } catch (e) {}
        return { ok: true };
      }
    }
    if ((m = /^\/api\/projects\/([^/]+)\/glyphs$/.exec(pathname)) && method === 'GET') {
      const p = await requireProject(m[1]);
      const out = [];
      for (const [ch, g] of Object.entries(p.glyphs || {})) {
        const vs = g.variants || [];
        out.push({
          char: ch,
          variants: vs.map((v) => ({ id: v.id, source: v.source, position: v.position || 'default', auto: !!v.auto, strokes: (v.strokes || []).length, contours: (v.contours || []).length })),
          primary: (vs.find((v) => !v.auto) || vs[0] || {}).source || null,
        });
      }
      out.sort((a, b) => a.char.codePointAt(0) - b.char.codePointAt(0));
      return { glyphs: out, summary: summary(p) };
    }
    if ((m = /^\/api\/projects\/([^/]+)\/glyphs\/(.+)$/.exec(pathname))) {
      const pid = m[1]; let rest = m[2];
      const parts = rest.split('/');
      const ch = parts[0];
      const p = await requireProject(pid);
      if (parts.length === 1 && method === 'POST') {
        if (Array.from(ch).length !== 1) throw err(400, 'char 必须是单个字符');
        const body = json || {};
        const brush = cleanBrush(body.brush_style || body.brush || 'pen');
        const strokes = cleanStrokes(body.strokes || [], brush);
        let contours = Array.isArray(body.contours) ? body.contours : [];
        if (!contours.length && strokes.length) contours = contoursFromStrokes(strokes, brush);
        if (!contours.length) throw err(400, '没有有效的笔画或轮廓');
        const v = addVariant(p, ch, {
          source: body.source || 'hand', strokes, contours: body.contours ? body.contours : [],
          width: body.width, brush, advance: body.advance, position: body.position || 'default',
          transform: body.transform, auto: !!body.auto, note: body.note || '', engine: body.engine,
        });
        await saveProject(p);
        return { ok: true, variant: v, summary: summary(p) };
      }
      if (parts.length === 3 && parts[1] === 'variants') {
        const vid = parts[2];
        const v = findVariant(p, ch, vid);
        if (!v) throw err(404, 'variant not found');
        if (parts.length === 4 && parts[3] === 'reverse' && method === 'POST') {
          const idx = parseInt((json && json.stroke) || 0, 10) || 0;
          const strokes = v.strokes || [];
          if (idx >= 0 && idx < strokes.length) { strokes[idx].points = (strokes[idx].points || []).slice().reverse(); v.strokes = strokes; v.contours = []; }
          await saveProject(p);
          return { ok: true, variant: v };
        }
        if (method === 'PUT') {
          const body = json || {};
          if ('strokes' in body) { v.strokes = cleanStrokes(body.strokes, v.brush); v.contours = []; }
          if ('brush' in body || 'brush_style' in body) {
            const nb = cleanBrush(body.brush_style != null ? body.brush_style : body.brush);
            v.brush = nb;
            if (v.strokes && v.strokes.length) {
              v.strokes = v.strokes.map((s) => Object.assign({}, s, { brush: nb }));
              v.contours = [];
            }
          }
          if ('contours' in body && body.contours && body.contours.length) v.contours = body.contours;
          if ('width' in body) { const w = Number(body.width); if (Number.isFinite(w)) v.width = Math.max(0.005, Math.min(0.4, w)); }
          if ('position' in body) v.position = cleanPosition(body.position);
          if ('advance' in body) v.advance = body.advance;
          if ('transform' in body) v.transform = cleanTransform(body.transform);
          if ('note' in body && typeof body.note === 'string') v.note = body.note.slice(0, 200);
          if ('source' in body && body.source) v.source = body.source;
          await saveProject(p);
          return { ok: true, variant: v, summary: summary(p) };
        }
        if (method === 'DELETE') {
          const g = p.glyphs[ch];
          const before = g.variants.length;
          g.variants = g.variants.filter((x) => x.id !== vid);
          if (!g.variants.length) delete p.glyphs[ch];
          if (g.variants.length === before && p.glyphs[ch]) throw err(404, 'variant not found');
          await saveProject(p);
          return { ok: true, summary: summary(p) };
        }
      }
    }
    if ((m = /^\/api\/projects\/([^/]+)\/synthesize$/.exec(pathname)) && method === 'POST') {
      const p = await requireProject(m[1]);
      let chars = charsFromBody(json || {});
      if (!chars.length) throw err(400, '请提供 chars 或 charset');
      if (chars.length > 30000) chars = chars.slice(0, 30000);
      const stats = await synthesizeProject(p, chars, !!(json && json.allow_system));
      await saveProject(p);
      stats.summary = summary(p);
      return stats;
    }
    if ((m = /^\/api\/projects\/([^/]+)\/explain\/(.+)$/.exec(pathname))) {
      const p = await requireProject(m[1]);
      const ch = Array.from(m[2])[0] || '';
      return Ids.explainChar(p, ch, state.ids);
    }
    if ((m = /^\/api\/projects\/([^/]+)\/components$/.exec(pathname))) {
      const p = await requireProject(m[1]);
      return { components: Ids.componentLibrary(p) };
    }
    if ((m = /^\/api\/projects\/([^/]+)\/photo\/segment$/.exec(pathname)) && method === 'POST') {
      const p = await requireProject(m[1]);
      if (!(rawBody instanceof FormData)) throw err(400, '缺少 multipart/form-data 图片');
      return photoSegment(p, rawBody);
    }
    if ((m = /^\/api\/projects\/([^/]+)\/photo\/import$/.exec(pathname)) && method === 'POST') {
      const p = await requireProject(m[1]);
      const res = await photoImport(p, json || {});
      await saveProject(p);
      res.summary = summary(p);
      return res;
    }
    if ((m = /^\/api\/projects\/([^/]+)\/style\/analyze$/.exec(pathname))) {
      const p = await requireProject(m[1]);
      const a = Style.analyzeStyle(p);
      a.fallback_available = true;
      try {
        const refs = Style.collectStyleRefs(p);
        a.style_refs = refs.length;
        a.neural = Style.neuralInfo();
        a.engine = refs.length ? 'neural_style' : 'parametric_fallback';
      } catch (e) { a.style_refs = 0; a.engine = 'parametric_fallback'; }
      return a;
    }
    if ((m = /^\/api\/projects\/([^/]+)\/style\/complete$/.exec(pathname)) && method === 'POST') {
      const p = await requireProject(m[1]);
      let chars = charsFromBody(json || {});
      if (!chars.length) throw err(400, '请提供要补全的字符（chars 或 charset）');
      if (chars.length > 3000) chars = chars.slice(0, 3000);
      const skip = json && json.skip_existing != null ? !!json.skip_existing : (json && 'charset' in json && !('chars' in json));
      const stats = await styleComplete(p, chars, { use_ids: json.use_ids !== false, skip_existing: skip, overrides: json.overrides });
      await saveProject(p);
      const ok = stats.completed_chars; const failed = stats.failed || [];
      return {
        ok: true, engine: stats.engine, completed: ok, count: ok.length, failed, failed_count: failed.length,
        skipped_hand: stats.skipped_hand, component_count: stats.component, local_style_count: stats.local_style,
        neural_style_count: stats.neural_style, heuristic_style_count: stats.heuristic_style,
        style_refs: stats.style_refs, neural_ready: stats.neural_ready,
        skipped_auto: stats.skipped_auto, truncated: stats.truncated, style: stats.style, style_ready: stats.style_ready,
        summary: summary(p),
      };
    }
    if ((m = /^\/api\/projects\/([^/]+)\/ai\/complete$/.exec(pathname)) && method === 'POST') {
      const p = await requireProject(m[1]);
      let chars = charsFromBody(json || {});
      if (!chars.length) throw err(400, '请提供要补全的字符（chars 或 charset）');
      if (chars.length > 3000) chars = chars.slice(0, 3000);
      const body = json || {};
      const skip = body.skip_existing != null ? !!body.skip_existing : ('charset' in body && !('chars' in body));
      const stats = await styleComplete(p, chars, { use_ids: body.use_ids !== false, skip_existing: skip, overrides: body.overrides });
      await saveProject(p);
      const ok = stats.completed_chars; const failed = stats.failed || [];
      return {
        ok: true, engine: stats.engine, completed: ok, count: ok.length, failed, failed_count: failed.length,
        skipped_hand: stats.skipped_hand, component_count: stats.component, local_style_count: stats.local_style,
        neural_style_count: stats.neural_style, heuristic_style_count: stats.heuristic_style,
        style_refs: stats.style_refs, neural_ready: stats.neural_ready,
        skipped_auto: stats.skipped_auto, truncated: stats.truncated, style: stats.style, style_ready: stats.style_ready,
        summary: summary(p),
      };
    }
    if ((m = /^\/api\/projects\/([^/]+)\/coverage$/.exec(pathname)) && method === 'GET') {
      const p = await requireProject(m[1]);
      return coverage(p, query.get('charset') || 'gb2312');
    }
    if ((m = /^\/api\/projects\/([^/]+)\/build$/.exec(pathname)) && method === 'POST') {
      const p = await requireProject(m[1]);
      const report = await buildProject(p, json || {});
      return report;
    }
    if ((m = /^\/api\/fonts\/([^/]+)\/(.+)$/.exec(pathname))) {
      return fontLookup(m[1], m[2]);
    }
    throw err(404, `离线引擎未实现该接口：${method} ${pathname}`);
  }
  async function init_ready() { if (!state.ready) await init(); }

  const api = {
    init, request, info, aiStatus, idsInfo, summary, listProjects, getProject, saveProject,
    state,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.InkOffline = api;
})(typeof window !== 'undefined' ? window : globalThis);
