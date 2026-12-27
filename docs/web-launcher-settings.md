# Browser launcher settings and native LR2 mapping

The Settings panel edits the same CP932 configuration files that `Main.cpp` reads before starting the original engine: `LR2files/Config/config.xml` and `LR2files/Config/openlr2-config.xml`. The browser edits UTF-8 XML and the small web platform bridge converts it back to CP932. The native in-game scenes remain the game UI. If settings are saved while the engine is already running, reload the page before continuing; changing a config file does not hot-reload already initialized native state.

## Editable native settings

| Browser control | Native config field | Default/range and native behavior |
| --- | --- | --- |
| Song library roots | `jukebox/path` repeated (up to 1000) | Web bootstrap defaults to `LR2files/BMS/` and `LR2files/CustomFolder/TABLES/`. The browser imports BMS packages into `LR2files/BMS/`; the native engine scans the configured roots. Traversal paths are rejected. |
| Scene skin paths | `skin/play_7`, `play_5`, `play_14`, `play_10`, `play_9`, `select`, `decide`, `result`, `keyconfig`, `skinselect`, `theme`, `play_7_b`, `play_5_b`, `play_9_b` | Defaults are empty, so native `SetFirstSkin` chooses the first skin with a matching type. Options are found under the exact native `MakeSkinList` roots `LR2files/Theme/` and `LR2files/Sound/`. |
| Sound set | `skin/soundset` | Empty by default; same native skin list and sound files under `LR2files/Sound/`. |
| Course result skin | `openlr2-config.xml` → `skin/courseresult` | Empty by default; OpenLR2-specific slot 15, handled by the native skin selector. |
| Font name / image fonts | `skin/fontname`, `skin/disableimagefont` | Native default font name is `Ariel`; image-font disable defaults off. |
| Hi speed and bounds | `play/hs`, `play/hsmin`, `play/hsmax`, `play/hsmargin` | Defaults are 100, 10, 900, and 10. Launcher fields are 10–990, with min ≤ max; current hi speed is clamped to those configured bounds. |
| Hi speed fix | `openlr2-config.xml` → `play/hstype` | 0 Off, 1 Max BPM, 2 Min BPM, 3 Average BPM, 4 Constant, 5 Main BPM; native reader validates this enum. |
| Gauge / random | `play/gauge`, `play/random` | Both default to 0. Native enum values are 0–5: Groove/Hard/Death/Easy/P-Attack/G-Attack and Off/Mirror/Random/S-Random/Scatter/Converge. |
| Song filter | `select/sort`, `select/key`, `select/difficulty` | Defaults 0, 1, 0. Native enums: sort 0–5; key 0–7; difficulty 0–5, using the labels shown in the panel. |
| Preview and select behavior | `select/preview`, `speedfirst`, `speednext`, `control`, `buttonselect`, `ignorekeyall`, `ignorekeysingle`, `ignorekeydouble`, `ignoredp`, `ignorepms`, `ignoredifficultyall`, `ignore5key`, `disablesubtitle` | Native defaults are preview on, repeat delays 300/70, and the remaining booleans off. Delay controls are positive 1–5000; native positive-int booleans are written as 0/1. |
| Gameplay toggles | `play/scoregraph`, `autokey`, `disablecurspeedchange` | Native defaults off and fields are positive-int booleans. |
| OpenLR2 gameplay | `openlr2-config.xml` → `play/gaugeautoshift`, `lift`, `lifttype`, `newrandomrestart` | Defaults off/0/off/off. Lift amount is 0–100; lift type and booleans are 0/1. Lift amount has no effect while lift type is off. |
| Audio levels | `sound/volumemaster`, `volumebgm`, `volumekey` | Native defaults are 100 and the engine applies these to master, BGM and keysound groups. Browser controls use 0–100. |
| Local ranking display | `openlr2-config.xml` → `network/display_ir` | Empty by default. Native OpenLR2 uses the name of a matching local folder under `LR2files/CustomIRs`. |

## Browser limits and other native settings

The fullscreen button calls the browser Fullscreen API. Native exclusive/borderless `system/screenmode`, fullscreen filter (`fullscreenfilter`), fit/stretch mode, native window size, vsync/event mode, and physical monitor selection are not exposed as working settings: the browser owns the window and canvas presentation. Skin fallback resolution (OpenLR2 values 0 SD, 1 HD, 2 Full HD) is supported and reaches the native `SetGraphMode` path.

Physical audio output/driver selection, DSP device selection, MIDI mappings and native controller IDs are platform-owned or use device identifiers unavailable to browser JavaScript. The panel points to the original in-game Key Config scene and supports importing the existing keyconfig XML into `LR2files/Config`. It does not replace the original key config, skin select, or gameplay scenes.

The native config also contains player/IR credentials and updater/rival controls, course thresholds, BGA options, EQ/effects, and desktop encoder/transcoder tools. Credentials and remote account controls are not duplicated in the browser launcher, and desktop tools have no browser implementation. Other native in-game settings remain available through their original game menus.

## Native sources used

Defaults, tags, enum labels and validation were read from `LR2/structure.h`, `LR2/LR2_configsave.cpp`, `LR2/LR2_skinmanage.cpp`, `LR2/Main.cpp`, and `docs/openlr2-config.md`. Native skin file discovery is performed by `SetFirstSkins` through `MakeSkinList` over Theme and Sound, which is why launcher imports route to those folders.
