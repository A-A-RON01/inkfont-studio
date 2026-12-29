/* InkFont Studio — offline geometry & raster toolkit.
 * Pure JS ports of fontstudio.strokes / imaging helpers needed for fully
 * offline (no Python, no server) glyph creation on phones and the web.
 * Works in a plain <script> and in Node (module.exports when available).
 */
(function (root) {
  'use strict';

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const TAU = Math.PI * 2;

  function pressureFactor(p) {
    return clamp(0.55 + 0.9 * clamp(Number(p == null ? 0.5 : p), 0, 1), 0.38, 1.45);
  }

  const BRUSH_PRESETS = { pen: [1.16, 0.88, 1.0], brush: [1.48, 0.44, 1.0], marker: [1, 1, 1] };
  function brushDirFactor(t, brush) {
    if (!brush || brush === 'marker') return 1;
    const pr = BRUSH_PRESETS[brush] || BRUSH_PRESETS.pen;
    t = clamp(t, 0, 1);
    return clamp(pr[2] + (pr[0] - pr[2]) * Math.pow(1 - t, 3) + (pr[1] - pr[2]) * t * t, 0.25, 1.8);
  }

  function signedArea(poly) {
    let a = 0;
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const p = poly[i], q = poly[(i + 1) % n];
      a += p[0] * q[1] - q[0] * p[1];
    }
    return a * 0.5;
  }

  function bounds(contours) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, any = false;
    for (const c of contours || []) {
      for (const p of c || []) {
        if (!p || p.length < 2) continue;
        const x = Number(p[0]), y = Number(p[1]);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        any = true;
        if (x < x0) x0 = x;
        if (y < y0) y0 = y;
        if (x > x1) x1 = x;
        if (y > y1) y1 = y;
      }
    }
    return any ? [x0, y0, x1, y1] : null;
  }

  /* Exact port of fontstudio.strokes.stroke_to_polygon. */
  function strokeToPolygon(stroke) {
    const CAP = 6;
    const rawPts = Array.isArray(stroke && stroke.points) ? stroke.points.slice(0, 4096) : [];
    const pts = [];
    for (const p of rawPts) {
      if (!p || p.length < 2) continue;
      const x = Number(p[0]), y = Number(p[1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const pr = p.length > 2 && p[2] != null && Number.isFinite(Number(p[2])) ? clamp(Number(p[2]), 0, 1) : 0.5;
      pts.push([clamp(x, -5, 6), clamp(y, -5, 6), pr]);
    }
    const bw = Number(stroke && stroke.width);
    const base = Number.isFinite(bw) ? clamp(bw, 0.005, 0.4) : 0.07;
    const brush = stroke.brush || 'pen';
    if (!pts.length) return null;
    if (pts.length === 1) {
      const [x, y, pr] = pts[0];
      const hw = 0.5 * base * pressureFactor(pr) * brushDirFactor(0, brush);
      const poly = [];
      for (let k = 0; k < 20; k++) {
        const ang = -TAU * k / 20;
        poly.push([x + hw * Math.cos(ang), y + hw * Math.sin(ang)]);
      }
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

  function applyVariantTransform(contours, tr) {
    if (!tr || !contours) return contours || [];
    const num = (v, lo, hi, def) => { const n = Number(v); return Number.isFinite(n) ? clamp(n, lo, hi) : def; };
    const sx = num(tr.sx, 0.1, 5, 1);
    const sy = num(tr.sy, 0.1, 5, 1);
    const dx = num(tr.dx, -2, 2, 0);
    const dy = num(tr.dy, -2, 2, 0);
    const rot = num(tr.rot, -180, 180, 0) * Math.PI / 180;
    const c = Math.cos(rot), s = Math.sin(rot);
    const out = [];
    for (const contour of contours) {
      if (!Array.isArray(contour)) continue;
      const nc = [];
      for (const pt of contour) {
        if (!pt || pt.length < 2) continue;
        const rawX = Number(pt[0]), rawY = Number(pt[1]);
        if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) continue;
        const px = clamp(rawX, -20, 20), py = clamp(rawY, -20, 20);
        const x = (px - 0.5) * sx, y = (py - 0.5) * sy;
        nc.push([x * c - y * s + 0.5 + dx, x * s + y * c + 0.5 + dy]);
      }
      if (nc.length >= 2) out.push(nc);
    }
    return out;
  }

  function variantContours(v, withTransform) {
    if (!v) return [];
    let contours = null;
    if (Array.isArray(v.contours) && v.contours.length) contours = v.contours;
    else if (Array.isArray(v.strokes) && v.strokes.length) {
      contours = v.strokes.map((s) => strokeToPolygon(Object.assign({}, s, { brush: s.brush || v.brush || 'pen' }))).filter(Boolean);
    }
    if (!contours || !contours.length) return [];
    if (withTransform === false) return contours;
    return applyVariantTransform(contours, v.transform);
  }

  function fitContoursToBox(contours, box, padding) {
    const b = bounds(contours);
    if (!b) return [];
    const [x0, y0, x1, y1] = b;
    const w = Math.max(x1 - x0, 1e-6), h = Math.max(y1 - y0, 1e-6);
    const pad = padding || 0;
    const bx0 = box[0] + pad, by0 = box[1] + pad, bx1 = box[2] - pad, by1 = box[3] - pad;
    const bw = Math.max(bx1 - bx0, 1e-6), bh = Math.max(by1 - by0, 1e-6);
    const s = Math.min(bw / w, bh / h);
    const ox = bx0 + (bw - w * s) / 2 - x0 * s;
    const oy = by0 + (bh - h * s) / 2 - y0 * s;
    return contours.map((c) => c.map((p) => [p[0] * s + ox, p[1] * s + oy]));
  }

  /* ------------------------------ blur / otsu ----------------------------- */
  function gaussianKernel(sigma) {
    const radius = Math.max(1, Math.ceil(sigma * 3));
    const k = new Float32Array(radius * 2 + 1);
    let sum = 0;
    for (let i = -radius; i <= radius; i++) {
      const v = Math.exp(-(i * i) / (2 * sigma * sigma));
      k[i + radius] = v; sum += v;
    }
    for (let i = 0; i < k.length; i++) k[i] /= sum;
    return { k, radius };
  }

  function blurGray(src, w, h, sigma) {
    if (!(sigma > 0)) return Float32Array.from(src);
    const { k, radius } = gaussianKernel(sigma);
    const tmp = new Float32Array(w * h);
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let j = -radius; j <= radius; j++) {
          const xx = clamp(x + j, 0, w - 1);
          acc += src[row + xx] * k[j + radius];
        }
        tmp[row + x] = acc;
      }
    }
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let j = -radius; j <= radius; j++) {
          const yy = clamp(y + j, 0, h - 1);
          acc += tmp[yy * w + x] * k[j + radius];
        }
        out[y * w + x] = acc;
      }
    }
    return out;
  }

  /* Otsu threshold on a 0..255 array; returns the optimal threshold. */
  function otsu(hist, total) {
    let sum = 0;
    for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sumB = 0, wB = 0, best = 0, bestVar = -1;
    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (!wB) continue;
      const wF = total - wB;
      if (!wF) break;
      sumB += t * hist[t];
      const mB = sumB / wB;
      const mF = (sum - sumB) / wF;
      const between = wB * wF * (mB - mF) * (mB - mF);
      if (between > bestVar) { bestVar = between; best = t; }
    }
    return best;
  }

  /* ---------------------- binary mask helpers (Uint8) --------------------- */
  /* 8-connected component labelling. Returns {labels:Int32Array, comps:[{area,x0,y0,x1,y1}]}. */
  function connectedComponents(mask, w, h) {
    const labels = new Int32Array(w * h).fill(0);
    const comps = [null];
    const stack = new Int32Array(w * h);
    let next = 0;
    for (let y0 = 0; y0 < h; y0++) {
      for (let x0 = 0; x0 < w; x0++) {
        const idx = y0 * w + x0;
        if (!mask[idx] || labels[idx]) continue;
        next++;
        let sp = 0;
        stack[sp++] = idx;
        labels[idx] = next;
        let area = 0, bx0 = x0, by0 = y0, bx1 = x0, by1 = y0;
        while (sp) {
          const cur = stack[--sp];
          const cy = (cur / w) | 0, cx = cur - cy * w;
          area++;
          if (cx < bx0) bx0 = cx; if (cx > bx1) bx1 = cx;
          if (cy < by0) by0 = cy; if (cy > by1) by1 = cy;
          for (let dy = -1; dy <= 1; dy++) {
            const ny = cy + dy; if (ny < 0 || ny >= h) continue;
            for (let dx = -1; dx <= 1; dx++) {
              if (!dx && !dy) continue;
              const nx = cx + dx; if (nx < 0 || nx >= w) continue;
              const ni = ny * w + nx;
              if (mask[ni] && !labels[ni]) { labels[ni] = next; stack[sp++] = ni; }
            }
          }
        }
        comps.push({ area, x0: bx0, y0: by0, x1: bx1, y1: by1 });
      }
    }
    return { labels, comps, count: next };
  }

  /* Binary dilation with an elliptical structuring element of radius k. */
  function dilateEllipse(mask, w, h, k) {
    const out = new Uint8Array(w * h);
    const r = Math.max(1, k | 0);
    const offs = [];
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if ((dx * dx) / (r * r + 0.001) + (dy * dy) / (r * r + 0.001) <= 1.0) offs.push([dx, dy]);
      }
    }
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (!mask[y * w + x]) continue;
        for (const [dx, dy] of offs) {
          const nx = x + dx, ny = y + dy;
          if (nx >= 0 && nx < w && ny >= 0 && ny < h) out[ny * w + nx] = 1;
        }
      }
    }
    return out;
  }

  /* ------------------------- contour edge tracing ------------------------- */
  /* Trace foreground mask into closed loops using pixel-edge boundaries.
   * Output loops are in y-up normalised space; outers are clockwise (negative
   * signed area), holes counter-clockwise — the TrueType fill convention. */
  function traceBinaryMask(mask, w, h) {
    const nextMap = new Map();
    const addEdge = (x0, y0, x1, y1) => {
      const key = x0 + ',' + y0;
      let arr = nextMap.get(key);
      if (!arr) { arr = []; nextMap.set(key, arr); }
      arr.push([x1, y1]);
    };
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (!mask[y * w + x]) continue;
        if (y === 0 || !mask[(y - 1) * w + x]) addEdge(x, y, x + 1, y);                     // top
        if (x === w - 1 || !mask[y * w + x + 1]) addEdge(x + 1, y, x + 1, y + 1);           // right
        if (y === h - 1 || !mask[(y + 1) * w + x]) addEdge(x + 1, y + 1, x, y + 1);         // bottom
        if (x === 0 || !mask[y * w + x - 1]) addEdge(x, y + 1, x, y);                       // left
      }
    }
    const loops = [];
    // At ambiguous corners (diagonal touch) prefer turning right (y-down) to
    // hug the foreground pixel consistently.
    const pref = { '1,0': [0, 1], '0,1': [-1, 0], '-1,0': [0, -1], '0,-1': [1, 0] };
    while (nextMap.size) {
      const firstKey = nextMap.keys().next().value;
      const [sx, sy] = firstKey.split(',').map(Number);
      let cur = [sx, sy];
      let prevDir = null;
      const loop = [];
      let guard = 0;
      while (guard++ < 200000) {
        const key = cur[0] + ',' + cur[1];
        const arr = nextMap.get(key);
        if (!arr || !arr.length) break;
        let pickIdx = 0;
        if (arr.length > 1) {
          // choose the outgoing edge that is the right-most turn from incoming
          let bestScore = -Infinity;
          if (prevDir) {
            const r = pref[prevDir[0] + ',' + prevDir[1]];
            for (let i = 0; i < arr.length; i++) {
              const d = [arr[i][0] - cur[0], arr[i][1] - cur[1]];
              const score = (d[0] === r[0] && d[1] === r[1]) ? 3 : (d[0] * prevDir[0] + d[1] * prevDir[1]) > 0 ? 2 : 1;
              if (score > bestScore) { bestScore = score; pickIdx = i; }
            }
          } else {
            // start loops on outer edges where possible: prefer down-left? just pick 0
            pickIdx = 0;
          }
        }
        const nxt = arr.splice(pickIdx, 1)[0];
        if (!arr.length) nextMap.delete(key);
        loop.push([cur[0], cur[1]]);
        prevDir = [nxt[0] - cur[0], nxt[1] - cur[1]];
        cur = nxt;
        if (cur[0] === sx && cur[1] === sy) break;
      }
      if (loop.length >= 4) loops.push(loop);
    }
    // Convert to normalised y-up coordinates (dedupe consecutive equal points).
    const out = [];
    for (const raw of loops) {
      const pts = [];
      for (const [x, y] of raw) {
        const p = [x / w, 1 - y / h];
        const q = pts[pts.length - 1];
        if (!q || Math.abs(q[0] - p[0]) > 1e-9 || Math.abs(q[1] - p[1]) > 1e-9) pts.push(p);
      }
      if (pts.length >= 4 && Math.abs(pts[0][0] - pts[pts.length - 1][0]) < 1e-9 && Math.abs(pts[0][1] - pts[pts.length - 1][1]) < 1e-9) pts.pop();
      if (pts.length >= 3) out.push(pts);
    }
    return out;
  }

  /* Ramer–Douglas–Peucker for a closed polygon. */
  function simplifyClosed(pts, eps) {
    if (pts.length <= 4) return pts;
    const n = pts.length;
    // split at the farthest point from pts[0] for stable closed simplification
    let far = 1, farD = -1;
    for (let i = 1; i < n; i++) {
      const d = Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]);
      if (d > farD) { farD = d; far = i; }
    }
    const rdp = (arr, a, b, keep) => {
      const ax = arr[a][0], ay = arr[a][1], bx = arr[b][0], by = arr[b][1];
      const dx = bx - ax, dy = by - ay;
      const len2 = dx * dx + dy * dy || 1e-18;
      let idx = -1, maxD = -1;
      for (let i = a + 1; i < b; i++) {
        const t = ((arr[i][0] - ax) * dx + (arr[i][1] - ay) * dy) / len2;
        const tc = clamp(t, 0, 1);
        const d = Math.hypot(arr[i][0] - (ax + tc * dx), arr[i][1] - (ay + tc * dy));
        if (d > maxD) { maxD = d; idx = i; }
      }
      if (idx >= 0 && maxD > eps) { keep.add(idx); rdp(arr, a, idx, keep); rdp(arr, idx, b, keep); }
    };
    const keep = new Set([0, far]);
    rdp(pts, 0, far, keep);
    const tail = pts.slice(far).concat([pts[0]]);
    // indices in tail: 0..n-far ; map back into pts for the inner ones
    const local = new Set([0, tail.length - 1]);
    const rdpLocal = (arr, a, b) => {
      const ax = arr[a][0], ay = arr[a][1], bx = arr[b][0], by = arr[b][1];
      const dx = bx - ax, dy = by - ay;
      const len2 = dx * dx + dy * dy || 1e-18;
      let idx = -1, maxD = -1;
      for (let i = a + 1; i < b; i++) {
        const t = ((arr[i][0] - ax) * dx + (arr[i][1] - ay) * dy) / len2;
        const tc = clamp(t, 0, 1);
        const d = Math.hypot(arr[i][0] - (ax + tc * dx), arr[i][1] - (ay + tc * dy));
        if (d > maxD) { maxD = d; idx = i; }
      }
      if (idx >= 0 && maxD > eps) { local.add(idx); rdpLocal(arr, a, idx); rdpLocal(arr, idx, b); }
    };
    rdpLocal(tail, 0, tail.length - 1);
    for (let i = 1; i < tail.length - 1; i++) if (local.has(i)) keep.add(far + i);
    const kept = [];
    for (let i = 0; i < n; i++) if (keep.has(i)) kept.push(pts[i]);
    return kept;
  }

  function removeSpecks(mask, w, h, minArea) {
    const cc = connectedComponents(mask, w, h);
    let changed = false;
    for (let i = 1; i <= cc.count; i++) {
      if (cc.comps[i].area < minArea) {
        changed = true;
        const lbl = i;
        for (let j = 0; j < mask.length; j++) if (cc.labels[j] === lbl) mask[j] = 0;
      }
    }
    return changed;
  }

  /* Port of fontstudio.imaging.trace_tile (minus OpenCV approxPolyDP). */
  function traceTileGray(gray, w, h, pad) {
    if (w < 4 || h < 4) return [];
    const blur = blurGray(gray, w, h, 0.75);
    const hist = new Float64Array(256);
    for (let i = 0; i < w * h; i++) hist[clamp(Math.round(blur[i]), 0, 255)]++;
    const thr = otsu(hist, w * h);
    const mask = new Uint8Array(w * h);
    let ink = 0;
    for (let i = 0; i < w * h; i++) {
      if (blur[i] < thr) { mask[i] = 1; ink++; }
    }
    if (ink / (w * h) > 0.55) {
      ink = 0;
      for (let i = 0; i < w * h; i++) { mask[i] = mask[i] ? 0 : 1; if (mask[i]) ink++; }
    }
    if (!ink) return [];
    removeSpecks(mask, w, h, 8);
    const loops = traceBinaryMask(mask, w, h);
    if (!loops.length) return [];
    // pixel area per loop (abs), and simplify
    const areas = loops.map((pts) => {
      let a = 0;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i], q = pts[(i + 1) % pts.length];
        a += p[0] * q[1] - q[0] * p[1];
      }
      return Math.abs(a * 0.5) * w * h;
    });
    const maxArea = Math.max(...areas) || 1;
    const out = [];
    for (let i = 0; i < loops.length; i++) {
      if (areas[i] < Math.max(6, maxArea * 0.012)) continue;
      const pts = loops[i];
      let per = 0;
      for (let j = 0; j < pts.length; j++) {
        const p = pts[j], q = pts[(j + 1) % pts.length];
        per += Math.hypot(q[0] - p[0], q[1] - p[1]);
      }
      const eps = 0.0016 * per;
      let approx = simplifyClosed(pts, eps);
      if (approx.length < 3) continue;
      // orientation already matches TrueType; enforce in case of numeric drift
      const a = signedArea(approx);
      // Outer loops are the ones whose sign matches the majority; holes opposite.
      out.push({ pts: approx, a });
    }
    if (!out.length) return [];
    // Ensure outer clockwise (negative): loops with negative area stay, holes stay positive.
    // (Edge tracing already yields outer negative, holes positive in y-up.)
    let contours = out.map((o) => o.pts);
    const p = pad == null ? 0.04 : pad;
    return fitContoursToBox(contours, [p, p, 1 - p, 1 - p]);
  }

  /* ----------------------- contour → grayscale mask ----------------------- */
  /* Even-odd scanline fill of normalised contours into a Uint8 mask (0/255). */
  function rasterizeContours(contours, size) {
    const mask = new Uint8Array(size * size);
    const edges = [];
    for (const c of contours || []) {
      if (!c || c.length < 3) continue;
      for (let i = 0; i < c.length; i++) {
        const p = c[i], q = c[(i + 1) % c.length];
        const x0 = p[0] * (size - 1), y0 = (1 - p[1]) * (size - 1);
        const x1 = q[0] * (size - 1), y1 = (1 - q[1]) * (size - 1);
        if (Math.abs(y1 - y0) < 1e-12) continue;
        edges.push([x0, y0, x1, y1]);
      }
    }
    if (!edges.length) return mask;
    const xs = [];
    for (let y = 0; y < size; y++) {
      const sy = y + 0.5;
      xs.length = 0;
      for (const [x0, y0, x1, y1] of edges) {
        if ((y0 <= sy && y1 > sy) || (y1 <= sy && y0 > sy)) {
          xs.push(x0 + (sy - y0) * (x1 - x0) / (y1 - y0));
        }
      }
      if (!xs.length) continue;
      xs.sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const a = Math.max(0, Math.round(xs[i]));
        const b = Math.min(size - 1, Math.round(xs[i + 1]));
        for (let x = a; x <= b; x++) mask[y * size + x] = 255;
      }
    }
    return mask;
  }

  /* -------------------- exact Euclidean distance transform ----------------- */
  function edt1d(f, n, d, v, z) {
    const INF = 1e20;
    let k = 0;
    v[0] = 0; z[0] = -INF; z[1] = INF;
    for (let q = 1; q < n; q++) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k++;
      v[k] = q; z[k] = s; z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (z[k + 1] < q) k++;
      const dq = q - v[k];
      d[q] = dq * dq + f[v[k]];
    }
  }

  /* Squared distance to nearest zero pixel (f=0 where mask===0). */
  function edtSquared(zeroMask, w, h) {
    const INF = 1e12;
    const f = new Float64Array(Math.max(w, h));
    const d = new Float64Array(Math.max(w, h));
    const v = new Int32Array(Math.max(w, h));
    const z = new Float64Array(Math.max(w, h) + 1);
    const grid = new Float64Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) grid[y * w + x] = zeroMask[y * w + x] ? 0 : INF;
      // transform along rows (reuse arrays)
      for (let x = 0; x < w; x++) f[x] = grid[y * w + x];
      edt1d(f, w, d, v, z);
      for (let x = 0; x < w; x++) grid[y * w + x] = d[x];
    }
    for (let x = 0; x < w; x++) {
      for (let y = 0; y < h; y++) f[y] = grid[y * w + x];
      edt1d(f, h, d, v, z);
      for (let y = 0; y < h; y++) grid[y * w + x] = d[y];
    }
    return grid;
  }

  /* Distance to nearest foreground (mask != 0) pixel, for outside pixels. */
  function distanceOutside(mask, w, h) {
    const zero = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) zero[i] = mask[i] ? 0 : 1; // 1 where distance source absent
    // We want distance to foreground: treat foreground as zero cost.
    const source = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) source[i] = mask[i] ? 1 : 0;
    const g = edtSquared(source, w, h);
    const out = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) out[i] = Math.sqrt(g[i]);
    return out;
  }
  function distanceInside(mask, w, h) {
    const bg = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) bg[i] = mask[i] ? 0 : 1;
    const g = edtSquared(bg, w, h);
    const out = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) out[i] = Math.sqrt(g[i]);
    return out;
  }

  /* percentile of positive samples (linear interpolation, like numpy). */
  function percentile(arr, q) {
    if (!arr.length) return 0;
    const a = Float64Array.from(arr).sort();
    const pos = (a.length - 1) * q;
    const lo = Math.floor(pos), hi = Math.ceil(pos);
    if (lo === hi) return a[lo];
    return a[lo] + (a[hi] - a[lo]) * (pos - lo);
  }
  function median(arr) { return percentile(arr, 0.5); }
  function mean(arr) { let s = 0; for (const v of arr) s += v; return arr.length ? s / arr.length : 0; }
  function pstdev(arr) {
    const m = mean(arr);
    let s = 0; for (const v of arr) s += (v - m) * (v - m);
    return Math.sqrt(s / Math.max(1, arr.length));
  }

  /* Deterministic PRNG (mulberry32) + Box-Muller normal. */
  function rng32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function gaussianNoise(size, seed) {
    const rnd = rng32(seed);
    const out = new Float32Array(size * size);
    for (let i = 0; i < out.length; i += 2) {
      const u1 = Math.max(1e-9, rnd());
      const u2 = rnd();
      const r = Math.sqrt(-2 * Math.log(u1));
      out[i] = r * Math.cos(TAU * u2);
      out[i + 1] = r * Math.sin(TAU * u2);
    }
    return out;
  }
  function resizeBilinear(src, sw, sh, dw, dh) {
    const out = new Float32Array(dw * dh);
    for (let y = 0; y < dh; y++) {
      const fy = (y + 0.5) * sh / dh - 0.5;
      const y0 = clamp(Math.floor(fy), 0, sh - 1), y1 = clamp(y0 + 1, 0, sh - 1);
      const ty = clamp(fy - y0, 0, 1);
      for (let x = 0; x < dw; x++) {
        const fx = (x + 0.5) * sw / dw - 0.5;
        const x0 = clamp(Math.floor(fx), 0, sw - 1), x1 = clamp(x0 + 1, 0, sw - 1);
        const tx = clamp(fx - x0, 0, 1);
        const a = src[y0 * sw + x0] * (1 - tx) + src[y0 * sw + x1] * tx;
        const b = src[y1 * sw + x0] * (1 - tx) + src[y1 * sw + x1] * tx;
        out[y * dw + x] = a * (1 - ty) + b * ty;
      }
    }
    return out;
  }

  const api = {
    clamp, pressureFactor, brushDirFactor, signedArea, bounds,
    strokeToPolygon, applyVariantTransform, variantContours, fitContoursToBox,
    blurGray, otsu, connectedComponents, dilateEllipse,
    traceBinaryMask, simplifyClosed, removeSpecks, traceTileGray,
    rasterizeContours, edtSquared, distanceInside, distanceOutside,
    percentile, median, mean, pstdev, rng32, gaussianNoise, resizeBilinear,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.InkGeom = api;
})(typeof window !== 'undefined' ? window : globalThis);