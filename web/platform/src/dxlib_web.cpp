// DxLib 3.25a compatible subset for the Emscripten browser build of OpenLR2.
// Rendering: WebGL1 (GLES2 API) with a single shader; images decode with
// stb_image; TrueType text rasterises with stb_truetype; DXA archives and
// case-insensitive paths resolve through web_fs. Input comes from JS polled
// state; frame presentation awaits requestAnimationFrame via Asyncify.

#include "DxLib.h"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <emscripten.h>
#include <emscripten/html5.h>
#include <emscripten/html5_webgl.h>
#include <GLES2/gl2.h>
#include <string>
#include <unordered_map>
#include <vector>

#include "stb_image.h"
#include "stb_image_write.h"
#include "stb_truetype.h"
#include "web_fs.h"
#include "web_present_frame.h"
#include "web_draw_state_cache.h"
#include "web_movie_state.h"
#include "movie_path.h"
#include "dxlib_web_image.h"
#include "iconv.h"

// Defined by the engine (Scene04_Play.cpp) when linked; weak so the platform
// layer can also be built stand-alone for tests.
extern "C" void web_engine_coop_step(void) __attribute__((weak));

// ---------------------------------------------------------------------------
// JS bridge helpers
// ---------------------------------------------------------------------------
EM_JS(void, js_get_canvas_size, (int* w, int* h), {
    const c = Module.canvas || document.getElementById('canvas');
    HEAP32[w >> 2] = c ? c.width : 640;
    HEAP32[h >> 2] = c ? c.height : 480;
});
EM_JS(void, js_set_view_rect, (double x, double y, double w, double h), {
    if (globalThis.__lr2Host) globalThis.__lr2Host.view = { x, y, w, h };
});
EM_JS(void, js_set_cursor_visible, (int visible), {
    const c = Module.canvas || document.getElementById('canvas');
    if (c) c.style.cursor = visible ? 'default' : 'none';
});
EM_JS(void, js_set_window_title, (const char* title), {
    if (title) document.title = UTF8ToString(title);
});
EM_JS(void, js_clipboard_write, (const char* text), {
    try { navigator.clipboard.writeText(UTF8ToString(text)); } catch (e) {}
});
EM_JS(int, js_display_hz, (), {
    const h = globalThis.__lr2Host;
    const v = h && h.displayHz ? Math.round(h.displayHz) : 60;
    return v > 0 ? v : 60;
});
EM_JS(void, js_get_datetime, (int* out), {
    const d = new Date();
    out[0] = d.getFullYear();
    out[1] = d.getMonth() + 1;
    out[2] = d.getDate();
    out[3] = d.getHours();
    out[4] = d.getMinutes();
    out[5] = d.getSeconds();
});
EM_JS(int, js_movie_create, (const unsigned char* data, int length, const char* mime), {
    const api = globalThis.__lr2MovieApi;
    if (!api || !data || length <= 0) return 0;
    try {
        const result = api.create(HEAPU8.slice(data, data + length), UTF8ToString(mime));
        if (!result.id) { console.warn('[OpenLR2 movie] ' + result.error); return 0; }
        return result.id;
    } catch (e) { console.warn('[OpenLR2 movie] local movie setup failed', e); return 0; }
});
EM_JS(int, js_movie_info, (int id, int* out), {
    const api = globalThis.__lr2MovieApi;
    const info = api && api.info(id);
    if (!info) return -1;
    HEAP32[out >> 2] = info.width | 0;
    HEAP32[(out >> 2) + 1] = info.height | 0;
    if (info.state === 'failed') return -1;
    return info.state === 'loading' ? 0 : 1;
});
EM_JS(int, js_movie_upload, (int id, int texture), {
    const api = globalThis.__lr2MovieApi;
    try { return api && api.upload(id, GLctx, GL.textures[texture]) ? 1 : 0; }
    catch (e) { console.warn('[OpenLR2 movie] frame upload failed', e); return -1; }
});
EM_JS(int, js_movie_play, (int id, int mode), { const a = globalThis.__lr2MovieApi; return a && a.play(id, mode) ? 1 : 0; });
EM_JS(int, js_movie_pause, (int id), { const a = globalThis.__lr2MovieApi; return a && a.pause(id) ? 1 : 0; });
EM_JS(int, js_movie_seek, (int id, int ms), { const a = globalThis.__lr2MovieApi; return a && a.seek(id, ms) ? 1 : 0; });
EM_JS(int, js_movie_rate, (int id, double rate), { const a = globalThis.__lr2MovieApi; return a && a.rate(id, rate) ? 1 : 0; });
EM_JS(int, js_movie_volume, (int id, int volume), { const a = globalThis.__lr2MovieApi; return a && a.volume(id, volume) ? 1 : 0; });
EM_JS(int, js_movie_release, (int id), { const a = globalThis.__lr2MovieApi; return a && a.release(id) ? 1 : 0; });
EM_JS(void, js_poll_host_input, (unsigned char* keyOut, int* mx, int* my, int* buttons, int* wheel, int* active,
                                 int* padOut), {
    const h = globalThis.__lr2Host;
    if (!h) {
        HEAPU8.fill(0, keyOut, keyOut + 256);
        HEAP32[mx >> 2] = 0; HEAP32[my >> 2] = 0; HEAP32[buttons >> 2] = 0; HEAP32[wheel >> 2] = 0; HEAP32[active >> 2] = 0;
        HEAP32.fill(0, padOut >> 2, (padOut >> 2) + 4 * 48);
        return;
    }
    for (let i = 0; i < 256; i++) {
        HEAPU8[keyOut + i] = h.keys[i] | (h.latched ? h.latched[i] : 0);
        if (h.latched && h.latched[i]) h.latched[i] = 0;
    }
    HEAP32[mx >> 2] = h.mouseX | 0;
    HEAP32[my >> 2] = h.mouseY | 0;
    HEAP32[buttons >> 2] = h.buttons | 0;
    HEAP32[active >> 2] = h.active | 0;
    HEAP32[wheel >> 2] = h.wheel | 0;
    h.wheel = 0;
    const base = padOut >> 2;
    for (let p = 0; p < 4; p++) {
        const pad = h.pads && h.pads[p];
        const off = base + p * 48;
        if (!pad || !pad.connected) {
            for (let i = 0; i < 48; i++) HEAP32[off + i] = 0;
            continue;
        }
        HEAP32[off] = 1;
        for (let i = 0; i < 4; i++) HEAPF32[off + 1 + i] = pad.axes ? (pad.axes[i] || 0) : 0;
        for (let i = 0; i < 32; i++) HEAP32[off + 5 + i] = pad.buttons && pad.buttons[i] ? 1 : 0;
        HEAP32[off + 37] = pad.pov === undefined ? -1 : pad.pov;
    }
});
EM_JS(int, js_poll_text_events, (unsigned char* out, int outSize), {
    const h = globalThis.__lr2Host;
    if (!h || !h.textEvents || h.textEvents.length === 0) return 0;
    const enc = new TextEncoder();
    let pos = 0;
    let consumed = 0;
    while (consumed < h.textEvents.length) {
        const ev = h.textEvents[consumed];
        let payload;
        if (ev.t === 'c') payload = enc.encode(ev.s);
        else payload = new Uint8Array([ev.c & 0xff]);
        const need = 4 + payload.length;
        if (need > outSize - pos) break;
        const type = ev.t === 'c' ? 0 : 1;
        HEAPU8[out + pos] = type;
        HEAPU8[out + pos + 1] = payload.length & 0xff;
        HEAPU8[out + pos + 2] = (payload.length >> 8) & 0xff;
        HEAPU8[out + pos + 3] = 0;
        HEAPU8.set(payload, out + pos + 4);
        pos += need;
        consumed++;
    }
    if (consumed > 0) h.textEvents.splice(0, consumed);
    return pos;
});
EM_ASYNC_JS(void, web_await_next_frame, (int presentCurrent), {
    const t0 = performance.now();
    if (presentCurrent) {
        if (Module._web_present_frame) Module._web_present_frame();
    } else if (Module._web_present_cached_frame) {
        Module._web_present_cached_frame();
    }
    const t1 = performance.now();
    const params = new URLSearchParams(location.search);
    const unlocked = params.has('unlocked') || (window.__lr2Unlocked === true);
    if (unlocked || !presentCurrent) {
        // Preview work is cooperative, not a rendered game frame. Yield via a
        // task so input/decode completions can run without waiting a full rAF
        // interval after every small native work slice.
        return new Promise(function (resolve) {
            setTimeout(function () {
                const t2 = performance.now();
                if (window.__lr2Perf && typeof window.__lr2Perf.record === 'function') {
                    window.__lr2Perf.record(t0, t1 - t0, t2 - t1, presentCurrent === 1);
                }
                resolve();
            }, 0);
        });
    }
    // Safe mode: gate on requestAnimationFrame for smooth present.
    return new Promise(function (resolve) {
        requestAnimationFrame(function () {
            const t2 = performance.now();
            if (window.__lr2Perf && typeof window.__lr2Perf.record === 'function') {
                window.__lr2Perf.record(t0, t1 - t0, t2 - t1, true);
            }
            resolve();
        });
    });
});

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
namespace {

struct Vertex {
    float x, y, u, v;
};

struct Graph {
    GLuint tex = 0;
    GLuint fbo = 0;
    bool ownTex = false;
    bool drawable = false;
    int texW = 0, texH = 0;
    int vx = 0, vy = 0, vw = 0, vh = 0; // view rect in top-down pixels of the full texture
    bool flipV = false;                   // true for FBO-backed textures
    bool hasAlpha = false;                // source image had an alpha channel
    WebImageTransKey transKey{};           // LR2's transparent color is captured at image load
    int movieToken = 0;                   // local browser-decoded movie, if nonzero
    bool movieErrorReported = false;
};

std::unordered_map<int, Graph> g_graphs;
int g_nextGraphHandle = 1;
Graph g_back; // backbuffer (screen mode)
GLuint g_lastPresentedTex = 0;
openlr2_web::PresentedFrameState g_presentedFrame;
int g_graphModeW = 640, g_graphModeH = 480;
int g_screenMode = 0;
int g_windowSizeX = 640, g_windowSizeY = 480;
int g_windowPosX = 0, g_windowPosY = 0;
int g_vsync = 1;
int g_asyncLoadFlag = 0;
int g_mouseVisible = 1;

// Draw state
GLuint g_prog = 0;
openlr2_web::DrawStateCache g_drawStateCache;
GLuint g_vbo = 0;
GLint g_locTargetSize = -1, g_locColor = -1, g_locMode = -1, g_locUseTrans = -1, g_locTransColor = -1,
             g_locInvert = -1, g_locTex = -1;
int g_targetW = 640, g_targetH = 480;
GLuint g_targetFbo = 0;
GLuint g_targetTex = 0;
bool g_targetIsDefault = false;
int g_targetHandle = -1; // -1 = backbuffer, -2 = default framebuffer
int g_screenDrawMode = DX_SCREEN_BACK;
int g_drawBlendMode = DX_BLENDMODE_NOBLEND;
int g_drawBlendParam = 255;
int g_brightR = 255, g_brightG = 255, g_brightB = 255;
int g_drawMode = DX_DRAWMODE_NEAREST;
int g_transEnabled = 1;
int g_transR = 0, g_transG = 0, g_transB = 0;
int g_areaX1 = 0, g_areaY1 = 0, g_areaX2 = 0, g_areaY2 = 0;
bool g_areaSet = false;
bool g_ctxReady = false;
bool g_bgaProbeArmed = false;
EMSCRIPTEN_WEBGL_CONTEXT_HANDLE g_ctx = 0;

GLuint g_whiteTex = 0;

// Input
unsigned char g_keys[256]{};
int g_mouseX = 0, g_mouseY = 0, g_mouseButtons = 0, g_wheel = 0, g_active = 0;
int g_padRaw[4 * 48]{};

struct KeyInputState {
    std::string text;
    int cursor = 0; // byte offset in text
    int maxLen = 256;
    bool cancelValid = false;
    bool singleCharOnly = false;
    bool numCharOnly = false;
    bool doubleCharOnly = false;
    bool enableNewLine = false;
    int status = 0; // 0 editing, 1 confirmed, 2 cancelled
    bool active = false;
    int fontHandle = -1;
};
std::unordered_map<int, KeyInputState> g_keyInputs;
int g_nextKeyInput = 1;
int g_activeKeyInput = 0;
int g_keyInputFont = -1;
IMEINPUTDATA g_imeData{};
std::string g_imeString;

// Files
struct FileHandle {
    std::vector<uint8_t> data;
    size_t pos = 0;
};
std::unordered_map<int, FileHandle> g_files;
int g_nextFileHandle = 1;

// Soft images
struct SoftImage {
    std::vector<uint8_t> rgba;
    int w = 0, h = 0;
    bool hasAlpha = false;
    bool valid = false;
};
std::unordered_map<int, SoftImage> g_softImages;
int g_nextSoftImage = 1;

// Fonts
struct FontRec {
    int size = 18;
    int thick = 0;
    float ascent = 0, descent = 0, lineGap = 0;
    bool valid = false;
};
std::unordered_map<int, FontRec> g_fonts;
int g_nextFontHandle = 1;

// TrueType + glyph atlas
constexpr int ATLAS_W = 2048;
constexpr int ATLAS_H = 2048;
stbtt_fontinfo g_ttf{};
bool g_ttfLoaded = false;
std::vector<uint8_t> g_ttfData;
float g_ttfScaleUnit = 0.0f;
GLuint g_atlasTex = 0;
int g_atlasX = 0, g_atlasY = 0, g_atlasRowH = 0;

struct Glyph {
    int ax = 0, ay = 0, w = 0, h = 0;
    float xoff = 0, yoff = 0, advance = 0;
    bool valid = false;
};
std::unordered_map<uint64_t, Glyph> g_glyphs;

// printfDx overlay
std::string g_printfText;
FontRec g_overlayFont;
float g_overlayAscent = 0;

// Lightweight diagnostics for the browser harness.
unsigned g_dbgPm = 0, g_dbgFrames = 0, g_dbgLoads = 0, g_dbgLoadOk = 0, g_dbgDraws = 0;

// ---------------------------------------------------------------------------
// GL helpers
// ---------------------------------------------------------------------------
const char* kVertexSrc =
    "attribute vec2 aPos;\n"
    "attribute vec2 aUV;\n"
    "uniform vec2 uTargetSize;\n"
    "varying vec2 vUV;\n"
    "void main() {\n"
    "  vec2 ndc = vec2(aPos.x / uTargetSize.x * 2.0 - 1.0, 1.0 - aPos.y / uTargetSize.y * 2.0);\n"
    "  gl_Position = vec4(ndc, 0.0, 1.0);\n"
    "  vUV = aUV;\n"
    "}\n";

const char* kFragmentSrc =
    "precision mediump float;\n"
    "varying vec2 vUV;\n"
    "uniform sampler2D uTex;\n"
    "uniform vec4 uColor;\n"
    "uniform float uMode;\n"
    "uniform float uUseTrans;\n"
    "uniform vec3 uTransColor;\n"
    "uniform float uInvert;\n"
    "void main() {\n"
    "  vec4 o;\n"
    "  if (uMode > 1.5) {\n"
    "    float a = texture2D(uTex, vUV).a;\n"
    "    o = vec4(uColor.rgb, a * uColor.a);\n"
    "  } else if (uMode > 0.5) {\n"
    "    o = uColor;\n"
    "  } else {\n"
    "    vec4 c = texture2D(uTex, vUV);\n"
    "    o = vec4(c.rgb * uColor.rgb, c.a * uColor.a);\n"
    "    if (uUseTrans > 0.5) {\n"
    "      vec3 d = abs(c.rgb - uTransColor);\n"
    "      if (max(d.r, max(d.g, d.b)) < 0.02) discard;\n"
    "    }\n"
    "  }\n"
    "  if (uInvert > 0.5) o.rgb = vec3(1.0) - o.rgb;\n"
    "  gl_FragColor = o;\n"
    "}\n";

GLuint CompileShader(GLenum type, const char* src)
{
    GLuint s = glCreateShader(type);
    glShaderSource(s, 1, &src, nullptr);
    glCompileShader(s);
    GLint ok = 0;
    glGetShaderiv(s, GL_COMPILE_STATUS, &ok);
    if (!ok) {
        char log[1024];
        glGetShaderInfoLog(s, sizeof(log), nullptr, log);
        fprintf(stderr, "[dxlib_web] shader compile failed: %s\n", log);
        glDeleteShader(s);
        return 0;
    }
    return s;
}

bool InitGL()
{
    if (g_prog) return true;
    GLuint vs = CompileShader(GL_VERTEX_SHADER, kVertexSrc);
    GLuint fs = CompileShader(GL_FRAGMENT_SHADER, kFragmentSrc);
    if (!vs || !fs) return false;
    g_prog = glCreateProgram();
    glAttachShader(g_prog, vs);
    glAttachShader(g_prog, fs);
    glBindAttribLocation(g_prog, 0, "aPos");
    glBindAttribLocation(g_prog, 1, "aUV");
    glLinkProgram(g_prog);
    glDeleteShader(vs);
    glDeleteShader(fs);
    GLint ok = 0;
    glGetProgramiv(g_prog, GL_LINK_STATUS, &ok);
    if (!ok) {
        char log[1024];
        glGetProgramInfoLog(g_prog, sizeof(log), nullptr, log);
        fprintf(stderr, "[dxlib_web] program link failed: %s\n", log);
        g_prog = 0;
        return false;
    }
    g_locTargetSize = glGetUniformLocation(g_prog, "uTargetSize");
    g_locColor = glGetUniformLocation(g_prog, "uColor");
    g_locMode = glGetUniformLocation(g_prog, "uMode");
    g_locUseTrans = glGetUniformLocation(g_prog, "uUseTrans");
    g_locTransColor = glGetUniformLocation(g_prog, "uTransColor");
    g_locInvert = glGetUniformLocation(g_prog, "uInvert");
    g_locTex = glGetUniformLocation(g_prog, "uTex");
    glUseProgram(g_prog);
    g_drawStateCache.programBound(g_prog);
    glActiveTexture(GL_TEXTURE0);
    g_drawStateCache.activeTextureSelected(GL_TEXTURE0);
    glUniform1i(g_locTex, 0);

    glGenBuffers(1, &g_vbo);
    glBindBuffer(GL_ARRAY_BUFFER, g_vbo);
    glBufferData(GL_ARRAY_BUFFER, sizeof(Vertex) * 6 * 2048, nullptr, GL_DYNAMIC_DRAW);

    glDisable(GL_DEPTH_TEST);
    glDisable(GL_CULL_FACE);
    glDisable(GL_SCISSOR_TEST);

    // 1x1 white texture for solid fills.
    uint8_t white[4] = {255, 255, 255, 255};
    glGenTextures(1, &g_whiteTex);
    glBindTexture(GL_TEXTURE_2D, g_whiteTex);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, 1, 1, 0, GL_RGBA, GL_UNSIGNED_BYTE, white);
    return true;
}

bool EnsureGL()
{
    if (g_ctxReady) return true;
    if (!g_ctx) {
        EmscriptenWebGLContextAttributes attr;
        emscripten_webgl_init_context_attributes(&attr);
        attr.majorVersion = 1;
        attr.minorVersion = 0;
        attr.alpha = EM_FALSE;
        attr.depth = EM_FALSE;
        attr.stencil = EM_FALSE;
        attr.antialias = EM_FALSE;
        attr.premultipliedAlpha = EM_FALSE;
        attr.preserveDrawingBuffer = EM_FALSE;
        attr.powerPreference = EM_WEBGL_POWER_PREFERENCE_HIGH_PERFORMANCE;
        g_ctx = emscripten_webgl_create_context("#canvas", &attr);
        // Emscripten resolves the canvas target as a CSS selector. Passing a
        // null pointer here is converted to the selector "0" by current
        // runtimes and throws before the renderer can report a context error.
        if (g_ctx <= 0) g_ctx = emscripten_webgl_create_context("canvas", &attr);
        if (g_ctx <= 0) {
            fprintf(stderr, "[dxlib_web] failed to create WebGL context\n");
            return false;
        }
        emscripten_webgl_make_context_current(g_ctx);
    }
    if (!InitGL()) return false;
    g_ctxReady = true;
    return true;
}

void ApplyScissor()
{
    if (g_targetIsDefault) {
        glDisable(GL_SCISSOR_TEST);
        return;
    }
    if (!g_areaSet) {
        glDisable(GL_SCISSOR_TEST);
        return;
    }
    int x1 = std::max(0, g_areaX1);
    int y1 = std::max(0, g_areaY1);
    int x2 = std::min(g_targetW, g_areaX2);
    int y2 = std::min(g_targetH, g_areaY2);
    if (x2 <= x1 || y2 <= y1) {
        glEnable(GL_SCISSOR_TEST);
        glScissor(0, 0, 0, 0);
        return;
    }
    glEnable(GL_SCISSOR_TEST);
    glScissor(x1, g_targetH - y2, x2 - x1, y2 - y1);
}

void ApplyBlend(int mode, int param, bool& invert)
{
    invert = false;
    switch (mode) {
    case DX_BLENDMODE_NOBLEND:
        glDisable(GL_BLEND);
        break;
    case DX_BLENDMODE_ADD:
        glEnable(GL_BLEND);
        glBlendEquation(GL_FUNC_ADD);
        glBlendFunc(GL_SRC_ALPHA, GL_ONE);
        break;
    case DX_BLENDMODE_SUB:
    case DX_BLENDMODE_SUB2:
        glEnable(GL_BLEND);
        glBlendEquation(GL_FUNC_SUBTRACT);
        glBlendFunc(GL_SRC_ALPHA, GL_ONE);
        break;
    case DX_BLENDMODE_MUL:
        glEnable(GL_BLEND);
        glBlendEquation(GL_FUNC_ADD);
        glBlendFunc(GL_DST_COLOR, GL_ZERO);
        break;
    case DX_BLENDMODE_MULA:
        glEnable(GL_BLEND);
        glBlendEquation(GL_FUNC_ADD);
        glBlendFunc(GL_DST_COLOR, GL_ONE_MINUS_SRC_ALPHA);
        break;
    case DX_BLENDMODE_DESTCOLOR:
        glEnable(GL_BLEND);
        glBlendEquation(GL_FUNC_ADD);
        glBlendFunc(GL_ZERO, GL_ONE);
        break;
    case DX_BLENDMODE_INVDESTCOLOR:
        glEnable(GL_BLEND);
        glBlendEquation(GL_FUNC_ADD);
        glBlendFunc(GL_ONE_MINUS_DST_COLOR, GL_ZERO);
        break;
    case DX_BLENDMODE_INVSRC:
        glEnable(GL_BLEND);
        glBlendEquation(GL_FUNC_ADD);
        glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);
        invert = true;
        break;
    case DX_BLENDMODE_XOR:
    case DX_BLENDMODE_ALPHA:
    default:
        glEnable(GL_BLEND);
        glBlendEquation(GL_FUNC_ADD);
        glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);
        break;
    }
    (void)param;
}

void DrawVerts(GLuint tex, const Vertex verts[4], int shaderMode, float r, float g, float b, float a, bool useTrans,
               bool hasAlpha, int blendMode, int blendParam, bool invertColor, int drawMode,
               int transR = -1, int transG = -1, int transB = -1)
{
    if (!EnsureGL()) return;
    if (g_drawStateCache.needsProgram(g_prog)) {
        glUseProgram(g_prog);
        g_drawStateCache.programBound(g_prog);
    }
    if (g_drawStateCache.needsActiveTexture(GL_TEXTURE0)) {
        glActiveTexture(GL_TEXTURE0);
        g_drawStateCache.activeTextureSelected(GL_TEXTURE0);
    }
    glBindTexture(GL_TEXTURE_2D, tex);
    int wantFilter = (drawMode == DX_DRAWMODE_BILINEAR) ? GL_LINEAR : GL_NEAREST;
    if (tex != 0) {
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, wantFilter);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, wantFilter);
    }
    glUniform2f(g_locTargetSize, float(g_targetW), float(g_targetH));
    glUniform4f(g_locColor, r, g, b, a);
    glUniform1f(g_locMode, shaderMode == 2 ? 2.0f : (shaderMode == 1 ? 1.0f : 0.0f));
    glUniform1f(g_locUseTrans, useTrans ? 1.0f : 0.0f);
    glUniform3f(g_locTransColor, (transR < 0 ? g_transR : transR) / 255.0f,
                (transG < 0 ? g_transG : transG) / 255.0f,
                (transB < 0 ? g_transB : transB) / 255.0f);
    ApplyBlend(blendMode, blendParam, invertColor);
    // invertColor was possibly updated by ApplyBlend (INVSRC mode).
    glUniform1f(g_locInvert, invertColor ? 1.0f : 0.0f);
    ApplyScissor();

    Vertex buf[6] = {verts[0], verts[1], verts[2], verts[0], verts[2], verts[3]};
    glBindBuffer(GL_ARRAY_BUFFER, g_vbo);
    glBufferSubData(GL_ARRAY_BUFFER, 0, sizeof(buf), buf);
    glEnableVertexAttribArray(0);
    glEnableVertexAttribArray(1);
    glVertexAttribPointer(0, 2, GL_FLOAT, GL_FALSE, sizeof(Vertex), reinterpret_cast<void*>(0));
    glVertexAttribPointer(1, 2, GL_FLOAT, GL_FALSE, sizeof(Vertex), reinterpret_cast<void*>(8));
    glDrawArrays(GL_TRIANGLES, 0, 6);
    glDisableVertexAttribArray(0);
    glDisableVertexAttribArray(1);
}

void BindTarget(int handle)
{
    if (handle == -2) {
        glBindFramebuffer(GL_FRAMEBUFFER, 0);
        int cw = 640, ch = 480;
        js_get_canvas_size(&cw, &ch);
        if (cw <= 0) cw = 640;
        if (ch <= 0) ch = 480;
        g_targetW = cw;
        g_targetH = ch;
        g_targetFbo = 0;
        g_targetTex = 0;
        g_targetIsDefault = true;
        g_targetHandle = -2;
    } else if (handle < 0) {
        glBindFramebuffer(GL_FRAMEBUFFER, g_back.fbo);
        g_targetW = g_back.texW;
        g_targetH = g_back.texH;
        g_targetFbo = g_back.fbo;
        g_targetTex = g_back.tex;
        g_targetIsDefault = false;
        g_targetHandle = -1;
    } else {
        auto it = g_graphs.find(handle);
        if (it != g_graphs.end() && it->second.drawable) {
            Graph& gr = it->second;
            glBindFramebuffer(GL_FRAMEBUFFER, gr.fbo);
            g_targetW = gr.texW;
            g_targetH = gr.texH;
            g_targetFbo = gr.fbo;
            g_targetTex = gr.tex;
            g_targetIsDefault = false;
            g_targetHandle = handle;
        }
    }
    glViewport(0, 0, g_targetW, g_targetH);
}

bool CreateBackbuffer(int w, int h)
{
    if (w < 1) w = 1;
    if (h < 1) h = 1;
    if (g_back.tex) glDeleteTextures(1, &g_back.tex);
    if (g_back.fbo) glDeleteFramebuffers(1, &g_back.fbo);
    if (g_lastPresentedTex) glDeleteTextures(1, &g_lastPresentedTex);
    g_lastPresentedTex = 0;
    g_presentedFrame.invalidate();
    g_back = Graph{};
    GLuint tex = 0, fbo = 0;
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D, tex);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, w, h, 0, GL_RGBA, GL_UNSIGNED_BYTE, nullptr);
    glGenFramebuffers(1, &fbo);
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, tex, 0);
    if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE) {
        fprintf(stderr, "[dxlib_web] backbuffer FBO incomplete\n");
    }
    g_back.tex = tex;
    g_back.fbo = fbo;
    g_back.ownTex = true;
    g_back.drawable = true;
    g_back.texW = g_back.vw = w;
    g_back.texH = g_back.vh = h;
    g_back.flipV = true;
    g_back.hasAlpha = true;
    g_graphModeW = w;
    g_graphModeH = h;
    BindTarget(g_targetHandle == -2 ? -1 : g_targetHandle);
    glDisable(GL_SCISSOR_TEST);
    glDisable(GL_BLEND);
    glClearColor(0, 0, 0, 1);
    glClear(GL_COLOR_BUFFER_BIT);
    return true;
}

Graph MakeTextureGraph(int w, int h, bool fboBacked)
{
    Graph g;
    if (w < 1) w = 1;
    if (h < 1) h = 1;
    GLuint tex = 0;
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D, tex);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, w, h, 0, GL_RGBA, GL_UNSIGNED_BYTE, nullptr);
    g.tex = tex;
    g.ownTex = true;
    g.texW = g.vw = w;
    g.texH = g.vh = h;
    g.flipV = fboBacked;
    g.hasAlpha = true;
    if (fboBacked) {
        GLuint fbo = 0;
        glGenFramebuffers(1, &fbo);
        glBindFramebuffer(GL_FRAMEBUFFER, fbo);
        glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, tex, 0);
        if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE) {
            fprintf(stderr, "[dxlib_web] graph FBO incomplete\n");
        }
        glClearColor(0, 0, 0, 0);
        glClear(GL_COLOR_BUFFER_BIT);
        g.fbo = fbo;
        g.drawable = true;
        // Restore previous target binding.
        if (g_targetIsDefault) glBindFramebuffer(GL_FRAMEBUFFER, 0);
        else glBindFramebuffer(GL_FRAMEBUFFER, g_targetFbo);
    }
    return g;
}

// Computes UV corners for a graph view in top-down pixel coordinates.
void GraphUVCorners(const Graph& g, float& uLeft, float& uRight, float& vTop, float& vBottom)
{
    float tx0 = float(g.vx), tx1 = float(g.vx + g.vw);
    float ty0 = float(g.vy), ty1 = float(g.vy + g.vh);
    uLeft = tx0 / g.texW;
    uRight = tx1 / g.texW;
    if (g.flipV) {
        vTop = 1.0f - ty0 / g.texH;
        vBottom = 1.0f - ty1 / g.texH;
    } else {
        vTop = ty0 / g.texH;
        vBottom = ty1 / g.texH;
    }
}

void RefreshMovieGraph(Graph& g)
{
    if (!g.movieToken) return;
    int dims[2] = {0, 0};
    const int state = js_movie_info(g.movieToken, dims);
    if (state < 0) {
        if (!g.movieErrorReported) {
            fprintf(stderr, "[dxlib_web] local BGA movie decode failed (handle token %d)\n", g.movieToken);
            g.movieErrorReported = true;
        }
        return;
    }
    if (state > 0 && openlr2_web::MovieState::validDimensions(dims[0], dims[1])) {
        g.texW = g.vw = dims[0];
        g.texH = g.vh = dims[1];
    }
    if (state > 0 && js_movie_upload(g.movieToken, int(g.tex)) < 0 && !g.movieErrorReported) {
        fprintf(stderr, "[dxlib_web] local BGA movie frame upload failed (handle token %d)\n", g.movieToken);
        g.movieErrorReported = true;
    }
}

void DrawGraphRect(Graph& g, float x1, float y1, float x2, float y2, int transFlag, float brightR, float brightG,
                   float brightB, int blendMode, int blendParam, int drawMode)
{
    RefreshMovieGraph(g);
    if (!g.tex || g.vw <= 0 || g.vh <= 0) return;
    static bool fixtureBaseDrawLogged = false;
    static bool fixtureOverlayDrawLogged = false;
    if (g.vw == 256 && g.vh == 256 && x1 >= 300 && x1 <= 340 && y1 >= 100 && y1 <= 140) {
        bool* logged = g.tex == 61 ? &fixtureBaseDrawLogged : (g.tex == 62 ? &fixtureOverlayDrawLogged : nullptr);
        if (logged && !*logged) {
            int effectiveBlend = blendMode;
            if (effectiveBlend == DX_BLENDMODE_NOBLEND && (g.hasAlpha || transFlag)) effectiveBlend = DX_BLENDMODE_ALPHA;
            fprintf(stderr, "[bga-fixture] dxlib draw tex=%u dst=%g,%g,%g,%g key=%d,%d,%d enabled=%d trans=%d gTrans=%d hasAlpha=%d blend=%d->%d alpha=%d\n",
                    g.tex, x1, y1, x2-x1, y2-y1, g.transKey.red, g.transKey.green, g.transKey.blue,
                    int(g.transKey.enabled), transFlag, g_transEnabled, int(g.hasAlpha), blendMode, effectiveBlend, blendParam);
            *logged = true;
        }
    }
    float vt, vb, uLeft, uRight;
    GraphUVCorners(g, uLeft, uRight, vt, vb);
    Vertex verts[4];
    verts[0] = {x1, y1, uLeft, vt};
    verts[1] = {x2, y1, uRight, vt};
    verts[2] = {x2, y2, uRight, vb};
    verts[3] = {x1, y2, uLeft, vb};
    // LR2 calls SetTransColor(0, 255, 0) globally and relies on the green
    // colour key for skin/BGA graphics even when the file has an alpha channel.
    bool useTrans = transFlag && g_transEnabled;
    float alpha = blendParam / 255.0f;
    int effectiveBlend = blendMode;
    if (effectiveBlend == DX_BLENDMODE_NOBLEND && (g.hasAlpha || transFlag)) effectiveBlend = DX_BLENDMODE_ALPHA;
    const WebImageTransKey key = g.transKey.enabled ? g.transKey : CaptureWebImageTransKey(g_transR, g_transG, g_transB, g_transEnabled != 0);
    const bool isFixtureOverlay = g.tex == 62 && x1 == 320.0f && y1 == 120.0f && x2 == 560.0f && y2 == 360.0f;
    auto logFixturePixels = [&](const char* stage) {
        if (!isFixtureOverlay) return;
        GLint framebuffer = 0, viewport[4] = {0, 0, 0, 0};
        GLint scissorBox[4] = {0, 0, 0, 0};
        glGetIntegerv(GL_FRAMEBUFFER_BINDING, &framebuffer);
        glGetIntegerv(GL_VIEWPORT, viewport);
        glGetIntegerv(GL_SCISSOR_BOX, scissorBox);
        const GLboolean scissorEnabled = glIsEnabled(GL_SCISSOR_TEST);
        unsigned char base[4] = {0, 0, 0, 0}, center[4] = {0, 0, 0, 0};
        // Backbuffer is 640x480. glReadPixels uses bottom-left origin, so map
        // the fixture's top-left skin coordinates (335,135) and (440,240).
        if (g_targetW >= 560 && g_targetH >= 360) {
            glReadPixels(335, g_targetH - 1 - 135, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, base);
            glReadPixels(440, g_targetH - 1 - 240, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, center);
        }
        float uTop = 0, uBottom = 0, uLeft = 0, uRight = 0;
        GraphUVCorners(g, uLeft, uRight, uTop, uBottom);
        fprintf(stderr, "[bga-probe] %s fbo=%d target=%d size=%dx%d viewport=%d,%d,%d,%d scissor=%d,%d,%d,%d enabled=%d uv=%g,%g,%g,%g trans=%d key=%d,%d,%d blend=%d alpha=%d base=%u,%u,%u,%u center=%u,%u,%u,%u\n",
                stage, framebuffer, g_targetHandle, g_targetW, g_targetH, viewport[0], viewport[1], viewport[2], viewport[3],
                scissorBox[0], scissorBox[1], scissorBox[2], scissorBox[3], int(scissorEnabled), uLeft, uRight, uTop, uBottom,
                int(useTrans && key.enabled), key.red, key.green, key.blue, effectiveBlend, blendParam,
                base[0], base[1], base[2], base[3], center[0], center[1], center[2], center[3]);
    };
    if (isFixtureOverlay) logFixturePixels("before-overlay");
    DrawVerts(g.tex, verts, 0, brightR, brightG, brightB, alpha, useTrans && key.enabled, g.hasAlpha, effectiveBlend, blendParam, false,
              drawMode, key.red, key.green, key.blue);
    if (isFixtureOverlay) {
        logFixturePixels("after-overlay");
        g_bgaProbeArmed = true;
    }
}

void DrawGraphModi(Graph& g, float x1, float y1, float x2, float y2, float x3, float y3, float x4, float y4,
                   int transFlag)
{
    RefreshMovieGraph(g);
    if (!g.tex) return;
    float vt, vb, uLeft, uRight;
    GraphUVCorners(g, uLeft, uRight, vt, vb);
    Vertex verts[4];
    verts[0] = {x1, y1, uLeft, vt};
    verts[1] = {x2, y2, uRight, vt};
    verts[2] = {x3, y3, uRight, vb};
    verts[3] = {x4, y4, uLeft, vb};
    bool useTrans = transFlag && g_transEnabled;
    float br = g_brightR / 255.0f, bg = g_brightG / 255.0f, bb = g_brightB / 255.0f;
    int effectiveBlend = g_drawBlendMode;
    if (effectiveBlend == DX_BLENDMODE_NOBLEND && (g.hasAlpha || transFlag)) effectiveBlend = DX_BLENDMODE_ALPHA;
    const WebImageTransKey key = g.transKey.enabled ? g.transKey : CaptureWebImageTransKey(g_transR, g_transG, g_transB, g_transEnabled != 0);
    DrawVerts(g.tex, verts, 0, br, bg, bb, g_drawBlendParam / 255.0f, useTrans && key.enabled, g.hasAlpha, effectiveBlend,
              g_drawBlendParam, false, g_drawMode, key.red, key.green, key.blue);
}

// ---------------------------------------------------------------------------
// Fonts
// ---------------------------------------------------------------------------
bool LoadTtf()
{
    if (g_ttfLoaded) return true;
    FILE* f = fopen("/platform/MPLUS1p-Regular.ttf", "rb");
    if (!f) {
        fprintf(stderr, "[dxlib_web] bundled font missing\n");
        return false;
    }
    fseek(f, 0, SEEK_END);
    long size = ftell(f);
    fseek(f, 0, SEEK_SET);
    g_ttfData.resize(size_t(size));
    size_t got = fread(g_ttfData.data(), 1, size_t(size), f);
    fclose(f);
    if (long(got) != size) return false;
    int offset = stbtt_GetFontOffsetForIndex(g_ttfData.data(), 0);
    if (offset < 0) return false;
    if (!stbtt_InitFont(&g_ttf, g_ttfData.data(), offset)) return false;
    g_ttfScaleUnit = 1.0f;
    g_ttfLoaded = true;
    return true;
}

void EnsureAtlas()
{
    if (g_atlasTex) return;
    glGenTextures(1, &g_atlasTex);
    glBindTexture(GL_TEXTURE_2D, g_atlasTex);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_ALPHA, ATLAS_W, ATLAS_H, 0, GL_ALPHA, GL_UNSIGNED_BYTE, nullptr);
    g_atlasX = 0;
    g_atlasY = 0;
    g_atlasRowH = 0;
    g_glyphs.clear();
}

void UpdateFontMetrics(FontRec& f)
{
    float scale = stbtt_ScaleForPixelHeight(&g_ttf, float(f.size > 0 ? f.size : 18));
    int asc = 0, desc = 0, gap = 0;
    stbtt_GetFontVMetrics(&g_ttf, &asc, &desc, &gap);
    f.ascent = asc * scale;
    f.descent = desc * scale;
    f.lineGap = gap * scale;
    f.valid = true;
}

const Glyph& GetGlyph(int fontHandle, uint32_t cp)
{
    EnsureAtlas();
    uint64_t key = (uint64_t(uint32_t(fontHandle)) << 32) | cp;
    auto it = g_glyphs.find(key);
    if (it != g_glyphs.end()) return it->second;

    FontRec font;
    auto fit = g_fonts.find(fontHandle);
    if (fit != g_fonts.end()) font = fit->second;
    else {
        font.size = 18;
        UpdateFontMetrics(font);
    }
    if (!font.valid) UpdateFontMetrics(font);
    float scale = stbtt_ScaleForPixelHeight(&g_ttf, float(font.size > 0 ? font.size : 18));

    Glyph gl;
    int adv = 0, lsb = 0;
    stbtt_GetCodepointHMetrics(&g_ttf, int(cp), &adv, &lsb);
    gl.advance = adv * scale;
    int x0 = 0, y0 = 0, x1 = 0, y1 = 0;
    stbtt_GetCodepointBitmapBox(&g_ttf, int(cp), scale, scale, &x0, &y0, &x1, &y1);
    int gw = x1 - x0, gh = y1 - y0;
    gl.xoff = float(x0);
    gl.yoff = float(y0);
    if (gw > 0 && gh > 0) {
        unsigned char* bitmap = stbtt_GetCodepointBitmap(&g_ttf, 0, scale, int(cp), &gw, &gh, nullptr, nullptr);
        if (!bitmap) return g_glyphs[key] = gl;
        std::vector<uint8_t> pixels;
        int pad = font.thick > 0 ? 1 : 0;
        int pw = gw + pad * 2, ph = gh + pad * 2;
        pixels.assign(size_t(pw) * ph, 0);
        auto srcAt = [&](int x, int y) -> uint8_t {
            if (x < 0 || y < 0 || x >= gw || y >= gh) return 0;
            return bitmap[y * gw + x];
        };
        for (int y = 0; y < ph; y++) {
            for (int x = 0; x < pw; x++) {
                uint8_t v = 0;
                if (pad) {
                    for (int dy = -1; dy <= 1; dy++)
                        for (int dx = -1; dx <= 1; dx++) v = std::max(v, srcAt(x - pad + dx, y - pad + dy));
                } else {
                    v = srcAt(x, y);
                }
                pixels[size_t(y) * pw + x] = v;
            }
        }
        stbtt_FreeBitmap(bitmap, nullptr);

        if (g_atlasX + pw + 1 > ATLAS_W) {
            g_atlasX = 0;
            g_atlasY += g_atlasRowH + 1;
            g_atlasRowH = 0;
        }
        if (g_atlasY + ph + 1 > ATLAS_H) {
            // Atlas full: reset it (glyphs will be re-rasterised on demand).
            g_atlasX = 0;
            g_atlasY = 0;
            g_atlasRowH = 0;
            g_glyphs.clear();
            it = g_glyphs.end();
        }
        glBindTexture(GL_TEXTURE_2D, g_atlasTex);
        glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
        glTexSubImage2D(GL_TEXTURE_2D, 0, g_atlasX, g_atlasY, pw, ph, GL_ALPHA, GL_UNSIGNED_BYTE, pixels.data());
        gl.ax = g_atlasX;
        gl.ay = g_atlasY;
        gl.w = pw;
        gl.h = ph;
        gl.xoff -= pad;
        gl.yoff -= pad;
        gl.valid = true;
        g_atlasX += pw + 1;
        g_atlasRowH = std::max(g_atlasRowH, ph);
    }
    g_glyphs[key] = gl;
    return g_glyphs[key];
}

std::vector<uint32_t> DecodeUtf8(const char* s, int len)
{
    std::vector<uint32_t> out;
    if (!s) return out;
    if (len < 0) len = int(strlen(s));
    const unsigned char* p = reinterpret_cast<const unsigned char*>(s);
    int i = 0;
    while (i < len) {
        unsigned char c = p[i];
        uint32_t cp = 0;
        int extra = 0;
        if (c < 0x80) {
            cp = c;
            extra = 0;
        } else if ((c & 0xE0) == 0xC0) {
            cp = c & 0x1F;
            extra = 1;
        } else if ((c & 0xF0) == 0xE0) {
            cp = c & 0x0F;
            extra = 2;
        } else if ((c & 0xF8) == 0xF0) {
            cp = c & 0x07;
            extra = 3;
        } else {
            cp = 0xFFFD;
            extra = 0;
            i++;
        }
        if (extra) {
            if (i + extra >= len) {
                i++;
                continue;
            }
            for (int k = 1; k <= extra; k++) cp = (cp << 6) | (p[i + k] & 0x3F);
            i += extra + 1;
        } else if (c < 0x80) {
            i++;
        }
        out.push_back(cp);
    }
    return out;
}

void DrawGlyphQuad(int fontHandle, const Glyph& gl, float x, float y, float sx, float sy, float r, float g, float b,
                   int blendMode, int blendParam)
{
    if (gl.w <= 0 || gl.h <= 0) return;
    if (!g_atlasTex) return;
    float u0 = float(gl.ax) / ATLAS_W, v0 = float(gl.ay) / ATLAS_H;
    float u1 = float(gl.ax + gl.w) / ATLAS_W, v1 = float(gl.ay + gl.h) / ATLAS_H;
    Vertex verts[4];
    verts[0] = {x, y, u0, v0};
    verts[1] = {x + gl.w * sx, y, u1, v0};
    verts[2] = {x + gl.w * sx, y + gl.h * sy, u1, v1};
    verts[3] = {x, y + gl.h * sy, u0, v1};
    DrawVerts(g_atlasTex, verts, 2, r, g, b, blendParam / 255.0f, false, false, blendMode, blendParam, false,
              DX_DRAWMODE_BILINEAR);
    (void)fontHandle;
}

// Convert a CP932 (Shift-JIS) string coming from the engine into UTF-8 for
// the TrueType renderer. ASCII passes through unchanged.
std::string Cp932ToUtf8(const char* s, int len)
{
    if (!s) return std::string();
    int n = len >= 0 ? len : int(strlen(s));
    if (n <= 0) return std::string();
    std::string input(s, size_t(n));
    // If the input is already valid UTF-8, keep it as-is.
    bool validUtf8 = true;
    size_t i = 0;
    while (i < input.size()) {
        unsigned char c = (unsigned char)input[i];
        size_t adv = 0;
        if (c < 0x80) adv = 1;
        else if ((c & 0xE0) == 0xC0 && i + 1 < input.size() && ((unsigned char)input[i + 1] & 0xC0) == 0x80) adv = 2;
        else if ((c & 0xF0) == 0xE0 && i + 2 < input.size() && ((unsigned char)input[i + 1] & 0xC0) == 0x80 && ((unsigned char)input[i + 2] & 0xC0) == 0x80) adv = 3;
        else if ((c & 0xF8) == 0xF0 && i + 3 < input.size() && ((unsigned char)input[i + 1] & 0xC0) == 0x80 && ((unsigned char)input[i + 2] & 0xC0) == 0x80 && ((unsigned char)input[i + 3] & 0xC0) == 0x80) adv = 4;
        else { validUtf8 = false; break; }
        i += adv;
    }
    if (validUtf8 && i == input.size() && input.find('\x80') == std::string::npos) {
        // Pure ASCII: no conversion needed.
    }
    if (validUtf8) {
        // Heuristic: if it decodes as UTF-8 and contains multibyte sequences,
        // assume it is already UTF-8.
        bool hasMulti = false;
        for (unsigned char c : input) if (c >= 0x80) { hasMulti = true; break; }
        if (hasMulti) return input;
    }

    char outBuf[65536];
    if (n * 4 + 1 > (int)sizeof(outBuf)) return input;
    iconv_t cd = iconv_open("UTF-8", "CP932");
    if (cd == reinterpret_cast<iconv_t>(-1)) return input;
    char* pin = const_cast<char*>(input.c_str());
    size_t inLeft = input.size();
    char* pout = outBuf;
    size_t outLeft = sizeof(outBuf) - 1;
    iconv(cd, &pin, &inLeft, &pout, &outLeft);
    iconv_close(cd);
    size_t written = size_t(pout - outBuf);
    outBuf[written] = '\0';
    if (written == 0) return input;
    return std::string(outBuf, written);
}

void DrawTextInternal(int fontHandle, const char* str, int len, float x, float y, float exX, float exY,
                      unsigned int color, int blendMode, int blendParam, float brightR, float brightG, float brightB)
{
    if (!EnsureGL()) return;
    if (!LoadTtf()) return;
    FontRec font;
    auto it = g_fonts.find(fontHandle);
    if (it != g_fonts.end()) font = it->second;
    else {
        font.size = 18;
        font.thick = 0;
    }
    if (!font.valid) UpdateFontMetrics(font);
    float r = ((color >> 16) & 0xFF) / 255.0f * brightR;
    float g = ((color >> 8) & 0xFF) / 255.0f * brightG;
    float b = (color & 0xFF) / 255.0f * brightB;
    std::string utf8 = Cp932ToUtf8(str, len);
    std::vector<uint32_t> cps = DecodeUtf8(utf8.c_str(), int(utf8.size()));
    float startX = x;
    float penX = x;
    float baseline = y + font.ascent * exY;
    float lineH = (font.ascent - font.descent + font.lineGap) * exY;
    if (lineH <= 0) lineH = float(font.size) * exY * 1.2f;
    // Batch all glyph quads of this string into a single draw call to reduce
    // per-glyph GL overhead (especially on Firefox).
    std::vector<Vertex> batch;
    batch.reserve(cps.size() * 6);
    float scale = stbtt_ScaleForPixelHeight(&g_ttf, float(font.size > 0 ? font.size : 18));
    for (size_t i = 0; i < cps.size(); i++) {
        uint32_t cp = cps[i];
        if (cp == '\n') {
            penX = startX;
            baseline += lineH;
            continue;
        }
        if (cp == '\r') continue;
        if (cp == '\t') {
            const Glyph& sp = GetGlyph(fontHandle, ' ');
            penX += sp.advance * 4.0f * exX;
            continue;
        }
        const Glyph& gl = GetGlyph(fontHandle, cp);
        if (gl.w > 0 && gl.h > 0 && g_atlasTex) {
            float gx = penX + gl.xoff * exX;
            float gy = baseline + gl.yoff * exY;
            float u0 = float(gl.ax) / ATLAS_W, v0 = float(gl.ay) / ATLAS_H;
            float u1 = float(gl.ax + gl.w) / ATLAS_W, v1 = float(gl.ay + gl.h) / ATLAS_H;
            Vertex q[6];
            q[0] = {gx, gy, u0, v0};
            q[1] = {gx + gl.w * exX, gy, u1, v0};
            q[2] = {gx + gl.w * exX, gy + gl.h * exY, u1, v1};
            q[3] = {gx, gy, u0, v0};
            q[4] = {gx + gl.w * exX, gy + gl.h * exY, u1, v1};
            q[5] = {gx, gy + gl.h * exY, u0, v1};
            for (int k = 0; k < 6; k++) batch.push_back(q[k]);
        }
        float kern = 0.0f;
        if (i + 1 < cps.size()) {
            kern = stbtt_GetCodepointKernAdvance(&g_ttf, int(cp), int(cps[i + 1])) * scale;
        }
        penX += (gl.advance + kern) * exX;
    }
    if (!batch.empty() && EnsureGL()) {
        // Set up GL state once for the whole batch.
        if (g_drawStateCache.needsProgram(g_prog)) {
            glUseProgram(g_prog);
            g_drawStateCache.programBound(g_prog);
        }
        if (g_drawStateCache.needsActiveTexture(GL_TEXTURE0)) {
            glActiveTexture(GL_TEXTURE0);
            g_drawStateCache.activeTextureSelected(GL_TEXTURE0);
        }
        glBindTexture(GL_TEXTURE_2D, g_atlasTex);
        if (g_atlasTex != 0) {
            glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
            glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
        }
        glUniform2f(g_locTargetSize, float(g_targetW), float(g_targetH));
        glUniform4f(g_locColor, r, g, b, blendParam / 255.0f);
        glUniform1f(g_locMode, 2.0f);
        glUniform1f(g_locUseTrans, 0.0f);
        glUniform1f(g_locInvert, 0.0f);
        bool inv = false;
        ApplyBlend(DX_BLENDMODE_ALPHA, blendParam, inv);
        ApplyScissor();
        if (batch.size() <= 2048 * 6) {
            glBindBuffer(GL_ARRAY_BUFFER, g_vbo);
            glBufferSubData(GL_ARRAY_BUFFER, 0, batch.size() * sizeof(Vertex), batch.data());
            glEnableVertexAttribArray(0);
            glEnableVertexAttribArray(1);
            glVertexAttribPointer(0, 2, GL_FLOAT, GL_FALSE, sizeof(Vertex), reinterpret_cast<void*>(0));
            glVertexAttribPointer(1, 2, GL_FLOAT, GL_FALSE, sizeof(Vertex), reinterpret_cast<void*>(8));
            glDrawArrays(GL_TRIANGLES, 0, (GLsizei)batch.size());
            glDisableVertexAttribArray(0);
            glDisableVertexAttribArray(1);
        }
    }
}

float MeasureTextWidth(int fontHandle, const char* str, int len)
{
    if (!LoadTtf()) return 0;
    FontRec font;
    auto it = g_fonts.find(fontHandle);
    if (it != g_fonts.end()) font = it->second;
    else font.size = 18;
    float scale = stbtt_ScaleForPixelHeight(&g_ttf, float(font.size > 0 ? font.size : 18));
    std::string utf8 = Cp932ToUtf8(str, len);
    std::vector<uint32_t> cps = DecodeUtf8(utf8.c_str(), int(utf8.size()));
    float maxW = 0, pen = 0;
    for (size_t i = 0; i < cps.size(); i++) {
        uint32_t cp = cps[i];
        if (cp == '\n') {
            maxW = std::max(maxW, pen);
            pen = 0;
            continue;
        }
        int adv = 0, lsb = 0;
        stbtt_GetCodepointHMetrics(&g_ttf, int(cp), &adv, &lsb);
        float k = 0;
        if (i + 1 < cps.size())
            k = stbtt_GetCodepointKernAdvance(&g_ttf, int(cp), int(cps[i + 1]));
        pen += (adv + k) * scale;
    }
    return std::max(maxW, pen);
}

// ---------------------------------------------------------------------------
// Text input queues
// ---------------------------------------------------------------------------
int Utf8CharCount(const std::string& s)
{
    int n = 0;
    for (unsigned char c : s) {
        if ((c & 0xC0) != 0x80) n++;
    }
    return n;
}

size_t PrevUtf8Boundary(const std::string& s, size_t pos)
{
    if (pos == 0) return 0;
    pos--;
    while (pos > 0 && (static_cast<unsigned char>(s[pos]) & 0xC0) == 0x80) pos--;
    return pos;
}

size_t NextUtf8Boundary(const std::string& s, size_t pos)
{
    if (pos >= s.size()) return s.size();
    pos++;
    while (pos < s.size() && (static_cast<unsigned char>(s[pos]) & 0xC0) == 0x80) pos++;
    return pos;
}

void ApplyTextEvent(KeyInputState& st, bool isChar, const std::string& text, int keyCode)
{
    if (!isChar) {
        switch (keyCode) {
        case 8: // BackSpace
            if (st.cursor > 0) {
                size_t p = PrevUtf8Boundary(st.text, size_t(st.cursor));
                st.text.erase(p, size_t(st.cursor) - p);
                st.cursor = int(p);
            }
            return;
        case 46: // Delete
            if (size_t(st.cursor) < st.text.size()) {
                size_t p = NextUtf8Boundary(st.text, size_t(st.cursor));
                st.text.erase(size_t(st.cursor), p - size_t(st.cursor));
            }
            return;
        case 37: // Left
            st.cursor = int(PrevUtf8Boundary(st.text, size_t(st.cursor)));
            return;
        case 39: // Right
            st.cursor = int(NextUtf8Boundary(st.text, size_t(st.cursor)));
            return;
        case 13: // Enter
            st.status = 1;
            st.active = false;
            return;
        case 27: // Escape
            if (st.cancelValid) {
                st.status = 2;
                st.active = false;
            }
            return;
        default:
            return;
        }
    }
    if (text.empty()) return;
    if (st.enableNewLine) {
        // allow newline characters as-is
    }
    for (uint32_t cp : DecodeUtf8(text.c_str(), int(text.size()))) {
        if (cp == '\n' || cp == '\r') continue;
        if (st.numCharOnly || st.doubleCharOnly) {
            if (cp < '0' || cp > '9') continue;
        }
        if (st.singleCharOnly && !st.text.empty()) continue;
        if (st.maxLen > 0 && Utf8CharCount(st.text) >= st.maxLen) continue;
        std::string one;
        if (cp < 0x80) {
            one.push_back(char(cp));
        } else if (cp < 0x800) {
            one.push_back(char(0xC0 | (cp >> 6)));
            one.push_back(char(0x80 | (cp & 0x3F)));
        } else if (cp < 0x10000) {
            one.push_back(char(0xE0 | (cp >> 12)));
            one.push_back(char(0x80 | ((cp >> 6) & 0x3F)));
            one.push_back(char(0x80 | (cp & 0x3F)));
        } else {
            one.push_back(char(0xF0 | (cp >> 18)));
            one.push_back(char(0x80 | ((cp >> 12) & 0x3F)));
            one.push_back(char(0x80 | ((cp >> 6) & 0x3F)));
            one.push_back(char(0x80 | (cp & 0x3F)));
        }
        st.text.insert(size_t(st.cursor), one);
        st.cursor += int(one.size());
    }
}

void ProcessTextEvents()
{
    unsigned char buf[4096];
    int n = js_poll_text_events(buf, sizeof(buf));
    int pos = 0;
    while (pos + 4 <= n) {
        int type = buf[pos];
        int len = int(buf[pos + 1]) | (int(buf[pos + 2]) << 8);
        pos += 4;
        if (pos + len > n) break;
        if (g_activeKeyInput) {
            auto it = g_keyInputs.find(g_activeKeyInput);
            if (it != g_keyInputs.end() && it->second.active) {
                if (type == 0) {
                    ApplyTextEvent(it->second, true, std::string(reinterpret_cast<char*>(buf + pos), size_t(len)), 0);
                } else if (len >= 1) {
                    ApplyTextEvent(it->second, false, std::string(), int(buf[pos]));
                }
            }
        }
        pos += len;
    }
}

// ---------------------------------------------------------------------------
// Present
// ---------------------------------------------------------------------------
void DrawOverlayOnDefault()
{
    if (g_printfText.empty() || !LoadTtf()) return;
    FontRec font;
    font.size = 16;
    font.thick = 0;
    UpdateFontMetrics(font);
    float vx = 0, vy = 0, vw = 600, vh = 450;
    // view rect is stored in JS; recompute with same math as present
    int cw = 0, ch = 0;
    js_get_canvas_size(&cw, &ch);
    if (cw <= 0) cw = 640;
    if (ch <= 0) ch = 480;
    if (g_back.texW > 0 && g_back.texH > 0) {
        float scale = std::min(float(cw) / g_back.texW, float(ch) / g_back.texH);
        vw = g_back.texW * scale;
        vh = g_back.texH * scale;
        vx = (cw - vw) * 0.5f;
        vy = (ch - vh) * 0.5f;
    } else {
        vw = float(cw);
        vh = float(ch);
    }
    float scale = vh / 480.0f;
    if (scale <= 0) scale = 1.0f;
    float penY = vy + 6 * scale;
    float lineH = float(font.size) * 1.25f * scale;
    size_t start = 0;
    while (start <= g_printfText.size()) {
        size_t nl = g_printfText.find('\n', start);
        std::string line = nl == std::string::npos ? g_printfText.substr(start) : g_printfText.substr(start, nl - start);
        if (!line.empty()) {
            float x = vx + 6 * scale;
            float baseline = penY + font.ascent * scale;
            std::string utf8Line = Cp932ToUtf8(line.c_str(), int(line.size()));
            for (uint32_t cp : DecodeUtf8(utf8Line.c_str(), int(utf8Line.size()))) {
                const Glyph& gl = GetGlyph(-777, cp);
                DrawGlyphQuad(-777, gl, x + gl.xoff * scale, baseline + gl.yoff * scale, scale, scale, 1.0f, 1.0f, 1.0f,
                              DX_BLENDMODE_ALPHA, 255);
                x += gl.advance * scale;
            }
        }
        if (nl == std::string::npos) break;
        start = nl + 1;
        penY += lineH;
    }
}

} // namespace

extern "C" EMSCRIPTEN_KEEPALIVE void web_present_cached_frame();

static void PresentTextureToDefault(GLuint texture, int texW, int texH)
{
    if (!g_ctxReady || !texture || texW <= 0 || texH <= 0) return;
    int cw = 640, ch = 480;
    js_get_canvas_size(&cw, &ch);
    if (cw <= 0 || ch <= 0) return;
    const int savedHandle = (g_targetHandle == -2) ? -1 : g_targetHandle;
    g_targetIsDefault = true;
    g_targetW = cw;
    g_targetH = ch;
    g_targetFbo = 0;
    g_targetTex = 0;
    g_targetHandle = -2;
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glViewport(0, 0, cw, ch);
    glDisable(GL_SCISSOR_TEST);
    glDisable(GL_BLEND);
    glClearColor(0, 0, 0, 1);
    glClear(GL_COLOR_BUFFER_BIT);

    float scale = std::min(float(cw) / texW, float(ch) / texH);
    float vw = texW * scale, vh = texH * scale;
    float vx = (cw - vw) * 0.5f, vy = (ch - vh) * 0.5f;
    js_set_view_rect(vx, vy, vw, vh);
    Vertex verts[4];
    verts[0] = {vx, vy, 0.0f, 1.0f};
    verts[1] = {vx + vw, vy, 1.0f, 1.0f};
    verts[2] = {vx + vw, vy + vh, 1.0f, 0.0f};
    verts[3] = {vx, vy + vh, 0.0f, 0.0f};
    DrawVerts(texture, verts, 0, 1.0f, 1.0f, 1.0f, 1.0f, false, true, DX_BLENDMODE_NOBLEND, 255, false,
              DX_DRAWMODE_NEAREST);
    DrawOverlayOnDefault();
    BindTarget(savedHandle);
}

extern "C" EMSCRIPTEN_KEEPALIVE void web_present_frame()
{
    if (!g_ctxReady || !g_back.tex || g_back.texW <= 0 || g_back.texH <= 0) return;
    if (g_bgaProbeArmed) {
        GLint previousFramebuffer = 0;
        glGetIntegerv(GL_FRAMEBUFFER_BINDING, &previousFramebuffer);
        glBindFramebuffer(GL_FRAMEBUFFER, g_back.fbo);
        unsigned char base[4] = {0, 0, 0, 0}, center[4] = {0, 0, 0, 0};
        glReadPixels(335, g_back.texH - 1 - 135, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, base);
        glReadPixels(440, g_back.texH - 1 - 240, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, center);
        glBindFramebuffer(GL_FRAMEBUFFER, previousFramebuffer);
        fprintf(stderr, "[bga-probe] before-present fbo=%u target=-1 size=%dx%d base=%u,%u,%u,%u center=%u,%u,%u,%u\n",
                g_back.fbo, g_back.texW, g_back.texH, base[0], base[1], base[2], base[3], center[0], center[1], center[2], center[3]);
        g_bgaProbeArmed = false;
    }
    // The normal frame path should not perform a texture copy plus GL error
    // query every refresh. Capture only when a cooperative preview starts.
    PresentTextureToDefault(g_back.tex, g_back.texW, g_back.texH);
}

extern "C" EMSCRIPTEN_KEEPALIVE void web_capture_frame()
{
    if (!g_ctxReady || !g_back.tex || g_back.texW <= 0 || g_back.texH <= 0) return;
    const bool captured = g_presentedFrame.capture(
        g_back.texW, g_back.texH,
        [](int width, int height) {
            GLint previousTexture = 0;
            glGetIntegerv(GL_TEXTURE_BINDING_2D, &previousTexture);
            if (g_lastPresentedTex) glDeleteTextures(1, &g_lastPresentedTex);
            glGenTextures(1, &g_lastPresentedTex);
            if (!g_lastPresentedTex) {
                glBindTexture(GL_TEXTURE_2D, previousTexture);
                return false;
            }
            glBindTexture(GL_TEXTURE_2D, g_lastPresentedTex);
            glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
            glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
            glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
            glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
            glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, width, height, 0, GL_RGBA, GL_UNSIGNED_BYTE, nullptr);
            const bool allocated = glGetError() == GL_NO_ERROR;
            glBindTexture(GL_TEXTURE_2D, previousTexture);
            return allocated;
        },
        [](int width, int height) {
            GLint previousFramebuffer = 0;
            glGetIntegerv(GL_FRAMEBUFFER_BINDING, &previousFramebuffer);
            glBindFramebuffer(GL_FRAMEBUFFER, g_back.fbo);
            // DrawVerts binds its source texture before sampling it. Keeping
            // the copied texture bound here is therefore safe and avoids a
            // synchronous GL state query plus restore on every ScreenFlip.
            glBindTexture(GL_TEXTURE_2D, g_lastPresentedTex);
            glCopyTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, 0, 0, width, height);
            const bool copied = glGetError() == GL_NO_ERROR;
            // Preserve the active render target even when capture fails.
            glBindFramebuffer(GL_FRAMEBUFFER, previousFramebuffer);
            return copied;
        });
    if (captured) web_present_cached_frame();
}

extern "C" EMSCRIPTEN_KEEPALIVE void web_present_cached_frame()
{
    // Preview yields must not clear the canvas or draw from the mutable
    // backbuffer until ScreenFlip has captured a complete frame.
    if (!g_ctxReady) return;
    g_presentedFrame.presentCached([&](int frameWidth, int frameHeight) {
        if (g_lastPresentedTex) PresentTextureToDefault(g_lastPresentedTex, frameWidth, frameHeight);
    });
}

// ---------------------------------------------------------------------------
// DxLib API implementation
// ---------------------------------------------------------------------------
int DxLib_Init()
{
    if (!EnsureGL()) {
        fprintf(stderr, "[dxlib_web] WebGL init failed\n");
        return -1;
    }
    srand(1);
    CreateBackbuffer(640, 480);
    g_targetHandle = -1;
    BindTarget(-1);
    LoadTtf();
    return 0;
}

int DxLib_End()
{
    return 0;
}

int ProcessMessage()
{
    g_dbgPm++;
    // Poll host input into cached state.
    js_poll_host_input(g_keys, &g_mouseX, &g_mouseY, &g_mouseButtons, &g_wheel, &g_active, g_padRaw);
    ProcessTextEvents();
    if (web_engine_coop_step) web_engine_coop_step();
    return 0;
}

int ScreenFlip()
{
    web_await_next_frame(1);
    return 0;
}

int ClsDrawScreen()
{
    if (!EnsureGL()) return -1;
    glDisable(GL_SCISSOR_TEST);
    if (g_targetHandle >= 0)
        glClearColor(0, 0, 0, 0);
    else
        glClearColor(0, 0, 0, 1);
    glClear(GL_COLOR_BUFFER_BIT);
    return 0;
}

int SetGraphMode(int SizeX, int SizeY, int ColorBitDepth, int RefreshRate)
{
    (void)ColorBitDepth;
    (void)RefreshRate;
    if (!EnsureGL()) return -1;
    CreateBackbuffer(SizeX, SizeY);
    BindTarget(-1);
    g_windowSizeX = SizeX;
    g_windowSizeY = SizeY;
    g_areaSet = false;
    return 0;
}

int ChangeWindowMode(int Flag)
{
    g_screenMode = Flag;
    return 0;
}
int GetWindowModeFlag() { return g_screenMode; }
int SetWindowSizeChangeEnableFlag(int Flag, int FitScreen)
{
    (void)Flag;
    (void)FitScreen;
    return 0;
}
int SetWindowSizeExtendRate(double ExRateX, double ExRateY)
{
    if (ExRateY < 0) ExRateY = ExRateX;
    g_windowSizeX = int(g_graphModeW * ExRateX + 0.5);
    g_windowSizeY = int(g_graphModeH * ExRateY + 0.5);
    return 0;
}
int SetWindowPosition(int x, int y)
{
    g_windowPosX = x;
    g_windowPosY = y;
    return 0;
}
int GetWindowPosition(int* x, int* y)
{
    if (x) *x = g_windowPosX;
    if (y) *y = g_windowPosY;
    return 0;
}
int GetWindowSize(int* x, int* y)
{
    if (x) *x = g_windowSizeX;
    if (y) *y = g_windowSizeY;
    return 0;
}
int SetMainWindowText(const char* Text)
{
    js_set_window_title(Text ? Text : "OpenLR2");
    return 0;
}
int SetAlwaysRunFlag(int Flag)
{
    (void)Flag;
    return 0;
}
int SetOutApplicationLogValidFlag(int Flag)
{
    (void)Flag;
    return 0;
}
int SetSysCommandOffFlag(int Flag, int Reserved)
{
    (void)Flag;
    (void)Reserved;
    return 0;
}
int SetLogFontSize(int Size)
{
    (void)Size;
    return 0;
}
int ChangeFont(const char* FontName, int Size)
{
    (void)FontName;
    (void)Size;
    return 0;
}
int SetNotSoundFlag(int Flag)
{
    (void)Flag;
    return 0;
}
int SetMultiThreadFlag(int Flag)
{
    (void)Flag;
    return 0;
}
int SetUseTSFFlag(int Flag)
{
    (void)Flag;
    return 0;
}
int SetUseFPUPreserveFlag(int Flag)
{
    (void)Flag;
    return 0;
}
int SetUseDirectInputFlag(int Flag)
{
    (void)Flag;
    return 0;
}
int SetUse3DFlag(int Flag)
{
    (void)Flag;
    return 0;
}
int SetUseTimeStampFlag(int Flag)
{
    (void)Flag;
    return 0;
}
int SetUseASyncLoadFlag(int Flag)
{
    g_asyncLoadFlag = Flag;
    return 0;
}
int SetUseCharCodeFormat(int Format)
{
    (void)Format;
    return 0;
}
int SetFontCharCodeFormat(int Format)
{
    (void)Format;
    return 0;
}
int SetUseDirect3DVersion(int Version)
{
    (void)Version;
    return 0;
}
int GetUseDirect3DVersion() { return DX_DIRECT3D_NONE; }
int SetFullScreenResolutionMode(int Mode)
{
    (void)Mode;
    return 0;
}
int GetUseFullScreenResolutionMode() { return 0; }
int SetFullScreenScalingMode(int Mode, int FitScaling)
{
    (void)Mode;
    (void)FitScaling;
    return 0;
}
int SetUseDisplayIndex(int Index)
{
    (void)Index;
    return 0;
}
int SetUseDirectDrawDeviceIndex(int Index)
{
    (void)Index;
    return 0;
}
int GetDirectDrawDeviceNum() { return 1; }
int GetDisplayNum() { return 1; }
int GetDisplayInfo(int DisplayIndex, int* DesktopRectX, int* DesktopRectY, int* DesktopSizeX, int* DesktopSizeY,
                   int* IsPrimary, int* DesktopRefreshRate)
{
    (void)DisplayIndex;
    int w = 640, h = 480;
    js_get_canvas_size(&w, &h);
    if (DesktopRectX) *DesktopRectX = 0;
    if (DesktopRectY) *DesktopRectY = 0;
    if (DesktopSizeX) *DesktopSizeX = w;
    if (DesktopSizeY) *DesktopSizeY = h;
    if (IsPrimary) *IsPrimary = 1;
    if (DesktopRefreshRate) *DesktopRefreshRate = js_display_hz();
    return 0;
}
int SetUseJoypadDeviceChangeResyncFlag(int Flag)
{
    (void)Flag;
    return 0;
}
int SetJoypadDefaultDeadZoneAll(float DeadZone)
{
    (void)DeadZone;
    return 0;
}
int SetMouseDispFlag(int Flag)
{
    g_mouseVisible = Flag;
    js_set_cursor_visible(Flag);
    return 0;
}
int SetASyncLoadFinishDeleteFlag(int Handle)
{
    // LoadGraph is synchronous on the web; equivalent to deleting the handle.
    if (Handle >= 0) DeleteGraph(Handle);
    return 0;
}
int WaitTimer(int WaitTime)
{
    if (WaitTime > 0) emscripten_sleep(WaitTime);
    return 0;
}
int GetRefreshRate() { return js_display_hz(); }
int GetWaitVSyncFlag() { return g_vsync; }
int SetWaitVSyncFlag(int Flag)
{
    g_vsync = Flag;
    return 0;
}
int SetClipboardText(const char* Text)
{
    js_clipboard_write(Text ? Text : "");
    return 0;
}

namespace DxLib {
int GetRefreshRate() { return ::GetRefreshRate(); }
int GetWaitVSyncFlag() { return ::GetWaitVSyncFlag(); }
} // namespace DxLib

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------
int GetHitKeyStateAll(char* KeyStateArray)
{
    if (!KeyStateArray) return -1;
    for (int i = 0; i < 256; i++) KeyStateArray[i] = g_keys[i] ? 1 : 0;
    return 0;
}

int GetMousePoint(int* XBuf, int* YBuf)
{
    if (XBuf) *XBuf = g_mouseX;
    if (YBuf) *YBuf = g_mouseY;
    return 0;
}

int GetMouseInput() { return g_mouseButtons; }

int GetMouseWheelRotVol(int CounterReset)
{
    int v = g_wheel;
    if (CounterReset) g_wheel = 0;
    return v;
}

int GetJoypadDirectInputState(int InputType, DINPUT_JOYSTATE* DInputState)
{
    if (!DInputState) return -1;
    int idx = InputType - 1;
    if (idx < 0 || idx >= 4) return -1;
    const int* base = g_padRaw + idx * 48;
    if (!base[0]) return -1;
    memset(DInputState, 0, sizeof(*DInputState));
    float ax[4];
    for (int i = 0; i < 4; i++) {
        int bits;
        memcpy(&bits, &base[1 + i], 4);
        float f;
        memcpy(&f, &bits, 4);
        ax[i] = f;
    }
    auto clampAxis = [](float v) { return int(std::clamp(v, -1.0f, 1.0f) * 1000.0f); };
    DInputState->X = clampAxis(ax[0]);
    DInputState->Y = clampAxis(ax[1]);
    DInputState->Z = 0;
    DInputState->Rx = clampAxis(ax[2]);
    DInputState->Ry = clampAxis(ax[3]);
    DInputState->Rz = 0;
    for (int i = 0; i < 32; i++) DInputState->Buttons[i] = base[5 + i] ? 0x80 : 0;
    int pov = base[37];
    DInputState->POV[0] = pov < 0 ? 0xFFFFFFFFu : static_cast<unsigned>(pov);
    DInputState->POV[1] = 0xFFFFFFFFu;
    DInputState->POV[2] = 0xFFFFFFFFu;
    DInputState->POV[3] = 0xFFFFFFFFu;
    return 0;
}

int GetWindowActiveFlag() { return g_active ? 1 : 0; }

int GetKeyInputModeStr(char* Buffer)
{
    if (Buffer) Buffer[0] = '\0';
    return 0;
}

int GetIMEInputModeStr(char* Buffer)
{
    if (Buffer) Buffer[0] = '\0';
    return 0;
}

int InitKeyInput()
{
    g_keyInputs.clear();
    g_activeKeyInput = 0;
    return 0;
}

int MakeKeyInput(std::size_t MaxStrLength, int CancelValidFlag, int SingleCharOnlyFlag, int NumCharOnlyFlag,
                 int DoubleCharOnlyFlag, int EnableNewLineFlag)
{
    int h = g_nextKeyInput++;
    KeyInputState st;
    st.maxLen = int(MaxStrLength);
    st.cancelValid = CancelValidFlag != 0;
    st.singleCharOnly = SingleCharOnlyFlag != 0;
    st.numCharOnly = NumCharOnlyFlag != 0;
    st.doubleCharOnly = DoubleCharOnlyFlag != 0;
    st.enableNewLine = EnableNewLineFlag != 0;
    st.fontHandle = g_keyInputFont;
    g_keyInputs[h] = st;
    return h;
}

int DeleteKeyInput(int InputHandle)
{
    g_keyInputs.erase(InputHandle);
    if (g_activeKeyInput == InputHandle) g_activeKeyInput = 0;
    return 0;
}

int SetActiveKeyInput(int InputHandle)
{
    for (auto& [h, st] : g_keyInputs) st.active = false;
    auto it = g_keyInputs.find(InputHandle);
    if (it == g_keyInputs.end()) return -1;
    it->second.active = true;
    it->second.status = 0;
    it->second.text.clear();
    it->second.cursor = 0;
    g_activeKeyInput = InputHandle;
    return 0;
}

int SetKeyInputString(const char* String, int InputHandle)
{
    auto it = g_keyInputs.find(InputHandle);
    if (it == g_keyInputs.end()) return -1;
    it->second.text = String ? String : "";
    it->second.cursor = int(it->second.text.size());
    return 0;
}

int GetKeyInputString(char* StrBuffer, int InputHandle)
{
    if (!StrBuffer) return -1;
    auto it = g_keyInputs.find(InputHandle);
    if (it == g_keyInputs.end()) {
        StrBuffer[0] = '\0';
        return -1;
    }
    strcpy(StrBuffer, it->second.text.c_str());
    return 0;
}

int GetKeyInputCursorPosition(int InputHandle)
{
    auto it = g_keyInputs.find(InputHandle);
    if (it == g_keyInputs.end()) return 0;
    int n = 0;
    for (int i = 0; i < it->second.cursor && i < int(it->second.text.size()); i++) {
        if ((static_cast<unsigned char>(it->second.text[size_t(i)]) & 0xC0) != 0x80) n++;
    }
    return n;
}

int CheckKeyInput(int InputHandle)
{
    auto it = g_keyInputs.find(InputHandle);
    if (it == g_keyInputs.end()) return 0;
    return it->second.status;
}

int SetKeyInputStringFont(int FontHandle)
{
    g_keyInputFont = FontHandle;
    return 0;
}

int DrawKeyInputString(int x, int y, int InputHandle, int DrawCandidateList)
{
    (void)DrawCandidateList;
    auto it = g_keyInputs.find(InputHandle);
    if (it == g_keyInputs.end()) return -1;
    int fh = it->second.fontHandle >= 0 ? it->second.fontHandle : g_keyInputFont;
    FontRec font;
    auto fIt = g_fonts.find(fh);
    if (fIt != g_fonts.end()) font = fIt->second;
    else {
        font.size = 18;
        UpdateFontMetrics(font);
    }
    unsigned int color = 0xFFFFFFFF;
    DrawTextInternal(fh, it->second.text.c_str(), int(it->second.text.size()), float(x), float(y), 1.0f, 1.0f, color,
                     g_drawBlendMode, g_drawBlendParam, g_brightR / 255.0f, g_brightG / 255.0f, g_brightB / 255.0f);
    // Draw cursor underscore under the cursor position.
    std::string before = it->second.text.substr(0, size_t(it->second.cursor));
    float w = MeasureTextWidth(fh, before.c_str(), int(before.size()));
    float baseline = float(y) + font.ascent;
    int blend = g_drawBlendMode;
    float br = g_brightR / 255.0f, bg = g_brightG / 255.0f, bb = g_brightB / 255.0f;
    Vertex verts[4];
    float cx = float(x) + w, cy = baseline + font.descent + 1.0f;
    verts[0] = {cx, cy, 0, 0};
    verts[1] = {cx + float(font.size) * 0.5f, cy, 0, 0};
    verts[2] = {cx + float(font.size) * 0.5f, cy + 2.0f, 0, 0};
    verts[3] = {cx, cy + 2.0f, 0, 0};
    DrawVerts(g_whiteTex, verts, 1, br, bg, bb, g_drawBlendParam / 255.0f, false, false, blend, g_drawBlendParam,
              false, DX_DRAWMODE_NEAREST);
    return 0;
}

const IMEINPUTDATA* GetIMEInputData()
{
    g_imeString.clear();
    const KeyInputState* st = nullptr;
    auto it = g_keyInputs.find(g_activeKeyInput);
    if (it != g_keyInputs.end()) st = &it->second;
    if (st) g_imeString = st->text;
    g_imeData.InputString = g_imeString.c_str();
    g_imeData.CursorPosition = st ? GetKeyInputCursorPosition(g_activeKeyInput) : 0;
    g_imeData.ClauseData = nullptr;
    g_imeData.ClauseNum = 0;
    g_imeData.SelectClause = -1;
    g_imeData.CandidateNum = 0;
    g_imeData.CandidateList = nullptr;
    g_imeData.SelectCandidate = -1;
    g_imeData.ConvertFlag = 0;
    return &g_imeData;
}

// ---------------------------------------------------------------------------
// Random / time
// ---------------------------------------------------------------------------
int GetRand(int Max)
{
    if (Max <= 0) return 0;
    double r = double(rand()) / double(RAND_MAX + 1.0);
    int v = int(r * (double(Max) + 1.0));
    if (v > Max) v = Max;
    return v;
}
int SRand(unsigned int Seed)
{
    srand(Seed);
    return 0;
}
int GetDateTime(DATEDATA* DateBuf)
{
    if (!DateBuf) return -1;
    int t[6] = {0, 0, 0, 0, 0, 0};
    js_get_datetime(t);
    DateBuf->Year = t[0];
    DateBuf->Mon = t[1];
    DateBuf->Day = t[2];
    DateBuf->Hour = t[3];
    DateBuf->Min = t[4];
    DateBuf->Sec = t[5];
    return 0;
}

int PlayMovieToGraph(int GraphHandle, int PlayType, int SysPlay)
{
    (void)SysPlay;
    auto it = g_graphs.find(GraphHandle);
    if (it == g_graphs.end() || !it->second.movieToken || !openlr2_web::MovieState::validPlayMode(PlayType)) return -1;
    return js_movie_play(it->second.movieToken, PlayType) ? 0 : -1;
}
int PauseMovieToGraph(int GraphHandle, int SysPause)
{
    (void)SysPause;
    auto it = g_graphs.find(GraphHandle);
    if (it == g_graphs.end() || !it->second.movieToken) return -1;
    return js_movie_pause(it->second.movieToken) ? 0 : -1;
}
int SeekMovieToGraph(int GraphHandle, int Time)
{
    auto it = g_graphs.find(GraphHandle);
    if (it == g_graphs.end() || !it->second.movieToken) return -1;
    return js_movie_seek(it->second.movieToken, openlr2_web::MovieState::boundedSeekMillis(Time)) ? 0 : -1;
}
int SetPlaySpeedRateMovieToGraph(int GraphHandle, double SpeedRate)
{
    auto it = g_graphs.find(GraphHandle);
    if (it == g_graphs.end() || !it->second.movieToken) return -1;
    const double rate = openlr2_web::MovieState::boundedRate(SpeedRate);
    return rate > 0.0 && js_movie_rate(it->second.movieToken, rate) ? 0 : -1;
}
int SetMovieVolumeToGraph(int Volume, int GraphHandle)
{
    auto it = g_graphs.find(GraphHandle);
    if (it == g_graphs.end() || !it->second.movieToken) return -1;
    return js_movie_volume(it->second.movieToken, Volume) ? 0 : -1;
}

int VectorRotationZ(VECTOR* Out, const VECTOR* In, double Angle)
{
    if (!Out || !In) return -1;
    double c = cos(Angle), s = sin(Angle);
    VECTOR v = *In;
    Out->x = float(v.x * c - v.y * s);
    Out->y = float(v.x * s + v.y * c);
    Out->z = v.z;
    return 0;
}

// ---------------------------------------------------------------------------
// Graphics handles
// ---------------------------------------------------------------------------
static const char* MovieMimeForPath(const char* fileName)
{
    if (!fileName) return nullptr;
    std::string path(fileName);
    std::transform(path.begin(), path.end(), path.begin(), [](unsigned char c) { return char(std::tolower(c)); });
    const size_t dot = path.find_last_of('.');
    if (dot == std::string::npos) return nullptr;
    const std::string ext = path.substr(dot);
    if (!IsWebMoviePath(path)) return nullptr;
    if (ext == ".mp4" || ext == ".m4v") return "video/mp4";
    if (ext == ".webm") return "video/webm";
    if (ext == ".ogv" || ext == ".ogg") return "video/ogg";
    if (ext == ".mov") return "video/quicktime";
    if (ext == ".mpg" || ext == ".mpeg" || ext == ".mpe") return "video/mpeg";
    if (ext == ".avi") return "video/x-msvideo";
    if (ext == ".mkv") return "video/x-matroska";
    if (ext == ".asf" || ext == ".wmv") return "video/x-ms-asf";
    return nullptr;
}

int LoadGraph(const char* FileName, int NotUse3DFlag)
{
    (void)NotUse3DFlag;
    if (!FileName || !EnsureGL()) return -1;
    std::vector<uint8_t> bytes;
    if (!web::ReadFile(FileName, bytes)) return -1;
    if (const char* mime = MovieMimeForPath(FileName)) {
        if (bytes.empty() || bytes.size() > 64u * 1024u * 1024u) {
            fprintf(stderr, "[dxlib_web] local BGA movie rejected by empty/64 MiB asset limit: %s\n", FileName);
            return -1;
        }
        const int token = js_movie_create(bytes.data(), int(bytes.size()), mime);
        if (!token) {
            fprintf(stderr, "[dxlib_web] browser has no usable local movie decoder for %s (%s)\n", FileName, mime);
            return -1;
        }
        Graph movie;
        GLuint tex = 0;
        glGenTextures(1, &tex);
        glBindTexture(GL_TEXTURE_2D, tex);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
        movie.tex = tex; movie.ownTex = true; movie.movieToken = token;
        movie.transKey = CaptureWebImageTransKey(g_transR, g_transG, g_transB, g_transEnabled != 0);
        movie.texW = movie.vw = 1; movie.texH = movie.vh = 1;
        const int handle = g_nextGraphHandle++;
        g_graphs[handle] = movie;
        if (g_targetIsDefault) glBindFramebuffer(GL_FRAMEBUFFER, 0);
        else glBindFramebuffer(GL_FRAMEBUFFER, g_targetFbo);
        return handle;
    }
    int srcW = 0, srcH = 0, comp = 0;
    if (!stbi_info_from_memory(bytes.data(), int(bytes.size()), &srcW, &srcH, &comp)) return -1;
    int w = 0, h = 0, ch = 0;
    unsigned char* pixels = stbi_load_from_memory(bytes.data(), int(bytes.size()), &w, &h, &ch, 4);
    if (!pixels) return -1;
    Graph g;
    GLuint tex = 0;
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D, tex);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, w, h, 0, GL_RGBA, GL_UNSIGNED_BYTE, pixels);
    glGetError();
    g.tex = tex;
    g.ownTex = true;
    g.texW = g.vw = w;
    g.texH = g.vh = h;
    g.flipV = false;
    g.hasAlpha = (comp == 4 || comp == 2);
    g.transKey = CaptureWebImageTransKey(g_transR, g_transG, g_transB, g_transEnabled != 0);
    int handle = g_nextGraphHandle++;
    if (w == 256 && h == 256 && FileName && strstr(FileName, "LR2files/BMS/Smoke/") != nullptr) {
        const unsigned char* center = pixels + (size_t(128) * w + 128) * 4;
        fprintf(stderr, "[bga-fixture] dxlib load handle=%d tex=%u size=%dx%d comp=%d pixel128=%u,%u,%u,%u key=%d,%d,%d enabled=%d\n",
                handle, tex, w, h, comp, center[0], center[1], center[2], center[3], g.transKey.red,
                g.transKey.green, g.transKey.blue, int(g.transKey.enabled));
    }
    stbi_image_free(pixels);
    g_graphs[handle] = g;
    // Restore target binding (texture upload doesn't change FBO binding, but keep it safe).
    if (g_targetIsDefault) glBindFramebuffer(GL_FRAMEBUFFER, 0);
    else glBindFramebuffer(GL_FRAMEBUFFER, g_targetFbo);
    return handle;
}

int LoadSoftImageWithStrLen(const char* FileName, std::size_t FileNameLength)
{
    if (!FileName) return -1;
    std::string path(FileName, FileNameLength);
    std::vector<uint8_t> bytes;
    if (!web::ReadFile(path, bytes)) return -1;
    int comp = 0, w = 0, h = 0;
    if (!stbi_info_from_memory(bytes.data(), int(bytes.size()), &w, &h, &comp)) return -1;
    int dw = 0, dh = 0, ch = 0;
    unsigned char* pixels = stbi_load_from_memory(bytes.data(), int(bytes.size()), &dw, &dh, &ch, 4);
    if (!pixels) return -1;
    SoftImage si;
    si.w = dw;
    si.h = dh;
    si.hasAlpha = (comp == 4 || comp == 2);
    si.rgba.assign(pixels, pixels + size_t(dw) * dh * 4);
    stbi_image_free(pixels);
    si.valid = true;
    int handle = g_nextSoftImage++;
    g_softImages[handle] = std::move(si);
    return handle;
}

int DeleteSoftImage(int SIHandle)
{
    g_softImages.erase(SIHandle);
    return 0;
}

int ReCreateGraphFromSoftImage(int SIHandle, int GrHandle)
{
    if (!EnsureGL()) return -1;
    auto it = g_softImages.find(SIHandle);
    if (it == g_softImages.end() || !it->second.valid) return -1;
    SoftImage& si = it->second;
    if (GrHandle >= 0) {
        auto dit = g_graphs.find(GrHandle);
        if (dit != g_graphs.end()) {
            Graph& dst = dit->second;
            // If dimensions match, upload in place so derived graphs (skin srcs)
            // that share this texture keep referencing valid pixels.
            if (dst.tex != 0 && dst.texW == si.w && dst.texH == si.h) {
                glBindTexture(GL_TEXTURE_2D, dst.tex);
                glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
                glTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, si.w, si.h, GL_RGBA, GL_UNSIGNED_BYTE, si.rgba.data());
                dst.hasAlpha = si.hasAlpha;
                if (g_targetIsDefault) glBindFramebuffer(GL_FRAMEBUFFER, 0);
                else glBindFramebuffer(GL_FRAMEBUFFER, g_targetFbo);
                return 0;
            }
            // Dimensions differ: replace texture (derived graphs become stale,
            // matching desktop behaviour for non-300x80 banners).
            if (dst.ownTex && dst.tex) glDeleteTextures(1, &dst.tex);
            if (dst.fbo) {
                glDeleteFramebuffers(1, &dst.fbo);
                dst.fbo = 0;
            }
        }
    }
    GLuint tex = 0;
    glGenTextures(1, &tex);
    glBindTexture(GL_TEXTURE_2D, tex);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, si.w, si.h, 0, GL_RGBA, GL_UNSIGNED_BYTE, si.rgba.data());
    Graph g;
    g.tex = tex;
    g.ownTex = true;
    g.texW = g.vw = si.w;
    g.texH = g.vh = si.h;
    g.flipV = false;
    g.hasAlpha = si.hasAlpha;
    if (GrHandle >= 0 && g_graphs.find(GrHandle) != g_graphs.end()) {
        Graph& dst = g_graphs[GrHandle];
        dst = g;
        if (g_targetIsDefault) glBindFramebuffer(GL_FRAMEBUFFER, 0);
        else glBindFramebuffer(GL_FRAMEBUFFER, g_targetFbo);
        return 0;
    }
    int handle = g_nextGraphHandle++;
    g_graphs[handle] = g;
    if (g_targetIsDefault) glBindFramebuffer(GL_FRAMEBUFFER, 0);
    else glBindFramebuffer(GL_FRAMEBUFFER, g_targetFbo);
    return handle;
}

int MakeGraph(int SizeX, int SizeY, int NotUse3DFlag)
{
    (void)NotUse3DFlag;
    if (!EnsureGL()) return -1;
    int handle = g_nextGraphHandle++;
    g_graphs[handle] = MakeTextureGraph(SizeX, SizeY, true);
    return handle;
}

int MakeScreen(int SizeX, int SizeY, int UseAlphaChannel)
{
    (void)UseAlphaChannel;
    return MakeGraph(SizeX, SizeY);
}

int DerivationGraph(int SrcX, int SrcY, int Width, int Height, int SrcGraphHandle)
{
    auto it = g_graphs.find(SrcGraphHandle);
    if (it == g_graphs.end()) return -1;
    const Graph& src = it->second;
    if (Width < 0 || Height < 0) return -1;
    Graph g = src;
    g.fbo = 0;
    g.drawable = false;
    g.ownTex = false;
    g.vx = src.vx + SrcX;
    g.vy = src.vy + SrcY;
    g.vw = Width;
    g.vh = Height;
    int handle = g_nextGraphHandle++;
    g_graphs[handle] = g;
    return handle;
}

int DeleteGraph(int GrHandle)
{
    auto it = g_graphs.find(GrHandle);
    if (it == g_graphs.end()) return -1;
    Graph& g = it->second;
    if (g.movieToken) js_movie_release(g.movieToken);
    if (g.ownTex && g.tex) glDeleteTextures(1, &g.tex);
    if (g.fbo) glDeleteFramebuffers(1, &g.fbo);
    if (g_targetHandle == GrHandle) {
        g_targetHandle = -1;
        BindTarget(-1);
    }
    g_graphs.erase(it);
    return 0;
}

int GetGraphSize(int GrHandle, int* SizeXBuf, int* SizeYBuf)
{
    auto it = g_graphs.find(GrHandle);
    if (it == g_graphs.end()) {
        if (SizeXBuf) *SizeXBuf = 0;
        if (SizeYBuf) *SizeYBuf = 0;
        return -1;
    }
    RefreshMovieGraph(it->second);
    if (SizeXBuf) *SizeXBuf = it->second.vw;
    if (SizeYBuf) *SizeYBuf = it->second.vh;
    return 0;
}

int GetDrawScreenGraph(int x1, int y1, int x2, int y2, int GrHandle, int UseClientFlag)
{
    (void)UseClientFlag;
    if (!EnsureGL()) return -1;
    auto it = g_graphs.find(GrHandle);
    if (it == g_graphs.end() || !it->second.drawable) return -1;
    Graph& dst = it->second;
    int w = x2 - x1, h = y2 - y1;
    if (w <= 0 || h <= 0 || dst.texW != w || dst.texH != h) return -1;
    // Source is the current target (usually the backbuffer).
    GLuint srcTex = g_targetTex;
    int srcW = g_targetW, srcH = g_targetH;
    bool srcFlip = true;
    if (!srcTex) return -1;
    // Save state and render source region into dst FBO.
    glBindFramebuffer(GL_FRAMEBUFFER, dst.fbo);
    glViewport(0, 0, dst.texW, dst.texH);
    glDisable(GL_SCISSOR_TEST);
    glDisable(GL_BLEND);
    float u0 = float(x1) / srcW, u1 = float(x2) / srcW;
    float vT = 1.0f - float(y1) / srcH, vB = 1.0f - float(y2) / srcH;
    Vertex verts[4];
    if (srcFlip) {
        verts[0] = {0, 0, u0, vT};
        verts[1] = {float(w), 0, u1, vT};
        verts[2] = {float(w), float(h), u1, vB};
        verts[3] = {0, float(h), u0, vB};
    } else {
        verts[0] = {0, 0, u0, vT};
        verts[1] = {float(w), 0, u1, vT};
        verts[2] = {float(w), float(h), u1, vB};
        verts[3] = {0, float(h), u0, vB};
    }
    DrawVerts(srcTex, verts, 0, 1.0f, 1.0f, 1.0f, 1.0f, false, true, DX_BLENDMODE_NOBLEND, 255, false,
              DX_DRAWMODE_NEAREST);
    // Restore current target.
    if (g_targetIsDefault) glBindFramebuffer(GL_FRAMEBUFFER, 0);
    else glBindFramebuffer(GL_FRAMEBUFFER, g_targetFbo);
    glViewport(0, 0, g_targetW, g_targetH);
    return 0;
}

int GetDrawScreenSize(int* XBuf, int* YBuf)
{
    if (XBuf) *XBuf = g_targetW;
    if (YBuf) *YBuf = g_targetH;
    return 0;
}

int SetDrawScreen(int DrawScreen)
{
    if (!EnsureGL()) return -1;
    if (DrawScreen == DX_SCREEN_BACK || DrawScreen == DX_SCREEN_FRONT) {
        BindTarget(-1);
    } else {
        auto it = g_graphs.find(DrawScreen);
        if (it == g_graphs.end() || !it->second.drawable) return -1;
        BindTarget(DrawScreen);
    }
    g_areaSet = false;
    g_screenDrawMode = DrawScreen;
    return 0;
}

int GetDrawScreen() { return g_screenDrawMode; }

int SaveDrawScreenToPNG(int x1, int y1, int x2, int y2, const char* FileName, int CompressionLevel)
{
    (void)CompressionLevel;
    if (!g_ctxReady || !FileName) return -1;
    int w = x2 - x1, h = y2 - y1;
    if (w <= 0 || h <= 0) return -1;
    std::vector<uint8_t> pixels(size_t(w) * h * 4);
    glBindFramebuffer(GL_FRAMEBUFFER, g_targetFbo);
    glPixelStorei(GL_PACK_ALIGNMENT, 1);
    glReadPixels(x1, y1, w, h, GL_RGBA, GL_UNSIGNED_BYTE, pixels.data());
    // Flip rows vertically (GL readback is bottom-up; our logical space is top-down).
    std::vector<uint8_t> flipped(size_t(w) * h * 4);
    for (int y = 0; y < h; y++) {
        memcpy(&flipped[size_t(y) * w * 4], &pixels[size_t(h - 1 - y) * w * 4], size_t(w) * 4);
    }
    int ok = stbi_write_png(FileName, w, h, 4, flipped.data(), w * 4);
    return ok ? 0 : -1;
}

int SetTransColor(int Red, int Green, int Blue)
{
    g_transR = std::clamp(Red, 0, 255);
    g_transG = std::clamp(Green, 0, 255);
    g_transB = std::clamp(Blue, 0, 255);
    g_transEnabled = 1;
    return 0;
}

int GetTransColor(int* Red, int* Green, int* Blue)
{
    if (Red) *Red = g_transR;
    if (Green) *Green = g_transG;
    if (Blue) *Blue = g_transB;
    return 0;
}

int SetDrawBlendMode(int BlendMode, int BlendParam)
{
    g_drawBlendMode = BlendMode;
    g_drawBlendParam = std::clamp(BlendParam, 0, 255);
    return 0;
}

int GetDrawBlendMode(int* BlendMode, int* BlendParam)
{
    if (BlendMode) *BlendMode = g_drawBlendMode;
    if (BlendParam) *BlendParam = g_drawBlendParam;
    return 0;
}

int SetDrawBright(int RedBright, int GreenBright, int BlueBright)
{
    g_brightR = std::clamp(RedBright, 0, 255);
    g_brightG = std::clamp(GreenBright, 0, 255);
    g_brightB = std::clamp(BlueBright, 0, 255);
    return 0;
}

int SetDrawMode(int DrawMode)
{
    g_drawMode = DrawMode;
    return 0;
}

int SetDrawArea(int x1, int y1, int x2, int y2)
{
    g_areaX1 = x1;
    g_areaY1 = y1;
    g_areaX2 = x2;
    g_areaY2 = y2;
    g_areaSet = true;
    return 0;
}

int SetDrawAreaFull()
{
    g_areaSet = false;
    return 0;
}

int SetDrawZ(float Z)
{
    (void)Z;
    return 0;
}

int CheckHandleASyncLoad(int Handle)
{
    if (Handle < 0) return -1;
    if (g_graphs.find(Handle) == g_graphs.end()) return -1;
    return FALSE; // synchronous loading always finished
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------
int DrawGraph(int x, int y, int GrHandle, int TransFlag)
{
    auto it = g_graphs.find(GrHandle);
    if (it == g_graphs.end()) return -1;
    Graph& g = it->second;
    RefreshMovieGraph(g);
    DrawGraphRect(g, float(x), float(y), float(x + g.vw), float(y + g.vh), TransFlag, g_brightR / 255.0f,
                  g_brightG / 255.0f, g_brightB / 255.0f, g_drawBlendMode, g_drawBlendParam, g_drawMode);
    return 0;
}

int DrawExtendGraph(int x1, int y1, int x2, int y2, int GrHandle, int TransFlag)
{
    auto it = g_graphs.find(GrHandle);
    if (it == g_graphs.end()) return -1;
    DrawGraphRect(it->second, float(x1), float(y1), float(x2), float(y2), TransFlag, g_brightR / 255.0f,
                  g_brightG / 255.0f, g_brightB / 255.0f, g_drawBlendMode, g_drawBlendParam, g_drawMode);
    return 0;
}

int DrawModiGraph(int x1, int y1, int x2, int y2, int x3, int y3, int x4, int y4, int GrHandle, int TransFlag)
{
    auto it = g_graphs.find(GrHandle);
    if (it == g_graphs.end()) return -1;
    DrawGraphModi(it->second, float(x1), float(y1), float(x2), float(y2), float(x3), float(y3), float(x4), float(y4),
                  TransFlag);
    return 0;
}

unsigned int GetColor(int Red, int Green, int Blue)
{
    return 0xFF000000u | (uint32_t(Red & 0xFF) << 16) | (uint32_t(Green & 0xFF) << 8) | uint32_t(Blue & 0xFF);
}

int DrawBox(int x1, int y1, int x2, int y2, unsigned int Color, int FillFlag, int LineThickness)
{
    if (x2 < x1) std::swap(x1, x2);
    if (y2 < y1) std::swap(y1, y2);
    float r = ((Color >> 16) & 0xFF) / 255.0f * (g_brightR / 255.0f);
    float gg = ((Color >> 8) & 0xFF) / 255.0f * (g_brightG / 255.0f);
    float b = (Color & 0xFF) / 255.0f * (g_brightB / 255.0f);
    float a = g_drawBlendParam / 255.0f;
    if (FillFlag) {
        if (x2 <= x1 || y2 <= y1) return 0;
        Vertex verts[4] = {{float(x1), float(y1), 0, 0},
                           {float(x2), float(y1), 0, 0},
                           {float(x2), float(y2), 0, 0},
                           {float(x1), float(y2), 0, 0}};
        DrawVerts(g_whiteTex, verts, 1, r, gg, b, a, false, false, g_drawBlendMode, g_drawBlendParam, false,
                  DX_DRAWMODE_NEAREST);
    } else {
        int t = std::max(1, LineThickness);
        auto line = [&](int lx1, int ly1, int lx2, int ly2) {
            if (lx2 <= lx1 || ly2 <= ly1) return;
            Vertex verts[4] = {{float(lx1), float(ly1), 0, 0},
                               {float(lx2), float(ly1), 0, 0},
                               {float(lx2), float(ly2), 0, 0},
                               {float(lx1), float(ly2), 0, 0}};
            DrawVerts(g_whiteTex, verts, 1, r, gg, b, a, false, false, g_drawBlendMode, g_drawBlendParam, false,
                      DX_DRAWMODE_NEAREST);
        };
        line(x1, y1, x2, y1 + t);
        line(x1, y2 - t, x2, y2);
        line(x1, y1, x1 + t, y2);
        line(x2 - t, y1, x2, y2);
    }
    return 0;
}

// ---------------------------------------------------------------------------
// Fonts / text
// ---------------------------------------------------------------------------
int CreateFontToHandle(const char* FontName, int Size, int Thick, int FontType, int CharSet, int EdgeSize, int Italic,
                       int Handle)
{
    (void)FontName;
    (void)FontType;
    (void)CharSet;
    (void)EdgeSize;
    (void)Italic;
    LoadTtf();
    FontRec f;
    f.size = Size > 0 ? Size : 18;
    f.thick = Thick > 0 ? Thick : 0;
    if (g_ttfLoaded) UpdateFontMetrics(f);
    int h = Handle;
    if (h < 0 || g_fonts.find(h) == g_fonts.end()) h = g_nextFontHandle++;
    g_fonts[h] = f;
    return h;
}

int InitFontToHandle()
{
    for (auto& [h, f] : g_fonts) {
        if (g_ttfLoaded) UpdateFontMetrics(f);
    }
    return 0;
}

int DeleteFontToHandle(int FontHandle)
{
    g_fonts.erase(FontHandle);
    return 0;
}

int GetFontStateToHandle(char* FontName, int* Size, int* Thick, int FontHandle, int* FontType, int* CharSet,
                         int* EdgeSize, int* Italic)
{
    auto it = g_fonts.find(FontHandle);
    if (it == g_fonts.end()) return -1;
    if (FontName) strcpy(FontName, "MPLUS1p");
    if (Size) *Size = it->second.size;
    if (Thick) *Thick = it->second.thick;
    if (FontType) *FontType = DX_FONTTYPE_ANTIALIASING;
    if (CharSet) *CharSet = DX_CHARSET_UTF8;
    if (EdgeSize) *EdgeSize = -1;
    if (Italic) *Italic = 0;
    return 0;
}

int GetDrawStringWidthToHandle(const char* String, int StrLen, int FontHandle, int VerticalFlag)
{
    (void)VerticalFlag;
    if (!String) return 0;
    return int(MeasureTextWidth(FontHandle, String, StrLen) + 0.5f);
}

int DrawStringToHandle(int x, int y, const char* String, unsigned int Color, int FontHandle, unsigned int EdgeColor,
                       int VerticalFlag)
{
    (void)EdgeColor;
    (void)VerticalFlag;
    if (!String) return -1;
    DrawTextInternal(FontHandle, String, -1, float(x), float(y), 1.0f, 1.0f, Color, g_drawBlendMode, g_drawBlendParam,
                     g_brightR / 255.0f, g_brightG / 255.0f, g_brightB / 255.0f);
    return 0;
}

int DrawExtendStringToHandle(int x, int y, double ExRateX, double ExRateY, const char* String, unsigned int Color,
                             int FontHandle, unsigned int EdgeColor, int VerticalFlag)
{
    (void)EdgeColor;
    (void)VerticalFlag;
    if (!String) return -1;
    DrawTextInternal(FontHandle, String, -1, float(x), float(y), float(ExRateX), float(ExRateY), Color,
                     g_drawBlendMode, g_drawBlendParam, g_brightR / 255.0f, g_brightG / 255.0f, g_brightB / 255.0f);
    return 0;
}

int printfDx(const char* Format, ...)
{
    if (!Format) return 0;
    char buf[4096];
    va_list args;
    va_start(args, Format);
    vsnprintf(buf, sizeof(buf), Format, args);
    va_end(args);
    g_printfText += buf;
    if (g_printfText.size() > 65536) g_printfText.erase(0, g_printfText.size() - 32768);
    return int(strlen(buf));
}

int clsDx()
{
    g_printfText.clear();
    return 0;
}

// ---------------------------------------------------------------------------
// File read
// ---------------------------------------------------------------------------
int FileRead_open(const char* FilePath, int ASync)
{
    (void)ASync;
    if (!FilePath) return 0;
    std::vector<uint8_t> data;
    if (!web::ReadFile(FilePath, data)) return 0;
    int h = g_nextFileHandle++;
    FileHandle fh;
    fh.data = std::move(data);
    fh.pos = 0;
    g_files[h] = std::move(fh);
    return h;
}

int FileRead_close(int FileHandle)
{
    g_files.erase(FileHandle);
    return 0;
}

int FileRead_gets(char* Buffer, int BufferSize, int FileHandle)
{
    if (!Buffer || BufferSize <= 0) return -1;
    auto it = g_files.find(FileHandle);
    if (it == g_files.end()) return -1;
    auto& fh = it->second;
    if (fh.pos >= fh.data.size()) {
        Buffer[0] = '\0';
        return -1;
    }
    int n = 0;
    while (fh.pos < fh.data.size() && n < BufferSize - 1) {
        uint8_t c = fh.data[fh.pos++];
        if (c == '\n') break;
        if (c == '\r') {
            if (fh.pos < fh.data.size() && fh.data[fh.pos] == '\n') fh.pos++;
            break;
        }
        Buffer[n++] = char(c);
    }
    while (n > 0 && Buffer[n - 1] == '\r') n--;
    Buffer[n] = '\0';
    return n;
}

int FileRead_read(void* Buffer, int ReadSize, int FileHandle)
{
    if (!Buffer || ReadSize <= 0) return -1;
    auto it = g_files.find(FileHandle);
    if (it == g_files.end()) return -1;
    auto& fh = it->second;
    size_t avail = fh.data.size() - fh.pos;
    size_t n = std::min(size_t(ReadSize), avail);
    if (n) memcpy(Buffer, fh.data.data() + fh.pos, n);
    fh.pos += n;
    return int(n);
}

long long FileRead_size(const char* FilePath)
{
    if (!FilePath) return -1;
    return web::FileSize(FilePath);
}

long long FileRead_size_handle(int FileHandle)
{
    auto it = g_files.find(FileHandle);
    if (it == g_files.end()) return -1;
    return static_cast<long long>(it->second.data.size());
}

int FileRead_seek(int FileHandle, long long Offset, int Origin)
{
    auto it = g_files.find(FileHandle);
    if (it == g_files.end()) return -1;
    auto& fh = it->second;
    long long base = 0;
    if (Origin == 1) base = static_cast<long long>(fh.pos);
    else if (Origin == 2) base = static_cast<long long>(fh.data.size());
    long long np = base + Offset;
    if (np < 0) np = 0;
    if (np > static_cast<long long>(fh.data.size())) np = static_cast<long long>(fh.data.size());
    fh.pos = size_t(np);
    return 0;
}

// ---------------------------------------------------------------------------
// Logging
// ---------------------------------------------------------------------------
int ErrorLogAdd(const char* String)
{
    if (String) fprintf(stderr, "%s", String);
    return 0;
}

int ErrorLogFmtAdd(const char* Format, ...)
{
    if (!Format) return 0;
    char buf[4096];
    va_list args;
    va_start(args, Format);
    vsnprintf(buf, sizeof(buf), Format, args);
    va_end(args);
    fprintf(stderr, "%s", buf);
    return 0;
}

static int g_logTab = 0;
int ErrorLogTabAdd()
{
    g_logTab++;
    return 0;
}
int ErrorLogTabSub()
{
    if (g_logTab > 0) g_logTab--;
    return 0;
}

// ---------------------------------------------------------------------------
// DxLib sound fallback API (LR2 uses FMOD unless disablefmod is set; these
// stubs keep the fallback path linkable and silent rather than crashing).
// ---------------------------------------------------------------------------
int LoadSoundMem(const char* FileName, int BufferNum, int SoundHandle)
{
    (void)FileName;
    (void)BufferNum;
    (void)SoundHandle;
    return -1;
}
int DeleteSoundMem(int SoundHandle)
{
    (void)SoundHandle;
    return 0;
}
int PlaySoundMem(int SoundHandle, int PlayType, int TopPositionFlag)
{
    (void)SoundHandle;
    (void)PlayType;
    (void)TopPositionFlag;
    return -1;
}
int StopSoundMem(int SoundHandle)
{
    (void)SoundHandle;
    return 0;
}
int ChangeVolumeSoundMem(float Volume, int SoundHandle)
{
    (void)Volume;
    (void)SoundHandle;
    return 0;
}
int SetFrequencySoundMem(double Frequency, int SoundHandle)
{
    (void)Frequency;
    (void)SoundHandle;
    return 0;
}
int GetFrequencySoundMem(int SoundHandle)
{
    (void)SoundHandle;
    return 0;
}
int GetSoundTotalTime(int SoundHandle)
{
    (void)SoundHandle;
    return 0;
}
int GetSoundCurrentTime(int SoundHandle)
{
    (void)SoundHandle;
    return 0;
}
