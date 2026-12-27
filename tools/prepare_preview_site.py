"""Prepare an isolated, opt-in static Pages subpath for preview testing."""

import argparse
import shutil
from pathlib import Path

VERSION = "1.0.52"
SUBPATH = f"preview-v{VERSION}"
PUBLIC_FILES = (
    "OFL.txt",
    "css/lr2.css",
    "icon.svg",
    "index.html",
    "js/app.js",
    "js/audio.js",
    "js/movie.js",
    "js/gingerrush.js",
    "js/input.js",
    "js/launcher.js",
    "js/legacy_mpeg_decoder.js",
    "js/legacy_mpeg_decoder.wasm",
    "js/legacy_mpeg_worker.js",
    "js/legacy_av_decoder.js",
    "js/legacy_av_decoder.wasm",
    "js/legacy_av_worker.js",
    "js/legacy_audio_worker.js",
    "js/md5.js",
    "js/perf.js",
    "js/storage.js",
    "js/tables.js",
    "manifest.webmanifest",
    "openlr2.data",
    "openlr2.js",
    "openlr2.wasm",
    "sw.js",
    "vendor/7z-wasm.LICENSE.txt",
    "vendor/7z-wasm.js",
    "vendor/7z-wasm.wasm",
    "vendor/dr_libs.LICENSE.txt",
    "vendor/ffmpeg.LICENSE.txt",
    "vendor/ffmpeg-source.txt",
    "vendor/ffmpeg-relink.txt",
    "vendor/ffmpeg-source-bundle-v1.0.50.tar.gz",
    "vendor/fflate.LICENSE.txt",
    "vendor/fflate.js",
    "vendor/pl_mpeg.LICENSE.txt",
    "version.json",
)


def replace_once(path, old, new):
    text = path.read_text(encoding="utf-8")
    if old not in text:
        raise ValueError(f"expected preview isolation anchor missing: {path.name}: {old}")
    path.write_text(text.replace(old, new, 1), encoding="utf-8")


def replace_all(path, old, new):
    text = path.read_text(encoding="utf-8")
    if old not in text:
        raise ValueError(f"expected preview isolation anchor missing: {path.name}: {old}")
    path.write_text(text.replace(old, new), encoding="utf-8")


def prepare(source, destination):
    source = Path(source)
    target = Path(destination) / SUBPATH
    target.mkdir(parents=True, exist_ok=True)
    for relative in PUBLIC_FILES:
        origin = source / relative
        if not origin.is_file():
            raise FileNotFoundError(origin)
        output = target / relative
        output.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(origin, output)

    replace_all(target / "index.html", f"?v={VERSION}", f"?v={VERSION}-preview")
    replace_all(target / "js/movie.js", f"?v={VERSION}", f"?v={VERSION}-preview")
    replace_all(target / "js/audio.js", f"?v={VERSION}", f"?v={VERSION}-preview")
    replace_once(target / "version.json", f'"version": "{VERSION}"', f'"version": "{VERSION}-preview"')
    replace_once(target / "manifest.webmanifest", '"name": "OpenLR2"', f'"name": "OpenLR2 Preview {VERSION}"')
    replace_once(target / "manifest.webmanifest", '"short_name": "OpenLR2"', '"short_name": "LR2 Preview"')

    sw = target / "sw.js"
    replace_all(sw, f"?v={VERSION}", f"?v={VERSION}-preview")
    replace_once(sw, f"openlr2-web-{VERSION}", f"openlr2-web-preview-{VERSION}")
    replace_once(
        sw,
        f"const CACHE_NAME = 'openlr2-web-preview-{VERSION}';",
        f"const CACHE_NAME = 'openlr2-web-preview-{VERSION}';\nconst CACHE_PREFIX = 'openlr2-web-preview-';",
    )
    replace_once(
        sw,
        "keys.filter(function (k) { return k.startsWith(ROOT_CACHE_PREFIX) && !k.startsWith(PREVIEW_CACHE_PREFIX) && k !== CACHE_NAME; })",
        "keys.filter(function (k) { return k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME; })",
    )

    storage = target / "js/storage.js"
    replace_once(storage, "const DB_NAME = 'openlr2-web-fs';", f"const DB_NAME = 'openlr2-web-fs-preview-v{VERSION}';")
    replace_once(
        storage,
        "const CORS_PROXY_KEY = 'openlr2-web-cors-proxy-template-v1';",
        "const CORS_PROXY_KEY = 'openlr2-web-preview-cors-proxy-template-v1';",
    )

    (target / "README-preview.txt").write_text(
        f"OpenLR2 Web {VERSION} isolated preview\n\n"
        f"When approved, publish this directory at /OpenLR2-Web/{SUBPATH}/. Its worker registers from this subpath, uses a separate cache prefix, and only cleans caches with that prefix. The app uses a separate IndexedDB name and localStorage proxy key, so it does not write the root app's file database or proxy preference.\n\n"
        "Use a fresh browser profile for the optional preview and synthetic-chart smoke test. Do not import an existing user database or private resources into this build. This directory contains only public app runtime files, the bundled upstream MPLUS font data, and its vendor license notices.\n",
        encoding="utf-8",
    )
    return target


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    print(prepare(args.source, args.destination))
