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
    Worker: root.Worker,
    performance: root.performance,
    legacyWorkerUrl: root.document && root.URL ? new root.URL('js/legacy_mpeg_worker.js?v=1.0.56-preview', root.document.baseURI).href : '',
    legacyAvWorkerUrl: root.document && root.URL ? new root.URL('js/legacy_av_worker.js?v=1.0.56-preview', root.document.baseURI).href : '',
    maxFileBytes: 64 * 1024 * 1024,
    maxActiveBytes: 128 * 1024 * 1024,
    maxPixelsPerMovie: 16 * 1024 * 1024,
    maxActivePixels: 32 * 1024 * 1024,
    maxMovies: 16,
    maxLegacyWorkers: 3
  });
})(typeof globalThis !== 'undefined' ? globalThis : this, function (env) {
  'use strict';
  const MIME = new Set(['video/mp4', 'video/webm', 'video/ogg', 'video/quicktime', 'video/mpeg', 'video/x-msvideo', 'video/x-matroska', 'video/x-ms-asf']);
  const records = new Map();
  let nextId = 1;
  let activeBytes = 0;
  let activePixels = 0;
  function nowMs() { return env.performance && typeof env.performance.now === 'function' ? env.performance.now() : Date.now(); }

  function bytesView(input) {
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    return null;
  }
  function fail(message) { return { id: 0, error: String(message || 'unsupported movie') }; }
  function createLegacyMpeg(bytes, workerUrl, byteLimit, decoderLabel, replaceId) {
    if (workerUrl === undefined) workerUrl = env.legacyWorkerUrl;
    byteLimit = byteLimit || 16 * 1024 * 1024;
    decoderLabel = decoderLabel || 'MPEG-1';
    if (!env.Worker || !workerUrl) return fail('local ' + decoderLabel + ' worker is unavailable');
    if (bytes.byteLength > byteLimit) return fail(decoderLabel + ' input exceeds its decoder byte limit');
    const replaced = replaceId ? records.get(replaceId) : null;
    const legacyCount = Array.from(records.values()).filter(r => r.legacy && r !== replaced).length;
    const netActiveBytes = activeBytes - (replaced ? replaced.encodedBytes : 0);
    if ((records.size >= env.maxMovies && !replaced) || legacyCount >= env.maxLegacyWorkers || netActiveBytes + bytes.byteLength > env.maxActiveBytes)
      return fail('active movie memory limit reached');
    let worker;
    try { worker = new env.Worker(workerUrl); }
    catch (_) { return fail('local ' + decoderLabel + ' worker could not start'); }
    const rec = { id: replaced ? replaceId : nextId++, worker, legacy: true, mime: 'video/mpeg', encodedBytes: bytes.byteLength,
      pixels: 0, state: 'loading', error: '', loop: false, dirty: false, uploaded: false,
      rate: 1, volume: 0, width: 0, height: 0, duration: 0, frameData: null, lastTime: -1,
      baseTime: 0, startedAt: 0, generation: 1, requestPending: false, pendingTarget: null, pendingSeek: false };
    records.set(rec.id, rec); activeBytes += rec.encodedBytes;
    if (replaced) {
      activeBytes -= replaced.encodedBytes; activePixels -= replaced.pixels;
      if (replaced.legacy) { try { replaced.worker.terminate(); } catch (_) {} }
      else { try { replaced.video.pause(); replaced.video.removeAttribute('src'); replaced.video.load(); env.URL.revokeObjectURL(replaced.url); } catch (_) {} }
    }
    worker.onmessage = function (event) {
      if (records.get(rec.id) !== rec) return;
      const message = event.data || {};
      if ((message.generation >>> 0) !== rec.generation) return;
      if (message.type === 'failed') {
        if (decoderLabel.indexOf('FFmpeg video') === 0 && rec.mime === 'video/mpeg') {
          const mpegFallback = createLegacyMpeg(bytes, env.legacyWorkerUrl, 16 * 1024 * 1024, 'MPEG-1', rec.id);
          if (mpegFallback.id) return;
        }
        rec.state = 'failed'; rec.error = String(message.message || ('local ' + decoderLabel + ' decode failed')); rec.requestPending = false;
        return;
      }
      if (message.type === 'ended') {
        rec.requestPending = false;
        if (rec.loop && rec.state === 'playing') requestLegacy(rec, 0, true);
        else if (rec.state === 'playing') rec.state = 'ended';
        if (rec.pendingTarget !== null && !(rec.loop && rec.state === 'playing')) {
          const target = rec.pendingTarget, seekPending = rec.pendingSeek;
          rec.pendingTarget = null; rec.pendingSeek = false; requestLegacy(rec, target, seekPending);
        }
        return;
      }
      if (message.type === 'ready') {
        const w = message.width | 0, h = message.height | 0, pixels = w * h;
        if (w < 1 || h < 1 || w > 4096 || h > 4096 || pixels > 4 * 1024 * 1024 || activePixels + pixels > env.maxActivePixels) {
          rec.state = 'failed'; rec.error = 'decoded legacy MPEG dimensions exceed memory limits'; return;
        }
        rec.width = w; rec.height = h; rec.duration = Number.isFinite(message.duration) ? message.duration : 0;
        rec.pixels = pixels; activePixels += pixels; rec.state = 'ready'; return;
      }
      if (message.type === 'frame') {
        if (rec.pixels === 0) {
          const w = message.width | 0, h = message.height | 0, pixels = w * h;
          if (w < 1 || h < 1 || w > 4096 || h > 4096 || pixels > 4 * 1024 * 1024 || activePixels + pixels > env.maxActivePixels) {
            rec.state = 'failed'; rec.error = 'decoded legacy MPEG dimensions exceed memory limits'; return;
          }
          rec.width = w; rec.height = h; rec.pixels = pixels; activePixels += pixels;
        }
        if (message.width !== rec.width || message.height !== rec.height || !(message.bytes instanceof ArrayBuffer)) {
          rec.state = 'failed'; rec.error = 'legacy MPEG worker returned an invalid frame'; return;
        }
        rec.frameData = new Uint8Array(message.bytes); rec.lastTime = Number(message.time) || 0;
        rec.dirty = true; rec.state = rec.state === 'loading' ? 'ready' : rec.state; rec.requestPending = false;
        if (rec.pendingTarget !== null) {
          const target = rec.pendingTarget, seekPending = rec.pendingSeek;
          rec.pendingTarget = null; rec.pendingSeek = false; requestLegacy(rec, target, seekPending);
        }
      }
    };
    worker.onerror = function () { if (records.get(rec.id) === rec) { rec.state = 'failed'; rec.error = 'local ' + decoderLabel + ' worker failed'; } };
    try {
      const buffer = bytes.slice().buffer;
      worker.postMessage({ type: 'open', generation: rec.generation, bytes: buffer }, [buffer]);
    } catch (_) { worker.terminate(); records.delete(rec.id); activeBytes -= rec.encodedBytes; return fail('local ' + decoderLabel + ' data could not be transferred to worker'); }
    return { id: rec.id, error: '' };
  }
  function createLegacyAv(bytes, mime, replaceId) {
    const result = createLegacyMpeg(bytes, env.legacyAvWorkerUrl, 64 * 1024 * 1024, 'FFmpeg video (' + mime + ')', replaceId);
    if (result.id) { const record = records.get(result.id); if (record) record.mime = mime; }
    return result;
  }
  function legacyCurrentTime(rec) {
    if (rec.state !== 'playing') return rec.baseTime;
    let value = rec.baseTime + Math.max(0, nowMs() - rec.startedAt) / 1000 * rec.rate;
    if (rec.duration > 0) value = rec.loop ? value % rec.duration : Math.min(value, rec.duration);
    return value;
  }
  function requestLegacy(rec, target, seekRequest) {
    if (rec.requestPending) { rec.pendingTarget = target; rec.pendingSeek = rec.pendingSeek || seekRequest; return; }
    rec.requestPending = true;
    try { rec.worker.postMessage({ type: 'request', target, seek: !!seekRequest, generation: rec.generation }); }
    catch (_) { rec.requestPending = false; rec.state = 'failed'; rec.error = 'local MPEG-1 frame request failed'; }
  }
  function create(input, mime) {
    const bytes = bytesView(input);
    if (!bytes || !bytes.length) return fail('empty or invalid movie bytes');
    if (!MIME.has(mime)) return fail('unsupported movie container');
    if (bytes.byteLength > env.maxFileBytes) return fail('movie exceeds 64 MiB limit');
    if (records.size >= env.maxMovies || activeBytes + bytes.byteLength > env.maxActiveBytes) return fail('active movie memory limit reached');
    if (!env.document || !env.URL || !env.Blob) return fail('browser video APIs are unavailable');

    const video = env.document.createElement('video');
    const capability = video.canPlayType(mime);
    if (!capability) return createLegacyAv(bytes, mime);
    const url = env.URL.createObjectURL(new env.Blob([bytes], { type: mime }));
    const rec = { id: nextId++, video, url, mime, legacy: false, encodedBytes: bytes.byteLength, pixels: 0,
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
      // canPlayType is only a hint. Browsers sometimes advertise a container
      // but fail once the local bytes are actually parsed. Preserve the native
      // handle ID while retrying the bounded local FFmpeg worker path.
      const fallback = createLegacyAv(bytes, mime, rec.id);
      const legacy = fallback.id && records.get(fallback.id);
      if (legacy) {
        legacy.mime = mime;
        return;
      }
      rec.error = fallback.error || 'local FFmpeg fallback could not start';
      rec.state = 'failed';
      const code = video.error && video.error.code;
      if (!rec.error) rec.error = 'browser video decode failed' + (code ? ' (MediaError ' + code + ')' : '');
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
    r.loop = mode === 1;
    if (r.legacy) {
      if (r.state === 'ended') { r.baseTime = 0; r.generation = (r.generation + 1) >>> 0 || 1; }
      r.startedAt = nowMs(); r.state = 'playing';
      requestLegacy(r, legacyCurrentTime(r), false); return true;
    }
    r.video.loop = r.loop;
    if (r.state === 'ended') { try { r.video.currentTime = 0; } catch (_) {} }
    r.state = 'playing';
    try { const p = r.video.play(); if (p && typeof p.catch === 'function') p.catch(function () { r.state = 'failed'; r.error = 'browser blocked movie playback'; }); return true; }
    catch (_) { r.state = 'failed'; r.error = 'browser blocked movie playback'; return false; }
  }
  function pause(id) { const r = get(id); if (!r) return false; if (r.legacy) { r.baseTime = legacyCurrentTime(r); if (r.state === 'playing') r.state = 'paused'; return true; } r.video.pause(); if (r.state === 'playing') r.state = 'paused'; return true; }
  function seek(id, ms) {
    const r = get(id); if (!r || !Number.isFinite(ms)) return false;
    if (!r.legacy) return applySeek(r, ms);
    r.baseTime = Math.max(0, ms / 1000); if (r.duration > 0) r.baseTime = Math.min(r.baseTime, r.duration);
    r.startedAt = nowMs(); r.generation = (r.generation + 1) >>> 0 || 1; r.requestPending = false;
    r.pendingTarget = null; r.pendingSeek = false; requestLegacy(r, r.baseTime, true); return true;
  }
  function rate(id, value) {
    const r = get(id); if (!r || !Number.isFinite(value) || value <= 0) return false;
    if (r.legacy) { r.baseTime = legacyCurrentTime(r); r.startedAt = nowMs(); r.rate = Math.max(0.25, Math.min(value, 4)); return true; }
    r.rate = Math.max(0.25, Math.min(value, 4)); r.video.playbackRate = r.rate; return true;
  }
  function volume(id, value) { const r = get(id); if (!r || !Number.isFinite(value)) return false; r.volume = Math.max(0, Math.min(value, 255)); if (!r.legacy) { r.video.volume = r.volume / 255; r.video.muted = r.volume === 0; } return true; }
  function info(id) {
    const r = get(id); if (!r) return null;
    if (r.state === 'failed' && r.error && !r.errorReported) {
      if (typeof console !== 'undefined' && console.warn) console.warn('[OpenLR2 movie] ' + r.error);
      r.errorReported = true;
    }
    return { state: r.state, error: r.error, width: r.legacy ? r.width : r.video.videoWidth | 0,
      height: r.legacy ? r.height : r.video.videoHeight | 0,
      duration: r.legacy ? r.duration : (Number.isFinite(r.video.duration) ? r.video.duration : 0),
      currentTime: r.legacy ? legacyCurrentTime(r) : (Number.isFinite(r.video.currentTime) ? r.video.currentTime : 0) };
  }
  function upload(id, gl, texture) {
    const r = get(id); if (!r || r.state === 'failed') return false;
    if (r.legacy) {
      if (r.state === 'playing' && !r.requestPending) {
        const target = legacyCurrentTime(r);
        requestLegacy(r, target, r.loop && target + 0.03 < r.lastTime);
      }
      if (!r.frameData || !r.dirty) return false;
      try {
        gl.bindTexture(gl.TEXTURE_2D, texture); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        if (r.uploaded) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, r.width, r.height, gl.RGBA, gl.UNSIGNED_BYTE, r.frameData);
        else { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, r.width, r.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, r.frameData); r.uploaded = true; }
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); r.dirty = false; return true;
      } catch (_) { r.error = 'WebGL legacy MPEG frame upload failed'; r.state = 'failed'; return false; }
    }
    if (r.video.readyState < 2) return false;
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
    if (r.legacy) { try { r.worker.postMessage({ type: 'close' }); r.worker.terminate(); } catch (_) {} }
    else { r.video.pause(); r.video.removeAttribute('src'); r.video.load(); env.URL.revokeObjectURL(r.url); }
    activeBytes -= r.encodedBytes; activePixels -= r.pixels; records.delete(id); return true;
  }
  return { create, info, play, pause, seek, rate, volume, upload, release,
    _stats: function () { return { count: records.size, activeBytes, activePixels }; } };
});
