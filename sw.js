// OpenLR2 Web service worker: static app-shell caching for offline play.
// Bump CACHE_NAME together with version.json when app files change.
const CACHE_NAME = 'openlr2-web-1.0.39';
const ROOT_CACHE_PREFIX = 'openlr2-web-';
const PREVIEW_CACHE_PREFIX = 'openlr2-web-preview-';
const ASSETS = [
  './',
  'index.html',
  'manifest.webmanifest',
  'icon.svg',
  'version.json',
  'css/lr2.css',
  'js/app.js',
  'js/perf.js',
  'js/input.js',
  'js/audio.js',
  'js/md5.js',
  'js/storage.js',
  'js/launcher.js',
  'js/tables.js',
  'js/gingerrush.js',
  'vendor/fflate.js',
  'vendor/7z-wasm.js',
  'vendor/7z-wasm.wasm',
  'openlr2.js',
  'openlr2.wasm',
  'openlr2.data',
];

self.addEventListener('install', function (event) {
  // Do not block activation on precaching the whole app shell; cache in the
  // background so the first load can show the UI without waiting for every
  // large artifact to be stored.
  event.waitUntil(self.skipWaiting());
  caches.open(CACHE_NAME).then(function (cache) {
    return cache.addAll(ASSETS);
  }).catch(function () {
    // Some hosts may not serve every optional file; the fetch handler still
    // caches files as they are requested.
  });
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k.startsWith(ROOT_CACHE_PREFIX) && !k.startsWith(PREVIEW_CACHE_PREFIX) && k !== CACHE_NAME; })
        .map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const apiPath = new URL('api/', self.registration.scope).pathname;
  if (url.pathname.indexOf(apiPath) === 0) return;
  // Network first so updated app files load when online; cache fallback
  // allows the game to start and run offline after one successful load.
  event.respondWith(
    fetch(req).then(function (resp) {
      if (resp && resp.ok && resp.type === 'basic') {
        const copy = resp.clone();
        caches.open(CACHE_NAME).then(function (cache) { cache.put(req, copy); });
      }
      return resp;
    }).catch(function () {
      return caches.match(req).then(function (hit) {
        if (hit) return hit;
        if (req.mode === 'navigate') return caches.match('index.html');
        return new Response('', { status: 504, statusText: 'Offline' });
      });
    })
  );
});
