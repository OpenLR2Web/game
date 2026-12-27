#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
command -v emcc >/dev/null || { echo "emcc not found (source emsdk_env.sh)" >&2; exit 1; }

emcc "$ROOT/web/platform/src/legacy_mpeg_decoder.c" \
  -std=c99 -O3 -fno-strict-aliasing \
  -I"$ROOT/web/platform/third_party" \
  -sMODULARIZE=1 -sEXPORT_NAME=createLegacyMpeg \
  -sENVIRONMENT=web,worker -sFILESYSTEM=0 -sALLOW_MEMORY_GROWTH=1 \
  -sINITIAL_MEMORY=33554432 -sMAXIMUM_MEMORY=67108864 \
  -sEXPORTED_FUNCTIONS='["_legacy_mpeg_open","_legacy_mpeg_close","_legacy_mpeg_width","_legacy_mpeg_height","_legacy_mpeg_duration","_legacy_mpeg_framerate","_legacy_mpeg_time","_legacy_mpeg_frame_ptr","_legacy_mpeg_next","_legacy_mpeg_seek","_malloc","_free"]' \
  -sEXPORTED_RUNTIME_METHODS='["HEAPU8"]' \
  -o "$ROOT/web/site/js/legacy_mpeg_decoder.js"

chmod 644 "$ROOT/web/site/js/legacy_mpeg_decoder.js" "$ROOT/web/site/js/legacy_mpeg_decoder.wasm"

echo "Built: $ROOT/web/site/js/legacy_mpeg_decoder.js"
