/* Local-only compressed audio fallback. Decoding runs in a dedicated worker so
 * unsupported AudioContext codecs do not block the native/UI thread. */
let decoderPromise = null;
function decoder() {
  if (!decoderPromise) {
    const url = new URL('legacy_av_decoder.js', self.location.href);
    importScripts(url.href);
    decoderPromise = self.createLegacyAv({ locateFile: name => new URL(name, url).href });
  }
  return decoderPromise;
}
self.onmessage = async event => {
  const message = event.data || {};
  if (message.type !== 'decode' || !(message.bytes instanceof ArrayBuffer)) return;
  const generation = message.generation;
  try {
    const module = await decoder();
    const bytes = new Uint8Array(message.bytes);
    const ptr = module._malloc(bytes.byteLength);
    if (!ptr) throw new Error('could not allocate encoded audio');
    module.HEAPU8.set(bytes, ptr);
    const opened = module._legacy_audio_open(ptr, bytes.byteLength);
    module._free(ptr);
    if (!opened) throw new Error(readError(module));
    const result = module._legacy_audio_decode();
    if (result !== 1) throw new Error(readError(module));
    const frames = module._legacy_audio_frames();
    const channels = module._legacy_audio_channels();
    const sampleRate = module._legacy_audio_sample_rate();
    const start = module._legacy_audio_pcm() >> 2;
    const samples = module.HEAPF32.slice(start, start + frames * channels);
    module._legacy_audio_close();
    self.postMessage({ type: 'decoded', generation, frames, channels, sampleRate, samples: samples.buffer }, [samples.buffer]);
  } catch (error) {
    self.postMessage({ type: 'error', generation, error: String(error && error.message || error) });
  }
};
function readError(module) {
  const ptr = module._legacy_audio_error(); let end = ptr;
  while (module.HEAPU8[end]) end++;
  return new TextDecoder().decode(module.HEAPU8.subarray(ptr, end)) || 'compressed audio decode failed';
}
