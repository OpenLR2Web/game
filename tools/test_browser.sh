#!/usr/bin/env bash
# One-command native build, Node regressions, and sandboxed Chromium smoke.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FIXTURE="${1:-}"
OUT="${2:-$ROOT/browser-smoke-results}"
EMSDK_ENV="${EMSDK_ENV:-${EMSDK:+$EMSDK/emsdk_env.sh}}"
EMSDK_ENV="${EMSDK_ENV:-/tmp/emsdk/emsdk_env.sh}"

if [[ -z "$FIXTURE" || ! -f "$FIXTURE" ]]; then
  echo "usage: $0 /path/to/synthetic-lr2-fixture.zip [results-directory]" >&2
  echo "The ZIP must contain only generated geometry, silent audio, and synthetic charts." >&2
  exit 2
fi

mkdir -p "$OUT"
if [[ -f "$EMSDK_ENV" ]]; then
  # shellcheck disable=SC1090
  source "$EMSDK_ENV"
fi
for tool in emcmake cmake ninja emcc node python3; do
  command -v "$tool" >/dev/null || {
    echo "missing required tool: $tool (see docs/web/BROWSER_TESTING.md)" >&2
    exit 2
  }
done

python3 - "$FIXTURE" <<'PY'
import sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as archive:
    bad = archive.testzip()
    if bad:
        raise SystemExit(f"invalid fixture ZIP member: {bad}")
    names = [name.lower() for name in archive.namelist()]
    if not any(name.endswith("select.csv") for name in names):
        raise SystemExit("fixture ZIP has no native select.csv skin")
    if any(name.endswith((".bms", ".bme", ".bml", ".pms")) for name in names):
        raise SystemExit("use the fixture builder's synthetic charts only")
PY

echo "[1/3] clean Emscripten 7.0.5 web build"
tools/build_web.sh "$ROOT/build-web" "$EMSDK_ENV" 2>&1 | tee "$OUT/build.log"
echo "[2/3] Node regression suite"
mapfile -t tests < <(find tools -maxdepth 1 -type f -name 'test_web_*.mjs' -print | sort)
node --test "${tests[@]}" 2>&1 | tee "$OUT/node-tests.log"
echo "[3/4] sandboxed Chromium/WebGL2 launcher smoke"
python3 tools/test_browser_launcher.py --out "$OUT/launcher" 2>&1 | tee "$OUT/launcher.log"
echo "[4/4] actual sandboxed Chromium/WebGL2 native smoke"
python3 tools/smoke_web.py "$FIXTURE" --profile fresh --play 5 --preview-stress --menu-tests --out "$OUT/browser" 2>&1 | tee "$OUT/browser.log"
echo "PASS: build, Node regressions, and native browser smoke. Results: $OUT"
