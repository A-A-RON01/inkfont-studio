/* InkFont Studio — Studio tools (v0.8.0).
 * 1. Project rename / full engineering backup / restore (server + offline).
 * 2. Ghost guide glyph (临摹参考底字) layer for the handwriting canvas.
 * 3. Real-time Specimen Studio (实时字样试排室): typeset saved hand glyphs on
 *    Canvas without building a TTF first; horizontal/vertical layout, variant
 *    rotation, multilingual presets, high-res PNG export.
 * 4. Missing-character list download & handwriting queue import / loader.
 * Fully offline; no external network calls.
 */
(function (root) {
  'use strict';

  const B = () => root.InkStudioBridge;
  const tr = (s, args) => (root.InkI18n && root.InkI18n.t ? root.InkI18n.t(s, args) : (Array.isArray(args) ? s.replace(/\{(\d+)\}/g, (_, i) => args[i] ?? '') : s));
  const $ = (sel) => document.querySelector(sel);
  const MAX_SPEC_CHARS = 2000;

  const GHOST_FONTS = {
    serif: '"Songti SC", "STSong", "SimSun", "Noto Serif CJK SC", "Source Han Serif SC", serif',
    sans: '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", "Source Han Sans SC", sans-serif',
    kai: '"Kaiti SC", "STKaiti", "KaiTi", "BiauKai", "Noto Serif CJK SC", serif',
  };

  const PRESETS = {
    zh: '永和九年，岁在癸丑，暮春之初，会于会稽山阴之兰亭。\n天行健，君子以自强不息。\n横竖撇捺写春秋 1234567890',
    'zh-TW': '山重水複疑無路，柳暗花明又一村。\n靜以修身，儉以養德。\n手寫字體練習 2026 甲乙丙丁',
    en: 'The quick brown fox jumps over the lazy dog.\nPack my box with five dozen liquor jugs.\nHandwriting Studio 0123456789',
    ja: 'いろはにほへと ちりぬるを\n我が庭は 花のにおいか\n手書きフォント 12345',
    ko: '가나다라마바사아자차카타파하\n다람쥐 헌 쳇바퀴에 타고파\n손글씨 글꼴 만들기 12345',
    es: 'El veloz murciélago hindú comía feliz cardillo y kiwi.\n¡Qué buena está la escritura a mano! 123456',
    fr: 'Portez ce vieux whisky au juge blond qui fume.\nL’écriture manuscrite a du charme. 12345',
    de: 'Franz jagt im komplett verwahrlosten Taxi quer durch Bayern.\nHandschrift ist einzigartig. 12345',
    ru: 'Широкая электрификация южных губерний даст мощный толчок подъёму сельского хозяйства.\nСъешь ещё этих мягких французских булок, да выпей чаю.',
    el: 'Ταχύτητα και ακρίβεια στο γράψιμο.\nΕλληνικό αλφάβητο 0123456789',
  };

  /* ------------------------------- utilities ------------------------------ */
  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { try { a.remove(); URL.revokeObjectURL(url); } catch (e) {} }, 4000);
  }

  function safeFileName(name, fallback) {
    const s = String(name || fallback || 'InkFont').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim().slice(0, 50);
    return s || 'InkFont';
  }

  function dateStamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
  }

  function openModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.remove('hidden');
  }
  function closeModalById(id) {
    const el = document.getElementById(id);
    if (el) el.classList.add('hidden');
  }

  /* ------------------------ 1. Ghost guide (临摹底字) ---------------------- */
  function drawGhost(ctx, S, ch, style, opacity) {
    if (!ch || ch === ' ' || !ch.trim()) return;
    const fontStack = GHOST_FONTS[style] || GHOST_FONTS.serif;
    const op = Math.max(0.04, Math.min(0.45, Number(opacity) || 0.16));
    ctx.save();
    ctx.fillStyle = `rgba(42, 48, 58, ${op})`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `400 ${Math.round(S * 0.78)}px ${fontStack}`;
    ctx.fillText(ch, S / 2, S * 0.515, S * 0.86);
    ctx.restore();
  }

  const GHOST_PREF_KEY = 'inkfont.ghostPrefs';

  function loadGhostPrefs() {
    try {
      const raw = JSON.parse((B() && B().pref(GHOST_PREF_KEY, '{}')) || '{}');
      return {
        ghost: !!raw.ghost,
        ghostOpacity: Number.isFinite(Number(raw.ghostOpacity)) ? Math.max(0.06, Math.min(0.4, Number(raw.ghostOpacity))) : 0.16,
        ghostStyle: GHOST_FONTS[raw.ghostStyle] ? raw.ghostStyle : 'serif',
      };
    } catch (e) {
      return { ghost: false, ghostOpacity: 0.16, ghostStyle: 'serif' };
    }
  }

  function saveGhostPrefsToState() {
    const b = B(); if (!b) return;
    const st = b.getState();
    const prefs = {
      ghost: !!st.write.ghost,
      ghostOpacity: Number(st.write.ghostOpacity) || 0.16,
      ghostStyle: st.write.ghostStyle || 'serif',
    };
    b.setPref(GHOST_PREF_KEY, JSON.stringify(prefs));
  }

  function syncGhostControls() {
    const b = B(); if (!b) return;
    const w = b.getState().write;
    const t = $('#ghostToggle'), o = $('#ghostOpacity'), s = $('#ghostStyle'), out = $('#ghostOpacityVal');
    if (!t || !o || !s) return;
    t.checked = !!w.ghost;
    o.value = String(w.ghostOpacity || 0.16);
    s.value = GHOST_FONTS[w.ghostStyle] ? w.ghostStyle : 'serif';
    if (out) out.textContent = Math.round((w.ghostOpacity || 0.16) * 100) + '%';
    const bar = t.closest('.ghost-bar');
    if (bar) bar.classList.toggle('disabled-controls', !t.checked);
  }

  /* ------------------------ 2. Project management ------------------------- */
  let pendingBackupPayload = null;
  let lastBackupBlob = null, lastBackupName = '';

  function updateBackupSummary() {
    const b = B(); if (!b) return;
    const p = b.getProject();
    const inp = $('#projRenameInput'), hint = $('#backupSummaryHint');
    if (!p) {
      if (hint) hint.textContent = tr('项目尚未加载完成。');
      return;
    }
    if (inp) inp.value = p.name || '';
    const gcount = Object.keys(p.glyphs || {}).length;
    const vcount = Object.values(p.glyphs || {}).reduce((acc, g) => acc + ((g.variants || []).length), 0);
    if (hint) hint.textContent = tr('当前项目已建档 {0} 字、{1} 个字形变体。', { '0': gcount, '1': vcount });
  }

  function supportsFileShare() {
    try { return typeof navigator !== 'undefined' && !!navigator.share && typeof navigator.canShare === 'function'; }
    catch (e) { return false; }
  }

  async function downloadBackup() {
    const b = B(); if (!b) return;
    const p = b.getProject();
    if (!p) { b.toast(tr('请稍候，项目正在加载'), 'error'); return; }
    try {
      const data = await b.api(`/api/projects/${encodeURIComponent(p.id)}/export`);
      const text = JSON.stringify(data);
      const name = `${safeFileName(p.name, 'InkFont')}_备份_${dateStamp()}.inkfont.json`;
      lastBackupBlob = new Blob([text], { type: 'application/json;charset=utf-8' });
      lastBackupName = name;
      downloadBlob(lastBackupBlob, name);
      const kb = Math.round(lastBackupBlob.size / 1024);
      b.toast(tr('已导出工程备份（{0} KB），请妥善保存该 JSON 文件', { 0: kb }), 'success', 3600);
      const shareBtn = $('#shareBackupBtn');
      if (shareBtn && supportsFileShare()) {
        try {
          const f = new File([lastBackupBlob], lastBackupName, { type: 'application/json' });
          shareBtn.classList.toggle('hidden', !navigator.canShare({ files: [f] }));
        } catch (e) { shareBtn.classList.add('hidden'); }
      }
    } catch (e) {
      b.toast(tr('导出备份失败：') + (e.message || e), 'error', 4200);
    }
  }

  async function shareBackup() {
    const b = B();
    if (!lastBackupBlob || !supportsFileShare()) return;
    try {
      const f = new File([lastBackupBlob], lastBackupName, { type: 'application/json' });
      if (navigator.canShare && !navigator.canShare({ files: [f] })) {
        if (b) b.toast(tr('当前浏览器不支持直接分享文件，请使用「下载备份 JSON」'), '', 3000);
        return;
      }
      await navigator.share({ files: [f], title: lastBackupName });
    } catch (e) {
      if (e && e.name === 'AbortError') return; // user cancelled share sheet
      if (b) b.toast(tr('分享未完成，可改用「下载备份 JSON」'), 'error', 3200);
    }
  }

  async function handleBackupFileSelected(file) {
    const b = B(); if (!b) return;
    const hint = $('#backupFileHint'), btn = $('#restoreBackupBtn');
    pendingBackupPayload = null;
    if (!file) {
      if (hint) hint.textContent = tr('未选择文件');
      if (btn) btn.disabled = true;
      return;
    }
    if (file.size > 64 * 1024 * 1024) {
      if (hint) hint.textContent = tr('备份文件超过 64 MB 上限');
      if (btn) btn.disabled = true;
      return;
    }
    try {
      const txt = await file.text();
      const obj = JSON.parse(txt);
      const proj = obj && obj.project && typeof obj.project === 'object' ? obj.project : obj;
      const gcount = proj && proj.glyphs ? Object.keys(proj.glyphs).length : 0;
      if (!proj || !proj.glyphs || typeof proj.glyphs !== 'object') throw new Error('missing glyphs');
      pendingBackupPayload = obj;
      if (hint) hint.textContent = `${file.name} · ${tr('约 {0} 字', { 0: gcount })}`;
      if (btn) btn.disabled = false;
    } catch (e) {
      if (hint) hint.textContent = tr('无法解析该备份文件（不是有效的工程备份 JSON）');
      if (btn) btn.disabled = true;
    }
  }

  async function restoreBackup() {
    const b = B(); if (!b) return;
    if (!pendingBackupPayload) { b.toast(tr('请先选择备份文件'), 'error'); return; }
    const btn = $('#restoreBackupBtn');
    if (btn) { btn.disabled = true; }
    try {
      const created = await b.api('/api/projects/import', { method: 'POST', body: pendingBackupPayload });
      pendingBackupPayload = null;
      const fi = $('#backupFileInput'), hint = $('#backupFileHint');
      if (fi) fi.value = '';
      if (hint) hint.textContent = tr('未选择文件');
      await b.refreshProjects(created.id);
      closeModalById('projToolsModal');
      b.toast(tr('已从备份恢复为新项目「{0}」（{1} 字）', { 0: created.name, 1: (created.summary && created.summary.chars) || Object.keys(created.glyphs || {}).length }), 'success', 4200);
    } catch (e) {
      b.toast(tr('恢复备份失败：') + (e.message || e), 'error', 4500);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function renameCurrentProject() {
    const b = B(); if (!b) return;
    const p = b.getProject();
    if (!p) return;
    const val = ($('#projRenameInput') && $('#projRenameInput').value || '').trim();
    if (!val) { b.toast(tr('项目名称不能为空'), 'error'); return; }
    try {
      const updated = await b.api(`/api/projects/${encodeURIComponent(p.id)}`, { method: 'PATCH', body: { name: val } });
      p.name = updated.name || val;
      b.setProject(p);
      const st = b.getState();
      const item = (st.projects || []).find((x) => x.id === p.id);
      if (item) item.name = p.name;
      b.fillProjectSelect();
      b.toast(tr('项目名称已保存'), 'success');
    } catch (e) {
      b.toast(tr('保存名称失败：') + (e.message || e), 'error');
    }
  }

  /* ------------------------- 3. Specimen Studio --------------------------- */
  const spec = {
    seed: 1,
    lastResult: null,
  };

  function isCjkOrFull(cp) {
    return (cp >= 0x2E80 && cp <= 0x9FFF) || (cp >= 0xAC00 && cp <= 0xD7AF) ||
      (cp >= 0xF900 && cp <= 0xFAFF) || (cp >= 0x3000 && cp <= 0x303F) ||
      (cp >= 0xFF00 && cp <= 0xFFEF) || (cp >= 0x1100 && cp <= 0x11FF);
  }

  function hashPick(str, idx, count) {
    let h = (2166136261 ^ spec.seed) >>> 0;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    h = (h ^ Math.imul(idx + 1, 2654435761)) >>> 0;
    return h % Math.max(1, count);
  }

  function candidatesFor(p, ch) {
    const g = p && p.glyphs && p.glyphs[ch];
    if (!g || !Array.isArray(g.variants)) return [];
    return g.variants.filter((v) => v && v.source !== 'system');
  }

  function specOptions() {
    const num = (id, def) => { const el = $(id); const n = el ? Number(el.value) : NaN; return Number.isFinite(n) ? n : def; };
    const bool = (id, def) => { const el = $(id); return el ? !!el.checked : def; };
    const val = (id, def) => { const el = $(id); return el ? String(el.value || def) : def; };
    return {
      text: val('#specimenText', '永'),
      em: Math.max(20, Math.min(180, num('#specFontSize', 56))),
      tracking: num('#specTracking', 2),
      lineHeight: Math.max(1.0, Math.min(3.0, num('#specLineHeight', 1.45))),
      dir: val('#specDir', 'h') === 'v' ? 'v' : 'h',
      paper: val('#specPaper', 'paper'),
      random: bool('#specRandom', true),
      fallback: bool('#specFallback', true),
      markMissing: bool('#specMarkMissing', true),
      grid: bool('#specGrid', false),
    };
  }

  const PAPER_THEMES = {
    paper: { bg: '#faf6ee', ink: '#241f1a', sub: '#8b7f70', line: 'rgba(196,69,44,.16)', box: 'rgba(196,69,44,.32)', ghost: 'rgba(70,62,54,.25)', accent: '#c4452c' },
    white: { bg: '#ffffff', ink: '#1c1b19', sub: '#9a958e', line: 'rgba(80,80,80,.14)', box: 'rgba(60,60,60,.28)', ghost: 'rgba(80,80,80,.24)', accent: '#c4452c' },
    ink: { bg: '#1c1b19', ink: '#f4efe4', sub: '#9c9486', line: 'rgba(244,239,228,.14)', box: 'rgba(235,160,90,.42)', ghost: 'rgba(244,239,228,.24)', accent: '#e2a857' },
  };

  function computeSpecimenLayout(opts, p) {
    const theme = PAPER_THEMES[opts.paper] || PAPER_THEMES.paper;
    const chars = Array.from(opts.text || '').slice(0, MAX_SPEC_CHARS);
    const items = [];
    let manualCount = 0, missingCount = 0, truncated = false;
    if (Array.from(opts.text || '').length > MAX_SPEC_CHARS) truncated = true;

    const prepareItem = (ch, idx) => {
      const cp = ch.codePointAt(0);
      const cands = candidatesFor(p, ch);
      let v = null;
      if (cands.length) {
        v = opts.random ? cands[hashPick(ch, idx, cands.length)] : cands[idx % cands.length];
      }
      const manual = !!(v && (v.source === 'hand' || v.source === 'photo' || (!v.auto && v.source !== 'system')));
      const isSpace = !String(ch || '').trim();
      if (v && !isSpace && manual) manualCount++;
      let advanceEm = isCjkOrFull(cp) ? 1.0 : 0.56;
      let contours = null;
      if (v && root.InkGeom && root.InkGeom.variantContours) {
        try { contours = root.InkGeom.variantContours(v); } catch (e) { contours = null; }
        if (contours && contours.length) {
          if (!isCjkOrFull(cp)) {
            const adv = Number(v.advance);
            if (Number.isFinite(adv) && adv >= 0.1 && adv <= 3) {
              advanceEm = adv;
            } else {
              let minX = 1, maxX = 0;
              for (const c of contours) for (const pt of c) {
                if (pt[0] < minX) minX = pt[0];
                if (pt[0] > maxX) maxX = pt[0];
              }
              const bw = Math.max(0, maxX - minX);
              advanceEm = Math.max(0.3, Math.min(1.0, bw + 0.2));
            }
          }
        } else {
          contours = null;
        }
      }
      return { ch, cp, contours, advanceEm: isSpace ? (cp === 0x3000 ? 1.0 : 0.38) : advanceEm, hasGlyph: !!(contours && contours.length), isSpace, isNewline: ch === '\n' };
    };

    const em = opts.em;
    const stepY = em * opts.lineHeight;
    const margin = Math.round(em * 1.3);
    const W = 1600;

    if (opts.dir === 'h') {
      const contentW = W - margin * 2;
      let x = margin, y = margin, lineItems = [];
      const flushLine = () => {
        for (const it of lineItems) items.push(it);
        lineItems = [];
        y += stepY;
      };
      chars.forEach((ch, idx) => {
        if (ch === '\r') return;
        if (ch === '\n') {
          if (lineItems.length) { flushLine(); } else { y += stepY; }
          return;
        }
        const it = prepareItem(ch, idx);
        const w = it.advanceEm * em + opts.tracking;
        if (x + w > margin + contentW && lineItems.length) flushLine();
        it.x = x; it.topY = y; it.size = em; it.advPx = w;
        lineItems.push(it);
        x += w;
      });
      if (lineItems.length) {
        for (const it of lineItems) items.push(it);
        lineItems = [];
      }
      const lastBottom = items.reduce((mx, it) => Math.max(mx, it.topY + em), margin + em);
      return finalizeSpecimenResult({ width: W, height: Math.max(320, Math.min(9000, Math.round(lastBottom + margin))), items, theme, manualCount, truncated });
    }

    // Vertical: columns run top-to-bottom, ordered right-to-left (col 0 is rightmost).
    const maxColH = em * 10.5;
    const colWidth = em + Math.max(12, opts.tracking * 2.2);
    const maxRows = Math.max(4, Math.floor(maxColH / stepY));
    const columns = [];
    let currentColItems = [];
    let rowsUsedMax = 1;
    chars.forEach((ch, idx) => {
      if (ch === '\r') return;
      if (ch === '\n') {
        if (currentColItems.length) { columns.push(currentColItems); currentColItems = []; }
        return;
      }
      if (currentColItems.length >= maxRows) {
        columns.push(currentColItems);
        currentColItems = [];
      }
      const it = prepareItem(ch, idx);
      it.row = currentColItems.length;
      it.col = columns.length;
      currentColItems.push(it);
      if (it.row + 1 > rowsUsedMax) rowsUsedMax = it.row + 1;
    });
    if (currentColItems.length) columns.push(currentColItems);

    const totalCols = Math.max(1, columns.length);
    const H = Math.max(360, Math.min(6000, Math.round(rowsUsedMax * stepY + margin * 2)));
    const outW = Math.max(900, Math.min(12000, Math.round(totalCols * colWidth + margin * 2)));
    columns.forEach((colItems, ci) => {
      const colX = outW - margin - (ci + 1) * colWidth + (colWidth - em) / 2;
      for (const it of colItems) {
        it.x = colX;
        it.topY = margin + it.row * stepY;
        it.size = em;
        it.advPx = em;
        items.push(it);
      }
    });
    return finalizeSpecimenResult({ width: outW, height: H, items, theme, manualCount, truncated });
  }

  function finalizeSpecimenResult(res) {
    const nonSpace = res.items.filter((it) => !it.isSpace);
    res.totalNonSpace = nonSpace.length;
    res.renderedCount = nonSpace.filter((it) => it.hasGlyph).length;
    res.missingCount = res.totalNonSpace - res.renderedCount;
    return res;
  }

  function drawSpecimen(opts) {
    const b = B();
    const p = b && b.getProject();
    const canvas = $('#specimenCanvas');
    if (!canvas) return;
    if (!p) {
      const stats = $('#specimenStats');
      if (stats) stats.textContent = tr('请稍候，项目正在加载…');
      return;
    }
    const res = computeSpecimenLayout(opts, p);
    spec.lastResult = res;
    if (canvas.width !== res.width) canvas.width = res.width;
    if (canvas.height !== res.height) canvas.height = res.height;
    const ctx = canvas.getContext('2d');
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = res.theme.bg;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    for (const it of res.items) {
      const { x, topY, size } = it;
      if (opts.grid) {
        ctx.save();
        ctx.strokeStyle = res.theme.line;
        ctx.lineWidth = Math.max(1, size * 0.012);
        ctx.strokeRect(x + size * 0.04, topY + size * 0.04, size * 0.92, size * 0.92);
        ctx.beginPath();
        ctx.setLineDash([size * 0.04, size * 0.05]);
        ctx.moveTo(x + size / 2, topY + size * 0.06); ctx.lineTo(x + size / 2, topY + size * 0.94);
        ctx.moveTo(x + size * 0.06, topY + size / 2); ctx.lineTo(x + size * 0.94, topY + size / 2);
        ctx.stroke();
        ctx.restore();
      }

      if (it.hasGlyph && it.contours) {
        ctx.fillStyle = res.theme.ink;
        ctx.beginPath();
        for (const c of it.contours) {
          if (!c || c.length < 2) continue;
          ctx.moveTo(x + c[0][0] * size, topY + (1 - c[0][1]) * size);
          for (let k = 1; k < c.length; k++) {
            ctx.lineTo(x + c[k][0] * size, topY + (1 - c[k][1]) * size);
          }
          ctx.closePath();
        }
        ctx.fill('nonzero');
      } else if (!it.isSpace) {
        if (opts.markMissing) {
          ctx.save();
          ctx.strokeStyle = res.theme.box;
          ctx.lineWidth = Math.max(1.5, size * 0.018);
          ctx.setLineDash([size * 0.07, size * 0.05]);
          ctx.strokeRect(x + size * 0.12, topY + size * 0.12, size * 0.76, size * 0.76);
          ctx.restore();
        }
        if (opts.fallback && it.ch !== ' ' && it.ch.trim()) {
          ctx.save();
          ctx.fillStyle = res.theme.ghost;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          const family = isCjkOrFull(it.cp) ? '"Songti SC","SimSun","Noto Serif CJK SC",serif' : '"Georgia",serif';
          ctx.font = `400 ${Math.round(size * 0.8)}px ${family}`;
          ctx.fillText(it.ch, x + size * 0.5, topY + size * 0.54);
          ctx.restore();
        }
      }
    }

    // Footer signature on specimen sheet
    ctx.fillStyle = res.theme.sub;
    ctx.font = '22px -apple-system, "PingFang SC", "Noto Sans CJK SC", sans-serif';
    ctx.textAlign = opts.dir === 'v' ? 'left' : 'right';
    ctx.textBaseline = 'alphabetic';
    const stamp = `${(p.settings && p.settings.family) || p.name || 'InkFont'} · InkFont Studio`;
    ctx.fillText(stamp, opts.dir === 'v' ? Math.max(40, Math.round(opts.em * 1.3)) : canvas.width - Math.round(opts.em * 1.3), canvas.height - 26);
    ctx.restore();

    const stats = $('#specimenStats');
    if (stats) {
      let msg = tr('共 {0} 个非空白字符 · 已用字库字形渲染 {1} 个', { 0: res.totalNonSpace, 1: res.renderedCount });
      if (res.missingCount) msg += ' · ' + tr('{0} 个字尚无字形（虚线框标出）', { 0: res.missingCount });
      if (res.truncated) msg += ' · ' + tr('单次最多预览 2000 字，已截断');
      stats.textContent = msg;
    }
  }

  function exportSpecimenPng() {
    const b = B();
    const canvas = $('#specimenCanvas');
    if (!canvas || !spec.lastResult) { if (b) b.toast(tr('请稍候再试'), 'error'); return; }
    const finish = (blob) => {
      if (!blob) { if (b) b.toast(tr('生成 PNG 失败，请缩短文本重试'), 'error'); return; }
      const name = `${safeFileName((b && b.getProject() && b.getProject().name) || 'InkFont', '字样')}_字样_${dateStamp()}.png`;
      downloadBlob(blob, name);
      if (b) b.toast(tr('已导出高清字样图 PNG'), 'success');
    };
    if (canvas.toBlob) canvas.toBlob(finish, 'image/png');
    else {
      try {
        const dataUrl = canvas.toDataURL('image/png');
        const bin = atob(dataUrl.split(',')[1]);
        const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        finish(new Blob([arr], { type: 'image/png' }));
      } catch (e) { finish(null); }
    }
  }

  function openSpecimenStudio() {
    openModal('specimenModal');
    const opts = specOptions();
    drawSpecimen(opts);
  }

  /* --------------------- 4. Missing list & queue tools -------------------- */
  function currentTargetCharset() {
    const sel = $('#exportCharset');
    let cid = sel ? String(sel.value || 'gb2312') : 'gb2312';
    if (cid === 'custom') {
      const raw = ($('#exportCustom') && $('#exportCustom').value) || '';
      const chars = Array.from(new Set(Array.from(raw).filter((c) => c.trim()))).slice(0, 20000);
      return { id: 'custom', chars };
    }
    const data = (root.InkCharsets && root.InkCharsets.data) || {};
    let key = cid.toLowerCase();
    let source = data[key];
    if (!source) {
      // Some charsets keys in charsets.py differ slightly; try aliases / uppercase map.
      const alias = { latin: 'latin', cjk_punct: 'cjk_punct', kana: 'kana' };
      source = data[alias[key]] || data['gb2312'] || '';
    }
    const chars = Array.from(new Set(Array.from(String(source)).filter((c) => c.trim() && c.codePointAt(0) >= 0x20)));
    return { id: cid, chars };
  }

  function missingManualChars() {
    const b = B();
    const p = b && b.getProject();
    if (!p) return null;
    const { id, chars } = currentTargetCharset();
    const missing = chars.filter((ch) => !b.hasManual(ch));
    return { id, chars, missing };
  }

  function downloadMissingList() {
    const b = B(); if (!b) return;
    const info = missingManualChars();
    if (!info) { b.toast(tr('项目尚未加载完成'), 'error'); return; }
    if (!info.missing.length) { b.toast(tr('当前字库已经全部手写覆盖，没有缺字！'), 'success'); return; }
    const lines = [];
    for (let i = 0; i < info.missing.length; i += 80) lines.push(info.missing.slice(i, i + 80).join(''));
    const header = `# InkFont Studio 未手写字符清单 · 字符集 ${info.id} · 共 ${info.missing.length} 字\n# 可直接在文本框或「导入字符清单到队列」中使用以下纯文本\n\n`;
    const blob = new Blob([header + lines.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' });
    downloadBlob(blob, `${safeFileName(info.id, 'charset')}_未手写缺字_${dateStamp()}.txt`);
    b.toast(tr('已下载 {0} 个未手写字符清单', { 0: info.missing.length }), 'success');
  }

  function writeMissingQueue() {
    const b = B(); if (!b) return;
    const info = missingManualChars();
    if (!info) { b.toast(tr('项目尚未加载完成'), 'error'); return; }
    if (!info.missing.length) { b.toast(tr('当前字库已经全部手写覆盖，没有缺字！'), 'success'); return; }
    const st = b.getState();
    const list = info.missing.slice(0, (b.maxQueue || 20000));
    if (!window.confirm(tr('将把 {0} 个尚未手写的字载入书写队列（仅替换待写列表，不影响已保存的字形），现在去手写吗？', { 0: list.length }))) return;
    st.write.queue = list.slice();
    st.write.current = st.write.queue[0] || '永';
    st.write.positions = st.write.positions || {};
    b.setTab('write');
    b.renderWriteAll();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    b.toast(tr('已载入 {0} 个未手写字到书写队列', { 0: list.length }), 'success');
  }

  async function handleQueueTxtFile(file) {
    const b = B(); if (!b) return;
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) { b.toast(tr('清单文件过大（上限 10 MB）'), 'error'); return; }
    try {
      let text = await file.text();
      if (file.name.toLowerCase().endsWith('.json')) {
        try {
          const obj = JSON.parse(text);
          if (Array.isArray(obj)) text = obj.join('');
          else if (obj && typeof obj.chars === 'string') text = obj.chars;
        } catch (e) { /* treat as plain text */ }
      }
      // Ignore comment lines starting with '#'
      text = text.split(/\r?\n/).filter((line) => !line.trim().startsWith('#')).join('');
      const chars = Array.from(new Set(Array.from(text).filter((c) => c.trim() && c.codePointAt(0) >= 0x20)));
      if (!chars.length) { b.toast(tr('清单里没有有效字符'), 'error'); return; }
      const st = b.getState();
      const existing = new Set(st.write.queue || []);
      let added = 0;
      for (const ch of chars) {
        if (!existing.has(ch) && st.write.queue.length < (b.maxQueue || 20000)) {
          st.write.queue.push(ch); existing.add(ch); added++;
        }
      }
      b.setTab('write');
      if (chars.length) b.setWriteChar(chars.find((ch) => st.write.queue.includes(ch)) || st.write.queue[0]);
      b.renderWriteAll();
      b.toast(tr('清单共 {0} 个字：新增 {1} 个字到书写队列（队列现共 {2} 字）', { 0: chars.length, 1: added, 2: st.write.queue.length }), 'success', 3800);
    } catch (e) {
      b.toast(tr('导入清单失败：') + (e.message || e), 'error');
    }
  }

  /* --------------------------------- wiring -------------------------------- */
  function wireControls() {
    // Project management
    const mp = $('#manageProjectBtn');
    if (mp) mp.addEventListener('click', () => {
      openModal('projToolsModal');
      updateBackupSummary();
    });
    const rm = $('#projRenameBtn');
    if (rm) rm.addEventListener('click', renameCurrentProject);
    const rin = $('#projRenameInput');
    if (rin) rin.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); renameCurrentProject(); } });
    const db = $('#downloadBackupBtn');
    if (db) db.addEventListener('click', downloadBackup);
    const sb = $('#shareBackupBtn');
    if (sb) sb.addEventListener('click', shareBackup);
    const bf = $('#backupFileInput');
    if (bf) bf.addEventListener('change', (e) => handleBackupFileSelected(e.target.files && e.target.files[0]));
    const rb = $('#restoreBackupBtn');
    if (rb) rb.addEventListener('click', restoreBackup);

    // Modal close buttons & backdrop
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModalById(btn.dataset.closeModal));
    });
    for (const id of ['projToolsModal', 'specimenModal']) {
      const host = document.getElementById(id);
      if (host) host.addEventListener('click', (e) => { if (e.target === host) closeModalById(id); });
    }
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      closeModalById('projToolsModal');
      closeModalById('specimenModal');
    });

    // Ghost guide controls
    const b = B();
    if (b) {
      const prefs = loadGhostPrefs();
      Object.assign(b.getState().write, prefs);
      const gt = $('#ghostToggle'), go = $('#ghostOpacity'), gs = $('#ghostStyle');
      if (gt) gt.addEventListener('change', () => { b.getState().write.ghost = gt.checked; saveGhostPrefsToState(); syncGhostControls(); b.drawWriteCanvas(); });
      if (go) go.addEventListener('input', () => {
        b.getState().write.ghostOpacity = Number(go.value) || 0.16;
        if (!b.getState().write.ghost && Number(go.value) > 0) b.getState().write.ghost = true;
        saveGhostPrefsToState(); syncGhostControls(); b.drawWriteCanvas();
      });
      if (gs) gs.addEventListener('change', () => { b.getState().write.ghostStyle = gs.value; saveGhostPrefsToState(); syncGhostControls(); b.drawWriteCanvas(); });
      syncGhostControls();
      b.drawWriteCanvas();
    }

    // Specimen studio
    const spBtn = $('#specimenBtn');
    if (spBtn) spBtn.addEventListener('click', openSpecimenStudio);
    const presetSel = $('#specimenPreset');
    if (presetSel) presetSel.addEventListener('change', () => {
      const k = presetSel.value;
      if (k && PRESETS[k]) {
        const ta = $('#specimenText');
        if (ta) ta.value = PRESETS[k];
        drawSpecimen(specOptions());
      }
      presetSel.value = '';
    });
    for (const id of ['#specimenText', '#specFontSize', '#specTracking', '#specLineHeight', '#specDir', '#specPaper', '#specRandom', '#specFallback', '#specMarkMissing', '#specGrid']) {
      const el = $(id);
      if (!el) continue;
      const ev = el.tagName === 'TEXTAREA' ? 'input' : (el.type === 'range' ? 'input' : 'change');
      el.addEventListener(ev, () => {
        const map = [['#specFontSize', '#specFontSizeVal'], ['#specTracking', '#specTrackingVal'], ['#specLineHeight', '#specLineHeightVal']];
        for (const [src, dst] of map) { const s = $(src), d = $(dst); if (s && d) d.textContent = s.value; }
        drawSpecimen(specOptions());
      });
    }
    const shuf = $('#specShuffleBtn');
    if (shuf) shuf.addEventListener('click', () => { spec.seed = (spec.seed + 1) % 1000003; drawSpecimen(specOptions()); });
    const expPng = $('#specExportPngBtn');
    if (expPng) expPng.addEventListener('click', exportSpecimenPng);

    // Missing list tools
    const dmb = $('#downloadMissingBtn');
    if (dmb) dmb.addEventListener('click', downloadMissingList);
    const qmw = $('#queueMissingWriteBtn');
    if (qmw) qmw.addEventListener('click', writeMissingQueue);
    const iqb = $('#importQueueFileBtn'), qtf = $('#queueTxtFile');
    if (iqb && qtf) {
      iqb.addEventListener('click', () => qtf.click());
      qtf.addEventListener('change', async () => { await handleQueueTxtFile(qtf.files && qtf.files[0]); qtf.value = ''; });
    }

    // Re-translate dynamic text when language changes
    window.addEventListener('inkfont:langchange', () => {
      syncGhostControls();
      const projModal = $('#projToolsModal');
      if (projModal && !projModal.classList.contains('hidden')) updateBackupSummary();
    });
  }

  root.InkStudioTools = {
    drawGhost,
    computeSpecimenLayout,
    openSpecimenStudio,
    openProjectTools: () => { openModal('projToolsModal'); updateBackupSummary(); },
  };

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(wireControls, 0));
    else setTimeout(wireControls, 0);
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = root.InkStudioTools;
})(typeof window !== 'undefined' ? window : globalThis);
