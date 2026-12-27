import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../web/site/js/tables.js', import.meta.url), 'utf8');
const general = Array.from({ length: 82 }, (_, i) => ({
  id: `general-${String(i + 1).padStart(2, '0')}`,
  classification: 'General',
  name: `General ${i + 1}`,
  symbol: `G${i + 1}`,
  useUrl: `/tables/general-${String(i + 1).padStart(2, '0')}/`,
}));
const normal = { id: 'table-33', classification: 'General', name: '通常難易度表', symbol: '☆', sourceUrl: 'https://darksabun.club/table/archive/normal1/', useUrl: '/tables/table-33/' };
general[32] = normal;
const normal2 = { id: 'table-53', classification: 'Personal', name: 'カスタム通常難易度表', symbol: 'c☆', sourceUrl: 'https://dl.dropboxusercontent.com/s/zer8j7lhl6acbdr/custom_normal2.html', useUrl: '/tables/table-53/' };
const rows = [general[43], ...general.slice(0, 43), normal2, ...general.slice(44), { id: 'excluded', classification: 'Personal', name: 'Personal X', symbol: 'X', useUrl: '/tables/excluded/' }];
const expectedIds = [normal.id, normal2.id, ...rows.filter(t => t.classification === 'General' && t.id !== normal.id).map(t => t.id)];
const metadata = new Map([["https://openlr2web.github.io/tables/catalog.json", JSON.stringify({ tables: rows })]]);
for (const entry of rows) {
  const base = `https://openlr2web.github.io/tables/${entry.id}/`;
  metadata.set(base, `<meta name="bmstable" content="header.json">`);
  metadata.set(base + 'header.json', JSON.stringify({ name: entry.name, symbol: entry.symbol, data_url: 'data.json' }));
  metadata.set(base + 'data.json', JSON.stringify([{ level: '1', entries: [
    { md5: 'a'.repeat(32), title: entry.name + ' chart', artist: 'metadata fixture' },
  ] }]));
}
const files = new Map();
let activeMetadataRequests = 0;
let maxActiveMetadataRequests = 0;
let metadataRequests = 0;
const storage = {
  exists: p => files.has(p),
  readText: p => new TextDecoder().decode(files.get(p)),
  writeFileAtomic: (p, b) => files.set(p, new Uint8Array(b)),
  mkdirp() {},
  listDir: p => Array.from(files.keys()).filter(k => k.startsWith(p + '/')).map(k => k.slice(p.length + 1)),
  unlink: p => files.delete(p),
  removeRecursive: p => { for (const k of Array.from(files.keys())) if (k === p || k.startsWith(p + '/')) files.delete(k); },
  fetchText: async url => {
    if (!metadata.has(url)) throw new Error('fixture route unavailable: ' + url);
    metadataRequests++;
    activeMetadataRequests++;
    maxActiveMetadataRequests = Math.max(maxActiveMetadataRequests, activeMetadataRequests);
    await Promise.resolve();
    activeMetadataRequests--;
    return metadata.get(url);
  },
  async persist() {},
  async scanCharts() { return new Map(); },
  loadScanCache() { return { files: {} }; },
};
const ctx = vm.createContext({
  console, TextEncoder, TextDecoder, Uint8Array, URL, setTimeout,
  window: { addEventListener() {}, dispatchEvent() {} },
  globalThis: null, LR2Storage: storage, LR2App: { escapeHtml: String, formatBytes: String },
});
ctx.globalThis = ctx;
vm.runInContext(source, ctx, { filename: 'tables.js' });
const started = Date.now();
const result = await ctx.LR2Tables.ensureCatalogTables();
const elapsed = Date.now() - started;
assert.equal(result.tables, 83);
assert.deepEqual(Array.from(ctx.LR2Tables.manifest.tables, t => t.catalogId), expectedIds);
assert.equal(ctx.LR2Tables.manifest.tables.some(t => t.catalogId === 'excluded'), false);
assert.equal(ctx.LR2Tables.manifest.tables[0].name, '通常難易度表');
assert.equal(ctx.LR2Tables.manifest.tables[0].symbol, '☆');
assert.equal(ctx.LR2Tables.manifest.tables[1].name, 'カスタム通常難易度表');
assert.equal(ctx.LR2Tables.manifest.tables[1].symbol, 'c☆');
assert.ok(files.has('LR2files/CustomFolder/TABLES/OPENLR2_TABLE_000_table-33/folderinfo.txt'));
assert.ok(files.has('LR2files/CustomFolder/TABLES/OPENLR2_TABLE_001_table-53/folderinfo.txt'));
assert.ok(files.has('LR2files/CustomFolder/TABLES/OPENLR2_TABLE_002_' + expectedIds[2] + '/LEVEL_000.lr2folder'));
assert.equal(metadataRequests, 250);
assert.ok(maxActiveMetadataRequests <= 2, 'catalog bootstrap bounds concurrent metadata requests');
assert.ok(elapsed < 3000, `synthetic metadata bootstrap yielded promptly (${elapsed} ms)`);
console.log('catalog filtering and Normal / Normal 2 order: synthetic checks passed');
