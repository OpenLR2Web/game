# OpenLR2 Web

OpenLR2 Web runs the original OpenLR2 rhythm game engine in a browser through WebAssembly. The engine is based on [GOMazk/OpenLR2](https://github.com/GOMazk/OpenLR2), a rewrite of Lunatic Rave 2 Beta 3. The browser release line is 0.9.0.

## Play

Open the launcher, import LR2 files you are entitled to use, and choose **Launch game**. Game content is not included in this repository. The launcher accepts a local LR2 archive or an existing OpenLR2 folder. It stores imported files in the browser profile and does not execute Windows programs from archives.

Use **Manage tables** to choose difficulty tables. In the game, open TABLES, select a table and chart, then press Enter. The default 1P setup uses Shift for scratch and Z, S, X, D, C, F, V for the seven keys. Arrow keys change hi-speed during play. Key configuration remains available in the native game.

**Import skin archive** installs user-provided skins into LR2files/Theme. **Free up space** lists stored BMS chart files and folders, skins, and sound sets before deletion. The confirmation step limits deletion to the selected files inside this browser profile; score and configuration files are kept separately. Use **Advanced → Backup** before moving or clearing a profile.

Each preview or deployment path has separate browser storage. Existing saves do not move between the old dokishep.github.io origin and openlr2web.github.io. To move data, export a backup from the old app, open the new app, and use Advanced → Restore. Review the restore summary before applying it; the game does not silently copy or replace another profile.

## Build and test

The source build uses Emscripten 7.0.5, CMake, and Ninja:

```sh
tools/build_web.sh build-web
```

For the repeatable native browser pipeline, install Node.js 20+, Python 3.11+, Playwright Chromium, FFmpeg, and Emscripten 7.0.5 as documented in [Browser testing](docs/web/BROWSER_TESTING.md), then run:

```sh
tools/test_browser.sh "" browser-smoke-results
```

The pipeline generates original flat-color geometry and silent fixtures. It does not retrieve or bundle songs, charts, skins, or other user assets.

## Development

The project uses CMake. On Windows, open the root folder in Visual Studio or use `OpenLR2.sln` with vcpkg installed. Linux builds are for development; follow the Linux commands in [Browser testing](docs/web/BROWSER_TESTING.md) and the Emscripten script above for the web target.

Browser platform code lives under `web/platform/`; the launcher and browser integrations live in `web/site/`. The launcher uses the native LR2 config and database formats. Keep user profiles, imported media, and generated test fixtures out of runtime deployments.

## Credits and licenses

- OpenLR2 engine and original LR2 work: [GOMazk/OpenLR2](https://github.com/GOMazk/OpenLR2), Lunatic Rave 2 Beta 3, and the contributors credited in the upstream project. The original LR2 skin specification was written by .red.
- The browser runtime includes third-party libraries and decoder components. Their licenses and source/relink notices are distributed beside the relevant files under `web/site/vendor/`; preserve them in builds and deployments.
- OpenLR2 also uses DxLib, FMOD, SQLite, tinyxml, and md5-c; see upstream notices and vendored license files for their terms.

OpenLR2 uses the LR2 score database format. Back up score data before importing an existing library or restoring a profile.
