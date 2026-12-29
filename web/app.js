'use strict';

/* ==========================================================================
   InkFont Studio — front-end application (vanilla JS, no build step)
   ========================================================================== */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
function encPathChar(ch) { return encodeURIComponent(String(ch ?? '')).replace(/%2F/gi, '%252F'); }
function tr(text, args) { return (window.InkI18n && InkI18n.t) ? InkI18n.t(text, args) : text; }
function charsetLabel(c, withCount) {
  const d = tr(c.desc);
  return withCount ? `${d} · ${c.count} ${tr('个字')}` : d;
}
function ocrHintText(ocr) {
  ocr = ocr || {};
  if (!ocr.available) return tr('当前环境没有可用 OCR：可改用模板预填或自动切分 + 手动填字。');
  const tail = ocr.bundled ? tr('，已随包内置') : '';
  return tr('内置 OCR 可用：{0}（{1}，本地离线{2}）', [tr(ocr.engine || 'PP-OCRv6'), tr(ocr.langs || '中文/英文/数字'), tail]);
}

const POSITIONS = [
  ['default', '通用（任意位置）'],
  ['left', '左部（如 氵、亻）'],
  ['right', '右部'],
  ['top', '上部（如 艹、宀）'],
  ['bottom', '下部（如 灬、心）'],
  ['middle', '中部'],
  ['inside', '内部'],
  ['enclosing', '包围/半包围（如 广、辶）'],
  ['overlay', '叠加'],
];
const POS_SHORT = Object.fromEntries(POSITIONS.map(([id, label]) => [id, label.split('（')[0]]));
const POS_HINTS = {
  default: '写单字时保持「通用」；写部首/部件时选择它在合体字里的位置。',
  left: '保存后可被优先当作「左部」部件调用（如 氵、亻、扌）。',
  right: '保存后可被优先当作「右部」部件调用。',
  top: '保存后可被优先当作「上部」部件调用（如 艹、宀、竹）。',
  bottom: '保存后可被优先当作「下部」部件调用（如 灬、心）。',
  middle: '保存后可被优先当作「中部」部件调用。',
  inside: '保存后可被优先当作「内部」部件调用。',
  enclosing: '保存后可被优先当作「包围 / 半包围」部件调用（如 广、辶、门）。',
  overlay: '保存后可被优先当作「叠加 / 穿插」部件调用。',
};
const IDS_OP_LABELS = {
  '⿰': '左右结构', '⿱': '上下结构', '⿲': '左中右结构', '⿳': '上中下结构',
  '⿴': '全包围结构', '⿵': '上包围结构', '⿶': '下包围结构', '⿷': '左包围结构',
  '⿸': '左上包围结构', '⿹': '右上包围结构', '⿺': '左下包围结构', '⿻': '叠加结构',
};
const SOURCE_LABEL = {
  hand: '手写', photo: '照片', ai: 'AI', style: '神经迁移', component: '部件合成', hybrid: '混合合成',
  system: '系统', fallback: '回退', manual: '手写',
};
const BRUSH_PRESETS = { pen: [1.16, 0.88, 1.0], brush: [1.48, 0.44, 1.0], marker: [1, 1, 1] };
function brushDirFactor(t, brush) {
  if (!brush || brush === 'marker') return 1;
  const pr = BRUSH_PRESETS[brush] || BRUSH_PRESETS.pen;
  t = clamp(t, 0, 1);
  return clamp(pr[2] + (pr[0] - pr[2]) * Math.pow(1 - t, 3) + (pr[1] - pr[2]) * t * t, 0.25, 1.8);
}
const QUICK_RADICALS = [
  ['氵', 'left'], ['亻', 'left'], ['扌', 'left'], ['讠', 'left'], ['忄', 'left'], ['阝', 'left'],
  ['艹', 'top'], ['宀', 'top'], ['竹', 'top'], ['雨', 'top'],
  ['女', 'default'], ['子', 'default'], ['木', 'default'], ['日', 'default'], ['月', 'default'], ['口', 'default'],
  ['心', 'bottom'], ['灬', 'bottom'], ['广', 'enclosing'], ['辶', 'enclosing'], ['门', 'enclosing'],
];
const QUICK_MAP = Object.fromEntries(QUICK_RADICALS);
const MAX_QUEUE = 20000;
const TAB_META = {
  write: ['01', '手写捕捉'], photo: ['02', '照片识别'], radical: ['03', '部件推广'],
  ai: ['04', 'AI 补全'], tune: ['05', '微调管理'], export: ['06', '导出字体'],
};
function pref(key, fallback) {
  try { const v = localStorage.getItem(key); return v == null ? fallback : v; } catch (e) { return fallback; }
}
function setPref(key, val) {
  try { localStorage.setItem(key, String(val)); return true; } catch (e) { return false; }
}
function authToken() {
  try {
    const q = new URLSearchParams(location.search).get('token');
    if (q) { sessionStorage.setItem('inkfont.token', q); return q; }
    return sessionStorage.getItem('inkfont.token') || '';
  } catch (e) { return ''; }
}

function getApiBase() {
  try { return (localStorage.getItem('inkfont.apiBase') || window.INKFONT_API_BASE || '').replace(/\/+$/, ''); }
  catch (e) { return ''; }
}
function apiUrl(path) {
  if (!path) return '';
  return /^(https?:|blob:|data:)/.test(path) ? path : state.apiBase + path;
}
function detectLocalMode() {
  try {
    const q = new URLSearchParams(location.search);
    if (q.get('offline') === '1') return true;
    if (q.get('offline') === '0') return false;
    const saved = localStorage.getItem('inkfont.mode');
    if (saved === 'local') return true;
    if (saved === 'server') return false;
    const cap = window.Capacitor;
    if (cap && ((typeof cap.isNativePlatform === 'function' && cap.isNativePlatform()) || (cap.isNative === true))) return true;
    // Installed PWA (standalone window) always runs fully offline.
    try {
      if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
      if (navigator.standalone === true) return true;
    } catch (e) {}
    // Offline-first default: the bundled engine runs on-device. The optional
    // Python backend is opt-in via ?offline=0, the mode button, or saved mode.
    return true;
  } catch (e) { return true; }
}
// In offline mode (mobile apps / ?offline=1) fonts are already blob: URLs;
// appending a cache-busting query to blob URLs can break WebView fetch.
function cacheBustUrl(u) {
  if (state.localMode) return u;
  return u + (u.includes('?') ? '&' : '?') + 't=' + Date.now();
}

const state = {
  apiBase: getApiBase(),
  localMode: detectLocalMode(),
  info: null,
  projects: [],
  project: null,
  tab: 'write',
  write: {
    queue: ['永'], current: '永', drafts: new Map(), strokes: [], drawing: null,
    positions: {}, width: 0.07, pressureOn: true, showOrder: true, brush: 'pen',
    redo: [], grid: pref('inkfont.grid', 'mi'), stabilize: pref('inkfont.stabilize', '1') !== '0',
  },
  photo: freshPhoto(),
  synth: { last: null },
  tune: { char: null, vid: null, filter: 'all', search: '', transform: identityTransform() },
  coverage: null,
  // keep explain state inside DOM
  export: { result: null, font: null },
};

function identityTransform() { return { sx: 1, sy: 1, dx: 0, dy: 0, rot: 0 }; }
function freshPhoto() {
  return {
    file: null, img: null, url: null, imageId: null, origW: 0, origH: 0,
    mode: 'auto', tiles: [], segmentation: '', highlight: -1, filter: 'all',
  };
}

/* --------------------------------- utils --------------------------------- */
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const firstChar = (s) => (Array.from(String(s || '').trim())[0] || '');
const prettyIDS = (raw) => String(raw || '').replace(/[⿰-⿻]/g, (op) => `〔${IDS_OP_LABELS[op] || op}〕`);
const displayChar = (ch) => (ch === ' ' ? '␣' : ch);

function posOptionsHtml(selected = 'default', withEmpty = false) {
  return (withEmpty ? '<option value="">统一位置…</option>' : '') +
    POSITIONS.map(([id, label]) => `<option value="${id}"${id === selected ? ' selected' : ''}>${esc(label)}</option>`).join('');
}
function posShortOptionsHtml(selected = 'default') {
  return POSITIONS.map(([id]) => `<option value="${id}"${id === selected ? ' selected' : ''}>${esc(POS_SHORT[id])}</option>`).join('');
}

function toast(msg, type = '', ms = 3200) {
  const host = $('#toastHost');
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = msg;
  host.appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 220); }, ms);
}

async function api(path, opts = {}) {
  const init = { method: opts.method || 'GET', headers: {}, cache: 'no-store' };
  const tok = authToken();
  if (tok) init.headers['Authorization'] = 'Bearer ' + tok;
  if (opts.body instanceof FormData) {
    init.body = opts.body;
  } else if (opts.body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(opts.body);
  }
  if (state.localMode && window.InkOffline) {
    try {
      return await window.InkOffline.request(path, init);
    } catch (e) {
      throw new Error(e && e.detail ? e.detail : (e && e.message ? e.message : String(e)));
    }
  }
  const res = await fetch(apiUrl(path), init);
  let data = null;
  try { data = await res.json(); } catch (e) { /* non-json */ }
  if (!res.ok) {
    let msg = `请求失败（${res.status}）`;
    if (data && data.detail) msg = typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail);
    throw new Error(msg);
  }
  return data;
}

async function withBusy(btn, fn, busyText) {
  if (!btn || btn.disabled) return undefined;
  const old = btn.innerHTML;
  btn.disabled = true;
  if (busyText) btn.textContent = busyText;
  try { return await fn(); }
  finally { btn.disabled = false; btn.innerHTML = old; }
}

function procChar(btn) {
  return state.project ? `/api/projects/${state.project.id}` : '/api/projects/none';
}

/* ================================ BOOT =================================== */
function bindStaticEvents() {
  $$('.nav-item').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
  const qe = $('#quickExportBtn'); if (qe) qe.addEventListener('click', () => setTab('export'));
  const hb = $('#topbarHelpBtn'); if (hb) hb.addEventListener('click', () => {
    const guides = $$('.view.active .view-guide');
    if (guides.length) { const open = !guides[0].open; guides.forEach((d) => { d.open = open; }); }
  });

  $('#projectSelect').addEventListener('change', async (e) => {
    try { await openProject(e.target.value); } catch (err) { toast('打开项目失败：' + err.message, 'error'); }
  });
  $('#newProjectBtn').addEventListener('click', openNewProjectModal);
  const serverBtn = $('#serverSettingBtn');
  if (serverBtn) {
    serverBtn.addEventListener('click', () => {
      if (state.localMode) {
        const val = window.prompt('当前为完全离线本地模式：所有功能在内置引擎中运行，不连接任何网络。\n如需改用 Python 后端服务，请输入地址（如 http://127.0.0.1:8000）；留空或取消保持离线。', '');
        if (val === null || !val.trim()) return;
        const clean = val.trim().replace(/\/+$/, '');
        setPref('inkfont.mode', 'server'); setPref('inkfont.apiBase', clean);
        location.reload();
        return;
      }
      const cur = state.apiBase || '';
      const val = window.prompt('后端服务地址（例如 http://192.168.1.20:8000；留空表示同源 / 本机；输入 local 切换到完全离线本地模式）', cur);
      if (val === null) return;
      const clean = val.trim().replace(/\/+$/, '');
      if (clean.toLowerCase() === 'local') { setPref('inkfont.mode', 'local'); try { localStorage.removeItem('inkfont.apiBase'); } catch (e) {} }
      else { setPref('inkfont.mode', 'server'); if (clean) setPref('inkfont.apiBase', clean); else { try { localStorage.removeItem('inkfont.apiBase'); } catch (e) {} } }
      location.reload();
    });
  }
  $('#modalCancel').addEventListener('click', closeModal);
  $('#modalHost').addEventListener('click', (e) => { if (e.target === $('#modalHost')) closeModal(); });
  $('#modalOk').addEventListener('click', createProjectFromModal);
  $('#newProjectName').addEventListener('keydown', (e) => { if (e.key === 'Enter') createProjectFromModal(); });

  bindWriteEvents();
  bindPhotoEvents();
  bindRadicalEvents();
  bindAiEvents();
  bindTuneEvents();
  bindExportEvents();

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#modalHost').classList.contains('hidden')) closeModal();
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag);
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && state.tab === 'write') {
      e.preventDefault(); saveGlyph();
    } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && state.tab === 'write' && !typing) {
      e.preventDefault(); undoStroke();
    } else if ((e.ctrlKey || e.metaKey) && ((!e.shiftKey && e.key.toLowerCase() === 'y') || (e.shiftKey && e.key.toLowerCase() === 'z')) && state.tab === 'write' && !typing) {
      e.preventDefault(); redoStroke();
    }
  });

  let resizeRaf = 0;
  const onResize = () => {
    cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(() => {
      if (state.tab === 'write') { resizeWriteCanvas(); drawWriteCanvas(); }
      if (state.tab === 'photo') drawPhotoStage();
      if (state.tab === 'tune') drawTuneCanvas();
    });
  };
  window.addEventListener('resize', onResize);
  if ('ResizeObserver' in window) {
    const shell = $('.canvas-shell');
    if (shell) new ResizeObserver(onResize).observe(shell);
  }
}

async function init() {
  window.addEventListener('inkfont:langchange', () => {
    fillCharsetSelects();
    updateAiCharsetHint();
    updateSynthCharsetHint();
    updateExportCharsetUI();
  });
  bindStaticEvents();
  fillPositionControls();
  if (state.localMode) {
    state.apiBase = '';
    try {
      if (!window.InkOffline) throw new Error('离线引擎脚本未加载');
      await window.InkOffline.init();
    } catch (e) {
      toast('离线引擎初始化失败：' + e.message, 'error', 8000);
    }
  }
  try {
    state.info = await api('/api/info');
  } catch (e) {
    toast(state.localMode ? '离线引擎不可用：' + e.message : '无法连接后端服务：' + e.message, 'error', 6000);
  }
  renderInfoBits();
  try {
    await loadProjectsAndOpen();
  } catch (e) {
    toast('加载项目失败：' + e.message, 'error', 6000);
  }
  registerServiceWorker();
  if (window.InkI18n) InkI18n.apply(document);
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !/^https?:$/.test(location.protocol)) return;
  if (state.localMode && window.Capacitor) return; // native apps already bundle assets locally
  const reg = () => navigator.serviceWorker.register('sw.js').catch(() => { /* PWA optional */ });
  if (document.readyState === 'complete') reg();
  else window.addEventListener('load', reg, { once: true });
}

function fillPositionControls() {
  $('#writePosition').innerHTML = posOptionsHtml();
  $('#tunePosition').innerHTML = posOptionsHtml();
  $('#tileBulkPosition').innerHTML = posOptionsHtml('', true);
}

/* ------------------------------- info bits -------------------------------- */
function renderInfoBits() {
  const info = state.info;
  if (!info) return;
  const serverBtn = $('#serverSettingBtn');
  if (serverBtn) {
    serverBtn.textContent = state.localMode ? '离线本地' : (state.apiBase || '本机');
    serverBtn.title = state.localMode ? '完全离线：内置引擎运行在本机，数据保存在本设备' : '后端服务设置（可输入 local 切换完全离线模式）';
  }
  const metaOcrWrap = $('#metaFallback');
  if (metaOcrWrap && state.localMode) metaOcrWrap.textContent = '系统字体（离线）';
  const ids = info.ids || {};
  const idsText = ids.is_full ? `${ids.entries} 条 · 完整` : `${ids.entries} 条 · 样例`;
  const idsEl = $('#metaIds'); idsEl.textContent = idsText; idsEl.title = (ids.hint || '') + ' ' + (ids.source || '');
  const ai = info.ai || {};
  const aiEl = $('#metaAi');
  aiEl.textContent = ai.local_available ? (ai.external_enabled ? '本地+外部' : '神经网络就绪') : (ai.enabled ? '外部已配置' : '不可用');
  aiEl.title = ai.hint || '';
  const fb = info.fallback || {};
  const fbEl = $('#metaFallback');
  const fbName = fb.path ? String(fb.path).split(/[\\/]/).pop() : '未找到';
  fbEl.textContent = fb.available ? fbName : '不可用'; fbEl.title = fb.path || '';

  // IDS pills / warnings
  const pill = $('#idsStatusPill');
  if (pill) { pill.textContent = ids.is_full ? 'IDS 完整库' : 'IDS 样例'; pill.title = ids.hint || ''; }

  // OCR hint
  const ocr = info.ocr || {};
  const hint = $('#photoEngineHint');
  if (hint) hint.textContent = ocrHintText(ocr);

  // charset selects
  fillCharsetSelects();
  updateAiCharsetHint();
  updateSynthCharsetHint();
  updateExportCharsetUI();
  renderAiStatus();
}

function fillCharsetSelects() {
  const info = state.info;
  if (!info) return;
  const charsets = info.charsets || [];
  const fill = (sel, withCount, extra) => {
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = charsets.map((c) => `<option value="${esc(c.id)}">${esc(charsetLabel(c, withCount))}</option>`).join('') + (extra || '');
    const have = (v) => Array.from(sel.options).some((o) => o.value === v);
    if (prev && have(prev)) sel.value = prev;
    else if (charsets.some((c) => c.id === 'gb2312')) sel.value = 'gb2312';
  };
  fill($('#synthCharset'), false);
  fill($('#exportCharset'), false, `<option value="custom">${esc(tr('自定义字符…'))}</option>`);
  fill($('#queueCharset'), true);
  fill($('#aiCharset'), true);
}

function charsetCount(id) {
  const c = (state.info?.charsets || []).find((x) => x.id === id);
  return c ? c.count : 0;
}
function updateSynthCharsetHint() {
  const sel = $('#synthCharset'); if (!sel) return;
  const id = sel.value; const n = charsetCount(id);
  $('#synthCharsetHint').textContent = tr('共 {0} 个字符（汉字 + 符号 + 拉丁字母）。只推广其中有 IDS 拆解并能用现有部件拼出的字。', [n]);
}
function updateExportCharsetUI() {
  const sel = $('#exportCharset'); if (!sel) return;
  const id = sel.value;
  $('#exportCustomWrap').classList.toggle('hidden', id !== 'custom');
  const n = charsetCount(id);
  const fbOn = $('#exportFallback') ? $('#exportFallback').checked : true;
  $('#exportCharsetHint').textContent = id === 'custom'
    ? tr('只打包你在下方列出的字符（按输入顺序去重）。')
    : tr('共 {0} 个字符。每个字依次取：手写/照片/外部 AI → 部件合成 → 神经网络风格迁移{1}。', [n, fbOn ? ' ' + tr('→ 系统字体回退') : '']);
  renderExportReadiness();
}
function updateAiCharsetHint() {
  const sel = $('#aiCharset'); if (!sel) return;
  const el = $('#aiCharsetHint'); if (!el) return;
  const id = sel.value;
  el.textContent = tr('共 {0} 个字符；已手写的字会跳过，其余优先部件合成、再神经网络风格迁移（每次最多处理 3000 字，可重复点击处理完整个字符集）。', [charsetCount(id)]);
}

/* ----------------------------- project state ------------------------------ */
async function loadProjectsAndOpen(preferredId) {
  const data = await api('/api/projects');
  state.projects = data.projects || [];
  if (!state.projects.length) {
    const p = await api('/api/projects', { method: 'POST', body: { name: '我的手写字体' } });
    state.projects = [{ id: p.id, name: p.name, updated: p.updated, glyph_count: 0 }];
  }
  let pid = preferredId || pref('inkfont.project', '');
  if (!state.projects.some((p) => p.id === pid)) pid = state.projects[0].id;
  await openProject(pid);
}

function fillProjectSelect() {
  const sel = $('#projectSelect');
  sel.innerHTML = state.projects.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  if (state.project) sel.value = state.project.id;
}

function summaryOf(p) {
  return p.summary || { chars: 0, variants: 0, by_source: {} };
}

async function openProject(pid) {
  const p = await api(`/api/projects/${pid}`);
  state.project = p;
  setPref('inkfont.project', pid);

  // reset per-project UI state
  if (state.photo.url) { try { URL.revokeObjectURL(state.photo.url); } catch (e) {} }
  state.photo = freshPhoto();
  state.write.queue = ['永'];
  state.write.current = '永';
  state.write.drafts = new Map();
  state.write.strokes = [];
  state.write.drawing = null;
  state.write.positions = {};
  state.tune = { char: null, vid: null, filter: 'all', search: '', transform: identityTransform() };
  state.synth.last = null;
  state.coverage = null;
  coverageSeq++;
  state.export.result = null;
  if (state.export.font) { try { document.fonts.delete(state.export.font); } catch (e) {} state.export.font = null; }

  fillProjectSelect();
  resetPhotoUI(true);
  resetExplainUI();
  $('#synthResultCard').classList.add('hidden');
  $('#tuneSearch').value = '';
  $$('#tuneFilters button').forEach((b) => b.classList.toggle('active', b.dataset.f === 'all'));

  renderAll();
  initExportForm();
  renderAiStatus();
  setTab(state.tab, true);
}

function renderAll() {
  renderSummary();
  renderWriteAll();
  renderCurrentVariants();
  renderComponentLib();
  renderTune();
  renderAiStatus();
}

async function refreshProject(opts = {}) {
  if (!state.project) return;
  const pid = state.project.id;
  const p = await api(`/api/projects/${pid}`);
  if (!state.project || state.project.id !== pid) return;
  state.project = p;
  const entry = state.projects.find((x) => x.id === pid);
  if (entry) { entry.name = p.name; entry.glyph_count = summaryOf(p).chars; }
  fillProjectSelect();
  renderSummary();
  renderQueue();
  renderCurrentVariants();
  renderComponentLib();
  if (opts.tune !== false) renderTune();
}

function renderSummary() {
  const s = summaryOf(state.project);
  $('#sideTotal').textContent = `${s.chars || 0} 字已建档`;
  $('#sideVariants').textContent = s.variants || 0;
  renderCoverage();
  scheduleCoverageRefresh();
}

let coverageTimer = 0, coverageSeq = 0;
function currentCoverageCharset() {
  const sel = $('#exportCharset');
  const id = sel && sel.value && sel.value !== 'custom' ? sel.value : 'gb2312';
  return id;
}
function scheduleCoverageRefresh(delay = 60) {
  clearTimeout(coverageTimer);
  coverageTimer = setTimeout(refreshCoverage, delay);
}
async function refreshCoverage() {
  if (!state.project) return;
  const pid = state.project.id;
  const cid = currentCoverageCharset();
  const seq = ++coverageSeq;
  try {
    const cov = await api(`${procChar()}/coverage?charset=${encodeURIComponent(cid)}`);
    if (seq !== coverageSeq || !state.project || state.project.id !== pid) return;
    state.coverage = Object.assign({}, cov, { charset: cid, projectId: pid });
    renderCoverage();
  } catch (e) { /* coverage is a non-critical enhancement */ }
}
function renderCoverage() {
  const cov = state.coverage && state.project && state.coverage.projectId === state.project.id ? state.coverage : null;
  const s = summaryOf(state.project);
  const total = cov ? Number(cov.total) || 0 : 0;
  const covered = cov ? Number(cov.covered) || 0 : 0;
  const pct = total ? Math.round((covered / total) * 100) : 0;
  const charset = cov ? String(cov.charset || 'gb2312').toUpperCase() : 'GB2312';
  const ring = $('#coverageRingFill');
  if (ring) {
    const C = 2 * Math.PI * 26;
    ring.style.strokeDasharray = C.toFixed(3);
    ring.style.strokeDashoffset = (C * (1 - pct / 100)).toFixed(3);
  }
  const set = (id, v) => { const el = $('#' + id); if (el) el.textContent = v; };
  set('coveragePct', total ? `${pct}%` : '—');
  set('sideCharset', charset);
  set('sideCovered', covered);
  set('sideTarget', total || '—');
  set('sideTotal', tr('{0} 字已建档', [s.chars || 0]));
  set('sideHand', cov ? cov.manual || 0 : 0);
  set('sideAuto', cov ? cov.component || 0 : 0);
  set('sideStyle', cov ? cov.style || 0 : 0);
  set('sideMissing', cov ? cov.missing || 0 : 0);
  set('sideVariants', s.variants || 0);
  const bar = $('#sideHandBar'); if (bar) bar.style.width = `${pct}%`;
  const tp = $('#topbarProgress');
  if (tp) tp.textContent = cov ? tr('{0} · {1} / {2} 字（{3}%）', [charset, covered, total, pct]) : tr('{0} 字已建档', [s.chars || 0]);
  renderExportReadiness();
}
function renderExportReadiness() {
  const sel = $('#exportCharset');
  const box = $('#exportReadiness');
  if (!sel || !box) return;
  const id = sel.value;
  const pctEl = $('#exportReadinessPct'), bar = $('#exportReadinessBar'), text = $('#exportReadinessText'), btn = $('#exportReadinessAiBtn');
  if (id === 'custom') {
    pctEl.textContent = '自定义';
    bar.style.width = '0%';
    text.textContent = '只打包上方输入的自定义字符；重复字符会去重。';
    btn.classList.add('hidden');
    return;
  }
  btn.classList.remove('hidden');
  const cov = state.coverage && state.coverage.charset === id ? state.coverage : null;
  if (!cov) {
    pctEl.textContent = '…';
    bar.style.width = '0%';
    text.textContent = '正在统计这个字库的覆盖情况…';
    btn.textContent = '去 AI 补全缺字 →';
    return;
  }
  const total = Number(cov.total) || 0;
  const covered = Number(cov.covered) || 0;
  const pct = total ? Math.round((covered / total) * 100) : 0;
  pctEl.textContent = tr('{0}%（{1} / {2}）', [pct, covered, total]);
  bar.style.width = `${pct}%`;
  text.textContent = tr('手写 {0} · 部件合成 {1} · 神经网络 {2} · 仍缺 {3}', [cov.manual || 0, cov.component || 0, cov.style || 0, cov.missing || 0]);
  btn.textContent = (cov.missing || 0) > 0 ? tr('去 AI 补全 {0} 个缺字 →', [cov.missing || 0]) : tr('查看 AI 补全 →');
}

/* ================================ WRITE ================================== */
function suggestedPos(ch) { return state.write.positions[ch] || QUICK_MAP[ch] || 'default'; }
function currentChar() { return state.write.current; }
function glyphVariants(ch) { return (state.project?.glyphs?.[ch]?.variants) || []; }
function hasManual(ch) { return glyphVariants(ch).some((v) => !v.auto && v.source !== 'system'); }

function bindWriteEvents() {
  const canvas = $('#writeCanvas');
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('pointerleave', (e) => { if (!state.write.drawing && e.pointerType) setPenBadge(e.pointerType, null); });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  $('#widthSlider').addEventListener('input', (e) => {
    state.write.width = parseFloat(e.target.value);
    $('#widthVal').textContent = state.write.width.toFixed(3);
  });
  $('#brushStyle').addEventListener('change', (e) => {
    state.write.brush = e.target.value;
    state.write.strokes.forEach((st) => { st.brush = state.write.brush; });
    saveDraft();
    drawWriteCanvas();
  });
  $('#queueLoadBtn').addEventListener('click', loadUnwrittenQueue);
  $('#pressureToggle').addEventListener('change', (e) => { state.write.pressureOn = e.target.checked; });
  $('#orderToggle').addEventListener('change', (e) => { state.write.showOrder = e.target.checked; drawWriteCanvas(); });
  $('#undoStrokeBtn').addEventListener('click', undoStroke);
  $('#redoStrokeBtn').addEventListener('click', redoStroke);
  $('#clearCanvasBtn').addEventListener('click', clearCanvas);
  $('#saveGlyphBtn').addEventListener('click', saveGlyph);
  const msb = $('#mobileSaveBtn'); if (msb) msb.addEventListener('click', saveGlyph);
  $('#gridStyle').addEventListener('change', (e) => {
    state.write.grid = e.target.value;
    try { localStorage.setItem('inkfont.grid', state.write.grid); } catch (err) {}
    drawWriteCanvas();
  });
  $('#stabilizeToggle').addEventListener('change', (e) => {
    state.write.stabilize = e.target.checked;
    try { localStorage.setItem('inkfont.stabilize', state.write.stabilize ? '1' : '0'); } catch (err) {}
  });

  $('#prevCharBtn').addEventListener('click', () => stepChar(-1));
  $('#nextCharBtn').addEventListener('click', () => stepChar(1));
  $('#clearQueueBtn').addEventListener('click', () => {
    saveDraft();
    state.write.queue = ['永'];
    state.write.drafts.delete('永');
    state.write.positions = {};
    setWriteChar('永');
  });
  $('#queueAddBtn').addEventListener('click', () => {
    const inp = $('#queueInput');
    const added = addToQueue(inp.value, state.write.strokes.length === 0);
    inp.value = '';
    if (!added) toast('这些字已经在队列里了', '', 1800);
  });
  $('#queueInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#queueAddBtn').click(); } });

  $('#queueChips').addEventListener('click', (e) => {
    const jump = e.target.closest('[data-jump-idx]');
    if (jump) {
      const idx = parseInt(jump.dataset.jumpIdx, 10);
      if (Number.isFinite(idx) && state.write.queue[idx]) setWriteChar(state.write.queue[idx]);
      return;
    }
    const chip = e.target.closest('.chip[data-char]');
    if (chip) setWriteChar(chip.dataset.char);
  });
  $('#radicalQuick').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip[data-char]');
    if (chip) goWrite(chip.dataset.char, chip.dataset.pos || 'default');
  });
  $('#writePosition').addEventListener('change', (e) => {
    state.write.positions[currentChar()] = e.target.value;
    updatePositionHint();
  });
  $('#currentVariants').addEventListener('click', (e) => {
    const card = e.target.closest('.variant-thumb[data-vid]');
    if (card) openTune(currentChar(), card.dataset.vid);
  });
  $('#gotoTuneBtn').addEventListener('click', () => openTune(currentChar(), null));
  $('#gotoRadicalBtn').addEventListener('click', () => {
    setTab('radical');
    $('#explainInput').value = currentChar();
    explainChar(currentChar());
  });
}

function renderWriteAll() {
  if (!state.write.queue.includes(state.write.current)) {
    state.write.current = state.write.queue[0] || '永';
  }
  const posSel = $('#writePosition');
  posSel.value = state.write.positions[currentChar()] || suggestedPos(currentChar());
  const brushSel = $('#brushStyle');
  if (brushSel) brushSel.value = state.write.brush || 'pen';
  const gs = $('#gridStyle'); if (gs) gs.value = state.write.grid || 'mi';
  const st = $('#stabilizeToggle'); if (st) st.checked = state.write.stabilize !== false;
  renderWriteHeader();
  renderQueue();
  renderQuickRadicals();
  renderCurrentVariants();
  updatePositionHint();
  resizeWriteCanvas();
  drawWriteCanvas();
  updatePressureUI(0.5);
  setPenBadge('mouse', null);
}

function renderWriteHeader() {
  $('#writeTargetChar').textContent = displayChar(currentChar());
  const idx = state.write.queue.indexOf(currentChar());
  $('#writeQueuePos').textContent = `第 ${idx >= 0 ? idx + 1 : 1} / ${Math.max(1, state.write.queue.length)} 字`;
  renderQueue();
}

function renderQueue() {
  const q = state.write.queue;
  const cur = currentChar();
  $('#queueCount').textContent = q.length;
  const wrap = $('#queueChips');
  if (!q.length) {
    wrap.innerHTML = '<span class="hint" style="margin:0">队列为空，在上方输入要写的字。</span>';
  } else {
    // Windowed chips rendering so loading a whole charset (thousands of chars)
    // never creates tens of thousands of DOM buttons and freezes mobile WebViews.
    const WINDOW_HALF = 140, MAX_CHIPS = 300;
    let start = 0, end = q.length;
    if (q.length > MAX_CHIPS) {
      const idxCur = q.indexOf(cur);
      const center = idxCur >= 0 ? idxCur : 0;
      start = Math.max(0, Math.min(q.length - MAX_CHIPS, center - WINDOW_HALF));
      end = Math.min(q.length, start + MAX_CHIPS);
    }
    const chipHtml = (ch) => {
      const cls = ['chip'];
      if (ch === cur) cls.push('active');
      if (hasManual(ch)) cls.push('done');
      return `<button class="${cls.join(' ')}" data-char="${esc(ch)}" title="${hasManual(ch) ? tr('已保存字形') : tr('待书写')}">${esc(displayChar(ch))}</button>`;
    };
    let html = '';
    if (start > 0) html += `<button type="button" class="chip window-jump" data-jump-idx="${Math.max(0, start - 1)}" title="跳到前面未显示的字符">↑ 前 ${start} 字…</button>`;
    for (let i = start; i < end; i++) html += chipHtml(q[i]);
    if (end < q.length) html += `<button type="button" class="chip window-jump" data-jump-idx="${Math.min(q.length - 1, end)}" title="跳到后面未显示的字符">↓ 后 ${q.length - end} 字…</button>`;
    wrap.innerHTML = html;
  }
  const idx = q.indexOf(cur);
  $('#writeQueuePos').textContent = `第 ${idx >= 0 ? idx + 1 : 1} / ${Math.max(1, q.length)} 字`;
  $('#prevCharBtn').disabled = idx <= 0;
  $('#nextCharBtn').disabled = idx < 0 || idx >= q.length - 1;
  // keep the active chip visible on narrow screens
  const active = wrap.querySelector('.chip.active');
  if (active && wrap.scrollWidth > wrap.clientWidth) {
    active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}

function renderQuickRadicals() {
  const cur = currentChar();
  $('#radicalQuick').innerHTML = QUICK_RADICALS.map(([ch, pos]) =>
    `<button class="chip${ch === cur ? ' active' : ''}" data-char="${esc(ch)}" data-pos="${pos}" title="作为${POS_SHORT[pos]}部件">${esc(ch)}<small>${POS_SHORT[pos]}</small></button>`
  ).join('');
}

function updatePositionHint() {
  const v = $('#writePosition').value || 'default';
  $('#writePositionHint').textContent = POS_HINTS[v] || '';
}

function parseCharInput(text) {
  const out = [];
  const parts = String(text || '').split(/[\s,，、;；|/\\]+/).filter(Boolean);
  for (const part of parts) {
    const arr = Array.from(part);
    if (arr.length === 1) out.push(arr[0]); else out.push(...arr);
  }
  return out.filter((c) => c && !/\s/.test(c));
}

function addToQueue(text, selectFirst = true) {
  const chars = parseCharInput(text);
  const existing = new Set(state.write.queue);
  let added = 0, first = null;
  for (const ch of chars) {
    if (!existing.has(ch) && state.write.queue.length < MAX_QUEUE) {
      state.write.queue.push(ch); existing.add(ch); added++; if (!first) first = ch;
    }
  }
  if (added) {
    if (selectFirst && first) setWriteChar(first);
    else renderQueue();
  }
  return added;
}

function stepChar(delta) {
  saveDraft();
  const idx = state.write.queue.indexOf(currentChar());
  const next = idx + delta;
  if (next < 0 || next >= state.write.queue.length) return;
  setWriteChar(state.write.queue[next]);
}

async function loadUnwrittenQueue() {
  if (!state.project) return;
  const cid = $('#queueCharset') ? $('#queueCharset').value : 'gb2312';
  try {
    const cov = await api(`${procChar()}/coverage?charset=${encodeURIComponent(cid)}&limit=${MAX_QUEUE}`);
    const next = Array.from(cov.next_unwritten || '').filter((c) => c && !/\s/.test(c));
    if (!next.length) { toast('这个字库里没有可加载的未写字符（已全部手写）', '', 2600); return; }
    saveDraft();
    state.write.queue = next.slice(0, MAX_QUEUE);
    state.write.drafts = new Map();
    state.write.strokes = [];
    state.write.current = null;
    setWriteChar(state.write.queue[0]);
    toast(`已载入 ${state.write.queue.length} 个未写字（已手写 ${cov.manual} / ${cov.total}）`, 'success');
  } catch (e) { toast('载入未写字失败：' + e.message, 'error'); }
}

function saveDraft() {
  const cur = state.write.current;
  if (!cur) return;
  if (state.write.strokes.length) {
    state.write.drafts.set(cur, state.write.strokes.map((s) => ({ width: s.width, brush: s.brush || 'pen', points: s.points.map((p) => [p[0], p[1], p[2]]) })));
  } else {
    state.write.drafts.delete(cur);
  }
}

function setWriteChar(ch) {
  if (!ch) return;
  if (state.write.drawing) return;
  if (state.write.current && state.write.current !== ch) saveDraft();
  state.write.current = ch;
  state.write.redo = [];
  const draft = state.write.drafts.get(ch);
  state.write.strokes = draft ? draft.map((s) => ({ width: s.width, brush: s.brush || 'pen', points: s.points.map((p) => [p[0], p[1], p[2]]) })) : [];
  state.write.drawing = null;
  if (draft && draft[0] && draft[0].brush) state.write.brush = draft[0].brush;
  const bs = $('#brushStyle'); if (bs) bs.value = state.write.brush || 'pen';
  const posSel = $('#writePosition');
  if (!posSel.querySelector(`option[value="${suggestedPos(ch)}"]`)) posSel.value = 'default';
  else posSel.value = suggestedPos(ch);
  state.write.positions[ch] = posSel.value;
  renderWriteHeader();
  renderQuickRadicals();
  renderCurrentVariants();
  updatePositionHint();
  resizeWriteCanvas();
  drawWriteCanvas();
  updatePressureUI(0.5);
}

function goWrite(ch, pos) {
  if (!ch) return;
  if (!state.write.queue.includes(ch)) {
    if (state.write.queue.length < MAX_QUEUE) state.write.queue.push(ch);
  }
  saveDraft();
  state.write.current = null; // force setWriteChar to load fresh
  if (pos) state.write.positions[ch] = pos;
  setWriteChar(ch);
  setTab('write');
}

async function saveGlyph() {
  if (!state.project) return;
  const ch = currentChar();
  if (!state.write.strokes.length) { toast('画布是空的，先写几笔再保存', 'error', 2200); return; }
  const btn = $('#saveGlyphBtn');
  await withBusy(btn, async () => {
    const body = {
      source: 'hand',
      strokes: state.write.strokes.map((s) => ({ width: s.width, points: s.points })),
      width: state.write.width,
      brush_style: state.write.brush,
      position: $('#writePosition').value || 'default',
    };
    const res = await api(`${procChar()}/glyphs/${encPathChar(ch)}`, { method: 'POST', body });
    state.write.drafts.delete(ch);
    state.write.strokes = [];
    state.write.drawing = null;
    state.write.redo = [];
    await refreshProject({ tune: false });
    toast(`已保存「${displayChar(ch)}」· ${res.variant.id}`, 'success');
    // move to the next unsaved character in the queue, if any
    const q = state.write.queue;
    const start = q.indexOf(ch);
    let nextUnsaved = null;
    for (let k = 1; k < q.length; k++) {
      const c = q[(start + k) % q.length];
      if (c !== ch && !hasManual(c)) { nextUnsaved = c; break; }
    }
    if (nextUnsaved) setWriteChar(nextUnsaved);
    else { renderCurrentVariants(); resizeWriteCanvas(); drawWriteCanvas(); }
  }, '保存中…');
}

function cloneStroke(s) {
  return { width: s.width, brush: s.brush || state.write.brush || 'pen', points: s.points.map((p) => [p[0], p[1], p[2]]) };
}
function updateWriteHistoryUI() {
  const undo = $('#undoStrokeBtn'), redo = $('#redoStrokeBtn');
  if (undo) undo.disabled = !state.write.strokes.length;
  if (redo) redo.disabled = !state.write.redo.length;
  const cnt = $('#canvasStrokeCount');
  if (cnt) cnt.textContent = `${state.write.strokes.length} 笔`;
}
function undoStroke() {
  if (!state.write.strokes.length) return;
  const removed = state.write.strokes.pop();
  state.write.redo.push(cloneStroke(removed));
  saveDraft();
  drawWriteCanvas();
  toast('已撤销最后一笔（Ctrl+Y 可重做）', '', 1500);
}
function redoStroke() {
  if (!state.write.redo.length) return;
  const st = state.write.redo.pop();
  state.write.strokes.push(cloneStroke(st));
  saveDraft();
  drawWriteCanvas();
  toast('已重做一笔', '', 1200);
}
function clearCanvas() {
  if (!state.write.strokes.length && !state.write.redo.length) return;
  state.write.strokes = [];
  state.write.redo = [];
  state.write.drawing = null;
  state.write.drafts.delete(currentChar());
  drawWriteCanvas();
}

/* -------------------------- pointer / pressure --------------------------- */
function pointerPressure(e) {
  if (!state.write.pressureOn) return 0.5;
  if (e.pointerType === 'pen' && typeof e.pressure === 'number' && e.pressure > 0) {
    return clamp(e.pressure, 0, 1);
  }
  return 0.5;
}

function pointerPos(e, canvas) {
  const rect = canvas.getBoundingClientRect();
  const x = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
  const y = 1 - clamp((e.clientY - rect.top) / Math.max(1, rect.height), 0, 1);
  return [x, y, pointerPressure(e)];
}

function updatePressureUI(p) {
  const v = clamp(p, 0, 1);
  $('#pressureFill').style.width = `${Math.round(v * 100)}%`;
  $('#pressureValue').textContent = v.toFixed(2);
}

function setPenBadge(type, pressure) {
  const el = $('#penBadge');
  if (type === 'pen') {
    el.classList.add('pressure');
    el.textContent = pressure != null ? `触控笔 · 压感 ${pressure.toFixed(2)}` : '触控笔 · 压感就绪';
  } else if (type === 'touch') {
    el.classList.remove('pressure');
    el.textContent = '手指 · 无压感';
  } else {
    el.classList.remove('pressure');
    el.textContent = '鼠标 · 无压感';
  }
}

function onPointerDown(e) {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  if (state.write.drawing) return;
  e.preventDefault();
  const canvas = e.currentTarget;
  try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  const p0 = pointerPos(e, canvas);
  const stroke = { width: state.write.width, brush: state.write.brush, points: [p0] };
  state.write.redo = [];
  state.write.strokes.push(stroke);
  state.write.drawing = { pointerId: e.pointerId, stroke, lastRaw: p0 };
  setPenBadge(e.pointerType, p0[2]);
  updatePressureUI(e.pointerType === 'pen' ? p0[2] : 0.5);
  drawWriteCanvas();
}

function onPointerMove(e) {
  const d = state.write.drawing;
  const canvas = e.currentTarget;
  if (!d || d.pointerId !== e.pointerId) {
    if (e.pointerType) setPenBadge(e.pointerType, e.pointerType === 'pen' ? e.pressure : null);
    return;
  }
  e.preventDefault();
  const events = (typeof e.getCoalescedEvents === 'function' && e.getCoalescedEvents().length) ? e.getCoalescedEvents() : [e];
  const pts = d.stroke.points;
  let changed = false;
  for (const ev of events) {
    const raw = pointerPos(ev, canvas);
    d.lastRaw = raw;
    let p = raw;
    // Mouse/touch stabilizer; stylus pens keep raw precision.
    if (state.write.stabilize !== false && e.pointerType !== 'pen') {
      const last = pts[pts.length - 1];
      const alpha = e.pointerType === 'touch' ? 0.42 : 0.58;
      p = [last[0] + (raw[0] - last[0]) * alpha, last[1] + (raw[1] - last[1]) * alpha, raw[2]];
    }
    const last = pts[pts.length - 1];
    const dx = p[0] - last[0], dy = p[1] - last[1];
    if (Math.hypot(dx, dy) > 0.0018 || Math.abs(p[2] - last[2]) > 0.07) {
      if (pts.length < 900) { pts.push(p); changed = true; }
      else { pts[pts.length - 1] = p; changed = true; }
      updatePressureUI(e.pointerType === 'pen' ? p[2] : 0.5);
    }
  }
  if (changed) drawWriteCanvas();
}

function onPointerUp(e) {
  const d = state.write.drawing;
  if (!d || d.pointerId !== e.pointerId) return;
  state.write.drawing = null;
  saveDraft();
  if (e.pointerType) setPenBadge(e.pointerType, e.pointerType === 'pen' ? e.pressure : null);
  drawWriteCanvas();
}

/* ------------------------- canvas presentation --------------------------- */
function pressureFactor(p) {
  return clamp(0.55 + 0.9 * clamp(p, 0, 1), 0.38, 1.45);
}

function drawPaperGrid(ctx, S, style) {
  ctx.save();
  ctx.fillStyle = '#fdfbf6';
  ctx.fillRect(0, 0, S, S);
  const pad = S * 0.035;
  const x0 = pad, y0 = pad, x1 = S - pad, y1 = S - pad;
  // faint paper wash
  const g = ctx.createLinearGradient(0, 0, S, S);
  g.addColorStop(0, 'rgba(255,255,255,0.62)');
  g.addColorStop(1, 'rgba(246,238,225,0.5)');
  ctx.fillStyle = g; ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
  const grid = style || 'mi';
  if (grid !== 'blank') {
    ctx.strokeStyle = 'rgba(196,69,44,.24)';
    ctx.lineWidth = Math.max(1, S * 0.0016);
    ctx.setLineDash([S * 0.012, S * 0.012]);
    ctx.beginPath();
    ctx.moveTo(S / 2, y0); ctx.lineTo(S / 2, y1);
    ctx.moveTo(x0, S / 2); ctx.lineTo(x1, S / 2);
    ctx.stroke();
  }
  if (grid === 'mi') {
    ctx.strokeStyle = 'rgba(196,69,44,.15)';
    ctx.setLineDash([S * 0.009, S * 0.016]);
    ctx.beginPath();
    ctx.moveTo(x0, y0); ctx.lineTo(x1, y1);
    ctx.moveTo(x1, y0); ctx.lineTo(x0, y1);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.strokeStyle = 'rgba(29,27,24,.22)';
  ctx.lineWidth = Math.max(1, S * 0.0018);
  ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
  // corner ticks
  ctx.strokeStyle = 'rgba(29,27,24,.28)';
  ctx.lineWidth = Math.max(1, S * 0.003);
  const t = S * 0.028;
  [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]].forEach(([cx, cy, sx, sy]) => {
    ctx.beginPath(); ctx.moveTo(cx + sx * t, cy); ctx.lineTo(cx, cy); ctx.lineTo(cx, cy + sy * t); ctx.stroke();
  });
  ctx.restore();
}

function drawStroke(ctx, stroke, S, color = '#1c1a17') {
  const pts = stroke.points || [];
  if (!pts.length) return;
  const base = stroke.width || 0.07;
  const brush = stroke.brush || 'pen';
  const n = pts.length;
  const df = (idx) => brushDirFactor(n <= 1 ? 0.5 : idx / (n - 1), brush);
  ctx.fillStyle = color; ctx.strokeStyle = color;
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (let i = 0; i < n; i++) {
    const [x, y, p] = pts[i];
    const cx = x * S, cy = (1 - y) * S;
    const r = Math.max(0.6, S * base * pressureFactor(p) * df(i) * 0.5);
    if (i > 0) {
      const [px, py, pp] = pts[i - 1];
      const w = S * base * (pressureFactor(p) * df(i) + pressureFactor(pp) * df(i - 1)) * 0.5;
      ctx.lineWidth = Math.max(1, w);
      ctx.beginPath();
      ctx.moveTo(px * S, (1 - py) * S);
      ctx.lineTo(cx, cy);
      ctx.stroke();
    }
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
  }
}

function drawStrokeOrder(ctx, strokes, S) {
  strokes.forEach((s, idx) => {
    const pts = s.points || [];
    if (!pts.length) return;
    const cx = pts[0][0] * S, cy = (1 - pts[0][1]) * S;
    const r = Math.max(8, S * 0.0165);
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = '#c4452c'; ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.lineWidth = Math.max(1, S * 0.0025); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(r * 1.2)}px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;
    ctx.fillText(String(idx + 1), cx, cy + r * 0.06);
    if (pts.length >= 2) {
      const i0 = Math.floor((pts.length - 1) * 0.5);
      const i1 = Math.min(pts.length - 1, i0 + Math.max(1, Math.floor(pts.length * 0.16)));
      const a = pts[i0], b = pts[i1];
      const dx = (b[0] - a[0]) * S, dy = -(b[1] - a[1]) * S;
      const len = Math.hypot(dx, dy);
      if (len > 4) {
        const ang = Math.atan2(dy, dx);
        const mx = (a[0] + b[0]) * 0.5 * S, my = (1 - (a[1] + b[1]) * 0.5) * S;
        const L = Math.max(8, S * 0.014);
        ctx.save();
        ctx.translate(mx, my); ctx.rotate(ang);
        ctx.beginPath();
        ctx.moveTo(L, 0); ctx.lineTo(-L * 0.55, L * 0.55); ctx.lineTo(-L * 0.55, -L * 0.55);
        ctx.closePath();
        ctx.fillStyle = 'rgba(196,69,44,.92)'; ctx.fill();
        ctx.restore();
      }
    }
  });
}

function resizeWriteCanvas() {
  const c = $('#writeCanvas');
  const w = c.clientWidth;
  if (!w) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const px = Math.round(w * dpr);
  if (c.width !== px || c.height !== px) { c.width = px; c.height = px; }
}

function drawWriteCanvas() {
  const c = $('#writeCanvas');
  const w = c.clientWidth;
  if (!w) return;
  resizeWriteCanvas();
  const dpr = c.width / w;
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawPaperGrid(ctx, w, state.write.grid);
  if (state.write.ghost && window.InkStudioTools && window.InkStudioTools.drawGhost) {
    window.InkStudioTools.drawGhost(ctx, w, currentChar(), state.write.ghostStyle || 'serif', state.write.ghostOpacity || 0.16);
  }
  for (const s of state.write.strokes) drawStroke(ctx, s, w);
  if (state.write.showOrder) drawStrokeOrder(ctx, state.write.strokes, w);
  updateWriteHistoryUI();
}

function renderCurrentVariants() {
  const ch = currentChar();
  const vs = glyphVariants(ch);
  $('#currentSavedChar').textContent = displayChar(ch);
  $('#currentVariantCount').textContent = vs.length;
  const wrap = $('#currentVariants');
  const hint = $('#currentHint');
  if (!vs.length) {
    wrap.innerHTML = '';
    hint.textContent = '还没有保存的字形，写完点击「保存字形」。';
    return;
  }
  wrap.innerHTML = vs.map((v) => `
    <div class="variant-thumb" data-vid="${esc(v.id)}" title="点击去微调">
      <canvas width="144" height="144"></canvas>
      <div class="vt-meta">
        <span class="src ${esc(v.source)}">${esc(SOURCE_LABEL[v.source] || v.source)}${v.auto ? '·自动' : ''}</span>
        <span class="pos">${esc(POS_SHORT[v.position] || v.position || '通用')} · ${esc(v.id)}</span>
      </div>
    </div>`).join('');
  vs.forEach((v, i) => {
    const cv = wrap.children[i] && wrap.children[i].querySelector('canvas');
    if (cv) paintVariantThumb(cv, v);
  });
  hint.textContent = '点击任意字形去「微调管理」缩放、移动、旋转或删除。';
}

/* --------------------- contour utilities (JS mirror) --------------------- */
function signedArea(poly) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a * 0.5;
}

// Exact JS port of fontstudio.strokes.stroke_to_polygon
function strokeToPolygon(stroke) {
  const CAP = 6;
  const pts = (Array.isArray(stroke.points) ? stroke.points : []).slice(0, 4096)
    .filter((p) => p && p.length >= 2 && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
    .map((p) => [clamp(Number(p[0]), -5, 6), clamp(Number(p[1]), -5, 6), p.length > 2 && p[2] != null && Number.isFinite(Number(p[2])) ? clamp(Number(p[2]), 0, 1) : 0.5]);
  const base = Number(stroke.width) || 0.07;
  const brush = stroke.brush || 'pen';
  if (!pts.length) return null;
  if (pts.length === 1) {
    const [x, y, pr] = pts[0];
    const hw = 0.5 * base * pressureFactor(pr);
    const poly = [];
    for (let k = 0; k < 20; k++) { const ang = -2 * Math.PI * k / 20; poly.push([x + hw * Math.cos(ang), y + hw * Math.sin(ang)]); }
    return poly;
  }
  const n = pts.length;
  const left = [], right = [], angles = [];
  for (let i = 0; i < n; i++) {
    const [x, y, pr] = pts[i];
    let dx, dy;
    if (i === 0) { dx = pts[1][0] - x; dy = pts[1][1] - y; }
    else if (i === n - 1) { dx = x - pts[i - 1][0]; dy = y - pts[i - 1][1]; }
    else { dx = pts[i + 1][0] - pts[i - 1][0]; dy = pts[i + 1][1] - pts[i - 1][1]; }
    let ln = Math.hypot(dx, dy);
    if (ln < 1e-9) { dx = 0; dy = 1; ln = 1; }
    const tx = dx / ln, ty = dy / ln;
    const nx = -ty, ny = tx;
    const df = brushDirFactor(n <= 1 ? 0.5 : i / (n - 1), brush);
    const hw = 0.5 * base * pressureFactor(pr) * df;
    left.push([x + nx * hw, y + ny * hw]);
    right.push([x - nx * hw, y - ny * hw]);
    angles.push(Math.atan2(ny, nx));
  }
  const poly = left.map((p) => [p[0], p[1]]);
  const aEnd = angles[n - 1];
  const [ex, ey, ep] = pts[n - 1];
  const hwEnd = 0.5 * base * pressureFactor(ep) * brushDirFactor(1, brush);
  for (let k = 1; k < CAP; k++) {
    const ang = aEnd - Math.PI * k / CAP;
    poly.push([ex + hwEnd * Math.cos(ang), ey + hwEnd * Math.sin(ang)]);
  }
  for (let i = right.length - 1; i >= 0; i--) poly.push([right[i][0], right[i][1]]);
  const aStart = angles[0];
  const [sx, sy, sp] = pts[0];
  const hwStart = 0.5 * base * pressureFactor(sp) * brushDirFactor(0, brush);
  for (let k = 1; k < CAP; k++) {
    const ang = aStart - Math.PI - Math.PI * k / CAP;
    poly.push([sx + hwStart * Math.cos(ang), sy + hwStart * Math.sin(ang)]);
  }
  if (signedArea(poly) > 0) poly.reverse();
  return poly;
}

function applyTransformContours(contours, tr) {
  if (!tr || !contours) return contours || [];
  const sx = Number(tr.sx ?? 1) || 1, sy = Number(tr.sy ?? 1) || 1;
  const dx = Number(tr.dx ?? 0) || 0, dy = Number(tr.dy ?? 0) || 0;
  const rot = (Number(tr.rot ?? 0) || 0) * Math.PI / 180;
  if (Math.abs(sx - 1) < 1e-9 && Math.abs(sy - 1) < 1e-9 && Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9 && Math.abs(rot) < 1e-9) return contours;
  const c = Math.cos(rot), s = Math.sin(rot);
  return contours.map((contour) => contour.map(([px, py]) => {
    const x = (px - 0.5) * sx, y = (py - 0.5) * sy;
    return [x * c - y * s + 0.5 + dx, x * s + y * c + 0.5 + dy];
  }));
}

// trOverride undefined -> variant.transform; null -> raw (no transform)
function variantContoursJS(v, trOverride) {
  if (!v) return [];
  let contours = null;
  if (Array.isArray(v.contours) && v.contours.length) contours = v.contours;
  else if (Array.isArray(v.strokes) && v.strokes.length) contours = v.strokes.map((s) => strokeToPolygon(s && s.brush ? s : Object.assign({}, s, { brush: v.brush || 'pen' }))).filter(Boolean);
  if (!contours || !contours.length) return [];
  const tr = trOverride === undefined ? v.transform : trOverride;
  return applyTransformContours(contours, tr);
}

function fillContours(ctx, contours, x, y, size, color) {
  if (!contours || !contours.length) return;
  const path = new Path2D();
  for (const c of contours) {
    if (!c || c.length < 3) continue;
    path.moveTo(x + c[0][0] * size, y + (1 - c[0][1]) * size);
    for (let i = 1; i < c.length; i++) path.lineTo(x + c[i][0] * size, y + (1 - c[i][1]) * size);
    path.closePath();
  }
  ctx.fillStyle = color;
  ctx.fill(path, 'evenodd');
}

function paintVariantThumb(canvas, variant) {
  const size = canvas.width || 144;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, size, size);
  ctx.fillStyle = '#fdfbf6'; ctx.fillRect(0, 0, size, size);
  // light guides
  ctx.strokeStyle = 'rgba(196,69,44,.12)'; ctx.lineWidth = 1; ctx.setLineDash([4, 4]);
  ctx.beginPath(); ctx.moveTo(size / 2, 6); ctx.lineTo(size / 2, size - 6); ctx.moveTo(6, size / 2); ctx.lineTo(size - 6, size / 2); ctx.stroke();
  ctx.setLineDash([]);
  const contours = variantContoursJS(variant);
  fillContours(ctx, contours, size * 0.03, size * 0.03, size * 0.94, '#1c1a17');
}

/* ================================ PHOTO ================================== */
function bindPhotoEvents() {
  const drop = $('#photoDrop');
  const input = $('#photoInput');
  drop.addEventListener('click', () => input.click());
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  input.addEventListener('change', () => { if (input.files && input.files[0]) handlePhotoFile(input.files[0]); });
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('drag'); }));
  drop.addEventListener('drop', (e) => {
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) handlePhotoFile(f);
  });
  $('#photoChangeBtn').addEventListener('click', () => {
    input.value = '';
    $('#photoStageWrap').classList.add('hidden');
    drop.classList.remove('hidden');
    $('#segmentBtn').disabled = !state.photo.file;
  });

  $('#photoMode').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-mode]');
    if (!btn) return;
    state.photo.mode = btn.dataset.mode;
    $$('#photoMode button').forEach((b) => b.classList.toggle('active', b === btn));
    $('#gridFields').classList.toggle('hidden', btn.dataset.mode !== 'grid');
  });

  $('#segmentBtn').addEventListener('click', runSegmentation);

  const grid = $('#tileGrid');
  grid.addEventListener('change', (e) => {
    const t = e.target;
    const el = t.closest('.tile');
    if (!el) return;
    const idx = Number(el.dataset.i);
    const tile = state.photo.tiles[idx];
    if (!tile) return;
    if (t.matches('.tile-check input')) {
      tile.selected = t.checked;
      el.classList.toggle('selected', tile.selected);
      drawPhotoStage();
      updateImportState();
    } else if (t.matches('.tile-pos')) {
      tile.position = t.value;
    } else if (t.matches('.tile-char')) {
      const ch = firstChar(t.value);
      t.value = ch;
      tile.char = ch;
      tile.reviewed = true;
      el.classList.toggle('unfilled', !ch);
      el.classList.remove('low-conf');
      updateTileMethod(el, tile);
      drawPhotoStage();
      updateImportState();
    }
  });
  grid.addEventListener('input', (e) => {
    const t = e.target;
    if (!t.matches('.tile-char')) return;
    if (e.isComposing) return;
    const el = t.closest('.tile');
    const tile = state.photo.tiles[Number(el.dataset.i)];
    if (!tile) return;
    tile.char = firstChar(t.value);
    el.classList.toggle('unfilled', !tile.char);
    drawPhotoStage();
    updateImportState();
  });
  grid.addEventListener('compositionend', (e) => {
    const t = e.target;
    if (!t.matches('.tile-char')) return;
    const el = t.closest('.tile');
    const tile = state.photo.tiles[Number(el.dataset.i)];
    if (!tile) return;
    const ch = firstChar(t.value);
    t.value = ch; tile.char = ch;
    el.classList.toggle('unfilled', !ch);
    drawPhotoStage(); updateImportState();
  });
  grid.addEventListener('click', (e) => {
    // label wraps the checkbox; let native behavior work
  });

  $('#tileSelectAll').addEventListener('change', (e) => {
    const on = e.target.checked;
    state.photo.tiles.forEach((t) => { t.selected = on; });
    $$('.tile', grid).forEach((el) => {
      el.classList.toggle('selected', on);
      const cb = el.querySelector('.tile-check input');
      if (cb) cb.checked = on;
    });
    drawPhotoStage();
    updateImportState();
  });

  $('#tileBulkPosition').addEventListener('change', (e) => {
    const val = e.target.value;
    if (!val) return;
    state.photo.tiles.forEach((t) => { t.position = val; });
    $$('.tile-pos', grid).forEach((sel) => { sel.value = val; });
  });

  $('#tileClearChars').addEventListener('click', () => {
    state.photo.tiles.forEach((t) => { t.char = ''; t.reviewed = false; });
    $$('.tile', grid).forEach((el, i) => {
      const inp = el.querySelector('.tile-char'); if (inp) inp.value = '';
      el.classList.add('unfilled');
      el.classList.toggle('low-conf', tileIsLow(state.photo.tiles[i]));
      updateTileMethod(el, state.photo.tiles[i]);
    });
    drawPhotoStage();
    updateImportState();
    applyTileFilter();
  });

  $('#photoImportBtn').addEventListener('click', importPhotoTiles);
  $('#photoStage').addEventListener('click', onPhotoStageClick);

  const filters = $('#tileFilters');
  if (filters) filters.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tf]'); if (!b) return;
    state.photo.filter = b.dataset.tf;
    $$('#tileFilters button').forEach((x) => x.classList.toggle('active', x === b));
    updateImportState();
    applyTileFilter();
  });
  grid.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !e.target.matches('.tile-char')) return;
    e.preventDefault();
    const el = e.target.closest('.tile');
    const idx = el ? Number(el.dataset.i) : -1;
    if (el) {
      const tile = state.photo.tiles[idx];
      if (tile) {
        tile.reviewed = true;
        el.classList.remove('low-conf');
        updateTileMethod(el, tile);
        drawPhotoStage();
        updateImportState();
      }
    }
    for (let k = idx + 1; k < state.photo.tiles.length; k++) {
      const next = grid.querySelector(`.tile[data-i="${k}"] .tile-char`);
      if (next && !next.closest('.tile.filtered-out')) { next.focus(); next.select(); return; }
    }
    e.target.blur();
  });
  grid.addEventListener('focusout', (e) => {
    if (e.target.matches('.tile-char')) setTimeout(() => applyTileFilter(), 120);
  });
}

function resetPhotoUI(skipState = false) {
  if (!skipState) {
    if (state.photo.url) { try { URL.revokeObjectURL(state.photo.url); } catch (e) {} }
    state.photo = freshPhoto();
  }
  const drop = $('#photoDrop'); if (!drop) return;
  state.photo.filter = 'all';
  drop.classList.remove('hidden', 'drag');
  $('#photoStageWrap').classList.add('hidden');
  $('#photoInput').value = '';
  $('#photoTemplate').value = '';
  $('#photoOcr').checked = true;
  $('#tileGrid').className = 'tile-grid empty-state';
  $('#tileGrid').textContent = tr('上传照片并点击「开始切字」后，这里会出现可编辑的字格。');
  $('#tileCount').textContent = '0 个';
  $('#tileSelectAll').checked = true;
  $('#tileBulkPosition').value = '';
  $('#photoImportBtn').disabled = true;
  $('#photoImportBtn').textContent = tr('导入选中字形');
  $('#photoImportHint').textContent = '';
  $('#photoDims').textContent = '';
  $('#segmentBtn').disabled = true;
  $('#gridFields').classList.add('hidden');
  $$('#photoMode button').forEach((b) => b.classList.toggle('active', b.dataset.mode === 'auto'));
  const ocr = state.info && state.info.ocr;
  if ($('#photoEngineHint')) $('#photoEngineHint').textContent = ocrHintText(ocr);
  $$('#tileFilters button').forEach((b) => b.classList.toggle('active', b.dataset.tf === 'all'));
  renderPhotoReview();
}

function handlePhotoFile(file) {
  if (!file.type || !file.type.startsWith('image/')) { toast('请选择图片文件', 'error'); return; }
  if (file.size > 40 * 1024 * 1024) { toast('图片太大（上限 40MB）', 'error'); return; }
  if (state.photo.url) { try { URL.revokeObjectURL(state.photo.url); } catch (e) {} }
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    state.photo = { ...freshPhoto(), file, img, url, origW: img.naturalWidth, origH: img.naturalHeight };
    $('#photoDrop').classList.add('hidden');
    $('#photoStageWrap').classList.remove('hidden');
    $('#photoDims').textContent = `${img.naturalWidth} × ${img.naturalHeight} px`;
    $('#segmentBtn').disabled = false;
    $('#tileGrid').className = 'tile-grid empty-state';
    $('#tileGrid').textContent = tr('点击「开始切字」后，这里会出现可编辑的字格。');
    $('#photoImportHint').textContent = '';
    updateImportState();
    drawPhotoStage();
  };
  img.onerror = () => { toast('无法读取这张图片，请换一张试试', 'error'); URL.revokeObjectURL(url); };
  img.src = url;
}

function drawPhotoStage() {
  const ph = state.photo;
  const c = $('#photoStage');
  if (!ph.img) return;
  const maxW = 1200;
  const scale = Math.min(1, maxW / Math.max(1, ph.img.naturalWidth));
  const W = Math.max(1, Math.round(ph.img.naturalWidth * scale));
  const H = Math.max(1, Math.round(ph.img.naturalHeight * scale));
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  const ctx = c.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.drawImage(ph.img, 0, 0, W, H);
  if (!ph.tiles.length || !ph.origW || !ph.origH) return;
  const sx = W / ph.origW, sy = H / ph.origH;
  ph.tiles.forEach((t, i) => {
    const [x0, y0, x1, y1] = t.bbox;
    const rx = x0 * sx, ry = y0 * sy, rw = Math.max(1, (x1 - x0) * sx), rh = Math.max(1, (y1 - y0) * sy);
    ctx.fillStyle = t.char ? 'rgba(196,69,44,.15)' : 'rgba(29,27,24,.05)';
    ctx.fillRect(rx, ry, rw, rh);
    const hi = i === ph.highlight;
    ctx.strokeStyle = t.char ? '#c4452c' : 'rgba(169,124,52,.95)';
    ctx.lineWidth = hi ? 4 : 1.8;
    ctx.strokeRect(rx + 0.5, ry + 0.5, rw - 1, rh - 1);
    if (rw > 36 && rh > 26) {
      const label = t.char ? `${i + 1} ${t.char}` : `${i + 1}`;
      ctx.font = `600 ${Math.max(11, Math.min(20, rw * 0.16))}px -apple-system, "PingFang SC", sans-serif`;
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = 'rgba(29,27,24,.78)';
      ctx.fillRect(rx + 3, ry + 3, tw + 10, 22);
      ctx.fillStyle = '#fff8ea'; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
      ctx.fillText(label, rx + 8, ry + 14.5);
    }
  });
}

async function runSegmentation() {
  const ph = state.photo;
  if (!ph.file) { toast('请先上传照片', 'error'); return; }
  const btn = $('#segmentBtn');
  await withBusy(btn, async () => {
    const fd = new FormData();
    fd.append('file', ph.file, ph.file.name || 'photo.png');
    if (ph.mode === 'grid') {
      fd.append('rows', $('#photoRows').value || '2');
      fd.append('cols', $('#photoCols').value || '5');
    } else {
      fd.append('rows', '0'); fd.append('cols', '0');
    }
    fd.append('template', $('#photoTemplate').value.trim());
    fd.append('use_ocr', $('#photoOcr').checked ? 'true' : 'false');
    let res;
    try {
      res = await api(`${procChar()}/photo/segment`, { method: 'POST', body: fd });
    } catch (e) { toast('切字失败：' + e.message, 'error', 5000); return; }
    ph.imageId = res.image_id;
    ph.origW = res.width; ph.origH = res.height;
    ph.segmentation = res.segmentation || '';
    ph.tiles = (res.tiles || []).map((t) => ({
      index: t.index, bbox: t.bbox, char: t.char || '', method: t.method || null,
      confidence: t.confidence ?? null, ocr_engine: t.ocr_engine || null,
      selected: true, position: 'default',
    }));
    ph.highlight = -1;
    ph.filter = 'all';
    $$('#tileFilters button').forEach((b) => b.classList.toggle('active', b.dataset.tf === 'all'));
    renderTiles();
    if (ph.img) drawPhotoStage();
    updateImportState();
    if (!ph.tiles.length) {
      toast('没有切出字格：试试「网格切分」或裁掉大面积阴影后重新上传', 'error', 5000);
      $('#tileGrid').className = 'tile-grid empty-state';
      $('#tileGrid').textContent = tr('没有切出字格。自动切分找不到独立的连通域时，请改用网格切分。');
    } else {
      const low = ph.tiles.filter(tileIsLow).length;
      const unfilled = ph.tiles.filter((t) => !t.char).length;
      toast(`切出 ${ph.tiles.length} 个字格（${res.segmentation === 'grid' ? '网格' : '自动'}），已填 ${ph.tiles.length - unfilled}${low ? `，${low} 格低置信建议核对` : ''}`, low ? 'warn' : 'success', low ? 4200 : 3000);
    }
  }, '切字中…');
}

function methodText(t) {
  if (t.method === 'template') return '模板预填';
  if (t.method === 'ocr') {
    let c = t.confidence;
    if (c != null && c <= 1.0) c *= 100;
    const eng = t.ocr_engine ? String(t.ocr_engine).split(' ')[0] : 'OCR';
    return `${eng}${c != null ? ' ' + Math.round(c) + '%' : ''}${t.reviewed ? ' · 已核对' : ''}`;
  }
  return '';
}

function updateTileMethod(el, tile) {
  const p = el.querySelector('.tile-method');
  if (p) p.textContent = methodText(tile);
}

function tileConfidence(t) {
  if (t.method !== 'ocr' || t.confidence == null) return null;
  let c = Number(t.confidence);
  if (!isFinite(c)) return null;
  if (c <= 1.0) c *= 100;
  return c;
}
function tileIsLow(t) {
  if (t.reviewed) return false;
  const c = tileConfidence(t);
  return c != null && c < 85;
}
function renderTiles() {
  const grid = $('#tileGrid');
  const ph = state.photo;
  if (!ph.tiles.length) {
    grid.className = 'tile-grid empty-state';
    grid.textContent = '没有切出字格。';
    renderPhotoReview();
    return;
  }
  grid.className = 'tile-grid';
  grid.innerHTML = ph.tiles.map((t, i) => {
    const low = tileIsLow(t), unfilled = !t.char;
    const cls = ['tile', t.selected ? 'selected' : '', low ? 'low-conf' : '', unfilled ? 'unfilled' : ''].filter(Boolean).join(' ');
    const title = low ? `OCR 置信度 ${Math.round(tileConfidence(t))}%，建议核对` : (unfilled ? '未填字符，不会导入' : '');
    return `
    <div class="${cls}" data-i="${i}" title="${esc(title)}">
      <canvas class="tile-thumb" width="160" height="160"></canvas>
      <span class="tile-index">#${i + 1}</span>
      <label class="tile-check" title="导入此格"><input type="checkbox" ${t.selected ? 'checked' : ''}></label>
      <div class="tile-row">
        <input class="tile-char" type="text" maxlength="4" value="${esc(t.char || '')}" placeholder="字" autocomplete="off" spellcheck="false" enterkeyhint="next">
        <select class="tile-pos" title="部件位置">${posShortOptionsHtml(t.position || 'default')}</select>
      </div>
      <p class="tile-method">${esc(methodText(t))}</p>
    </div>`;
  }).join('');
  ph.tiles.forEach((t, i) => {
    const cv = grid.children[i] && grid.children[i].querySelector('canvas.tile-thumb');
    if (cv) drawTileThumb(cv, t);
  });
  updateImportState();
  applyTileFilter();
}

function applyTileFilter() {
  if (state.tab !== 'photo') return;
  const filter = state.photo.filter || 'all';
  $$('#tileGrid .tile').forEach((el) => {
    const t = state.photo.tiles[Number(el.dataset.i)];
    if (!t) return;
    let show = true;
    if (filter === 'low') show = tileIsLow(t);
    else if (filter === 'unfilled') show = !t.char;
    el.classList.toggle('filtered-out', !show);
  });
}

function renderPhotoReview() {
  const tiles = state.photo.tiles || [];
  const total = tiles.length;
  const filled = tiles.filter((t) => t.char).length;
  const ready = tiles.filter((t) => t.selected && t.char).length;
  const low = tiles.filter(tileIsLow).length;
  const unfilled = tiles.filter((t) => !t.char).length;
  const txt = $('#tileReviewText');
  if (txt) txt.textContent = total ? `已填 ${filled} / ${total} · 可导入 ${ready} 格` : '已填 0 / 0';
  const bar = $('#tileReviewBar'); if (bar) bar.style.width = `${total ? Math.round((filled / total) * 100) : 0}%`;
  const alert = $('#tileLowAlert');
  if (alert) {
    alert.textContent = low ? `⚠ ${low} 格低置信，建议优先核对` : (unfilled ? `${unfilled} 格未填` : (total ? '全部已核对' : ''));
    alert.classList.toggle('danger', !low && unfilled > 0 && filled === 0);
  }
  const setCount = (key, n) => { const b = document.querySelector(`#tileFilters button[data-tf="${key}"] b`); if (b) b.textContent = n; };
  setCount('all', total); setCount('low', low); setCount('unfilled', unfilled);
}

function drawTileThumb(canvas, tile) {
  const ph = state.photo;
  const ctx = canvas.getContext('2d');
  const S = 160;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#fdfbf6'; ctx.fillRect(0, 0, S, S);
  if (!ph.img || !ph.origW || !ph.origH) return;
  const xr = ph.img.naturalWidth / ph.origW, yr = ph.img.naturalHeight / ph.origH;
  const [x0, y0, x1, y1] = tile.bbox;
  const sx = x0 * xr, sy = y0 * yr, sw = Math.max(1, (x1 - x0) * xr), sh = Math.max(1, (y1 - y0) * yr);
  const pad = 10;
  const sc = Math.min((S - 2 * pad) / sw, (S - 2 * pad) / sh);
  const dw = sw * sc, dh = sh * sc;
  try {
    ctx.drawImage(ph.img, sx, sy, sw, sh, (S - dw) / 2, (S - dh) / 2, dw, dh);
  } catch (e) { /* bad bbox */ }
}

function updateImportState() {
  const tiles = state.photo.tiles;
  const count = tiles.filter((t) => t.selected && t.char).length;
  $('#tileCount').textContent = `${tiles.length} 个`;
  const btn = $('#photoImportBtn');
  btn.disabled = count === 0;
  btn.textContent = count ? `导入选中字形（${count}）` : '导入选中字形';
  renderPhotoReview();
}

function onPhotoStageClick(e) {
  const ph = state.photo;
  if (!ph.tiles.length || !ph.origW || !ph.origH) return;
  const c = e.currentTarget;
  const rect = c.getBoundingClientRect();
  const nx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * ph.origW;
  const ny = ((e.clientY - rect.top) / Math.max(1, rect.height)) * ph.origH;
  let hit = -1;
  ph.tiles.forEach((t, i) => {
    const [x0, y0, x1, y1] = t.bbox;
    if (nx >= x0 && nx <= x1 && ny >= y0 && ny <= y1) hit = i;
  });
  if (hit < 0) return;
  ph.highlight = hit;
  drawPhotoStage();
  const el = $(`.tile[data-i="${hit}"]`);
  if (el) {
    el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    const inp = el.querySelector('.tile-char');
    if (inp) inp.focus({ preventScroll: true });
  }
  setTimeout(() => { if (state.photo.highlight === hit) { state.photo.highlight = -1; drawPhotoStage(); } }, 1400);
}

async function importPhotoTiles() {
  const ph = state.photo;
  if (!ph.imageId) { toast('请先切字', 'error'); return; }
  const tiles = ph.tiles.filter((t) => t.selected && t.char);
  if (!tiles.length) { toast('请至少勾选一个填好字符的字格', 'error'); return; }
  const invalid = tiles.filter((t) => Array.from(t.char).length !== 1);
  if (invalid.length) { toast('每个字格只能填一个字符', 'error'); return; }
  const btn = $('#photoImportBtn');
  await withBusy(btn, async () => {
    const payload = {
      image_id: ph.imageId,
      tiles: tiles.map((t) => ({ index: t.index, bbox: t.bbox, char: t.char, position: t.position || 'default' })),
    };
    let res;
    try {
      res = await api(`${procChar()}/photo/import`, { method: 'POST', body: payload });
    } catch (e) { toast('导入失败：' + e.message, 'error', 5000); return; }
    const okCount = (res.added || []).length;
    const failCount = (res.failed || []).length;
    let msg = `已导入 ${okCount} 个字形`;
    if (failCount) msg += `，${failCount} 个失败（${res.failed[0].reason || '未知原因'}）`;
    toast(msg, okCount ? 'success' : 'error', 4200);
    $('#photoImportHint').textContent = okCount
      ? `本次已导入：${res.added.map((a) => `${a.char}(${a.variant})`).join('、')}。已导入的格子已自动取消勾选。`
      : '没有导入任何字形，请检查字符和图片区域。';
    const importedIdx = new Set((res.added || []).map((a) => a.index));
    ph.tiles.forEach((t) => { if (importedIdx.has(t.index)) t.selected = false; });
    renderTiles();
    drawPhotoStage();
    updateImportState();
    await refreshProject({ tune: false });
  }, '导入中…');
  updateImportState();
}

/* =============================== RADICAL ================================= */
function bindRadicalEvents() {
  $('#synthScope').addEventListener('change', syncSynthScopeUI);
  $('#synthCharset').addEventListener('change', updateSynthCharsetHint);
  $('#synthRunBtn').addEventListener('click', runSynthesis);
  $('#explainBtn').addEventListener('click', () => explainChar($('#explainInput').value));
  $('#explainInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); explainChar(e.target.value); } });
  $('#explainResult').addEventListener('click', onExplainClick);
  $('#synthResultBody').addEventListener('click', onExplainClick);
  $('#synthResultClose').addEventListener('click', () => $('#synthResultCard').classList.add('hidden'));
  $('#componentLib').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip[data-char]');
    if (chip) goWrite(chip.dataset.char, chip.dataset.pos || 'default');
  });
}

function syncSynthScopeUI() {
  const val = ($('#synthScope input:checked') || {}).value || 'charset';
  $('#synthCharsetWrap').classList.toggle('hidden', val !== 'charset');
  $('#synthCustomWrap').classList.toggle('hidden', val !== 'custom');
}

function resetExplainUI() {
  $('#explainInput').value = '';
  const el = $('#explainResult');
  el.className = 'explain-result empty-state';
  el.textContent = '输入汉字，查看它的 IDS 拆解树和每个部件当前有没有对应位置的字形。';
}

function renderComponentLib() {
  const glyphs = state.project?.glyphs || {};
  const items = [];
  for (const [ch, g] of Object.entries(glyphs)) {
    const vs = (g.variants || []).filter((v) => v.source !== 'system');
    if (!vs.length) continue;
    const positions = Array.from(new Set(vs.map((v) => v.position || 'default')));
    items.push({ ch, count: vs.length, positions });
  }
  items.sort((a, b) => (a.positions.includes('default') ? 1 : 0) - (b.positions.includes('default') ? 1 : 0) || a.ch.codePointAt(0) - b.ch.codePointAt(0));
  $('#componentCount').textContent = items.length;
  const wrap = $('#componentLib');
  if (!items.length) {
    wrap.innerHTML = '<span class="hint" style="margin:0">还没有字形。先到「手写」写几个部首吧。</span>';
    return;
  }
  wrap.innerHTML = items.slice(0, 400).map((it) => {
    const pos = it.positions.includes('default') ? 'default' : it.positions[0];
    const label = it.positions.map((p) => POS_SHORT[p] || p).join('/');
    return `<button class="chip" data-char="${esc(it.ch)}" data-pos="${esc(pos)}" title="${it.count} 个变体 · ${esc(label)}">${esc(displayChar(it.ch))}<small>${esc(label)}</small></button>`;
  }).join('') + (items.length > 400 ? `<span class="hint" style="margin:0">…等 ${items.length} 个</span>` : '');
}

async function runSynthesis() {
  const scope = ($('#synthScope input:checked') || {}).value || 'charset';
  const allowSystem = $('#synthAllowSystem').checked;
  let body;
  if (scope === 'charset') {
    body = { charset: $('#synthCharset').value, allow_system: allowSystem };
  } else {
    const chars = Array.from(new Set(Array.from($('#synthCustom').value).filter((c) => !/\s/.test(c))));
    if (!chars.length) { toast('请输入要推广的字符', 'error'); return; }
    body = { chars, allow_system: allowSystem };
  }
  const btn = $('#synthRunBtn');
  await withBusy(btn, async () => {
    let res;
    try {
      res = await api(`${procChar()}/synthesize`, { method: 'POST', body });
    } catch (e) { toast('部件推广失败：' + e.message, 'error', 5000); return; }
    state.synth.last = res;
    renderSynthResult(res);
    await refreshProject({ tune: false });
    toast(`部件推广完成：成功 ${res.synthesized} 字${res.failed ? `，失败 ${res.failed}` : ''}`, res.synthesized ? 'success' : 'error', 4200);
  }, '正在推广…');
}

function renderSynthResult(res) {
  const card = $('#synthResultCard');
  const body = $('#synthResultBody');
  const ids = state.info?.ids || {};
  const parts = [];
  if (!ids.is_full) {
    parts.push(`<div class="ids-warning"><span>⚠</span><div>当前加载的是 <b>${ids.entries} 条样例 IDS 字表</b>，只能推广少数字。要覆盖 GB2312 / GBK，请运行仓库里的 <code>python scripts/download_ids.py</code>（完整表约 8.5 万行），然后重启服务。</div></div>`);
  }
  parts.push(`
    <div class="stat-grid">
      <div class="stat"><b>${res.requested}</b><span>请求字数</span></div>
      <div class="stat accent"><b>${res.synthesized}</b><span>成功生成</span></div>
      <div class="stat jade"><b>${res.hybrid}</b><span>混合合成</span></div>
      <div class="stat"><b>${res.skipped_hand}</b><span>保留手写</span></div>
      <div class="stat"><b>${res.failed}</b><span>未生成</span></div>
    </div>`);
  const missing = res.missing_components || [];
  if (missing.length) {
    parts.push(`<div class="result-section"><h4>缺少这些部件（按出现次数排序，点「去写」直接跳到手写页）</h4><div class="missing-row">${missing.map((m) =>
      `<span class="missing-item"><span class="m-char">${esc(m.char)}</span><em>${esc(POS_SHORT[m.position] || m.position)} ×${m.count}</em><button data-write-char="${esc(m.char)}" data-write-pos="${esc(m.position)}">去写</button></span>`
    ).join('')}</div></div>`);
  }
  const ex = res.examples || [];
  if (ex.length) {
    parts.push(`<div class="result-section"><h4>生成示例</h4><div class="examples">${ex.map((e) =>
      `<span class="example-chip">${esc(e.char)} <span class="src ${esc(e.source)}">${esc(SOURCE_LABEL[e.source] || e.source)}</span></span>`
    ).join('')}</div></div>`);
  }
  if (!res.synthesized && !missing.length) {
    parts.push('<p class="hint">没有字被生成：可能是这些字已被手写覆盖，或 IDS 表中没有它们的拆解。</p>');
  }
  body.innerHTML = parts.join('');
  card.classList.remove('hidden');
}

function onExplainClick(e) {
  const btn = e.target.closest('[data-write-char]');
  if (!btn) return;
  goWrite(btn.dataset.writeChar, btn.dataset.writePos || 'default');
}

async function explainChar(raw) {
  const ch = firstChar(raw);
  const el = $('#explainResult');
  if (!ch) { toast('请输入一个汉字', 'error', 1800); return; }
  $('#explainInput').value = ch;
  try {
    const info = await api(`${procChar()}/explain/${encPathChar(ch)}`);
    el.className = 'explain-result';
    if (!info.has_ids) {
      el.innerHTML = `
        <div class="explain-head">
          <div class="explain-char">${esc(ch)}</div>
          <div class="explain-info"><b>没有找到 IDS 拆解</b><span class="hint" style="margin:0">当前字表可能未覆盖这个字（或它是独体字）。可下载完整 IDS 表后再试。</span></div>
        </div>`;
      return;
    }
    const leaves = info.leaves || [];
    el.innerHTML = `
      <div class="explain-head">
        <div class="explain-char">${esc(ch)}</div>
        <div class="explain-info">
          <b title="${esc((info.raw && info.raw.join(' / ')) || '')}">${esc(info.raw && info.raw[0] ? prettyIDS(info.raw[0]) : 'IDS 拆解')} ${info.has_hand ? '<span class="src hand">已有手写字形</span>' : ''}</b>
          <span class="hint" style="margin:0">${leaves.filter((l) => l.available).length} / ${leaves.length} 个部件已就位</span>
        </div>
      </div>
      <div class="leaf-list">${leaves.map((l) => `
        <div class="leaf-row">
          <span class="leaf-char">${esc(l.char)}</span>
          <span class="leaf-pos">${esc(POS_SHORT[l.position] || l.position || '整体')}</span>
          ${l.available
            ? `<span class="leaf-status ok">可用 · 来自 ${esc(l.from_variant)}（${esc(POS_SHORT[l.from_position] || '通用')}）${l.borrowed && l.from_char && l.from_char !== l.char ? ` · 借自「${esc(l.from_char)}」` : ''}${l.auto_form ? ' · 自动变形适配位置' : ''}</span>`
            : `<span class="leaf-status miss">缺少这个位置的部件${l.equivalents && l.equivalents.length ? `（写 ${l.equivalents.map(esc).join(' / ')} 可自动借用）` : ''}</span><button class="btn text small" data-write-char="${esc(l.char)}" data-write-pos="${esc(l.position || 'default')}">去写它 →</button>`}
        </div>`).join('')}
      </div>`;
  } catch (err) {
    el.className = 'explain-result';
    el.innerHTML = `<p class="explain-error">拆解失败：${esc(err.message)}</p>`;
  }
}

/* ================================== AI =================================== */
function bindAiEvents() {
  $('#aiRunBtn').addEventListener('click', runAiCompletion);
  $('#aiScope').addEventListener('change', updateAiScopeUI);
  $('#aiCharset').addEventListener('change', updateAiCharsetHint);
  const th = $('#aiThreshold');
  if (th) {
    th.addEventListener('input', () => { const out = $('#aiThresholdVal'); if (out) out.textContent = Number(th.value).toFixed(2); });
    th.addEventListener('change', async () => {
      const val = Math.max(0.35, Math.min(0.65, Number(th.value) || 0.5));
      if (!state.project) return;
      try {
        await api(`${procChar()}`, { method: 'PATCH', body: { settings: { style_threshold: val } } });
        if (state.project && state.project.settings) state.project.settings.style_threshold = val;
        toast(`笔画精细度已保存为 ${val.toFixed(2)}`, 'success', 1600);
      } catch (e) { toast('保存笔画精细度失败：' + e.message, 'error'); }
    });
  }
}

function manualStyleRefEntries() {
  const out = [];
  let order = 0;
  for (const [ch, g] of Object.entries((state.project && state.project.glyphs) || {})) {
    const v = ((g && g.variants) || []).find((vv) => vv && !vv.auto && !['system', 'component', 'hybrid', 'style', 'fallback'].includes(vv.source));
    if (v) out.push({ ch, v, cjk: (ch.codePointAt(0) || 0) >= 0x2E80, order: order++ });
  }
  // Same preference as the offline collector: CJK manual glyphs first, insertion order otherwise.
  out.sort((a, b) => (a.cjk === b.cjk ? a.order - b.order : (a.cjk ? -1 : 1)));
  return out;
}

function renderAiRefs() {
  const host = $('#aiRefPanel');
  if (!host) return;
  const entries = manualStyleRefEntries();
  const used = entries.slice(0, 4);
  const slots = [];
  for (let i = 0; i < 4; i++) {
    const e = used[i];
    if (e) slots.push(`<div class="ref-slot filled" title="手写参考：${esc(e.ch)}"><canvas width="120" height="120" data-ref-i="${i}"></canvas><span>${esc(e.ch)}</span><small>参考 ${i + 1}</small></div>`);
    else slots.push('<div class="ref-slot empty">+ 再写一个字</div>');
  }
  const note = used.length
    ? `神经网络会使用前 ${used.length} 个手写参考${entries.length > 4 ? '（更早的手写优先，超过 4 个的字不会送入网络）' : ''}${used.length < 4 ? '；不足 4 个会自动重复使用' : ''}。`
    : '还没有手写参考：先到「手写捕捉」写 1–4 个不同结构的字，AI 补全就会更像你的笔迹。';
  host.innerHTML = slots.join('') + `<p class="ref-panel-caption">${note}</p>`;
  used.forEach((e, i) => {
    const cv = host.querySelector(`canvas[data-ref-i="${i}"]`);
    if (cv) paintVariantThumb(cv, e.v);
  });
}

function updateAiScopeUI() {
  const isCharset = $('#aiScope').value === 'charset';
  $('#aiCharsetWrap').style.display = isCharset ? '' : 'none';
  $('#aiCustomWrap').style.display = isCharset ? 'none' : '';
}

async function loadStyleAnalysis() {
  const box = $('#aiStyleBox');
  if (!box || !state.project) return;
  const th = $('#aiThreshold'), thOut = $('#aiThresholdVal');
  if (th) {
    const val = Math.max(0.4, Math.min(0.6, Number((state.project.settings || {}).style_threshold ?? 0.5) || 0.5));
    th.value = val.toFixed(2);
    if (thOut) thOut.textContent = Number(th.value).toFixed(2);
  }
  renderAiRefs();
  try {
    const a = await api(`${procChar()}/style/analyze`);
    if (!state.project) return;
    const p = a.params || {};
    const neural = a.neural || {};
    const refs = Number(a.style_refs || 0);
    if (!a.ready && !refs) {
      box.className = 'status-box warn';
      box.innerHTML = `<b>${esc(tr('尚未有手写风格参考'))}</b><br>${esc(tr('已检测到 {0} 个手写字形。手写至少 1 个字即可作为神经网络风格参考（建议 4 个不同结构的汉字）；没有参考时仍可用参数化风格兜底。', [a.sample_count || 0]))}`;
      return;
    }
    box.className = 'status-box ok';
    const refLine = refs
      ? tr('神经网络风格参考：{0} 个手写字{1}', [refs, refs < 4 ? tr('（不足 4 个会自动重复使用）') : ''])
      : tr('神经网络暂未就绪，将使用参数化风格兜底');
    box.innerHTML = `<b>${esc(neural.engine || '神经网络风格迁移')}</b><br>${refLine}<br>参数兜底：倾斜 ${Number(p.slant || 0).toFixed(2)} · 笔宽 ${(Number(p.thickness || 0) * 100).toFixed(1)}% 字高 · 宽高比 ${Number(p.aspect || 1).toFixed(2)} · 质感 ${Math.round(Number(p.roughness || 0) * 100)}% / 抖动 ${Math.round(Number(p.jitter || 0) * 100)}%`;
  } catch (e) {
    box.className = 'status-box warn';
    box.textContent = '读取本地风格参数失败：' + e.message;
  }
}

function renderAiStatus() {
  const ai = (state.info && state.info.ai) || {};
  const box = $('#aiStatusBox');
  const pill = $('#aiStatusPill');
  if (!box) return;
  if (ai.local_available || ai.external_enabled) {
    box.className = 'status-box ok';
    const ext = ai.external_enabled ? `<br>外部模型端点：${esc(ai.base_url || '')}${ai.model ? ` · ${esc(ai.model)}` : ''}` : '';
    box.innerHTML = `<b>神经网络风格迁移引擎已就绪（离线、无需密钥）</b>${ext}<br>补全结果保存为 <span class="src style">神经迁移</span> 自动字形，不会覆盖手写字形。`;
    pill.textContent = ai.external_enabled ? '本地+外部' : '神经网络就绪';
  } else {
    box.className = 'status-box warn';
    box.innerHTML = `<b>AI 引擎不可用</b><br>${esc(ai.hint || '未找到可用的系统基础字体；请设置 INKFONT_FALLBACK_FONT。')}`;
    pill.textContent = '不可用';
  }
  loadStyleAnalysis();
}

async function runAiCompletion() {
  const scope = $('#aiScope').value;
  const body = { use_ids: $('#aiUseIds').checked };
  if (scope === 'charset') {
    body.charset = $('#aiCharset').value || 'gb2312';
    body.skip_existing = true;
  } else {
    const chars = Array.from(new Set(Array.from($('#aiChars').value).filter((c) => !/\s/.test(c))));
    if (!chars.length) { toast('请输入要补全的字符', 'error'); return; }
    body.chars = chars;
  }
  const btn = $('#aiRunBtn');
  const out = $('#aiResult');
  out.className = 'result-line';
  out.textContent = '';
  await withBusy(btn, async () => {
    let res;
    try {
      res = await api(`${procChar()}/ai/complete`, { method: 'POST', body });
    } catch (e) {
      out.className = 'result-line error'; out.textContent = '调用失败：' + e.message; return;
    }
    if (!res.ok) {
      out.className = 'result-line error';
      out.textContent = res.error || 'AI 补全未成功';
      return;
    }
    out.className = 'result-line ok';
    const okList = res.completed || [];
    const failList = res.failed || [];
    const preview = okList.length <= 40 ? okList.join(' ') : okList.slice(0, 40).join(' ') + ' …';
    const parts = [];
    parts.push(`已补全 ${okList.length} 个字${okList.length ? '：' + preview : ''}`);
    parts.push(`部件合成 ${res.component_count || 0} · 神经网络迁移 ${res.neural_style_count != null ? res.neural_style_count : (res.local_style_count || 0)}${res.heuristic_style_count ? ` · 参数兜底 ${res.heuristic_style_count}` : ''}`);
    if (res.skipped_hand) parts.push(`跳过已手写 ${res.skipped_hand}`);
    if (res.skipped_auto) parts.push(`跳过已有自动字形 ${res.skipped_auto}`);
    if (res.truncated) parts.push(`还有 ${res.truncated} 个未处理，请再点一次继续`);
    if (res.warning) parts.push(res.warning);
    if (failList.length) parts.push(`${failList.length} 个失败：${failList.slice(0, 12).map((f) => `${f.char}(${f.reason})`).join('、')}${failList.length > 12 ? '…' : ''}`);
    out.textContent = parts.join('；');
    if (okList.length) {
      toast(`AI 补全了 ${okList.length} 个字形`, 'success');
      await refreshProject({ tune: false });
      await loadStyleAnalysis();
    }
  }, 'AI 补全中…');
}

/* ================================= TUNE ================================== */
function bindTuneEvents() {
  $('#tuneSearch').addEventListener('input', (e) => { state.tune.search = e.target.value; state.tune.vid = null; renderTune(); });
  $('#tuneFilters').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-f]'); if (!b) return;
    state.tune.filter = b.dataset.f; state.tune.vid = null;
    $$('#tuneFilters button').forEach((x) => x.classList.toggle('active', x === b));
    renderTune();
  });
  $('#tuneCharList').addEventListener('click', (e) => {
    const cell = e.target.closest('.char-cell[data-char]'); if (!cell) return;
    state.tune.char = cell.dataset.char; state.tune.vid = null;
    renderTune();
  });
  $('#tuneVariants').addEventListener('click', (e) => {
    const tab = e.target.closest('.vtab[data-vid]'); if (!tab) return;
    state.tune.vid = tab.dataset.vid;
    renderTuneEditor();
  });
  const sliderIds = [['tuneSx', 'sx', 2], ['tuneSy', 'sy', 2], ['tuneDx', 'dx', 2], ['tuneDy', 'dy', 2], ['tuneRot', 'rot', 0]];
  sliderIds.forEach(([id]) => {
    $('#' + id).addEventListener('input', () => {
      state.tune.transform = readTuneSliders();
      updateTuneOutputs(state.tune.transform);
      drawTuneCanvas();
    });
  });
  $('#tunePosition').addEventListener('change', () => { /* included in save */ });
  $('#tuneResetBtn').addEventListener('click', () => {
    state.tune.transform = identityTransform();
    setTuneSliders(state.tune.transform);
    drawTuneCanvas();
  });
  const centerBtn = $('#tuneCenterBtn'); if (centerBtn) centerBtn.addEventListener('click', centerTuneGlyph);
  const fitBtn = $('#tuneFitBtn'); if (fitBtn) fitBtn.addEventListener('click', fitTuneGlyph);
  const tuneCanvas = $('#tuneCanvas');
  if (tuneCanvas) tuneCanvas.addEventListener('keydown', (e) => {
    const key = e.key;
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key)) return;
    if (!currentTuneVariant()) return;
    e.preventDefault();
    const step = e.shiftKey ? 0.01 : 0.005;
    const tr = readTuneSliders();
    if (key === 'ArrowLeft') tr.dx -= step;
    else if (key === 'ArrowRight') tr.dx += step;
    else if (key === 'ArrowUp') tr.dy += step;
    else if (key === 'ArrowDown') tr.dy -= step;
    tr.dx = Math.max(-0.3, Math.min(0.3, Number(tr.dx.toFixed(3))));
    tr.dy = Math.max(-0.3, Math.min(0.3, Number(tr.dy.toFixed(3))));
    applyTuneTransform(tr);
  });
  $('#tuneSaveBtn').addEventListener('click', saveTune);
  $('#tuneDeleteBtn').addEventListener('click', deleteTuneVariant);
  $('#tuneStrokesPanel').addEventListener('change', async (e) => {
    const sel = e.target.closest('#tuneBrush'); if (!sel) return;
    const ch = state.tune.char, vid = state.tune.vid;
    if (!ch || !vid) return;
    try {
      await api(`${procChar()}/glyphs/${encPathChar(ch)}/variants/${vid}`, { method: 'PUT', body: { brush: sel.value } });
      await refreshProject();
      toast('已更新笔锋类型并重新生成轮廓', 'success', 1800);
    } catch (err) { toast('切换笔锋失败：' + err.message, 'error'); }
  });
  $('#tuneStrokesPanel').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-reverse]'); if (!btn) return;
    const ch = state.tune.char, vid = state.tune.vid;
    if (!ch || !vid) return;
    const stroke = Number(btn.dataset.reverse);
    try {
      await api(`${procChar()}/glyphs/${encPathChar(ch)}/variants/${vid}/reverse`, { method: 'POST', body: { stroke } });
      await refreshProject();
      renderCurrentVariants();
      toast('已反转该笔方向', 'success', 1600);
    } catch (err) { toast('反转失败：' + err.message, 'error'); }
  });
}

function readTuneSliders() {
  return {
    sx: parseFloat($('#tuneSx').value), sy: parseFloat($('#tuneSy').value),
    dx: parseFloat($('#tuneDx').value), dy: parseFloat($('#tuneDy').value),
    rot: parseFloat($('#tuneRot').value),
  };
}
function updateTuneOutputs(tr) {
  $('#tuneSxVal').textContent = Number(tr.sx).toFixed(2);
  $('#tuneSyVal').textContent = Number(tr.sy).toFixed(2);
  $('#tuneDxVal').textContent = Number(tr.dx).toFixed(2);
  $('#tuneDyVal').textContent = Number(tr.dy).toFixed(2);
  $('#tuneRotVal').textContent = `${Number(tr.rot).toFixed(0)}°`;
}
function setTuneSliders(tr) {
  $('#tuneSx').value = tr.sx; $('#tuneSy').value = tr.sy;
  $('#tuneDx').value = tr.dx; $('#tuneDy').value = tr.dy; $('#tuneRot').value = tr.rot;
  updateTuneOutputs(tr);
}
function tuneLiveBounds(tr) {
  const v = currentTuneVariant();
  if (!v) return null;
  const cs = variantContoursJS(v, tr);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, n = 0;
  for (const c of cs) {
    if (!c || !c.length) continue;
    for (const pt of c) {
      if (!Array.isArray(pt) || pt.length < 2) continue;
      x0 = Math.min(x0, pt[0]); x1 = Math.max(x1, pt[0]);
      y0 = Math.min(y0, pt[1]); y1 = Math.max(y1, pt[1]); n++;
    }
  }
  if (!n || !isFinite(x0)) return null;
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
}
function applyTuneTransform(tr) {
  const out = {
    sx: Math.max(0.5, Math.min(1.8, Number(tr.sx) || 1)),
    sy: Math.max(0.5, Math.min(1.8, Number(tr.sy) || 1)),
    dx: Math.max(-0.3, Math.min(0.3, Number(tr.dx) || 0)),
    dy: Math.max(-0.3, Math.min(0.3, Number(tr.dy) || 0)),
    rot: Math.max(-30, Math.min(30, Number(tr.rot) || 0)),
  };
  state.tune.transform = out;
  setTuneSliders(out);
  drawTuneCanvas();
  return out;
}
function centerTuneGlyph() {
  if (!currentTuneVariant()) { toast('先选择一个字形', ''); return; }
  const tr = readTuneSliders();
  const b = tuneLiveBounds(tr);
  if (!b) { toast('这个字形没有可调整的轮廓', ''); return; }
  tr.dx = Number((tr.dx + (0.5 - b.cx)).toFixed(3));
  tr.dy = Number((tr.dy + (0.5 - b.cy)).toFixed(3));
  const before = { dx: tr.dx, dy: tr.dy };
  const out = applyTuneTransform(tr);
  if (Math.abs(out.dx - before.dx) > 1e-6 || Math.abs(out.dy - before.dy) > 1e-6) toast('已尽量居中（位移已达 ±0.30 上限）', '', 1800);
  else toast('已居中到字格中心', 'success', 1400);
}
function fitTuneGlyph() {
  if (!currentTuneVariant()) { toast('先选择一个字形', ''); return; }
  const tr = readTuneSliders();
  const b = tuneLiveBounds(tr);
  if (!b || b.w < 0.005 || b.h < 0.005) { toast('这个字形没有可调整的轮廓', ''); return; }
  const target = 0.84;
  const f = Math.min(target / b.w, target / b.h);
  tr.sx = Math.max(0.5, Math.min(1.8, Number((tr.sx * f).toFixed(2))));
  tr.sy = Math.max(0.5, Math.min(1.8, Number((tr.sy * f).toFixed(2))));
  const b2 = tuneLiveBounds(tr);
  if (b2) {
    tr.dx = Number((tr.dx + (0.5 - b2.cx)).toFixed(3));
    tr.dy = Number((tr.dy + (0.5 - b2.cy)).toFixed(3));
  }
  applyTuneTransform(tr);
  toast('已等比适配到安全区并居中', 'success', 1600);
}

function allGlyphEntries() {
  return Object.entries(state.project?.glyphs || {})
    .map(([ch, g]) => ({ ch, variants: g.variants || [] }))
    .sort((a, b) => a.ch.codePointAt(0) - b.ch.codePointAt(0));
}

function filteredGlyphEntries() {
  const q = state.tune.search.trim();
  return allGlyphEntries().filter(({ ch, variants }) => {
    if (q && !Array.from(ch).some((c) => q.includes(c))) return false;
    const manual = variants.some((v) => !v.auto && v.source !== 'system');
    if (state.tune.filter === 'manual') return manual;
    if (state.tune.filter === 'auto') return !manual;
    return true;
  });
}

function renderTune() {
  const list = filteredGlyphEntries();
  $('#tuneGlyphCount').textContent = list.length;
  const grid = $('#tuneCharList');
  if (!list.length) {
    grid.className = 'char-grid empty-state';
    grid.textContent = allGlyphEntries().length ? '没有符合筛选条件的字形。' : '项目里还没有字形。先去「手写」页写几个字吧。';
    state.tune.char = null; state.tune.vid = null;
    renderTuneEditor();
    return;
  }
  grid.className = 'char-grid';
  grid.innerHTML = list.map(({ ch, variants }) => {
    const manual = variants.some((v) => !v.auto && v.source !== 'system');
    return `<button class="char-cell${ch === state.tune.char ? ' active' : ''}" data-char="${esc(ch)}" title="${variants.length} 个变体">
      ${esc(displayChar(ch))}
      <i class="cd dot ${manual ? 'hand' : 'auto'}"></i>
      <small>×${variants.length}</small>
    </button>`;
  }).join('');
  if (!list.some((e) => e.ch === state.tune.char)) {
    state.tune.char = list[0].ch; state.tune.vid = null;
    // refresh active highlight
    $$('.char-cell', grid).forEach((c) => c.classList.toggle('active', c.dataset.char === state.tune.char));
  }
  renderTuneEditor();
}

function currentTuneVariant() {
  const ch = state.tune.char;
  if (!ch) return null;
  const variants = glyphVariants(ch);
  let v = variants.find((x) => x.id === state.tune.vid);
  if (!v) { v = variants.find((x) => !x.auto) || variants[0] || null; state.tune.vid = v ? v.id : null; }
  return v || null;
}

function renderTuneEditor() {
  const ch = state.tune.char;
  const variants = ch ? glyphVariants(ch) : [];
  const title = $('#tuneCharTitle');
  const tabs = $('#tuneVariants');
  const badge = $('#tuneVariantBadge');
  const strokePanel = $('#tuneStrokesPanel');

  if (!ch || !variants.length) {
    title.textContent = '–'; badge.textContent = '—'; tabs.innerHTML = '';
    strokePanel.classList.add('hidden'); strokePanel.innerHTML = '';
    $('#tuneSaveBtn').disabled = true; $('#tuneDeleteBtn').disabled = true;
    drawTuneCanvas();
    return;
  }
  const v = currentTuneVariant();
  if (!v) {
    title.textContent = ch; tabs.innerHTML = ''; badge.textContent = '—';
    $('#tuneSaveBtn').disabled = true; $('#tuneDeleteBtn').disabled = true;
    drawTuneCanvas(); return;
  }
  title.textContent = displayChar(ch);
  badge.textContent = `${v.id} · ${SOURCE_LABEL[v.source] || v.source}${v.auto ? ' · 自动' : ''}`;
  tabs.innerHTML = variants.map((x) => `
    <button class="vtab${x.id === v.id ? ' active' : ''}" data-vid="${esc(x.id)}">
      ${esc(x.id)} <span class="src ${esc(x.source)}">${esc(SOURCE_LABEL[x.source] || x.source)}${x.auto ? '·自动' : ''}</span>
      <span>${esc(POS_SHORT[x.position] || x.position || '通用')}</span>
    </button>`).join('');
  const tr = Object.assign(identityTransform(), v.transform || {});
  state.tune.transform = tr;
  setTuneSliders(tr);
  $('#tunePosition').value = v.position || 'default';
  $('#tuneNote').value = v.note || '';
  $('#tuneSaveBtn').disabled = false; $('#tuneDeleteBtn').disabled = false;
  renderStrokePanel(v);
  drawTuneCanvas();
  // ensure active char cell is highlighted
  $$('#tuneCharList .char-cell').forEach((c) => c.classList.toggle('active', c.dataset.char === ch));
}

function strokeArrow(stroke) {
  const pts = stroke.points || [];
  if (pts.length < 2) return '·';
  const a = pts[0], b = pts[pts.length - 1];
  const dx = b[0] - a[0], dyScreen = -(b[1] - a[1]);
  if (Math.hypot(dx, dyScreen) < 1e-4) return '·';
  const ang = Math.atan2(dyScreen, dx);
  const idx = ((Math.round(ang / (Math.PI / 4)) % 8) + 8) % 8;
  return ['→', '↗', '↑', '↖', '←', '↙', '↓', '↘'][idx];
}

function renderStrokePanel(v) {
  const panel = $('#tuneStrokesPanel');
  panel.classList.remove('hidden');
  if (!v.strokes || !v.strokes.length) {
    panel.innerHTML = `<h4>笔画方向</h4><p class="hint" style="margin:0">此字形来自轮廓描摹（照片 / AI / 部件合成），没有笔画序列。若想保留落笔方向与笔顺，请在「手写」页重新书写。</p>`;
    return;
  }
  const brush = v.brush || 'pen';
  panel.innerHTML = `<h4>笔画方向（按落笔顺序，共 ${v.strokes.length} 笔）</h4>
    <div class="add-row" style="margin-bottom:8px">
      <label for="tuneBrush" class="hint" style="margin:0;white-space:nowrap">笔锋类型</label>
      <select id="tuneBrush">
        <option value="pen"${brush === 'pen' ? ' selected' : ''}>硬笔（起笔顿 · 收笔收）</option>
        <option value="brush"${brush === 'brush' ? ' selected' : ''}>毛笔（起笔重 · 收笔出锋）</option>
        <option value="marker"${brush === 'marker' ? ' selected' : ''}>马克笔（等宽）</option>
      </select>
    </div>
    <p class="hint" style="margin:0">箭头表示每一笔的起笔 → 收笔方向；反向后会改变该笔的采样顺序与起收笔形态，重新生成轮廓。</p>
    <div class="stroke-list">${v.strokes.map((s, i) => `
      <span class="stroke-pill">第${i + 1}笔 <span class="sd">${strokeArrow(s)}</span><button data-reverse="${i}" title="反转这一笔的方向">反向</button></span>`).join('')}
    </div>`;
}

function drawTuneCanvas() {
  const c = $('#tuneCanvas');
  const S = 800;
  if (c.width !== S) c.width = S;
  if (c.height !== S) c.height = S;
  const ctx = c.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  drawPaperGrid(ctx, S, state.write.grid || 'mi');
  const hintEl = $('#tuneBBoxHint');
  const ch = state.tune.char;
  if (!ch || !state.project) {
    ctx.fillStyle = '#a69b8b';
    ctx.font = '26px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('选择左侧的字形开始微调', S / 2, S / 2);
    if (hintEl) hintEl.textContent = '选中字形后可查看实时包围盒；在画布上按方向键可每次移动 0.005（Shift 为 0.01）。';
    return;
  }
  const v = currentTuneVariant();
  if (!v) {
    ctx.fillStyle = '#a69b8b';
    ctx.font = '26px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('这个字还没有字形', S / 2, S / 2);
    if (hintEl) hintEl.textContent = '这个字还没有字形。';
    return;
  }
  const stored = variantContoursJS(v, undefined);
  const live = variantContoursJS(v, state.tune.transform);
  fillContours(ctx, stored, 0, 0, S, 'rgba(196,69,44,.16)');
  fillContours(ctx, live, 0, 0, S, '#1c1a17');
  const b = tuneLiveBounds(state.tune.transform);
  if (b && hintEl) {
    const f = (n) => Number(n).toFixed(2);
    hintEl.textContent = `当前字形：宽 ${f(b.w)} · 高 ${f(b.h)} · 中心 (${f(b.cx)}, ${f(b.cy)}) · 范围 x ${f(b.x0)}–${f(b.x1)} / y ${f(b.y0)}–${f(b.y1)}。方向键微调位置（Shift ×2），橙色为保存位置。`;
  }
  if (b) {
    const pad = S * 0.035;
    const span = S - 2 * pad;
    const bx0 = pad + b.x0 * span, bx1 = pad + b.x1 * span;
    const by0 = S - pad - b.y1 * span, by1 = S - pad - b.y0 * span;
    ctx.save();
    ctx.strokeStyle = 'rgba(45,106,93,.55)';
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 6]);
    ctx.strokeRect(bx0, by0, Math.max(1, bx1 - bx0), Math.max(1, by1 - by0));
    ctx.setLineDash([]);
    // center crosshair
    const cx = pad + b.cx * span, cy = S - pad - b.cy * span;
    ctx.strokeStyle = 'rgba(45,106,93,.5)'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(cx - 7, cy); ctx.lineTo(cx + 7, cy); ctx.moveTo(cx, cy - 7); ctx.lineTo(cx, cy + 7); ctx.stroke();
    ctx.restore();
  }
}

async function saveTune() {
  const ch = state.tune.char, v = currentTuneVariant();
  if (!ch || !v) return;
  const btn = $('#tuneSaveBtn');
  await withBusy(btn, async () => {
    const tr = readTuneSliders();
    const body = {
      transform: tr,
      position: $('#tunePosition').value || 'default',
      note: $('#tuneNote').value.slice(0, 60),
    };
    try {
      await api(`${procChar()}/glyphs/${encPathChar(ch)}/variants/${v.id}`, { method: 'PUT', body });
    } catch (e) { toast('保存失败：' + e.message, 'error'); return; }
    state.tune.transform = tr;
    await refreshProject();
    renderCurrentVariants();
    toast(`已保存「${displayChar(ch)}」${v.id} 的微调`, 'success');
  }, '保存中…');
}

async function deleteTuneVariant() {
  const ch = state.tune.char, v = currentTuneVariant();
  if (!ch || !v) return;
  if (!window.confirm(`确定删除「${displayChar(ch)}」的 ${v.id} 字形吗？此操作不可撤销。`)) return;
  const btn = $('#tuneDeleteBtn');
  await withBusy(btn, async () => {
    try {
      await api(`${procChar()}/glyphs/${encPathChar(ch)}/variants/${v.id}`, { method: 'DELETE' });
    } catch (e) { toast('删除失败：' + e.message, 'error'); return; }
    state.tune.vid = null;
    await refreshProject();
    renderCurrentVariants();
    toast(`已删除「${displayChar(ch)}」${v.id}`, 'success');
  }, '删除中…');
  renderTuneEditor();
}

function openTune(ch, vid) {
  if (!ch) return;
  state.tune.char = ch;
  state.tune.vid = vid || null;
  state.tune.search = '';
  state.tune.filter = 'all';
  $('#tuneSearch').value = '';
  $$('#tuneFilters button').forEach((b) => b.classList.toggle('active', b.dataset.f === 'all'));
  setTab('tune');
  renderTune();
}

/* ================================ EXPORT ================================= */
function bindExportEvents() {
  $('#exportCharset').addEventListener('change', () => { updateExportCharsetUI(); scheduleCoverageRefresh(20); });
  $('#exportVariants').addEventListener('input', (e) => { $('#exportVariantsVal').textContent = e.target.value; });
  const expAiBtn = $('#exportReadinessAiBtn');
  if (expAiBtn) expAiBtn.addEventListener('click', () => {
    const id = $('#exportCharset').value;
    if (id === 'custom') return;
    const scope = $('#aiScope'), cs = $('#aiCharset');
    if (scope) scope.value = 'charset';
    if (cs && Array.from(cs.options).some((o) => o.value === id)) cs.value = id;
    updateAiScopeUI();
    updateAiCharsetHint();
    setTab('ai');
    const run = $('#aiRunBtn'); if (run) run.scrollIntoView({ block: 'center', behavior: 'smooth' });
  });
  $('#buildBtn').addEventListener('click', buildFont);
  $('#exportPreviewText').addEventListener('input', (e) => {
    $('#exportPreview').textContent = e.target.value || ' ';
  });
  $('#exportCharset').addEventListener('change', () => {
    if ($('#exportCharset').value === 'custom') $('#exportCustom').focus();
  });
  $('#exportFallback').addEventListener('change', updateExportCharsetUI);
}

function initExportForm() {
  const s = state.project?.settings || {};
  $('#exportFamily').value = s.family || 'InkFont';
  $('#exportStyle').value = s.style || 'Regular';
  const vmax = clamp(Number(s.variants_per_char) || 3, 1, 6);
  $('#exportVariants').value = vmax;
  $('#exportVariantsVal').textContent = vmax;
  $('#exportFallback').checked = s.fallback_enabled !== false;
  $('#exportStyleFill').checked = s.style_fill_enabled !== false;
  const sel = $('#exportCharset');
  if (sel && sel.options.length) sel.value = 'gb2312';
  $('#exportCustom').value = '';
  updateExportCharsetUI();
  $('#exportResult').className = 'empty-state';
  $('#exportResult').textContent = '还没有生成字体。设置好参数后点击「生成字体」。';
  $('#exportPreviewWrap').classList.add('hidden');
  $('#fontMetaPill').textContent = '等待生成';
  $('#exportPreviewText').value = '我的字体 InkFont 2026 手写字';
  $('#exportPreview').textContent = '我的字体 InkFont 2026 手写字';
  $('#exportPreview').style.fontFamily = '';
  if (state.export.font) { try { document.fonts.delete(state.export.font); } catch (e) {} state.export.font = null; }
  state.export.result = null;
}

async function buildFont() {
  if (!state.project) return;
  const family = $('#exportFamily').value.trim();
  const style = $('#exportStyle').value.trim() || 'Regular';
  if (!family) { toast('请填写字体家族名', 'error'); return; }
  const charset = $('#exportCharset').value;
  const custom = $('#exportCustom').value;
  if (charset === 'custom' && !Array.from(custom).some((c) => !/\s/.test(c))) {
    toast('自定义字符集不能为空', 'error'); return;
  }
  const includeFallback = $('#exportFallback').checked;
  const includeStyleFill = $('#exportStyleFill').checked;
  const variantsMax = Number($('#exportVariants').value) || 3;
  const btn = $('#buildBtn');
  await withBusy(btn, async () => {
    try {
      await api(procChar(), {
        method: 'PATCH',
        body: { settings: { family, style, fallback_enabled: includeFallback, style_fill_enabled: includeStyleFill, variants_per_char: variantsMax } },
      });
    } catch (e) { /* settings persistence is best-effort */ }
    const body = {
      charset,
      custom_chars: charset === 'custom' ? custom : undefined,
      family, style,
      include_fallback: includeFallback,
      allow_hybrid: includeFallback,
      style_fill: includeFallback && includeStyleFill,
      variants_max: variantsMax,
    };
    let res;
    try {
      res = await api(`${procChar()}/build`, { method: 'POST', body });
    } catch (e) {
      toast('生成字体失败：' + e.message, 'error', 6000);
      $('#exportResult').className = 'empty-state';
      $('#exportResult').textContent = '生成失败：' + e.message;
      return;
    }
    state.export.result = res;
    renderExportResult(res);
    await refreshProject({ tune: false });
    if (res.total > 0) toast(`字体已生成：${res.total} 字 · ${res.variant_glyphs} 个字形`, 'success', 3600);
    else toast('字体里没有任何字形：请先手写或打开系统回退', 'error', 5000);
  }, '生成中…');
}

function renderExportResult(res) {
  const el = $('#exportResult');
  el.className = '';
  const src = res.by_source || {};
  const reasons = res.missing_reasons || {};
  const reasonText = Object.entries(reasons).map(([k, v]) => `${esc(k)} ×${v}`).join('；');
  const missingPreview = (res.missing_preview || []).map((c) => esc(displayChar(c))).join(' ');
  const srcText = `手写 ${src.hand || 0} · 照片 ${src.photo || 0} · 外部 AI ${src.ai || 0} · 部件合成 ${src.component || 0} · 混合 ${src.hybrid || 0} · 神经网络风格迁移 ${src.style || 0} · 系统回退 ${src.fallback || 0}`;
  el.innerHTML = `
    <div class="stat-grid four">
      <div class="stat accent"><b>${res.total}</b><span>打包字数</span></div>
      <div class="stat jade"><b>${res.variant_glyphs}</b><span>字形总数</span></div>
      <div class="stat"><b>${res.chars_with_variants}</b><span>多字形字</span></div>
      <div class="stat"><b>${res.missing_count}</b><span>缺少字数</span></div>
    </div>
    <div class="feature-tags">
      <span class="feature-tag${res.features && res.features.rand ? '' : ' off'}">${res.features && res.features.rand ? '✓' : '–'} rand 随机候选</span>
      <span class="feature-tag${res.features && res.features.calt ? '' : ' off'}">${res.features && res.features.calt ? '✓' : '–'} calt 相邻轮换</span>
    </div>
    <p class="hint" style="margin:0 0 11px">${srcText}</p>
    ${res.missing_count ? `<p class="missing-preview"><b>缺少 ${res.missing_count} 个字形</b>：${missingPreview}${res.missing_count > (res.missing_preview || []).length ? ' …' : ''}${reasonText ? `<br>原因：${reasonText}` : ''}</p>` : '<p class="hint" style="margin:0 0 10px">字表里的每个字都已成功打包。</p>'}
    <div class="download-row" style="margin-top:12px">
      <a class="btn primary" href="${esc(cacheBustUrl(apiUrl(res.url)))}" download="${esc(res.file)}">↓ 下载 TTF（${(res.size / 1024).toFixed(1)} KB）</a>
      ${res.woff_url ? `<a class="btn ghost" href="${esc(cacheBustUrl(apiUrl(res.woff_url)))}" download="${esc(res.woff)}">↓ 下载 WOFF</a>` : ''}
    </div>`;
  $('#fontMetaPill').textContent = `${res.total} 字 · ${(res.size / 1024).toFixed(1)} KB`;
  $('#exportPreviewWrap').classList.remove('hidden');
  if (!$('#exportPreviewText').value.trim()) {
    $('#exportPreviewText').value = '我的字体 InkFont 2026 手写字';
  }
  $('#exportPreview').textContent = $('#exportPreviewText').value;
  applyFontPreview(res);
}

async function applyFontPreview(res) {
  const el = $('#exportPreview');
  if (state.export.font) { try { document.fonts.delete(state.export.font); } catch (e) {} state.export.font = null; }
  const fam = 'InkFontPreview_' + Math.random().toString(36).slice(2, 8);
  const urls = [];
  if (res.woff_url) urls.push(new URL(cacheBustUrl(apiUrl(res.woff_url)), location.href).href);
  urls.push(new URL(cacheBustUrl(apiUrl(res.url)), location.href).href);
  for (const src of urls) {
    try {
      const ff = new FontFace(fam, `url("${src}")`);
      await ff.load();
      document.fonts.add(ff);
      state.export.font = ff;
      el.style.fontFamily = `"${fam}", var(--font-serif)`;
      return;
    } catch (e) { /* try next format */ }
  }
  el.style.fontFamily = '';
  toast('浏览器无法加载字体预览，可下载后安装查看', '', 3600);
}

/* ============================== NAVIGATION =============================== */
function setTab(tab, silent = false) {
  state.tab = tab;
  $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${tab}`));
  const meta = TAB_META[tab];
  if (meta) {
    const st = $('#topbarStep'), tt = $('#topbarTitle');
    if (st) st.textContent = `STEP ${meta[0]} / 06`;
    if (tt) tt.textContent = tr(meta[1]);
  }
  const msb = $('#mobileSaveBtn'); if (msb) msb.classList.toggle('on', tab === 'write');
  const qe = $('#quickExportBtn'); if (qe) qe.classList.toggle('hidden', tab === 'export');
  if (!silent && window.scrollY > 0) window.scrollTo({ top: 0, behavior: 'smooth' });
  if (tab === 'write') {
    requestAnimationFrame(() => { resizeWriteCanvas(); drawWriteCanvas(); });
  } else if (tab === 'photo') {
    requestAnimationFrame(() => drawPhotoStage());
  } else if (tab === 'tune') {
    requestAnimationFrame(() => { renderTune(); drawTuneCanvas(); });
  } else if (tab === 'radical') {
    renderComponentLib();
  } else if (tab === 'ai') {
    renderAiStatus();
  } else if (tab === 'export') {
    renderExportReadiness();
    scheduleCoverageRefresh(30);
  }
}

/* ================================ MODAL ================================== */
function openNewProjectModal() {
  const host = $('#modalHost');
  host.classList.remove('hidden');
  const inp = $('#newProjectName');
  inp.value = '';
  setTimeout(() => inp.focus(), 40);
}
function closeModal() { $('#modalHost').classList.add('hidden'); }
async function createProjectFromModal() {
  const name = $('#newProjectName').value.trim() || `我的手写字体 ${state.projects.length + 1}`;
  const btn = $('#modalOk');
  await withBusy(btn, async () => {
    try {
      const p = await api('/api/projects', { method: 'POST', body: { name } });
      closeModal();
      await loadProjectsAndOpen(p.id);
      toast(`已创建项目「${name}」`, 'success');
    } catch (e) { toast('创建失败：' + e.message, 'error'); }
  }, '创建中…');
}

/* ---------------------------------- go ----------------------------------- */
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();

/* Bridge for optional studio tools (project backup, specimen sheet, missing-list export). */
window.InkStudioBridge = {
  getState: () => state,
  getProject: () => state.project,
  setProject: (p) => { state.project = p; },
  api, toast, tr, esc, pref, setPref, setTab,
  refreshProjects: (pid) => loadProjectsAndOpen(pid || (state.project && state.project.id)),
  openProject: async (pid) => { await openProject(pid); },
  drawWriteCanvas: () => { try { drawWriteCanvas(); } catch (e) {} },
  renderWriteAll: () => { try { renderWriteAll(); } catch (e) {} },
  addToQueue: (text, setCurrent) => addToQueue(text, setCurrent),
  setWriteChar: (ch) => setWriteChar(ch),
  hasManual: (ch) => hasManual(ch),
  fillProjectSelect: () => { try { fillProjectSelect(); } catch (e) {} },
  maxQueue: MAX_QUEUE,
  glyphVariants: (ch) => glyphVariants(ch),
};
