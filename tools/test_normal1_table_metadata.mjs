import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../web/site/js/tables.js', import.meta.url), 'utf8');
const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/normal1-table33-metadata.json', import.meta.url), 'utf8'));
const expectedLevels = {
  '1':14,'2':12,'3':14,'4':33,'5':26,'6':34,'7':38,
  '8':72,'9':64,'10':101,'11':147,'12':35,'13':38,'X':6,
};

function makeApi(initialManifest, failCatalog = false) {
  const files = new Map();
  if (initialManifest) files.set('LR2files/CustomFolder/OPENLR2_TABLES.json', new TextEncoder().encode(JSON.stringify(initialManifest)));
  const storage = {
    exists: p => files.has(p),
    readText: p => new TextDecoder().decode(files.get(p)),
    writeFileAtomic: (p, bytes) => files.set(p, new Uint8Array(bytes)),
    mkdirp() {},
    listDir: p => Array.from(files.keys()).filter(k => k.startsWith(p + '/')).map(k => k.slice(p.length + 1).split('/')[0]).filter((v, i, a) => a.indexOf(v) === i),
    unlink: p => files.delete(p),
    removeRecursive: p => { for (const k of Array.from(files.keys())) if (k === p || k.startsWith(p + '/')) files.delete(k); },
    async persist() {},
    async scanCharts() { return new Map(); },
    loadScanCache() { return { files: {} }; },
    async fetchText(url) { if (failCatalog) throw Error('offline test'); throw Error('unexpected metadata fetch ' + url); },
  };
  const context = vm.createContext({ console, TextEncoder, TextDecoder, Uint8Array, URL,
    window: { addEventListener() {}, dispatchEvent() {} }, document: undefined, globalThis: null,
    LR2Storage: storage, LR2App: { escapeHtml: String, formatBytes: String } });
  context.globalThis = context;
  vm.runInContext(source, context, { filename: 'tables.js' });
  return { api: context.LR2Tables, files };
}

const { api } = makeApi();
const table = api.parseTableData(fixture.header, fixture.data, {
  sourceUrl: 'fixture://table-33', headerUrl: 'fixture://table-33/header.json',
  dataUrl: 'fixture://table-33/data.json', name: fixture.header.name,
});
Object.assign(table, { id:'table-33', catalogId:'table-33', catalogOrder:0, catalogName:fixture.header.name,
  catalogSymbol:fixture.header.symbol, catalogEasyName:'Normal 1',
  catalogDisplayName:'[☆] 通常難易度表 (Normal 1)', catalogDataUrl:'/tables/table-33/data-4d0cff6571749dfd.json' });
assert.equal(table.levels.length, 14);
assert.deepEqual(Array.from(api.orderedLevels(table), x => api.nativeLevelName(table, x)),
  ['☆1','☆2','☆3','☆4','☆5','☆6','☆7','☆8','☆9','☆10','☆11','☆12','☆13','☆X']);
assert.equal(table.levels.reduce((n, level) => n + level.entries.length, 0), 634);
assert.equal(new Set(table.levels.flatMap(level => level.entries.map(entry => entry.md5))).size, 634);
assert.equal(new Set(table.levels.flatMap(level => level.entries.map(entry => entry.title))).size, 625);
for (const [level, count] of Object.entries(expectedLevels)) {
  assert.equal(table.levels.find(x => x.key === level)?.entries.length, count, `source level ${level}`);
}

const installed = makeApi({ version:1, catalogVersion:2, enabledCatalogIds:['table-33'], tables:[table] });
const files = installed.files;

assert.equal(await installed.api.syncTableFolders(), 14, 'all native level folders are emitted');
const tableDir = 'LR2files/CustomFolder/TABLES/OPENLR2_TABLE_000_PRIMARY/OPENLR2_TABLE_000_Starter/OPENLR2_TABLE_000_table-33';
const folderFiles = Array.from(files.keys()).filter(p => p.startsWith(tableDir + '/LEVEL_')).sort();
assert.equal(folderFiles.length, 14);
for (let index = 0; index < folderFiles.length; index++) {
  const text = new TextDecoder('utf-8', { fatal:true }).decode(files.get(folderFiles[index]));
  assert.match(text, new RegExp('^#TITLE ☆' + (index < 13 ? index + 1 : 'X') + '$', 'm'));
  const token = text.match(/openlr2_table_membership WHERE token='([a-zA-Z0-9_-]+)'/);
  assert.ok(token, 'native level folder references compact membership');
  assert.ok(text.length < 512, 'native level folder command stays compact');
  const level = index < 13 ? String(index + 1) : 'X';
  const expected = Array.from(table.levels.find(x => x.key === level).entries, x => x.md5).sort();
  const membership = new TextDecoder('utf-8', { fatal:true }).decode(
    files.get('LR2files/CustomFolder/TABLES/.openlr2-table-membership.tsv'));
  const actual = membership.split('\r\n').slice(1)
    .filter(row => row.endsWith('\t' + token[1]))
    .map(row => row.split('\t')[0]).sort();
  assert.deepEqual(actual, expected, `every MD5 opens in ☆${level}`);
}
const membershipText = new TextDecoder('utf-8', { fatal:true }).decode(
  files.get('LR2files/CustomFolder/TABLES/.openlr2-table-membership.tsv'));
assert.ok(membershipText.startsWith('#OPENLR2_TABLE_MEMBERSHIP\t1\tUTF-8\r\n'));
const tsv = new TextDecoder('utf-8', { fatal:true }).decode(files.get('LR2files/CustomFolder/TABLES/.openlr2-table-placeholders.tsv'));
const lines = tsv.trimEnd().split('\r\n');
assert.equal(lines[0], '#OPENLR2_TABLE_PLACEHOLDERS\t2\tUTF-8');
assert.equal(lines.length - 1, 634);
const placeholders = new Map(lines.slice(1).map(line => {
  const cells = line.split('\t'); assert.equal(cells.length, 7); return [cells[0], cells];
}));
assert.equal(placeholders.size, 634);
for (const entry of fixture.data) {
  const cells = placeholders.get(entry.md5);
  assert.ok(cells, `placeholder for ${entry.md5}`);
  assert.equal(cells[1], entry.title);
  assert.equal(cells[2], entry.artist || '');
  assert.equal(cells[3], '', 'Normal 1 has no source genre metadata');
  assert.equal(cells[6], '-1', 'Normal 1 has no source judge metadata');
}
const unicode = fixture.data.find(x => x.title === '雨上がりの陽');
assert.deepEqual(Array.from(placeholders.get(unicode.md5).slice(1, 4)),
  ['雨上がりの陽','Yu-dachi (BGI:佐藤 塩)','']);

// Simulate an existing v1.0.54 profile with the old index-shifted level names
// and CP932 placeholder TSV. Offline startup must repair names from stored
// source keys and write the versioned UTF-8 file before native DB startup.
const stale = structuredClone(table);
stale.levels = stale.levels.map(level => {
  const key = String(level.key);
  const oldLabel = /^\d+$/.test(key) && Number(key) < fixture.header.level_order.length
    ? fixture.header.level_order[Number(key)] : (key === 'X' ? '☆X' : key);
  return { ...level, name:oldLabel, level:oldLabel };
});
const offline = makeApi({ version:1, catalogVersion:1, enabledCatalogIds:['table-33'], tables:[stale] }, true);
const result = await offline.api.ensureCatalogTables();
assert.equal(result.cached, true);
const offlineTitles = Array.from(offline.files.keys()).filter(p => p.startsWith(tableDir + '/LEVEL_')).sort()
  .map(p => new TextDecoder().decode(offline.files.get(p)).match(/^#TITLE (.+)$/m)[1]);
assert.deepEqual(offlineTitles, ['☆1','☆2','☆3','☆4','☆5','☆6','☆7','☆8','☆9','☆10','☆11','☆12','☆13','☆X']);
const regenerated = new TextDecoder('utf-8', { fatal:true }).decode(offline.files.get('LR2files/CustomFolder/TABLES/.openlr2-table-placeholders.tsv'));
assert.ok(regenerated.startsWith('#OPENLR2_TABLE_PLACEHOLDERS\t2\tUTF-8\r\n'));
console.log('Normal 1 metadata: 634 exact MD5s, 625 titles, 14 native levels, Unicode placeholders and v54 cache migration passed');
