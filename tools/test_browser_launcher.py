"""Sandboxed real-Chromium smoke for the OpenLR2 Web launcher and canvas."""

import argparse
import json
import shutil
import threading
import zipfile
import io
import os
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright
from generate_browser_fixture import make_fixture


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


def open_settings(page):
    page.locator("#btn-settings").click()


def storage_bytes(page, path):
    return bytes(page.evaluate("p => Array.from(LR2Storage.readFile(p))", path))


def make_skin_archive():
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("SkinImport/Imported/skin.lr2skin", b"#INFORMATION,0,Synthetic import,CI,,0,640,480\n")
    return stream.getvalue()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=Path("browser-launcher-results"))
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    fixture = make_fixture(args.out / "synthetic-lr2-fixture.zip")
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
                executable_path=shutil.which("chromium"),
                chromium_sandbox=os.environ.get("OPENLR2_CHROMIUM_SANDBOX", "1") != "0",
            )
            page = browser.new_page(viewport={"width": 1280, "height": 800})
            page.route(
                "**/*",
                lambda route: route.continue_()
                if route.request.url.startswith(("http://127.0.0.1:", "http://localhost:"))
                else route.abort(),
            )
            page.add_init_script("""window.showDirectoryPicker = async () => ({
              name: 'lr2files', kind: 'directory', async *values() {
                yield { name: 'BMS', kind: 'directory', async *values() {
                  yield { name: 'linked-chart.bms', kind: 'file', async getFile() {
                    return new File(['synthetic linked chart'], 'linked-chart.bms');
                  }};
                }};
              }
            });""")
            page.on("pageerror", lambda error: errors.append("PAGEERROR " + str(error)))
            page.on(
                "console",
                lambda message: errors.append("CONSOLE " + message.text)
                if message.type == "error" and "net::ERR_FAILED" not in message.text
                else None,
            )
            try:
                page.goto(f"http://127.0.0.1:{server.server_port}/index.html")
                page.wait_for_selector("#boot-import", state="visible", timeout=30000)
                if page.locator("#advanced-actions").count():
                    raise RuntimeError("obsolete Advanced dropdown remains")
                report["fresh_install_path"] = page.locator("#boot-import").is_visible()
                report["stage"] = "native canvas WebGL2"
                report["webgl2"] = page.evaluate(
                    "!!document.querySelector('#canvas').getContext('webgl2')"
                )
                if not report["webgl2"]:
                    raise RuntimeError("Chromium canvas has no WebGL2 context")
                report["preview_preference_round_trip"] = []
                for value in ("0", "1", "0"):
                    open_settings(page)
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
                    open_settings(page)
                    actual = page.locator("[data-setting='select.preview']").input_value()
                    if actual != value:
                        raise RuntimeError(f"preview setting did not persist across immediate reload: {value} -> {actual}")
                    report["preview_preference_round_trip"].append(value)
                page.locator("#modal .row button", has_text="Close").click()
                report["stage"] = "synthetic assets and returning splash"
                page.locator("#boot-import").click()
                page.locator("#file-picker").set_input_files(str(fixture))
                page.wait_for_selector("#boot-start", state="visible", timeout=30000)
                for selector in ("#btn-existing-folder", "#btn-tables", "#btn-files", "#btn-free-space"):
                    if not page.locator(selector).is_visible():
                        raise RuntimeError(f"splash action is not visible: {selector}")
                guide = page.locator("#boot-body .note").evaluate("element => element.textContent")
                expected_guide = 'Select the "TABLES" in-game, select a difficulty folder (1-3 is recommended for new players), then select a chart and press Enter. Default 1P keys: Shift for scratch, then Z S X D C F V. Use the arrow keys to adjust speed in game. Gamepads and arcade controllers also work.'
                if guide != expected_guide:
                    raise RuntimeError("splash guide text differs from the requested copy")
                report["returning_splash_actions"] = True
                page.once("dialog", lambda dialog: dialog.accept())
                page.locator("#btn-existing-folder").click()
                page.wait_for_function("LR2Storage.exists('LR2files/BMS/linked-chart.bms')", timeout=15000)
                report["existing_folder_import"] = True

                config_before = storage_bytes(page, "LR2files/Config/config.xml")
                score = b"synthetic-score-record-do-not-delete"
                page.evaluate("bytes => LR2Storage.writeFileAtomic('LR2files/Database/Score/player.db', new Uint8Array(bytes))", list(score))
                page.evaluate("LR2Storage.persist()")
                page.locator("#btn-files").click()
                page.locator("#files-archive").click()
                page.locator("#file-picker").set_input_files({
                    "name": "synthetic-skin.zip", "mimeType": "application/zip", "buffer": make_skin_archive()
                })
                page.wait_for_function("LR2Storage.exists('LR2files/Theme/SkinImport/Imported/skin.lr2skin')", timeout=15000)
                report["skin_archive_import"] = True

                page.get_by_role("button", name="Close").click()
                page.locator("#btn-free-space").click()
                page.locator("#space-items").locator("input[type=checkbox]").first.check()
                selected_path = page.locator("#space-items input[type=checkbox]:checked").first.get_attribute("value")
                page.once("dialog", lambda dialog: dialog.accept())
                page.locator("#space-delete").click()
                page.wait_for_function("path => !LR2Storage.exists(path)", arg=selected_path, timeout=15000)
                if storage_bytes(page, "LR2files/Config/config.xml") != config_before:
                    raise RuntimeError("Free up space changed the settings/config file")
                if storage_bytes(page, "LR2files/Database/Score/player.db") != score:
                    raise RuntimeError("Free up space changed the synthetic score file")
                report["cleanup_preserved_config_score"] = True

                page.get_by_role("button", name="Close").click()
                page.reload()
                page.wait_for_selector("#boot-start", state="visible", timeout=30000)
                open_settings(page)
                if page.locator("[data-setting='select.preview']").input_value() != "0":
                    raise RuntimeError("settings were lost after returning splash reload")
                page.locator("#modal .row button", has_text="Close").click()
                page.locator("#btn-tables").click()
                page.locator("#modal").wait_for(state="visible")
                report["tables_open"] = True
                page.locator("#modal .row button", has_text="Close").click()

                report["stage"] = "fullscreen and mobile layout"
                page.locator("#btn-fullscreen").click()
                page.wait_for_function("!!(document.fullscreenElement || document.webkitFullscreenElement)", timeout=10000)
                # fullscreenElement is updated before fullscreenchange handlers
                # necessarily run. Wait for the actual launcher chrome state.
                page.wait_for_function("getComputedStyle(document.querySelector('#topbar')).display === 'none'", timeout=10000)
                if page.locator("#topbar").evaluate("e => getComputedStyle(e).display") != "none":
                    raise RuntimeError("top bar remained visible in fullscreen")
                page.keyboard.press("Escape")
                page.wait_for_timeout(200)
                escape_exited = page.evaluate("!(document.fullscreenElement || document.webkitFullscreenElement)")
                if not escape_exited:
                    page.evaluate("document.exitFullscreen()")
                page.wait_for_function("!(document.fullscreenElement || document.webkitFullscreenElement)", timeout=10000)
                page.wait_for_function("getComputedStyle(document.querySelector('#topbar')).display !== 'none'", timeout=10000)
                if not page.locator("#btn-fullscreen").is_visible():
                    raise RuntimeError("top bar did not return after fullscreen exit")
                page.set_viewport_size({"width": 360, "height": 640})
                page.wait_for_timeout(200)
                overflow = page.evaluate("document.documentElement.scrollWidth > window.innerWidth")
                if overflow:
                    raise RuntimeError("launcher has horizontal overflow at 360px")
                if not page.locator("#boot-start").is_visible():
                    raise RuntimeError("launch button is hidden at mobile size")
                report["fullscreen_enter_exit"] = True
                report["escape_exits_fullscreen"] = escape_exited
                report["mobile_360_no_overflow"] = True

                page.locator("#btn-free-space").click()
                page.locator("#space-all").click()
                page.once("dialog", lambda dialog: dialog.accept())
                page.locator("#space-delete").click()
                page.wait_for_function("!LR2Storage.exists('LR2files/Theme/SkinImport/Imported/skin.lr2skin')", timeout=15000)
                if storage_bytes(page, "LR2files/Config/config.xml") != config_before:
                    raise RuntimeError("Select-all cleanup changed the settings/config file")
                if storage_bytes(page, "LR2files/Database/Score/player.db") != score:
                    raise RuntimeError("Select-all cleanup changed the synthetic score file")
                report["cleanup_select_all_preserved_config_score"] = True
                if not page.evaluate("LR2Storage.exists('LR2files/Theme/LR2/Select/select.csv')"):
                    raise RuntimeError("Select-all cleanup removed the stock LR2 skin")
                if not page.evaluate("LR2Storage.exists('LR2files/Sound/lr2/decide.wav')"):
                    raise RuntimeError("Select-all cleanup removed the stock LR2 sound set")
                for soundset in ("lr2.lr2ss", "lr2-alt.lr2ss"):
                    path = "LR2files/Sound/" + soundset
                    if not page.evaluate("path => LR2Storage.exists(path)", path):
                        raise RuntimeError("Select-all cleanup removed a stock Beta 3 sound-set descriptor: " + soundset)
                page.get_by_role("button", name="Close").click()
                page.reload()
                page.wait_for_selector("#boot-start", state="visible", timeout=30000)
                report["cleanup_kept_default_assets_and_start"] = True
                report["stage"] = "launcher screenshot"
                page.screenshot(path=args.out / "launcher.png", full_page=True)
                page.locator("#btn-files").click()
                report["launcher_import_visible"] = page.locator("#files-archive").is_visible()
                if not report["launcher_import_visible"]:
                    raise RuntimeError("local archive import action is not accessible from the launcher")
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
