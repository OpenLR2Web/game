# OpenLR2 Web

OpenLR2 Web runs the OpenLR2 rhythm game engine in a browser through WebAssembly. The engine is based on [GOMazk/OpenLR2](https://github.com/GOMazk/OpenLR2), a rewrite of Lunatic Rave 2 Beta 3. The browser release is 0.9.2.

## Play

Open the launcher, import LR2 files you have permission to use, and choose **Launch game**. This repository doesn't include game content. The launcher accepts a local LR2 archive or an existing OpenLR2 folder. It stores imported files in the browser profile and doesn't run Windows programs from archives.

Choose difficulty tables with **Manage tables**. In the game, open TABLES, select a table and chart, then press Enter. The default 1P keys are Shift for scratch and Z, S, X, D, C, F, V for the seven keys. Arrow keys change hi-speed during play. You can change the bindings in native Key Config.

**Import skin archive** installs a user-provided skin into `LR2files/Theme`. **Free up space** lists stored BMS chart files and folders, skins, and sound sets with estimated sizes. Confirm to remove selected content from this browser profile. Score and configuration files aren't listed for deletion. Use **Advanced → Backup** before moving or clearing a profile.

## Move a profile

Browser data belongs to the page's origin. Saves at `dokishep.github.io` won't appear automatically at `openlr2web.github.io`. To move settings, scores, replays, ghosts, skin customizations, and table definitions, create a backup with **Advanced → Backup** in the old app, then choose **Advanced → Restore** in the new app. Restore imports files whose paths are missing and skips files already in the new profile. Reload the page to apply imported settings.

Backups don't include BMS charts, skins, or sound files. Import those from your local folders or archives. Fresh install defaults are applied only when neither native config file exists, so the game keeps settings in an existing profile.

## Build and test

The web build uses Emscripten 7.0.5, CMake, and Ninja:

```sh
tools/build_web.sh build-web
```

For the repeatable native browser pipeline, install Node.js 20 or newer, Python 3.11 or newer, FFmpeg, Playwright Chromium and Firefox, and Emscripten 7.0.5 as described in [Browser testing](docs/web/BROWSER_TESTING.md). Then run:

```sh
tools/test_browser.sh "" browser-smoke-results
```

The pipeline generates original flat-color geometry and silent test files. It doesn't fetch or bundle songs, charts, skins, or other user assets.

## Development

The project uses CMake. On Windows, open the root folder in Visual Studio or use `OpenLR2.sln` with vcpkg installed. Linux builds are for development. See [Browser testing](docs/web/BROWSER_TESTING.md) for Linux and Emscripten commands.

Browser platform code lives under `web/platform/`; the launcher and browser integrations live in `web/site/`. The launcher reads and writes native LR2 config and database formats. Keep user profiles, imported media, and generated test fixtures out of runtime deployments.

### Syncing upstream

The `main` branch contains the browser source and follows `GOMazk/OpenLR2` for engine updates. Fetch upstream, review the commits since the last sync, then merge `upstream/main` into a maintenance branch with a regular merge commit. Resolve conflicts by keeping upstream engine changes and reapplying the web platform adaptations where they overlap. Run `tools/test_browser.sh "" browser-smoke-results` and the GitHub browser workflow on the merged commit before updating `main`. Do not rewrite history or merge an unreviewed upstream update directly into a release branch.

## Credits and licenses

- The OpenLR2 engine and original LR2 work are from [GOMazk/OpenLR2](https://github.com/GOMazk/OpenLR2), Lunatic Rave 2 Beta 3, and the contributors credited in upstream. The original LR2 skin specification was written by .red.
- Browser builds include third-party libraries and decoder components. Their licenses and source/relink notices are under `web/site/vendor/`; keep those files in builds and deployments.
- OpenLR2 also uses DxLib, FMOD, SQLite, tinyxml, and md5-c. See upstream notices and vendored license files for their terms.

OpenLR2 uses the LR2 score database format. Back up score data before importing an existing library or restoring a profile.

## Browser release notes

Automatic chart preview is off for new profiles. Existing preview preferences are preserved. When preview is enabled, a large chart can still pause the song wheel until parsing finishes, and the preview canvas may flash dark during parsing. Pressing a key during that work is received by the browser, but the native wheel may not change selection until parsing returns. Turn preview off in Advanced settings if this behavior is disruptive.

The optional GingerRush resolver reports its HTTP status and safe error code in the import dialog. It retries one transient HTTP 502 once; it does not retry provider denials, rate limits, or metadata validation failures. The game opens only validated official Pixeldrain viewer links and never downloads archive bytes through the resolver.

Firefox pacing depends on the device and runner. In one diagnostic, steady song-select rAF gaps were about 17 ms on Linux and about 97 ms on a macOS 10.15 runner. These measurements are not a guarantee for other Macs or Firefox installations.

The browser port classifies legacy movie file paths, but decoding coverage for MPEG-2 Program Stream, WMV9, and VC-1 has not been verified. Do not assume those codecs play correctly.
