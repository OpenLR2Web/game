# v1.0.53 upstream ancestry sync

- Browser source: `f7564ad0249ccd0a6ff2ec39fdd704a197d3a7ff`
- Upstream `GOMazk/OpenLR2` `main`: `cba1b876b4a4e4daf89e51405dcca07a9f10d60d`
- Merge base: `13d7b8bafdca7710b449b70142a1a93633baff94`
- Ancestry merge: `61840bd3136e4a9262e81613bba1508dc0edda8f`
- Tested browser CI: run `52223060579` (success, sandboxed Chromium/WebGL2, generated silent fixture, table download denial/local import flow)

The merge is ancestry-only for the source tree: the resolved merge tree is
`81b668e5a89a00b06251511383a80c8512c76652`, identical to the v1.0.53 source
tree before the merge. Upstream's changes since the merge base were already
present in the browser source's resolved overlay; the merge adds the upstream
commit ancestry without replacing web-specific work.

Three conflicts were limited to Emscripten-only insertions with no upstream
counterpart. Kept the web config persistence helper in `LR2/LR2_skinobject.cpp`,
the browser filesystem/table-placeholder helpers in `LR2/LR2_songmanage.cpp`,
and the native table Play bridge in `LR2/Scene02_Songselect.cpp`. The rest of
the native files merged automatically. The browser build, fixture generator,
test tools, web runtime, and preview persistence code were retained.

Validation: `tools/check_upstream_merge.sh --offline` passed after conflict
resolution. The merge candidate tree matched the tested source tree exactly, so
no runtime rebuild or additional Pages preview was needed. Existing live v1.0.53
remains the same tested runtime.
