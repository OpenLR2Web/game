#!/usr/bin/env bash
# One-command native build, Node regressions, and sandboxed Chromium smoke.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FIXTURE="${1:-}"
OUT="${2:-$ROOT/browser-smoke-results}"
EMSDK_ENV="${EMSDK_ENV:-${EMSDK:+$EMSDK/emsdk_env.sh}}"
EMSDK_ENV="${EMSDK_ENV:-/tmp/emsdk/emsdk_env.sh}"

if [[ -z "$FIXTURE" ]]; then FIXTURE="$OUT/synthetic-lr2-fixture.zip"; fi

mkdir -p "$OUT"
python3 tools/generate_browser_fixture.py "$FIXTURE" | tee "$OUT/fixture.log"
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
    required = (
      "lr2files/theme/lr2/select/select.csv",
      "lr2files/config/keyconfig_def.xml",
      "lr2files/sound/lr2/decide.wav",
    )
    if not all(any(name.endswith(path) for name in names) for path in required):
        raise SystemExit("fixture ZIP is missing required native select/config/sound files")
PY

echo "[1/4] clean Emscripten 7.0.5 web build"
tools/build_web.sh "$ROOT/build-web" "$EMSDK_ENV" 2>&1 | tee "$OUT/build.log"
echo "[2/4] Node regression suite"
python3 tools/test_table_hash_lookup.py 2>&1 | tee "$OUT/table-hash-lookup.log"
mapfile -t tests < <(find tools -maxdepth 1 -type f \
  \( -name 'test_web_*.mjs' -o -name 'test_*table*.mjs' \) -print | sort)
node --test "${tests[@]}" 2>&1 | tee "$OUT/node-tests.log"
node --test tools/test_legacy_av_decoder.mjs 2>&1 | tee "$OUT/legacy-av-decoder-tests.log"
python3 tools/test_preview_fixture.py 2>&1 | tee "$OUT/preview-fixture-tests.log"
python3 tools/test_browser_fixture.py 2>&1 | tee "$OUT/browser-fixture-tests.log"
echo "[3/4] sandboxed Chromium/WebGL2 launcher smoke"
python3 tools/test_browser_launcher.py --out "$OUT/launcher" 2>&1 | tee "$OUT/launcher.log"
echo "[4/4] actual sandboxed Chromium/WebGL2 native smoke"
table_args=()
if [[ -f tools/test_native_table_download.mjs ]]; then table_args+=(--table-play); fi
python3 tools/smoke_web.py "$FIXTURE" --profile fresh --play 5 "${table_args[@]}" --out "$OUT/browser" 2>&1 | tee "$OUT/browser.log"
python3 tools/smoke_web.py "$FIXTURE" --profile fresh --native-sort-check --out "$OUT/native-sort" 2>&1 | tee "$OUT/native-sort.log"
echo "PASS: build, Node regressions, Chromium/WebGL2 native smoke and title-sort fixture. Results: $OUT"
