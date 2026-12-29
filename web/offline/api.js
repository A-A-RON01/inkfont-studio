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
    uploads: new Map(), fontUrls: [], writeChains: new Map(), base: null, version: '0.8.0',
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
  function clampNum(v, lo, hi, d) { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; }
  function cleanText(v, maxLen, d) {
    if (typeof v !== 'string') return d || '';
    const s = v.replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim().slice(0, maxLen);
    return s || d || '';
  }
  function cleanChar(v) {
    if (typeof v !== 'string') return null;
    const chars = Array.from(v).filter((c) => !'\r\n\t\x00'.includes(c));
    if (chars.length !== 1) return null;
    const cp = chars[0].codePointAt(0);
    if (cp < 0x20 || cp === 0x7F || (cp >= 0xD800 && cp <= 0xDFFF)) return null;
    return chars[0];
  }
  function cleanContours(contours) {
    if (!Array.isArray(contours)) return [];
    const out = [];
    for (const c of contours.slice(0, 256)) {
      if (!Array.isArray(c)) continue;
      const pts = [];
      let last = null;
      for (const p of c.slice(0, 2000)) {
        if (!Array.isArray(p) || p.length < 2) continue;
        const x = Number(p[0]), y = Number(p[1]);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        const q = [Math.round(Math.max(-3, Math.min(4, x)) * 1e5) / 1e5, Math.round(Math.max(-3, Math.min(4, y)) * 1e5) / 1e5];
        if (!last || q[0] !== last[0] || q[1] !== last[1]) { pts.push(q); last = q; }
      }
      if (pts.length >= 3) out.push(pts);
    }
    return out;
  }
  function cleanAdvance(v) {
    if (v == null) return null;
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0.1, Math.min(3, n)) : null;
  }
  function cleanUpm(v, d) {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? Math.max(256, Math.min(4096, n)) : (d || 1000);
  }
  function cleanSettingsPatch(patch, base) {
    const out = Object.assign(defaultSettings(), base || {});
    if (!patch || typeof patch !== 'object') return out;
    if ('family' in patch) out.family = cleanText(patch.family, 64, out.family);
    if ('style' in patch) out.style = cleanText(patch.style, 32, out.style);
    if ('fallback_font' in patch && (typeof patch.fallback_font === 'string' || patch.fallback_font == null)) {
      out.fallback_font = cleanText(patch.fallback_font, 200, '') || null;
    }
    if ('upm' in patch) out.upm = cleanUpm(patch.upm, out.upm);
    if ('variants_per_char' in patch) {
      const n = parseInt(patch.variants_per_char, 10);
      if (Number.isFinite(n)) out.variants_per_char = Math.max(1, Math.min(8, n));
    }
    if ('style_threshold' in patch) {
      const n = Number(patch.style_threshold);
      if (Number.isFinite(n)) out.style_threshold = Math.max(0.35, Math.min(0.65, n));
    }
    for (const k of ['synth_enabled', 'fallback_enabled', 'style_fill_enabled']) if (k in patch) out[k] = !!patch[k];
    return out;
  }
  function cleanCustomChars(raw) {
    if (raw == null) return '';
    const s = typeof raw === 'string' ? raw : String(raw);
    const out = [], seen = new Set();
    for (const ch of Array.from(s)) {
      if (/\s/.test(ch) || ch.codePointAt(0) < 0x20 || ch.codePointAt(0) === 0x7F) continue;
      if (!seen.has(ch)) { seen.add(ch); out.push(ch); if (out.length > 20000) throw err(400, '自定义字符数超过上限 20000'); }
    }
    return out.join('');
  }
  function cleanTransform(t) {
    t = t || {};
    const f = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
    return { sx: f(t.sx, 1.0, 0.1, 5), sy: f(t.sy, 1.0, 0.1, 5), dx: f(t.dx, 0, -1, 1), dy: f(t.dy, 0, -1, 1), rot: f(t.rot, 0, -180, 180) };
  }
  function cleanStrokes(strokes, fallbackBrush) {
    const out = [];
    if (!Array.isArray(strokes)) return out;
    for (const s of strokes.slice(0, 256)) {
      if (!s || typeof s !== 'object') continue;
      const pts = [];
      const rawPts = Array.isArray(s.points) ? s.points.slice(0, 4096) : [];
      for (const p of rawPts) {
        if (Array.isArray(p) && p.length >= 2) {
          const x = Number(p[0]), y = Number(p[1]), pr = p.length > 2 && p[2] != null ? Number(p[2]) : 0.5;
          if (Number.isFinite(x) && Number.isFinite(y)) {
            pts.push([Math.round(Math.max(-3, Math.min(4, x)) * 1e5) / 1e5, Math.round(Math.max(-3, Math.min(4, y)) * 1e5) / 1e5, Number.isFinite(pr) ? Math.max(0, Math.min(1, pr)) : 0.5]);
          }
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
    // Serialize writes per project so concurrent API calls cannot complete out of order.
    const prev = state.writeChains.get(p.id) || Promise.resolve();
    const next = prev.catch(() => {}).then(async () => {
      const snapshot = clone(p);
      try {
        await idbReq('readwrite', (s) => s.put(snapshot));
      } catch (e) {
        const msg = String((e && (e.message || e)) || e);
        const quota = /quota|space|存储空间|exceed/i.test(msg) || (e && e.name === 'QuotaExceededError');
        throw err(quota ? 507 : 500, quota
          ? '离线存储空间不足：请导出工程备份后清理旧项目'
          : ('离线存储写入失败，本次修改未落盘（请立即导出备份）：' + (msg || '未知错误')));
      }
      state.mem.set(p.id, snapshot);
      return snapshot;
    });
    state.writeChains.set(p.id, next);
    try { await next; } finally { if (state.writeChains.get(p.id) === next) state.writeChains.delete(p.id); }
    return p;
  }
  function backupProjectPayload(p) {
    return { app: 'inkfont-studio', schema: 1, version: state.version, exported_at: nowSec(), project: clone(p) };
  }
  function importProjectFromPayload(raw) {
    const src = raw && typeof raw === 'object' && raw.project && typeof raw.project === 'object' ? raw.project : raw;
    if (!src || typeof src !== 'object' || Array.isArray(src)) throw err(400, '备份文件内容不是有效的项目对象');
    if (src.glyphs != null && (typeof src.glyphs !== 'object' || Array.isArray(src.glyphs))) throw err(400, '备份中的 glyphs 格式不正确');
    const entries = Object.entries(src.glyphs || {});
    if (entries.length > 100000) throw err(400, '备份包含的字形数量超过上限');
    const base = defaultSettings();
    if (src.settings && typeof src.settings === 'object') {
      Object.assign(base, src.settings);
      if (src.settings.fallback_font && typeof src.settings.fallback_font !== 'string') base.fallback_font = null;
    }
    const settings = cleanSettingsPatch(base, defaultSettings());
    // Re-apply full settings so non-patch defaults (synth flags etc.) survive.
    for (const k of ['synth_enabled', 'fallback_enabled', 'style_fill_enabled']) if (k in base) settings[k] = !!base[k];
    const p = newProject(cleanText(src.name, 80, '导入的字体项目'));
    p.settings = settings;
    p.meta = { schema: 1, offline: true, imported_from_backup: true };
    for (const [key, entry] of entries) {
      const ch = cleanChar(key);
      if (!ch || !entry || !Array.isArray(entry.variants)) continue;
      const vs = [];
      const usedIds = new Set();
      for (const rv of entry.variants.slice(0, 64)) {
        if (!rv || typeof rv !== 'object') continue;
        const strokes = cleanStrokes(rv.strokes, rv.brush);
        const contours = cleanContours(rv.contours);
        if (!strokes.length && !contours.length) continue;
        let vid = cleanText(rv.id, 32, 'v' + (vs.length + 1));
        if (usedIds.has(vid)) vid = ('v' + (vs.length + 1)).slice(0, 32);
        usedIds.add(vid);
        const v = {
          id: vid, source: typeof rv.source === 'string' ? rv.source.slice(0, 24) : 'hand',
          strokes, contours,
          width: clampNum(rv.width, 0.005, 0.4, 0.07),
          brush: cleanBrush(rv.brush), engine: rv.engine ? String(rv.engine).slice(0, 40) : null,
          advance: cleanAdvance(rv.advance), position: cleanPosition(rv.position),
          transform: cleanTransform(rv.transform), auto: !!rv.auto,
          note: cleanText(rv.note, 80, ''), created: clampNum(rv.created, 0, 4102444800, nowSec()),
        };
        if (Array.isArray(rv.leaves)) v.leaves = rv.leaves.slice(0, 128).map((x) => String(x).slice(0, 16));
        vs.push(v);
      }
      if (vs.length) p.glyphs[ch] = { char: ch, variants: vs };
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
      strokes: data.strokes || [], contours: cleanContours(data.contours),
      width: clampNum(data.width, 0.005, 0.4, 0.07),
      brush: cleanBrush(data.brush || 'pen'), engine: data.engine == null ? null : String(data.engine).slice(0, 40),
      advance: cleanAdvance(data.advance),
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
    const rowsRaw = parseInt(body.get('rows') || '0', 10);
    const colsRaw = parseInt(body.get('cols') || '0', 10);
    const rows = Number.isFinite(rowsRaw) ? rowsRaw : 0;
    const cols = Number.isFinite(colsRaw) ? colsRaw : 0;
    if (rows !== 0 || cols !== 0) {
      if (rows < 1 || cols < 1 || rows > 200 || cols > 200 || rows * cols > 10000) {
        throw err(400, '网格行/列数无效：每边需为 1–200，且总格数不超过 10000');
      }
    }
    const template = String(body.get('template') || '').slice(0, 10000);
    const useOcr = String(body.get('use_ocr') || '') === 'true';
    if (file.size > 40 * 1024 * 1024) throw err(413, '图片过大（上限 40MB）');
    const dec = await decodeImageFile(file);
    if (dec.width * dec.height > 40000000) { dec.close(); throw err(400, '图片像素过大（上限 4000 万像素）'); }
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
    // Store grayscale as Uint8Array (1/4 the memory of Float32Array) and bound
    // the in-memory cache to the 6 most recent uploads so repeated imports never OOM.
    const rawGray = Ocr.rgbaToGray(imageData.data, w, h);
    const gray = new Uint8Array(rawGray.length);
    for (let i = 0; i < rawGray.length; i++) gray[i] = Math.max(0, Math.min(255, Math.round(rawGray[i])));
    const imageId = rid('img_', 10);
    state.uploads.set(imageId, { pid: p.id, width: w, height: h, gray, usedAt: Date.now() });
    const MAX_UPLOAD_CACHE = 6;
    while (state.uploads.size > MAX_UPLOAD_CACHE) {
      const oldestKey = state.uploads.keys().next().value;
      state.uploads.delete(oldestKey);
    }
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
    if (!up || up.pid !== p.id) throw err(404, '上传的图片不存在或已被新上传覆盖（请重新加载照片并切字）');
    up.usedAt = Date.now();
    state.uploads.delete(body.image_id);
    state.uploads.set(body.image_id, up);
    const tiles = Array.isArray(body.tiles) ? body.tiles : [];
    if (tiles.length > 10000) throw err(400, '单次导入字格数量超过上限 10000');
    const added = [], failed = [];
    const defaultPos = cleanPosition(body.position || 'default');
    for (const t of tiles) {
      if (!t || typeof t !== 'object') { failed.push({ index: null, reason: '字格格式无效' }); continue; }
      const ch = cleanChar(typeof t.char === 'string' ? t.char.trim() : '');
      if (!ch) { failed.push({ index: t.index, reason: '字符为空或不是单个字符' }); continue; }
      const bbox = t.bbox;
      if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every((v) => Number.isFinite(Number(v)))) { failed.push({ index: t.index, reason: 'bbox 无效' }); continue; }
      const x0 = Math.max(0, Math.floor(bbox[0])), y0 = Math.max(0, Math.floor(bbox[1]));
      const x1 = Math.min(up.width, Math.ceil(bbox[2])), y1 = Math.min(up.height, Math.ceil(bbox[3]));
      const cw = x1 - x0, chh = y1 - y0;
      if (cw < 2 || chh < 2 || x0 >= up.width || y0 >= up.height) { failed.push({ index: t.index, reason: '该区域没有可描摹的笔画' }); continue; }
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
  function coverage(p, charset, limit) {
    limit = limit == null ? 80 : Math.max(0, Math.min(20000, parseInt(limit, 10) || 0));
    const chars = getCharset(charset);
    let manual = 0, component = 0, style = 0, missing = 0;
    const preferred = [], others = [];
    const isCjk = (ch) => { const cp = ch.codePointAt(0); return (cp >= 0x4E00 && cp <= 0x9FFF) || (cp >= 0x3400 && cp <= 0x4DBF) || (cp >= 0xF900 && cp <= 0xFAFF); };
    for (const ch of chars) {
      const g = (p.glyphs || {})[ch];
      const vs = g ? (g.variants || []) : [];
      if (vs.some((v) => !v.auto && v.source !== 'system')) { manual++; continue; }
      const alnum = (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9');
      if (isCjk(ch) || alnum) { if (preferred.length < limit) preferred.push(ch); }
      else if (!/\s/.test(ch) && others.length < limit) others.push(ch);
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
    body = body || {};
    const charset = typeof body.charset === 'string' ? body.charset.slice(0, 32) : 'gb2312';
    const custom = cleanCustomChars(body.custom_chars);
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
  function decPart(s) {
    try { return decodeURIComponent(String(s)); } catch (e) { throw err(400, 'URL 编码不合法'); }
  }
  function unquoteSafe(s) {
    try { return decodeURIComponent(String(s)); } catch (e) { return String(s); }
  }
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
    const rawPathname = u.pathname;
    const pathname = u.pathname; // match raw (still percent-encoded) path so %2F never splits segments
    const query = u.searchParams;
    let m;

    if (pathname === '/api/health') return { ok: true, name: 'InkFont Studio (offline)', version: state.version, offline: true, time: nowSec() };
    if (pathname === '/api/info') return info();
    if (pathname === '/api/ai/status') return aiStatus();
    if ((m = /^\/api\/idinfo\/(.+)$/.exec(rawPathname))) {
      const ch = Array.from(unquoteSafe(decPart(m[1])))[0] || '';
      const node = state.ids.tree(ch);
      return { char: ch, has_ids: !!node, raw: state.ids.raw(ch).slice(0, 3), tree: node ? treeToDict(node) : null };
    }
    if (pathname === '/api/projects' && method === 'GET') return { projects: await listProjects() };
    if (pathname === '/api/projects' && method === 'POST') {
      const p = newProject((json && json.name) || 'My Handwriting');
      await saveProject(p);
      const out = clone(p); out.summary = summary(p); return out;
    }
    if ((m = /^\/api\/projects\/([^/]+)$/.exec(rawPathname))) {
      const pid = decPart(m[1]);
      if (method === 'GET') { const p = await requireProject(pid); const out = clone(p); out.summary = summary(p); return out; }
      if (method === 'PATCH') {
        const p = await requireProject(pid);
        if (json && typeof json.name === 'string' && json.name.trim()) p.name = cleanText(json.name, 80, p.name);
        if (json && json.settings && typeof json.settings === 'object') p.settings = cleanSettingsPatch(json.settings, p.settings);
        await saveProject(p);
        const out = clone(p); out.summary = summary(p); return out;
      }
      if (method === 'DELETE') {
        await requireProject(pid);
        await idbReq('readwrite', (s) => s.delete(pid));
        state.mem.delete(pid);
        return { ok: true };
      }
    }
    if ((m = /^\/api\/projects\/([^/]+)\/export$/.exec(rawPathname)) && method === 'GET') {
      const p = await requireProject(decPart(m[1]));
      return backupProjectPayload(p);
    }
    if (pathname === '/api/projects/import' && method === 'POST') {
      const p = importProjectFromPayload(json);
      const existing = new Set((await listProjects()).map((x) => String(x.name || '')));
      const baseName = String(p.name || '导入的字体项目').slice(0, 80);
      let cand = baseName, n = 1;
      while (existing.has(cand)) {
        const suffix = n === 1 ? ' 副本' : ` 副本 ${n}`;
        cand = baseName.slice(0, Math.max(1, 80 - suffix.length)) + suffix;
        n++;
      }
      p.name = cand;
      await saveProject(p);
      const out = clone(p); out.summary = summary(p);
      return out;
    }
    if ((m = /^\/api\/projects\/([^/]+)\/glyphs$/.exec(rawPathname)) && method === 'GET') {
      const p = await requireProject(decPart(m[1]));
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
    if ((m = /^\/api\/projects\/([^/]+)\/glyphs\/(.+)$/.exec(rawPathname))) {
      const pid = decPart(m[1]);
      const parts = m[2].split('/');
      const ch = unquoteSafe(decPart(parts[0]));
      const p = await requireProject(pid);
      if (parts.length === 1 && method === 'POST') {
        const chClean = cleanChar(ch);
        if (!chClean) throw err(400, 'char 必须是单个字符');
        const body = json || {};
        const brush = cleanBrush(body.brush_style || body.brush || 'pen');
        const strokes = cleanStrokes(body.strokes || [], brush);
        const contours = cleanContours(body.contours);
        if (!contours.length && !strokes.length) throw err(400, '没有有效的笔画或轮廓');
        const v = addVariant(p, chClean, {
          source: body.source || 'hand', strokes, contours: body.contours ? contours : [],
          width: body.width, brush, advance: cleanAdvance(body.advance), position: body.position || 'default',
          transform: body.transform, auto: !!body.auto, note: cleanText(body.note, 200, ''), engine: body.engine,
        });
        await saveProject(p);
        return { ok: true, variant: v, summary: summary(p) };
      }
      if (parts.length === 4 && parts[1] === 'variants' && parts[3] === 'reverse' && method === 'POST') {
        const vid = decPart(parts[2]);
        const v = findVariant(p, ch, vid);
        if (!v) throw err(404, 'variant not found');
        const idx = parseInt((json && json.stroke) || 0, 10) || 0;
        const strokes = v.strokes || [];
        if (idx >= 0 && idx < strokes.length) { strokes[idx].points = (strokes[idx].points || []).slice().reverse(); v.strokes = strokes; v.contours = []; }
        await saveProject(p);
        return { ok: true, variant: v };
      }
      if (parts.length === 3 && parts[1] === 'variants') {
        const vid = decPart(parts[2]);
        const v = findVariant(p, ch, vid);
        if (!v) throw err(404, 'variant not found');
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
          if ('contours' in body && body.contours && body.contours.length) {
            const cleaned = cleanContours(body.contours);
            if (!cleaned.length && !(v.strokes && v.strokes.length)) throw err(400, '轮廓数据无效');
            v.contours = cleaned;
          }
          if ('width' in body) { const w = Number(body.width); if (Number.isFinite(w)) v.width = Math.max(0.005, Math.min(0.4, w)); }
          if ('position' in body) v.position = cleanPosition(body.position);
          if ('advance' in body) v.advance = cleanAdvance(body.advance);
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
    if ((m = /^\/api\/projects\/([^/]+)\/synthesize$/.exec(rawPathname)) && method === 'POST') {
      const p = await requireProject(decPart(m[1]));
      let chars = charsFromBody(json || {});
      if (!chars.length) throw err(400, '请提供 chars 或 charset');
      if (chars.length > 30000) chars = chars.slice(0, 30000);
      const stats = await synthesizeProject(p, chars, !!(json && json.allow_system));
      await saveProject(p);
      stats.summary = summary(p);
      return stats;
    }
    if ((m = /^\/api\/projects\/([^/]+)\/explain\/(.+)$/.exec(rawPathname))) {
      const p = await requireProject(decPart(m[1]));
      const ch = Array.from(unquoteSafe(decPart(m[2])))[0] || '';
      return Ids.explainChar(p, ch, state.ids);
    }
    if ((m = /^\/api\/projects\/([^/]+)\/components$/.exec(rawPathname))) {
      const p = await requireProject(decPart(m[1]));
      return { components: Ids.componentLibrary(p) };
    }
    if ((m = /^\/api\/projects\/([^/]+)\/photo\/segment$/.exec(rawPathname)) && method === 'POST') {
      const p = await requireProject(decPart(m[1]));
      if (!(rawBody instanceof FormData)) throw err(400, '缺少 multipart/form-data 图片');
      return photoSegment(p, rawBody);
    }
    if ((m = /^\/api\/projects\/([^/]+)\/photo\/import$/.exec(rawPathname)) && method === 'POST') {
      const p = await requireProject(decPart(m[1]));
      const res = await photoImport(p, json || {});
      await saveProject(p);
      res.summary = summary(p);
      return res;
    }
    if ((m = /^\/api\/projects\/([^/]+)\/style\/analyze$/.exec(rawPathname))) {
      const p = await requireProject(decPart(m[1]));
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
    if ((m = /^\/api\/projects\/([^/]+)\/style\/complete$/.exec(rawPathname)) && method === 'POST') {
      const p = await requireProject(decPart(m[1]));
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
    if ((m = /^\/api\/projects\/([^/]+)\/ai\/complete$/.exec(rawPathname)) && method === 'POST') {
      const p = await requireProject(decPart(m[1]));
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
    if ((m = /^\/api\/projects\/([^/]+)\/coverage$/.exec(rawPathname)) && method === 'GET') {
      const p = await requireProject(decPart(m[1]));
      const csRaw = String(query.get('charset') || 'gb2312').slice(0, 32);
      return coverage(p, csRaw, query.get('limit') == null ? 80 : parseInt(query.get('limit'), 10));
    }
    if ((m = /^\/api\/projects\/([^/]+)\/build$/.exec(rawPathname)) && method === 'POST') {
      const p = await requireProject(decPart(m[1]));
      const report = await buildProject(p, json || {});
      return report;
    }
    if ((m = /^\/api\/fonts\/([^/]+)\/(.+)$/.exec(rawPathname))) {
      return fontLookup(decPart(m[1]), decPart(m[2]));
    }
    throw err(404, `离线引擎未实现该接口：${method} ${pathname}`);
  }
  async function init_ready() { if (!state.ready) await init(); }

  const api = {
    init, request, info, aiStatus, idsInfo, summary, listProjects, getProject, saveProject,
    state, importProjectFromPayload, backupProjectPayload, coverage,
    clean: { cleanContours, cleanStrokes, cleanSettingsPatch, cleanChar, cleanCustomChars },
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.InkOffline = api;
})(typeof window !== 'undefined' ? window : globalThis);
