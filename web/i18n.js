/* InkFont Studio — offline UI localization engine
 * Built-in languages live in i18n-data.js. Custom languages are authored in
 * the UI as a {source -> translation} map and stored in localStorage.
 */
(function (root) {
  'use strict';
  const DATA = root.InkI18nData || { sources: [], langs: {} };
  const STORAGE_KEY = 'inkfont.lang';
  const CUSTOM_KEY = 'inkfont.customLangs';
  const BUILTINS = [
    { code: 'zh-CN', name: '简体中文', native: '简体中文' },
    { code: 'zh-TW', name: '繁體中文', native: '繁體中文' },
    { code: 'en', name: 'English', native: 'English' },
    { code: 'ko', name: '한국어', native: '한국어' },
    { code: 'es', name: 'Español', native: 'Español' },
    { code: 'fr', name: 'Français', native: 'Français' },
    { code: 'de', name: 'Deutsch', native: 'Deutsch' },
    { code: 'ru', name: 'Русский', native: 'Русский' },
  ];
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'CODE', 'PRE', 'TEXTAREA', 'CANVAS', 'NOSCRIPT']);
  const SKIP_SELECTOR = '#writeTargetChar, #queueChips, #tileGrid, #tuneCanvas, #exportPreview, #exportPreviewText, .no-i18n, [contenteditable="true"]';
  const ATTRS = ['placeholder', 'title', 'aria-label', 'alt'];

  let current = 'zh-CN';
  let observer = null;
  let scheduled = false;
  let applying = false;
  let patternCache = {};

  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function normalize(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }

  function loadCustom() {
    try {
      const raw = JSON.parse(root.localStorage.getItem(CUSTOM_KEY) || '[]');
      return Array.isArray(raw) ? raw.filter((x) => x && x.code && x.map && typeof x.map === 'object') : [];
    } catch (e) { return []; }
  }
  function saveCustom(list) {
    try {
      root.localStorage.setItem(CUSTOM_KEY, JSON.stringify(list));
    } catch (e) {
      throw new Error(t('自定义语言未能保存到本地存储（空间不足或浏览器禁用了本地存储），请清理存储或导出 JSON 备份。'));
    }
  }
  function sanitizeCustomMap(map) {
    const out = {};
    let count = 0;
    for (const k of Object.keys(map || {})) {
      if (typeof map[k] !== 'string') continue;
      const key = k.slice(0, 500), val = map[k].slice(0, 2000);
      Object.defineProperty(out, key, { value: val, enumerable: true, writable: true, configurable: true });
      if (++count >= 20000) break;
    }
    return out;
  }
  function customList() { return loadCustom(); }
  function allLanguages() {
    return BUILTINS.concat(customList().map((x) => ({ code: x.code, name: x.name || x.code, native: x.native || x.name || x.code, custom: true })));
  }
  function detectDefault() {
    try {
      const saved = root.localStorage.getItem(STORAGE_KEY);
      if (saved && (BUILTINS.some((l) => l.code === saved) || customList().some((l) => l.code === saved))) return saved;
    } catch (e) { /* ignore */ }
    const nav = String((root.navigator && (root.navigator.language || root.navigator.userLanguage)) || 'zh-CN');
    const low = nav.toLowerCase();
    if (low.startsWith('zh-tw') || low.startsWith('zh-hk') || low.startsWith('zh-hant')) return 'zh-TW';
    if (low.startsWith('ko')) return 'ko';
    if (low.startsWith('es')) return 'es';
    if (low.startsWith('fr')) return 'fr';
    if (low.startsWith('de')) return 'de';
    if (low.startsWith('ru')) return 'ru';
    if (low.startsWith('en')) return 'en';
    if (low.startsWith('zh')) return 'zh-CN';
    return 'en';
  }
  function dictCode(code) {
    if (code === 'zh-CN') return {};
    if (DATA.langs && DATA.langs[code]) return DATA.langs[code];
    const c = customList().find((x) => x.code === code);
    return c ? (c.map || {}) : {};
  }
  function hasKey(obj, k) { return Object.prototype.hasOwnProperty.call(obj, k); }
  function lookupExact(code, src) {
    const d = dictCode(code);
    if (hasKey(d, src) && typeof d[src] === 'string' && d[src]) return d[src];
    return null;
  }
  function lookup(code, src) {
    const exact = lookupExact(code, src);
    if (exact != null) return exact;
    if (code !== 'en') {
      const en = lookupExact('en', src);
      if (en != null) return en;
    }
    return null;
  }
  function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function patternsFor(code) {
    if (patternCache[code]) return patternCache[code];
    const d = dictCode(code);
    const arr = [];
    for (const k of Object.keys(d)) {
      if (!/\{\d+\}/.test(k) || typeof d[k] !== 'string' || !d[k]) continue;
      const re = new RegExp('^' + escapeRe(k).replace(/\\\{(\d+)\\\}/g, '(.+?)') + '$');
      arr.push({ re, tr: d[k] });
    }
    patternCache[code] = arr;
    return arr;
  }
  function translateString(code, src) {
    if (!src) return src;
    let s = normalize(src);
    if (!s) return src;
    if (code === 'zh-CN') return s;
    const exact = lookup(code, s);
    if (exact != null) return exact;
    for (const p of patternsFor(code)) {
      const m = s.match(p.re);
      if (m) return p.tr.replace(/\{(\d+)\}/g, (_, i) => m[Number(i) + 1] != null ? m[Number(i) + 1] : '');
    }
    if (code !== 'en') {
      for (const p of patternsFor('en')) {
        const m = s.match(p.re);
        if (m) return p.tr.replace(/\{(\d+)\}/g, (_, i) => m[Number(i) + 1] != null ? m[Number(i) + 1] : '');
      }
    }
    return s;
  }
  function t(key, args) {
    let out = translateString(current, key);
    if (Array.isArray(args)) {
      out = out.replace(/\{(\d+)\}/g, (_, i) => args[Number(i)] != null ? String(args[Number(i)]) : '');
    } else if (args && typeof args === 'object') {
      out = out.replace(/\{(\w+)\}/g, (_, k) => args[k] != null ? String(args[k]) : '');
    }
    return out;
  }

  function isSkipped(node) {
    let el = node && (node.nodeType === 1 ? node : node.parentElement);
    if (!el) return true;
    if (SKIP_TAGS.has(el.tagName)) return true;
    try { if (el.closest && el.closest(SKIP_SELECTOR)) return true; } catch (e) { /* ignore */ }
    return false;
  }
  function translateTextNode(node) {
    if (!node || node.nodeType !== 3 || isSkipped(node)) return;
    const raw = node.nodeValue;
    if (!raw || !/\S/.test(raw)) return;
    let src = node.__i18nSrc;
    if (!src || (node.__i18nOut !== undefined && raw !== node.__i18nOut)) src = normalize(raw);
    if (!src) return;
    // Never auto-translate single-character text nodes (radical chips, glyph
    // labels, character grids): only explicit [data-i18n] keys may do so.
    if (Array.from(src).length <= 1) return;
    const out = translateString(current, src);
    if (out == null || !out) return;
    const lead = (/^\s*/.exec(raw) || [''])[0];
    const trail = (/\s*$/.exec(raw) || [''])[0];
    const next = lead + out + trail;
    node.__i18nSrc = src;
    node.__i18nOut = next;
    if (raw !== next) node.nodeValue = next;
  }
  function translateAttrs(el) {
    if (!el || el.nodeType !== 1 || SKIP_TAGS.has(el.tagName)) return;
    if (el.closest && el.closest('.no-i18n')) return;
    for (const a of ATTRS) {
      if (!el.hasAttribute || !el.hasAttribute(a)) continue;
      const raw = el.getAttribute(a);
      if (!raw || !/\S/.test(raw)) continue;
      const store = el.__i18nAttrs || (el.__i18nAttrs = {});
      let src = store[a];
      if (!src || (store['out:' + a] !== undefined && raw !== store['out:' + a])) src = normalize(raw);
      if (!src) continue;
      const out = translateString(current, src);
      if (out == null || !out) continue;
      store[a] = src;
      store['out:' + a] = out;
      if (raw !== out) el.setAttribute(a, out);
    }
  }
  function walk(rootNode) {
    if (!rootNode) return;
    if (rootNode.nodeType === 3) { translateTextNode(rootNode); return; }
    if (rootNode.nodeType === 1) translateAttrs(rootNode);
    if (!rootNode.ownerDocument && rootNode.nodeType === 9) translateAttrs(rootNode.documentElement);
    const doc = rootNode.ownerDocument || (rootNode.nodeType === 9 ? rootNode : null);
    const walker = doc.createTreeWalker(rootNode, 1 | 4, null);
    let n;
    while ((n = walker.nextNode())) {
      if (n.nodeType === 3) translateTextNode(n);
      else translateAttrs(n);
    }
  }
  function apply(rootNode) {
    applying = true;
    try {
      walk(rootNode || root.document);
      // translate data-i18n elements / elements manually marked by app code
      const doc = root.document;
      if (doc && doc.querySelectorAll) {
        doc.querySelectorAll('[data-i18n]').forEach((el) => {
          const key = el.getAttribute('data-i18n');
          if (!key) return;
          const out = translateString(current, key);
          if (out && el.textContent !== out) el.textContent = out;
        });
      }
    } finally { applying = false; }
  }
  function scheduleApply(node) {
    if (applying) return;
    if (scheduled) return;
    scheduled = true;
    const run = () => {
      scheduled = false;
      applying = true;
      try { walk(root.document); }
      finally { applying = false; }
    };
    if (root.requestAnimationFrame) root.requestAnimationFrame(run); else setTimeout(run, 16);
  }
  function startObserver() {
    if (observer || !root.MutationObserver || !root.document) return;
    observer = new root.MutationObserver((muts) => {
      if (applying) return;
      let target = null;
      for (const m of muts) {
        if (m.type === 'attributes') { translateAttrs(m.target); continue; }
        if (m.type === 'characterData') { translateTextNode(m.target); continue; }
        target = m.target;
      }
      if (target) scheduleApply(target);
    });
    observer.observe(root.document.documentElement, {
      childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: ['placeholder', 'title', 'aria-label', 'alt'],
    });
  }
  function updateSelectors() {
    const doc = root.document;
    if (!doc || !doc.querySelectorAll) return;
    doc.querySelectorAll('select.lang-select').forEach((sel) => {
      sel.innerHTML = '';
      for (const l of allLanguages()) {
        const o = doc.createElement('option');
        o.value = l.code;
        o.textContent = l.native || l.name;
        sel.appendChild(o);
      }
      const custom = doc.createElement('option');
      custom.value = '__custom__';
      custom.textContent = '+ ' + t('自定义语言');
      sel.appendChild(custom);
      sel.value = current;
    });
  }
  function setLang(code) {
    if (code === '__custom__') { openCustomModal(); return; }
    const exists = allLanguages().some((l) => l.code === code);
    if (!exists) code = 'zh-CN';
    current = code;
    patternCache = {};
    try { root.localStorage.setItem(STORAGE_KEY, code); } catch (e) { /* ignore */ }
    if (root.document) root.document.documentElement.lang = code;
    updateSelectors();
    apply(root.document);
    try { root.dispatchEvent(new root.CustomEvent('inkfont:langchange', { detail: { lang: code } })); } catch (e) { /* ignore */ }
  }
  function getLang() { return current; }
  function languageName(code) {
    const l = allLanguages().find((x) => x.code === code);
    return l ? (l.native || l.name) : code;
  }
  function addCustomLanguage(def) {
    const code = String(def.code || '').trim().toLowerCase();
    if (!/^[a-z][a-z0-9-]{1,11}$/.test(code)) throw new Error(t('语言代码需为 2–12 位小写字母或数字'));
    if (BUILTINS.some((l) => l.code === code)) throw new Error(t('该语言代码已被内置语言占用'));
    if (!def.map || typeof def.map !== 'object' || Array.isArray(def.map)) throw new Error(t('翻译内容必须是 JSON 对象'));
    const list = customList();
    const cleanMap = sanitizeCustomMap(def.map);
    const item = { code, name: String(def.name || code).trim().slice(0, 40) || code, native: String(def.native || def.name || code).trim().slice(0, 40) || code, map: cleanMap };
    const idx = list.findIndex((x) => x.code === code);
    if (idx >= 0) list[idx] = item; else list.push(item);
    saveCustom(list);
    patternCache = {};
    return item;
  }
  function removeCustomLanguage(code) {
    const list = customList().filter((x) => x.code !== code);
    saveCustom(list);
    if (current === code) setLang('zh-CN'); else { patternCache = {}; updateSelectors(); }
  }
  function customTemplate(existing) {
    const map = {};
    const en = (DATA.langs && DATA.langs.en) || {};
    const old = existing && existing.map ? existing.map : {};
    for (const k of (DATA.sources || [])) map[k] = old[k] || '';
    return { name: existing && existing.name || '', code: existing && existing.code || '', map };
  }
  function openCustomModal(existingCode) {
    const doc = root.document;
    const host = doc && doc.querySelector('#langModalHost');
    if (!host) return;
    const list = customList();
    const existing = existingCode ? list.find((x) => x.code === existingCode) : (current && list.find((x) => x.code === current));
    const tpl = customTemplate(existing);
    const nameEl = host.querySelector('#customLangName');
    const codeEl = host.querySelector('#customLangCode');
    const mapEl = host.querySelector('#customLangMap');
    const delBtn = host.querySelector('#customLangDelete');
    const fileEl = host.querySelector('#customLangFile');
    if (nameEl) nameEl.value = tpl.name;
    if (codeEl) codeEl.value = tpl.code;
    if (mapEl) mapEl.value = JSON.stringify(tpl.map, null, 1);
    if (delBtn) delBtn.classList.toggle('hidden', !existing);
    if (fileEl) fileEl.value = '';
    host.dataset.editing = existing ? existing.code : '';
    host.classList.remove('hidden');
    const titleEl = host.querySelector('#customLangTitle');
    if (titleEl) titleEl.textContent = t('自定义语言');
  }
  function closeCustomModal() {
    const host = root.document && root.document.querySelector('#langModalHost');
    if (host) host.classList.add('hidden');
    updateSelectors();
  }
  function saveCustomModal() {
    const host = root.document && root.document.querySelector('#langModalHost');
    if (!host) return;
    const name = (host.querySelector('#customLangName').value || '').trim();
    const code = (host.querySelector('#customLangCode').value || '').trim().toLowerCase();
    let map;
    try { map = JSON.parse(host.querySelector('#customLangMap').value || '{}'); }
    catch (e) { alert(t('JSON 格式错误：') + e.message); return; }
    try {
      const item = addCustomLanguage({ name, code, map });
      host.classList.add('hidden');
      current = item.code;
      try { root.localStorage.setItem(STORAGE_KEY, current); } catch (e2) { /* ignore */ }
      patternCache = {};
      if (root.document) root.document.documentElement.lang = current;
      updateSelectors();
      apply(root.document);
      try { root.dispatchEvent(new root.CustomEvent('inkfont:langchange', { detail: { lang: current } })); } catch (e3) { /* ignore */ }
    } catch (e) { alert(e.message || String(e)); }
  }
  function downloadTemplate() {
    const doc = root.document;
    const host = doc && doc.querySelector('#langModalHost');
    if (!host) return;
    const name = (host.querySelector('#customLangName').value || '').trim();
    const code = (host.querySelector('#customLangCode').value || '').trim().toLowerCase();
    let map;
    try { map = JSON.parse(host.querySelector('#customLangMap').value || '{}'); }
    catch (e) { alert(t('JSON 格式错误：') + e.message); return; }
    const payload = JSON.stringify({ name, code, map }, null, 2);
    const blob = new Blob([payload], { type: 'application/json' });
    const a = doc.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'inkfont-lang-' + (code || 'custom') + '.json';
    doc.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  function importLanguageFile(file) {
    const host = root.document && root.document.querySelector('#langModalHost');
    if (!host || !file) return;
    const fr = new FileReader();
    fr.onload = () => {
      try {
        const obj = JSON.parse(String(fr.result || '{}'));
        const src = obj && obj.map && typeof obj.map === 'object' ? obj : { name: '', code: '', map: obj };
        host.querySelector('#customLangName').value = src.name || '';
        host.querySelector('#customLangCode').value = src.code || '';
        host.querySelector('#customLangMap').value = JSON.stringify(src.map || {}, null, 1);
      } catch (e) { alert(t('JSON 格式错误：') + e.message); }
    };
    fr.readAsText(file, 'utf-8');
  }

  function init() {
    current = detectDefault();
    if (root.document) {
      root.document.documentElement.lang = current;
      root.document.querySelectorAll('select.lang-select').forEach((sel) => {
        if (!sel.__i18nBound) {
          sel.__i18nBound = true;
          sel.addEventListener('change', () => setLang(sel.value));
        }
      });
      // language modal wiring (once)
      const host = root.document.querySelector('#langModalHost');
      if (host && !host.__bound) {
        host.__bound = true;
        const close = () => closeCustomModal();
        host.addEventListener('click', (e) => { if (e.target === host) close(); });
        const q = (s) => host.querySelector(s);
        if (q('#customLangCancel')) q('#customLangCancel').onclick = close;
        if (q('#customLangSave')) q('#customLangSave').onclick = saveCustomModal;
        if (q('#customLangDownload')) q('#customLangDownload').onclick = downloadTemplate;
        if (q('#customLangDelete')) q('#customLangDelete').onclick = () => {
          const code = host.dataset.editing || q('#customLangCode').value.trim().toLowerCase();
          if (code) { removeCustomLanguage(code); closeCustomModal(); }
        };
        if (q('#customLangFile')) q('#customLangFile').onchange = (e) => {
          const f = e.target.files && e.target.files[0]; if (f) importLanguageFile(f);
        };
        if (q('#customLangEditExisting')) q('#customLangEditExisting').onclick = () => {
          const list = customList();
          if (!list.length) { alert(t('还没有自定义语言。')); return; }
          const next = list.find((x) => x.code !== host.dataset.editing) || list[0];
          openCustomModal(next.code);
        };
      }
      updateSelectors();
      apply(root.document);
      startObserver();
    }
  }

  const api = {
    init, apply, setLang, getLang, t, translate: (s) => translateString(current, s),
    allLanguages, customList, openCustomModal, closeCustomModal,
    addCustomLanguage, removeCustomLanguage, customTemplate, downloadTemplate,
    get sources() { return DATA.sources || []; },
  };
  root.InkI18n = api;
  if (root.document) {
    if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', init);
    else init();
  }
})(typeof window !== 'undefined' ? window : globalThis);
