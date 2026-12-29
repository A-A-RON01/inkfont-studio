/* InkFont Studio service worker.
 * - In server mode, app-shell assets are cache-first; /api/* always network.
 * - In fully offline mode (?offline=1 / installed PWA), all engine assets
 *   (JS modules, full IDS table, ONNX OCR model, ORT WASM runtime) are
 *   precached so the app keeps working with the network completely off.
 */
const CACHE = 'inkfont-shell-v11';
const ASSETS = [
  './', './index.html', './styles.css', './i18n-data.js', './i18n.js', './app.js',
  './studio-tools.js', './manifest.webmanifest',
  './icons/favicon.png', './icons/icon-192.png', './icons/icon-512.png',
  './icons/icon-maskable-512.png', './icons/apple-touch-icon.png',
  './offline/charsets.js', './offline/geom.js', './offline/ids.js',
  './offline/style.js', './offline/font.js', './offline/ocr.js', './offline/api.js',
  './offline/ids.tsv', './offline/ids_sample.tsv',
  './offline/THIRD_PARTY_NOTICES.md', './offline/IDS_NOTICE.md',
  './offline/ocr/keys.txt', './offline/ocr/rec.onnx', './offline/models/style_transfer.onnx',
  './offline/ocr/vendor/ort.wasm.min.js', './offline/ocr/vendor/ort-wasm-simd-threaded.wasm',
  './offline/ocr/vendor/ort-wasm-simd-threaded.mjs',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // Fetch each asset separately: one optional/failed asset must not abort
    // the whole install; the app shell + engine assets are cached in parallel.
    await Promise.all(ASSETS.map(async (url) => {
      try {
        const res = await fetch(url, { cache: 'reload' });
        if (res && res.ok) await cache.put(url, res);
      } catch (e) { /* ignore individual misses */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return; // dynamic API/font responses never cached
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      try {
        const res = await fetch(req);
        if (res && res.ok) cache.put('./index.html', res.clone());
        return res;
      } catch (e) {
        return (await cache.match('./index.html')) || (await cache.match('./')) || Response.error();
      }
    })());
    return;
  }
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // Strip query string so blob/data are unaffected and cache lookups match.
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    try {
      const res = await fetch(req);
      if (res && res.ok && res.type === 'basic') {
        cache.put(req, res.clone());
      }
      return res;
    } catch (e) {
      return Response.error();
    }
  })());
});
