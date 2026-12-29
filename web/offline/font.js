/* InkFont Studio — offline TrueType (TTF) + WOFF builder with GSUB rand/calt.
 * Pure JS port of fontstudio/fontbuilder.py that writes the sfnt binary
 * directly: glyf/loca/cmap(format 4)/hmtx/hhea/head/maxp/OS/2/name/post/GSUB.
 * No fontTools, no Python, works fully inside mobile WebViews.
 */
(function (root) {
  'use strict';
  const G = root.InkGeom, Ids = root.InkIds, Style = root.InkStyle;

  class Writer {
    constructor(cap) { this.buf = new Uint8Array(cap || 1024); this.len = 0; }
    ensure(n) {
      if (this.len + n <= this.buf.length) return;
      let cap = this.buf.length * 2;
      while (cap < this.len + n) cap *= 2;
      const nb = new Uint8Array(cap); nb.set(this.buf.subarray(0, this.len)); this.buf = nb;
    }
    u8(v) { this.ensure(1); this.buf[this.len++] = v & 0xff; }
    u16(v) { this.ensure(2); this.buf[this.len++] = (v >> 8) & 0xff; this.buf[this.len++] = v & 0xff; }
    i16(v) { this.u16(v < 0 ? v + 0x10000 : v); }
    u32(v) { this.ensure(4); this.buf[this.len++] = (v >>> 24) & 0xff; this.buf[this.len++] = (v >>> 16) & 0xff; this.buf[this.len++] = (v >>> 8) & 0xff; this.buf[this.len++] = v & 0xff; }
    i32(v) { this.u32(v < 0 ? v + 0x100000000 : v); }
    bytes(arr) { this.ensure(arr.length); this.buf.set(arr, this.len); this.len += arr.length; }
    tag(s) { for (let i = 0; i < 4; i++) this.u8(s.charCodeAt(i) || 0x20); }
    ascii(s) { for (let i = 0; i < s.length; i++) this.u8(s.charCodeAt(i) & 0x7f); }
    utf16be(s) { for (let i = 0; i < s.length; i++) this.u16(s.charCodeAt(i)); }
    pad4() { while (this.len & 3) this.u8(0); }
    align2() { if (this.len & 1) this.u8(0); }
    setU16(pos, v) { this.buf[pos] = (v >> 8) & 0xff; this.buf[pos + 1] = v & 0xff; }
    setU32(pos, v) { this.buf[pos] = (v >>> 24) & 0xff; this.buf[pos + 1] = (v >>> 16) & 0xff; this.buf[pos + 2] = (v >>> 8) & 0xff; this.buf[pos + 3] = v & 0xff; }
    out() { return this.buf.slice(0, this.len); }
  }

  function checksum(bytes) {
    let sum = 0;
    for (let i = 0; i < bytes.length; i += 4) {
      const b0 = bytes[i] || 0, b1 = bytes[i + 1] || 0, b2 = bytes[i + 2] || 0, b3 = bytes[i + 3] || 0;
      sum = (sum + (((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0)) >>> 0;
    }
    return sum >>> 0;
  }

  function slug(s) {
    const out = String(s || '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    return out || 'InkFont';
  }

  const CJK_RANGES = [[0x4E00, 0x9FFF], [0x3400, 0x4DBF], [0xF900, 0xFAFF], [0x20000, 0x2A6DF]];
  function isCjk(ch) {
    if (!ch) return false;
    const cp = ch.codePointAt(0);
    return CJK_RANGES.some(([a, b]) => cp >= a && cp <= b);
  }

  /* -------------------------- glyph outline → glyf ------------------------ */
  function cleanUpm(value) {
    const n = parseInt(value, 10);
    return Number.isFinite(n) ? Math.max(256, Math.min(4096, n)) : 1000;
  }
  function cleanContours(contours, upm) {
    upm = cleanUpm(upm || 1000);
    // Keep every point within [-2*upm, 3*upm] so adjacent deltas never exceed
    // 5*upm (<= 20480 at upm=4096), safely inside signed int16 for TrueType glyf.
    const lo = -2 * upm, hi = 3 * upm;
    const out = [];
    let maxPts = 0;
    const list = Array.isArray(contours) ? contours.slice(0, 256) : [];
    for (const contour of list) {
      if (!Array.isArray(contour)) continue;
      const pts = [];
      const raw = contour.slice(0, 2000);
      for (const p of raw) {
        if (!p || p.length < 2) continue;
        const x = Math.round(Number(p[0]) * upm), y = Math.round(Number(p[1]) * upm);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        const cx = Math.max(lo, Math.min(hi, x)), cy = Math.max(lo, Math.min(hi, y));
        const q = pts[pts.length - 1];
        if (!q || q[0] !== cx || q[1] !== cy) pts.push([cx, cy]);
      }
      if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
      if (pts.length < 3) continue;
      out.push(pts);
      if (pts.length > maxPts) maxPts = pts.length;
    }
    return { contours: out, maxPoints: maxPts };
  }

  function encodeGlyf(contours, upm) {
    const { contours: cs, maxPoints } = cleanContours(contours, upm);
    if (!cs.length) return { data: new Uint8Array(0), xMin: 0, yMin: 0, xMax: 0, yMax: 0, points: 0, contours: 0 };
    let xMin = 32767, yMin = 32767, xMax = -32768, yMax = -32768;
    for (const c of cs) for (const [x, y] of c) {
      if (x < xMin) xMin = x; if (x > xMax) xMax = x;
      if (y < yMin) yMin = y; if (y > yMax) yMax = y;
    }
    xMin = Math.max(-32768, Math.min(32767, xMin)); xMax = Math.max(-32768, Math.min(32767, xMax));
    yMin = Math.max(-32768, Math.min(32767, yMin)); yMax = Math.max(-32768, Math.min(32767, yMax));
    const all = [];
    for (const c of cs) for (const p of c) all.push(p);
    const flags = new Uint8Array(all.length);
    const xb = [], yb = [];
    let px = 0, py = 0;
    for (let k = 0; k < all.length; k++) {
      let f = 0x01; // on-curve
      const dx = all[k][0] - px, dy = all[k][1] - py;
      px = all[k][0]; py = all[k][1];
      // TrueType flag semantics: with the SHORT bit set, bit 4/5 means
      // POSITIVE sign (1 = positive, 0 = negative); without SHORT it means
      // SAME_AS_PREVIOUS (1 = same, 0 = 16-bit delta).  Getting this inverted
      // mirrored every short delta and produced corrupted outlines.
      if (dx === 0) f |= 0x10;
      else if (dx >= -255 && dx <= 255) { f |= 0x02; if (dx > 0) f |= 0x10; xb.push(Math.abs(dx)); }
      else { const u = dx < 0 ? dx + 0x10000 : dx; xb.push((u >> 8) & 0xff, u & 0xff); }
      if (dy === 0) f |= 0x20;
      else if (dy >= -255 && dy <= 255) { f |= 0x04; if (dy > 0) f |= 0x20; yb.push(Math.abs(dy)); }
      else { const u = dy < 0 ? dy + 0x10000 : dy; yb.push((u >> 8) & 0xff, u & 0xff); }
      flags[k] = f;
    }
    const w = new Writer(32 + all.length * 5 + xb.length + yb.length);
    w.i16(cs.length);
    w.i16(xMin); w.i16(yMin); w.i16(xMax); w.i16(yMax);
    let end = -1;
    for (const c of cs) { end += c.length; w.u16(end); }
    w.u16(0); // instructionLength
    let i = 0;
    while (i < flags.length) {
      let run = 1;
      while (i + run < flags.length && flags[i + run] === flags[i] && run < 256) run++;
      if (run > 1) { w.u8(flags[i] | 0x08); w.u8(run - 1); i += run; }
      else { w.u8(flags[i]); i++; }
    }
    for (const b of xb) w.u8(b);
    for (const b of yb) w.u8(b);
    return { data: w.out(), xMin, yMin, xMax, yMax, points: all.length, contours: cs.length };
  }

  /* ------------------------------- cmap format 4 --------------------------- */
  function encodeCmapFormat4(entries) {
    // entries: [{cp, gid}] sorted by cp ascending, BMP only, distinct
    const filtered = entries.filter((e) => e.cp >= 0 && e.cp < 0xFFFF).sort((a, b) => a.cp - b.cp);
    const segs = filtered.map((e) => ({ start: e.cp, end: e.cp, delta: 0, gid: e.gid }));
    segs.push({ start: 0xFFFF, end: 0xFFFF, delta: 1, gid: null });
    const segCount = segs.length;
    const segCountX2 = segCount * 2;
    const maxPow = 1 << Math.floor(Math.log2(segCount));
    const searchRange = maxPow * 2;
    const entrySelector = Math.floor(Math.log2(segCount));
    const rangeShift = segCountX2 - searchRange;
    const length = 16 + segCount * 8 + (segCount - 1) * 2;
    const w = new Writer(length);
    w.u16(4); w.u16(length); w.u16(0);
    w.u16(segCountX2); w.u16(searchRange); w.u16(entrySelector); w.u16(rangeShift);
    for (const s of segs) w.u16(s.end);
    w.u16(0);
    for (const s of segs) w.u16(s.start);
    for (const s of segs) w.u16(s.delta);
    for (let i = 0; i < segCount; i++) {
      const s = segs[i];
      w.u16(s.gid == null ? 0 : segCount * 2);
    }
    for (const s of segs) if (s.gid != null) w.u16(s.gid);
    return w.out();
  }

  /* ------------------------------ name / post ------------------------------ */
  function encodeName(family, style) {
    const records = [
      [0, 'Generated with InkFont Studio. Licensed under MITNC-1.1.'],
      [1, family],
      [2, style],
      [3, `${family} ${style}; InkFont Studio`],
      [4, `${family} ${style}`],
      [5, 'Version 1.0'],
      [6, `${slug(family).replace(/-/g, '')}-${slug(style).replace(/-/g, '')}`.slice(0, 63)],
    ];
    const w = new Writer(512);
    w.u16(0); w.u16(records.length); w.u16(6 + records.length * 12);
    let strOffset = 0;
    for (const [id, text] of records) {
      w.u16(3); w.u16(1); w.u16(0x0409); w.u16(id);
      w.u16(text.length * 2); w.u16(strOffset);
      strOffset += text.length * 2;
    }
    for (const [, text] of records) w.utf16be(text);
    return w.out();
  }
  function encodePost() {
    const w = new Writer(32);
    w.u32(0x00030000); w.u32(0); w.i16(0); w.i16(0); w.u32(0); w.u32(0); w.u32(0); w.u32(0); w.u32(0);
    return w.out();
  }

  /* ---------------------------------- GSUB -------------------------------- */
  function cov1(gid) {
    const w = new Writer(6); w.u16(1); w.u16(1); w.u16(gid); return w.out();
  }
  function buildAlternateSubtable(bases) {
    // bases sorted by gid: [{gid, alts:[gid]}]
    const n = bases.length;
    const headerEnd = 6 + 2 * n;
    const covSize = 4 + 2 * n;
    const setStart = headerEnd + covSize;
    let cursor = setStart;
    const setOffsets = [];
    for (const b of bases) { setOffsets.push(cursor); cursor += 2 + 2 * b.altGids.length; }
    const w = new Writer(cursor);
    w.u16(1); // substFormat 1
    w.u16(headerEnd); // coverageOffset
    w.u16(n);
    for (const o of setOffsets) w.u16(o);
    w.u16(1); w.u16(n); for (const b of bases) w.u16(b.gid); // coverage fmt1
    for (const b of bases) { w.u16(b.altGids.length); for (const g of b.altGids) w.u16(g); }
    return w.out();
  }
  function wrapLookup(type, subtable) {
    const w = new Writer(8 + subtable.length);
    w.u16(type); w.u16(0); w.u16(1); w.u16(8); w.bytes(subtable);
    return w.out();
  }
  function buildSingleSubtable(baseGid, subGid) {
    const w = new Writer(14);
    w.u16(2); w.u16(8); w.u16(1); w.u16(subGid);
    w.u16(1); w.u16(1); w.u16(baseGid);
    return w.out();
  }
  function buildChainSubtable(prevGid, baseGid, singleLookupIndex) {
    const w = new Writer(30);
    w.u16(3);
    w.u16(1); w.u16(18); // backtrack count + offset
    w.u16(1); w.u16(24); // input count + offset
    w.u16(0);            // lookahead count
    w.u16(1);            // substCount
    w.u16(0); w.u16(singleLookupIndex);
    w.bytes(cov1(prevGid));  // at 18
    w.bytes(cov1(baseGid));  // at 24
    return w.out();
  }

  function buildGsub(variantPairs) {
    // variantPairs: [{baseGid, altGids:[...]}] in glyph order
    if (!variantPairs.length) return null;
    const MAX_LOOKUP_BYTES = 60000;
    const lookups = [];
    // lookup 0: AlternateSubst for rand
    const sorted = variantPairs.slice().sort((a, b) => a.baseGid - b.baseGid);
    // defensive cap for AlternateSubst offsets (u16)
    let usable = [];
    let altSize = 6 + 2 * sorted.length + 4 + 2 * sorted.length;
    for (const p of sorted) altSize += 2 + 2 * p.altGids.length;
    if (altSize <= 65000) usable = sorted;
    else {
      for (const p of sorted) {
        const add = 2 + (4 + 2) + (2 + 2 * p.altGids.length);
        if (altSize + add > 65000) break;
        altSize += add; usable.push(p);
      }
    }
    if (!usable.length) return null;
    const altSub = buildAlternateSubtable(usable);
    lookups.push(wrapLookup(3, altSub));
    const caltLookupIdx = [];
    let totalLookupBytes = lookups[0].length;
    const usableSet = new Set(usable.map((p) => p.baseGid));
    for (const p of usable) {
      const seq = [p.baseGid, ...p.altGids];
      for (let j = 0; j < p.altGids.length; j++) {
        const chainIdx = lookups.length;
        const singleIdx = chainIdx + 1;
        const single = wrapLookup(1, buildSingleSubtable(p.baseGid, p.altGids[j]));
        const chain = wrapLookup(6, buildChainSubtable(seq[j], p.baseGid, singleIdx));
        const add = single.length + chain.length;
        if (totalLookupBytes + add > MAX_LOOKUP_BYTES) break;
        lookups.push(chain); lookups.push(single);
        totalLookupBytes += add;
        caltLookupIdx.push(chainIdx);
      }
    }
    if (!caltLookupIdx.length) return null;
    // LookupList
    const llHeader = 2 + 2 * lookups.length;
    const llOffsets = [];
    let cursor = llHeader;
    for (const l of lookups) { llOffsets.push(cursor); cursor += l.length; }
    const lw = new Writer(cursor);
    lw.u16(lookups.length);
    for (const o of llOffsets) lw.u16(o);
    for (const l of lookups) lw.bytes(l);
    const lookupList = lw.out();

    // FeatureList: calt (index 0), rand (index 1)
    const caltTableLen = 4 + 2 * caltLookupIdx.length;
    const randTableLen = 6;
    const flHeader = 2 + 2 * 6;
    const caltOff = flHeader, randOff = flHeader + caltTableLen;
    const fw = new Writer(flHeader + caltTableLen + randTableLen);
    fw.u16(2);
    fw.tag('calt'); fw.u16(caltOff);
    fw.tag('rand'); fw.u16(randOff);
    fw.u16(0); fw.u16(caltLookupIdx.length); for (const i of caltLookupIdx) fw.u16(i);
    fw.u16(0); fw.u16(1); fw.u16(0);
    const featureList = fw.out();

    // ScriptList: one DFLT script with DefaultLangSys featuring [0,1]
    const sw = new Writer(22);
    sw.u16(1); sw.tag('DFLT'); sw.u16(8);
    sw.u16(4); sw.u16(0);           // Script: defaultLangSysOffset=4, langSysCount=0
    sw.u16(0); sw.u16(0xFFFF); sw.u16(2); sw.u16(0); sw.u16(1); // DefaultLangSys
    const scriptList = sw.out();

    const scriptOff = 10, featureOff = scriptOff + scriptList.length, lookupOff = featureOff + featureList.length;
    const total = lookupOff + lookupList.length;
    if (total > 65535) return null;
    const g = new Writer(total);
    g.u16(1); g.u16(0); g.u16(scriptOff); g.u16(featureOff); g.u16(lookupOff);
    g.bytes(scriptList); g.bytes(featureList); g.bytes(lookupList);
    return g.out();
  }

  /* ------------------------------ assemble sfnt ---------------------------- */
  function assembleSfnt(tables, upm, glyphCount) {
    // tables: [{tag, data}]
    tables.sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
    const n = tables.length;
    const maxPow = 1 << Math.floor(Math.log2(n));
    const searchRange = maxPow * 16;
    const entrySelector = Math.floor(Math.log2(n));
    const rangeShift = n * 16 - searchRange;
    let offset = 12 + 16 * n;
    const recs = [];
    for (const t of tables) {
      const padded = new Uint8Array((t.data.length + 3) & ~3);
      padded.set(t.data);
      recs.push({ tag: t.tag, data: t.data, padded, checksum: checksum(padded), offset, length: t.data.length });
      offset += padded.length;
    }
    const total = offset;
    const w = new Writer(total);
    w.u32(0x00010000); w.u16(n); w.u16(searchRange); w.u16(entrySelector); w.u16(rangeShift);
    for (const r of recs) { w.tag(r.tag); w.u32(r.checksum); w.u32(r.offset); w.u32(r.length); }
    for (const r of recs) w.bytes(r.padded);
    // head.checkSumAdjustment
    const headRec = recs.find((r) => r.tag === 'head');
    if (headRec) {
      let sum = checksum(w.buf.subarray(0, w.len));
      const adj = (0xB1B0AFBA - sum) >>> 0;
      w.setU32(headRec.offset + 8, adj);
    }
    void upm; void glyphCount;
    return w.out();
  }

  function buildHead(xMin, yMin, xMax, yMax, upm) {
    upm = cleanUpm(upm || 1000);
    const w = new Writer(54);
    const now = Math.floor((Date.now() / 1000) + 2082844800); // seconds since 1904-01-01
    w.u32(0x00010000); w.u32(0x00010000); w.u32(0); w.u32(0x5F0F3CF5);
    w.u16(3); w.u16(upm);
    w.u32(0); w.u32(now); w.u32(0); w.u32(now);
    w.i16(Math.max(-32768, Math.min(32767, xMin))); w.i16(Math.max(-32768, Math.min(32767, yMin)));
    w.i16(Math.max(-32768, Math.min(32767, xMax))); w.i16(Math.max(-32768, Math.min(32767, yMax)));
    w.u16(0); w.u16(3); w.i16(2); w.i16(1); w.i16(0);
    return w.out();
  }
  function buildHhea(metrics, bboxes, upm) {
    upm = cleanUpm(upm || 1000);
    const i16c = (v) => Math.max(-32768, Math.min(32767, Math.round(v || 0)));
    let advMax = 0, minLsb = 32767, minRsb = 32767, maxExtent = -32768;
    for (let i = 0; i < metrics.length; i++) {
      const [adv, lsb] = metrics[i], b = bboxes[i] || { xMin: 0, xMax: 0 };
      if (adv > advMax) advMax = adv;
      if (lsb < minLsb) minLsb = lsb;
      const rsb = adv - lsb - (b.xMax - b.xMin);
      if (rsb < minRsb) minRsb = rsb;
      const ext = lsb + (b.xMax - b.xMin);
      if (ext > maxExtent) maxExtent = ext;
    }
    if (minLsb === 32767) minLsb = 0;
    if (minRsb === 32767) minRsb = 0;
    if (maxExtent === -32768) maxExtent = 0;
    const w = new Writer(36);
    w.u32(0x00010000); w.i16(Math.round(upm * 0.88)); w.i16(-Math.round(upm * 0.12)); w.i16(0);
    w.u16(Math.max(0, Math.min(65535, Math.round(advMax)))); w.i16(i16c(minLsb)); w.i16(i16c(minRsb)); w.i16(i16c(maxExtent));
    w.i16(1); w.i16(0); w.i16(0);
    w.i16(0); w.i16(0); w.i16(0); w.i16(0);
    w.i16(0); w.u16(metrics.length);
    return w.out();
  }
  function buildMaxp(numGlyphs, maxPoints, maxContours) {
    const w = new Writer(32);
    w.u32(0x00010000); w.u16(numGlyphs); w.u16(maxPoints); w.u16(maxContours);
    w.u16(0); w.u16(0); w.u16(2); w.u16(0); w.u16(0); w.u16(0); w.u16(0); w.u16(0);
    w.u16(0); w.u16(0); w.u16(0);
    return w.out();
  }
  function buildOS2(avgWidth, firstCp, lastCp, upm) {
    upm = cleanUpm(upm || 1000);
    const w = new Writer(96);
    w.u16(3); w.i16(Math.max(-32768, Math.min(32767, Math.round(avgWidth || 0)))); w.u16(400); w.u16(5); w.u16(4);
    for (let i = 0; i < 10; i++) w.i16(0); // subscript/superscript/strikeout metrics
    w.i16(0); // sFamilyClass
    for (let i = 0; i < 10; i++) w.u8(0); // panose
    w.u32(0); w.u32(0); w.u32(0); w.u32(0);
    w.tag('????');
    w.u16(0x0040); // fsSelection: REGULAR
    w.u16(firstCp); w.u16(lastCp);
    w.i16(Math.round(upm * 0.88)); w.i16(-Math.round(upm * 0.12)); w.i16(0);
    w.u16(Math.round(upm * 0.88)); w.u16(Math.round(upm * 0.12));
    w.u32(0); w.u32(0);
    w.i16(Math.round(upm * 0.5)); w.i16(Math.round(upm * 0.7));
    w.u16(0); w.u16(32); w.u16(1);
    return w.out();
  }
  function buildHmtx(metrics) {
    const w = new Writer(metrics.length * 4);
    for (const [adv, lsb] of metrics) { w.u16(adv); w.i16(lsb); }
    return w.out();
  }
  function buildCmap(entries) {
    const sub = encodeCmapFormat4(entries);
    const w = new Writer(12 + sub.length);
    w.u16(0); w.u16(1);
    w.u16(3); w.u16(1); w.u32(12);
    w.bytes(sub);
    return w.out();
  }

  /* ------------------------------- WOFF 1.0 -------------------------------- */
  async function deflateZlib(bytes) {
    if (typeof CompressionStream === 'undefined') return null;
    try {
      const cs = new CompressionStream('deflate');
      const blob = new Blob([bytes]);
      const stream = blob.stream().pipeThrough(cs);
      const ab = await new Response(stream).arrayBuffer();
      return new Uint8Array(ab);
    } catch (e) { return null; }
  }

  async function makeWoff(ttfBytes, tables) {
    // tables unsorted list [{tag, data}]
    const sorted = tables.slice().sort((a, b) => (a.tag < b.tag ? -1 : 1));
    const n = sorted.length;
    const dir = [];
    let totalLen = 44 + 20 * n;
    let totalSfntSize = 12 + 16 * n;
    for (const t of sorted) {
      totalSfntSize += (t.data.length + 3) & ~3;
      let comp = await deflateZlib(t.data);
      let useOrig = !comp || comp.length >= t.data.length;
      const stored = useOrig ? t.data : comp;
      const len = stored.length;
      const pad = (4 - (totalLen % 4)) % 4;
      totalLen += pad;
      const off = totalLen;
      totalLen += (len + 3) & ~3;
      const paddedOrig = new Uint8Array((t.data.length + 3) & ~3); paddedOrig.set(t.data);
      dir.push({ tag: t.tag, offset: off, compLength: len, origLength: t.data.length, origChecksum: checksum(paddedOrig), data: stored, pad });
    }
    const w = new Writer(totalLen);
    w.tag('wOFF'); w.u32(0x00010000); w.u32(totalLen); w.u16(n); w.u16(0);
    w.u32(totalSfntSize); w.u16(1); w.u16(0);
    w.u32(0); w.u32(0); w.u32(0); w.u32(0); w.u32(0);
    for (const d of dir) { w.tag(d.tag); w.u32(d.offset); w.u32(d.compLength); w.u32(d.origLength); w.u32(d.origChecksum); }
    for (const d of dir) {
      for (let i = 0; i < d.pad; i++) w.u8(0);
      if (w.len !== d.offset) { /* pad handled above */ }
      w.bytes(d.data);
      while (w.len & 3) w.u8(0);
    }
    return w.out();
  }

  /* -------------------------------- buildFont ------------------------------ */
  async function buildFont(project, opts, db) {
    opts = opts || {};
    const settings = project.settings || {};
    const upm = cleanUpm(opts.upm != null ? opts.upm : settings.upm);
    const cleanStr = (v, maxLen, def) => (typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, maxLen) || def : def);
    const family = cleanStr(opts.family || settings.family, 64, 'InkFont');
    const style = cleanStr(opts.style || settings.style, 32, 'Regular');
    const includeFallback = opts.include_fallback == null ? settings.fallback_enabled !== false : !!opts.include_fallback;
    const allowHybrid = opts.allow_hybrid == null ? includeFallback : !!opts.allow_hybrid;
    let styleFill = opts.style_fill == null ? settings.style_fill_enabled !== false : !!opts.style_fill;
    styleFill = !!styleFill;
    const synthEnabled = settings.synth_enabled !== false;
    const variantsMax = Math.max(1, Math.min(8, parseInt(opts.variants_max || settings.variants_per_char || 3, 10) || 3));
    let chars;
    const charset = opts.charset || 'gb2312';
    if (opts.custom_chars) chars = Array.from(new Set(Array.from(String(opts.custom_chars)))).slice(0, 20000);
    else chars = Array.from((root.InkCharsets && root.InkCharsets.data[String(charset).toLowerCase()]) || String(charset));

    const glyphOrder = ['.notdef'];
    const glyf = [new Uint8Array(0)];
    const bboxes = [{ xMin: 0, yMin: 0, xMax: 0, yMax: 0 }];
    const metrics = [[500, 0]];
    const cmapEntries = [];
    const cmapSet = new Set();
    const variantPairs = [];
    const stats = { total: 0, variant_glyphs: 0, chars_with_variants: 0, hand: 0, photo: 0, ai: 0, style: 0, neural_style: 0, heuristic_style: 0, component: 0, hybrid: 0, fallback: 0, skipped: 0 };
    const missing = [];
    const missingReasons = {};
    let maxPoints = 0, maxContours = 0;
    let styleParams = null;
    let styleRefs = [], neuralReady = false;
    if (styleFill && includeFallback && root.InkStyle && Style.collectStyleRefs) {
      try { styleRefs = Style.collectStyleRefs(project); } catch (e) { styleRefs = []; }
      if (styleRefs.length) {
        try { await Style.ensureModel(); neuralReady = true; } catch (e) { neuralReady = false; }
      }
    }
    let fontBBox = [32767, 32767, -32768, -32768];
    const fallbackRaw = (ch) => (root.InkStyle ? root.InkStyle.fallbackRawContours(ch) : null);
    const t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    let lastProgress = t0;

    for (let ci = 0; ci < chars.length; ci++) {
      const ch = chars[ci];
      if (typeof opts.onProgress === 'function' && (ci & 63) === 0) {
        opts.onProgress(ci, chars.length);
        // yield to the UI thread periodically so progress stays responsive
        if (typeof awaitYield === 'function') await awaitYield();
      }
      const cp = ch.codePointAt(0);
      if (cp < 0x20 || cp === 0x7F) continue;
      if (cp > 0xFFFF) { stats.skipped++; missing.push(ch); missingReasons['超出 BMP 暂不支持'] = (missingReasons['超出 BMP 暂不支持'] || 0) + 1; continue; }
      if (cmapSet.has(cp)) continue;

      const g = (project.glyphs || {})[ch];
      let variants = [];
      if (g) {
        for (const v of (g.variants || [])) {
          if (v.source === 'system') continue;
          const c = G.variantContours(v);
          if (!c || !c.length) continue;
          variants.push(v);
        }
      }
      variants = variants.slice(0, variantsMax);

      if (!variants.length && synthEnabled && root.InkIds) {
        const res = Ids.synthesizeVariant(project, ch, allowHybrid && includeFallback, fallbackRaw, db);
        if (res && !res.error && res.contours && res.contours.length) {
          variants = [{ source: res.source, contours: res.contours, auto: true }];
        }
      }
      if (!variants.length && includeFallback && styleFill && root.InkStyle) {
        let sc = null, scNeural = false;
        if (neuralReady && styleRefs.length) {
          try {
            sc = await Style.neuralStyleTransferGlyph(ch, styleRefs);
            scNeural = !!(sc && sc.length);
          } catch (e) { sc = null; scNeural = false; }
        }
        if (!sc) {
          try {
            if (!styleParams) styleParams = Style.analyzeStyle(project).params || Object.assign({}, Style.DEFAULT_PARAMS);
            sc = Style.styleTransferGlyph(ch, styleParams);
          } catch (e) { sc = null; }
        }
        if (sc && sc.length) {
          variants = [{ source: 'style', contours: sc, auto: true, engine: scNeural ? 'neural_style' : 'local_style' }];
          stats[scNeural ? 'neural_style' : 'heuristic_style']++;
        }
      }
      if (!variants.length && includeFallback && root.InkStyle) {
        const fc = fallbackRaw(ch);
        if (fc && fc.length) variants = [{ source: 'fallback', contours: fc, auto: true }];
      }
      if (!variants.length) {
        stats.skipped++; missing.push(ch);
        const reason = ch === ' ' ? 'space' : (synthEnabled ? '无拆解/缺部件/无回退字体' : '无字形且未开回退');
        missingReasons[reason] = (missingReasons[reason] || 0) + 1;
        continue;
      }
      const names = [];
      const baseName = 'uni' + cp.toString(16).toUpperCase().padStart(4, '0');
      for (const v of variants) {
        const contours = (v.contours && v.contours.length) ? v.contours : G.variantContours(v);
        if (!contours || !contours.length) continue;
        const enc = encodeGlyf(contours, upm);
        if (!enc.contours) continue;
        const name = names.length === 0 ? baseName : `${baseName}.a${names.length}`;
        const gid = glyphOrder.length;
        glyphOrder.push(name); glyf.push(enc.data); bboxes.push(enc);
        if (enc.maxPoints > 0) { /* per-glyph point count returned below */ }
        stats.variant_glyphs++;
        const src = v.source || 'hand';
        if (stats[src] != null) stats[src]++;
        // advance & lsb
        let adv, lsb;
        const xMin = enc.xMin, xMax = enc.xMax;
        lsb = xMin;
        if (ch === ' ') { adv = 300; lsb = 0; }
        else if (isCjk(ch)) { adv = upm; }
        else if (v.advance != null && Number.isFinite(Number(v.advance))) {
          adv = Math.max(200, Math.min(upm, Math.round(Number(v.advance) * upm)));
        } else {
          adv = Math.max(200, Math.min(upm, Math.round((xMax / upm + 0.08) * upm)));
        }
        metrics.push([adv, lsb]);
        names.push(name);
        if (enc.contours > maxContours) maxContours = enc.contours;
        // total points for maxp (store temporarily on enc)
        enc.points = enc.points || 0;
        if (enc.points > maxPoints) maxPoints = enc.points;
        if (xMin < fontBBox[0]) fontBBox[0] = xMin;
        if (enc.yMin < fontBBox[1]) fontBBox[1] = enc.yMin;
        if (xMax > fontBBox[2]) fontBBox[2] = xMax;
        if (enc.yMax > fontBBox[3]) fontBBox[3] = enc.yMax;
      }
      if (!names.length) {
        stats.skipped++; missing.push(ch);
        missingReasons['轮廓为空'] = (missingReasons['轮廓为空'] || 0) + 1;
        continue;
      }
      cmapSet.add(cp); cmapEntries.push({ cp, gid: glyphOrder.length - names.length });
      stats.total++;
      if (names.length > 1) {
        variantPairs.push({ baseGid: glyphOrder.length - names.length, baseName: names[0], altGids: names.slice(1).map((_, i) => glyphOrder.length - names.length + 1 + i) });
        stats.chars_with_variants++;
      }
    }
    // Ensure ASCII space is present if it was requested.
    if (!cmapSet.has(0x20) && chars.includes(' ')) {
      const gid = glyphOrder.length;
      glyphOrder.push('uni0020'); glyf.push(new Uint8Array(0)); bboxes.push({ xMin: 0, yMin: 0, xMax: 0, yMax: 0 });
      metrics.push([300, 0]); cmapEntries.push({ cp: 0x20, gid }); cmapSet.add(0x20);
    }
    if (fontBBox[0] > fontBBox[2]) fontBBox = [0, 0, 0, 0];
    // Drop chars that share a gid? not needed.

    // loca (long format) + glyf
    const loca = new Writer((glyphOrder.length + 1) * 4);
    const glyfW = new Writer(1024 * 64);
    let goff = 0;
    for (let i = 0; i < glyf.length; i++) {
      loca.u32(goff);
      const data = glyf[i];
      glyfW.bytes(data);
      goff += data.length;
      const pad = (4 - (goff % 4)) % 4;
      for (let p = 0; p < pad; p++) glyfW.u8(0);
      goff += pad;
    }
    loca.u32(goff);

    // GSUB (rand + calt); ignore variantPairs whose base fell out of usable set
    const gsubData = buildGsub(variantPairs);
    const feaOk = !!gsubData;

    let avgAdv = 0; for (const [a] of metrics) avgAdv += a;
    avgAdv = Math.round(avgAdv / Math.max(1, metrics.length));
    let firstCp = 0xFFFF, lastCp = 0;
    for (const e of cmapEntries) { if (e.cp < firstCp) firstCp = e.cp; if (e.cp > lastCp) lastCp = e.cp; }
    if (!cmapEntries.length) { firstCp = 0; lastCp = 0; }

    const tables = [
      { tag: 'head', data: buildHead(fontBBox[0], fontBBox[1], fontBBox[2], fontBBox[3], upm) },
      { tag: 'hhea', data: buildHhea(metrics, bboxes, upm) },
      { tag: 'maxp', data: buildMaxp(glyphOrder.length, maxPoints, maxContours) },
      { tag: 'OS/2', data: buildOS2(avgAdv, firstCp, lastCp, upm) },
      { tag: 'hmtx', data: buildHmtx(metrics) },
      { tag: 'cmap', data: buildCmap(cmapEntries) },
      { tag: 'loca', data: loca.out() },
      { tag: 'glyf', data: glyfW.out() },
      { tag: 'name', data: encodeName(family, style) },
      { tag: 'post', data: encodePost() },
    ];
    if (gsubData) tables.push({ tag: 'GSUB', data: gsubData });
    const ttfBytes = assembleSfnt(tables.map((t) => ({ tag: t.tag, data: t.data })), upm, glyphOrder.length);
    let woffBytes = null;
    try { woffBytes = await makeWoff(ttfBytes, tables); } catch (e) { woffBytes = null; }

    const slugFamily = slug(family), slugStyle = slug(style);
    const fileBase = `${slugFamily}-${slugStyle}`;
    const report = {
      ok: true, family, style, charset,
      requested: chars.length,
      total: stats.total,
      variant_glyphs: stats.variant_glyphs,
      chars_with_variants: stats.chars_with_variants,
      by_source: {
        hand: stats.hand, photo: stats.photo, ai: stats.ai, style: stats.style,
        component: stats.component, hybrid: stats.hybrid, fallback: stats.fallback,
      },
      skipped: stats.skipped,
      missing_count: missing.length,
      missing_preview: missing.slice(0, 60),
      missing_reasons: missingReasons,
      features: { rand: feaOk, calt: feaOk },
      style_fill: styleFill,
      style_engine: neuralReady && styleRefs.length ? 'neural_style' : 'heuristic_style',
      style_refs: styleRefs.length,
      neural_style: stats.neural_style,
      heuristic_style: stats.heuristic_style,
      file: `${fileBase}.ttf`,
      woff: woffBytes ? `${fileBase}.woff` : null,
      size: ttfBytes.byteLength,
      woff_size: woffBytes ? woffBytes.byteLength : null,
      built_at: Date.now() / 1000,
      glyph_count: glyphOrder.length,
    };
    return { report, ttf: ttfBytes, woff: woffBytes, tables };
  }

  // Yield helper usable from classic scripts.
  async function awaitYield() {
    if (typeof setTimeout === 'function') await new Promise((r) => setTimeout(r, 0));
  }

  const api = { Writer, checksum, slug, cleanUpm, cleanContours, encodeGlyf, buildCmap, buildGsub, assembleSfnt, makeWoff, buildFont, isCjk };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.InkFontBuilder = api;
})(typeof window !== 'undefined' ? window : globalThis);