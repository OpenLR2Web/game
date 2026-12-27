# OpenLR2 Web

This is a browser port of [OpenLR2](https://github.com/GOMazk/OpenLR2). It runs the
original OpenLR2 C++ engine compiled to WebAssembly with Emscripten. Gameplay,
skins, scoring, song select, result screens and configuration are still the
upstream OpenLR2 code. The browser layer provides DxLib, FMOD, filesystem and
input compatibility, plus asset installation, difficulty tables and GingerRush
downloads.

Proprietary LR2 Beta 3 assets are **not** included in this repository. The app
downloads the original `LR2_100201.zip` from the Internet Archive on first
launch, after the user approves, and stores the extracted assets in the browser.

## Features

- Original OpenLR2 engine in WebAssembly with WebGL rendering and the LR2
  640x480 skin coordinate system.
- Automatic LR2 Beta 3 asset installation from
  `https://web.archive.org/web/20250124085742/http://www.dream-pro.info/~lavalse/LR2_100201.zip`
  with progress display, ZIP integrity checks, safe extraction, legacy Japanese
  filename handling, Windows executable skipping, persistent storage and manual
  ZIP import fallback.
- Persistent virtual filesystem in IndexedDB (`/persist`): assets, BMS library,
  skins, difficulty tables, profiles, score databases, replays and caches.
- Native LR2 music select, gameplay, result, course, skin and configuration
  screens. No HTML replacement for the game screens.
- BMS difficulty table manager: add by URL or import JSON, update, remove,
  inspect levels/charts/courses, download missing charts individually or by
  level, and export installed charts to native LR2 `.lr2folder` folders under
  `TABLES`.
- GingerRush provider: lookup by chart MD5, queue, progress, cancel, retry,
  duplicate detection, safe 7z extraction, installation to `LR2files/BMS/`,
  incremental MD5 scan and verification that the requested chart is present.
- Backup and restore of user data, local BMS folder/archive import.
- PWA manifest and service worker for offline app-shell loading.

## Repository layout

```
LR2/                     Upstream OpenLR2 engine (minimal guarded changes, see UPSTREAM_MODIFICATIONS.md)
web/CMakeLists.txt       Emscripten build of the engine + platform layer
web/platform/            DxLib 3.25a compatibility, WebGL, Web Audio/FMOD bridge,
                         case-insensitive VFS + DXA archive support, web main()
web/site/                Static application shell (HTML/CSS/JS + built WASM artifacts)
web/site/js/             storage, input, audio, tables, GingerRush, app shell
web/backend/server.mjs   Optional static server + streaming CORS proxy (Node 18+, no dependencies)
tools/build_web.sh       Reproducible Emscripten build and artifact copy
tools/check_upstream_merge.sh  Automated upstream merge compatibility check
docs/web/                This guide, upstream modification list, compatibility matrix
```

## Build

Requirements:

- Emscripten SDK (tested with 7.0.5) on `PATH` or at `/tmp/emsdk/emsdk_env.sh`
- CMake 3.29 or newer
- Ninja
- Python 3

```sh
git clone <this fork>
cd OpenLR2-Web
source /path/to/emsdk/emsdk_env.sh
python3 -m pip install cmake ninja   # if not installed
tools/build_web.sh
```

`tools/build_web.sh [build-dir] [emsdk-env-script]` runs `emcmake cmake` into
`build-web`, builds `openlr2.js`, `openlr2.wasm` and `openlr2.data`, and copies
them into `web/site/`. Output artifacts are build outputs; CI uploads them and
they do not need to be committed.

The Emscripten flags are in `web/CMakeLists.txt`: single-threaded build with
Asyncify (main loop yields to `requestAnimationFrame`), WebGL 1/2 minimum/maximum
selection, 256 MB initial memory with growth, and `openlr2.js` as a modular
factory (`createOpenLR2`). The upstream `main()` is compiled as
`openlr2_upstream_main`; `web/platform/src/web_main.cpp` sets up `/persist`,
bootstraps `config.xml` and score databases, then calls the upstream entry point.

## Run locally

The optional backend serves `web/site/` and provides the proxy needed for
Internet Archive, GingerRush/Pixeldrain and table URLs that lack CORS headers:

```sh
cd web/backend
PORT=8080 HOST=0.0.0.0 node server.mjs
# open http://localhost:8080/
```

The backend uses only Node.js built-in modules. It streams responses, has an
SSRF guard (public IPs only), follows bounded redirects and never runs gameplay.
Without the backend, static hosting still works for the app itself and for
same-origin/table URLs with CORS. The preset archive.org action and other
user-entered public ZIP downloads use the browser transport on static hosting;
GingerRush package downloads still need the optional local backend. A configured custom CORS proxy can be
used for eligible public table/GingerRush metadata and for public files only
when a user enters a URL and explicitly starts the download. The manual ZIP
import fallback remains available.

### Optional metadata and public-file CORS proxy

The Settings panel has an optional custom CORS proxy template for public table
and metadata text requests, plus public file downloads that a user explicitly
starts from the boot ZIP installer, the preset archive.org action, or the
Import files panel. The preset archive.org action uses the optional local
backend when available and the same bounded browser transport on static
hosting. The template
is empty/off by default, so browser requests go directly to their source.
Saving a custom template is explicit opt-in and the browser uses it only for
eligible public HTTP(S) metadata URLs or user-entered public file URLs. The
required format is
an HTTPS URL containing exactly one literal `{url}` placeholder, for example:

```text
https://proxy.example/fetch?url={url}
```

OpenLR2 replaces `{url}` with `encodeURIComponent(targetUrl)` exactly once.
The generic public-file action is user-initiated, capped at 128 MiB in the
boot ZIP installer and 256 MiB in Import files, and can be cancelled. Its URL
must be HTTP(S), public, and free of credentials and secret query/path
parameters. Known chart, audio, and executable file extensions are rejected.
Requests omit cookies and credentials and send no headers. Imported local
files are not routed through this template.
A failed configured-proxy request is reported as a CORS/network error and is
not silently retried through another proxy. HTTP status failures retain their
status code. Browsers cannot distinguish a CORS denial from all network
failures, so the diagnostic asks users to check both the source and its CORS
response headers.

Browsers may block cross-origin requests. A reputable site-scoped CORS
extension may help for trusted sources, but disabling CORS broadly is risky:
restrict it to this app and necessary origins, disable it after use, and never
enable it globally or on logged-in sites. Prefer a trusted user-configured
proxy or a source that already sends correct CORS headers. This feature is not
for bypassing network or environment access restrictions and must not be used
to proxy protected music or other private content.

### Static hosting / GitHub Pages

`web/site/` is a static site. Serve it with any static host, or publish it with
GitHub Pages under a repository subpath (all asset URLs are relative). Note that
`web/backend` is not available on pure static hosting; configure an equivalent
proxy at `/api/proxy` if automatic asset download and GingerRush downloads are
needed. Manual ZIP import and local table JSON import always work without a
backend. Run `tools/build_web.sh` before publishing; `.github/workflows/web.yml`
builds and uploads `web/site` as an artifact, and can be extended to deploy to
Pages.

## Using the app

1. On first launch click **Download + install from archive.org** and wait for the
   progress indicator, then click **START OPENLR2**. If the download is blocked,
   use **Import LR2_100201.zip manually...**.
2. Advance the LR2 title screen with any key. The original LR2 song select
   appears. Arrow keys move, Enter opens folders/decides, Space opens play
   options, Escape/Backspace returns. Default gameplay keys are the classic LR2
   layout (Z/S/X/D/C/F, plus lane/scratch mappings from `keyconfig_def.xml`).
   Keyboard, gamepad (Gamepad API) and pointer input are forwarded to the
   engine.
3. Click **Tables**, paste a table URL (for example
   `https://stellabms.xyz/sl/table.html`), and add it. Open **Charts** on a level
   to see individual charts and download one, or use **Download missing** /
   **Download missing via GingerRush** for a level or table. The table is written
   as native LR2 custom folders in `LR2files/CustomFolder/TABLES/` and appears
   under the `TABLES` root folder in song select.
4. Click **Downloads** to see the GingerRush queue. Cancelled or failed items can
   be retried. New files are extracted into `LR2files/BMS/<package>/`, hashed
   incrementally, installed, and verified by MD5. The engine reloads a song
   folder when it is opened, so go back and reopen `BMS` or `TABLES` to see new
   songs; **Reload game** restarts the engine if needed.
5. **Import BMS** imports a local folder or ZIP archive (ZIP was verified end to end;
   folder and 7z paths are implemented). **Backup** / **Restore** export and import
   user data: configuration, score databases, replays, ghost data, skin
   customizations and difficulty table folders/list. The backup does **not**
   contain the installed LR2 assets or the `LR2files/BMS` song library, because
   those are large; keep your source archives for local BMS songs. **Fullscreen**
   requests browser fullscreen and keeps the LR2 aspect ratio.

### Difficulty table support

`web/site/js/tables.js` supports table HTML pages with
`<meta name="bmstable" content="header.json">`, header JSON, and grouped or flat
data JSON using MD5 and/or SHA-256 chart identifiers. Levels, names, symbols and
course definitions are read from the header/data. Installed charts are matched
by hash (never by title). Level and table folders are generated as CP932
`.lr2folder` files with `#COMMAND song.hash IN (...)`. Download URLs from table
entries are recognized, and missing charts can be routed to the configured
provider (GingerRush).

### GingerRush provider

`web/site/js/gingerrush.js` registers a `gingerrush` provider behind the common
provider interface (`provider({ entries, signal, onProgress })`). It uses the
real package lookup endpoint `https://gingerrush.com/download/package/{md5}`
and downloads the returned package URL through the streaming proxy. Packages are
extracted in the browser with the vendored 7z-wasm/fflate libraries, then
installed atomically into persistent storage, scanned, verified by chart MD5,
and reported in the queue. Requests are made one at a time to avoid hammering
the service; respect GingerRush's usage terms when using this integration.

## Persistence and storage

`/persist` is a MEMFS directory mirrored to IndexedDB `openlr2-web-fs` (store
`files`). On startup the files are loaded into MEMFS; the app periodically and
after significant actions syncs changed, added and removed files in batches.
The engine's own SQLite databases (`LR2files/Database/song.db`, score databases
under `LR2files/Database/Score/`) live in `/persist`, so scores and replays
survive reloads. The library hash cache is stored in
`LR2files/.openlr2-web/chart-hashes.json`. Large song libraries are streamed
from the filesystem and scanned incrementally; the whole library is never
fetch-decoded into one array.

Storage quota: if IndexedDB quota is exceeded, the operation reports an error
instead of silently dropping data. Use **Backup** to export user data and keep
a copy outside the browser; BMS songs are not part of the backup and must be
kept as archives or re-downloaded. Clearing site data removes installed assets
and songs; the app then downloads assets again or accepts manual import.

## Versioning and releases

Current version is in `web/site/version.json`. The service worker cache name in
`web/site/sw.js` must be bumped with `version.json` when app files change.
Release artifacts are the contents of `web/site/` (produced by
`tools/build_web.sh` or the CI web workflow). Native Windows/Linux CMake builds
are unaffected by the web additions.

## Verification and limitations

See [COMPATIBILITY_MATRIX.md](COMPATIBILITY_MATRIX.md) for what was verified in
the browser against upstream code, known differences, browser limitations and
items not yet verified. See [UPSTREAM_MODIFICATIONS.md](UPSTREAM_MODIFICATIONS.md)
for every modified upstream file and the reason for each change.

## License and assets

The OpenLR2 source license is unchanged. LR2 Beta 3 binaries and data are not
redistributed by this project; users download the original archive from the
Internet Archive or import their own copy. Vendored third-party browser
libraries keep their own license files in `web/site/vendor/`.
