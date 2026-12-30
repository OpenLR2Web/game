"""Private loopback regression. Python >=3.11, playwright, sandboxed Chromium."""

import argparse, base64, functools, hashlib, io, json, os, re, shutil, sqlite3, tempfile, threading, time, zipfile, zlib
import subprocess
from urllib.parse import parse_qs, urlsplit
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from playwright.sync_api import sync_playwright
from PIL import Image
import numpy as np
from preview_fixture import (
    PREVIEW_STRESS_PATH,
    build_preview_stress_chart,
    find_indexed_preview_chart,
    presented_pixel,
)

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("stock", type=Path)
parser.add_argument("--fonts", type=Path)
parser.add_argument(
    "--site", type=Path, default=Path(__file__).resolve().parents[1] / "web/site"
)
parser.add_argument("--out", type=Path, default=Path("smoke-results"))
parser.add_argument(
    "--profile", choices=["legacy", "fresh", "settings"], default="legacy"
)
parser.add_argument(
    "--play", choices=["5", "7"], help="also drive stock selection with Enter"
)
parser.add_argument(
    "--skip-bga-visual", action="store_true",
    help="continue gameplay and later skin-select checks without the BGA pixel assertion",
)
parser.add_argument(
    "--chromium", type=Path,
    default=Path(os.environ["PLAYWRIGHT_CHROMIUM"]) if os.environ.get("PLAYWRIGHT_CHROMIUM") else None,
    help="sandboxed Chromium executable (defaults to system chromium)",
)
parser.add_argument("--browser", choices=["chromium", "firefox"], default="chromium")
parser.add_argument("--headed", action="store_true", help="run the browser with a visible window (use xvfb-run on Linux)")
parser.add_argument(
    "--menu-tests", action="store_true",
    help="click the stock native key-config and skin/sound menu entries and capture their scenes",
)
parser.add_argument(
    "--preview-stress", action="store_true",
    help="load a large synthetic silent BMS in the stock select scene and sample presented frames",
)
parser.add_argument(
    "--settled-perf", action="store_true",
    help="measure native select idle and repeated-scroll performance after startup has settled; implies synthetic table setup via --table-play",
)
parser.add_argument(
    "--perf-settle-seconds", type=int, default=10,
    help="unmeasured native select settle window before settled performance sampling",
)
parser.add_argument(
    "--perf-phase-seconds", type=int, default=15,
    help="duration of each settled idle/scroll measurement phase",
)
parser.add_argument(
    "--table-play", action="store_true",
    help="drive a missing native table chart through cancel, hash mismatch, correct import, resume, and reload",
)
parser.add_argument(
    "--skip-bga-check", action="store_true",
    help="skip only the synthetic BGA pixel assertions for focused non-BGA diagnostics",
)
parser.add_argument(
    "--skip-preview-scroll-check", action="store_true",
    help="focused diagnostics only: record rapid-scroll preview pixels without gating unrelated gameplay checks",
)
parser.add_argument(
    "--wmv-bga-only", action="store_true",
    help="stop after native synthetic WMV BGA rendering and state checks",
)
parser.add_argument(
    "--movie-orientation", choices=("mpeg1", "wmv2", "wmv3"),
    help="compare four asymmetric native BGA screenshot regions with an independent FFmpeg frame decode",
)
parser.add_argument(
    "--allow-empty-local-bgm", action="store_true",
    help="continue diagnostic audio checks when asynchronous local BGM decode is absent",
)
parser.add_argument("--native-table-matrix", type=Path, help="validate published metadata by opening each native wheel level")
parser.add_argument("--table-first-import", action="store_true", help="resolve and import the first archive without a previous attempt")
parser.add_argument("--bga-mode", type=int, choices=(1, 3), help="test-only native BGA mode override, applied after fresh-default checks")
parser.add_argument("--bga-size", type=int, choices=(0, 1), help="test-only native BGA size override, applied after fresh-default checks")
args = parser.parse_args()
if args.settled_perf and not args.table_play:
    parser.error("--settled-perf requires --table-play so the native wheel contains the synthetic large-table fixture")
if args.settled_perf and args.preview_stress:
    parser.error("--settled-perf must be measured separately from preview stress")
args.out.mkdir(parents=True, exist_ok=True)
start = time.monotonic()
result = {"profile": args.profile, "pass": False, "stage": "fixture"}
logs = []
SYNTHETIC_ARCHIVES = {}
score = "LR2files/Database/Score/player.db"
with zipfile.ZipFile(args.stock) as stock_zip:
    result["available_soundsets"] = sum(
        name.lower().endswith(".lr2ss") for name in stock_zip.namelist()
    )


class SmokeHandler(SimpleHTTPRequestHandler):
    def do_GET(self):
        request = urlsplit(self.path)
        if request.path.endswith("/api/health"):
            data = b'{"openlr2Proxy":false}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        if request.path == "/synthetic/table-chart.zip":
            variant = parse_qs(request.query).get("variant", ["correct"])[0]
            if variant == "forbidden":
                self.send_response(403)
                self.send_header("Content-Type", "application/json")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Content-Length", "2")
                self.end_headers()
                self.wfile.write(b"{}")
                return
            if variant == "cancel":
                # Keep the real browser fetch pending until the native Cancel
                # button aborts it. The test server never reads external data.
                time.sleep(12)
                data = SYNTHETIC_ARCHIVES["correct"]
            else:
                data = SYNTHETIC_ARCHIVES[variant]
            try:
                self.send_response(200)
                self.send_header("Content-Type", "application/zip")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError):
                pass
            return
        super().do_GET()


def chart_package(title):
    chart = (f"#PLAYER 1\n#TITLE {title}\n#ARTIST OpenLR2 Fixture\n#BPM 120\n"
             "#PLAYLEVEL 1\n#RANK 2\n#00111:0100\n").encode("utf-8")
    md5 = hashlib.md5(chart).hexdigest()
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        info = zipfile.ZipInfo(
            "synthetic-silent/table-chart.bms", date_time=(2020, 1, 1, 0, 0, 0)
        )
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = 0o100644 << 16
        archive.writestr(info, chart, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    return md5, chart, stream.getvalue()


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def settled_perf_capture(page, settle_seconds, phase_seconds):
    """Collect separate native ScreenFlip and browser rAF intervals.

    The first window is idle. The second sends ordinary ArrowDown pulses while
    the native select scene is open. Startup and the settle window are excluded.
    """
    require(settle_seconds >= 5, "settled performance needs at least five unmeasured settle seconds")
    require(phase_seconds >= 10, "settled performance phases must be at least ten seconds")
    page.wait_for_timeout(settle_seconds * 1000)
    page.evaluate("""() => {
      const api = window.__lr2Perf;
      if (!api || typeof api.record !== 'function') throw Error('native perf hook is unavailable');
      if (window.__settledPerf) return;
      const state = {active:false, native:[], gaps:[], tasks:[], lastRaf:0,
        keyDowns:0, phases:[], oldRecord:api.record.bind(api)};
      api.record = (t0, present, wait, isFlip) => {
        if (state.active && isFlip !== false) {
          const previous = state.native[state.native.length - 1];
          const t2 = t0 + present + wait;
          state.native.push({t0, present, wait, t2,
            work: previous ? Math.max(0, t0 - previous.t2) : 0,
            total: previous ? Math.max(0, t2 - previous.t2) : present + wait});
        }
        state.oldRecord(t0, present, wait, isFlip);
      };
      document.addEventListener('keydown', event => {
        if (state.active && event.code === 'ArrowDown') state.keyDowns++;
      }, true);
      try {
        new PerformanceObserver(list => {
          if (state.active) for (const entry of list.getEntries()) {
            if (entry.duration >= 50) state.tasks.push({start:entry.startTime,duration:entry.duration});
          }
        }).observe({entryTypes:['longtask']});
      } catch (_) {}
      const frame = now => {
        if (state.active && state.lastRaf) state.gaps.push(now - state.lastRaf);
        if (state.active) state.lastRaf = now;
        else state.lastRaf = 0;
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
      const percentile = (values, p) => {
        if (!values.length) return 0;
        const sorted = [...values].sort((a,b)=>a-b);
        return sorted[Math.min(sorted.length-1, Math.ceil(sorted.length*p)-1)];
      };
      const mean = values => values.length ? values.reduce((a,b)=>a+b,0)/values.length : 0;
      const summary = name => {
        const work = state.native.map(x=>x.work).slice(1);
        const present = state.native.map(x=>x.present);
        const wait = state.native.map(x=>x.wait);
        const total = state.native.map(x=>x.total).slice(1);
        const gaps = state.gaps;
        return {name, nativeFrames:state.native.length, rafCallbacks:gaps.length,
          nativeWorkMs:{mean:mean(work),p50:percentile(work,.5),p95:percentile(work,.95),p99:percentile(work,.99),max:work.length?Math.max(...work):0},
          nativePresentMs:{mean:mean(present),p50:percentile(present,.5),p95:percentile(present,.95)},
          nativeRafWaitMs:{mean:mean(wait),p50:percentile(wait,.5),p95:percentile(wait,.95)},
          screenFlipPeriodMs:{mean:mean(total),p50:percentile(total,.5),p95:percentile(total,.95)},
          browserRafGapMs:{mean:mean(gaps),p50:percentile(gaps,.5),p95:percentile(gaps,.95),p99:percentile(gaps,.99),max:gaps.length?Math.max(...gaps):0},
          longTasks50ms:state.tasks.length,longTaskMaxMs:state.tasks.length?Math.max(...state.tasks.map(x=>x.duration)):0,
          arrowDownKeydowns:state.keyDowns};
      };
      state.begin = name => {state.active=true;state.native=[];state.gaps=[];state.tasks=[];state.keyDowns=0;state.lastRaf=0;state.name=name;};
      state.end = () => {state.active=false;const result=summary(state.name);state.phases.push(result);return result;};
      state.summary = () => state.phases;
      window.__settledPerf = state;
    }""")
    phases = []
    page.evaluate("__settledPerf.begin('idle')")
    page.wait_for_timeout(phase_seconds * 1000)
    phases.append(page.evaluate("__settledPerf.end()"))
    page.screenshot(path=args.out / "settled-perf-idle-overlay-on.png")
    page.evaluate("document.querySelector('#lr2-perf').style.visibility='hidden'")
    page.evaluate("__settledPerf.begin('idle-overlay-off')")
    page.wait_for_timeout(phase_seconds * 1000)
    phases.append(page.evaluate("__settledPerf.end()"))
    page.screenshot(path=args.out / "settled-perf-idle-overlay-off.png")
    page.evaluate("__settledPerf.begin('scroll')")
    deadline = time.monotonic() + phase_seconds
    while time.monotonic() < deadline:
        page.keyboard.press("ArrowDown", delay=30)
        remaining = deadline - time.monotonic()
        if remaining > 0:
            page.wait_for_timeout(min(220, int(remaining * 1000)))
    phases.append(page.evaluate("__settledPerf.end()"))
    page.screenshot(path=args.out / "settled-perf-scroll.png")
    page.evaluate("""() => {
      const groups = {
        draw: ['drawArrays','drawElements','drawRangeElements','drawArraysInstanced','drawElementsInstanced'],
        upload: ['texImage2D','texSubImage2D','compressedTexImage2D','compressedTexSubImage2D',
          'compressedTexImage3D','compressedTexSubImage3D','bufferData','bufferSubData'],
        readback: ['readPixels','getBufferSubData'],
        syncState: ['finish','flush','getParameter','getError','checkFramebufferStatus','clientWaitSync','waitSync','fenceSync']
      };
      const owners = new Map(Object.entries(groups).flatMap(([group,names])=>names.map(name=>[name,group])));
      const state = {active:false,methods:Object.create(null),begin(){this.active=true;this.methods=Object.create(null);},
        end(){this.active=false;const out={};for(const [name,v] of Object.entries(this.methods)){
          const samples=v.samples.slice().sort((a,b)=>a-b);
          const at=p=>samples.length?samples[Math.min(samples.length-1,Math.ceil(samples.length*p)-1)]:0;
          out[name]={group:v.group,calls:v.calls,totalMs:v.totalMs,meanMs:v.calls?v.totalMs/v.calls:0,
            p50Ms:at(.5),p95Ms:at(.95),maxMs:v.maxMs,uploadBytes:v.uploadBytes};
        }
        const categories={};for(const [name,v] of Object.entries(out)){
          const c=categories[v.group]||={calls:0,totalMs:0,uploadBytes:0};
          c.calls+=v.calls;c.totalMs+=v.totalMs;c.uploadBytes+=v.uploadBytes;
        }
        return {patchedMethods:this.patchedMethods,categories,methods:out};}
      };
      const prototypes=[];
      for(const ctor of [window.WebGLRenderingContext,window.WebGL2RenderingContext]){
        if(ctor&&ctor.prototype&&!prototypes.includes(ctor.prototype))prototypes.push(ctor.prototype);
      }
      let patched=0;
      for(const proto of prototypes)for(const name of owners.keys()){
        const descriptor=Object.getOwnPropertyDescriptor(proto,name);
        if(!descriptor||typeof descriptor.value!=='function'||descriptor.value.__lr2TimedGl)continue;
        const original=descriptor.value,group=owners.get(name);
        const wrapped=function(...input){
          if(!state.active)return original.apply(this,input);
          const t0=performance.now();let result;
          try{result=original.apply(this,input);return result;}
          finally{
            const elapsed=performance.now()-t0;
            const metric=state.methods[name]||={group,calls:0,totalMs:0,maxMs:0,uploadBytes:0,samples:[]};
            metric.calls++;metric.totalMs+=elapsed;metric.maxMs=Math.max(metric.maxMs,elapsed);
            if(metric.samples.length<30000)metric.samples.push(elapsed);
            if(group==='upload'){
              for(const arg of input)if(ArrayBuffer.isView(arg)){metric.uploadBytes+=arg.byteLength;break;}
            }
          }
        };
        Object.defineProperty(wrapped,'__lr2TimedGl',{value:true});
        try{Object.defineProperty(proto,name,{...descriptor,value:wrapped});patched++;}catch(_){}
      }
      state.patchedMethods=patched;
      window.__webglDiag=state;
    }""")
    page.evaluate("__settledPerf.begin('scroll-webgl-instrumented'); __webglDiag.begin()")
    deadline = time.monotonic() + phase_seconds
    while time.monotonic() < deadline:
        page.keyboard.press("ArrowDown", delay=30)
        remaining = deadline - time.monotonic()
        if remaining > 0:
            page.wait_for_timeout(min(220, int(remaining * 1000)))
    gl_profile = page.evaluate("__webglDiag.end()")
    phases.append(page.evaluate("__settledPerf.end()"))
    phases[-1]["webglCalls"] = gl_profile
    page.screenshot(path=args.out / "settled-perf-scroll-webgl-instrumented.png")
    info = page.evaluate("""() => {
      const canvas=document.querySelector('canvas');
      let renderer=null, attributes=null;
      try { const gl=canvas.getContext('webgl2')||canvas.getContext('webgl');
        if(gl){const ext=gl.getExtension('WEBGL_debug_renderer_info');
          renderer=ext?{vendor:gl.getParameter(ext.UNMASKED_VENDOR_WEBGL),name:gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)}:null;
          attributes=gl.getContextAttributes();}}
      catch(_){}
      return {userAgent:navigator.userAgent,platform:navigator.platform,
        hardwareConcurrency:navigator.hardwareConcurrency,devicePixelRatio,
        viewport:{width:innerWidth,height:innerHeight},canvas:canvas?{width:canvas.width,height:canvas.height,
          cssWidth:canvas.getBoundingClientRect().width,cssHeight:canvas.getBoundingClientRect().height}:null,
        visibilityState:document.visibilityState,hasFocus:document.hasFocus(),
        renderer,attributes,scene:LR2App?.module?JSON.parse(new TextDecoder().decode(LR2Storage.readFile('nowstate.json'))).state:null};
    }""")
    return {"settleSeconds": settle_seconds, "phaseSeconds": phase_seconds,
            "overlayVisibility": ["visible", "hidden", "hidden", "hidden"],
            "environment": info, "phases": phases}


def decoded_reference_frame(payload, timestamp):
    """Decode one independent top-down RGB frame with FFmpeg for pixel comparison."""
    with tempfile.NamedTemporaryFile(suffix=".movie") as movie:
        movie.write(payload)
        movie.flush()
        decoded = subprocess.run([
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-ss", f"{max(0.0, timestamp):.6f}",
            "-i", movie.name, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
        ], check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
        return decoded.stdout


def verify_movie_orientation(page, args, result):
    """Compare a native movie frame with an independent FFmpeg decode."""
    trace = page.wait_for_function("""() => {
      const t = window.__legacyMovieTrace;
      if (!t || !t.created || !t.created.length) return false;
      const id = t.created[0].id, r = t.records[id];
      return r && r.uploadSuccess >= 10 && r.width > 0 && r.height > 0
        ? {id, mime:t.created[0].mime, bytes:t.created[0].bytes,
           time:r.time, width:r.width, height:r.height, uploaded:r.uploadSuccess,
           textureSamples:r.textureSamples || null} : false;
    }""", timeout=15000).json_value()
    movie_name = "bga-base.mpg" if args.movie_orientation == "mpeg1" else "bga-base.WMV"
    encoded = page.evaluate("""path => {
      const bytes = LR2Storage.readFile(path); let binary = '';
      for (let i=0; i<bytes.length; i+=0x8000)
        binary += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i+0x8000)));
      return btoa(binary);
    }""", "LR2files/BMS/Smoke/" + movie_name)
    # Take the screenshot while the static fixture is still playing. An upload
    # can precede the next native composition, so poll the expected BGA area
    # until the actual canvas contains color instead of assuming upload alone
    # means a visible frame.
    logical_points = [(320 + 240*x, 120 + 240*y)
                      for x, y in ((.12, .12), (.88, .12), (.12, .88), (.88, .88))]
    shot = None
    rendered = []
    live = None
    for _ in range(40):
        # Read/present the engine's current native backbuffer FBO immediately
        # before sampling. This avoids depending on a preserved default buffer.
        fbo_present = page.evaluate("""() => {
          if (typeof Module === 'undefined' || typeof Module._web_present_frame !== 'function') return false;
          Module._web_present_frame(); return true;
        }""")
        shot = Image.open(io.BytesIO(page.locator("#canvas").screenshot())).convert("RGB")
        rendered = [shot.getpixel(presented_pixel(x, y, shot.width, shot.height)) for x, y in logical_points]
        live = page.evaluate("""id => {
          const r = window.__legacyMovieTrace.records[id];
          return r && {time:r.time, width:r.width, height:r.height, uploaded:r.uploadSuccess,
                       textureSamples:r.textureSamples || null};
        }""", trace["id"])
        overlay_marker = shot.getpixel(presented_pixel(440, 240, shot.width, shot.height))
        if live and overlay_marker[0] > overlay_marker[2] * 2:
            break
        page.wait_for_timeout(100)
    screenshot_grid = {
        f"{x},{y}": shot.getpixel(presented_pixel(x, y, shot.width, shot.height))
        for y in (24, 120, 240, 360, 456)
        for x in (32, 160, 320, 480, 608)
    }
    nonblack_fraction = float(np.mean(np.any(np.asarray(shot) > 35, axis=2)))
    present_scale = min(shot.width / 640.0, shot.height / 480.0)
    present_offset = [(shot.width - 640.0*present_scale)/2.0,
                      (shot.height - 480.0*present_scale)/2.0]
    reference = decoded_reference_frame(base64.b64decode(encoded), live["time"] or 0.0)
    reference_image = Image.frombytes("RGB", (live["width"], live["height"]), reference)

    def source_sample(fx, fy):
        return reference_image.getpixel((int(fx * reference_image.width), int(fy * reference_image.height)))

    fractions = ((.12, .12), (.88, .12), (.12, .88), (.88, .88))
    decoded_samples = [source_sample(x, y) for x, y in fractions]
    texture_samples = (live.get("textureSamples") or {}).get("samples") or []
    # Stay away from the skin geometry's center and sample corresponding points
    # in all four asymmetric quadrants of the centered 640x480 presentation.
    direct_error = [sum(abs(a-b) for a, b in zip(src, out)) for src, out in zip(decoded_samples, rendered)]
    flipped_reference = decoded_samples[2:] + decoded_samples[:2]
    vertical_flip_error = [sum(abs(a-b) for a, b in zip(src, out)) for src, out in zip(flipped_reference, rendered)]
    texture_direct_error = ([sum(abs(a-b) for a, b in zip(src, out))
                             for src, out in zip(decoded_samples, texture_samples)]
                            if len(texture_samples) == 4 else None)
    texture_flipped_error = ([sum(abs(a-b) for a, b in zip(src, out))
                              for src, out in zip(flipped_reference, texture_samples)]
                             if len(texture_samples) == 4 else None)
    mime = "video/mpeg" if args.movie_orientation == "mpeg1" else "video/x-ms-asf"
    report = {
        "codec": args.movie_orientation, "decoder_frame_time": live["time"],
        "decoded_size": [reference_image.width, reference_image.height],
        "decoded_rgb_top_left_top_right_bottom_left_bottom_right": decoded_samples,
        "presented_rgb_top_left_top_right_bottom_left_bottom_right": rendered,
        "sample_rgb_l1_error": direct_error,
        "vertical_flip_sample_rgb_l1_error": vertical_flip_error,
        "uploaded_texture_direct_sample_rgb_l1_error": texture_direct_error,
        "uploaded_texture_vertical_flip_sample_rgb_l1_error": texture_flipped_error,
        "canvas_screenshot": [shot.width, shot.height], "movie_mime": trace["mime"],
        "frame_uploads": live["uploaded"], "canvas_bga_sample_grid": screenshot_grid,
        "uploaded_texture_samples": live["textureSamples"],
        "overlay_readiness_pixel": overlay_marker,
        "native_fbo_present": fbo_present, "canvas_nonblack_fraction": nonblack_fraction,
        "present_transform": {"scale": present_scale, "offset": present_offset},
    }
    result["movie_orientation"] = report
    page.screenshot(path=args.out / f"orientation-{args.movie_orientation}.png")
    require(trace["mime"] == mime and trace["bytes"] > 0,
            f"movie did not route through the expected native API: {trace}")
    require(sum(sum(abs(a-b) for a, b in zip(decoded_samples[i], decoded_samples[i+2])) for i in (0,1)) > 120,
            f"reference fixture is not sufficiently vertically asymmetric: {decoded_samples}")
    require(texture_direct_error is not None and max(texture_direct_error) < 120 and
            texture_flipped_error is not None and min(texture_flipped_error) > 120,
            f"uploaded movie texture did not preserve the independent frame's top/bottom orientation: {report}")
    require(max(direct_error) < 135,
            f"native presented image differs from decoded frame: {report}")


def open_settings(page):
    page.locator("#btn-settings").click()


def test_fresh_defaults_and_storage_cleanup(page, result, out, expect_fresh_defaults):
    defaults = page.evaluate("""() => {
      const decode = path => new TextDecoder('shift_jis').decode(LR2Storage.readFile(path));
      return {
        sort: LR2LauncherSettings.readTag(decode('LR2files/Config/config.xml'), 'select', 'sort', ''),
        bga: LR2LauncherSettings.readTag(decode('LR2files/Config/config.xml'), 'play', 'bga', ''),
        bgaSize: LR2LauncherSettings.readTag(decode('LR2files/Config/config.xml'), 'play', 'bgasize', ''),
        stockSkin: LR2Storage.exists('LR2files/Theme/LR2/Select/select.csv'),
        stockSound: LR2Storage.exists('LR2files/Sound/lr2/decide.wav'),
      };
    }""")
    if expect_fresh_defaults:
        result["fresh_native_defaults"] = defaults
        require(defaults["sort"] == "1", "fresh profile did not persist native title sort")
        require(defaults["bga"] == "3", "fresh profile did not persist native BGA Extend")
        require(defaults["bgaSize"] == "1", "fresh profile did not persist native BGA size Extend")
    require(defaults["stockSkin"] and defaults["stockSound"], "synthetic default LR2 assets are missing")

    page.evaluate("""async () => {
      const files = [
        ['LR2files/BMS/Cleanup Song/main.bms', '#TITLE Synthetic cleanup\\n'],
        ['LR2files/BMS/Cleanup Song/Nested/child.bme', '#TITLE Synthetic nested cleanup\\n'],
        ['LR2files/BMS/root-chart.bms', '#TITLE Direct root chart\\n'],
        ['LR2files/Theme/User Skin/skin.lr2skin', 'synthetic skin'],
        ['LR2files/Sound/User Set/set.lr2ss', 'synthetic sound'],
        ['LR2files/Linked Original/song.bms', '#TITLE Linked original\\n'],
      ];
      for (const [path, value] of files) {
        LR2Storage.mkdirp(path.slice(0, path.lastIndexOf('/')));
        LR2Storage.writeFile(path, new TextEncoder().encode(value));
      }
      await LR2Storage.persist();
    }""")
    inventory = page.evaluate("LR2App.storageInventory()")
    paths = [item["path"] for item in inventory]
    result["cleanup_inventory_before"] = paths
    require("LR2files/BMS/Cleanup Song" in paths, "cleanup inventory missed the containing BMS song folder")
    require("LR2files/BMS/Cleanup Song/Nested" in paths, "cleanup inventory missed a nested song folder")
    require(not any(path.lower().endswith((".bms", ".bme", ".bml", ".pms", ".bmson")) for path in paths),
            "cleanup inventory listed individual chart files")
    require(not any("/lr2/" in path.lower() for path in paths), "cleanup inventory listed stock LR2 assets")
    require(not any("Linked Original" in path for path in paths), "cleanup inventory included a linked original folder")

    protected = page.evaluate("""() => ({
      parent: LR2Storage.removeRecursive('LR2files/Theme'),
      alias: LR2Storage.removeRecursive('LR2files/Theme/../Theme/LR2'),
      soundFile: LR2Storage.unlink('LR2files/Sound/LR2/decide.wav'),
      soundset: LR2Storage.unlink('LR2files/Sound/lr2.lr2ss'),
      soundsetAlias: LR2Storage.removeRecursive('LR2files/Sound/../Sound/LR2-alt.lr2ss'),
    })""")
    require(protected == {"parent": False, "alias": False, "soundFile": False,
                          "soundset": False, "soundsetAlias": False},
            "native storage deletion path did not protect default LR2 assets")
    config_before = page.evaluate("Array.from(LR2Storage.readFile('LR2files/Config/config.xml'))")
    score_path = "LR2files/Database/Score/player.db"
    score_exists_before = page.evaluate("p=>LR2Storage.exists(p)", score_path)
    page.click("#btn-free-space")
    page.wait_for_selector("#space-items")
    page.screenshot(path=out / "free-space-before-delete.png")
    require("BMS song folder" in page.locator("#space-items").inner_text(),
            "Free up space did not show containing BMS folders")
    page.on("dialog", lambda dialog: dialog.accept())
    page.locator("#space-all").click()
    page.locator("#space-delete").click()
    page.wait_for_function("!LR2Storage.exists('LR2files/BMS/Cleanup Song')")
    page.wait_for_function("!LR2Storage.exists('LR2files/Theme/User Skin')")
    page.wait_for_function("!LR2Storage.exists('LR2files/Sound/User Set')")
    require(page.evaluate("LR2Storage.exists('LR2files/Theme/LR2/Select/select.csv')"),
            "Free up space removed the stock LR2 skin")
    require(page.evaluate("LR2Storage.exists('LR2files/Sound/lr2/decide.wav')"),
            "Free up space removed the stock LR2 sound set")
    require(page.evaluate("LR2Storage.exists('LR2files/Sound/lr2.lr2ss')"),
            "Free up space removed the stock LR2 sound-set descriptor")
    require(page.evaluate("LR2Storage.exists('LR2files/Sound/lr2-alt.lr2ss')"),
            "Free up space removed the alternate Beta 3 sound-set descriptor")
    require(page.evaluate("LR2Storage.exists('LR2files/BMS/root-chart.bms')"),
            "cleanup deleted an unlisted direct-root BMS file")
    require(page.evaluate("LR2Storage.exists('LR2files/Linked Original/song.bms')"),
            "cleanup deleted a linked original folder")
    require(page.evaluate("p=>LR2Storage.exists(p)", score_path) == score_exists_before,
            "cleanup changed the score database")
    require(page.evaluate("Array.from(LR2Storage.readFile('LR2files/Config/config.xml'))") == config_before,
            "cleanup changed native configuration")
    require("freed" in page.locator("#status").inner_text().lower(), "cleanup did not report freed bytes")
    result["cleanup_status"] = page.locator("#status").inner_text()
    result["cleanup_protected_defaults"] = True
    page.screenshot(path=out / "free-space-after-delete.png")
    page.get_by_text("Close", exact=True).click()
    page.reload()
    page.wait_for_selector("#boot-start", timeout=30000)
    # The storage-cleanup scenario above intentionally removes every stored
    # user skin folder, including this test's generated BrowserFixture. Restore
    # that isolated synthetic skin after the cleanup assertions so later native
    # gameplay/BGA tests exercise the requested chart rather than the stock
    # fallback skin. This mirrors the user's normal post-cleanup re-import flow
    # and does not change cleanup behavior or preserve user files.
    with zipfile.ZipFile(args.stock) as fixture_zip:
        fixture_skins = [
            (name.removeprefix("BrowserFixtureAssets/"), list(fixture_zip.read(name)))
            for name in fixture_zip.namelist()
            if name.startswith("BrowserFixtureAssets/LR2files/Theme/BrowserFixture/")
            and not name.endswith("/")
        ]
    require(fixture_skins, "generated BrowserFixture skin assets are missing from the test archive")
    page.evaluate("""async (files) => {
      for (const [path, bytes] of files) {
        LR2Storage.mkdirp(path.slice(0, path.lastIndexOf('/')));
        LR2Storage.writeFile(path, new Uint8Array(bytes));
      }
      await LR2Storage.persist();
    }""", fixture_skins)
    result["synthetic_fixture_restored_after_cleanup"] = len(fixture_skins)
    returning = page.evaluate("""() => {
      const cfg = new TextDecoder('shift_jis').decode(LR2Storage.readFile('LR2files/Config/config.xml'));
      return {
        sort: LR2LauncherSettings.readTag(cfg, 'select', 'sort', ''),
        bga: LR2LauncherSettings.readTag(cfg, 'play', 'bga', ''),
        bgaSize: LR2LauncherSettings.readTag(cfg, 'play', 'bgasize', ''),
        configBytes: Array.from(LR2Storage.readFile('LR2files/Config/config.xml')),
        stockSkin: LR2Storage.exists('LR2files/Theme/LR2/Select/select.csv'),
        stockSound: LR2Storage.exists('LR2files/Sound/lr2/decide.wav'),
        cleanupFolder: LR2Storage.exists('LR2files/BMS/Cleanup Song'),
        linkedOriginal: LR2Storage.exists('LR2files/Linked Original/song.bms'),
      };
    }""")
    result["returning_profile_after_cleanup_reload"] = returning
    require(returning["stockSkin"] and returning["stockSound"],
            "stock assets did not survive reload after cleanup")
    require(returning["configBytes"] == config_before,
            "cleanup or reload changed native config bytes")
    require(not returning["cleanupFolder"] and returning["linkedOriginal"],
            "cleanup result or linked original changed after reload")
    if expect_fresh_defaults:
        require(returning["sort"] == "1" and returning["bga"] == "3" and returning["bgaSize"] == "1",
                "fresh defaults did not survive launcher reload")
    if args.bga_mode is not None or args.bga_size is not None:
        require(expect_fresh_defaults, "BGA mode overrides are limited to isolated fresh-profile tests")
        page.evaluate("""([mode,size]) => {
          const configPath='LR2files/Config/config.xml';
          const openPath='LR2files/Config/openlr2-config.xml';
          const decode=path=>new TextDecoder('shift_jis').decode(LR2Storage.readFile(path));
          const config=decode(configPath), open=decode(openPath);
          const values=LR2LauncherSettings.readValues(config, open);
          if(mode!==null) values.bga=String(mode);
          if(size!==null) values.bgaSize=String(size);
          LR2LauncherSettings.saveConfig(LR2App.module, LR2Storage,
            LR2LauncherSettings.applyValues(config, open, values));
        }""", [args.bga_mode, args.bga_size])
        result["bga_test_override"] = {"mode": args.bga_mode, "size": args.bga_size}


def read(page, path):
    return bytes(page.evaluate("p=>Array.from(LR2Storage.readFile(p))", path))


def db(data):
    con = sqlite3.connect(":memory:")
    con.deserialize(data)
    require(
        con.execute("pragma integrity_check").fetchone() == ("ok",), "SQLite integrity"
    )
    return con


def wait_for_native_select(page, logs, result, label):
    offset = len(logs)
    page.click("#boot-start")
    for _ in range(240):
        page.wait_for_timeout(250)
        if any("Database check finished" in line for line in logs[offset:]):
            break
    else:
        raise RuntimeError(label + ": database scan timeout")
    # A fresh native session may not have written its first telemetry frame
    # yet. In particular, the table smoke clears persisted telemetry before
    # reload so an old SELECT/RESULT value cannot masquerade as current state.
    state = None
    for _ in range(80):
        try:
            state = json.loads(read(page, "nowstate.json"))
            break
        except Exception:
            page.wait_for_timeout(250)
    if state is None:
        # The native loop creates nowstate.json only after its first scene
        # input on a clean session. Use Up to reach song select without
        # confirming/opening the default BMS folder.
        page.keyboard.press("ArrowUp", delay=450)
        for _ in range(80):
            try:
                state = json.loads(read(page, "nowstate.json"))
                if state["state"] == "select":
                    return
            except Exception:
                pass
            page.wait_for_timeout(250)
    if state is None:
        raise RuntimeError(label + ": native state telemetry did not appear")
    if state["state"] != "select":
        page.keyboard.press("Enter", delay=450)
        for _ in range(80):
            state = json.loads(read(page, "nowstate.json"))
            if state["state"] == "select":
                return
            page.wait_for_timeout(250)
    else:
        return
    raise RuntimeError(label + ": native select did not open: " + str(state))


def run_native_table_play(page, logs, result, out, table_md5, correct_zip, mismatch_zip):
    result["stage"] = "native table placeholder Play"
    result["fresh_preview_default"] = page.evaluate("""() => {
      const xml = new TextDecoder('shift_jis').decode(LR2Storage.readFile('LR2files/Config/config.xml'));
      return LR2LauncherSettings.readValues(xml, '')['select.preview'];
    }""")
    require(result["fresh_preview_default"] == "0", "fresh browser profile did not default automatic previews to off")
    # Import the generated table only after the baseline BMS flow. This keeps
    # its native root wheel independent, then tests the feature on a fresh scan.
    table_root = page.evaluate("""async ({md5}) => {
      const header = new File([JSON.stringify({
        name:'Browser Native Smoke', symbol:'☆', data_url:'data.json'
      })], 'header.json', {type:'application/json'});
      const entries = [{level:'1', md5, title:'BrowserTableSilent', artist:'OpenLR2 Fixture'}];
      // Exercise the wheel's query execution with a predicate above 1024 bytes.
      for (let i = 0; i < 36; ++i) {
        entries.push({level:'1', md5:'f' + i.toString(16).padStart(31,'0'), title:'ZZ fixture ' + i});
      }
      const data = new File([JSON.stringify(entries)], 'data.json', {type:'application/json'});
      const imported = await LR2Tables.importTableFromFiles([header, data]);
      if (!imported.table.levels.some(level => level.entries.some(entry => entry.md5 === md5)))
        throw Error('synthetic table metadata did not preserve selected MD5');
      await LR2Tables.syncTableFolders();
      const nativeTableId = String(imported.table.id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
      const additionalRoot = 'LR2files/CustomFolder/TABLES/OPENLR2_TABLE_999_ADDITIONAL';
      const tableDir = LR2Storage.listDir(additionalRoot)
        .find(name => name.endsWith('_' + nativeTableId));
      if (!tableDir) throw Error('synthetic imported Additional table folder missing');
      return additionalRoot + '/' + tableDir + '/';
    }""", {"md5": table_md5})
    open_settings(page)
    # Keep only the synthetic table root in the native jukebox. The physical
    # BMS directory remains available for the baseline flow and later imports.
    page.locator('[data-setting="jukeboxPaths"]').fill(table_root)
    # Native table placeholders default to 7-key mode. Select that mode
    # explicitly so the native wheel's mode filter includes the synthetic row.
    page.locator('[data-setting="select.key"]').select_option("2")
    # Exercise the native missing-file guard with previews enabled.
    page.locator('[data-setting="select.preview"]').select_option("1")
    page.get_by_text("Save native settings", exact=True).click()
    page.get_by_text("Launcher settings saved to native config.", exact=True).wait_for(timeout=10000)
    page.get_by_text("Close", exact=True).click()
    result["table_test_jukebox_paths"] = page.evaluate("""() => {
      const xml = new TextDecoder('shift_jis').decode(LR2Storage.readFile('LR2files/Config/config.xml'));
      const values = LR2LauncherSettings.readValues(xml, '');
      return {paths: LR2LauncherSettings.readPaths(xml, false), keyFilter: values['select.key'], preview: values['select.preview']};
    }""")
    require(result["table_test_jukebox_paths"]["paths"] == [table_root],
            "launcher did not persist only the isolated native table root")
    require(result["table_test_jukebox_paths"]["keyFilter"] == "2",
            "launcher did not persist the native 7-key table test mode")
    require(result["table_test_jukebox_paths"]["preview"] == "1",
            "launcher did not persist the explicit preview-on test preference")
    # Reset only these generated smoke charts and their generated song index,
    # so native startup cannot restore its previous BMS cursor ahead of the
    # table root. The imported archive later writes a fresh synthetic BMS.
    page.evaluate("""async () => {
      LR2Storage.removeRecursive('LR2files/BMS/Smoke');
      LR2Storage.unlink('LR2files/Database/song.db');
      await LR2Storage.persist();
    }""")
    # nowstate.json is native telemetry persisted with the synthetic profile.
    # Remove the prior run's result/select state so the launcher helper can
    # distinguish the new native session from stale state after reload.
    page.evaluate("async () => { LR2Storage.unlink('nowstate.json'); await LR2Storage.persist(); }")
    page.reload()
    page.wait_for_selector("#boot-start", timeout=30000)
    # The reload above intentionally recreates the native launcher. Reinstall
    # the synthetic resolver in that page before the engine starts.
    page.evaluate("""() => {
      globalThis.__nativeTableTest={variant:'cancel',events:[]};
      const originalFetch=window.fetch.bind(window), test=globalThis.__nativeTableTest;
      window.fetch=async (input,init={}) => {
        const url=typeof input==='string'?input:input?.url||'';
        if(!url.startsWith('https://gingerrush2pixeldrain-api.dokishep.workers.dev/download/package/'))
          return originalFetch(input,init);
        const variant=test.variant,md5=url.slice(url.lastIndexOf('/')+1);
        test.events.push({type:'resolver',md5,variant});
        if(variant==='cancel') {
          test.events.push({type:'resolver-pending',variant});
          const signal=init.signal||input?.signal;
          return await new Promise((resolve,reject)=>{
            const abort=()=>{test.events.push({type:'abort',variant});reject(new DOMException('Aborted','AbortError'));};
            if(signal?.aborted) abort(); else signal?.addEventListener('abort',abort,{once:true});
          });
        }
        if(variant==='forbidden') return new Response(JSON.stringify({error:'embed_not_allowed'}),
          {status:403,headers:{'Content-Type':'application/json'}});
        if(variant==='server-error') return new Response(JSON.stringify({error:'invalid_song_list',upstreamStatus:502}),
          {status:502,headers:{'Content-Type':'application/json'}});
        return new Response(JSON.stringify({fileName:'synthetic-table.zip',
          downloadURL:'https://pixeldrain.net/api/filesystem/AbCd1234/%E6%97%A5/sub/Example%20Track.7z',songs:[{md5}]}),
          {status:200,headers:{'Content-Type':'application/json'}});
      };
    }""")
    persisted_roots = page.evaluate("""() => {
      const xml = new TextDecoder('shift_jis').decode(LR2Storage.readFile('LR2files/Config/config.xml'));
      return LR2LauncherSettings.readPaths(xml, false);
    }""")
    require(persisted_roots[:1] == [table_root], "native table root did not survive launcher reload")
    wait_for_native_select(page, logs, result, "table test")
    table_preview_log_start = len(logs)
    rows = db(read(page, "LR2files/Database/song.db"))
    placeholder = rows.execute("select title,path,mode from song where lower(hash)=lower(?)", (table_md5,)).fetchone()
    result["table_placeholder_row"] = placeholder
    require(placeholder and placeholder[1].startswith("OPENLR2_TABLE_PENDING/"),
            "synthetic catalog did not create a native missing-chart placeholder")
    page.wait_for_timeout(700)
    preview_parse = f"ParseBmsFile({placeholder[1]})"
    result["missing_placeholder_preview_parse"] = any(preview_parse in line for line in logs[table_preview_log_start:])
    require(not result["missing_placeholder_preview_parse"],
            "native song select tried to preview a missing table placeholder")
    result["table_folder_rows"] = rows.execute(
        "select title,path,type,parent,command from folder where path like ? order by path",
        (table_root + "%",),
    ).fetchall()

    require(any(len(row[4] or '') > 1024 for row in result["table_folder_rows"]),
            "native wheel fixture did not register a long predicate")

    def test_state():
        return page.evaluate("globalThis.__nativeTableTest")

    # Capture native polling states; the terminal failure UI can be cleared
    # within one frame when the C++ select loop consumes it.
    page.evaluate("""() => {
      const original = LR2GingerRush.nativeChartStatus.bind(LR2GingerRush);
      globalThis.__nativeStatusEvents = [];
      LR2GingerRush.nativeChartStatus = hash => {
        const status = original(hash);
        __nativeStatusEvents.push(status);
        return status;
      };
    }""")
    # This synthetic profile points the native jukebox only at the imported
    # table root. Traverse its table → level → placeholder with native keys.
    if args.table_first_import:
        page.evaluate("__nativeTableTest.variant='success'")
    navigation = []
    navigation_keys = ["Enter", "Enter", "Enter"]
    for attempt, key in enumerate(navigation_keys):
        before = json.loads(read(page, "nowstate.json"))
        page.keyboard.press(key, delay=150)
        page.wait_for_timeout(1600)
        if any(e["type"] == "resolver" for e in test_state()["events"]):
            break
        state = json.loads(read(page, "nowstate.json"))
        navigation.append({"key": key, "before": before, "after": state})
        require(state["state"] == "select", f"native table navigation left song select: {state}")
    else:
        result["table_navigation_states"] = navigation
        shot = page.screenshot(path=out / "table-wheel-navigation-failed.png")
        result["table_wheel_debug"] = page.evaluate("""() => {
          const c=document.querySelector('#canvas'),r=c.getBoundingClientRect();
          return {activeElement:document.activeElement?.id||document.activeElement?.tagName,
            canvas:{left:r.left,top:r.top,width:r.width,height:r.height,bitmapWidth:c.width,bitmapHeight:c.height},
            view:globalThis.__lr2Host.view};
        }""")
        result["table_wheel_png"] = "data:image/png;base64," + base64.b64encode(shot).decode("ascii")
        raise RuntimeError("native TABLES wheel did not reach the missing chart Play action")
    result["table_navigation_states"] = navigation
    result["table_navigation_events"] = test_state()["events"]
    if args.table_first_import:
        page.wait_for_function("document.querySelector('.lr2-native-table-source')?.href==='https://pixeldrain.net/d/AbCd1234/%E6%97%A5/sub/Example%20Track.7z'")
        viewer = page.locator(".lr2-native-table-source")
        with page.expect_popup() as popup:
            viewer.click()
        viewer_page = popup.value
        viewer_page.wait_for_url("https://pixeldrain.net/d/AbCd1234/%E6%97%A5/sub/Example%20Track.7z")
        viewer_page.get_by_text("Synthetic Pixeldrain viewer", exact=True).wait_for()
        result["table_viewer_url"] = viewer_page.url
        viewer_page.close()
        page.bring_to_front()
        require(not result["blocked_pixeldrain_requests"], "archive or unexpected provider route requested")
        start = len(logs)
        page.locator("#lr2-native-table-download .lr2-native-table-file").set_input_files({
            "name": "synthetic-first.zip", "mimeType": "application/zip", "buffer": correct_zip,
        })
        path = None
        for _ in range(200):
            parsed = [line.split("ParseBmsFile(", 1)[1].split(")", 1)[0] for line in logs[start:]
                      if "ParseBmsFile(" in line and "/table-chart.bms)" in line]
            state = json.loads(read(page, "nowstate.json"))
            if parsed and state["state"] in ("play", "result"):
                path = parsed[-1]
                break
            page.wait_for_timeout(250)
        require(path and hashlib.md5(read(page, path)).hexdigest() == table_md5,
                "gameplay did not parse the exact archive on the first import")
        require([event["variant"] for event in test_state()["events"] if event["type"] == "resolver"] == ["success"],
                "first import made more than one resolver request")
        result["table_first_import"] = {"path": path, "scene": state["state"]}
        page.reload()
        page.wait_for_selector("#boot-start", timeout=30000)
        require(hashlib.md5(read(page, path)).hexdigest() == table_md5,
                "first-import chart did not persist after reload")
        wait_for_native_select(page, logs, result, "first-import reload")
        reloaded = db(read(page, "LR2files/Database/song.db"))
        require(reloaded.execute("SELECT 1 FROM song WHERE hash = ?", (table_md5,)).fetchone(),
                "table-only jukebox lost the imported chart from its native index")
        page.evaluate("""() => {
          const fetchOriginal = window.fetch.bind(window);
          window.fetch = (input, init) => String(input).includes('/download/package/')
            ? Promise.reject(Error('Unexpected resolver after reload')) : fetchOriginal(input, init);
        }""")
        local = page.evaluate("hash => LR2GingerRush.startNativeChart(hash)", table_md5)
        require(local.get("ready") and local.get("local") and local.get("path") == path,
                "reopening the imported chart did not resolve to the exact local file")
        result["table_play_pass"] = True
        return
    page.wait_for_function("window.__nativeTableTest.events.some(e=>e.type==='resolver-pending'&&e.variant==='cancel')", timeout=10000)
    page.screenshot(path=out / "table-wheel-before-play.png")
    page.wait_for_selector("#lr2-native-table-download:not([hidden]) .lr2-native-table-cancel:not([hidden])", timeout=10000)
    page.screenshot(path=out / "table-download-cancel-pending.png")
    page.locator("#lr2-native-table-download .lr2-native-table-cancel").click()
    # Native polling can clear the terminal UI label within one frame. Verify
    # the actual AbortSignal event from the controlled fetch and the native
    # status reset instead of racing the short-lived message text.
    page.wait_for_function("window.__nativeTableTest.events.some(e=>e.type==='abort'&&e.variant==='cancel')", timeout=10000)
    result["table_cancel_ui"] = page.locator(".lr2-native-table-download-label").text_content()
    result["table_cancel_events"] = test_state()["events"]
    page.wait_for_function("hash=>LR2GingerRush.nativeChartStatus(hash)==='idle'", arg=table_md5, timeout=10000)
    require(json.loads(read(page, "nowstate.json"))["state"] == "select", "cancelled table Play left song select")

    # A synthetic HTTP 403 from the URL-only resolver opens a manual fallback.
    # Escape closes it safely while leaving the selected placeholder in song select.
    page.evaluate("__nativeTableTest.variant='forbidden'; __nativeStatusEvents.length=0")
    page.keyboard.press("Enter", delay=180)
    page.wait_for_selector("#lr2-native-table-download:not([hidden]) .lr2-native-table-choose:not([hidden])", timeout=20000)
    result["table_fallback_error"] = page.locator(".lr2-native-table-download-label").text_content()
    result["table_fallback_source"] = page.locator(".lr2-native-table-source").get_attribute("href")
    require("403" in result["table_fallback_error"], "HTTP 403 did not explain manual fallback")
    require(result["table_fallback_source"].startswith("https://"), "manual fallback has no safe provider page")
    page.keyboard.press("Escape")
    page.wait_for_function("hash=>LR2GingerRush.nativeChartStatus(hash)==='idle'", arg=table_md5, timeout=10000)
    result["table_cancelled_fallback_events"] = test_state()["events"]
    require(json.loads(read(page, "nowstate.json"))["state"] == "select", "fallback cancellation left song select")

    # A permanent synthetic 502 schema error shows the Worker error code and
    # upstream HTTP status in the real manual dialog without retrying.
    page.evaluate("__nativeTableTest.variant='server-error'; __nativeStatusEvents.length=0")
    resolver_before = len([e for e in test_state()["events"] if e["type"] == "resolver"])
    page.keyboard.press("Enter", delay=180)
    page.wait_for_selector("#lr2-native-table-download:not([hidden]) .lr2-native-table-choose:not([hidden])", timeout=20000)
    result["table_502_fallback_error"] = page.locator(".lr2-native-table-download-label").text_content()
    require("Resolver HTTP 502; upstream HTTP 502 (invalid_song_list)" in result["table_502_fallback_error"],
            "HTTP 502 did not surface its safe resolver error and upstream status")
    resolver_after = [e for e in test_state()["events"] if e["type"] == "resolver"]
    require(len(resolver_after) == resolver_before + 1 and resolver_after[-1]["variant"] == "server-error",
            "permanent metadata schema error was retried")
    page.keyboard.press("Escape")
    page.wait_for_function("hash=>LR2GingerRush.nativeChartStatus(hash)==='idle'", arg=table_md5, timeout=10000)
    require(json.loads(read(page, "nowstate.json"))["state"] == "select",
            "HTTP 502 fallback cancellation left song select")

    # Retry the denied provider, then import a different synthetic BMS locally.
    # Exact MD5 mismatch must keep the dialog open for another selection.
    page.evaluate("__nativeTableTest.variant='forbidden'; __nativeStatusEvents.length=0")
    page.keyboard.press("Enter", delay=180)
    page.wait_for_selector("#lr2-native-table-download:not([hidden]) .lr2-native-table-choose:not([hidden])", timeout=20000)
    page.locator("#lr2-native-table-download .lr2-native-table-file").set_input_files({
        "name": "synthetic-mismatch.zip", "mimeType": "application/zip", "buffer": mismatch_zip,
    })
    page.wait_for_function("document.querySelector('.lr2-native-table-download-label')?.textContent.includes('did not contain the selected chart MD5')", timeout=20000)
    require(not page.locator("#lr2-native-table-download").evaluate("e=>e.hidden"),
            "local archive MD5 mismatch closed the fallback dialog")
    result["table_local_mismatch"] = page.locator(".lr2-native-table-download-label").text_content()
    # Native archive import stores the chart under LR2files/BMS. Add that root
    # after the table-only selection step so rescan can make the exact chart
    # playable without letting the pre-import BMS wheel obscure this test.
    page.evaluate("""async () => {
      const decoder=new TextDecoder('shift_jis');
      const docs={config:decoder.decode(LR2Storage.readFile('LR2files/Config/config.xml')),
        openlr2:decoder.decode(LR2Storage.readFile('LR2files/Config/openlr2-config.xml'))};
      const values=LR2LauncherSettings.readValues(docs.config,docs.openlr2);
      values.jukeboxPaths = [values.jukeboxPaths,'LR2files/BMS/'].filter(Boolean).join(String.fromCharCode(10));
      const next=LR2LauncherSettings.applyValues(docs.config,docs.openlr2,values);
      LR2LauncherSettings.saveConfig(LR2App.module,LR2Storage,next);
      await LR2Storage.persist();
    }""")
    # Retry is an explicit provider request and returns only synthetic public
    # metadata. The archive still enters through Chromium's local file picker.
    page.evaluate("__nativeTableTest.variant='success'")
    page.locator("#lr2-native-table-download .lr2-native-table-retry").click()
    page.wait_for_selector("#lr2-native-table-download:not([hidden]) .lr2-native-table-choose:not([hidden])", timeout=20000)
    page.wait_for_function("document.querySelector('.lr2-native-table-source')?.href==='https://pixeldrain.net/d/AbCd1234/%E6%97%A5/sub/Example%20Track.7z'", timeout=10000)
    result["table_success_link"] = page.locator(".lr2-native-table-source").get_attribute("href")
    result["table_success_before_import_events"] = test_state()["events"]
    # The retry is an explicit provider attempt only. A correct local file is
    # then selected through Chromium's real file input; no ZIP is fetched.
    play_log_start = len(logs)
    page.locator("#lr2-native-table-download .lr2-native-table-file").set_input_files({
        "name": "synthetic-correct.zip", "mimeType": "application/zip", "buffer": correct_zip,
    })
    for _ in range(240):
        state = json.loads(read(page, "nowstate.json"))
        if (state["state"] in ("play", "result") and any(
                "ParseBmsFile(" in line and "/table-chart.bms)" in line
                for line in logs[play_log_start:])):
            break
        page.wait_for_timeout(250)
    result["table_resume_state"] = state
    result["table_import_diagnostics"] = page.evaluate("""async hash => {
      const charts=await LR2Tables.ensureCharts(true),entry=charts.get(hash);
      const nativePath=LR2GingerRush.nativeChartPath(hash);
      const label=document.querySelector('.lr2-native-table-download-label');
      return {nativeStatus:LR2GingerRush.nativeChartStatus(hash),nativePath,
        chartPresent:!!entry,chartPath:entry&&entry.path,
        dialogVisible:!!document.querySelector('#lr2-native-table-download:not([hidden])'),
        dialogLabel:label&&label.textContent,
        jukeboxPaths:LR2LauncherSettings.readPaths(
          new TextDecoder('shift_jis').decode(LR2Storage.readFile('LR2files/Config/config.xml')),false)};
    }""", table_md5)
    result["table_success_events"] = test_state()["events"]
    require(state["state"] in ("play", "result"), "verified local chart did not enter gameplay on first import")
    require(any("ParseBmsFile(" in line and "/table-chart.bms)" in line for line in logs[play_log_start:]),
            "first resumed gameplay did not parse the imported chart")
    resolvers = [e["md5"] for e in result["table_success_events"] if e["type"] == "resolver"]
    variants = [e["variant"] for e in result["table_success_events"] if e["type"] == "resolver"]
    require(resolvers == [table_md5] * 5, "native Play did not resolve the exact selected MD5 on each explicit retry")
    require(variants == ["cancel", "forbidden", "server-error", "forbidden", "success"],
            "native Play did not exercise cancellation, permanent HTTP 502, HTTP 403, and permitted metadata retry in order")
    link = page.locator("#lr2-native-table-download .lr2-native-table-source").get_attribute("href")
    require(link == "https://pixeldrain.net/d/AbCd1234/%E6%97%A5/sub/Example%20Track.7z",
            "resolver success did not expose the permitted Pixeldrain link in the handoff")
    require(not any("/api/file/" in url or ".zip" in url.lower() or ".7z" in url.lower()
                    for url in result["blocked_pixeldrain_requests"]),
            "browser attempted an archive URL instead of an ordinary provider page")
    path = page.evaluate("""async hash => {
      const charts=await LR2Tables.ensureCharts(true),entry=charts.get(hash);
      if(!entry)throw Error('exact selected MD5 absent after import');
      return entry.path;
    }""", table_md5)
    result["table_import_path"] = path
    imported = read(page, path)
    require(hashlib.md5(imported).hexdigest() == table_md5, "imported local BMS does not match selected MD5")
    page.screenshot(path=out / "table-auto-resumed.png")
    page.reload()
    page.wait_for_selector("#boot-start", timeout=30000)
    require(page.evaluate("p=>LR2Storage.exists(p)", path), "verified table chart did not persist in local storage")
    persisted = read(page, path)
    result["table_persisted_md5"] = hashlib.md5(persisted).hexdigest()
    require(result["table_persisted_md5"] == table_md5, "persisted chart MD5 changed after browser reload")
    result["table_play_pass"] = True


def run_native_table_matrix(page, logs, result, metadata_dir):
    result["stage"] = "native Normal 1 and Normal 2 wheel matrix"
    measurements = []
    for normal in ("normal1", "normal2"):
        header = json.loads((metadata_dir / f"{normal}-header.json").read_text())
        data = json.loads((metadata_dir / f"{normal}.json").read_text())
        expected = {}
        for row in data:
            digest = str(row.get("md5") or "").strip().lower()
            if re.fullmatch("[a-f0-9]{32}", digest):
                expected.setdefault(str(row["level"]), set()).add(digest)
        root = page.evaluate("""async ([header, data]) => {
          const file = (value, name) => new File([JSON.stringify(value)], name, {type:'application/json'});
          const imported = await LR2Tables.importTableFromFiles([file(header,'header.json'), file(data,'data.json')]);
          const id = imported.table.id.replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,48);
          const base = 'LR2files/CustomFolder/TABLES/';
          const dir = LR2Storage.listDir(base).find(name => name.endsWith('_' + id));
          if (!dir) throw Error('Generated table root was not found');
          return base + dir + '/';
        }""", [header, data])
        open_settings(page)
        page.locator('[data-setting="jukeboxPaths"]').fill(root)
        page.locator('[data-setting="select.key"]').select_option("2")
        page.get_by_text("Save native settings", exact=True).click()
        page.get_by_text("Launcher settings saved to native config.", exact=True).wait_for(timeout=10000)
        page.get_by_text("Close", exact=True).click()

        for persisted in (False, True):
            page.evaluate("""async persisted => {
              LR2Storage.removeRecursive('LR2files/BMS/Smoke');
              if (!persisted) LR2Storage.unlink('LR2files/Database/song.db');
              LR2Storage.unlink('nowstate.json');
              await LR2Storage.persist();
            }""", persisted)
            page.reload()
            page.wait_for_selector("#boot-start", timeout=30000)
            wait_for_native_select(page, logs, result, normal)
            index = db(read(page, "LR2files/Database/song.db"))
            levels = index.execute(
                "SELECT title, command FROM folder WHERE path LIKE ? AND path != ? ORDER BY path",
                (root + "%", root),
            ).fetchall()
            require(len(levels) == len(expected), f"{normal}: native level count mismatch")
            require(index.execute("SELECT count(*) FROM folder WHERE path = ?", (root,)).fetchone()[0] == 1,
                    f"{normal}: duplicate table root")

            def press_and_count(key, kind, count, label):
                offset = len(logs)
                page.keyboard.press(key, delay=125)
                pattern = rf"成功　{kind}数は(\d+)です"
                for _ in range(100):
                    matches = [int(m.group(1)) for line in logs[offset:] if (m := re.search(pattern, line))]
                    if matches:
                        require(matches[-1] == count, f"{label}: native {kind} count {matches[-1]}, expected {count}")
                        # The loader logs before the wheel's Enter debounce (200 ms) expires.
                        page.wait_for_timeout(450)
                        return
                    page.wait_for_timeout(100)
                raise RuntimeError(f"{label}: no native {kind} count after {key}; tail {logs[offset:][-12:]}")

            press_and_count("Enter", "フォルダ", len(levels), normal)
            for index_number, (title, predicate) in enumerate(levels):
                level = title.removeprefix(header["symbol"])
                wanted = expected[level]
                found = {h for h, in index.execute("SELECT DISTINCT song.hash FROM song WHERE " + predicate)}
                require(found == wanted, f"{normal} {title}: MD5 membership mismatch")
                press_and_count("Enter", "曲", len(wanted), f"{normal} {title} persisted={persisted}")
                press_and_count("ArrowLeft", "フォルダ", len(levels), f"{normal} {title} back")
                if index_number + 1 < len(levels):
                    page.keyboard.press("ArrowDown", delay=85)
                    page.wait_for_timeout(350)
            measurements.append({"table": normal, "persisted": persisted, "levels": len(levels)})
            result["table_matrix"] = measurements
            page.evaluate("async () => { await LR2Storage.persist(); }")
            page.reload()
            page.wait_for_selector("#boot-start", timeout=30000)
    result["table_matrix"] = measurements


def run(page, url, archive):
    page.on("console", lambda m: logs.append(m.text))
    # Synthetic table titles contain Japanese/Unicode. Keep Windows hosted
    # runner's cp1252 stdout from aborting the diagnostic callback.
    page.on("console", lambda m: print(m.text[:180].encode("ascii", "backslashreplace").decode("ascii"), flush=True))
    page.on("pageerror", lambda e: logs.append("PAGEERROR " + str(e) + str(e.stack)))
    page.on(
        "response",
        lambda r: (
            result.update(wasm=[r.status, r.headers.get("content-type")])
            if r.url.endswith("/openlr2.wasm")
            else None
        ),
    )
    page.set_default_timeout(30000)
    table_md5 = None
    if args.table_play:
        table_md5, table_chart, correct_zip = chart_package("BrowserTableSilent")
        _, _, mismatch_zip = chart_package("BrowserTableDifferent")
        SYNTHETIC_ARCHIVES.update(cancel=correct_zip, mismatch=mismatch_zip, correct=correct_zip)
        result["table_fixture_md5"] = table_md5
        catalog_rows = [
            {"id":"table-33","name":"通常難易度表","symbol":"☆","easyName":"Normal 1","classification":"General","status":"available","category":"SP","sourceUrl":"https://darksabun.club/table/archive/normal1/","headerUrlLocal":"/tables/table-33/header.json","dataLocalUrl":"/tables/table-33/data.json"},
            {"id":"bms-7","name":"発狂BMS難易度表","symbol":"★","easyName":"Insane 1","classification":"General","status":"available","category":"SP","sourceUrl":"https://darksabun.club/table/archive/insane1/","headerUrlLocal":"/tables/bms-7/header.json","dataLocalUrl":"/tables/bms-7/data.json"},
            {"id":"new-generation","name":"NEW GENERATION 通常難易度表","symbol":"▽","easyName":"Normal 2","classification":"General","status":"available","category":"SP","sourceUrl":"https://rattoto10.jounin.jp/table.html","headerUrlLocal":"/tables/new-generation/header.json","dataLocalUrl":"/tables/new-generation/data.json"},
            {"id":"new-generation-2","name":"NEW GENERATION 発狂難易度表","symbol":"▼","easyName":"Insane 2","classification":"General","status":"available","category":"SP","sourceUrl":"https://rattoto10.jounin.jp/table_insane.html","headerUrlLocal":"/tables/new-generation-2/header.json","dataLocalUrl":"/tables/new-generation-2/data.json"},
            {"id":"table-53","name":"カスタム通常難易度表","symbol":"c☆","classification":"Personal","status":"available","category":"SP","sourceUrl":"https://dl.dropboxusercontent.com/s/zer8j7lhl6acbdr/custom_normal2.html","headerUrlLocal":"/tables/table-53/header.json","dataLocalUrl":"/tables/table-53/data.json"},
            {"id":"aery","name":"Aery","symbol":"⑤","classification":"Other","status":"link-only","supersededBy":"5keys-aery","category":"SP","sourceUrl":"https://hibyethere.github.io/table/","headerUrlLocal":"/tables/aery/header.json","dataLocalUrl":"/tables/aery/data.json"},
            {"id":"5keys-aery","name":"5KEYS AERY","symbol":"⑤","classification":"Primary GingerRush table","status":"available","category":"Others","sourceUrl":"https://asumatoki.kr/table/aery/","headerUrlLocal":"/tables/5keys-aery/header.json","dataLocalUrl":"/tables/5keys-aery/data.json"},
            {"id":"stella-uploader-full","name":"Stella Uploader (Full)","symbol":"sU","classification":"Primary GingerRush table","status":"available","category":"Others","sourceUrl":"https://stellabms.xyz/upload_full.html","headerUrlLocal":"/tables/stella-uploader-full/header.json","dataLocalUrl":"/tables/stella-uploader-full/data.json"},
        ]
        normal1_fixture = json.loads((Path(__file__).parent / "fixtures/normal1-table33-metadata.json").read_text(encoding="utf-8"))
        catalog = {"schemaVersion":1,"tables":catalog_rows}
        metadata = {"https://openlr2web.github.io/tables/catalog.json": catalog}
        for item in catalog_rows:
            metadata[f"https://openlr2web.github.io{item['headerUrlLocal']}"] = {
                "name": item["name"], "symbol": item["symbol"], "data_url": "ignored-by-catalog-data-url"}
            rows = ([{"level":"10","entries":[{"md5":"a" * 32,"title":"Synthetic Level 10","artist":"OpenLR2 Fixture"}]},
                     {"level":"2","entries":[{"md5":"b" * 32,"title":"Synthetic Level 2","artist":"OpenLR2 Fixture"}]},
                     {"level":"1","entries":[{"md5":"c" * 32,"title":"Synthetic Level 1","artist":"OpenLR2 Fixture"}]},
                     {"level":"7","entries":[{"md5":"d" * 32,"title":"Synthetic Level 7","artist":"OpenLR2 Fixture"}]}]
                    if item["id"] == "new-generation" else [])
            if item["id"] == "table-33":
                metadata[f"https://openlr2web.github.io{item['headerUrlLocal']}"] = normal1_fixture["header"]
                rows = normal1_fixture["data"]
            if item["id"] == "new-generation-2":
                metadata[f"https://openlr2web.github.io{item['headerUrlLocal']}"]["level_order"] = [11, "11+", 12, "12+"]
                # Deliberately scrambled. The native wheel must use the
                # explicit mixed integer/string header order above.
                rows = [{"level": level, "entries": [{"md5": md5 * 32, "title": f"Synthetic {level}"}]}
                        for level, md5 in [("12+", "e"), (11, "f"), (12, "a"), ("11+", "b")]]
            metadata[f"https://openlr2web.github.io{item['dataLocalUrl']}"] = rows
        result["catalog_metadata_requests"] = []
        def synthetic_metadata(route):
            result["catalog_metadata_requests"].append(route.request.url)
            payload = metadata[route.request.url]
            route.fulfill(status=200, content_type="application/json",
                          headers={"Access-Control-Allow-Origin": "*"}, body=json.dumps(payload, ensure_ascii=False))
        for endpoint in metadata:
            page.route(endpoint, synthetic_metadata)

    def install_table_provider():
        if not args.table_play:
            return
        page.evaluate("""() => {
          const test = globalThis.__nativeTableTest = {variant:'cancel',events:[]};
          globalThis.LR2GingerRush.provider = {
            id:'local-browser-fixture', name:'Local browser fixture',
            async lookup(md5) {
              test.events.push({type:'lookup',md5});
              return {available:true,package:{fileName:'synthetic-table.zip',containsRequested:true}};
            },
            async download(pkg, opts) {
              const variant=test.variant;
              test.events.push({type:'download',variant});
              const response=await fetch('/synthetic/table-chart.zip?variant='+variant,{signal:opts.signal});
              if(!response.ok) throw Error('Synthetic fixture HTTP '+response.status);
              return response.arrayBuffer();
            }
          };
        }""")
    if args.native_table_matrix or args.table_first_import:
        page.context.route("**/*", lambda route: route.continue_()
                           if urlsplit(route.request.url).hostname == "127.0.0.1"
                           else route.abort())
    result["stage"] = "launcher"
    page.add_init_script("""(() => {
      const bind = () => {
        const api = window.__lr2MovieApi;
        if (!api || api.__traceBound) return false;
        api.__traceBound = true;
        const trace = window.__legacyMovieTrace = { created: [], records: {} };
        for (const name of ['create', 'info', 'play', 'seek', 'upload']) {
          const original = api[name];
          api[name] = function (...args) {
            const value = original.apply(this, args);
            if (name === 'create') {
              trace.created.push({mime: args[1], bytes: args[0]?.byteLength || 0, id: value?.id || 0});
            } else if (name === 'info' && value) {
              const record = trace.records[args[0]] ||= {infoCalls: 0, uploadCalls: 0, uploadSuccess: 0};
              record.infoCalls++; record.state = value.state; record.width = value.width;
              record.height = value.height; record.time = value.currentTime; record.error = value.error || '';
            } else if (name === 'upload') {
              const record = trace.records[args[0]] ||= {infoCalls: 0, uploadCalls: 0, uploadSuccess: 0};
              record.uploadCalls++; if (value) record.uploadSuccess++;
              // Read the actual uploaded movie texture through a temporary FBO.
              // This distinguishes decoder/upload output from a black or stale
              // native presentation target without changing the rendering path.
              if (value && !record.textureSamples) {
                const gl = args[1], texture = args[2];
                try {
                  const previous = gl.getParameter(gl.FRAMEBUFFER_BINDING);
                  const fbo = gl.createFramebuffer();
                  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
                  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
                  const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
                  const w = record.width || 640, h = record.height || 480;
                  const points = [[.12,.12],[.88,.12],[.12,.88],[.88,.88]];
                  const samples = [];
                  if (complete) for (const [fx,fy] of points) {
                    const pixel = new Uint8Array(4);
                    gl.readPixels(Math.floor(fx*w), Math.floor((1-fy)*h), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
                    samples.push(Array.from(pixel).slice(0,3));
                  }
                  record.textureSamples = {complete, width:w, height:h, points, samples};
                  gl.bindFramebuffer(gl.FRAMEBUFFER, previous);
                  gl.deleteFramebuffer(fbo);
                } catch (error) {
                  record.textureSamples = {error:String(error)};
                }
              }
            } else if (name === 'play' || name === 'seek') {
              const record = trace.records[args[0]] ||= {infoCalls: 0, uploadCalls: 0, uploadSuccess: 0};
              record[name + 'Calls'] = (record[name + 'Calls'] || 0) + 1;
              record.lastActionResult = !!value;
            }
            return value;
          };
        }
        return true;
      };
      const poll = setInterval(() => { if (bind()) clearInterval(poll); }, 10);
    })()""")
    page.goto(url)
    page.bring_to_front()
    page.wait_for_selector("#boot-import")
    zip_link = page.locator("#boot-body a[target='_blank']")
    require(zip_link.count() == 1, "launcher does not show the prominent local LR2 ZIP source link")
    result["lr2_zip_source_link"] = {
        "href": zip_link.get_attribute("href"),
        "rel": zip_link.get_attribute("rel"),
        "text": zip_link.text_content(),
    }
    require(result["lr2_zip_source_link"]["href"] ==
            "https://web.archive.org/web/20250124085742/http://www.dream-pro.info/~lavalse/LR2_100201.zip",
            "launcher source link differs from the user-provided URL")
    require("noopener" in result["lr2_zip_source_link"]["rel"], "LR2 ZIP source link lacks noopener")
    result["webgl2"] = page.evaluate(
        "!!document.createElement('canvas').getContext('webgl2')"
    )
    result["webgl1"] = page.evaluate(
        "!!document.createElement('canvas').getContext('webgl')"
    )
    if args.profile != "fresh":
        open_settings(page)
        page.get_by_text("Save native settings", exact=True).click()
        page.get_by_text("Saved to LR2files/Config.", exact=False).wait_for()
        page.get_by_text("Close", exact=True).click()
        if args.profile == "legacy":
            # Recreate settings saved by 1.0.32 before first startup.
            page.evaluate("""() => {
              const p='LR2files/Config/config.xml';
              const xml=new TextDecoder('shift_jis').decode(LR2Storage.readFile(p));
              if(!LR2App.module.ccall('web_write_config_utf8','number',['string','string'],
                [p,xml.replace(/<player>[\\s\\S]*?<\\/player>/i,'')])) throw Error('config');
            }""")
    result["stage"] = "stock ZIP import"
    with page.expect_file_chooser() as picker:
        page.click("#boot-import")
    picker.value.set_files(archive)
    page.wait_for_selector("#boot-start", timeout=60000)
    if args.native_table_matrix:
        run_native_table_matrix(page, logs, result, args.native_table_matrix)
        result["pass"] = True
        return
    test_fresh_defaults_and_storage_cleanup(page, result, args.out, args.profile == "fresh")
    install_table_provider()
    if args.table_play:
        page.evaluate("""() => {
          const originalFetch=window.fetch.bind(window);
          const test=globalThis.__nativeTableTest;
          window.fetch=async (input, init={}) => {
            const url=typeof input==='string'?input:input?.url||'';
            if(!url.startsWith('https://gingerrush2pixeldrain-api.dokishep.workers.dev/download/package/'))
              return originalFetch(input,init);
            const variant=test.variant, md5=url.slice(url.lastIndexOf('/')+1);
            test.events.push({type:'resolver',md5,variant});
            if(variant==='cancel') {
              test.events.push({type:'resolver-pending',variant});
              const signal=init.signal||input?.signal;
              return await new Promise((resolve,reject)=>{
                const abort=()=>{test.events.push({type:'abort',variant});reject(new DOMException('Aborted','AbortError'));};
                if(signal?.aborted) abort(); else signal?.addEventListener('abort',abort,{once:true});
              });
            }
            if(variant==='forbidden') return new Response(JSON.stringify({error:'embed_not_allowed'}),
              {status:403,headers:{'Content-Type':'application/json'}});
            return new Response(JSON.stringify({fileName:'synthetic-table.zip',
              downloadURL:'https://pixeldrain.net/api/filesystem/AbCd1234/%E6%97%A5/sub/Example%20Track.7z',songs:[{md5}]}),
              {status:200,headers:{'Content-Type':'application/json'}});
          };
        }""")
        result["blocked_pixeldrain_requests"] = []
        def block_pixeldrain(route):
            if route.request.url == "https://pixeldrain.net/d/AbCd1234/%E6%97%A5/sub/Example%20Track.7z":
                route.fulfill(status=200, content_type="text/html", body="<title>Fixture</title><p>Synthetic Pixeldrain viewer</p>")
            else:
                result["blocked_pixeldrain_requests"].append(route.request.url)
                route.abort()
        page.context.route("https://pixeldrain.net/**", block_pixeldrain)
    result["missing"] = page.evaluate("LR2Storage.missingAssetFiles()")
    result["theme_audio_files"] = page.evaluate("""() => [
      'LR2files/Bgm/LR2 ver sta/select.wav',
      'LR2files/Bgm/LR2 ver sta/decide.wav',
      'LR2files/Sound/lr2.lr2ss'
    ].map(path => ({path, exists: LR2Storage.exists(path)}))""")
    require(
        not result["missing"] and not page.evaluate("p=>LR2Storage.exists(p)", score),
        "fixture not fresh",
    )
    require(all(item["exists"] for item in result["theme_audio_files"]), "synthetic theme audio fixture")
    if args.preview_stress:
        stress_path, stress_chart, stress_slots = build_preview_stress_chart()
        page.evaluate(
            "([p,s])=>LR2Storage.writeFile(p,new TextEncoder().encode(s))",
            [stress_path, stress_chart],
        )
        result["preview_stress_fixture"] = {
            "path": stress_path,
            "title": "000 PreviewStress",
            "lines": len(stress_chart.splitlines()),
            "bytes": len(stress_chart.encode("utf-8")),
            "synthetic_note_slots": stress_slots,
        }
    # Write stress file first so the native folder scanner inserts it ahead of
    # the two smoke charts; its numeric title also sorts first in title order.
    for mode in [5, 7]:
        chart_lines = [
            f"#PLAYER 1", f"#TITLE CloudSmoke{mode}", f"#BPM {120 if mode == 5 else 60}",
            "#PLAYLEVEL 1", "#RANK 2", "#WAV01 silence.wav",
        ]
        if mode == 5:
            if args.movie_orientation == "mpeg1":
                bga_base = "bga-base.mpg"
            elif args.wmv_bga_only or args.movie_orientation:
                bga_base = "bga-base.WMV"
            else:
                bga_base = "bga-base.bmp"
            if args.movie_orientation:
                # The synthetic red layer is a visual readiness marker for the
                # known native BGA viewport. Omit the later poor event so it
                # cannot replace the base movie before the orientation sample.
                chart_lines.extend([f"#BMP01 {bga_base}", "#BMP02 bga-overlay.bmp",
                                    "#00004:01", "#00107:02"])
            else:
                chart_lines.extend([
                    f"#BMP01 {bga_base}", "#BMP02 bga-overlay.bmp", "#BMP03 bga-poor.bmp",
                    "#00004:01", "#00107:02", "#01006:03",
                ])
        # Dense, silent lane-one notes keep the native chart playable long
        # enough for real keyboard taps after the browser audio load completes.
        chart_lines.extend(f"#{measure:03d}11:" + "01" * 16 for measure in range(1, 33))
        # The native mode classifier reads these full BMS channel numbers:
        # channel 15 is 5-key and channel 19 is 7-key.
        chart_lines.append(f"#002{15 if mode == 5 else 19}:0001")
        chart = "\n".join(chart_lines) + "\n"
        page.evaluate(
            "([p,s])=>LR2Storage.writeFile(p,new TextEncoder().encode(s))",
            [f"LR2files/BMS/Smoke/{mode}.bms", chart],
        )
    page.evaluate("([src,dst])=>LR2Storage.writeFile(dst,LR2Storage.readFile(src))",
                  ["LR2files/Sound/lr2/decide.wav", "LR2files/BMS/Smoke/silence.wav"])
    if args.table_play:
        result["stage"] = "launcher catalog selection"
        page.click("#btn-tables")
        page.wait_for_selector("#table-catalog-list input[data-catalog-id='table-33']", timeout=20000)
        checkbox = lambda table_id: page.locator(f"#table-catalog-list input[data-catalog-id='{table_id}']")
        require(checkbox("table-33").is_checked(), "Normal 1 is not enabled by default")
        require(checkbox("new-generation").is_checked(), "NEW GENERATION Normal 2 is not enabled by default")
        require(not checkbox("bms-7").is_checked(), "Insane 1 should be opt-in by default")
        require(not checkbox("new-generation-2").is_checked(), "NEW GENERATION Insane 2 should be opt-in by default")
        require(not checkbox("table-53").is_checked(), "the c☆ Personal table must not be the Normal 2 default")
        require(checkbox("5keys-aery").count() == 1, "canonical 5KEYS AERY entry is missing from the table menu")
        require(checkbox("stella-uploader-full").count() == 1, "canonical Stella Uploader (Full) entry is missing from the table menu")
        require(checkbox("aery").count() == 0, "legacy Aery alias appeared as a duplicate selectable table")
        primary_ids = page.evaluate("LR2Tables.primaryCatalogGroups().flatMap(group=>group.ids)")
        require(len(primary_ids) == 28 and len(set(primary_ids)) == 28,
                "native table menu does not expose the exact 28 primary stable IDs")
        require("5keys-aery" in primary_ids and "stella-uploader-full" in primary_ids and "aery" not in primary_ids,
                "native table menu canonical AERY aliases are incorrect")
        result["primary_table_ids"] = primary_ids
        page.fill("#table-catalog-search", "Insane 1")
        require(checkbox("bms-7").is_visible(), "catalog search hid the Insane 1 result")
        require(not checkbox("new-generation").is_visible(), "catalog search did not filter unrelated results")
        checkbox("bms-7").check()
        page.wait_for_function("LR2Tables.enabledCatalogIds().includes('bms-7')")
        page.wait_for_function(
            "document.querySelector('#table-catalog-search')?.parentElement.querySelector('[role=status]')?.textContent.startsWith('Selection saved.')"
        )
        # The checkbox state updates synchronously, while native metadata fetch
        # completion is asynchronous and slower on macOS Firefox. Wait for the
        # selected table's one header and one data request before snapshotting.
        for _ in range(150):
            if sum("/bms-7/" in url for url in result["catalog_metadata_requests"]) >= 2:
                break
            page.wait_for_timeout(100)
        result["table_selection_after_opt_in"] = page.evaluate("LR2Tables.enabledCatalogIds()")
        # Change only the catalog display name while the stable ID and saved
        # checkbox remain the same; this models a catalog-side rename.
        next(item for item in catalog_rows if item["id"] == "bms-7")["displayName"] = "[★] 発狂BMS難易度表 改訂 (Insane 1)"
        result["catalog_json_requests_before_reload"] = list(result["catalog_metadata_requests"])
        page.reload()
        page.wait_for_selector("#boot-start", timeout=30000)
        result["table_selection_after_reload"] = page.evaluate("LR2Tables.enabledCatalogIds()")
        require("bms-7" in result["table_selection_after_reload"], "checkbox selection did not persist across reload")
        page.click("#btn-tables")
        page.wait_for_selector("#table-catalog-list input[data-catalog-id='bms-7']", timeout=20000)
        page.locator("#table-catalog-search").fill("Insane 1")
        require(checkbox("bms-7").is_checked(), "reloaded checkbox does not reflect the saved selection")
        renamed_label = checkbox("bms-7").evaluate("el=>el.parentElement.innerText")
        require("発狂BMS難易度表 改訂" in renamed_label,
                "catalog rename did not follow the stable table ID")
        checkbox("bms-7").uncheck()
        page.wait_for_function("!LR2Tables.enabledCatalogIds().includes('bms-7')")
        page.wait_for_function(
            "document.querySelector('#table-catalog-search')?.parentElement.querySelector('[role=status]')?.textContent.startsWith('Selection saved.')"
        )
        page.locator("#table-catalog-search").fill("Insane 2")
        checkbox("new-generation-2").check()
        page.wait_for_function("LR2Tables.enabledCatalogIds().includes('new-generation-2')")
        page.wait_for_function(
            "document.querySelector('#table-catalog-search')?.parentElement.querySelector('[role=status]')?.textContent.startsWith('Selection saved.')"
        )
        # Let the selected synthetic metadata create its native folder set.
        page.wait_for_function("LR2Tables.manifest.tables.some(t=>t.catalogId==='new-generation-2' && (t.levels||[]).length===4)")
        special = page.evaluate("""() => {
          const t=LR2Tables.manifest.tables.find(x=>x.catalogId==='new-generation-2');
          return LR2Tables.orderedLevels(t).map(x=>x.name);
        }""")
        result["native_special_table_level_order"] = special
        require(special == ["11", "11+", "12", "12+"],
                "mixed explicit level_order was not preserved in the native table model")
        result["table_selection_after_opt_out"] = page.evaluate("LR2Tables.enabledCatalogIds()")
        result["catalog_request_urls"] = list(result["catalog_metadata_requests"])
        require(not any("/table-53/" in u for u in result["catalog_request_urls"]),
                "the unselected Personal table's header/data metadata was requested")
        require(sum("/new-generation-2/" in u for u in result["catalog_request_urls"]) == 2,
                "opt-in did not fetch exactly the selected special table header and data once")
        require(sum("/bms-7/" in u for u in result["catalog_request_urls"]) == 2,
                "opt-in did not fetch exactly the selected table header and data once")
        page.screenshot(path=args.out / "table-catalog-selector.png")
        page.keyboard.press("Escape")
        page.wait_for_selector("#modal", state="hidden")
    for attempt in range(1 if args.preview_stress else 2):
        result["stage"] = f"native start {attempt+1}"
        offset = len(logs)
        page.click("#boot-start")
        for _ in range(180):
            page.wait_for_timeout(250)
            if any(
                any(
                    x in line
                    for x in [
                        "MessageBoxA:",
                        "PAGEERROR",
                        "Aborted(",
                        "engine failed",
                        "ハッシュが不正",
                    ]
                )
                for line in logs[offset:]
            ):
                raise RuntimeError("native error: " + str(logs[-6:]))
            if any("Database check finished" in line for line in logs[offset:]):
                break
        else:
            raise RuntimeError("database scan timeout")
        result["stage"] = "SQLite verification"
        data = read(page, score)
        con = db(data)
        require(
            con.execute(
                "select id,systemversion,length(scorehash) from player"
            ).fetchall()
            == [("player", 1, 32)],
            "player",
        )
        for name, count in [("player", 27), ("score", 24), ("imported_score", 24)]:
            require(
                len(con.execute(f"pragma table_info({name})").fetchall()) == count, name
            )
        songs = db(read(page, "LR2files/Database/song.db"))
        if args.preview_stress:
            stress_rows = songs.execute(
                "select title,path,mode from song where path=?",
                (PREVIEW_STRESS_PATH,),
            ).fetchall()
            stress_row = find_indexed_preview_chart(stress_rows)
            require(stress_row is not None, "synthetic preview chart missing from native song database")
            result["preview_stress_database_row"] = stress_row
        result["charts"] = songs.execute(
            "select title,mode from song where title like 'CloudSmoke%' order by title"
        ).fetchall()
        if args.table_play:
            # This runs immediately after the first fresh native start. It
            # checks all placeholder rows and all table folder commands before
            # any reload or synthetic on-Play download can mask import issues.
            all_pending_rows = songs.execute(
                "select hash,title,artist,genre,path,level,judge from song where path like 'OPENLR2_TABLE_PENDING/%' order by hash"
            ).fetchall()
            expected_fixture = json.loads((Path(__file__).parent / "fixtures/normal1-table33-metadata.json").read_text(encoding="utf-8"))
            expected_by_hash = {row["md5"]: row for row in expected_fixture["data"]}
            normal1_rows = [row for row in all_pending_rows if row[0] in expected_by_hash]
            require(len(normal1_rows) == 634, f"first native import indexed {len(normal1_rows)} Normal 1 placeholders, expected 634")
            require(len({row[0] for row in normal1_rows}) == 634, "native Normal 1 placeholder hashes are not unique")
            for row in normal1_rows:
                expected = expected_by_hash.get(row[0])
                require(expected is not None, f"native importer added unexpected placeholder {row[0]}")
                require(row[1] == expected["title"], f"native title mismatch/corruption for {row[0]}")
                require(row[2] == expected.get("artist", ""), f"native artist mismatch/corruption for {row[0]}")
                require(row[3] == expected.get("genre", ""), f"unknown placeholder genre was not blank for {row[0]}")
                require(row[6] == -1, f"missing placeholder judge was not represented as unknown for {row[0]}")
            result["normal1_native_placeholder_count"] = len(normal1_rows)
            result["all_native_placeholder_count"] = len(all_pending_rows)
            result["normal1_distinct_titles"] = len({row[1] for row in normal1_rows})
            result["normal1_unicode_example"] = list(next(row[:4] for row in normal1_rows if row[1] == "雨上がりの陽"))
            require(result["normal1_distinct_titles"] == 625, "native Normal 1 distinct title count changed")
            require(result["normal1_unicode_example"][1:4] == ["雨上がりの陽", "Yu-dachi (BGI:佐藤 塩)", ""],
                    "native Japanese title, artist, or blank genre was corrupted")
            primary_root = "LR2files/CustomFolder/TABLES/OPENLR2_TABLE_000_PRIMARY"
            additional_root = "LR2files/CustomFolder/TABLES/OPENLR2_TABLE_999_ADDITIONAL"
            expected_groups = [
                (primary_root + f"/OPENLR2_TABLE_{index:03d}_{name}/", name)
                for index, name in enumerate(["Starter", "Insane", "Overjoy", "DP", "Gimmick", "Others", "PMS"])
            ]
            group_folders = songs.execute(
                "select path,title from folder where path in (" + ",".join("?" for _ in expected_groups) + ") order by path",
                tuple(path for path, _ in expected_groups),
            ).fetchall()
            result["native_table_hierarchy"] = {
                "expected_groups": expected_groups,
                "indexed_groups": group_folders,
                "indexed_custom_table_paths": songs.execute(
                    "select path,title from folder where path like ? order by path",
                    (primary_root + "/%",),
                ).fetchall(),
            }
            require(group_folders == sorted(expected_groups),
                    "native table category folders do not match the primary hierarchy")
            require(songs.execute("select count(*) from folder where path = ?", (primary_root + "/",)).fetchone()[0] == 1,
                    "native supported-table root is missing")
            require(songs.execute("select count(*) from folder where path = ?", (additional_root + "/",)).fetchone()[0] == 1,
                    "native Additional tables root is missing")
            result["native_table_hierarchy"].update({
                "primary": primary_root,
                "additional": additional_root,
            })
            normal1_table_root = primary_root + "/OPENLR2_TABLE_000_Starter/OPENLR2_TABLE_000_table-33"
            normal1_levels = songs.execute(
                "select title,path,command from folder where path like ? order by path",
                (normal1_table_root + "/LEVEL_%",),
            ).fetchall()
            require([row[0] for row in normal1_levels] == [f"☆{i}" for i in range(1,14)] + ["☆X"],
                    "native Normal 1 level labels are not ☆1 through ☆13 then ☆X")
            result["normal1_native_level_counts"] = {}
            for index, (title, path, command) in enumerate(normal1_levels):
                level = str(index + 1) if index < 13 else "X"
                expected_hashes = {row["md5"] for row in expected_fixture["data"] if str(row["level"]) == level}
                command_hashes = set(re.findall(r"'([0-9a-f]{32})'", command))
                require(command_hashes == expected_hashes,
                        f"native {title} folder lost hashes or has an invalid long SQL command")
                require(len(command_hashes) == {"1":14,"2":12,"3":14,"4":33,"5":26,"6":34,"7":38,
                    "8":72,"9":64,"10":101,"11":147,"12":35,"13":38,"X":6}[level],
                    f"native {title} membership count is wrong")
                result["normal1_native_level_counts"][title] = len(command_hashes)
                # Execute the actual native command against SQLite to catch
                # truncation or SQL syntax errors in long hash predicates.
                try:
                    opened = songs.execute("select hash from song where " + command).fetchall()
                except Exception as exc:
                    raise RuntimeError(f"native level folder {title} could not be opened: {exc}") from exc
                require({row[0] for row in opened} == expected_hashes,
                        f"opening native level folder {title} did not return its exact charts")
            normal2_table_root = primary_root + "/OPENLR2_TABLE_000_Starter/OPENLR2_TABLE_002_new-generation"
            table_levels = songs.execute(
                "select title,path from folder where path like ? order by path",
                (normal2_table_root + "/LEVEL_%",),
            ).fetchall()
            result["native_table_level_order"] = table_levels
            require([row[0] for row in table_levels] == ["▽1", "▽2", "▽7", "▽10"],
                    "native song manager did not preserve numeric table level order")
            require([row[1].rsplit('/', 1)[-1] for row in table_levels] ==
                    [f"LEVEL_{i:03d}.lr2folder" for i in range(4)],
                    "native table folder filenames lost the deterministic level order")
            special_table_root = primary_root + "/OPENLR2_TABLE_001_Insane/OPENLR2_TABLE_003_new-generation-2"
            special_levels = songs.execute(
                "select title,path from folder where path like ? order by path",
                (special_table_root + "/LEVEL_%",),
            ).fetchall()
            result["native_special_table_folder_order"] = special_levels
            require([row[0] for row in special_levels] == ["▼11", "▼11+", "▼12", "▼12+"],
                    "native song database did not preserve mixed explicit level_order")
        require(
            result["charts"] == [("CloudSmoke5", 5), ("CloudSmoke7", 7)],
            "silent BMS scan",
        )
        result["stage"] = "WebGL frames"
        # The native LR2 renderer requests WebGL1. The release smoke retains
        # its WebGL2 capability check; only the focused profiler uses WebGL1.
        require(
            result["webgl1"] if args.settled_perf else result["webgl2"],
            "WebGL1 unavailable for native LR2 renderer" if args.settled_perf else "WebGL2 unavailable",
        )
        page.keyboard.press("Enter", delay=450)
        page.wait_for_function("() => (window.__lr2Perf.getStats()?.frames||0)>10")
        result["audio"] = page.evaluate("__lr2Audio.state")
        # Firefox can finish native scene startup before browser WAV decode
        # completes. Give the normal local BGM path a bounded settle window,
        # then keep its measured result separate from the synthetic DSP test.
        for _ in range(40):
            result["audio_runtime"] = page.evaluate("__lr2Audio.inspectState()")
            if result["audio_runtime"]["buffers"]:
                break
            page.wait_for_timeout(250)
        audio_errors = [line for line in logs[offset:] if "音声ファイルが見つかりません。LR2files/Bgm/*/select.wav" in line]
        result["select_bgm_resolution"] = "missing" if audio_errors else "loaded"
        require(not audio_errors, "native select BGM wildcard was not resolved")
        active_voices = [voice for voice in result["audio_runtime"]["voices"] if voice["active"]]
        result["local_bgm_buffer_count"] = len(result["audio_runtime"]["buffers"])
        if not args.allow_empty_local_bgm:
            require(result["audio_runtime"]["buffers"], "local BGM/soundset did not decode any audio buffers")
        else:
            result["local_bgm_decode_observed"] = bool(result["audio_runtime"]["buffers"])
        if active_voices:
            initial_voice = active_voices[0]
            page.wait_for_timeout(220)
            advanced = page.evaluate("id => __lr2Audio.voicePositionMs(id)", initial_voice["id"])
            result["audio_timeline"] = {
                "buffer_id": initial_voice["bufferId"], "group": initial_voice["group"],
                "loop": initial_voice["loop"], "duration_ms": initial_voice["durationMs"],
                "position_before_ms": initial_voice["positionMs"], "position_after_ms": advanced,
                "context_state": result["audio_runtime"]["state"],
            }
            if args.settled_perf:
                result["audio_timeline"]["advanced"] = advanced != initial_voice["positionMs"]
                result["audio_timeline"]["note"] = "observational only; browser audio policy is outside the frame-pacing diagnostic"
            else:
                require(advanced != initial_voice["positionMs"], "native BGM source timeline did not advance")
        elif args.table_play:
            # Baseline-only CI proves the looping SELECT BGM. Feature smoke
            # must still decode local buffers and later decodes the table chart.
            result["audio_timeline"] = "no active SELECT voice in fresh feature session"
        elif args.allow_empty_local_bgm:
            result["audio_timeline"] = "no native SELECT voice observed during focused diagnostic"
        else:
            raise RuntimeError("native select scene has no active Web Audio source")
        result["audio_dsp_smoke"] = page.evaluate("""async () => {
          const audio = globalThis.__lr2Audio;
          if (!audio || !audio.init()) throw new Error('Web Audio context did not initialize');
          if (audio.context.state === 'suspended') await audio.context.resume();
          const frames = 24000, samples = new Float32Array(frames);
          for (let i = 0; i < frames; i++) samples[i] = 0.2 * Math.sin(2 * Math.PI * 440 * i / 48000);
          const bufferId = await audio.decodePcm(samples, frames, 1, 48000);
          if (bufferId <= 0) throw new Error('synthetic 440 Hz tone did not decode');
          const groupId = audio.createGroup('synthetic DSP regression');
          const specs = [[32, [[1,1000],[2,1.5],[3,6]]], [3, [[0,1400],[1,1.3]]],
            [5, [[0,180],[1,1.2]]], [6, [[0,250],[1,35],[3,-8]]], [17, [[0,1200],[12,-14]]],
            [8, [[0,0.5],[1,0.4],[2,0.25]]], [14, [[0,0.35],[1,0.4],[2,40]]], [9, [[0,35]]]];
          const ids = [];
          for (let i = 0; i < specs.length; i++) {
            const [type, parameters] = specs[i], id = 500 + i; ids.push(id);
            audio.attachDsp(groupId, id, type, true, false);
            for (const [index, value] of parameters) audio.setDspParameter(id, index, value);
          }
          const voiceId = audio.play(bufferId, false, 0.2, groupId);
          await new Promise(resolve => setTimeout(resolve, 140));
          const voice = audio.inspectState().voices.find(v => v.id === voiceId);
          const group = audio.inspectState().groups.find(g => g.id === groupId);
          for (const id of ids) audio.removeDsp(groupId, id);
          audio.stop(voiceId); audio.release(bufferId);
          return { types: group.effects.map(effect => effect.type), active: !!voice?.active,
            positionMs: voice?.positionMs || 0, group: group.name };
        }""")
        require(result["audio_dsp_smoke"]["types"] == [32,3,5,6,17,8,14,9],
                "native browser DSP graph did not create the configured EQ and effects")
        require(result["audio_dsp_smoke"]["active"] and result["audio_dsp_smoke"]["positionMs"] > 20,
                "synthetic tone did not advance through the live DSP graph")
        result["scene"] = json.loads(read(page, "nowstate.json"))["state"]
        require(result["scene"] == "select", "native select")
        if args.settled_perf:
            result["stage"] = "settled native select performance"
            result["settled_select_performance"] = settled_perf_capture(
                page, args.perf_settle_seconds, args.perf_phase_seconds)
            result["settled_select_performance"]["previewSetting"] = page.evaluate("""() => {
              const path='LR2files/Config/config.xml';
              const xml=new TextDecoder('shift_jis').decode(LR2Storage.readFile(path));
              return LR2LauncherSettings.readTag(xml,'select','preview','');
            }""")
            require(result["settled_select_performance"]["previewSetting"] == "0",
                    "settled select profiling requires preview to remain disabled")
            result["scene_after_settled_perf"] = json.loads(read(page, "nowstate.json"))["state"]
            require(result["scene_after_settled_perf"] == "select",
                    "native select left its scene during settled performance sampling")
            require(result["settled_select_performance"]["phases"][2]["arrowDownKeydowns"] >= 20,
                    "scroll performance phase did not deliver enough native ArrowDown inputs")
            require(result["settled_select_performance"]["phases"][3]["arrowDownKeydowns"] >= 20,
                    "instrumented scroll phase did not deliver enough native ArrowDown inputs")
            require(result["settled_select_performance"]["phases"][3]["webglCalls"]["patchedMethods"] > 0,
                    "no WebGL methods could be instrumented")
            result["pass"] = True
            return
        page.keyboard.press("ArrowDown")
        page.wait_for_timeout(1800)
        page.screenshot(path=args.out / f"start{attempt}.png")
        result["frames"] = page.evaluate("__lr2Perf.getStats().frames")
        # Rapid native row changes provoke preview cancellation/reparse. Sample
        # the actual WebGL canvas and reject a near-black flash during the work.
        page.keyboard.press("ArrowDown", delay=60)
        canvas_box = page.locator("canvas").bounding_box()
        frame_samples = []
        for sample in range(12):
            shot = Image.open(io.BytesIO(page.screenshot(type="png"))).convert("RGB")
            crop = shot.crop((int(canvas_box["x"]), int(canvas_box["y"]),
                              int(canvas_box["x"] + canvas_box["width"]),
                              int(canvas_box["y"] + canvas_box["height"])))
            pixels = np.asarray(crop)
            frame_samples.append(round(float(np.mean(np.max(pixels, axis=2) <= 12)), 4))
            if sample % 2 == 0:
                page.keyboard.press("ArrowDown", delay=30)
            page.wait_for_timeout(80)
        result["preview_frame_samples"] = frame_samples
        result["preview_black_frame_max_fraction"] = max(frame_samples)
        result["preview_scroll_visual_check"] = (
            "skipped by focused diagnostic; samples retained"
            if args.skip_preview_scroll_check else "enforced"
        )
        # Keep the ordinary song-select sample separate from the synthetic
        # heavy-preview run below. This makes platform profiling useful even
        # when the optional stress chart is omitted from a focused browser run.
        result["native_startup_frame_pacing"] = page.evaluate("__lr2Perf.getStats()")
        if not args.skip_preview_scroll_check:
            require(max(frame_samples) < 0.98, "native select canvas rendered a near-black frame during preview/rapid-scroll work")
        if attempt:
            require(data == seed, "existing database changed")
            break
        con.execute("insert into score(hash,playcount) values('smoke',17)")
        con.commit()
        seed = con.serialize()
        await_persist = """async ([path,bytes])=>{LR2Storage.writeFile(path,new Uint8Array(bytes));await LR2Storage.persist()}"""
        page.evaluate(await_persist, [score, list(seed)])
        result["stage"] = "IndexedDB reload"
        page.reload()
        page.wait_for_selector("#boot-start")
        require(read(page, score) == seed, "score did not persist")
        logs.append("--- reload ---")
    result["passed_reload"] = True
    if args.preview_stress:
        result["stage"] = "native preview stress route"
        def state_now():
            return json.loads(read(page, "nowstate.json"))
        # Keep the generated preview rows in Smoke with the playable fixture
        # charts. The native scanner associates these rows with Smoke's folder
        # CRC, so the test must enter that folder through the actual wheel.
        page.evaluate("""async () => {
          const decoder = new TextDecoder('shift_jis');
          const config = decoder.decode(LR2Storage.readFile('LR2files/Config/config.xml'));
          const openlr2 = decoder.decode(LR2Storage.readFile('LR2files/Config/openlr2-config.xml'));
          const values = LR2LauncherSettings.readValues(config, openlr2);
          values.jukeboxPaths = 'LR2files/BMS/';
          values['select.preview'] = '1';
          const next = LR2LauncherSettings.applyValues(config, openlr2, values);
          LR2LauncherSettings.saveConfig(LR2App.module, LR2Storage, next);
          LR2Storage.unlink('LR2files/BMS/Smoke/5.bms');
          LR2Storage.unlink('LR2files/BMS/Smoke/7.bms');
          LR2Storage.writeFile('LR2files/BMS/Smoke/999-PreviewCancel.bms',
            new TextEncoder().encode('#PLAYER 1\\n#TITLE 999 PreviewCancel\\n#BPM 120\\n#PLAYLEVEL 1\\n#RANK 2\\n#00011:01\\n'));
          LR2Storage.unlink('LR2files/Database/song.db');
          LR2Storage.unlink('nowstate.json');
          await LR2Storage.persist();
        }""")
        page.reload()
        page.wait_for_selector("#boot-start", timeout=30000)
        # Re-enter the native engine with the generated rows in Smoke.
        start_offset = len(logs)
        preview_log_start = start_offset
        page.click("#boot-start")
        for _ in range(180):
            page.wait_for_timeout(250)
            if any("Database check finished" in line for line in logs[start_offset:]):
                break
        else:
            raise RuntimeError("native start for preview stress timed out")
        stress_songs = db(read(page, "LR2files/Database/song.db"))
        cancel_path = "LR2files/BMS/Smoke/999-PreviewCancel.bms"
        stress_rows = stress_songs.execute(
            "select title,path from song where path in (?,?) order by title",
            (PREVIEW_STRESS_PATH, cancel_path),
        ).fetchall()
        result["preview_rescan_rows"] = stress_rows
        native_song_rows = stress_songs.execute(
            "select title,path,parent,folder from song where path in (?,?) order by path",
            (PREVIEW_STRESS_PATH, cancel_path),
        ).fetchall()
        native_smoke_folders = stress_songs.execute(
            "select title,path,parent,type,command from folder where path like 'LR2files/BMS/%' or title='BMS' order by path"
        ).fetchall()
        folder_path_variants = ["LR2files/BMS/", "LR2files/BMS", "LR2files\\BMS\\"]
        result["preview_native_hierarchy_diagnostic"] = {
            "songs": native_song_rows,
            "folders": native_smoke_folders,
            "candidate_folder_crc32_cp932": {
                path: format(zlib.crc32(path.encode("cp932")) & 0xFFFFFFFF, "x")
                for path in folder_path_variants
            },
        }
        require(len(stress_rows) == 2, "isolated preview rescan did not index both generated rows")
        stress_config = page.evaluate("""() => {
          const decoder = new TextDecoder('shift_jis');
          const config = decoder.decode(LR2Storage.readFile('LR2files/Config/config.xml'));
          const openlr2 = decoder.decode(LR2Storage.readFile('LR2files/Config/openlr2-config.xml'));
          const values = LR2LauncherSettings.readValues(config, openlr2);
          return {paths: LR2LauncherSettings.readPaths(config, false), keyFilter: values['select.key'], preview: values['select.preview']};
        }""")
        result["preview_stress_config"] = stress_config
        require(stress_config["paths"] == ["LR2files/BMS/"] and stress_config["preview"] == "1",
                "isolated preview root or explicit preview-on setting was not persisted")
        page.wait_for_timeout(700)
        page.keyboard.press("Enter", delay=450)
        page.wait_for_timeout(800)
        require(state_now()["state"] == "select", "preview stress native select did not open")
        # Native select ignores input until its intro/startinput timer clears.
        # The regular gameplay smoke waits 1.6 s at each transition; use the
        # same settled input window here before opening the selected folder.
        page.wait_for_timeout(900)
        route = [state_now()]
        selected = page.evaluate("globalThis.__lr2Host.previewSelectedChart || null")
        native_navigation = []
        if selected and selected["path"] == "LR2files/BMS/Smoke/":
            page.keyboard.press("Enter", delay=120)
            page.wait_for_timeout(1200)
            selected = page.evaluate("globalThis.__lr2Host.previewSelectedChart || null")
            native_navigation.append({"key": "Enter", "selected": selected})
        for transition in range(10):
            if selected and selected["path"] == PREVIEW_STRESS_PATH:
                break
            # The native default root first shows the BMS folder. After that,
            # chart and subfolder rows are traversed with the native wheel.
            key = "Enter" if selected and selected["path"] == "LR2files/BMS/" else "ArrowDown"
            before = selected
            page.keyboard.press(key, delay=120)
            selection_deadline = time.monotonic() + 1.5
            while time.monotonic() < selection_deadline:
                page.wait_for_timeout(100)
                selected = page.evaluate("globalThis.__lr2Host.previewSelectedChart || null")
                if selected and (not before or selected["path"] != before["path"] or selected["title"] != before["title"]):
                    break
            native_navigation.append({"key": key, "selected": selected})
        result["preview_native_wheel_navigation"] = native_navigation
        require(selected and selected["path"] == PREVIEW_STRESS_PATH,
                f"native wheel did not select the stress chart inside Smoke after ten observed steps: {selected}")
        selected_stress = selected
        route.append({"state": state_now()["state"], "selected": selected_stress})
        # Measure only the settled song-select interaction and preview. The
        # one-time engine/DB startup is measured separately above; it must not
        # contaminate preview frame or long-task timings.
        page.evaluate("""() => {
          if (window.__lr2Perf && window.__lr2Perf.reset) window.__lr2Perf.reset();
          window.__previewLongTasks=[];
          window.__previewObserverReady=false;
          if('PerformanceObserver' in window) {
            const observer=new PerformanceObserver(list=>window.__previewLongTasks.push(
              ...list.getEntries().map(entry=>({startTime:entry.startTime,duration:entry.duration}))));
            try {
              observer.observe({type:'longtask',buffered:false});
              window.__previewObserver=observer;
              window.__previewObserverReady=true;
            } catch (_) {}
          }
        }""")
        screencast_frames = []
        cdp = None
        if args.browser == "chromium":
            cdp = page.context.new_cdp_session(page)
            def capture_native_frame(event):
                if len(screencast_frames) < 600:
                    screencast_frames.append({
                        "at": time.monotonic(),
                        "data": event["data"],
                    })
                cdp.send("Page.screencastFrameAck", {"sessionId": event["sessionId"]})
            cdp.on("Page.screencastFrame", capture_native_frame)
            cdp.send("Page.startScreencast", {
                "format": "png", "maxWidth": 320, "maxHeight": 240, "everyNthFrame": 1,
            })

        def sample_firefox_frames(duration_ms):
            """Collect real canvas frames without relying on Chromium CDP."""
            deadline = time.monotonic() + duration_ms / 1000
            while time.monotonic() < deadline and len(screencast_frames) < 600:
                shot = page.screenshot(type="png", animations="disabled")
                screencast_frames.append({
                    "at": time.monotonic(),
                    "data": base64.b64encode(shot).decode("ascii"),
                })
                page.wait_for_timeout(60)
        # Wait through the native preview debounce, capturing actual frames
        # while parsing begins. Startup was measured separately above.
        if args.browser == "firefox":
            sample_firefox_frames(650)
        else:
            page.wait_for_timeout(650)
        preview_start_deadline = time.monotonic() + 5.0
        while time.monotonic() < preview_start_deadline:
            fresh_preview_logs = logs[preview_log_start:]
            if any(f"ParseBmsFile({PREVIEW_STRESS_PATH})" in line for line in fresh_preview_logs):
                break
            page.wait_for_timeout(25)
        fresh_preview_logs = logs[preview_log_start:]
        parse_started = any(f"ParseBmsFile({PREVIEW_STRESS_PATH})" in line for line in fresh_preview_logs)
        require(parse_started, "native select never started preview for the explicitly reselected stress row")
        # Cancel on the first cooperative yield after ParseBmsFile starts.
        # This proves native input is serviced during the active parser rather
        # than waiting for the synthetic chart to finish.
        yield_baseline = page.evaluate("__lr2Perf.getStats().previewYields")
        yield_deadline = time.monotonic() + 3.0
        while time.monotonic() < yield_deadline:
            if page.evaluate("__lr2Perf.getStats().previewYields") > yield_baseline:
                break
            page.wait_for_timeout(10)
        require(page.evaluate("__lr2Perf.getStats().previewYields") > yield_baseline,
                "stress parser produced no cooperative yield after its ParseBmsFile log")
        cancel_serial_before = page.evaluate("__lr2Host.previewCancelSerial")
        cancel_log_start = len(logs)
        page.keyboard.press("ArrowDown", delay=60)
        selected_cancel = page.evaluate("globalThis.__lr2Host.previewSelectedChart || null")
        selection_deadline = time.monotonic() + 1.5
        while time.monotonic() < selection_deadline:
            if selected_cancel and selected_cancel["path"] == "LR2files/BMS/Smoke/999-PreviewCancel.bms":
                break
            page.wait_for_timeout(25)
            selected_cancel = page.evaluate("globalThis.__lr2Host.previewSelectedChart || null")
        cancel_navigation = [selected_cancel]
        result["preview_native_selection_route"] = [selected_cancel, selected_stress]
        result["preview_cancel_navigation"] = cancel_navigation
        require(selected_cancel and selected_cancel["path"] == "LR2files/BMS/Smoke/999-PreviewCancel.bms",
                f"native ArrowDown did not select the generated cancel row: {selected_cancel}")
        page.wait_for_timeout(500)
        page.wait_for_timeout(500)
        cancel_serial_after = page.evaluate("__lr2Host.previewCancelSerial")
        parse_finished = any("BMSを読み込みました。" in line for line in logs[preview_log_start:])
        if cdp is not None:
            cdp.send("Page.stopScreencast")
        result["preview_route"] = route
        result["preview_selected_state"] = state_now()
        page.screenshot(path=args.out / "preview-stress-selected.png")
        viewport = page.viewport_size
        canvas_box = page.locator("canvas").bounding_box()
        frame_samples = []
        for sample in screencast_frames:
            shot = Image.open(io.BytesIO(base64.b64decode(sample["data"]))).convert("RGB")
            sx = shot.width / viewport["width"]
            sy = shot.height / viewport["height"]
            crop = shot.crop((int(canvas_box["x"] * sx), int(canvas_box["y"] * sy),
                              int((canvas_box["x"] + canvas_box["width"]) * sx),
                              int((canvas_box["y"] + canvas_box["height"]) * sy)))
            pixels = np.asarray(crop)
            frame_samples.append({
                "elapsed_ms": round((sample["at"] - screencast_frames[0]["at"]) * 1000, 1),
                "near_black_fraction": round(float(np.mean(np.max(pixels, axis=2) <= 12)), 4),
            })
        result["preview_stress_samples"] = frame_samples
        result["preview_stress_black_max_fraction"] = max(x["near_black_fraction"] for x in frame_samples)
        result["preview_stress_parse_finished"] = parse_finished
        result["preview_stress_parse_started"] = parse_started
        result["preview_stress_parse_outcome"] = (
            "completed before cancellation" if parse_finished
            else "native scroll cancellation was issued while the stress parse was active"
        )
        result["preview_cancel_serial"] = {
            "before": cancel_serial_before, "after": cancel_serial_after,
            "delta": (cancel_serial_after - cancel_serial_before) & 0xFFFFFFFF,
        }
        result["preview_cancel_logs"] = logs[cancel_log_start:]
        result["preview_stress_screencast_frames"] = len(frame_samples)
        intervals = [b["elapsed_ms"] - a["elapsed_ms"] for a, b in zip(frame_samples, frame_samples[1:])]
        result["preview_stress_frame_interval_ms"] = {
            "mean": round(float(np.mean(intervals)), 1) if intervals else None,
            "p95": round(float(np.percentile(intervals, 95)), 1) if intervals else None,
            "max": round(float(max(intervals)), 1) if intervals else None,
        }
        long_tasks = page.evaluate("window.__previewLongTasks || []")
        result["preview_longtask_observer_ready"] = page.evaluate("window.__previewObserverReady === true")
        durations = [entry["duration"] for entry in long_tasks]
        result["preview_stress_long_tasks"] = {
            "count": len(durations),
            "max_ms": round(max(durations, default=0), 1),
            "p95_ms": round(float(np.percentile(durations, 95)), 1) if durations else 0,
        }
        result["preview_stress_long_task_max_ms"] = result["preview_stress_long_tasks"]["max_ms"]
        result["preview_stress_frame_timing"] = page.evaluate("__lr2Perf.getStats()")
        result["preview_stress_parse_lines"] = [
            line for line in logs if f"ParseBmsFile({PREVIEW_STRESS_PATH})" in line
        ]
        page.screenshot(path=args.out / "preview-stress-after.png")
        require(result["preview_stress_parse_lines"], "native preview did not parse the stress chart")
        require(result["preview_cancel_serial"]["delta"] >= 1,
                "native rapid scroll did not issue preview cancellation inputs")
        require(not parse_finished,
                "stress preview completed before the native cancellation check could interrupt it")
        require(len(frame_samples) >= 10, "native compositor screencast did not capture preview frames")
        require(state_now()["state"] == "select", "preview stress left the native select scene")
        require(result["preview_longtask_observer_ready"], "browser long-task observer is unavailable")
        require(result["preview_stress_black_max_fraction"] < 0.98,
                "native preview presented a near-black frame during heavy parsing")
        require(result["preview_stress_long_task_max_ms"] < 50,
                "a browser long task of 50 ms or more occurred during preview stress")
    if args.play:
        result["stage"] = "keyboard play"
        play_offset = len(logs)
        audio_buffers_before_play = page.evaluate("__lr2Audio.inspectState().buffers.length")
        if args.play == "5":
            # Fresh profile may start on TABLES; select visible BMS then descend.
            point = page.evaluate("""() => { const c=document.querySelector('canvas'),r=c.getBoundingClientRect(),v=globalThis.__lr2Host.view;
              return {x:r.left+(v.x+470*v.w/640)*r.width/c.width,y:r.top+(v.y+45*v.h/480)*r.height/c.height}; }""")
            page.mouse.click(point["x"], point["y"], delay=100)
            page.wait_for_timeout(500)
            # Each Enter initiates a native scene transition. Allow the state
            # file and the screen to settle before considering another input;
            # otherwise a delayed write can make one input open the next row.
            for _ in range(2):
                page.keyboard.press("Enter", delay=130)
                page.wait_for_timeout(1600)
                if json.loads(read(page, "nowstate.json"))["state"] == "play":
                    break
        else:
            # The stock New Song folder advances to 7-key on the second row.
            page.keyboard.press("Enter", delay=130)
            page.wait_for_timeout(1100)
            page.keyboard.press("ArrowDown", delay=100)
            page.wait_for_timeout(600)
            page.keyboard.press("Enter", delay=130)
            page.wait_for_timeout(1100)
            if json.loads(read(page, "nowstate.json"))["state"] != "play":
                page.keyboard.press("ArrowDown", delay=100)
                page.wait_for_timeout(250)
                page.keyboard.press("Enter", delay=130)
                page.wait_for_timeout(1100)
        page.screenshot(path=args.out / "selected-play-entry.png")
        for _ in range(40):
            state = json.loads(read(page, "nowstate.json"))
            result["play_state"] = state
            if state["state"] == "play":
                break
            page.wait_for_timeout(250)
        require(state["state"] == "play", "play scene not reached")
        # Main.cpp writes bmsList[0] metadata even when another song is active.
        # Verify the selected parser input and key-specific stock skin instead.
        # State enters Play before the chart's sound load completes. Wait for
        # the synthetic WAV's decoded Web Audio buffer before sending keys.
        for _ in range(240):
            audio_buffers_during_play = page.evaluate("__lr2Audio.inspectState().buffers.length")
            if audio_buffers_during_play > audio_buffers_before_play:
                break
            if json.loads(read(page, "nowstate.json"))["state"] != "play":
                raise RuntimeError("native chart left gameplay before its WAV was decoded")
            page.wait_for_timeout(250)
        else:
            raise RuntimeError("native chart WAV did not decode before gameplay ended")
        result["native_audio_buffers"] = {
            "before": audio_buffers_before_play,
            "during_play": audio_buffers_during_play,
        }
        if args.play == "5" and not (args.skip_bga_check or args.skip_bga_visual):
            if args.movie_orientation:
                # Freeze on the first native-uploaded frame; a two-second
                # synthetic movie would end and clear itself during the normal
                # eight-second layer compositor wait below.
                verify_movie_orientation(page, args, result)
                result["pass"] = True
                result["stage"] = "native movie orientation"
                return
            # Sample the real native Scene04/Main BGA draw path. The base is
            # blue and the black-keyed overlay has a centered red square.
            # Pixels outside the patch must stay blue; pixels in it must be red.
            # Native play has an intro/count-in before measure zero; allow it
            # to reach the BGA track before inspecting the compositor pixels.
            page.wait_for_timeout(8000)
            bga_shot = Image.open(io.BytesIO(page.locator("#canvas").screenshot())).convert("RGB")
            canvas_size = page.locator("#canvas").evaluate("c => ({w:c.width,h:c.height})")
            # PresentTextureToDefault fits the 640x480 backbuffer uniformly
            # inside the canvas and centers the unused dimension. Apply that
            # same letterbox transform to screenshot coordinates.
            present_scale = min(bga_shot.width / 640.0, bga_shot.height / 480.0)
            present_x = (bga_shot.width - 640.0 * present_scale) / 2.0
            present_y = (bga_shot.height - 480.0 * present_scale) / 2.0
            def sample_bga(logical_x, logical_y):
                return bga_shot.getpixel(presented_pixel(
                    logical_x, logical_y, bga_shot.width, bga_shot.height
                ))
            base_pixel = sample_bga(335, 135)
            # Video decode is asynchronous and headless Chromium can take more
            # than one second to upload the first frame after entering Play.
            # Poll the actual presented pixel instead of assuming a fixed wait
            # implies that the decoder and GPU have caught up.
            for _ in range(30):
                if max(base_pixel) > 35:
                    break
                page.wait_for_timeout(500)
                bga_shot = Image.open(io.BytesIO(page.locator("#canvas").screenshot())).convert("RGB")
                base_pixel = sample_bga(335, 135)
            overlay_pixel = sample_bga(440, 240)
            result["bga_visual_pixels"] = {
                "base": base_pixel,
                "overlay": overlay_pixel,
                "canvas_intrinsic": canvas_size,
                "screenshot_pixels": {"width": bga_shot.width, "height": bga_shot.height},
                "logical_points": {"base": [335, 135], "overlay": [440, 240]},
                "present_transform": {
                    "scale": present_scale,
                    "offset": [present_x, present_y],
                },
                "sample_grid": {
                    f"{x},{y}": sample_bga(x, y)
                    for x, y in ((335, 135), (440, 240), (330, 125), (555, 355))
                },
            }
            result["legacy_movie_trace"] = page.evaluate("window.__legacyMovieTrace || null")
            page.screenshot(path=args.out / "bga-composite.png")
            if args.wmv_bga_only or args.movie_orientation:
                require(max(base_pixel) > 35,
                        f"native WMV BGA rendered a black/empty base frame: {base_pixel}")
            else:
                require(base_pixel[2] > base_pixel[0] * 2,
                        f"native BGA base was hidden or misordered: {base_pixel}")
            require(overlay_pixel[0] > overlay_pixel[2] * 2,
                    f"native transparent BGA overlay did not composite: {overlay_pixel}")
            # The synthetic unplayed lane notes start in measure 1. Let them
            # miss after the poor-slot event, then verify the native poor BGA
            # takes over the same screen region.
            page.wait_for_timeout(16000)
            poor_shot = Image.open(io.BytesIO(page.locator("#canvas").screenshot())).convert("RGB")
            poor_pixel = poor_shot.getpixel(presented_pixel(
                335, 135, poor_shot.width, poor_shot.height
            ))
            result["bga_poor_pixel"] = poor_pixel
            require(poor_pixel[0] > poor_pixel[2] * 2 and poor_pixel[1] > poor_pixel[2] * 2,
                    f"native poor BGA did not replace the base after a miss: {poor_pixel}")
            page.screenshot(path=args.out / "bga-poor.png")
            if args.wmv_bga_only or args.movie_orientation:
                trace = page.evaluate("window.__legacyMovieTrace || null")
                result["legacy_movie_trace"] = trace
                expected_mime = "video/mpeg" if args.movie_orientation == "mpeg1" else "video/x-ms-asf"
                require(trace and any(item["mime"] == expected_mime and item["bytes"] > 0 for item in trace["created"]),
                        f"native BGA did not route the fixture through the expected movie API {expected_mime}: {trace}")
                require(any(record.get("width", 0) > 0 and record.get("height", 0) > 0 and
                            record.get("state") != "failed" and record.get("uploadSuccess", 0) > 0
                            for record in trace["records"].values()),
                        f"synthetic WMV decoded dimensions or WebGL frame upload were not observed: {trace}")
                result["wmv_bga_end_to_end"] = True
                result["pass"] = True
                result["stage"] = "native movie orientation" if args.movie_orientation else "native WMV BGA rendering"
                return
        elif args.play == "5" and (args.skip_bga_check or args.skip_bga_visual):
            result["bga_visual_check"] = "skipped by focused non-BGA diagnostic"
        # Tap the generated P1 lane-1 key while the dense, silent chart runs.
        # This traverses Playwright, input.js, and the native judgement path.
        lane_taps = 0
        for _ in range(80):
            page.keyboard.press("z", delay=70)
            lane_taps += 1
            page.wait_for_timeout(100)
            state = json.loads(read(page, "nowstate.json"))
            if state["state"] != "play":
                break
        result["native_lane_taps"] = lane_taps
        page.wait_for_timeout(300)
        played = logs[play_offset:]
        parsed = [line for line in played if "ParseBmsFile(" in line]
        require(parsed and f"Smoke/{args.play}.bms)" in parsed[-1], "wrong chart")
        require(any(f"BrowserFixture/play_{args.play}.lr2skin" in line for line in played), "wrong synthetic play skin")
        require(
            not any("PAGEERROR" in line or "Aborted(" in line for line in played),
            "play error",
        )
        result["verified_mode"] = int(args.play)
        page.screenshot(path=args.out / "play.png")
        result["stage"] = "native result scene"
        # Let the native chart clock reach its end and produce a real result.
        for _ in range(240):
            state = json.loads(read(page, "nowstate.json"))
            if state["state"] == "result":
                break
            page.wait_for_timeout(250)
        result["result_state"] = state
        require(state["state"] == "result", "silent synthetic chart did not reach result scene")
        page.screenshot(path=args.out / "result.png")
    if args.menu_tests:
        result["stage"] = "native menu scenes"
        def click_logical(x, y):
            point = page.evaluate("""([x,y]) => {
              const c=document.querySelector('canvas'),r=c.getBoundingClientRect(),v=globalThis.__lr2Host.view;
              return {x:r.left+(v.x+x*v.w/640)*r.width/c.width,
                y:r.top+(v.y+y*v.h/480)*r.height/c.height,view:v};
            }""", [x, y])
            page.mouse.click(point["x"], point["y"], delay=160)
            point["input"] = page.evaluate("({x:__lr2Input.host.mouseX,y:__lr2Input.host.mouseY,buttons:__lr2Input.host.mouseButtons})")
            return point
        def state_name():
            return json.loads(read(page, "nowstate.json"))["state"]
        def wait_state(expected):
            for _ in range(40):
                if state_name() == expected:
                    return
                page.wait_for_timeout(250)
            raise RuntimeError("native scene did not reach " + expected + "; current=" + state_name())
        # Match the rendered stock panel labels: left Key Config is op 13;
        # right Skin/Sound is op 14. Verify the real scene after each click.
        result["system_option_click"] = click_logical(97, 435)
        page.wait_for_timeout(900)
        result["native_pointer_after_system_click"] = page.evaluate("({x:__lr2Input.host.mouseX,y:__lr2Input.host.mouseY,buttons:__lr2Input.host.mouseButtons})")
        page.screenshot(path=args.out / "system-option-open.png")
        # The rendered 1P Key Config button sits left of Skin/Sound. Use its
        # center after the panel has completed its open animation.
        click_logical(132, 365)
        page.wait_for_timeout(300)
        page.screenshot(path=args.out / "system-option-keyconfig-click.png")
        wait_state("keyconfig")
        page.screenshot(path=args.out / "keyconfig-labeled-button.png")
        result["keyconfig_label_scene"] = state_name()
        keymap_path = "LR2files/Config/openlr2-keyconfig.xml"
        keymap_before = read(page, keymap_path) if page.evaluate("p=>LR2Storage.exists(p)", keymap_path) else b""
        click_logical(90, 337)  # native 1P key 1 cell in the visible stock grid
        page.keyboard.press("a")
        page.wait_for_timeout(400)
        keymap_after = read(page, keymap_path)
        result["key_mapping_changed"] = len(keymap_after) > 0 and keymap_after != keymap_before
        require(result["key_mapping_changed"], "native key mapping edit did not persist to the key config file")
        page.keyboard.press("Escape")
        wait_state("select")
        # Re-open the native system panel after returning from Key Config.
        click_logical(97, 435)
        page.wait_for_timeout(600)
        page.screenshot(path=args.out / "system-option-after-keyconfig.png")
        click_logical(240, 365)
        wait_state("skinselect")
        page.wait_for_timeout(500)
        page.screenshot(path=args.out / "skinselect.png")
        result["skinselect_scene"] = state_name()
        config_value = lambda name: page.evaluate("""name => {
          const xml=new TextDecoder('shift_jis').decode(LR2Storage.readFile('LR2files/Config/config.xml'));
          const match=xml.match(new RegExp('<'+name+'>([^<]*)</'+name+'>','i'));
          return match ? match[1] : '';
        }""", name)
        decide_before = config_value("decide")
        result["decide_skin_before"] = decide_before
        click_logical(95, 329)  # stock Decide row
        page.wait_for_timeout(300)
        page.screenshot(path=args.out / "skinselect-decide-before.png")
        click_logical(500, 160)  # right half of native preview: next decide skin
        page.wait_for_timeout(500)
        decide_after = config_value("decide")
        result["decide_skin_after"] = decide_after
        require(decide_before != decide_after, "native Decide skin selection did not change")
        require("decide" in decide_after.lower(), "native Decide skin path is unexpected")
        page.screenshot(path=args.out / "skinselect-decide-after.png")
        click_logical(95, 431)  # stock Soundset row
        page.wait_for_timeout(400)
        result["soundset_path"] = config_value("soundset")
        require("lr2.lr2ss" in result["soundset_path"].lower(), "stock soundset was not selected")
        page.screenshot(path=args.out / "skinselect-soundset.png")
        soundset_preview_before = Image.open(
            io.BytesIO(page.locator("#canvas").screenshot())
        ).convert("RGB")
        preview_canvas_size = page.locator("#canvas").evaluate("c => ({w:c.width,h:c.height})")
        preview_sx = soundset_preview_before.width / preview_canvas_size["w"]
        preview_sy = soundset_preview_before.height / preview_canvas_size["h"]
        preview_skin_scale_x = preview_canvas_size["w"] / 640
        preview_skin_scale_y = preview_canvas_size["h"] / 480
        preview_before_pixel = soundset_preview_before.getpixel((
            int(400 * preview_skin_scale_x * preview_sx), int(140 * preview_skin_scale_y * preview_sy)))
        click_logical(500, 160)  # next synthetic soundset with a distinct thumbnail
        page.wait_for_timeout(450)
        soundset_after_preview = config_value("soundset")
        require(soundset_after_preview != result["soundset_path"],
                "native Soundset preview did not advance to the second fixture")
        result["soundset_path"] = soundset_after_preview
        soundset_preview_after = Image.open(
            io.BytesIO(page.locator("#canvas").screenshot())
        ).convert("RGB")
        preview_after_pixel = soundset_preview_after.getpixel((
            int(400 * preview_skin_scale_x * preview_sx), int(140 * preview_skin_scale_y * preview_sy)))
        result["soundset_thumbnail_pixels"] = {"before": preview_before_pixel, "after": preview_after_pixel}
        require(sum(abs(a - b) for a, b in zip(preview_before_pixel, preview_after_pixel)) > 180,
                "two native Soundset thumbnails did not produce distinct preview pixels")
        page.screenshot(path=args.out / "skinselect-soundset-alternate.png")
        soundset_custom_path = page.evaluate("""path => {
          const bytes=LR2Storage.readFile(path);
          const xml=new TextDecoder('shift_jis').decode(bytes);
          const match=xml.match(/#CUSTOMFILE,[^,]*SELECT BGM,([^,]*),([^,]*),/i);
          if(!match) throw Error('stock soundset has no SELECT BGM custom file');
          const hash=LR2MD5.hex(path);
          const customPath=`LR2files/SkinCustomize/${hash}.xml`;
          const custom=LR2Storage.exists(customPath)
            ? new TextDecoder('shift_jis').decode(LR2Storage.readFile(customPath)) : '';
          const selected=custom.match(/<filename_0>([^<]*)<\\/filename_0>/i);
          return {path:customPath, wildcard:match[1], initial:selected?selected[1]:'', xml};
        }""", result["soundset_path"])
        result["soundset_bgm_custom"] = {
            "path": soundset_custom_path["path"],
            "wildcard": soundset_custom_path["wildcard"],
            "initial": soundset_custom_path["initial"],
        }
        require("Bgm" in soundset_custom_path["wildcard"], "unexpected stock BGM wildcard")
        # This is the visible native SELECT BGM row's right-arrow. The native
        # menu, not a test-only operation ID, chooses the next directory.
        for _ in range(5):
            page.mouse.click(*(
                lambda point: (point["x"], point["y"])
            )(page.evaluate("""([x,y]) => {
              const c=document.querySelector('canvas'),r=c.getBoundingClientRect(),v=globalThis.__lr2Host.view;
              return {x:r.left+(v.x+x*v.w/640)*r.width/c.width,
                y:r.top+(v.y+y*v.h/480)*r.height/c.height};
            }""", [480, 363])), delay=120)
            page.wait_for_timeout(250)
            custom_xml = page.evaluate("p=>new TextDecoder('shift_jis').decode(LR2Storage.readFile(p))", soundset_custom_path["path"])
            match = __import__("re").search(r"<filename_0>([^<]*)</filename_0>", custom_xml, __import__("re").I)
            result["soundset_bgm_selected"] = match.group(1) if match else ""
            if result["soundset_bgm_selected"] and result["soundset_bgm_selected"].lower() not in ("random", soundset_custom_path["initial"].lower()):
                break
        require(result.get("soundset_bgm_selected", "").lower() not in ("", "random"),
                "native SELECT BGM control did not choose a local folder")
        require(result["soundset_bgm_selected"].lower() != soundset_custom_path["initial"].lower(),
                "native SELECT BGM control did not change the saved variant")
        page.evaluate("() => LR2Storage.persist()")
        page.keyboard.press("Escape")
        wait_state("select")
        page.wait_for_timeout(800)
        def active_bgm():
            return page.evaluate("""() => {
              const state=__lr2Audio.inspectState();
              return state.voices.find(v=>v.active && v.group==='bgm') || null;
            }""")
        bgm = active_bgm()
        result["active_bgm_after_native_selection"] = bgm
        require(bgm and result["soundset_bgm_selected"].lower() in bgm["sourcePath"].lower(),
                "native BGM choice did not resolve to its local select.wav")
        require(bgm["loop"], "native select BGM is not looping")
        loop_wait_ms = int(bgm["durationMs"]) + 500
        expected_loop_position = (bgm["positionMs"] + loop_wait_ms) % bgm["durationMs"]
        page.wait_for_timeout(loop_wait_ms)
        bgm_later = active_bgm()
        result["active_bgm_after_loop_wait"] = bgm_later
        result["expected_bgm_position_after_loop_ms"] = round(expected_loop_position, 1)
        require(bgm_later and bgm_later["sourcePath"] == bgm["sourcePath"] and bgm_later["loop"],
                "native BGM path changed during a loop")
        require(bgm_later["bufferId"] == bgm["bufferId"] and
                abs(bgm_later["positionMs"] - expected_loop_position) < 1200,
                "native BGM source did not remain fixed through a loop boundary")
        page.evaluate("() => LR2Storage.persist()")
        page.reload()
        page.wait_for_selector("#boot-start")
        result["persisted_decide_skin"] = config_value("decide")
        result["persisted_soundset"] = config_value("soundset")
        require(result["persisted_decide_skin"] == decide_after, "selected Decide skin did not persist across reload")
        require(result["persisted_soundset"] == result["soundset_path"], "selected soundset did not persist across reload")
        custom_after_reload = page.evaluate("p=>new TextDecoder('shift_jis').decode(LR2Storage.readFile(p))", soundset_custom_path["path"])
        reload_match = __import__("re").search(r"<filename_0>([^<]*)</filename_0>", custom_after_reload, __import__("re").I)
        result["persisted_bgm_variant"] = reload_match.group(1) if reload_match else ""
        require(result["persisted_bgm_variant"] == result["soundset_bgm_selected"],
                "native BGM variant did not persist across reload")
        start_offset = len(logs)
        page.click("#boot-start")
        for _ in range(180):
            page.wait_for_timeout(250)
            if any("Database check finished" in line for line in logs[start_offset:]):
                break
        else:
            raise RuntimeError("native restart after skin persistence timed out")
        page.wait_for_timeout(700)
        page.keyboard.press("Enter", delay=450)
        page.wait_for_timeout(1200)
        wait_state("select")
        page.wait_for_timeout(1200)
        result["active_bgm_after_engine_reload"] = active_bgm()
        require(result["active_bgm_after_engine_reload"] and
                result["soundset_bgm_selected"].lower() in result["active_bgm_after_engine_reload"]["sourcePath"].lower(),
                "persisted native BGM variant did not play after engine reload")
        # The launcher starts in song select with the system panel closed.
        click_logical(97, 435)
        page.wait_for_timeout(600)
        page.screenshot(path=args.out / "system-option-after-reload.png")
        click_logical(130, 365)
        wait_state("keyconfig")
        page.wait_for_timeout(500)
        page.screenshot(path=args.out / "keyconfig.png")
        result["keyconfig_scene"] = state_name()
        page.keyboard.press("Escape")
        wait_state("select")
    result["stage"] = "damaged database"
    page.reload()
    page.wait_for_selector("#boot-start")
    damaged = b"not a database"
    page.evaluate(await_persist, [score, list(damaged)])
    page.click("#boot-start")
    page.wait_for_selector("#boot-body .error", timeout=6000)
    require(read(page, score) == damaged, "damaged file was overwritten")
    result.update(stage="complete", rejected_corrupt=True)
    if args.table_play:
        # The corrupt-database check above is intentionally destructive within
        # this isolated browser profile. Restore the previously verified score
        # DB before the feature test starts a fresh native engine.
        page.evaluate(await_persist, [score, list(seed)])
        run_native_table_play(page, logs, result, args.out, table_md5, correct_zip, mismatch_zip)
    result["pass"] = True


try:
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        root = Path(tmp) / "www"
        root.mkdir()
        (root / "OpenLR2-Web").symlink_to(args.site.resolve())
        archive = Path(tmp) / "stock.zip"
        if args.fonts:
            shutil.copyfile(args.stock, archive)
            with zipfile.ZipFile(archive, "a") as out, zipfile.ZipFile(
                args.fonts
            ) as fonts:
                for name in fonts.namelist():
                    if name.lower().endswith((".lr2font", ".tga")):
                        out.writestr(
                            name, fonts.read(name), compress_type=zipfile.ZIP_DEFLATED
                        )
        else:
            archive = args.stock.resolve()
        server = ThreadingHTTPServer(
            ("127.0.0.1", 0),
            functools.partial(SmokeHandler, directory=root),
        )
        threading.Thread(target=server.serve_forever, daemon=True).start()
        result["stage"] = "browser"
        if args.browser == "firefox":
            browser = pw.firefox.launch(headless=not args.headed)
        else:
            browser = pw.chromium.launch(
                executable_path=str(args.chromium) if args.chromium else shutil.which("chromium"),
                chromium_sandbox=os.environ.get("OPENLR2_CHROMIUM_SANDBOX", "1") != "0",
            )
        page = browser.new_page()
        try:
            run(
                page,
                f"http://127.0.0.1:{server.server_port}/OpenLR2-Web/index.html?debugperf=1&debugpreview=1",
                archive,
            )
        except Exception:
            try:
                result["failure_legacy_movie_trace"] = page.evaluate("window.__legacyMovieTrace || null")
            except Exception:
                pass
            if not page.is_closed():
                page.screenshot(path=args.out / "failure.png", timeout=5000)
            raise
        finally:
            browser.close()
            server.shutdown()
except Exception as error:
    result["error"] = str(error)
finally:
    result["seconds"] = round(time.monotonic() - start, 2)
    (args.out / "console.log").write_text("\n".join(logs), encoding="utf-8")
    (args.out / "result.json").write_text(json.dumps(result, indent=2))
    print(json.dumps(result))
raise SystemExit(0 if result["pass"] else 1)
