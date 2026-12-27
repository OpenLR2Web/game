// Local browser-native movie graphs used by the Emscripten DxLib movie bridge.
// This deliberately decodes only chart bytes already present in MEMFS; it
// never resolves a chart media path as a network URL.
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory;
  root.__lr2CreateMovieApi = factory;
  root.__lr2MovieApi = factory({
    document: root.document,
    URL: root.URL,
    Blob: root.Blob,
    maxFileBytes: 64 * 1024 * 1024,
    maxActiveBytes: 128 * 1024 * 1024,
    maxPixelsPerMovie: 16 * 1024 * 1024,
    maxActivePixels: 32 * 1024 * 1024,
    maxMovies: 16
  });
})(typeof globalThis !== 'undefined' ? globalThis : this, function (env) {
  'use strict';
  const MIME = new Set(['video/mp4', 'video/webm', 'video/ogg', 'video/quicktime', 'video/mpeg', 'video/x-msvideo', 'video/x-matroska', 'video/x-ms-asf']);
  const records = new Map();
  let nextId = 1;
  let activeBytes = 0;
  let activePixels = 0;

  function bytesView(input) {
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    return null;
  }
  function fail(message) { return { id: 0, error: String(message || 'unsupported movie') }; }
  function create(input, mime) {
    const bytes = bytesView(input);
    if (!bytes || !bytes.length) return fail('empty or invalid movie bytes');
    if (!MIME.has(mime)) return fail('unsupported movie container');
    if (bytes.byteLength > env.maxFileBytes) return fail('movie exceeds 64 MiB limit');
    if (records.size >= env.maxMovies || activeBytes + bytes.byteLength > env.maxActiveBytes) return fail('active movie memory limit reached');
    if (!env.document || !env.URL || !env.Blob) return fail('browser video APIs are unavailable');

    const video = env.document.createElement('video');
    const capability = video.canPlayType(mime);
    if (!capability) return fail('this browser reports no decoder for ' + mime);
    const url = env.URL.createObjectURL(new env.Blob([bytes], { type: mime }));
    const rec = { id: nextId++, video, url, mime, encodedBytes: bytes.byteLength, pixels: 0,
      state: 'loading', error: '', loop: false, dirty: true, uploaded: false, lastTime: -1,
      pendingSeekMs: null, rate: 1, volume: 0, errorReported: false };
    records.set(rec.id, rec);
    activeBytes += rec.encodedBytes;
    video.preload = 'auto'; video.playsInline = true; video.muted = true; video.volume = 0; video.loop = false;
    video.addEventListener('loadedmetadata', function () {
      if (records.get(rec.id) !== rec) return;
      const w = video.videoWidth | 0, h = video.videoHeight | 0, pixels = w * h;
      if (w < 1 || h < 1 || w > 4096 || h > 4096 || pixels > env.maxPixelsPerMovie || activePixels + pixels > env.maxActivePixels) {
        rec.state = 'failed'; rec.error = 'decoded movie dimensions exceed browser memory limits';
        return;
      }
      rec.pixels = pixels; activePixels += pixels;
      if (rec.state !== 'playing') rec.state = 'ready';
      rec.dirty = true;
      if (rec.pendingSeekMs !== null) applySeek(rec, rec.pendingSeekMs);
    }, { once: true });
    video.addEventListener('error', function () {
      if (records.get(rec.id) !== rec) return;
      rec.state = 'failed';
      const code = video.error && video.error.code;
      rec.error = 'browser video decode failed' + (code ? ' (MediaError ' + code + ')' : '');
    });
    video.addEventListener('seeked', function () { if (records.get(rec.id) === rec) rec.dirty = true; });
    video.addEventListener('ended', function () { if (records.get(rec.id) === rec && !rec.loop) rec.state = 'ended'; });
    try { video.src = url; video.load(); }
    catch (e) { release(rec.id); return fail('browser could not open local movie bytes'); }
    return { id: rec.id, error: '' };
  }
  function get(id) { return records.get(id) || null; }
  function applySeek(rec, ms) {
    if (!Number.isFinite(ms)) return false;
    const d = rec.video.duration;
    const end = Number.isFinite(d) && d > 0 ? Math.max(0, d * 1000 - 1) : Math.max(0, ms);
    const target = Math.max(0, Math.min(ms, end));
    if (rec.state === 'loading' || rec.video.readyState < 1) { rec.pendingSeekMs = target; return true; }
    try { rec.video.currentTime = target / 1000; rec.pendingSeekMs = null; rec.dirty = true; return true; }
    catch (_) { rec.pendingSeekMs = target; return true; }
  }
  function play(id, mode) {
    const r = get(id); if (!r || r.state === 'failed' || (mode !== 1 && mode !== 3)) return false;
    r.loop = mode === 1; r.video.loop = r.loop;
    if (r.state === 'ended') { try { r.video.currentTime = 0; } catch (_) {} }
    r.state = 'playing';
    try { const p = r.video.play(); if (p && typeof p.catch === 'function') p.catch(function () { r.state = 'failed'; r.error = 'browser blocked movie playback'; }); return true; }
    catch (_) { r.state = 'failed'; r.error = 'browser blocked movie playback'; return false; }
  }
  function pause(id) { const r = get(id); if (!r) return false; r.video.pause(); if (r.state === 'playing') r.state = 'paused'; return true; }
  function seek(id, ms) { const r = get(id); return !!r && applySeek(r, ms); }
  function rate(id, value) { const r = get(id); if (!r || !Number.isFinite(value) || value <= 0) return false; r.rate = Math.max(0.25, Math.min(value, 4)); r.video.playbackRate = r.rate; return true; }
  function volume(id, value) { const r = get(id); if (!r || !Number.isFinite(value)) return false; r.volume = Math.max(0, Math.min(value, 255)); r.video.volume = r.volume / 255; r.video.muted = r.volume === 0; return true; }
  function info(id) {
    const r = get(id); if (!r) return null;
    if (r.state === 'failed' && r.error && !r.errorReported) {
      if (typeof console !== 'undefined' && console.warn) console.warn('[OpenLR2 movie] ' + r.error);
      r.errorReported = true;
    }
    return { state: r.state, error: r.error, width: r.video.videoWidth | 0, height: r.video.videoHeight | 0,
      duration: Number.isFinite(r.video.duration) ? r.video.duration : 0, currentTime: Number.isFinite(r.video.currentTime) ? r.video.currentTime : 0 };
  }
  function upload(id, gl, texture) {
    const r = get(id); if (!r || r.state === 'failed' || r.video.readyState < 2) return false;
    if (!r.dirty && r.video.currentTime === r.lastTime) return false;
    try {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      if (r.uploaded) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, r.video);
      else { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, r.video); r.uploaded = true; }
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      r.lastTime = r.video.currentTime; r.dirty = false;
      return true;
    } catch (_) { r.error = 'WebGL video frame upload failed'; r.state = 'failed'; return false; }
  }
  function release(id) {
    const r = get(id); if (!r) return false;
    r.video.pause(); r.video.removeAttribute('src'); r.video.load(); env.URL.revokeObjectURL(r.url);
    activeBytes -= r.encodedBytes; activePixels -= r.pixels; records.delete(id); return true;
  }
  return { create, info, play, pause, seek, rate, volume, upload, release,
    _stats: function () { return { count: records.size, activeBytes, activePixels }; } };
});
