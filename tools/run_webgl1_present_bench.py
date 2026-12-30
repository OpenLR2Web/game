#!/usr/bin/env python3
"""Run the local synthetic WebGL1 present benchmark in an installed browser."""
from __future__ import annotations

import argparse
import json
import shutil
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]
PAGE = ROOT / "tools" / "webgl1-present-bench.html"


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--browser", choices=("chromium", "firefox"), default="chromium")
    parser.add_argument("--executable", help="optional path to an already installed browser")
    parser.add_argument("--headed", action="store_true")
    parser.add_argument("--out", type=Path, default=Path("webgl1-present-bench.json"))
    args = parser.parse_args()

    handler = lambda *a, **kw: QuietHandler(*a, directory=str(ROOT), **kw)
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    url = f"http://127.0.0.1:{server.server_port}/tools/webgl1-present-bench.html"
    result = None
    try:
        with sync_playwright() as p:
            browser_type = getattr(p, args.browser)
            launch = {"headless": not args.headed}
            executable = args.executable
            if args.browser == "chromium" and not executable:
                executable = shutil.which("chromium") or shutil.which("google-chrome") or shutil.which("google-chrome-stable")
            if executable:
                launch["executable_path"] = executable
            # Keep the browser's normal sandbox. This is a local-only page.
            browser = browser_type.launch(**launch)
            context = browser.new_context(viewport={"width": 1280, "height": 720}, device_scale_factor=1)
            page = context.new_page()
            page.goto(url, wait_until="load", timeout=10_000)
            if page.locator("#run").is_disabled():
                raise RuntimeError(page.locator("#output").inner_text())
            page.locator("#run").click()
            announced = 0
            deadline = time.monotonic() + 20
            while time.monotonic() < deadline:
                phases = page.evaluate("window.__openlrBenchProgress || null")
                if phases:
                    while announced < len(phases):
                        print(json.dumps({"phase": phases[announced]}, ensure_ascii=False), flush=True)
                        announced += 1
                    if any(x.get("name") == "result" for x in phases):
                        result = page.evaluate("window.__openlrBenchResult")
                        break
                error = page.locator("#output").inner_text()
                if "ERROR:" in error:
                    raise RuntimeError(error)
                time.sleep(0.1)
            if result is None:
                text = page.locator("#output").inner_text()
                raise TimeoutError("benchmark exceeded 20 seconds; last output: " + text[:1000])
            browser.close()
    finally:
        server.shutdown()
        server.server_close()

    args.out.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(json.dumps({"result_file": str(args.out), "pixelParity": result.get("pixelParity"), "pixelReferencePass": result.get("pixelReferencePass"), "browser": result.get("browser"), "renderer": result.get("renderer"), "environment": result.get("environment")}))
    return 0 if result.get("pixelParity") and result.get("pixelReferencePass") else 2


if __name__ == "__main__":
    raise SystemExit(main())
