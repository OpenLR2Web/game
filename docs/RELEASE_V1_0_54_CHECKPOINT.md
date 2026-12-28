# OpenLR2 Web v1.0.54 browser release checkpoint

## Candidate

- Source branch: `source-v1.0.54-tables`
- Runtime candidate: `52d7d091fba97f5760dd695fa2bd00e22ad88e18`
- Upstream-synced ancestry is retained from `source-v1.0.53-upstream-sync`.
- This release keeps the production Pages root at v1.0.41 and publishes only `preview-v1.0.54/`.

## Verified native browser run

GitHub Actions run `52309837277` completed successfully on GitHub-hosted Ubuntu 22.04 with Emscripten 7.0.5, a local static server, and sandboxed Chromium/WebGL2. The workflow uploaded the native build and diagnostics as `browser-build-v54-tables`.

The fresh profile report confirms:

- New-install defaults are `table-33` (☆ Normal 1) and `new-generation` (▽ Normal 2); Insane 1 is opt-in, and Personal `table-53` is not a default.
- An opt-in survives reload and follows the same stable ID when its display name changes. Unselected table metadata is not requested.
- Native numeric folder order is `▽1`, `▽2`, `▽7`, `▽10`.
- Synthetic scrambled metadata with mixed explicit `level_order` produces native folders `▼11`, `▼11+`, `▼12`, `▼12+`.
- Real native gameplay reaches Play and Result; the preview preference round trip is Off/On/Off.
- The native missing-chart Play flow exercises cancel, synthetic HTTP 403 manual fallback, MD5 mismatch, successful local ZIP import, automatic resume to Decide, and MD5 persistence across reload. Verified synthetic chart MD5: `92a7d713a0fc6641913a01b6e42c3732`.
- The local fixture generator and browser tests use original silent/geometry resources only; the runtime package excludes synthetic charts and archives.

## Deployment gate

The workflow deploy job runs only for a commit marked `[publish-v54]`. It pins the successful run `52309837277` and source commit above, checks that the current source has no runtime changes under `web/`, then refuses to update Pages unless `gh-pages` is still `a51d8d5aa8d9f15f18b08a644e0dc8b92efcffcd`. It stages only `preview-v1.0.54/`, checks the FFmpeg source/relink/license notices, and verifies live HTTPS runtime hashes and service-worker scope after push.
