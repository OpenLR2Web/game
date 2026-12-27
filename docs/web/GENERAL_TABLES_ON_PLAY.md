# Native General tables and Play downloads

The native `TABLES` wheel is organized as table directory → difficulty
`.lr2folder` → chart. The public catalog contributes its 82 `General` entries
in catalog order, with two requested entries promoted to the top:

1. `通常難易度表` (`☆`), catalog `table-33`, source
   `https://darksabun.club/table/archive/normal1/`, metadata served from the
   catalog mirror at `/tables/table-33/`.
2. `カスタム通常難易度表` (`c☆`), catalog `table-53`, source
   `https://dl.dropboxusercontent.com/s/zer8j7lhl6acbdr/custom_normal2.html`,
   metadata served from the catalog mirror at `/tables/table-53/`. This is the
   sole Personal-classification exception requested by Doki.

The app reads public metadata when the player starts the engine, saves the
catalog snapshot in the existing table manifest, and yields between metadata
requests. The local catalog snapshot measured 38.95 MiB across 74 available
table data files; unavailable table endpoints are skipped with a status entry.
No chart packages, chart media, or audio are part of this metadata pass.

Missing MD5 entries are represented in `song.db` by non-playable sentinel rows
and listed in per-level native folders. Local charts remain ordinary rows and
start through the existing native path. On explicit Play for a sentinel, the
native scene pins the selected MD5 while the GingerRush provider checks,
downloads, imports, and rescans. The scene resumes the selected chart only
after that exact MD5 appears in the local chart map. Cancellation and provider
errors return to song select; there is no request from preview or selection.

## Synthetic checks

Run from the repository root:

```sh
node --check web/site/js/app.js
node --check web/site/js/tables.js
node --check web/site/js/gingerrush.js
node tools/test_table_catalog_order.mjs
node tools/test_table_placeholder_sync.mjs
node tools/test_native_table_download.mjs
```

The native download test builds a self-created ZIP fixture containing one
minimal BMS and a generated silent WAV, then checks exact MD5 verification,
local-start behavior, deduplication, cancellation, retry, import, and persist.
The catalog test uses synthetic metadata for 82 General entries plus the one
explicit Normal 2 exception. It verifies table order, folder hierarchy,
bounded metadata concurrency, and the exclusion of other Personal entries.

The web build still needs the documented Emscripten SDK, CMake, and Ninja setup
(`tools/build_web.sh`). Browser and compiled-WASM verification are required
before this feature should be deployed.
