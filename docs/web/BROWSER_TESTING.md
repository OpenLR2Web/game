# Reproducible browser testing

The supported browser entry point is `tools/test_browser.sh`. It generates the
original deterministic geometry/silence fixture ZIP, then rebuilds the
native WebAssembly app through the repository's existing `tools/build_web.sh`,
run of `tools/test_web_*.mjs` and `tools/test_*table*.mjs`, then serves
`web/site` locally and drives it in Chromium with WebGL2.
The smoke route includes a fresh launcher/import, native database scan and song
wheel, select-canvas sampling, settings persistence, 5-key gameplay, screenshot
capture, reload, and corrupt-database rejection. A failure exits nonzero and
writes stage, browser console, screenshots, build output, and a JSON summary to
the results directory.
The launcher check also verifies Preview Off → On → Off survives immediate
reloads without an Apply action.

## Requirements

- Emscripten SDK **7.0.5** (`emcmake`, `emcc` on `PATH`, or an environment file
  at `/tmp/emsdk/emsdk_env.sh`)
- CMake 3.29+, Ninja, Node.js 20+, and Python 3.11+
- Host `ffmpeg` executable for generated PCM regression fixtures
- Python packages: `playwright`, `Pillow`, and `numpy`; a sandbox capable of
  launching Chromium with WebGL2. The runner explicitly requests
  `chromium_sandbox=True`; it never adds `--no-sandbox`.
- A locally generated synthetic LR2 fixture ZIP. Use self-authored geometry,
  silent WAVs, native skin files, and synthetic BMS only. Do not fetch a chart
  archive or copy stock music/skins into the fixture. The existing native smoke
  inserts its two silent charts itself.

Example after installing the documented tools:

```sh
EMSDK_ENV="$HOME/emsdk/emsdk_env.sh" \
  tools/test_browser.sh "" ./browser-smoke-results
```

`tools/generate_browser_fixture.py` authors native LR2 geometry skin CSVs,
flat color BMP geometry, `keyconfig_def.xml`, `LR2files/Sound/lr2/decide.wav`,
and silent
`LR2files/Bgm/LR2 ver sta/select.wav`,
`LR2files/Bgm/LR2 ver sta/decide.wav`, and
`LR2files/Sound/lr2.lr2ss` entries expected by the native smoke. The script
under `LR2files/Theme/BrowserFixture`. The script checks ZIP integrity and
then lets the application validate the paths. It does not download assets.

`tools/smoke_web.py` can also be run directly for focused profiles. It captures
`result.json`, console logs, and screenshots on failure. `--play 5` and
`--menu-tests` exercise native scenes. `--preview-stress` adds a generated
silent BMS preview and checks actual Chromium canvas frames and preview
cancellation. Node-only checks remain available with:

```sh
node --test tools/test_web_*.mjs
python3 tools/test_preview_fixture.py
```

`tools/test_preview_fixture.py` runs in the same one-command pipeline and checks
the isolated Pages fixture using the v1.0.52 source version. The fixture ZIP
test checks deterministic bytes and confirms the archive's removable wrapper
keeps the required `LR2files/` paths after import.

## CI scope

The branch-scoped Ubuntu 22.04 GitHub Actions job runs this complete pipeline,
including synthetic ZIP generation, clean Emscripten 7.0.5 build, Node and
preview utility regressions, sandboxed Chromium WebGL2, and native gameplay.
It uploads build, browser, logs, and screenshots on every run.

## Difficulty-table Play coverage

On the feature branch the one-command runner detects
`tools/test_native_table_download.mjs` and adds `--table-play`. The browser
smoke intercepts the table catalog with two synthetic metadata records and
serves generated ZIPs from loopback. It drives the native TABLES wheel through
Cancel, a wrong-chart MD5 rejection, a matching silent BMS import, automatic
native resume, and a browser reload that verifies the imported file and MD5.
No chart package is requested from a public host.
