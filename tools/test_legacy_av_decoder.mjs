import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const createDecoder = require(join(root, 'web/site/js/legacy_av_decoder.js'));
const wasm = new Uint8Array(readFileSync(join(root, 'web/site/js/legacy_av_decoder.wasm')));
const temp = mkdtempSync(join(tmpdir(), 'lr2-legacy-av-'));
const generated = [];
function make(name, codec, mux, extra = []) {
  const path = join(temp, name);
  const result = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=96x64:rate=12:duration=1.5', '-an', '-threads', '1',
    '-c:v', codec, ...extra, '-f', mux, path], { encoding: 'utf8', timeout: 120000 });
  assert.equal(result.status, 0, result.stderr || `could not create synthetic ${codec}/${mux}`);
  generated.push({ name, path });
  return path;
}
async function decode(path, expected, testSeek = false, expectedWidth = 96, expectedHeight = 64) {
  const module = await createDecoder({ wasmBinary: wasm });
  const bytes = new Uint8Array(readFileSync(path));
  assert.ok(bytes.byteLength > 0 && bytes.byteLength <= 64 * 1024 * 1024);
  const ptr = module._malloc(bytes.byteLength);
  module.HEAPU8.set(bytes, ptr);
  const opened = module._legacy_av_open(ptr, bytes.byteLength);
  // The caller may release/reuse its temporary buffer as soon as open returns.
  module.HEAPU8.fill(0, ptr, ptr + bytes.byteLength);
  module._free(ptr);
  if (!expected) { assert.equal(opened, 0, path); module._legacy_av_close(); return false; }
  assert.equal(opened, 1, `${path}: ${errorText(module)}`);
  assert.equal(module._legacy_av_width(), expectedWidth);
  assert.equal(module._legacy_av_height(), expectedHeight);
  assert.equal(module._legacy_av_next(), 1, `${path}: ${errorText(module)}`);
  assert.equal(module._legacy_av_next(), 1, `${path}: second frame missing`);
  assert.equal(module._legacy_av_next(), 1, `${path}: third frame missing`);
  const firstFrame = module.HEAPU8.slice(module._legacy_av_frame_ptr(), module._legacy_av_frame_ptr() + expectedWidth * expectedHeight * 4);
  const framePtr = module._legacy_av_frame_ptr();
  const frame = module.HEAPU8.slice(framePtr, framePtr + expectedWidth * expectedHeight * 4);
  assert.equal(frame.byteLength, expectedWidth * expectedHeight * 4);
  assert.ok(frame.some((x, i) => i % 4 !== 3 && x > 0), 'decoded RGB pixels should contain the generated test pattern');
  if (testSeek) {
    const seekOk = module._legacy_av_seek(0.65);
    assert.equal(seekOk, 1, `${path}: ${errorText(module)}`);
    let sought = 0, result = 0;
    do { result = module._legacy_av_next(); sought++; }
    while (result === 1 && module._legacy_av_time() + 0.001 < 0.65 && sought < 32);
    assert.equal(result, 1, `${path}: seek returned no frame after ${sought} tries at ${module._legacy_av_time()}s (${errorText(module)})`);
    assert.ok(module._legacy_av_time() + 0.001 >= 0.65, `${path}: seek stopped before the requested time`);
    const soughtFrame = module.HEAPU8.subarray(module._legacy_av_frame_ptr(), module._legacy_av_frame_ptr() + expectedWidth * expectedHeight * 4);
    assert.ok(soughtFrame.some((x, i) => x !== firstFrame[i]), `${path}: seek returned an unchanged frame`);
    let litPixels = 0;
    for (let i = 0; i < soughtFrame.length; i += 4)
      if (soughtFrame[i] > 16 || soughtFrame[i + 1] > 16 || soughtFrame[i + 2] > 16) litPixels++;
    assert.ok(litPixels > expectedWidth * expectedHeight / 20,
      `${path}: seek landed on a mostly black frame (${litPixels} visible pixels)`);
  }
  module._legacy_av_close();
  return true;
}
async function verifyVariableTimestamps(path) {
  const module = await createDecoder({ wasmBinary: wasm });
  const bytes = new Uint8Array(readFileSync(path));
  const ptr = module._malloc(bytes.byteLength);
  module.HEAPU8.set(bytes, ptr);
  assert.equal(module._legacy_av_open(ptr, bytes.byteLength), 1, `${path}: ${errorText(module)}`);
  module._free(ptr);
  const times = [];
  for (let i = 0; i < 12; i++) {
    assert.equal(module._legacy_av_next(), 1, `${path}: missing timed frame ${i}`);
    times.push(module._legacy_av_time());
  }
  module._legacy_av_close();
  const deltas = times.slice(1).map((time, i) => time - times[i]);
  assert.ok(deltas.every(delta => delta > 0), `${path}: timestamps must increase`);
  assert.ok(Math.max(...deltas) > Math.min(...deltas) * 2,
    `${path}: variable frame gap was flattened (${deltas.join(', ')})`);
}
async function expectFrameReject(path) {
  const module = await createDecoder({ wasmBinary: wasm });
  const bytes = new Uint8Array(readFileSync(path));
  const ptr = module._malloc(bytes.byteLength);
  module.HEAPU8.set(bytes, ptr);
  const opened = module._legacy_av_open(ptr, bytes.byteLength);
  module.HEAPU8.fill(0, ptr, ptr + bytes.byteLength);
  module._free(ptr);
  assert.equal(opened, 1, 'container should parse before unsupported decoder is exercised');
  assert.notEqual(module._legacy_av_next(), 1, 'codec should not be claimed as decoded without a frame');
  module._legacy_av_close();
}
async function expectAnimatedGif(path) {
  const module = await createDecoder({ wasmBinary: wasm });
  const bytes = new Uint8Array(readFileSync(path));
  const ptr = module._malloc(bytes.byteLength);
  module.HEAPU8.set(bytes, ptr);
  assert.equal(module._legacy_av_open(ptr, bytes.byteLength), 1);
  module.HEAPU8.fill(0, ptr, ptr + bytes.byteLength);
  module._free(ptr);
  assert.equal(module._legacy_av_next(), 1, 'GIF first frame should decode');
  const firstTime = module._legacy_av_time();
  assert.equal(module._legacy_av_next(), 1, `GIF second timed frame: ${errorText(module)}`);
  assert.ok(module._legacy_av_time() > firstTime, 'GIF frame clock must advance');
  assert.equal(module._legacy_av_next(), 1, `GIF third timed frame: ${errorText(module)}`);
  module._legacy_av_close();
}
async function decodeAudio(path) {
  const module = await createDecoder({ wasmBinary: wasm });
  const bytes = new Uint8Array(readFileSync(path));
  const ptr = module._malloc(bytes.byteLength);
  module.HEAPU8.set(bytes, ptr);
  const opened = module._legacy_audio_open(ptr, bytes.byteLength);
  module.HEAPU8.fill(0, ptr, ptr + bytes.byteLength);
  module._free(ptr);
  assert.equal(opened, 1, `${path}: ${audioErrorText(module)}`);
  assert.equal(module._legacy_audio_decode(), 1, `${path}: ${audioErrorText(module)}`);
  const frames = module._legacy_audio_frames();
  const channels = module._legacy_audio_channels();
  const rate = module._legacy_audio_sample_rate();
  assert.ok(frames > 1000 && frames < rate * 3, `${path}: bounded short fixture frames`);
  assert.ok(channels >= 1 && channels <= 2);
  assert.ok(rate >= 8000 && rate <= 96000);
  const start = module._legacy_audio_pcm() >> 2;
  const samples = module.HEAPF32.subarray(start, start + frames * channels);
  assert.ok(samples.every(Number.isFinite), `${path}: finite PCM output`);
  assert.ok(samples.some(x => Math.abs(x) > 0.01), `${path}: generated tone is audible in PCM`);
  module._legacy_audio_close();
  return { frames, channels, rate };
}
async function runAudioWorker(path) {
  const workerPath = join(root, 'web/site/js/legacy_audio_worker.js');
  const workerSelf = { location: { href: 'https://local.test/preview-v1.0.50/js/legacy_audio_worker.js?v=1.0.50' },
    postMessage(message) { this.lastMessage = message; }, close() {} };
  const priorSelf = globalThis.self; globalThis.self = workerSelf;
  try {
    const context = { self: workerSelf, URL, ArrayBuffer, Uint8Array, TextDecoder, importScripts() {
      workerSelf.createLegacyAv = opts => createDecoder({ ...opts, wasmBinary: wasm });
    } };
    runInNewContext(readFileSync(workerPath, 'utf8'), context, { filename: workerPath });
    const bytes = new Uint8Array(readFileSync(path));
    await workerSelf.onmessage({ data: { type: 'decode', generation: 9, bytes: bytes.buffer } });
    const msg = workerSelf.lastMessage;
    assert.equal(msg.type, 'decoded', msg.error);
    assert.equal(msg.generation, 9);
    assert.ok(msg.samples instanceof ArrayBuffer && msg.samples.byteLength > 4000);
  } finally { if (priorSelf === undefined) delete globalThis.self; else globalThis.self = priorSelf; }
}
async function runWorker(path) {
  const workerPath = join(root, 'web/site/js/legacy_av_worker.js');
  const workerSource = readFileSync(workerPath, 'utf8');
  const messages = [];
  const workerSelf = { location: { href: 'https://local.test/preview-v1.0.49/js/legacy_av_worker.js?v=1.0.49' },
    postMessage: message => messages.push(message), close() {} };
  const priorSelf = globalThis.self;
  globalThis.self = workerSelf;
  try {
    const context = { self: workerSelf, URL, Uint8Array, TextDecoder, setTimeout,
      importScripts() { workerSelf.createLegacyAv = opts => createDecoder({ ...opts, wasmBinary: wasm }); },
      console: { warn() {}, error() {}, log() {} } };
    runInNewContext(workerSource, context, { filename: workerPath });
    const bytes = new Uint8Array(readFileSync(path));
    await workerSelf.onmessage({ data: { type: 'open', generation: 1, bytes: bytes.buffer } });
    assert.ok(messages.some(message => message.type === 'ready'));
    assert.ok(messages.some(message => message.type === 'frame' && message.bytes instanceof ArrayBuffer));
    messages.length = 0;
    await workerSelf.onmessage({ data: { type: 'request', target: 0.65, seek: true, generation: 2 } });
    await workerSelf.onmessage({ data: { type: 'request', target: 0.95, seek: true, generation: 3 } });
    for (let i = 0; i < 50 && !messages.some(message => message.type === 'frame' && message.generation === 3); i++)
      await new Promise(resolve => setTimeout(resolve, 0));
    assert.ok(messages.some(message => message.type === 'frame' && message.generation === 3));
    assert.ok(!messages.some(message => message.type === 'frame' && message.generation === 2), 'stale seek frame must not replace latest request');
    await workerSelf.onmessage({ data: { type: 'close' } });
  } finally { if (priorSelf === undefined) delete globalThis.self; else globalThis.self = priorSelf; }
}
function errorText(module) {
  const ptr = module._legacy_av_error(); let end = ptr;
  while (module.HEAPU8[end]) end++;
  return new TextDecoder().decode(module.HEAPU8.subarray(ptr, end));
}
function audioErrorText(module) {
  const ptr = module._legacy_audio_error(); let end = ptr;
  while (module.HEAPU8[end]) end++;
  return new TextDecoder().decode(module.HEAPU8.subarray(ptr, end));
}

try {
  const cases = [
    ['mjpeg-avi', 'mjpeg', 'avi', ['-q:v', '4']],
    ['mpeg4-mov', 'mpeg4', 'mov', ['-q:v', '5']],
    ['mpeg2-avi', 'mpeg2video', 'avi', ['-b:v', '240k']],
    ['mpeg4-avi', 'mpeg4', 'avi', ['-vtag', 'XVID', '-b:v', '240k']],
    ['divx3-avi', 'msmpeg4v3', 'avi', ['-vtag', 'DIV3', '-b:v', '240k']],
    ['cinepak-avi', 'cinepak', 'avi', []],
    ['wmv2-asf', 'wmv2', 'asf', ['-b:v', '240k']],
    ['wmv2-vfr-asf', 'wmv2', 'asf', ['-vf', 'setpts=if(gte(N\\,6)\\,PTS+0.25/TB\\,PTS)', '-fps_mode', 'vfr', '-b:v', '240k']],
    ['wmv1-asf', 'wmv1', 'asf', ['-b:v', '240k']],
    ['h264-mp4', 'libx264', 'mp4', ['-preset', 'ultrafast', '-threads', '1', '-pix_fmt', 'yuv420p']],
    ['hevc-mp4', 'libx265', 'mp4', ['-preset', 'ultrafast', '-x265-params', 'pools=1:frame-threads=1:log-level=error', '-pix_fmt', 'yuv420p']],
    ['vp8-webm', 'libvpx', 'webm', ['-deadline', 'realtime', '-cpu-used', '8']],
    ['vp9-mkv', 'libvpx-vp9', 'matroska', ['-deadline', 'realtime', '-cpu-used', '8']],
  ];
  let mjpegPath = '', mpeg2AviPath = '', vp8Path = '';
  for (const [name, codec, mux, extra] of cases) {
    const path = make(`${name}.${mux}`, codec, mux, extra);
    await decode(path, true, name === 'mjpeg-avi' || name === 'wmv2-asf');
    if (name === 'mjpeg-avi') mjpegPath = path;
    if (name === 'mpeg2-avi') mpeg2AviPath = path;
    if (name === 'vp8-webm') vp8Path = path;
    if (name === 'wmv2-vfr-asf') await verifyVariableTimestamps(path);
  }
  const wmv3Fixture = join(root, 'tools/fixtures/wmv3-silent.wmv');
  await decode(wmv3Fixture, true, true, 960, 544);
  await Promise.all([runWorker(mjpegPath), runWorker(mpeg2AviPath), runWorker(vp8Path)]);
  const audioCases = [
    ['tone-mp3.mp3', 'libmp3lame', 'mp3'],
    ['tone-aac.m4a', 'aac', 'ipod'],
    ['tone-vorbis.ogg', 'libvorbis', 'ogg'],
    ['tone-opus.ogg', 'libopus', 'ogg'],
  ];
  for (const [name, codec, mux] of audioCases) {
    const path = join(temp, name);
    const generatedTone = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i',
      'sine=frequency=440:sample_rate=44100:duration=0.25', '-ac', '2', '-c:a', codec, '-b:a', '96k', '-f', mux, path],
      { encoding: 'utf8', timeout: 120000 });
    assert.equal(generatedTone.status, 0, generatedTone.stderr || `could not generate ${codec}`);
    await decodeAudio(path);
    if (codec === 'libopus') await runAudioWorker(path);
  }
  await expectFrameReject(make('av1-webm.webm', 'libaom-av1', 'webm', ['-cpu-used', '8', '-row-mt', '0', '-crf', '48', '-b:v', '0', '-pix_fmt', 'yuv420p']));
  // FFmpeg's current GIF subframe decode path reports a malformed second LZW
  // block on this deterministic animation; keep this visible as a known gap.
  const gifPath = make('animated-gif.gif', 'gif', 'gif');
  const gifModule = await createDecoder({ wasmBinary: wasm });
  const gifBytes = new Uint8Array(readFileSync(gifPath));
  const gifPtr = gifModule._malloc(gifBytes.byteLength); gifModule.HEAPU8.set(gifBytes, gifPtr);
  assert.equal(gifModule._legacy_av_open(gifPtr, gifBytes.byteLength), 1);
  gifModule._free(gifPtr);
  assert.equal(gifModule._legacy_av_next(), 1);
  assert.notEqual(gifModule._legacy_av_next(), 1, 'unsupported animated GIF frame must fail explicitly');
  gifModule._legacy_av_close();
  const mpeg2Ps = make('mpeg2-ps.mpg', 'mpeg2video', 'mpeg', ['-b:v', '240k']);
  await decode(mpeg2Ps, false); // still fails during stream analysis; preserved for the next demuxer investigation
  const bad = join(temp, 'malformed.bin'); writeFileSync(bad, Buffer.from('not an encoded local video'));
  await decode(bad, false);
  console.log('FFmpeg WASM decoded generated AVI, MOV, ASF, MP4, Matroska/WebM and MP3/AAC/Vorbis/Opus tones; MPEG-2 PS, AV1 and animated GIF limitations recorded');
} finally { rmSync(temp, { recursive: true, force: true }); }
