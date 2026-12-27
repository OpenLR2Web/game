OpenLR2 Web v1.0.51 isolated preview

Publish this directory only at `/OpenLR2-Web/preview-v1.0.51/`. The page-relative service worker is scoped to this directory and uses the unique `openlr2-web-preview-v1.0.51` cache. Activation only removes older caches with the matching v1.0.51 preview prefix; it does not remove the root app or earlier preview caches.

This build uses IndexedDB `openlr2-web-fs-preview-v1.0.51` and localStorage proxy key `openlr2-web-preview-cors-proxy-template-v1.0.51`. They are distinct from root v1.0.41 and every earlier preview. Use a fresh browser profile and do not import an existing user database or private resources.

The FFmpeg source/relink bundle is available at `vendor/ffmpeg-source-bundle-v1.0.50.tar.gz`, same-host with the preview. It contains the corresponding upstream source archive, OpenLR2 wrappers/workers, license, provenance and build instructions; it has no test media. It is not included in service worker pre-cache. Vendor notices are retained.

This preview has not had actual-render verification. Try with your own local resources: (1) turn Song preview off, save, reload and relaunch; (2) change another launcher setting and Hi Speed, save and restart; (3) try a BMP/PNG BGA from a local chart; (4) compare the Gecko performance warning in a Firefox-family browser with Chromium or Safari.
