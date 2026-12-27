# Compatibility matrix

Legend: **Verified** = observed in the browser build during this port's manual
verification; **Known difference** = expected/seen divergence from native;
**Upstream limitation** = already limited in upstream OpenLR2;
**Browser limitation** = platform constraint; **Unimplemented** = not built yet.

## Engine and rendering

| Area | Status | Notes |
|---|---|---|
| Real OpenLR2 engine execution | Verified | `LR2/Main.cpp` compiled as `openlr2_upstream_main`, called from `web_main.cpp`; original scenes render and run in WebAssembly. |
| LR2 Beta 3 asset auto-install | Verified | Archive download via backend proxy, progress display, ZIP validation/extraction, executable skipping, persistent storage, no re-download after reload. Manual ZIP import UI is implemented but was not exercised end to end in this pass. |
| Title screen and song select | Verified | Authentic LR2 UI, default LR2 skin, bitmap/DXA fonts, folder list and song list rendered in WebGL. |
| 640x480 LR2 skin coordinates | Verified | Canvas backbuffer is 640x480, scaled to the stage. |
| Gameplay screen and notes | Verified | Played `Life is PIANO [Another]`/Lunatic and an imported local 5-key BMS; note lanes, notes, combo, score, gauge and skin render correctly after fixing chroma-key discard. |
| Chroma-key transparency | Verified | LR2's global `SetTransColor(0,255,0)` is implemented as a shader discard. It now applies only when transparency is requested for that draw. |
| Autoplay scoring/judgment | Verified | Autoplay run reached AAA with score/combo/EX/judgment displays updating (e.g. 059940 score, 0966 combo). |
| Normal play result screen | Verified | Normal (non-autoplay) 5-key play with GREAT/GOOD hits reached the authentic LR2 `PLAY RESULT` screen: SCORE 025000, EX SCORE 0002, COMBO 0001/0004, GREAT 0001, POOR 0006, gauge graph and result skin drawn. |
| Normal play with zero hits | Upstream limitation | LR2 returns to song select without a result screen or score save when the player hits no note (`judgecount[3..5]` all zero); this is upstream `ProcE_Play` behaviour, confirmed in the browser. |
| Normal play score persistence | Verified | After a play (`PLAYCOUNT 00001`, `EXSCORE 00002/00008`, `MAXCOMBO 00001`, rank E) and a full page reload, song select still showed the same playcount, exscore, max combo and rank. |
| BMS keysound audio | Verified (partial) | Web Audio context running at 44.1 kHz; active voices confirmed with decoded durations 110 ms–2.5 s during autoplay; subjective audio output was not listened to in this headless environment. |
| BGM timing / audio-visual sync accuracy | Not measured | Needs native comparison with recorded inputs; no claim of 1:1 timing equivalence. |
| BGA playback | Candidate implementation, runtime not verified | Static BGA images use WebGL textures. The v1.0.46 candidate adds local browser-native video graphs with play/pause/seek/rate and frame upload; accepted codecs depend on browser capability and no rendered gameplay test has passed yet. |
| Courses, replay, skin select, key config UI | Not verified in browser | Upstream code is compiled and reachable; only select/play/config bootstrap paths were exercised in this pass. |
| DXA archives (`.dxa` fonts/images) | Verified | DXA outer/inner paths resolve through `web_fs`/`dxa.cpp`; default LR2 select/play/result skins load. |

## Input, timing and performance

| Area | Status | Notes |
|---|---|---|
| Keyboard input | Verified | Host key injection and DOM key handling feed the engine's DirectInput scan codes; Arrow keys, Enter, Space, Z and F (AUTOPLAY) are wired. |
| Key latching for short presses | Verified | Keydown sets a latched state consumed by the next engine poll so short taps are not lost; used for menu and gameplay input. |
| Gamepad / arcade controllers | Implemented, not verified | Gamepad API state is passed to `GetJoypadDirectInputState`; no physical controller was tested. |
| Pointer input | Implemented, not verified | Host mouse coordinates/buttons/wheel are forwarded; click/drag paths in LR2 were not systematically tested. |
| High-refresh frame pacing | Implemented mechanism, not measured | `ScreenFlip` awaits `requestAnimationFrame` via Asyncify; no artificial 60 FPS cap. Cloud preview browser throttling prevented a meaningful FPS measurement. |
| Audio latency / Web Audio unlock | Verified mechanism | AudioContext uses `latencyHint: 'interactive'` and resumes on pointer/key/touch; measured baseLatency 0.01 s in Chromium preview. |
| Asyncify blocking / main-thread work | Known difference | Single-threaded build: BMS loading and decoding run cooperatively/sequentially instead of worker threads; first load of a large song can pause frames compared with native threaded build. Song preview loading now yields to the browser between its parse and resource-load steps. Emscripten pthreads (SharedArrayBuffer + COOP/COEP) were evaluated but not enabled: they would require cross-origin isolation headers and would break static hosting/older browsers, so the single-threaded build remains the fallback. A debug performance overlay is available via ?debugperf=1 and reports per-frame ms and long tasks. |

## Filesystem, tables and downloads

| Area | Status | Notes |
|---|---|---|
| Persistent VFS (IndexedDB) | Verified | Assets, installed BMS packages (`Life is PIANO`, 598 files), imported local BMS folder, tables and score DB survived page reloads. |
| Engine database rescan | Verified | After fixing the web reload path, startup/opening folders inserts BMS folders/songs and native table folders. |
| Difficulty table add/parse (Satellite) | Verified | `https://stellabms.xyz/sl/table.html` parsed: 13 levels, 2623 charts, 13 courses. Chart lookup is by MD5/SHA-256 hash. |
| Native LR2 table folders | Verified | Generated 5 `.lr2folder` files under `TABLES`; the `TABLES` root opened in song select showing `Satellite / sl*` folders and 4 installed charts. |
| GingerRush lookup/download/extract/verify | Verified | MD5 `4023045d9134dfc47e953bc430e5ef07` resolved to `Life is PIANO.7z` (45 charts); package downloaded, extracted with 7z-wasm, installed under `LR2files/BMS/Life is PIANO/`, scanned incrementally and verified. |
| Per-chart table UI | Verified | Expandable Charts rows with individual Download buttons are rendered in the table modal. |
| GingerRush cancel / retry | Verified | With the package download request held, Cancel set status to `Cancelled`, aborted the request and left no `LR2files/BMS` folder or temp folder. Retry then downloaded, extracted, scanned and verified the chart (`Installed`, attempts 2). Fixed a bug where Retry reused the in-memory package cache even when the installed folder no longer existed. Cancel during the synchronous extraction/install step cannot stop files already being written; Retry then verifies the installed chart. |
| GingerRush queue retry-failed / duplicate skip | Implemented, not fully exercised | Queue controls and duplicate detection exist; only manual single-chart cancel/retry and install were run end to end. |
| Local BMS archive import | Verified (ZIP) | Imported `LocalImportTest.zip` (2 files: BMS + WAV) to `LR2files/BMS/LocalImportTest`; the engine scanned it and song select showed `Local Import Test Song`; normal play reached the result screen and saved a score. ZIP path fully verified; folder and 7z import paths are implemented but not separately exercised. |
| Backup | Verified | Backup button downloaded `openlr2-backup-*.zip` (46.0 KB; 49 files: `LR2files/Config`, `Database` incl. score DB, `Replay`, `SkinCustomize` files). Difficulty table files and `OPENLR2_TABLES.json` are included when present. Backup scope excludes installed LR2 assets and the `LR2files/BMS` song library. |
| Restore | Verified | Deleted `player.db`, `song.db` and `config.xml` in the VFS, then restored the backup through the Restore file picker. Modal reported 49 files restored; `player.db` and `config.xml` SHA-256 hashes matched the backup; restored files were still present after a full page reload. |
| Storage quota handling | Implemented reporting, not stress tested | Quota errors surface to the user; large multi-gigabyte libraries were not tested. |
| Offline PWA shell | Verified (start) | After one online load, with browser network set offline, the service worker cache served the app shell (19 files), `/api/health` was unavailable (`backendAvailable=false`), installed assets loaded from IndexedDB, and the engine started and reached song select. Offline gameplay after that start was not separately played in this pass. |
| Static hosting without backend | Supported with limits | Manual import remains. The preset archive ZIP uses direct browser transport or the explicitly saved public-file proxy. GingerRush package download still needs `/api/proxy`; table sources need CORS or the optional proxy. |

## Upstream limitations carried over

- `LR2IR` online ranking and IR score sending are disabled in the browser build (no network/thread backend); upstream OpenLR2 already depends on external IR services.
- Normal play with zero notes hit returns directly to song select without result screen or score save (upstream `ProcE_Play`).
- `LR2files/CustomFolder/TABLES` entries come from generated `.lr2folder` command queries; only installed charts appear in those native folders, while the browser table modal lists all entries and their installed/missing counts.
- Folder list wraps around cyclically in song select; this is upstream list rendering (modulo list count) and was left as-is.
- LR2's legacy Windows-only APIs (DirectInput, DirectShow/MCI and MIDI input) are not available in browsers; the v1.0.46 candidate maps local BGA video files to HTML video rather than DirectShow.

## Not yet verified / next checks

- Side-by-side timing and judgment boundary comparison with native OpenLR2 using identical charts and recorded inputs.
- Course mode, replay save/load/playback consistency, skin selection, key configuration editing and ranking-less score saving details.
- Song preview loading is synchronous on the web (no worker threads) but now yields to the browser between its parse and resource-load steps so it cannot freeze the UI/gameplay for the whole duration; true background-thread execution would require Emscripten pthreads (SharedArrayBuffer + COOP/COEP). Audio output was not verified in this headless environment.
- Rendered BGA image/video layering, codec/container support, and multi-lane 7/10/14-key gameplay.
- Long-session performance at 120/144/165/180 Hz and under large libraries or concurrent downloads.
- Batch GingerRush level/table download flows, folder import, manual asset ZIP import and offline gameplay after offline start.
