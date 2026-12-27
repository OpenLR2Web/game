import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const createApi = require(join(root, 'web/site/js/movie.js'));

class FakeVideo {
  constructor(mpegHint = false) { this.mpegHint = mpegHint; this.events = new Map(); this.readyState = 0; this.videoWidth = 0; this.videoHeight = 0; this.duration = 2; this.currentTime = 0; this.volume = 1; this.error = null; this.plays = 0; this.pauses = 0; this.removed = false; }
  canPlayType(mime) { return mime === 'video/webm' || mime === 'video/mp4' || (mime === 'video/mpeg' && this.mpegHint) ? 'probably' : ''; }
  addEventListener(name, fn) { if (!this.events.has(name)) this.events.set(name, []); this.events.get(name).push(fn); }
  emit(name) { for (const fn of this.events.get(name) || []) fn(); }
  load() {}
  play() { this.plays++; return Promise.resolve(); }
  pause() { this.pauses++; }
  removeAttribute(name) { if (name === 'src') this.removed = true; }
  set src(v) { this._src = v; }
  get src() { return this._src; }
}

function makeEnv(overrides = {}) {
  const videos = [];
  const revoked = [];
  const workers = [];
  class BlobMock { constructor(parts, opts) { this.parts = parts; this.type = opts.type; } }
  class WorkerMock {
    constructor(url) { this.url = url; this.messages = []; this.terminated = false; workers.push(this); }
    postMessage(message) { this.messages.push(message); }
    terminate() { this.terminated = true; }
    emit(data) { if (this.onmessage) this.onmessage({ data }); }
  }
  const env = { document: { createElement: (tag) => { assert.equal(tag, 'video'); const v = new FakeVideo(!!overrides.mpegHint); videos.push(v); return v; } },
    URL: { createObjectURL: () => 'blob:local-' + videos.length, revokeObjectURL: (u) => revoked.push(u) }, Blob: BlobMock,
    Worker: WorkerMock, legacyWorkerUrl: 'js/legacy_mpeg_worker.js?v=1.0.49', legacyAvWorkerUrl: 'js/legacy_av_worker.js?v=1.0.49', performance: { now: () => overrides.now ? overrides.now() : 1000 },
    maxFileBytes: 64, maxActiveBytes: 128, maxPixelsPerMovie: 16, maxActivePixels: 32, maxMovies: 4, maxLegacyWorkers: 3, ...overrides };
  return { api: createApi(env), videos, revoked, workers };
}

// An unsupported browser/container hint falls through to the same local AV
// worker before any network URL or remote decoder is considered.
{
  const { api, workers } = makeEnv();
  const result = api.create(new Uint8Array([0x52, 0x49, 0x46, 0x46]), 'video/x-msvideo');
  assert.ok(result.id > 0);
  assert.equal(workers.length, 1);
  assert.equal(workers[0].url, 'js/legacy_av_worker.js?v=1.0.49');
  assert.equal(workers[0].messages[0].type, 'open');
  api.release(result.id);
}

// Per-worker caps prevent a pile of unsupported-container fallbacks from
// reserving unbounded WASM heaps while still allowing parallel BGA layers.
{
  const { api } = makeEnv({ maxLegacyWorkers: 1 });
  const first = api.create(new Uint8Array([0x52, 0x49, 0x46, 0x46]), 'video/x-msvideo');
  const second = api.create(new Uint8Array([0x52, 0x49, 0x46, 0x46]), 'video/x-msvideo');
  assert.ok(first.id > 0);
  assert.equal(second.id, 0);
  api.release(first.id);
}

// MPEG Program Streams retain the small v1.0.48 decoder as a fallback when
// the general FFmpeg demuxer rejects the container. The native handle is kept.
{
  const { api, workers } = makeEnv();
  const result = api.create(new Uint8Array([0, 0, 1, 0xba, 1, 2, 3, 4]), 'video/mpeg');
  const handle = result.id;
  assert.equal(workers.length, 1);
  workers[0].emit({ type: 'failed', generation: 1, message: 'program stream not recognized' });
  assert.equal(workers.length, 2);
  assert.equal(workers[0].terminated, true);
  assert.equal(workers[1].url, 'js/legacy_mpeg_worker.js?v=1.0.49');
  assert.equal(api.info(handle).state, 'loading');
  api.release(handle);
}

// canPlayType is advisory. If a browser advertises MPEG but then rejects the
// bytes, the same native handle is retried by the local worker fallback.
{
  const { api, videos, workers, revoked } = makeEnv({ mpegHint: true });
  const result = api.create(new Uint8Array([0, 0, 1, 0xba, 1, 2, 3, 4]), 'video/mpeg');
  assert.ok(result.id > 0);
  assert.equal(workers.length, 0);
  videos[0].error = { code: 3 };
  videos[0].emit('error');
  assert.equal(workers.length, 1);
  assert.equal(api._stats().count, 1);
  assert.equal(api._stats().activeBytes, 8);
  workers[0].emit({ type: 'ready', generation: 1, width: 2, height: 2, duration: 2, framerate: 24 });
  assert.equal(api.info(result.id).state, 'ready');
  assert.equal(api.release(result.id), true);
  assert.equal(revoked.length, 1);
  assert.deepEqual(api._stats(), { count: 0, activeBytes: 0, activePixels: 0 });
}

// Local-only creation, MIME capability and malformed/oversized input.
{
  const { api, videos } = makeEnv();
  assert.equal(api.create(new Uint8Array(), 'video/webm').id, 0);
  assert.equal(api.create(new Uint8Array(65), 'video/webm').id, 0);
  assert.equal(api.create(new Uint8Array([1]), 'video/avi').id, 0);
  const good = api.create(new Uint8Array([1, 2, 3]), 'video/webm');
  assert.ok(good.id > 0);
  assert.equal(videos[0].muted, true);
  assert.equal(videos[0].loop, false);
  assert.equal(api.info(good.id).state, 'loading');
}

// MPEG Program Stream fallback is a worker-backed independent handle. It keeps
// per-handle clocks, rejects stale generations after seek, uploads RGBA bytes,
// and terminates its worker and releases decoded-pixel accounting on teardown.
{
  let clock = 1000;
  const { api, workers } = makeEnv({ now: () => clock });
  const result = api.create(new Uint8Array([0, 0, 1, 0xba, 1, 2, 3, 4]), 'video/mpeg');
  assert.ok(result.id > 0);
  const [worker] = workers;
  assert.equal(worker.url, 'js/legacy_av_worker.js?v=1.0.49');
  assert.equal(worker.messages[0].type, 'open');
  assert.equal(worker.messages[0].bytes.byteLength, 8);
  worker.emit({ type: 'ready', generation: 1, width: 2, height: 2, duration: 2, framerate: 24 });
  worker.emit({ type: 'frame', generation: 1, width: 2, height: 2, time: 0, bytes: new Uint8Array(16).fill(9).buffer });
  assert.equal(api.info(result.id).state, 'ready');
  assert.equal(api.play(result.id, 1), true);
  assert.equal(worker.messages.at(-1).type, 'request');
  clock += 500;
  assert.equal(api.seek(result.id, 500), true);
  const seekRequest = worker.messages.at(-1);
  assert.equal(seekRequest.seek, true);
  assert.equal(seekRequest.target, 0.5);
  worker.emit({ type: 'frame', generation: 1, width: 2, height: 2, time: 0, bytes: new Uint8Array(16).fill(1).buffer });
  assert.equal(api.info(result.id).currentTime, 0.5);
  worker.emit({ type: 'frame', generation: seekRequest.generation, width: 2, height: 2, time: 0.5,
    bytes: new Uint8Array(16).fill(7).buffer });
  const calls = [];
  const gl = { TEXTURE_2D: 1, UNPACK_FLIP_Y_WEBGL: 2, RGBA: 3, UNSIGNED_BYTE: 4,
    bindTexture() {}, pixelStorei() {}, texImage2D: (...args) => calls.push(args), texSubImage2D: (...args) => calls.push(args) };
  assert.equal(api.upload(result.id, gl, 'legacy-tex'), true);
  assert.equal(calls[0].at(-1)[0], 7);
  assert.equal(api.rate(result.id, 2), true);
  clock += 250;
  assert.ok(api.info(result.id).currentTime > 0.99 && api.info(result.id).currentTime < 1.01);
  assert.equal(api.pause(result.id), true);
  assert.equal(api.release(result.id), true);
  assert.equal(worker.terminated, true);
  assert.deepEqual(api._stats(), { count: 0, activeBytes: 0, activePixels: 0 });
}

// Independent simultaneous base/layer decoders; native loop/normal, pause,
// seek, playback rate, and per-texture frame upload use the production API.
{
  const { api, videos, revoked } = makeEnv();
  const base = api.create(new Uint8Array([1, 2]), 'video/webm').id;
  const layer = api.create(new Uint8Array([3, 4]), 'video/mp4').id;
  const [v0, v1] = videos;
  for (const v of videos) { v.videoWidth = 4; v.videoHeight = 3; v.readyState = 2; v.emit('loadedmetadata'); }
  assert.equal(api.play(base, 1), true); assert.equal(v0.loop, true);
  assert.equal(api.play(layer, 3), true); assert.equal(v1.loop, false);
  assert.equal(api.play(base, 0), false);
  assert.equal(api.pause(layer), true); assert.equal(v1.pauses, 1);
  assert.equal(api.seek(base, 9900), true); assert.equal(v0.currentTime, 1.999);
  assert.equal(api.rate(base, 9), true); assert.equal(v0.playbackRate, 4);
  assert.equal(api.volume(layer, 128), true); assert.ok(Math.abs(v1.volume - 128 / 255) < 1e-9); assert.equal(v1.muted, false);
  const uploads = [];
  const gl = { TEXTURE_2D: 1, UNPACK_FLIP_Y_WEBGL: 2, RGBA: 3, UNSIGNED_BYTE: 4,
    bindTexture: (t, tex) => uploads.push(['bind', tex]), pixelStorei: () => {},
    texImage2D: (...args) => uploads.push(['image', args.at(-1)]),
    texSubImage2D: (...args) => uploads.push(['sub', args.at(-1)]) };
  assert.equal(api.upload(base, gl, 'base-tex'), true);
  assert.equal(api.upload(layer, gl, 'layer-tex'), true);
  assert.deepEqual(uploads.filter(x => x[0] === 'bind').map(x => x[1]), ['base-tex', 'layer-tex']);
  assert.equal(api.upload(base, gl, 'base-tex'), false); // no new decoded frame
  v0.currentTime = 0.5;
  assert.equal(api.upload(base, gl, 'base-tex'), true);
  assert.equal(uploads.at(-1)[0], 'sub');
  assert.equal(api.release(base), true); assert.equal(api.release(layer), true);
  assert.equal(api._stats().count, 0); assert.equal(revoked.length, 2);
}

// Pending seek, malformed decode, dimension/aggregate caps, and late metadata
// after release cannot resurrect state or leak accounting.
{
  const { api, videos } = makeEnv({ maxPixelsPerMovie: 16, maxActivePixels: 20, legacyAvWorkerUrl: '' });
  const first = api.create(new Uint8Array([1]), 'video/webm').id;
  assert.equal(api.seek(first, 500), true);
  videos[0].videoWidth = 4; videos[0].videoHeight = 4; videos[0].readyState = 1; videos[0].emit('loadedmetadata');
  assert.equal(videos[0].currentTime, 0.5);
  const second = api.create(new Uint8Array([2]), 'video/webm').id;
  videos[1].videoWidth = 5; videos[1].videoHeight = 5; videos[1].emit('loadedmetadata');
  assert.equal(api.info(second).state, 'failed');
  api.release(first);
  videos[0].emit('loadedmetadata');
  assert.equal(api._stats().activePixels, 0);
  const broken = api.create(new Uint8Array([3]), 'video/webm').id;
  videos[2].error = { code: 3 }; videos[2].emit('error');
  assert.equal(api.info(broken).state, 'failed');
  assert.match(api.info(broken).error, /worker is unavailable/);
  api.release(broken); api.release(second);
  assert.deepEqual(api._stats(), { count: 0, activeBytes: 0, activePixels: 0 });
}

// Active encoded-byte and decoder-count limits are enforced before object URL
// allocation. Releasing a decoder returns its budget for the next BGA handle.
{
  const { api, videos, revoked } = makeEnv({ maxFileBytes: 8, maxActiveBytes: 5, maxMovies: 2 });
  const first = api.create(new Uint8Array([1, 2, 3]), 'video/webm').id;
  assert.ok(first > 0);
  assert.equal(api.create(new Uint8Array([4, 5, 6]), 'video/webm').id, 0);
  assert.equal(api.create(new Uint8Array([7, 8, 9, 10, 11, 12, 13, 14, 15]), 'video/webm').id, 0);
  api.release(first);
  const second = api.create(new Uint8Array([4, 5, 6]), 'video/webm').id;
  const third = api.create(new Uint8Array([7]), 'video/webm').id;
  assert.ok(second > 0 && third > 0);
  assert.equal(api.create(new Uint8Array([8]), 'video/webm').id, 0);
  assert.equal(videos.length, 3); assert.equal(revoked.length, 1);
  api.release(second); api.release(third);
  assert.equal(api._stats().activeBytes, 0);
}

// Compile the exact native validation helper used by dxlib_web.cpp.
{
  const dir = mkdtempSync(join(tmpdir(), 'lr2-movie-state-'));
  try {
    const bin = join(dir, 'test');
    const compile = spawnSync('g++', ['-std=c++17', join(root, 'tools/test_web_movie_state.cpp'), '-o', bin], { encoding: 'utf8' });
    assert.equal(compile.status, 0, compile.stderr || compile.stdout);
    const run = spawnSync(bin, [], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr || run.stdout);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
console.log('Web movie bridge unit tests passed');
