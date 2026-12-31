import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../web/site/js/tables.js', import.meta.url), 'utf8');
const installed = '11111111111111111111111111111111';
const missing = '22222222222222222222222222222222';
const fiveKeyMissing = '44444444444444444444444444444444';
const largeHashes = Array.from({ length: 13336 }, (_, i) => i.toString(16).padStart(32, '0'));
const files = new Map();
const manifest = {
  version: 1,
  tables: [{
    id: 'synthetic', name: 'Synthetic silent fixture', symbol: 'S', mode: 7,
    levels: [{ name: '☆1', entries: [
      { md5: installed, title: 'Local silent fixture', artist: 'Fixture', level: '☆1' },
      { md5: missing, title: '雨上がりの陽', artist: 'Yu-dachi (BGI:佐藤 塩)', level: '☆1' },
      { md5: '33333333333333333333333333333333', title: 'Known judge fixture', level: '☆1', judge: 3 },
      { md5: '55555555555555555555555555555555', title: 'Zero judge fixture', level: '☆1', rank: 0 },
    ] }],
  }, {
    id: '5keys-aery', catalogId: '5keys-aery', name: '5KEYS AERY', symbol: '⑤', mode: 5,
    levels: [{ name: '⑤15+', entries: [{ md5: fiveKeyMissing, title: 'Aery synthetic silent fixture', level: '⑤15+' }] }],
  }, {
    id: 'large-level', name: 'Large synthetic level', symbol: 'L', mode: 7,
    levels: [{ name: '☆12', entries: largeHashes.map(md5 => ({ md5, title: 'Synthetic ' + md5, level: '☆12' })) }],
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
assert.match(folder, /openlr2_table_membership/, 'folder uses compact native membership lookup');
assert.match(folder, /^#COMMAND song\.hash IN /m, 'membership query qualifies the native song hash against score.hash');
assert.ok(folder.length < 512, 'folder command stays bounded for large levels');
const largeFolderPath = 'LR2files/CustomFolder/TABLES/OPENLR2_TABLE_999_ADDITIONAL/OPENLR2_TABLE_1002_large-level/LEVEL_000.lr2folder';
const largeFolder = new TextDecoder().decode(files.get(largeFolderPath));
assert.match(largeFolder, /openlr2_table_membership/);
assert.match(largeFolder, /^#COMMAND song\.hash IN /m, 'large membership query is unambiguous in native joined song query');
assert.ok(largeFolder.length < 512, '13,336 hashes do not expand the command line');
const utf8Text = new TextDecoder('utf-8', { fatal: true }).decode(files.get('LR2files/CustomFolder/TABLES/.openlr2-table-placeholders.tsv'));
const rows = utf8Text.trim().split('\r\n');
assert.equal(rows[0], '#OPENLR2_TABLE_PLACEHOLDERS\t2\tUTF-8');
assert.equal(rows.length, 13342, 'placeholder export includes all large-level entries');
assert.equal(rows[1].split('\t')[0], installed, 'locally imported charts still need a native fallback row');
const columns = rows[2].split('\t');
assert.equal(columns[0], missing);
assert.equal(columns[1], '雨上がりの陽');
assert.equal(columns[2], 'Yu-dachi (BGI:佐藤 塩)');
assert.equal(columns[3], '', 'unknown placeholder genre stays blank');
assert.equal(columns[6], '-1', 'missing chart judge metadata is represented as unknown');
assert.equal(rows[3].split('\t')[6], '3', 'known source judge metadata is preserved');
assert.equal(rows[4].split('\t')[6], '0', 'rank zero metadata is preserved');
const fiveKeyRow = rows.find(row => row.startsWith(fiveKeyMissing + '\t')).split('\t');
assert.equal(fiveKeyRow[5], '5', '5KEYS AERY placeholder keeps native 5-key mode');
const cpp = fs.readFileSync(new URL('../LR2/LR2_songmanage.cpp', import.meta.url), 'utf8');
assert.match(cpp, /if \(v\[5\] == "5"\) mode = 5;[\s\S]*?else if \(v\[5\] == "14"\) mode = 14;/,
  'native placeholder importer retains 5-key and 14-key modes');
const membershipText = new TextDecoder('utf-8', { fatal: true }).decode(files.get('LR2files/CustomFolder/TABLES/.openlr2-table-membership.tsv'));
const membershipRows = membershipText.trim().split('\r\n');
assert.equal(membershipRows[0], '#OPENLR2_TABLE_MEMBERSHIP\t1\tUTF-8');
const largeMembership = membershipRows.slice(1).filter(row => row.endsWith('\topenlr2_large-level_0'));
assert.equal(largeMembership.length, 13336, 'all 13,336 hashes are written to the native membership index');
assert.equal(new Set(largeMembership.map(row => row.split('\t')[0])).size, 13336, 'large membership has no omitted or duplicated hashes');
const importedFiveKey = await context.LR2Tables.importTableFromFiles([
  { name: 'header.json', text: async () => JSON.stringify({ name: 'Imported 5-key fixture', symbol: '⑤', mode: 5, data_url: 'data.json' }) },
  { name: 'data.json', text: async () => JSON.stringify([{ level: '1', md5: '66666666666666666666666666666666', title: 'Imported five-key chart' }]) },
]);
assert.equal(importedFiveKey.table.mode, 5, 'explicit imported table header mode survives manifest serialization');
const importedRows = new TextDecoder('utf-8', { fatal: true }).decode(files.get('LR2files/CustomFolder/TABLES/.openlr2-table-placeholders.tsv')).trim().split('\r\n');
assert.equal(importedRows.find(row => row.startsWith('66666666666666666666666666666666\t')).split('\t')[5], '5',
  'native placeholder export retains the imported five-key mode');
console.log('native table placeholder export: synthetic checks passed');
