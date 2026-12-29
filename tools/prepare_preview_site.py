"""Prepare an isolated, opt-in static Pages subpath for preview testing."""

import argparse
import json
import re
import shutil
from pathlib import Path

VERSION = "0.9.3"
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


def prepare(source, destination, version=VERSION):
    source = Path(source)
    source_version = json.loads((source / "version.json").read_text(encoding="utf-8"))["version"]
    target = Path(destination) / f"preview-v{version}"
    target.mkdir(parents=True, exist_ok=True)
    for relative in PUBLIC_FILES:
        origin = source / relative
        if not origin.is_file():
            raise FileNotFoundError(origin)
        output = target / relative
        output.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(origin, output)

    for relative in ("index.html", "js/app.js", "js/movie.js", "js/audio.js"):
        replace_all(target / relative, f"?v={source_version}", f"?v={version}-preview")
    replace_once(target / "version.json", f'"version": "{source_version}"', f'"version": "{version}"')
    replace_once(target / "manifest.webmanifest", '"name": "OpenLR2"', f'"name": "OpenLR2 Preview {version}"')
    replace_once(target / "manifest.webmanifest", '"short_name": "OpenLR2"', '"short_name": "LR2 Preview"')

    sw = target / "sw.js"
    replace_all(sw, f"?v={source_version}", f"?v={version}-preview")
    replace_once(sw, f"const CACHE_NAME = 'openlr2-web-{source_version}';",
                 f"const CACHE_PREFIX = 'openlr2-web-preview-v{version}-';\n"
                 f"const CACHE_NAME = CACHE_PREFIX + '{version}-preview';")
    replace_once(
        sw,
        "keys.filter(function (k) { return k.startsWith(ROOT_CACHE_PREFIX) && !k.startsWith(PREVIEW_CACHE_PREFIX) && k !== CACHE_NAME; })",
        "keys.filter(function (k) { return k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME; })",
    )

    storage = target / "js/storage.js"
    replace_once(storage, "const DB_NAME = 'openlr2-web-fs';", f"const DB_NAME = 'openlr2-web-fs-preview-v{version}';")
    replace_once(
        storage,
        "const CORS_PROXY_KEY = 'openlr2-web-cors-proxy-template-v1';",
        f"const CORS_PROXY_KEY = 'openlr2-web-preview-cors-proxy-template-v1:{version}';",
    )
    ginger = target / "js/gingerrush.js"
    setting_match = re.search(r"const RESOLVER_SETTING_KEY = 'openlr2-web-gingerrush-resolver-v1:([^']+)';", ginger.read_text(encoding="utf-8"))
    if not setting_match:
        raise ValueError("expected GingerRush resolver setting key missing")
    replace_once(
        ginger,
        f"const RESOLVER_SETTING_KEY = 'openlr2-web-gingerrush-resolver-v1:{setting_match.group(1)}';",
        f"const RESOLVER_SETTING_KEY = 'openlr2-web-gingerrush-resolver-v1:{version}';",
    )
    replace_once(
        target / "js/app.js",
        "navigator.serviceWorker.register('sw.js', { scope: './' }).catch(function () {});",
        "navigator.serviceWorker.register('sw.js', { scope: './' }).catch(function () {});",
    )

    (target / "README-preview.txt").write_text(
        f"OpenLR2 Web {version} isolated preview\n\n"
        f"Publish this directory at /OpenLR2-Web/preview-v{version}/. Its worker has an explicit subpath scope, uses a version-specific cache prefix, and only cleans caches with that prefix. The app uses separate IndexedDB and localStorage proxy namespaces for v{version}, so it does not share the root app or other preview state.\n\n"
        "Use a fresh browser profile for the optional preview and synthetic-chart smoke test. Do not import an existing user database or private resources into this build. This directory contains only public app runtime files, the bundled upstream MPLUS font data, and its vendor license notices.\n",
        encoding="utf-8",
    )
    return target


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--version", default=VERSION, help="published preview version")
    args = parser.parse_args()
    print(prepare(args.source, args.destination, args.version))
