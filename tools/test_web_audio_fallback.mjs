import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext } from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'lr2-audio-fallback-'));
try {
  const cpp = join(root, 'tools/test_web_audio_fallback.cpp');
  const binary = join(dir, 'fallback-test');
  const compile = spawnSync('g++', ['-std=c++23', '-O2', '-I' + join(root, 'web/platform/third_party'), cpp,
    join(root, 'web/platform/src/web_audio_fallback.cpp'), '-o', binary], { encoding: 'utf8', timeout: 120000 });
  assert.equal(compile.status, 0, compile.stderr || compile.stdout);

  const formats = [
    ['wav-pcm.wav', 'pcm_s16le', 'WAV/PCM', []],
    ['wav-ms-adpcm.wav', 'adpcm_ms', 'WAV/MS-ADPCM', []],
    ['wav-ima-adpcm.wav', 'adpcm_ima_wav', 'WAV/IMA-ADPCM', []],
    ['tone.flac', 'flac', 'FLAC', []],
    ['tone.ogg', 'flac', 'FLAC', ['-f', 'ogg']],
  ];
  for (const [file, codec, expected, containerArgs] of formats) {
    const out = join(dir, file);
    const generated = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i',
      'sine=frequency=440:sample_rate=48000:duration=1.0', '-ac', '2', '-c:a', codec, ...containerArgs, out], { encoding: 'utf8', timeout: 120000 });
    assert.equal(generated.status, 0, generated.stderr || `ffmpeg could not generate ${codec}`);
    const result = spawnSync(binary, [out, expected], { encoding: 'utf8', timeout: 120000 });
    assert.equal(result.status, 0, result.stderr || result.stdout || `${expected} decode failed`);
  }
  const malformed = join(dir, 'malformed.bin');
  writeFileSync(malformed, Buffer.from('generated-not-audio'));
  const rejected = spawnSync(binary, [malformed, 'reject'], { encoding: 'utf8' });
  assert.equal(rejected.status, 0, rejected.stderr || 'malformed input was not rejected');
  const oversized = join(dir, 'oversized.wav');
  const largeHeader = Buffer.alloc(64 * 1024 * 1024 + 1);
  largeHeader.write('RIFF');
  largeHeader.write('WAVE', 8);
  writeFileSync(oversized, largeHeader);
  const capped = spawnSync(binary, [oversized, 'oversize'], { encoding: 'utf8', timeout: 120000 });
  assert.equal(capped.status, 0, capped.stderr || 'oversized input was not rejected by byte cap');

  // Exercise the actual production audio.js decodePcm method with a mocked
  // AudioContext and assert interleaved samples are deinterleaved correctly.
  const buffers = [];
  class FakeAudioContext {
    constructor() { this.state = 'running'; this.currentTime = 0; this.destination = {}; }
    async decodeAudioData() { throw new Error('mock browser codec rejection'); }
    createGain() { return { gain: { value: 1 }, connect() {} }; }
    createBuffer(channels, frames, sampleRate) {
      const planes = Array.from({ length: channels }, () => new Float32Array(frames));
      const b = { duration: frames / sampleRate, sampleRate, numberOfChannels: channels,
        getChannelData: (i) => planes[i], planes };
      buffers.push(b); return b;
    }
  }
  const listeners = [];
  const timerCalls = [];
  const workerUrls = [];
  class FakeWorker {
    constructor(url) { workerUrls.push(String(url)); }
    postMessage() {
      const samples = new Float32Array([0.25, -0.25, 0.5, -0.5]);
      this.onmessage({ data: { type: 'decoded', generation: 1, frames: 2, channels: 2, sampleRate: 48000,
        samples: samples.buffer } });
    }
    terminate() { this.terminated = true; }
  }
  const window = { AudioContext: FakeAudioContext, Worker: FakeWorker, URL, addEventListener: (...args) => listeners.push(args) };
  const document = { addEventListener() {}, hidden: false, baseURI: 'https://local.test/preview-v1.0.50/' };
  const context = createContext({ window, document, console, Float32Array, Map, Math, Number, Promise, URL, Worker: FakeWorker, ArrayBuffer,
    setTimeout: (fn, ms) => { if (ms === 0) { timerCalls.push(1); fn(); } return 1; }, clearTimeout() {} });
  context.globalThis = context;
  context.window.window = window;
  context.window.document = document;
  context.globalThis.window = window;
  context.globalThis.document = document;
  context.globalThis.console = console;
  const audioSource = readFileSync(join(root, 'web/site/js/audio.js'), 'utf8');
  (await import('node:vm')).runInContext(audioSource, context);
  const bridge = context.__lr2Audio;
  const id = await bridge.decodePcm(new Float32Array([0.1, -0.2, 0.3, -0.4]), 2, 2, 48000);
  assert.ok(id > 0);
  assert.equal(bridge.bufferDurationMs(id), 2 / 48000 * 1000);
  assert.ok(Math.abs(buffers[0].planes[0][0] - 0.1) < 1e-6);
  assert.ok(Math.abs(buffers[0].planes[0][1] - 0.3) < 1e-6);
  assert.ok(Math.abs(buffers[0].planes[1][0] + 0.2) < 1e-6);
  assert.ok(Math.abs(buffers[0].planes[1][1] + 0.4) < 1e-6);
  const fallbackId = await bridge.decode(new ArrayBuffer(16));
  assert.ok(fallbackId > 0, 'browser decode rejection should invoke FFmpeg worker and feed PCM to Web Audio');
  assert.equal(workerUrls[0], 'https://local.test/preview-v1.0.50/js/legacy_audio_worker.js?v=1.0.56');
  assert.ok(Math.abs(buffers[1].planes[0][1] - 0.5) < 1e-6);
  assert.equal(await bridge.decodePcm(new Float32Array(2), 1, 3, 48000), -1);
  assert.equal(await bridge.decodePcm(new Float32Array(2), 8 * 1024 * 1024 + 1, 1, 48000), -1);
  const largeSamples = new Float32Array(40000 * 2);
  for (let i = 0; i < largeSamples.length; i++) largeSamples[i] = (i % 13) / 13;
  const largeId = await bridge.decodePcm(largeSamples, 40000, 2, 48000);
  assert.ok(largeId > 0);
  assert.equal(timerCalls.length, 1, 'large PCM bridge yields between bounded copy chunks');
  console.log('Audio fallback tests passed (PCM, MS-ADPCM, IMA-ADPCM, FLAC, malformed input, bounded async Web Audio bridge)');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
