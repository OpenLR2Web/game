#!/usr/bin/env bash
# Check whether this fork still merges cleanly with upstream OpenLR2 and that
# the minimal browser-port changes are still present.
#
# Usage: tools/check_upstream_merge.sh [--offline] [--build]
#   --offline  Use already fetched upstream/* refs (no network).
#   --build    Also run tools/build_web.sh after the check passes.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

UPSTREAM_URL="${UPSTREAM_URL:-https://github.com/GOMazk/OpenLR2.git}"
OFFLINE=0
BUILD=0
for arg in "$@"; do
  case "$arg" in
    --offline) OFFLINE=1 ;;
    --build) BUILD=1 ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

if ! git remote get-url upstream >/dev/null 2>&1; then
  echo "Adding upstream remote: $UPSTREAM_URL"
  git remote add upstream "$UPSTREAM_URL"
fi

if [[ "$OFFLINE" -eq 0 ]]; then
  echo "Fetching upstream refs from $(git remote get-url upstream)..."
  git fetch --no-tags upstream '+refs/heads/*:refs/remotes/upstream/*' --prune
fi

BRANCH="${UPSTREAM_BRANCH:-}"
if [[ -z "$BRANCH" ]]; then
  BRANCH="$(git ls-remote --symref "$(git remote get-url upstream)" HEAD 2>/dev/null | awk '/^ref:/ {sub("refs/heads/", "", $2); print $2; exit}' || true)"
fi
if [[ -z "$BRANCH" ]]; then
  BRANCH="master"
fi
UPSTREAM_REF="upstream/$BRANCH"
if ! git rev-parse --verify "$UPSTREAM_REF^{commit}" >/dev/null 2>&1; then
  # Fall back to any fetched upstream branch (useful with --offline).
  UPSTREAM_REF="$(git for-each-ref --format='%(refname)' refs/remotes/upstream | head -n 1 || true)"
fi
if [[ -z "$UPSTREAM_REF" ]] || ! git rev-parse --verify "$UPSTREAM_REF^{commit}" >/dev/null 2>&1; then
  echo "No upstream ref found. Run once without --offline." >&2
  exit 1
fi

echo "Checking merge compatibility with $UPSTREAM_REF ($(git rev-parse --short "$UPSTREAM_REF"))"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
MERGE_STATUS=0
MERGE_HEAD="$(git rev-parse -q --verify MERGE_HEAD 2>/dev/null || true)"
if [[ -n "$MERGE_HEAD" ]] && [[ "$MERGE_HEAD" == "$(git rev-parse "$UPSTREAM_REF^{commit}")" ]]; then
  # When validating an in-progress merge, merge-tree would recreate conflicts
  # already resolved in the index. Validate the actual candidate merge tree.
  if git diff --name-only --diff-filter=U | grep -q .; then
    echo "CONFLICTS: the in-progress merge still has unresolved paths." >&2
    git diff --name-only --diff-filter=U >&2
    MERGE_STATUS=1
  elif git write-tree >"$TMP/merge-tree-id.txt" 2>"$TMP/merge-tree-error.txt"; then
    echo "OK: resolved merge candidate for $UPSTREAM_REF ($(cat "$TMP/merge-tree-id.txt"))."
  else
    echo "CONFLICTS: cannot write the in-progress merge tree:" >&2
    cat "$TMP/merge-tree-error.txt" >&2
    MERGE_STATUS=1
  fi
elif git merge-tree --write-tree HEAD "$UPSTREAM_REF" >"$TMP/mergetree.txt" 2>&1; then
  echo "OK: no merge conflicts between HEAD and $UPSTREAM_REF."
else
  MERGE_STATUS=$?
  echo "CONFLICTS: merging $UPSTREAM_REF into HEAD needs manual resolution:" >&2
  grep -E 'CONFLICT|Auto-merging|changed in both|^[0-9]+ ' "$TMP/mergetree.txt" >&2 || cat "$TMP/mergetree.txt" >&2
fi

# Confirm the minimal browser compatibility hooks still exist after merges.
REQUIRED=(
  "LR2/En_dxlibstub.h:__EMSCRIPTEN__"
  "LR2/En_timer.cpp:emscripten_get_now"
  "LR2/En_fileutil.cpp:WebGlobMatch"
  "LR2/LR2_songmanage.cpp:WebNormPath"
  "LR2/LR2_songmanage.cpp:WebBaseName"
  "LR2/LR2_bmsload.cpp:__EMSCRIPTEN__"
  "LR2/Scene04_Play.cpp:web_engine_coop_step"
  "LR2/Scene02_Songselect.cpp:__EMSCRIPTEN__"
  "LR2/LR2_ir.cpp:web_open_url"
  "LR2/Main.cpp:emscripten.h"
  "LR2/LR2_gameloop.cpp:<algorithm>"
  "LR2/LR2_ghost.cpp:<format>"
)
missing=0
for item in "${REQUIRED[@]}"; do
  file="${item%%:*}"
  needle="${item#*:}"
  if [[ ! -f "$file" ]] || ! grep -qF -- "$needle" "$file"; then
    echo "MISSING web-port hook: $file (expected '$needle')" >&2
    missing=1
  fi
done
if [[ "$missing" -ne 0 ]]; then
  echo "Upstream merge check FAILED: a web-port hook is missing." >&2
  exit 1
fi
echo "OK: all documented web-port hooks are present."
echo "Modified upstream files (vs $UPSTREAM_REF + working tree):"
{
  git diff --name-only "$UPSTREAM_REF"...HEAD -- LR2 || true
  git diff --name-only -- LR2 || true
} | sort -u | sed 's/^/  /'

if [[ "$MERGE_STATUS" -ne 0 ]]; then
  exit "$MERGE_STATUS"
fi

# Verify the platform/build entry points exist.
for f in web/CMakeLists.txt web/platform/src/web_main.cpp web/platform/src/dxlib_web.cpp web/platform/src/fmod_web.cpp web/platform/src/web_fs.cpp web/site/index.html web/site/js/app.js web/backend/server.mjs; do
  if [[ ! -f "$f" ]]; then
    echo "MISSING web port file: $f" >&2
    exit 1
  fi
done
echo "OK: web port files are present."

if [[ "$BUILD" -eq 1 ]]; then
  echo "Running web build..."
  tools/build_web.sh
fi
