# OpenLR2-Web v1.0.46 local movie BGA candidate

## Candidate and scope

- Source base: Freebuff `7b9220ce4520a1fb7eb7c3c58c1445e7c926e265` plus the verified v1.0.45 cumulative source changes.
- Exact full patch from the source base reproduces the candidate tree in a clean detached worktree.
- Source-only patch omits the generated runtime files; the full patch includes the v1.0.46-built loader, Wasm, and data.
- No Pages deployment was made. Root v1.0.41, all preview paths, and source branch refs were left unchanged.

## Implementation

`web/site/js/movie.js` provides one isolated HTML video decoder per local graph handle. It accepts bytes only after `web::ReadFile` reads the chart-local file; it does not fetch remote media. `LoadGraph` maps video extensions to browser MIME types and uses `canPlayType` as a capability gate. DxLib movie calls route play/loop, pause, seek, playback rate, volume, texture update, and cleanup through the matching handle. Native `Scene04_Play.cpp` remains responsible for BMS base/layer/poor selection and event timing. Each movie uploads only a changed decoded frame to its own WebGL texture; draw alpha and the existing LR2 green key remain in the native render path.

Bounds: 64 MiB per file, 128 MiB aggregate encoded bytes, 16 Mi decoded pixels per movie, 32 Mi aggregate decoded pixels, 4096 maximum width/height, and 16 live movie handles. Videos are muted by default; a native nonzero volume request unmutes. Static image alpha remains supported by the existing `stb_image` route. HTML video alpha is not guaranteed and is not claimed.

## Validation

- Build passed using pinned Emscripten 7.0.5: `PATH=/tmp/lr2-v1046-tools:$PATH tools/build_web.sh /tmp/lr2-v1046-build /workspace/emsdk/emsdk_env.sh`. The PATH shim points to the preinstalled CMake 3.31.6 and Ninja 1.13.2 binaries; no SDK download was needed. The build regenerated and copied `openlr2.js`, `openlr2.wasm`, and `openlr2.data` into the candidate site.
- The build outputs match the site artifacts: `openlr2.js` SHA-256 `b7350835b2b466d43c0b2764f52982ea7065193e9948506d5eaa9194808fd5e9`; `openlr2.wasm` `3d62dbd478e355d118967d8985d769bdd937d24dead77d5c2e72e8922ce6f629`; `openlr2.data` `2f294ad496432b1608f070d310e3aa2adcf1de4af429f4901df97ec4bd361ed1`.
- Node's `WebAssembly.Module.imports` read 140 imports and reports `env.glGetIntegerv` as a function, not a non-function global/value.
- `node --check web/site/js/movie.js`: passed. All 9 Node test files passed (53 TAP assertions plus the dedicated movie suite, which compiles/runs the production C++ validation helper). `tools/test_preview_fixture.py`: 4 passed. `git diff --check HEAD`: clean.
- Generated silent geometric clips: H.264/MP4 (64×64, 1 sec) and VP8/WebM (64×64, 1 sec); `ffprobe` confirmed codec/container/dimensions. A synthetic BMS fixture references the local MP4 and has no note/audio channels. Fixtures are outside the repository and not in the patch.
- Resolved upstream merge check against `upstream/main` `cba1b876b4a4e4daf89e51405dcca07a9f10d60d` passed. The in-progress resolved merge tree equals the candidate source tree. The full patch reproduces that tree in a clean detached worktree.

## Runtime limits

The normal smoke runner was attempted with the locally provided stock resource and font archives and the rebuilt v1.0.46 site. Chromium aborted before page load: `/usr/lib/chromium/chrome-sandbox` is not configured as a root-owned mode-4755 helper. Sandbox settings were not changed. Thus actual browser movie decode, WebGL upload, multilayer visual order, poor override, native scene timing, context loss/restore, and codec support remain unverified. `canPlayType` is only a hint and does not prove successful decoding.

No FFmpeg decoder was bundled; FFmpeg was used only to create local silent geometric fixtures. No external song, original media archive, or remote video was fetched. The candidate remains unpublished pending rendered BGA validation and review.
