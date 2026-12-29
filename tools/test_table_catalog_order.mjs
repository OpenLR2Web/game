import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../web/site/js/tables.js', import.meta.url), 'utf8');
const ids = ['table-33', 'bms-7', 'new-generation', 'new-generation-2', 'table-53'];
const identities = {
  'table-33': ['通常難易度表', '☆'],
  'bms-7': ['発狂BMS難易度表', '★'],
  'new-generation': ['NEW GENERATION 通常難易度表', '▽'],
  'new-generation-2': ['NEW GENERATION 発狂難易度表', '▼'],
  'table-53': ['カスタム通常難易度表', 'c☆'],
};
const entries = ids.map((id, index) => ({
  id,
  name: identities[id][0],
  symbol: identities[id][1],
  easyName: ({'table-33':'Normal 1','bms-7':'Insane 1','new-generation':'Normal 2','new-generation-2':'Insane 2'})[id] || null,
  classification: id === 'table-53' ? 'Personal' : 'General',
  category: 'SP',
  status: 'available',
  sourceUrl: `https://provider.invalid/${id}/`,
  sourceHeaderUrl: `https://provider.invalid/${id}/header.json`,
  sourceDataUrl: `https://provider.invalid/${id}/data.json`,
  headerUrlLocal: `/tables/${id}/header.json`,
  dataLocalUrl: `/tables/${id}/data.json`,
  useUrl: `/tables/${id}/`,
}));
const catalog = { schemaVersion: 1, tables: entries };
const fixtureHash = 'a'.repeat(32);
const levelData = {
  '10': [{md5: fixtureHash, title: 'Ten'}],
  '-2': [{md5: '9'.repeat(32), title: 'Negative'}],
  '2': [{md5: 'b'.repeat(32), title: 'Two'}],
  '1': [{md5: 'c'.repeat(32), title: 'One'}],
  '7': [{md5: 'd'.repeat(32), title: 'Seven'}],
  '3-5': [{md5: 'e'.repeat(32), title: 'Range'}],
  '★': [{md5: 'f'.repeat(32), title: 'Special'}],
};
const remote = new Map([["https://openlr2web.github.io/tables/catalog.json", JSON.stringify(catalog)]]);
for (const item of entries) {
  remote.set(`https://openlr2web.github.io/tables/${item.id}/header.json`, JSON.stringify({
    name: item.name, symbol: item.symbol, data_url: 'ignored-by-explicit-catalog-data-url'
  }));
  remote.set(`https://openlr2web.github.io/tables/${item.id}/data.json`, JSON.stringify(levelData));
}
const files = new Map([['LR2files/Database/Score/player.db', new Uint8Array([7, 8, 9])], ['LR2files/BMS/local-silent.bms', new Uint8Array([1, 2, 3])]]);
const requests = [];
const dirs = new Set(['LR2files/CustomFolder/TABLES']);
const storage = {
  exists: p => files.has(p),
  readText: p => new TextDecoder().decode(files.get(p)),
  writeFileAtomic: (p, b) => { files.set(p, new Uint8Array(b)); },
  mkdirp: p => dirs.add(p),
  listDir: p => {
    const result = new Set();
    for (const d of dirs) if (d.startsWith(p + '/')) result.add(d.slice(p.length + 1).split('/')[0]);
    for (const f of files.keys()) if (f.startsWith(p + '/')) result.add(f.slice(p.length + 1).split('/')[0]);
    return Array.from(result);
  },
  unlink: p => files.delete(p),
  removeRecursive: p => {
    for (const k of Array.from(files.keys())) if (k === p || k.startsWith(p + '/')) files.delete(k);
    for (const k of Array.from(dirs)) if (k === p || k.startsWith(p + '/')) dirs.delete(k);
  },
  fetchText: async url => {
    requests.push(url);
    if (!remote.has(url)) throw new Error('fixture route unavailable: ' + url);
    return remote.get(url);
  },
  async persist() {},
  async scanCharts() { return new Map(); },
  loadScanCache() { return { files: {} }; },
};
function loadApi() {
  const ctx = vm.createContext({
    console, TextEncoder, TextDecoder, Uint8Array, URL, setTimeout, Event,
    window: { addEventListener() {}, dispatchEvent() {} },
    globalThis: null, LR2Storage: storage, LR2App: { escapeHtml: String, formatBytes: String },
  });
  ctx.globalThis = ctx;
  vm.runInContext(source, ctx, { filename: 'tables.js' });
  return ctx.LR2Tables;
}
const api = loadApi();
const result = await api.ensureCatalogTables(undefined, catalog);
assert.equal(result.tables, 2);
assert.deepEqual(Array.from(api.manifest.enabledCatalogIds), ['table-33', 'new-generation']);
assert.deepEqual(Array.from(api.manifest.tables, t => t.catalogId || 'custom-import'), ['table-33', 'new-generation']);
assert.equal(requests.length, 4, 'only header and data for the two defaults are requested');
assert.equal(requests.some(u => u.includes('/bms-7/')), false);
assert.equal(requests.some(u => u.includes('/new-generation-2/')), false);
assert.equal(requests.some(u => u.includes('/table-53/')), false);
assert.ok(files.has('LR2files/CustomFolder/TABLES/OPENLR2_TABLE_000_PRIMARY/OPENLR2_TABLE_000_Starter/OPENLR2_TABLE_000_table-33/folderinfo.txt'));
assert.ok(files.has('LR2files/CustomFolder/TABLES/OPENLR2_TABLE_000_PRIMARY/OPENLR2_TABLE_000_Starter/OPENLR2_TABLE_002_new-generation/folderinfo.txt'));
const groups = api.primaryCatalogGroups();
const primaryIds = groups.flatMap(g => g.ids);
assert.equal(primaryIds.length, 26, '26 requested entries have exact public catalog IDs');
assert.equal(new Set(primaryIds).size, 26, 'primary catalog IDs have no duplicates');
assert.deepEqual(Array.from(groups, g => [g.name, ...g.ids]), [
  ['Starter', 'table-33', 'new-generation'],
  ['Insane', 'satellite', 'bms-7', 'new-generation-2'],
  ['Overjoy', 'stella', 'overjoy'],
  ['DP', 'dp-satellite', 'dp-stella', 'table-77', 'dp-3', 'dp-overjoy'],
  ['Gimmick', 'luminous', 'ln', 'scramble', '3rd', '16'],
  ['Others', '3', 'table-28', 'bms-16', 'solomon', 'bms-11', 'bms-12', 'joy-3', 'bms-13'],
  ['PMS', 'pms-7'],
]);
const unavailable = api.primaryUnavailable();
assert.deepEqual(Object.keys(unavailable), ['5KEYS AERY', 'Stella Uploader (Full)']);
assert.equal(unavailable['5KEYS AERY'].sourceUrl, 'https://asumatoki.kr/');
assert.equal(unavailable['Stella Uploader (Full)'].sourceUrl, 'https://stellabms.xyz/upload_full.html');
assert.deepEqual(Array.from(groups, g => g.name), ['Starter', 'Insane', 'Overjoy', 'DP', 'Gimmick', 'Others', 'PMS']);
assert.equal(api.additionalDisclaimer, 'GingerRush does not fully support these tables. Some charts may not be downloadable.');
assert.equal(api.catalogDisplayName(entries[2]), '[▽] NEW GENERATION 通常難易度表 (Normal 2)');
assert.equal(api.catalogDisplayName(entries[1]), '[★] 発狂BMS難易度表 (Insane 1)');
api.manifest.tables.push({ id: 'manual-local-table', name: 'Imported table', symbol: 'L', levels: [], courses: [] });
api.saveManifest();

const table = api.manifest.tables.find(t => t.catalogId === 'new-generation');
const sorted = Array.from(api.orderedLevels(table), level => api.nativeLevelName(table, level));
assert.deepEqual(Array.from(sorted), ['▽-2', '▽1', '▽2', '▽7', '▽10', '▽3-5', '▽★']);
assert.equal(api.nativeLevelName(table, {name:'▽7'}), '▽7');
assert.equal(api.nativeNumericLevel('▽-2'), -2);
assert.equal(api.nativeNumericLevel('3-5'), 3);
assert.equal(api.nativeNumericLevel('Extra'), 0);
const levelFiles = Array.from(files.keys())
  .filter(p => p.startsWith('LR2files/CustomFolder/TABLES/OPENLR2_TABLE_000_PRIMARY/OPENLR2_TABLE_000_Starter/OPENLR2_TABLE_002_new-generation/LEVEL_'))
  .sort();
const titles = levelFiles.map(p => new TextDecoder().decode(files.get(p)).match(/^#TITLE (.+)$/m)[1]);
assert.deepEqual(titles, ['▽-2', '▽1', '▽2', '▽7', '▽10', '▽3-5', '▽★']);

const ordered = api.orderedLevels({ levelOrder: ['Very Hard', 'Beginner', 'Normal'], levels: [
  {key:'Normal',name:'Normal'}, {key:'Beginner',name:'Beginner'}, {key:'Very Hard',name:'Very Hard'},
] });
assert.deepEqual(Array.from(ordered, x => x.name), ['Very Hard', 'Beginner', 'Normal']);
const mixedOrder = api.orderedLevels({ levelOrder: [11, '11+', 12, '12+'], levels: [
  {key:'12+',name:'12+'}, {key:'11+',name:'11+'}, {key:'12',name:'12'}, {key:'11',name:'11'},
] });
assert.deepEqual(Array.from(mixedOrder, x => api.nativeLevelName({symbol:'▽'}, x)),
  ['▽11', '▽11+', '▽12', '▽12+']);

await api.setCatalogTableEnabled('bms-7', true, undefined, catalog);
assert.ok(api.enabledCatalogIds().includes('bms-7'));
assert.equal(requests.filter(u => u.includes('/bms-7/')).length, 2, 'opt-in fetches only the selected table JSON');
assert.ok(files.has('LR2files/CustomFolder/TABLES/OPENLR2_TABLE_000_PRIMARY/OPENLR2_TABLE_001_Insane/OPENLR2_TABLE_001_bms-7/folderinfo.txt'));
catalog.tables.find(x => x.id === 'bms-7').displayName = '[★] 発狂BMS難易度表 (Insane 1 revised)';
await api.ensureCatalogTables(undefined, catalog);
assert.equal(api.manifest.tables.find(x => x.catalogId === 'bms-7').catalogDisplayName,
  '[★] 発狂BMS難易度表 (Insane 1 revised)', 'catalog rename follows the stable source ID');
const localSongAndScore = Array.from(files.get('LR2files/Database/Score/player.db'));
await api.setCatalogTableEnabled('bms-7', false, undefined, catalog);
assert.ok(!api.enabledCatalogIds().includes('bms-7'));
assert.equal(files.has('LR2files/CustomFolder/TABLES/OPENLR2_TABLE_000_PRIMARY/OPENLR2_TABLE_001_Insane/OPENLR2_TABLE_001_bms-7/folderinfo.txt'), false);
assert.deepEqual(Array.from(files.get('LR2files/Database/Score/player.db')), localSongAndScore);
assert.ok(api.manifest.tables.some(t => t.id === 'manual-local-table'));
assert.deepEqual(Array.from(files.get('LR2files/BMS/local-silent.bms')), [1, 2, 3]);

const reloaded = loadApi();
assert.deepEqual(Array.from(reloaded.enabledCatalogIds()), ['table-33', 'new-generation']);
assert.ok(reloaded.manifest.tables.some(t => t.id === 'manual-local-table'));

// Legacy selections are recovered from existing catalog rows and preserved;
// new profiles alone receive only the two defaults.
files.set('LR2files/CustomFolder/OPENLR2_TABLES.json', new TextEncoder().encode(JSON.stringify({
  version: 1,
  tables: ids.map(id => ({ id, catalogId: id, name: identities[id][0], symbol: identities[id][1], levels: [] }))
    .concat([{ id: 'preexisting-manual', name: 'My local table', levels: [] }]),
})));
const migrated = loadApi();
assert.deepEqual(new Set(Array.from(migrated.enabledCatalogIds())), new Set(ids));
assert.deepEqual(Array.from(migrated.manifest.tables.map(t => t.catalogId || t.id)),
  [...ids, 'preexisting-manual']);
console.log('catalog defaults, migration, opt-in persistence, lazy metadata, native labels/order, and safe removal: synthetic checks passed');
