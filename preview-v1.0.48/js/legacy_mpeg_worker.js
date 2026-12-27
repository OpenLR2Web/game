/* Local MPEG-1 Program Stream fallback. Runs decode and seek work off the UI thread. */
'use strict';

let decoderModule = null;
let openGeneration = 0;
let active = false;
let busy = false;
let pending = null;
let outputGeneration = 0;

async function loadDecoder() {
  if (decoderModule) return decoderModule;
  const loader = new URL('legacy_mpeg_decoder.js', self.location.href);
  loader.search = self.location.search;
  await importScripts(loader.href);
  if (typeof self.createLegacyMpeg !== 'function') throw new Error('MPEG decoder module did not load');
  decoderModule = await self.createLegacyMpeg({
    locateFile: function (path) {
      const url = new URL(path, self.location.href);
      url.search = self.location.search;
      return url.href;
    }
  });
  return decoderModule;
}

function sendFailure(generation, message) {
  self.postMessage({ type: 'failed', generation, message: String(message || 'MPEG-1 decoder failed') });
}

function sendFrame(generation) {
  const m = decoderModule;
  const width = m._legacy_mpeg_width();
  const height = m._legacy_mpeg_height();
  const ptr = m._legacy_mpeg_frame_ptr();
  const length = width * height * 4;
  const frame = m.HEAPU8.slice(ptr, ptr + length);
  self.postMessage({ type: 'frame', generation, width, height,
    time: m._legacy_mpeg_time(), bytes: frame.buffer }, [frame.buffer]);
}

async function processRequest() {
  if (busy || !pending || !active) return;
  busy = true;
  const request = pending;
  pending = null;
  const generation = request.generation;
  try {
    const m = decoderModule;
    if (request.seek) {
      if (!m._legacy_mpeg_seek(request.target)) throw new Error('MPEG-1 seek failed');
      if (generation === outputGeneration) sendFrame(generation);
    } else {
      let decoded = 0;
      while (active && generation === outputGeneration && decoded < 6) {
        const time = m._legacy_mpeg_time();
        if (time >= request.target && decoded > 0) break;
        if (!m._legacy_mpeg_next()) break;
        decoded++;
      }
      if (active && generation === outputGeneration && decoded > 0) sendFrame(generation);
      else if (active && generation === outputGeneration) self.postMessage({ type: 'ended', generation });
      if (active && generation === outputGeneration && m._legacy_mpeg_time() + 0.001 < request.target) {
        pending = request;
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    }
  } catch (error) {
    if (generation === outputGeneration) sendFailure(generation, error && error.message);
  } finally {
    busy = false;
    if (pending && active) processRequest();
  }
}

self.onmessage = async function (event) {
  const message = event.data || {};
  if (message.type === 'close') {
    active = false;
    pending = null;
    outputGeneration++;
    if (decoderModule) decoderModule._legacy_mpeg_close();
    self.close();
    return;
  }
  if (message.type === 'open') {
    const generation = ++openGeneration;
    outputGeneration = message.generation >>> 0;
    try {
      const m = await loadDecoder();
      if (generation !== openGeneration) return;
      const bytes = new Uint8Array(message.bytes);
      if (bytes.byteLength > 16 * 1024 * 1024) throw new Error('legacy MPEG input exceeds 16 MiB limit');
      const ptr = m._malloc(bytes.byteLength);
      m.HEAPU8.set(bytes, ptr);
      const opened = m._legacy_mpeg_open(ptr, bytes.byteLength);
      m._free(ptr);
      if (!opened) throw new Error('unsupported or malformed MPEG-1 Program Stream');
      const width = m._legacy_mpeg_width(), height = m._legacy_mpeg_height();
      active = true;
      self.postMessage({ type: 'ready', generation: outputGeneration, width, height,
        duration: m._legacy_mpeg_duration(), framerate: m._legacy_mpeg_framerate() });
      if (m._legacy_mpeg_next()) sendFrame(outputGeneration);
      return;
    } catch (error) {
      if (generation === openGeneration) sendFailure(outputGeneration, error && error.message);
      return;
    }
  }
  if (message.type === 'request' && active) {
    const generation = message.generation >>> 0;
    if (generation < outputGeneration) return;
    outputGeneration = generation;
    pending = { target: Math.max(0, Number(message.target) || 0), seek: !!message.seek, generation };
    processRequest();
  }
};
