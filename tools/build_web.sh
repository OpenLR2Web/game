#!/usr/bin/env bash
# Reproducible build of the OpenLR2 web (Emscripten/WASM) application.
#
# Requirements: Emscripten SDK (emcmake/em++ on PATH), CMake >= 3.29, Ninja.
# Usage: tools/build_web.sh [build-dir] [emsdk-env-script]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD_DIR="${1:-$ROOT/build-web}"
EMSDK_ENV="${2:-${EMSDK_ENV:-}}"
if [[ -z "$EMSDK_ENV" && -n "${EMSDK:-}" ]]; then
  EMSDK_ENV="$EMSDK/emsdk_env.sh"
fi
EMSDK_ENV="${EMSDK_ENV:-/tmp/emsdk/emsdk_env.sh}"

if [[ -f "$EMSDK_ENV" ]]; then
  # shellcheck disable=SC1090
  source "$EMSDK_ENV"
fi

command -v emcmake >/dev/null || { echo "emcmake not found (source emsdk_env.sh)" >&2; exit 1; }
command -v ninja >/dev/null || { echo "ninja not found" >&2; exit 1; }

emcmake cmake -S "$ROOT/web" -B "$BUILD_DIR" -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build "$BUILD_DIR" --parallel

# Copy the Emscripten artifacts next to the static site so the site directory
# can be served directly by web/backend/server.mjs or any static host.
cp "$BUILD_DIR/openlr2.js" "$BUILD_DIR/openlr2.wasm" "$BUILD_DIR/openlr2.data" "$ROOT/web/site/"
chmod 644 "$ROOT/web/site/openlr2.js" "$ROOT/web/site/openlr2.wasm" "$ROOT/web/site/openlr2.data"
bash "$ROOT/tools/build_web_legacy_mpeg.sh"
bash "$ROOT/tools/build_web_legacy_av.sh" "$EMSDK_ENV"

echo "Built: $BUILD_DIR/openlr2.js"
echo "Site:  $ROOT/web/site"
