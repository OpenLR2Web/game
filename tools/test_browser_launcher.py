"""Sandboxed real-Chromium smoke for the v1.0.56 launcher and canvas."""

import argparse
import json
import shutil
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "web/site"


class StaticHandler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path.split("?", 1)[0] == "/api/health":
            body = b'{"openlr2Proxy":false}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()


def open_advanced_settings(page):
    advanced = page.locator("#advanced-actions")
    if not advanced.evaluate("element => element.open"):
        advanced.locator("summary").click()
    page.locator("#btn-settings").click()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=Path("browser-launcher-results"))
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    report = {"pass": False, "stage": "server"}
    errors = []
    server = ThreadingHTTPServer(
        ("127.0.0.1", 0), partial(StaticHandler, directory=SITE)
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            report["stage"] = "sandboxed Chromium launch"
            browser = pw.chromium.launch(
                executable_path=shutil.which("chromium"), chromium_sandbox=True
            )
            page = browser.new_page(viewport={"width": 1280, "height": 800})
            page.on("pageerror", lambda error: errors.append("PAGEERROR " + str(error)))
            page.on(
                "console",
                lambda message: errors.append("CONSOLE " + message.text)
                if message.type == "error"
                else None,
            )
            try:
                page.goto(f"http://127.0.0.1:{server.server_port}/index.html")
                page.wait_for_selector("#boot-import", state="visible", timeout=30000)
                report["stage"] = "native canvas WebGL2"
                report["webgl2"] = page.evaluate(
                    "!!document.querySelector('#canvas').getContext('webgl2')"
                )
                if not report["webgl2"]:
                    raise RuntimeError("Chromium canvas has no WebGL2 context")
                report["preview_preference_round_trip"] = []
                for value in ("0", "1", "0"):
                    open_advanced_settings(page)
                    field = page.locator("[data-setting='select.preview']")
                    field.select_option(value)
                    page.wait_for_function(
                        "expected => /<preview>\\s*" + value + "\\s*<\\/preview>/i.test("
                        "new TextDecoder('shift_jis').decode(LR2Storage.readFile('LR2files/Config/config.xml')))",
                        arg=value,
                        timeout=10000,
                    )
                    page.get_by_text("Launcher settings saved to native config.", exact=True).wait_for()
                    page.reload()
                    page.wait_for_selector("#boot-import", state="visible", timeout=30000)
                    open_advanced_settings(page)
                    actual = page.locator("[data-setting='select.preview']").input_value()
                    if actual != value:
                        raise RuntimeError(f"preview setting did not persist across immediate reload: {value} -> {actual}")
                    report["preview_preference_round_trip"].append(value)
                report["stage"] = "launcher screenshot"
                page.screenshot(path=args.out / "launcher.png", full_page=True)
                report["launcher_import_visible"] = page.locator("#boot-import").is_visible()
                if not report["launcher_import_visible"]:
                    raise RuntimeError("local archive import action is not visible")
                if errors:
                    raise RuntimeError("browser page errors: " + " | ".join(errors))
                report["pass"] = True
                report["stage"] = "complete"
            except Exception:
                if not page.is_closed():
                    page.screenshot(path=args.out / "failure.png", timeout=5000)
                raise
            finally:
                browser.close()
    except Exception as error:
        report["error"] = str(error)
    finally:
        report["console_errors"] = errors
        (args.out / "result.json").write_text(json.dumps(report, indent=2))
        server.shutdown()
    print(json.dumps(report))
    raise SystemExit(0 if report["pass"] else 1)


if __name__ == "__main__":
    main()
