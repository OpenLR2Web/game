// OpenLR2 Web service worker: static app-shell caching for offline play.
// Bump CACHE_NAME together with version.json when app files change.
const CACHE_PREFIX = 'openlr2-web-preview-v1.0.56-';
const CACHE_NAME = CACHE_PREFIX + '1.0.56-preview';
const ROOT_CACHE_PREFIX = 'openlr2-web-';
const PREVIEW_CACHE_PREFIX = 'openlr2-web-preview-';
const ASSETS = [
  './',
  'index.html',
  'manifest.webmanifest',
  'icon.svg',
  'version.json',
  'css/lr2.css',
  'js/app.js?v=1.0.56-preview',
  'js/perf.js',
  'js/input.js',
  'js/audio.js',
  'js/movie.js?v=1.0.56-preview',
  'js/legacy_mpeg_decoder.js?v=1.0.56-preview',
  'js/legacy_mpeg_decoder.wasm?v=1.0.56-preview',
  'js/legacy_mpeg_worker.js?v=1.0.56-preview',
  'js/legacy_av_decoder.js?v=1.0.56-preview',
  'js/legacy_av_decoder.wasm?v=1.0.56-preview',
  'js/legacy_av_worker.js?v=1.0.56-preview',
  'js/legacy_audio_worker.js?v=1.0.56-preview',
  'js/md5.js',
  'js/storage.js?v=1.0.56-preview',
  'js/launcher.js?v=1.0.56-preview',
  'js/tables.js',
  'js/gingerrush.js?v=1.0.56-preview',
  'vendor/fflate.js',
  'vendor/7z-wasm.js',
  'vendor/7z-wasm.wasm',
  'vendor/ffmpeg.LICENSE.txt',
  'vendor/ffmpeg-source.txt',
  'openlr2.js?v=1.0.56-preview',
  'openlr2.wasm?v=1.0.56-preview',
  'openlr2.data?v=1.0.56-preview',
];

self.addEventListener('install', function (event) {
  // Install only after the complete shell, including the version-matched
  // loader/WASM/data trio, is cached. A failed install leaves the current
  // worker and its cache active.
  event.waitUntil(caches.open(CACHE_NAME).then(function (cache) {
    return cache.addAll(ASSETS);
  }));
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME; })
        .map(function (k) { return caches.delete(k); }));
    })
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
