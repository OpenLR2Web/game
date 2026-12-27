# Reproducible browser testing

The supported browser entry point is `tools/test_browser.sh`. It rebuilds the
native WebAssembly app through the repository's existing `tools/build_web.sh`,
run of `tools/test_web_*.mjs` and `tools/test_*table*.mjs`, then serves
`web/site` locally and drives it in Chromium with WebGL2.
The smoke route includes a fresh launcher/import, native database scan and song
wheel, preview stress, settings/menu persistence, 5-key gameplay, screenshot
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

Example after installing the documented tools and preparing the fixture:

```sh
EMSDK_ENV="$HOME/emsdk/emsdk_env.sh" \
  tools/test_browser.sh ./synthetic-lr2-fixture.zip ./browser-smoke-results
```

The fixture must include native `select.csv`, `keyconfig_def.xml`, and
`LR2files/Sound/lr2/decide.wav`, plus the geometry skin/theme and silent
`LR2files/Bgm/LR2 ver sta/select.wav`,
`LR2files/Bgm/LR2 ver sta/decide.wav`, and
`LR2files/Sound/lr2.lr2ss` entries expected by the native smoke. The script
checks ZIP integrity and that a native select skin exists, then lets the
application validate the remaining paths. Its fixture archive is input data;
the test runner does not download assets.

`tools/smoke_web.py` can also be run directly for focused profiles. It captures
`result.json`, console logs, and screenshots on failure. `--play 5` and
`--menu-tests` exercise native scenes. `--preview-stress` uses a generated
silent BMS chart and checks actual Chromium canvas frames and preview
cancellation. Node-only checks remain available with:

```sh
node --test tools/test_web_*.mjs
python3 tools/test_preview_fixture.py
```

`tools/test_preview_fixture.py` remains a separate utility check. Its isolated
Pages fixture currently has v1.0.50 cache/version anchors while this source
branch is v1.0.52, so that one helper test fails against this checkout and is
not included in the browser entry point.

## CI scope

The branch-scoped Ubuntu 22.04 GitHub Actions job builds with Emscripten 7.0.5, runs the
deterministic Node suite, and opens the actual launcher in sandboxed Chromium
to assert a live WebGL2 canvas. It uploads build, browser, and test diagnostics
on every run. The full native gameplay smoke is local opt-in until a synthetic
geometry fixture generator can provide a valid native LR2 skin set; CI does
not download or embed protected charts, music, or skin packages. Once that
fixture generator exists, add `tools/test_browser.sh` to CI.

## Extending for difficulty-table retrieval

Keep the baseline flow independent from table network access. The feature
smoke should generate a synthetic local table response and ZIP with a silent
chart, select the missing entry in the native song wheel, verify Start is
blocked until retrieval completes, then cover cancel and success/replay. Assert
the requested response's exact MD5 and verify Preview Off → On → Off persists
across immediate reload without Apply. Do not use a public chart URL or package
as a fixture. Add those browser assertions only after the table feature is
present on this branch or available for cherry-pick.
