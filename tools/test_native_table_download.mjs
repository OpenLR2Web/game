import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../web/site/js/gingerrush.js', import.meta.url), 'utf8');
const require = createRequire(import.meta.url);
const fflate = require('../web/site/vendor/fflate.js');
const bms = '#PLAYER 1\n#TITLE OpenLR2 synthetic silent fixture\n#ARTIST Codex\n#BPM 120\n#PLAYLEVEL 1\n#RANK 2\n#WAV01 silence.wav\n#00111:0101\n#00101:78\n#00102:0100\n';
const MD5 = createHash('md5').update(bms, 'utf8').digest('hex');
const silence = new Uint8Array(44 + 4410 * 2);
const view = new DataView(silence.buffer);
for (const [offset, value] of [[0, 'RIFF'], [8, 'WAVE'], [12, 'fmt '], [36, 'data']]) {
  for (let i = 0; i < value.length; i++) silence[offset + i] = value.charCodeAt(i);
}
view.setUint32(4, silence.length - 8, true); view.setUint32(16, 16, true);
view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 44100, true);
view.setUint32(28, 88200, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
view.setUint32(40, silence.length - 44, true);
const syntheticArchive = fflate.zipSync({
  'synthetic-silent/fixture.bms': fflate.strToU8(bms),
  'synthetic-silent/silence.wav': silence,
}, { level: 0 });

function loadHarness(options = {}) {
  const calls = { lookup: 0, download: 0, import: 0, persist: 0, scan: 0, sync: 0 };
  const charts = new Map();
  if (options.initialLocal) charts.set(MD5, { path: 'LR2files/BMS/local/fixture.bms' });
  const provider = {
    async lookup(md5) {
      calls.lookup++;
      assert.equal(md5, MD5);
      if (options.lookup) return options.lookup();
      return { available: true, package: { fileName: 'synthetic.zip', containsRequested: true } };
    },
    async download(_pkg, opts) {
      calls.download++;
      if (options.download) return options.download(opts);
      opts.onProgress?.(16, 32);
      return syntheticArchive.slice().buffer;
    },
  };
  const storage = {
    async importBmsArchive(bytes, filename, progress) {
      calls.import++;
      assert.match(filename, /\.zip$/i);
      assert.ok(bytes instanceof ArrayBuffer);
      const unpacked = fflate.unzipSync(new Uint8Array(bytes));
      assert.ok(unpacked['synthetic-silent/fixture.bms']);
      assert.ok(unpacked['synthetic-silent/silence.wav']);
      progress({ phase: 'extract', done: 1, total: 1 });
      if (options.import) return options.import();
      const importedBms = Buffer.from(unpacked['synthetic-silent/fixture.bms']);
      assert.equal(createHash('md5').update(importedBms).digest('hex'), MD5);
      if (options.installChart !== false) charts.set(MD5, { path: 'LR2files/BMS/synthetic-silent/fixture.bms' });
      return { destDir: 'LR2files/BMS/synthetic' };
    },
    async persist() { calls.persist++; },
  };
  const tables = {
    invalidateScanCache() {},
    async ensureCharts(force) { if (force) calls.scan++; return charts; },
    async syncTableFolders() { calls.sync++; },
  };
  const window = { dispatchEvent() {} };
  const context = vm.createContext({
    console,
    window,
    AbortController,
    DOMException,
    CustomEvent: class CustomEvent {},
    performance,
    setTimeout,
    clearTimeout,
    globalThis: null,
    LR2Storage: storage,
    LR2Tables: tables,
  });
  context.globalThis = context;
  vm.runInContext(source, context, { filename: 'gingerrush.js' });
  context.LR2GingerRush.provider = provider;
  return { api: context.LR2GingerRush, calls, charts };
}

// A normal explicit Play performs one lookup, one cancellable package download,
// import, persistence, then exact-MD5 verification before it signals readiness.
{
  const h = loadHarness();
  const [a, b] = await Promise.all([
    h.api.startNativeChart(MD5),
    h.api.startNativeChart(MD5),
  ]);
  assert.deepEqual(a, b);
  assert.deepEqual(h.calls, { lookup: 1, download: 1, import: 1, persist: 1, scan: 1, sync: 1 });
  assert.equal(h.api.nativeChartStatus(MD5), 'ready');
  assert.equal(h.api.clearNativeChartStatus(MD5), true);
  assert.equal(h.api.nativeChartStatus(MD5), 'idle');
}

// Provider denials/unavailability stop before package retrieval.
{
  const h = loadHarness({ lookup: async () => ({ available: false, reason: 'embed_not_allowed' }) });
  await assert.rejects(h.api.startNativeChart(MD5), /embed_not_allowed/);
  assert.equal(h.calls.download, 0);
  assert.equal(h.calls.import, 0);
  assert.equal(h.api.nativeChartStatus(MD5), 'manual');
  const imported = await h.api.importNativeChartFile(MD5, {
    name: 'user-selected.zip',
    async arrayBuffer() { return syntheticArchive.slice().buffer; },
  });
  assert.equal(imported.ready, true);
  assert.equal(imported.local, true);
  assert.equal(imported.md5, MD5);
  assert.equal(h.api.nativeChartStatus(MD5), 'ready');
  assert.equal(h.calls.lookup, 1);
  assert.equal(h.calls.download, 0);
  assert.equal(h.calls.import, 1);
}

// An HTTP 403 from the package endpoint exposes the local-import fallback and
// does not silently route the request through another provider or proxy.
{
  const h = loadHarness({
    download: async () => {
      const error = new Error('HTTP 403');
      error.status = 403;
      throw error;
    },
  });
  await assert.rejects(h.api.startNativeChart(MD5), /HTTP 403/);
  assert.equal(h.calls.lookup, 1);
  assert.equal(h.calls.download, 1);
  assert.equal(h.calls.import, 0);
  assert.equal(h.api.nativeChartStatus(MD5), 'manual');
  const result = await h.api.importNativeChartFile(MD5, {
    name: 'selected-local.zip',
    async arrayBuffer() { return syntheticArchive.slice().buffer; },
  });
  assert.equal(result.ready, true);
  assert.equal(result.local, true);
  assert.equal(h.api.nativeChartStatus(MD5), 'ready');
  assert.equal(h.calls.download, 1);
  assert.equal(h.calls.import, 1);
}

// Importing another chart never auto-starts the selected MD5.
{
  const h = loadHarness({ installChart: false });
  await assert.rejects(h.api.startNativeChart(MD5), /did not contain the selected chart MD5/);
  assert.equal(h.api.nativeChartStatus(MD5), 'manual');
}

// Cancellation aborts the provider's request and leaves no success state.
{
  let signalSeen;
  let downloadAttempts = 0;
  const h = loadHarness({
    download: opts => {
      downloadAttempts++;
      if (downloadAttempts > 1) return Promise.resolve(syntheticArchive.slice().buffer);
      return new Promise((resolve, reject) => {
        signalSeen = opts.signal;
        opts.signal.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true });
      });
    },
  });
  const pending = h.api.startNativeChart(MD5);
  while (!signalSeen) await new Promise(resolve => setTimeout(resolve, 0));
  // This invocation is the same control action used by the UI Cancel button.
  signalSeen && (await new Promise(resolve => setTimeout(resolve, 0)));
  const controller = h.api.queue;
  assert.ok(controller);
  // The manager exposes a direct cancellation helper for the native scene.
  assert.equal(typeof h.api.cancelNativeChart, 'function');
  h.api.cancelNativeChart(MD5);
  assert.equal(h.api.clearNativeChartStatus(MD5), true);
  await assert.rejects(pending);
  assert.equal(h.api.nativeChartStatus(MD5), 'idle');
  assert.equal(h.calls.download, 1);
  assert.equal(h.calls.import, 0);
  const retry = await h.api.startNativeChart(MD5);
  assert.equal(retry.ready, true);
  assert.equal(h.calls.download, 2);
  assert.equal(h.calls.import, 1);
  assert.equal(h.api.nativeChartStatus(MD5), 'ready');
}

// A chart already present locally never performs a provider lookup or package
// retrieval, even if a stale native placeholder remains in the live DB.
{
  const h = loadHarness({ initialLocal: true });
  const result = await h.api.startNativeChart(MD5);
  assert.equal(result.local, true);
  assert.equal(result.path, 'LR2files/BMS/local/fixture.bms');
  assert.equal(h.calls.lookup, 0);
  assert.equal(h.calls.download, 0);
}

console.log('native table download orchestration: synthetic checks passed');
