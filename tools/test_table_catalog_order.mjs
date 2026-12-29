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
const catalog = { schemaVersion: 1, tables: entries.concat([{
  id: 'aery', name: 'Aery', symbol: '⑤', category: 'SP', classification: 'Other',
  status: 'link-only', supersededBy: '5keys-aery',
  sourceUrl: 'https://hibyethere.github.io/table/', sourceHeaderUrl: 'https://hibyethere.github.io/table/header.json',
  sourceDataUrl: 'https://hibyethere.github.io/table/data.json',
}]) };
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
const fallbackFixtures = [
  {
    id: '5keys-aery', name: '5KEYS AERY', symbol: '⑤',
    header: 'https://asumatoki.kr/table/aery/header.json', dataUrl: 'https://5aery.com/table/aery/data.json',
    levelOrder: ['15', '15+', '16'], data: {
      '16': [{ md5: '1'.repeat(32), title: 'Aery sixteen' }],
      '15+': [{ md5: '2'.repeat(32), title: 'Aery fifteen plus' }],
      '15': [{ md5: '3'.repeat(32), title: 'Aery fifteen' }],
    },
  },
  {
    id: 'stella-uploader-full', name: 'Stella Uploader (Full)', symbol: 'sU',
    header: 'https://stellabms.xyz/header_upload_full.json', dataUrl: 'https://stellabms.xyz/score_upload_full.json',
    levelOrder: ['2025/12', '2026/01', '2026/02'], data: {
      '2026/02': [{ md5: '4'.repeat(32), title: 'Stella February' }],
      '2025/12': [{ md5: '5'.repeat(32), title: 'Stella December' }],
      '2026/01': [{ md5: '6'.repeat(32), title: 'Stella January' }],
    },
  },
];
for (const fixture of fallbackFixtures) {
  remote.set(fixture.header, JSON.stringify({
    name: fixture.name, symbol: fixture.symbol, data_url: fixture.dataUrl, level_order: fixture.levelOrder,
  }));
  remote.set(fixture.dataUrl, JSON.stringify(fixture.data));
}
const publishedFallbacks = fallbackFixtures.map(fixture => ({
  id: fixture.id, name: fixture.name, symbol: fixture.symbol, category: 'Others',
  classification: 'Primary GingerRush table', status: 'available',
  sourceUrl: fixture.id === '5keys-aery' ? 'https://asumatoki.kr/table/aery/' : 'https://stellabms.xyz/upload_full.html',
  sourceHeaderUrl: fixture.header, sourceDataUrl: fixture.dataUrl,
  useUrl: `/tables/${fixture.id}/`, headerUrlLocal: `/tables/${fixture.id}/header.json`,
  dataLocalUrl: `/tables/${fixture.id}/data.json`,
}));
for (const item of publishedFallbacks) {
  remote.set(`https://openlr2web.github.io/tables/${item.id}/header.json`, JSON.stringify({
    name: item.name, symbol: item.symbol, data_url: 'data.json',
    level_order: fallbackFixtures.find(fixture => fixture.id === item.id).levelOrder,
  }));
  remote.set(`https://openlr2web.github.io/tables/${item.id}/data.json`, JSON.stringify(
    fallbackFixtures.find(fixture => fixture.id === item.id).data));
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
assert.equal(catalog.tables.some(item => item.id === 'aery'), false, 'legacy Aery catalog alias is suppressed from current menu data');
assert.equal(catalog.tables.filter(item => item.id === '5keys-aery').length, 1, 'canonical AERY remains a single catalog row');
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
assert.equal(primaryIds.length, 28, 'all 28 requested primary tables have stable IDs');
assert.equal(new Set(primaryIds).size, 28, 'primary catalog IDs have no duplicates');
assert.deepEqual(Array.from(groups, g => [g.name, ...g.ids]), [
  ['Starter', 'table-33', 'new-generation'],
  ['Insane', 'satellite', 'bms-7', 'new-generation-2'],
  ['Overjoy', 'stella', 'overjoy'],
  ['DP', 'dp-satellite', 'dp-stella', 'table-77', 'dp-3', 'dp-overjoy'],
  ['Gimmick', 'luminous', 'ln', 'scramble', '3rd', '16'],
  ['Others', '3', 'table-28', 'bms-16', 'solomon', 'bms-11', 'bms-12', 'joy-3', 'bms-13', '5keys-aery', 'stella-uploader-full'],
  ['PMS', 'pms-7'],
]);
const fallbacks = api.primaryFallbacks();
assert.deepEqual(Array.from(fallbacks, item => [item.id, item.name, item.symbol]), [
  ['5keys-aery', '5KEYS AERY', '⑤'], ['stella-uploader-full', 'Stella Uploader (Full)', 'sU'],
]);
assert.equal(fallbacks[0].sourceHeaderUrl, 'https://asumatoki.kr/table/aery/header.json');
assert.equal(fallbacks[0].sourceDataUrl, 'https://5aery.com/table/aery/data.json');
assert.equal(fallbacks[1].sourceHeaderUrl, 'https://stellabms.xyz/header_upload_full.json');
assert.equal(fallbacks[1].sourceDataUrl, 'https://stellabms.xyz/score_upload_full.json');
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

await api.setCatalogTableEnabled('5keys-aery', true, undefined, catalog);
await api.setCatalogTableEnabled('stella-uploader-full', true, undefined, catalog);
assert.equal(requests.filter(url => url === fallbackFixtures[0].header || url === fallbackFixtures[0].dataUrl).length, 2,
  'AERY opt-in loads metadata JSON only');
assert.equal(requests.filter(url => url === fallbackFixtures[1].header || url === fallbackFixtures[1].dataUrl).length, 2,
  'Stella Full opt-in loads metadata JSON only');
const aery = api.manifest.tables.find(t => t.catalogId === '5keys-aery');
assert.equal(aery.mode, 5, '5KEYS AERY native placeholder rows use the five-key mode');
assert.deepEqual(Array.from(api.orderedLevels(aery), level => api.nativeLevelName(aery, level)), ['⑤15', '⑤15+', '⑤16']);
const stellaFull = api.manifest.tables.find(t => t.catalogId === 'stella-uploader-full');
assert.deepEqual(Array.from(api.orderedLevels(stellaFull), level => api.nativeLevelName(stellaFull, level)), ['sU2025/12', 'sU2026/01', 'sU2026/02']);
assert.ok(api.enabledCatalogIds().includes('5keys-aery') && api.enabledCatalogIds().includes('stella-uploader-full'));

const reloaded = loadApi();
assert.deepEqual(Array.from(reloaded.enabledCatalogIds()), ['table-33', 'new-generation', '5keys-aery', 'stella-uploader-full']);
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

// An existing profile that enabled the legacy `aery` ID is migrated to the
// canonical AERY ID while its cached table is refreshed from synthetic JSON.
const oldPlayerDb = new Uint8Array([2, 4, 6, 8]);
files.set('LR2files/Database/Score/player.db', oldPlayerDb);
files.set('LR2files/CustomFolder/OPENLR2_TABLES.json', new TextEncoder().encode(JSON.stringify({
  version: 1,
  catalogVersion: 3,
  enabledCatalogIds: ['table-33', 'aery', '5keys-aery'],
  tables: [
    { id: 'old-aery', catalogId: 'aery', name: 'Aery', symbol: '⑤', levels: [{ name: '⑤14', entries: [{ md5: '7'.repeat(32), title: 'Old cached metadata' }] }] },
    { id: 'new-aery', catalogId: '5keys-aery', name: '5KEYS AERY', symbol: '⑤', levels: [{ name: '⑤14', entries: [] }] },
  ],
})));
const oldProfile = loadApi();
const publishedCatalog = { ...catalog,
  tables: catalog.tables.filter(item => !publishedFallbacks.some(published => published.id === item.id)).concat(publishedFallbacks),
};
const oldProfileResult = await oldProfile.ensureCatalogTables(undefined, publishedCatalog);
assert.deepEqual(new Set(Array.from(oldProfile.enabledCatalogIds())), new Set(['table-33', '5keys-aery']));
assert.equal(oldProfileResult.catalogIds.filter(id => id === '5keys-aery').length, 1, 'legacy + canonical opt-in deduplicates');
assert.equal(oldProfile.manifest.tables.filter(table => table.catalogId === '5keys-aery').length, 1, 'old cached snapshot does not remain duplicated');
assert.equal(oldProfile.manifest.tables.find(table => table.catalogId === '5keys-aery').name, '5KEYS AERY', 'old cache is refreshed to canonical metadata');
assert.ok(requests.includes('https://openlr2web.github.io/tables/5keys-aery/header.json'), 'published AERY mirror is used');
assert.ok(requests.includes('https://openlr2web.github.io/tables/5keys-aery/data.json'), 'published AERY data mirror is used');
assert.deepEqual(Array.from(files.get('LR2files/Database/Score/player.db')), Array.from(oldPlayerDb), 'profile score data is unchanged');
assert.ok(files.has('LR2files/BMS/local-silent.bms'), 'local chart content remains installed');
console.log('catalog defaults, migration, opt-in persistence, lazy metadata, native labels/order, and safe removal: synthetic checks passed');
