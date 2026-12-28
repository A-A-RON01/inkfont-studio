/* InkFont Studio — offline IDS radical synthesis (port of fontstudio/synth.py). */
(function (root) {
  'use strict';
  const G = root.InkGeom || (typeof require !== 'undefined' ? require('./geom.js') : null);

  const OP_ARITY = { '⿰': 2, '⿱': 2, '⿲': 3, '⿳': 3, '⿴': 2, '⿵': 2, '⿶': 2, '⿷': 2, '⿸': 2, '⿹': 2, '⿺': 2, '⿻': 2 };
  const OP_POSITIONS = {
    '⿰': ['left', 'right'], '⿱': ['top', 'bottom'],
    '⿲': ['left', 'middle', 'right'], '⿳': ['top', 'middle', 'bottom'],
    '⿴': ['enclosing', 'inside'], '⿵': ['enclosing', 'inside'], '⿶': ['enclosing', 'inside'], '⿷': ['enclosing', 'inside'],
    '⿸': ['enclosing', 'inside'], '⿹': ['enclosing', 'inside'], '⿺': ['enclosing', 'inside'], '⿻': ['overlay', 'overlay'],
  };
  const LAYOUTS = {
    '⿰': [[0.02, 0.05, 0.49, 0.95], [0.51, 0.05, 0.98, 0.95]],
    '⿱': [[0.05, 0.52, 0.95, 0.98], [0.05, 0.02, 0.95, 0.48]],
    '⿲': [[0.02, 0.05, 0.335, 0.95], [0.3325, 0.05, 0.6675, 0.95], [0.665, 0.05, 0.98, 0.95]],
    '⿳': [[0.05, 0.68, 0.95, 0.98], [0.05, 0.35, 0.95, 0.66], [0.05, 0.02, 0.95, 0.32]],
    '⿴': [[0.02, 0.02, 0.98, 0.98], [0.17, 0.17, 0.83, 0.83]],
    '⿵': [[0.02, 0.02, 0.98, 0.98], [0.17, 0.04, 0.83, 0.70]],
    '⿶': [[0.02, 0.02, 0.98, 0.98], [0.17, 0.30, 0.83, 0.96]],
    '⿷': [[0.02, 0.02, 0.98, 0.98], [0.28, 0.12, 0.96, 0.88]],
    '⿸': [[0.02, 0.02, 0.98, 0.98], [0.28, 0.06, 0.96, 0.80]],
    '⿹': [[0.02, 0.02, 0.98, 0.98], [0.04, 0.06, 0.72, 0.80]],
    '⿺': [[0.02, 0.02, 0.98, 0.98], [0.24, 0.22, 0.96, 0.94]],
    '⿻': [[0.05, 0.05, 0.95, 0.95], [0.05, 0.05, 0.95, 0.95]],
  };
  const TOP_BOX = [0.01, 0.01, 0.99, 0.99];
  const RADICAL_EQUIVALENTS = {
    '氵': ['水'], '忄': ['心'], '扌': ['手'], '讠': ['言'], '亻': ['人'],
    '犭': ['犬'], '钅': ['金'], '饣': ['食'], '纟': ['糸'], '灬': ['火'],
    '爫': ['爪'], '⺗': ['心'], '⺘': ['手'], '⺡': ['水'], '⺨': ['犬'],
    '⻊': ['足'], '⺮': ['竹'],
    '飠': ['食'], '糹': ['糸'], '釒': ['金'], '車': ['车'], '馬': ['马'],
    '門': ['门'], '貝': ['贝'], '見': ['见'], '頁': ['页'], '魚': ['鱼'],
    '鳥': ['鸟'], '龍': ['龙'], '風': ['风'], '韋': ['韦'],
  };
  const CIRCLED = new Set(Array.from('①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳'));
  const TAG_RE = /\[[A-Za-z]+\]$/;

  function parseAt(s, i) {
    if (i >= s.length) throw new Error('unexpected end');
    const c = s[i];
    if (OP_ARITY[c]) {
      const node = { type: 'node', op: c, children: [] };
      let j = i + 1;
      for (let k = 0; k < OP_ARITY[c]; k++) {
        const [child, nj] = parseAt(s, j);
        node.children.push(child); j = nj;
      }
      return [node, j];
    }
    if (' \t[]()（）'.includes(c)) throw new Error('bad char');
    return [{ type: 'leaf', char: c }, i + 1];
  }

  function parseIds(raw) {
    if (!raw) return null;
    let s = String(raw).trim().replace(TAG_RE, '');
    if (!s) return null;
    for (const c of s) if (CIRCLED.has(c)) return null;
    if (s.includes('？') || s.includes('?') || s.includes('&')) return null;
    try {
      const [node, j] = parseAt(s, 0);
      if (j !== s.length) return null;
      return node;
    } catch (e) { return null; }
  }

  class IDSDatabase {
    constructor() {
      this.rawMap = new Map();
      this.cache = new Map();
      this.entries = 0;
      this.isFull = false;
      this.source = '';
    }
    loadTsv(text, isFull) {
      this.rawMap = new Map();
      this.cache = new Map();
      let n = 0;
      for (const line of String(text || '').split(/\r?\n/)) {
        if (!line || line[0] === '#') continue;
        const cols = line.split('\t');
        if (cols.length < 3) continue;
        let cp;
        try { cp = parseInt(cols[0].replace(/^U\+/i, ''), 16); } catch (e) { continue; }
        if (!Number.isFinite(cp)) continue;
        const ch = String.fromCodePoint(cp);
        this.rawMap.set(ch, cols.slice(2));
        n++;
      }
      this.entries = n;
      this.isFull = !!isFull;
      this.source = isFull ? 'ids.tsv' : 'ids_sample.tsv';
      return n;
    }
    raw(ch) { return this.rawMap.get(ch) || []; }
    tree(ch) {
      if (this.cache.has(ch)) return this.cache.get(ch);
      let node = null;
      for (const cand of this.raw(ch)) {
        node = parseIds(cand);
        if (node) break;
      }
      this.cache.set(ch, node);
      return node;
    }
    sourceInfo() {
      return {
        source: this.source, is_full: this.isFull, entries: this.entries,
        hint: this.isFull ? null : '离线模式下加载的是样例 IDS 字表；打包版已随附完整 ids.tsv（约 2.1MB），若出现此提示请检查 web/offline/ids.tsv 是否随包复制。',
      };
    }
  }

  function iterLeaves(node, position, out) {
    out = out || [];
    if (node.type === 'leaf') { out.push([node.char, position || null]); return out; }
    const pos = OP_POSITIONS[node.op] || [];
    node.children.forEach((child, i) => iterLeaves(child, pos[i] || 'other', out));
    return out;
  }

  function userVariants(project, ch) {
    const g = (project.glyphs || {})[ch];
    if (!g) return [];
    return (g.variants || []).filter((v) => v.source !== 'system');
  }
  function hasHand(project, ch) {
    return userVariants(project, ch).some((v) => !v.auto);
  }
  function pickComponentVariant(project, comp, position, allowAuto) {
    let variants = userVariants(project, comp);
    if (!allowAuto) {
      const manual = variants.filter((v) => !v.auto);
      if (manual.length) variants = manual;
    }
    if (!variants.length) return null;
    if (position) {
      for (const v of variants) if (v.position === position) return v;
    }
    for (const v of variants) {
      if (!v.position || v.position === 'default') return v;
    }
    return variants[0];
  }

  function missingFromError(msg) {
    try {
      const part = msg.split('missing component ')[1];
      const ch = part.split(' ')[0].replace(/^['"]|['"]$/g, '');
      const pos = msg.includes(' at ') ? msg.split(' at ')[1].replace(/^['"]|['"]$/g, '') : '';
      return { char: ch, position: pos };
    } catch (e) { return null; }
  }

  function renderLeaf(project, ch, position, box, allowSystem, fallbackRaw, meta, depth) {
    let v = pickComponentVariant(project, ch, position, false);
    let borrowedFrom = null;
    if (!v) {
      for (const base of (RADICAL_EQUIVALENTS[ch] || [])) {
        const cand = pickComponentVariant(project, base, position, false);
        if (cand) { v = cand; borrowedFrom = base; break; }
      }
    }
    if (v) {
      const c = G.variantContours(v);
      if (c && c.length) {
        meta.push({
          char: ch, position, source: 'user', variant: v.id,
          used_char: borrowedFrom || ch, used_position: v.position || 'default',
          auto_form: (v.position || 'default') !== position,
          borrowed: !!borrowedFrom,
        });
        return G.fitContoursToBox(c, box);
      }
    }
    if (allowSystem && fallbackRaw) {
      const c = fallbackRaw(ch);
      if (c && c.length) {
        meta.push({ char: ch, position, source: 'system', auto_form: true });
        return G.fitContoursToBox(c, box);
      }
    }
    throw new Error(`missing component '${ch}' at '${position || 'default'}'`);
  }

  function renderNode(project, node, box, position, allowSystem, fallbackRaw, meta, depth, seen) {
    if (depth > 10) throw new Error('IDS recursion too deep');
    if (node.type === 'leaf') return renderLeaf(project, node.char, position, box, allowSystem, fallbackRaw, meta, depth);
    const boxes = LAYOUTS[node.op];
    if (!boxes || boxes.length !== node.children.length) throw new Error(`unsupported IDS operator ${node.op}`);
    const positions = OP_POSITIONS[node.op] || [];
    let contours = [];
    node.children.forEach((child, i) => {
      if (child.type === 'leaf' && seen.has(child.char)) throw new Error('cyclic IDS');
      const childSeen = new Set(seen);
      if (child.type === 'leaf') childSeen.add(child.char);
      contours = contours.concat(renderNode(project, child, boxes[i], positions[i] || 'other', allowSystem, fallbackRaw, meta, depth + 1, childSeen));
    });
    return contours;
  }

  // Returns {source, contours, auto, leaves} | {error, missing} | null
  function synthesizeVariant(project, ch, allowSystem, fallbackRaw, db) {
    const node = db.tree(ch);
    if (!node) return null;
    const meta = [];
    try {
      const contours = renderNode(project, node, TOP_BOX, null, !!allowSystem, fallbackRaw, meta, 0, new Set([ch]));
      if (!contours || !contours.length) return null;
      const src = meta.some((m) => m.source === 'system') ? 'hybrid' : 'component';
      return { source: src, contours, auto: true, leaves: meta };
    } catch (e) {
      return { error: String(e.message || e), missing: missingFromError(String(e.message || e)) };
    }
  }

  function explainChar(project, ch, db) {
    const node = db.tree(ch);
    const info = { char: ch, has_ids: !!node, has_hand: hasHand(project, ch) };
    if (!node) return info;
    const leaves = [];
    for (const [leaf, pos] of iterLeaves(node, null)) {
      let av = pickComponentVariant(project, leaf, pos, false);
      let usedChar = leaf, borrowed = false;
      if (!av) {
        for (const base of (RADICAL_EQUIVALENTS[leaf] || [])) {
          const cand = pickComponentVariant(project, base, pos, false);
          if (cand) { av = cand; usedChar = base; borrowed = true; break; }
        }
      }
      leaves.push({
        char: leaf, position: pos, available: !!av,
        from_variant: av ? av.id : null,
        from_position: av ? (av.position || 'default') : null,
        from_char: av ? usedChar : null,
        borrowed,
        auto_form: !!(av && (av.position || 'default') !== pos),
        equivalents: RADICAL_EQUIVALENTS[leaf] || [],
      });
    }
    info.leaves = leaves;
    info.raw = db.raw(ch).slice(0, 2);
    return info;
  }

  function componentLibrary(project) {
    const out = [];
    for (const [ch, g] of Object.entries(project.glyphs || {})) {
      const vs = (g.variants || []).filter((v) => v.source !== 'system');
      if (!vs.length) continue;
      const positions = Array.from(new Set(vs.map((v) => v.position || 'default'))).sort();
      out.push({ char: ch, variants: vs.length, positions });
    }
    out.sort((a, b) => {
      const da = a.positions.includes('default') ? 1 : 0;
      const dbv = b.positions.includes('default') ? 1 : 0;
      return da !== dbv ? da - dbv : (a.char < b.char ? -1 : a.char > b.char ? 1 : 0);
    });
    return out;
  }

  const api = {
    OP_ARITY, OP_POSITIONS, LAYOUTS, RADICAL_EQUIVALENTS, parseIds, IDSDatabase,
    iterLeaves, userVariants, hasHand, pickComponentVariant, synthesizeVariant,
    explainChar, componentLibrary,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.InkIds = api;
})(typeof window !== 'undefined' ? window : globalThis);