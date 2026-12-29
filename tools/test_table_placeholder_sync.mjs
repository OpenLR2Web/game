import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../web/site/js/tables.js', import.meta.url), 'utf8');
const installed = '11111111111111111111111111111111';
const missing = '22222222222222222222222222222222';
const fiveKeyMissing = '44444444444444444444444444444444';
const files = new Map();
const manifest = {
  version: 1,
  tables: [{
    id: 'synthetic', name: 'Synthetic silent fixture', symbol: 'S', mode: 7,
    levels: [{ name: '☆1', entries: [
      { md5: installed, title: 'Local silent fixture', artist: 'Fixture', level: '☆1' },
      { md5: missing, title: '雨上がりの陽', artist: 'Yu-dachi (BGI:佐藤 塩)', level: '☆1' },
      { md5: '33333333333333333333333333333333', title: 'Known judge fixture', level: '☆1', judge: 3 },
    ] }],
  }, {
    id: '5keys-aery', catalogId: '5keys-aery', name: '5KEYS AERY', symbol: '⑤', mode: 5,
    levels: [{ name: '⑤15+', entries: [{ md5: fiveKeyMissing, title: 'Aery synthetic silent fixture', level: '⑤15+' }] }],
  }],
};
const storage = {
  exists: p => files.has(p),
  readText: p => new TextDecoder().decode(files.get(p)),
  writeFileAtomic: (p, b) => files.set(p, new Uint8Array(b)),
  mkdirp() {},
  listDir: p => Array.from(files.keys()).filter(k => k.startsWith(p + '/')).map(k => k.slice(p.length + 1)),
  unlink: p => files.delete(p),
  removeRecursive: p => { for (const k of Array.from(files.keys())) if (k === p || k.startsWith(p + '/')) files.delete(k); },
  async persist() {},
  async scanCharts() { return new Map([[installed, { path: 'fixture/installed.bms' }]]); },
  loadScanCache() { return { files: {} }; },
};
files.set('LR2files/CustomFolder/OPENLR2_TABLES.json', new TextEncoder().encode(JSON.stringify(manifest)));
const context = vm.createContext({
  console,
  TextEncoder,
  TextDecoder,
  Uint8Array,
  window: { addEventListener() {}, dispatchEvent() {} },
  document: undefined,
  globalThis: null,
  LR2Storage: storage,
  LR2App: { escapeHtml: String, formatBytes: String },
});
context.globalThis = context;
vm.runInContext(source, context, { filename: 'tables.js' });
const generated = await context.LR2Tables.syncTableFolders();
assert.ok(generated >= 1);
const tableDir = 'LR2files/CustomFolder/TABLES/OPENLR2_TABLE_999_ADDITIONAL/OPENLR2_TABLE_1000_synthetic';
const folder = new TextDecoder().decode(files.get(tableDir + '/LEVEL_000.lr2folder'));
assert.match(new TextDecoder().decode(files.get(tableDir + '/folderinfo.txt')), /Synthetic silent fixture/);
assert.match(folder, new RegExp(installed));
assert.match(folder, new RegExp(missing));
const utf8Text = new TextDecoder('utf-8', { fatal: true }).decode(files.get('LR2files/CustomFolder/TABLES/.openlr2-table-placeholders.tsv'));
const rows = utf8Text.trim().split('\r\n');
assert.equal(rows[0], '#OPENLR2_TABLE_PLACEHOLDERS\t2\tUTF-8');
assert.equal(rows.length, 5);
assert.equal(rows[1].split('\t')[0], installed, 'locally imported charts still need a native fallback row');
const columns = rows[2].split('\t');
assert.equal(columns[0], missing);
assert.equal(columns[1], '雨上がりの陽');
assert.equal(columns[2], 'Yu-dachi (BGI:佐藤 塩)');
assert.equal(columns[3], '', 'unknown placeholder genre stays blank');
assert.equal(columns[6], '-1', 'missing chart judge metadata is represented as unknown');
assert.equal(rows[3].split('\t')[6], '3', 'known source judge metadata is preserved');
const fiveKeyRow = rows.find(row => row.startsWith(fiveKeyMissing + '\t')).split('\t');
assert.equal(fiveKeyRow[5], '5', '5KEYS AERY placeholder keeps native 5-key mode');
console.log('native table placeholder export: synthetic checks passed');
