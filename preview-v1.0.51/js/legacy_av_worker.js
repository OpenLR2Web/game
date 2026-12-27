/* Per-movie FFmpeg decoder worker. All media bytes come from the local chart. */
'use strict';

let decoder = null;
let generation = 0;
let active = false;
let busy = false;
let pending = null;

function errorText() {
  if (!decoder) return 'FFmpeg decoder failed';
  const ptr = decoder._legacy_av_error();
  if (!ptr) return 'FFmpeg decoder failed';
  let end = ptr;
  while (decoder.HEAPU8[end]) end++;
  return new TextDecoder().decode(decoder.HEAPU8.subarray(ptr, end)) || 'FFmpeg decoder failed';
}
function sendFailure(gen, message) {
  self.postMessage({ type: 'failed', generation: gen, message: String(message || 'FFmpeg video decode failed') });
}
function sendFrame(gen) {
  const w = decoder._legacy_av_width(), h = decoder._legacy_av_height();
  const ptr = decoder._legacy_av_frame_ptr();
  const frame = decoder.HEAPU8.slice(ptr, ptr + w * h * 4);
  self.postMessage({ type: 'frame', generation: gen, width: w, height: h,
    time: decoder._legacy_av_time(), bytes: frame.buffer }, [frame.buffer]);
}
async function loadModule() {
  if (decoder) return decoder;
  const loader = new URL('legacy_av_decoder.js', self.location.href);
  loader.search = self.location.search;
  importScripts(loader.href);
  if (typeof self.createLegacyAv !== 'function') throw new Error('FFmpeg decoder module did not load');
  decoder = await self.createLegacyAv({ locateFile(path) {
    const url = new URL(path, self.location.href); url.search = self.location.search; return url.href;
  }});
  return decoder;
}
async function processPending() {
  if (busy || !pending || !active) return;
  busy = true;
  const request = pending; pending = null;
  const gen = request.generation;
  try {
    if (request.seek) {
      if (!decoder._legacy_av_seek(request.target)) throw new Error(errorText());
      request.seek = false;
    }
    let frames = 0, got = false, reached = false, finished = false;
    while (active && gen === generation && frames < 6) {
      const result = decoder._legacy_av_next();
      if (result < 0) throw new Error(errorText());
      if (result === 0) { finished = true; break; }
      frames++;
      got = true;
      if (decoder._legacy_av_time() + 0.001 >= request.target) { reached = true; break; }
    }
    if (active && gen === generation && got && (reached || finished)) sendFrame(gen);
    if (active && gen === generation && finished) self.postMessage({ type: 'ended', generation: gen });
    else if (active && gen === generation && got) {
      pending = request;
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  } catch (error) {
    if (gen === generation) sendFailure(gen, error && error.message);
  } finally {
    busy = false;
    if (pending && active) processPending();
  }
}

self.onmessage = async function (event) {
  const msg = event.data || {};
  if (msg.type === 'close') { active = false; pending = null; generation++; if (decoder) decoder._legacy_av_close(); self.close(); return; }
  if (msg.type === 'open') {
    const gen = ++generation;
    try {
      await loadModule();
      if (gen !== generation) return;
      const bytes = new Uint8Array(msg.bytes);
      if (!bytes.length || bytes.byteLength > 64 * 1024 * 1024) throw new Error('local media exceeds the 64 MiB limit');
      const ptr = decoder._malloc(bytes.byteLength);
      if (!ptr) throw new Error('FFmpeg input allocation failed');
      decoder.HEAPU8.set(bytes, ptr);
      const opened = decoder._legacy_av_open(ptr, bytes.byteLength);
      decoder._free(ptr);
      if (!opened) throw new Error(errorText());
      active = true;
      self.postMessage({ type: 'ready', generation: msg.generation >>> 0,
        width: decoder._legacy_av_width(), height: decoder._legacy_av_height(),
        duration: decoder._legacy_av_duration(), framerate: decoder._legacy_av_framerate() });
      pending = { target: 0, seek: false, generation: msg.generation >>> 0 };
      generation = msg.generation >>> 0;
      processPending();
    } catch (error) { sendFailure(msg.generation >>> 0, error && error.message); }
    return;
  }
  if (msg.type === 'request' && active) {
    const gen = msg.generation >>> 0;
    if (gen < generation) return;
    generation = gen;
    pending = { target: Math.max(0, Number(msg.target) || 0), seek: !!msg.seek, generation: gen };
    processPending();
  }
};
