globalThis.window = globalThis;
'use strict';
/* Node-level checks for the offline engine (run from pytest). */
const assert = require('assert');
const path = require('path');
const root = path.resolve(__dirname, '..', 'web', 'offline');
require(path.join(root, 'geom.js'));
require(path.join(root, 'font.js'));
require(path.join(root, 'charsets.js'));
const apiMod = require(path.join(root, 'api.js'));

const FB = globalThis.InkFontBuilder;
const G = globalThis.InkGeom;
const clean = apiMod.clean;

(async () => {
  // 1. cleanUpm bounds & buildFont honours upm
  assert.strictEqual(FB.cleanUpm(999999), 4096);
  assert.strictEqual(FB.cleanUpm(-5), 256);
  assert.strictEqual(FB.cleanUpm('abc'), 1000);

  const stroke = [
    { points: [[0.2, 0.2, 0.6], [0.5, 0.8, 0.9], [0.8, 0.85, 0.4]], width: 0.08, brush: 'pen' },
    { points: [[0.3, 0.5, 0.5], [0.7, 0.5, 0.5]], width: 0.06, brush: 'pen' },
  ];
  const project = {
    id: 'ptest01',
    name: '测试',
    settings: { upm: 2048, family: 'TestFamily', style: 'Regular', variants_per_char: 3 },
    glyphs: {
      永: { char: '永', variants: [{ id: 'v1', source: 'hand', strokes: stroke, contours: [], transform: null, brush: 'pen', width: 0.07 }] },
      A: {
        char: 'A',
        variants: [{
          id: 'v1', source: 'photo', strokes: [], brush: 'pen', width: 0.07,
          contours: [
            [[-50, -50], [50, 0], [0, 80]], // extreme coords to be clamped
            [[0.2, 0.2], [Number('NaN'), 0.4], [0.5, 'Infinity'], [0.7, 0.7]], // NaN/Inf dropped
          ],
          transform: { sx: 'Infinity', sy: 'abc', dx: 999, rot: -9999 },
        }],
      },
    },
  };
  const cleanG = G.variantContours(project.glyphs['A'].variants[0]);
  for (const c of cleanG) for (const [x, y] of c) {
    assert(Number.isFinite(x) && Number.isFinite(y), 'transformed contour coords must be finite');
  }

  const built2048 = await FB.buildFont(project, { custom_chars: '永A', include_fallback: false, allow_hybrid: false, style_fill: false }, null);
  assert(built2048.ttf && built2048.ttf.length > 200, 'TTF built');
  const b64_2048 = Buffer.from(built2048.ttf).toString('base64');

  project.settings.upm = 10; // clamped to 256
  const built256 = await FB.buildFont(project, { custom_chars: '永A', include_fallback: false, allow_hybrid: false, style_fill: false }, null);
  const b64_256 = Buffer.from(built256.ttf).toString('base64');

  // 2. Settings patch cleaning
  const base = { family: 'InkFont', style: 'Regular', upm: 1000, variants_per_char: 3, style_threshold: 0.42 };
  const sp = clean.cleanSettingsPatch({ style_threshold: 'oops', upm: -50, variants_per_char: 999, family: '测试\n家族' + 'x'.repeat(100) }, base);
  assert.strictEqual(sp.style_threshold, 0.42);
  assert.strictEqual(sp.upm, 256);
  assert.strictEqual(sp.variants_per_char, 8);
  assert(sp.family.length <= 64 && !sp.family.includes('\n'));

  // 3. Import payload sanitisation & round-trip build
  const malicious = {
    app: 'inkfont-studio', schema: 1,
    project: {
      id: 'attacker-chosen-id',
      name: '导入测试\n项目',
      settings: { family: 'F'.repeat(300), upm: -999999, variants_per_char: 500 },
      glyphs: {
        '永': {
          variants: [{
            id: 'v1', source: 'photo', width: 999, advance: 'NaN',
            strokes: [{ points: [[0.2, 0.3, 2], ['NaN', 0.5], [0.8, 0.7]], width: 'bad' }],
            contours: [[[-100, -100], [100, 0], [0, 100]]],
            transform: { sx: -50, dx: 1e9, rot: 'bad' },
          }],
        },
        'AB': { variants: [{ contours: [[[0, 0], [1, 0], [1, 1]]] }] },
        '\u0007': { variants: [{ contours: [[[0, 0], [1, 0], [1, 1]]] }] },
      },
    },
  };
  const imported = apiMod.importProjectFromPayload(malicious);
  assert.notStrictEqual(imported.id, 'attacker-chosen-id');
  assert.strictEqual(imported.name.includes('\n'), false);
  assert(imported.settings.family.length <= 64);
  assert.strictEqual(imported.settings.upm, 256);
  assert.strictEqual(imported.settings.variants_per_char, 8);
  assert(!('AB' in imported.glyphs) && !('\u0007' in imported.glyphs));
  assert('永' in imported.glyphs);
  const v0 = imported.glyphs['永'].variants[0];
  assert(v0.strokes[0].points.length === 2);
  assert(Number.isFinite(v0.advance) || v0.advance === null);
  for (const c of v0.contours) for (const [x, y] of c) assert(x >= -3 && x <= 4 && y >= -3 && y <= 4);

  const builtImported = await FB.buildFont(imported, { custom_chars: '永', include_fallback: false, allow_hybrid: false, style_fill: false }, null);
  assert(builtImported.ttf && builtImported.ttf.length > 200);

  // 4. cleanCustomChars limits & gridTiles guard
  assert.strictEqual(clean.cleanCustomChars(' A B\nC'), 'ABC');
  assert.strictEqual(clean.cleanCustomChars('汉'.repeat(50000)), '汉');
  const distinct20k1 = Array.from({ length: 20001 }, (_, i) => String.fromCodePoint(0x3400 + i)).join('');
  assert.throws(() => clean.cleanCustomChars(distinct20k1), /20000/);
  const Ocr = require(path.join(root, 'ocr.js'));
  assert.throws(() => Ocr.gridTiles(1000, 1000, 0, 5), /网格/);
  assert.throws(() => Ocr.gridTiles(1000, 1000, 100000, 100000), /网格/);
  assert.strictEqual(Ocr.gridTiles(1000, 1000, 10, 10, 0.05).length, 100);


  // Regression: pure coverage() honors charset and never treats charset as pid.
  const covObj = apiMod.coverage({ glyphs: {} }, 'gb2312', 200);
  assert(covObj.total > 6000, 'gb2312 total must be > 6000, got ' + covObj.total);
  assert.strictEqual(Array.from(covObj.next_unwritten).length, 200);
  assert(clean.cleanChar('/') === '/' && clean.cleanChar('%') === '%' && clean.cleanChar('永') === '永');
  assert(clean.cleanChar('\n') === null && clean.cleanChar('ab') === null);


  // Specimen Studio layout: vertical columns must never drop boundary characters,
  // column 0 must be rightmost, and stats must be self-consistent.
  const Tools = require(path.join(__dirname, '..', 'web', 'studio-tools.js'));
  const seq = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥';
  const txt = seq + '\n乾坤震巽坎离艮兑 空 格';
  const optsBase = { text: txt, em: 56, tracking: 2, lineHeight: 1.45, dir: 'v', paper: 'paper', random: true, fallback: true, markMissing: true, grid: false };
  const vres = Tools.computeSpecimenLayout(optsBase, { glyphs: {} });
  // Reading order: sort by x descending (rightmost column first), then topY ascending
  const inReadOrder = vres.items.slice().sort((a, b) => (Math.abs(b.x - a.x) > 2 ? b.x - a.x : a.topY - b.topY)).map(it => it.ch).join('');
  assert.strictEqual(inReadOrder, txt.replace(/\n/g, ''), 'vertical layout must preserve every character in right-to-left reading order');
  assert.strictEqual(vres.totalNonSpace, Array.from(txt.replace(/\s/g, '')).length);
  assert.strictEqual(vres.renderedCount + vres.missingCount, vres.totalNonSpace);
  for (const it of vres.items) if (it.isSpace) assert(!it.hasGlyph);
  const htxt = '永好学 A1 未写';
  const hres = Tools.computeSpecimenLayout({ ...optsBase, text: htxt, dir: 'h' }, { glyphs: {} });
  assert.strictEqual(hres.renderedCount + hres.missingCount, hres.totalNonSpace);

  process.stdout.write('__RESULT__' + JSON.stringify({ ttf2048: b64_2048, ttf256: b64_256 }) + '\n');
})().catch((e) => { console.error(e); process.exit(1); });
