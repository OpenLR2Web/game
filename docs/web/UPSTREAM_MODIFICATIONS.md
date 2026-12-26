# Modified upstream files

Every change in `LR2/` is guarded by `__EMSCRIPTEN__` or is a standard-header
include required by the Emscripten C++ library. Native Windows builds keep the
original behaviour. Run `tools/check_upstream_merge.sh` after fetching upstream
to see conflicts and confirm the guarded blocks are still present.

| Upstream file | Change | Reason |
|---|---|---|
| `LR2/En_dxlibstub.h` | Exclude the stub when `__EMSCRIPTEN__` is defined. | Emscripten uses the real browser platform layer (`web/platform/include/DxLib.h`, `web/platform/src/dxlib_web.cpp`), not the non-Windows stub. |
| `LR2/En_timer.cpp` | Under `__EMSCRIPTEN__`, `timeGetTime()` uses `emscripten_get_now()`. | Monotonic high-resolution timing for gameplay/input on the web; `system_clock` milliseconds are not accurate enough for rhythm timing. |
| `LR2/En_fileutil.cpp` | Under `__EMSCRIPTEN__`, implement `GetRandomFileOnDir`, `IsFileExist` (including case-insensitive `*`/`?` matching) and `GetRandomFile` with `web_fs`/`std::filesystem`. | The non-Windows branches were stubs (`FIXME(linux)`), while the engine expects Windows-style case-insensitive wildcard file lookup for skins, BMS files and settings. |
| `LR2/LR2_songmanage.cpp` | Under `__EMSCRIPTEN__`, implement `SearchSongsFromPath` and `GetFolderDataFromPath` scanners; in `ReloadSongsByQuery`, process rows whose path starts with `LR2files` (inverted upstream condition is not used on web). | The non-Windows scanner is a stub. Browser VFS paths use forward slashes and start with `LR2files`; without the reload fix, new BMS folders and `.lr2folder` table folders added while the app is installed were never rescanned. Native code path is unchanged. |
| `LR2/LR2_bmsload.cpp` | Under `__EMSCRIPTEN__`, load keysounds sequentially on the main thread instead of spawning `std::jthread` worker pools. | Browsers without pthreads cannot create the worker threads; Web Audio decoding is asynchronous, and sequential loading avoids blocking/failed thread creation. |
| `LR2/Scene04_Play.cpp` | Under `__EMSCRIPTEN__`, replace the detached `ProcGameThread` with a cooperative step machine (`web_engine_coop_step`) called from `ProcessMessage()`, and start it from `ProcS_Play`. | Single-threaded Emscripten build cannot run `std::jthread`; the state machine runs the same BMS loading/play preparation steps on the main thread across frames, keeping the UI responsive and audio/gameplay working. |
| `LR2/Scene02_Songselect.cpp` | Under `__EMSCRIPTEN__`: skip LR2IR ranking thread creation; load banners synchronously; load song previews synchronously (yielding to the browser between parse and resource load so it cannot freeze the UI); allow folder reload for every `autoreload >= 1`. | No background threads/network IR in the browser; workers are unavailable. Folder reload is needed because assets, table folders and downloaded songs can change in the VFS while the engine runs. |
| `LR2/LR2_ir.cpp` | Under `__EMSCRIPTEN__`: `OpenUrl` calls a JS `window.open` bridge; `MakeIRsendScoreThread` returns immediately without a thread. | No Windows ShellExecute and no LR2IR backend/threads in the browser. URL opening remains usable for help/links. |
| `LR2/Main.cpp` | Include `<emscripten.h>` and break out of the minimize-wait loop under `__EMSCRIPTEN__`. | A browser tab cannot be minimized with a Win32 window handle; the upstream loop would otherwise wait forever on `IsIconic`. |
| `LR2/LR2_gameloop.cpp` | Add `#include <algorithm>`. | Emscripten libc++ does not include `<algorithm>` transitively; native MSVC did. |
| `LR2/LR2_ghost.cpp` | Add `#include <format>`. | Same standard-header compatibility fix for Emscripten libc++. |

No upstream gameplay logic, skin format, scoring, gauge, timing or song select
logic was rewritten. Browser-only functionality lives under `web/` (platform
layer, VFS, WebGL/Web Audio adapters, installer, tables, GingerRush, UI shell).
