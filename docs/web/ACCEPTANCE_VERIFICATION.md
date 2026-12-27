# Web-port acceptance verification

Baseline: resolved Freebuff candidate `bb5d558c0ba19302d14c24b35cf0b6fa89fc231f` (merge parent `cba1b876b4a4e4daf89e51405dcca07a9f10d60d`). This report covers checks run in the current workspace. It does not treat source inspection or historical results as runtime proof.

## Pass/fail/unverified matrix

| Area | Status | Evidence / limit |
| --- | --- | --- |
| Web build | PASS | `tools/build_web.sh build-cmake-web /workspace/.tools/emsdk/emsdk_env.sh` completed, using the installed CMake binary directly through a temporary PATH shim and installed Ninja. Emscripten linked `openlr2.js`; generated site artifacts were removed from the source patch. Existing compiler warnings remain in upstream engine code. |
| Offline upstream check | PASS | `tools/check_upstream_merge.sh --offline` accepted the resolved candidate and documented web-port hooks. |
| Launcher settings defaults, validation, mapping and round trip | PASS (unit) | `tools/test_web_launcher.mjs`: 4 tests, including native config defaults/enums, XML settings/root/scene round trip, range and traversal validation, and native CP932 writer calls for both upstream configs. This is a harness test, not proof that every setting changed a rendered engine scene. |
| Local stock resource import | PASS (isolated storage harness) | The user-provided `LR2beta3-stock-resources-and-manual.zip` was imported by `LR2Storage.installLr2AssetsFromZip` in an isolated mock filesystem with network disabled. It extracted 360 files and satisfied the required asset sentinel checks. The browser file-picker flow was not exercised in this pass. No executable was launched. |
| Cold engine boot / actual skin rendering | UNVERIFIED | Stopped at the pre-launch screen. The available visible Chromium session has GPU disabled; no WebGL-capable runtime was available for this pass. |
| Japanese/spaced paths and archive traversal | PASS (unit) | Storage tests cover normalization of Japanese names/spaces and reject traversal. |
| CP932 configured root | PASS (unit) | A CP932-encoded config fixture with `LR2files/日本語 Path/` was decoded and indexed. |
| Direct-root and alternate jukebox roots | PASS (unit) | Scanner now reads all configured `jukebox/path` entries (including direct-root charts) rather than only subdirectories of `LR2files/BMS`. Silent synthetic BMS fixtures were found beneath both the default root and an alternate root containing spaces/Japanese text. |
| Exact table MD5 to chart path | PASS (unit) | Synthetic chart byte MD5s resolve to the correct indexed paths. Native table-folder generation and opening the matching chart in the original scene are UNVERIFIED. |
| Preview sample-rate, variable BPM, pitch clock, yielding budget | PASS (unit) | `tools/test_web_preview.mjs`: 5 deterministic tests for 44.1/48 kHz timing, pitch-adjusted position, variable BPM conversion, and bounded/yielding preview work. |
| Real preview audio, rapid-selection cancellation, browser audio clock | UNVERIFIED | No real browser audio playback path was exercised during this pass. Unit coverage is not an audio-device or race-condition runtime test. |
| 5K/7K/DP select → preview → play → result, play options, score, retry/replay | UNVERIFIED | Gameplay was not launched because WebGL is unavailable in the visible browser. This report makes no new end-to-end gameplay claim. |
| Keyboard/gamepad/arcade input | UNVERIFIED | No gameplay input device path was exercised. |
| Browser persistence across reload / native engine settings application | PARTIAL | Launcher harness verifies config round trips and calls the CP932 native writer. The browser import UI demonstrated persisted asset installation state. A full reload followed by native-engine readback of every setting was not performed. |
| Runtime frame/p95/long-task performance, Firefox | UNVERIFIED | No real gameplay frame measurements were made; Firefox is not available. Do not infer 120 FPS from unit or headless results. |
| Custom CORS template validation and persistence | PASS (unit) | Empty/off default; exactly one literal `{url}`; HTTPS/public host only; malformed, HTTP, credential, token-bearing and loopback templates rejected. Persistence was checked across fresh module instances using synthetic local storage. |
| Direct and custom-proxy public metadata routing | PASS (unit) | Local fetch stubs verified direct behavior when disabled, one-time URL encoding when enabled, no credentials/referrer/headers, and exclusion of loopback, secret-query and media-file targets from custom proxy routing. No external network was used. |
| CORS/network vs HTTP diagnostics | PASS (unit) | Synthetic fetch failures retain `CORS_OR_NETWORK`; HTTP 503 retains `HTTP_ERROR` and status. A failed configured proxy is not retried through an alternate route. |
| GitHub Pages project-subpath URLs | PASS (unit/local HTTP) | Asset/backend URL fixtures resolve beneath `/OpenLR2-Web/`; clean local copy returned HTTP 200 for the app shell, storage/launcher scripts, Emscripten JS/WASM/data, 7z WASM and font license. WASM served as `application/wasm`; Emscripten data served as `application/octet-stream`. |
| Pages Jekyll and isolation requirements | PASS (inspection) | The deploy tree has no underscore-prefixed files/directories, so `.nojekyll` is not required. The web build does not use Emscripten pthreads or `SharedArrayBuffer`; GitHub Pages COOP/COEP isolation headers are not required. |
| Accumulated tests and diff whitespace (v1.0.32) | PASS | `tools/test_web_launcher.mjs`, `tools/test_web_preview.mjs`, and `tools/test_web_storage.mjs`: 26 passed, 0 failed. `git diff --check HEAD` passed. |

## Change made in this pass

`LR2Storage.scanCharts()` now reads configured song roots from the native `LR2files/Config/config.xml` using Shift-JIS/CP932 decoding, normalizes and validates paths, deduplicates roots, and scans files directly under each root as well as nested directories. It falls back to `LR2files/BMS` when no usable configured root is present. This fixes missed charts in alternate launcher-configured roots and at the root itself, which otherwise prevented exact table MD5 matching.

The new test file `tools/test_web_storage.mjs` uses only synthetic silent charts and a local fake filesystem. No stock resource, font, song, skin, audio, or other private asset is included in the source patch.

The optional custom CORS setting is persisted in browser local storage, empty/off by default, and scoped to public metadata text fetches and explicit user-started public file downloads. It requires an HTTPS template with exactly one literal `{url}` placeholder and URL-encodes the public target exactly once. It sends no credentials, cookies, headers, or eligible local/private/chart/audio/executable targets to the custom proxy. The tests use stubbed synthetic cross-origin metadata and ZIP responses; no proxy or external endpoint was contacted. The optional local backend route remains available for eligible metadata when the user runs that backend.

## Public deployment and focused v1.0.32 verification

The audited clean browser build is published on the dedicated `gh-pages` branch at commit `b72b339a9c7ef54948a63e6ca387639bb927c3f6`. The v1.0.32 focused update reuses the existing preset archive URL and installer. The button is enabled without the optional local backend; it uses bounded direct browser transport by default, or the saved public-file proxy when explicitly configured. With a local backend available, the existing backend request path remains active. This is a user-triggered action; no actual archive.org asset was fetched in verification.

The deployed static tree contains no LR2 stock assets, chart/song packs, user imports, screenshots, credentials or logs. Retained third-party notices remain in the browser tree. No license claim is made here about the upstream engine.

Synthetic fixtures verified the exact archive preset's direct and configured-proxy routes, redirect rejection mode, cancellation and 128 MiB limit, then passed the bytes to `installLr2AssetsFromZip`; all three required sentinel paths passed. Local static HTTP UI inspection showed the preset button enabled without a backend. Unit tests verify the proxy does not affect enabled state; no actual remote download was clicked. Actual browser file-picker, remote CORS behavior, and full gameplay remain unverified.
