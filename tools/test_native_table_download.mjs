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
  const calls = { resolver: 0, lookup: 0, download: 0, import: 0, persist: 0, scan: 0, sync: 0 };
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
    eligiblePublicUrl(value) {
      try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password && url.hostname !== 'localhost' ? url.href : null; }
      catch (_) { return null; }
    },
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
  const fetch = async (url, requestOptions) => {
    calls.resolver++;
    assert.match(url, new RegExp('/download/package/' + MD5 + '$'));
    if (options.resolve) {
      const result = await options.resolve(url, requestOptions);
      if (result && typeof result === 'object' && Number.isInteger(result.status)) {
        const text = result.body || '';
        return {
          ok: result.status >= 200 && result.status < 300,
          status: result.status,
          headers: { get(name) { return name.toLowerCase() === 'content-length' ? String(new TextEncoder().encode(text).length) : null; } },
          async text() { return text; },
        };
      }
      return { ok: true, status: 200, async text() { return result; } };
    }
    return { ok: true, async text() { return JSON.stringify({ fileName: 'synthetic.zip', downloadURL: 'https://pixeldrain.net/u/AbCd1234', songs: [{ md5: MD5 }] }); } };
  };
  const tables = {
    invalidateScanCache() {},
    async ensureCharts(force) { if (force) calls.scan++; return charts; },
    async syncTableFolders() { calls.sync++; },
  };
  const window = { dispatchEvent() {} };
  const local = new Map();
  const context = vm.createContext({
    console,
    window,
    fetch,
    localStorage: { getItem: k => local.get(k) || null, setItem: (k, v) => local.set(k, v), removeItem: k => local.delete(k) },
    AbortController,
    DOMException,
    CustomEvent: class CustomEvent {},
    performance,
    URL, TextEncoder,
    TextDecoder,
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

// Resolver JSON error codes survive the HTTP layer and permanent metadata
// failures do not trigger automatic retries.
{
  const h = loadHarness({ resolve: async () => ({ status: 502, body: JSON.stringify({ error: 'invalid_song_list' }) }) });
  await assert.rejects(h.api.startNativeChart(MD5), /Resolver HTTP 502 \(invalid_song_list\)/);
  assert.equal(h.calls.resolver, 1);
  assert.match(h.api.nativeChartError(MD5), /HTTP 502 \(invalid_song_list\)/);
  assert.equal(h.api.nativeChartStatus(MD5), 'manual');
  assert.equal(h.calls.download, 0);
}

// The Worker's caught metadata transport failure gets one bounded retry.
{
  let attempts = 0;
  const h = loadHarness({ resolve: async () => {
    attempts++;
    if (attempts === 1) return { status: 502, body: JSON.stringify({ error: 'metadata_lookup_failed' }) };
    return JSON.stringify({ fileName: 'synthetic.zip', downloadURL: 'https://pixeldrain.net/u/AbCd1234', songs: [{ md5: MD5 }] });
  } });
  const result = await h.api.startNativeChart(MD5);
  assert.equal(result.pendingLocalImport, true);
  assert.equal(attempts, 2);
  assert.equal(h.api.nativeChartStatus(MD5), 'manual');
  assert.equal(h.calls.download, 0);
}

// A generic upstream gateway failure also gets at most one same-endpoint
// retry; the game never follows another route or requests archive bytes.
{
  let attempts = 0;
  const h = loadHarness({ resolve: async () => {
    attempts++;
    if (attempts === 1) return { status: 502, body: JSON.stringify({ error: 'upstream_unavailable', upstreamStatus: 502 }) };
    return JSON.stringify({ fileName: 'synthetic.zip', downloadURL: 'https://pixeldrain.net/u/AbCd1234', songs: [{ md5: MD5 }] });
  } });
  const result = await h.api.startNativeChart(MD5);
  assert.equal(result.pendingLocalImport, true);
  assert.equal(attempts, 2);
  assert.equal(h.calls.download, 0);
}

// A repeated transport failure stops after one retry and leaves local import
// available. Rate limits and provider/schema errors are never retried.
{
  const h = loadHarness({ resolve: async () => ({ status: 502, body: JSON.stringify({ error: 'metadata_lookup_failed', upstreamStatus: 502 }) }) });
  await assert.rejects(h.api.startNativeChart(MD5), /Resolver HTTP 502; upstream HTTP 502 \(metadata_lookup_failed\)/);
  assert.equal(h.calls.resolver, 2);
  assert.match(h.api.nativeChartError(MD5), /upstream HTTP 502/);
  assert.equal(h.api.nativeChartStatus(MD5), 'manual');
}
{
  const h = loadHarness({ resolve: async () => ({ status: 429, body: JSON.stringify({ error: 'rate_limited' }) }) });
  await assert.rejects(h.api.startNativeChart(MD5), /Resolver HTTP 429 \(rate_limited\)/);
  assert.equal(h.calls.resolver, 1);
}

// Native Play resolves metadata only and opens an ordinary download link. It
// does not fetch the archive; local import verifies the exact selected MD5.
{
  const h = loadHarness();
  const result = await h.api.startNativeChart(MD5);
  assert.equal(result.pendingLocalImport, true);
  assert.deepEqual(h.calls, { resolver: 1, lookup: 0, download: 0, import: 0, persist: 0, scan: 0, sync: 0 });
  assert.equal(h.api.nativeChartStatus(MD5), 'manual');
  const imported = await h.api.importNativeChartFile(MD5, { name: 'user-selected.zip', async arrayBuffer() { return syntheticArchive.slice().buffer; } });
  assert.equal(imported.ready, true);
  assert.equal(imported.local, true);
  assert.equal(h.calls.download, 0);
  assert.equal(h.calls.import, 1);
  assert.equal(h.api.nativeChartStatus(MD5), 'ready');
  assert.equal(h.api.clearNativeChartStatus(MD5), true);
  assert.equal(h.api.nativeChartStatus(MD5), 'idle');
}

// Provider denials/unavailability stop before package retrieval.
{
  const h = loadHarness({ resolve: async () => { const error = new Error('HTTP 403 embed_not_allowed'); error.status = 403; throw error; } });
  await assert.rejects(h.api.startNativeChart(MD5), /HTTP 403/);
  assert.equal(h.calls.resolver, 1);
  assert.equal(h.calls.lookup, 0);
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
  assert.equal(h.calls.resolver, 1);
  assert.equal(h.calls.download, 0);
  assert.equal(h.calls.import, 1);
}

// Importing another chart never auto-starts the selected MD5.
{
  const h = loadHarness({ installChart: false });
  await h.api.startNativeChart(MD5);
  await assert.rejects(h.api.importNativeChartFile(MD5, { name: 'wrong.zip', async arrayBuffer() { return syntheticArchive.slice().buffer; } }), /did not contain the selected chart MD5/);
  assert.equal(h.api.nativeChartStatus(MD5), 'manual');
}

// Cancellation closes the manual handoff and leaves no stale selected chart.
{
  const h = loadHarness();
  await h.api.startNativeChart(MD5);
  h.api.cancelNativeChart(MD5);
  assert.equal(h.api.clearNativeChartStatus(MD5), true);
  assert.equal(h.api.nativeChartStatus(MD5), 'idle');
  assert.equal(h.calls.download, 0);
  assert.equal(h.calls.import, 0);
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

// URL validator accepts only ordinary public Pixeldrain viewer/API paths.
{
  const h = loadHarness();
  for (const [url, viewer] of [
    ['https://pixeldrain.com/u/AbCd1234', 'https://pixeldrain.com/u/AbCd1234'],
    ['https://pixeldrain.net/api/file/AbCd1234', 'https://pixeldrain.net/u/AbCd1234'],
    ['https://pixeldrain.net/api/filesystem/AbCd1234/dir/chart%20name.zip', 'https://pixeldrain.net/d/AbCd1234/dir/chart%20name.zip'],
    ['https://pixeldrain.net/api/filesystem/AbCd1234/%e6%97%a5/sub/Example%20Track.7z',
      'https://pixeldrain.net/d/AbCd1234/%e6%97%a5/sub/Example%20Track.7z'],
    ['https://pixeldrain.net/d/AbCd1234/sub/Example%20Track.7z',
      'https://pixeldrain.net/d/AbCd1234/sub/Example%20Track.7z'],
    ['https://www.pixeldrain.com/d/AbCd1234', 'https://www.pixeldrain.com/d/AbCd1234'],
  ]) assert.equal(h.api.safePixeldrainDownload(url), viewer);
  for (const url of [
    'https://pixeldrain.com/me',
    'https://pixeldrain.com/api/file/AbCd1234?token=bad',
    'https://pixeldrain.com/u/../../admin',
    'https://user@pixeldrain.com/u/AbCd1234',
    'https://pixeldrain.com/api/filesystem/AbCd1234/%2e%2e%2fadmin',
    'https://evil.example/u/AbCd1234',
    'https://pixeldrain.net/api/filesystem/AbCd1234/%2e%2e/chart.zip',
    'https://pixeldrain.net/api/filesystem/AbCd1234/%252e%252e/chart.zip',
    'https://pixeldrain.net/api/filesystem/AbCd1234/sub/chart.7z?attach',
    'https://user@pixeldrain.net/api/filesystem/AbCd1234/sub/chart.7z',
    'https://pixeldrain.net/api/filesystem/AbCd1234/sub/%252fchart.7z',
    'https://pixeldrain.net/api/filesystem/me/chart.zip',
  ]) assert.equal(h.api.safePixeldrainDownload(url), '');
  assert.equal(h.api.defaultResolverBase, 'https://gingerrush2pixeldrain-api.dokishep.workers.dev');
  assert.equal(h.api.setResolverBase('https://resolver.example/base'), 'https://resolver.example/base');
  assert.throws(() => h.api.setResolverBase('http://resolver.example'), /public HTTPS/);
  assert.throws(() => h.api.setResolverBase('https://localhost/private'), /public HTTPS/);
}

console.log('native table download orchestration: synthetic checks passed');
