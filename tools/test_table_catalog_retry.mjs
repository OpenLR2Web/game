import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../web/site/js/tables.js', import.meta.url), 'utf8');
const digest = 'a'.repeat(32);
const oldDataUrl = 'https://provider.invalid/data-v1.json';
const newDataUrl = 'https://provider.invalid/data-v2.json';
const headerUrl = 'https://provider.invalid/header.json';
const oldTable = {
  id: 'synthetic', catalogId: 'synthetic', name: 'Synthetic Table', symbol: 'S', mode: 7,
  catalogDataUrl: oldDataUrl, catalogHeaderUrl: headerUrl, catalogSourceUrl: 'https://provider.invalid/',
  levels: [{key:'1',name:'1',entries:[{md5:digest,title:'Old offline-safe chart',level:'1'}]}],
};
const files = new Map([['LR2files/CustomFolder/OPENLR2_TABLES.json', new TextEncoder().encode(JSON.stringify({
  version:1, catalogVersion:4, enabledCatalogIds:['synthetic'], tables:[oldTable],
}))]]);
const dirs = new Set();
let newDataAvailable = false;
const storage = {
  exists: p => files.has(p),
  readText: p => new TextDecoder().decode(files.get(p)),
  writeFileAtomic: (p,b) => files.set(p,new Uint8Array(b)),
  mkdirp: p => dirs.add(p),
  listDir: p => Array.from(dirs).filter(k => k.startsWith(p + '/')).map(k => k.slice(p.length + 1).split('/')[0]),
  removeRecursive: p => { for (const k of Array.from(files.keys())) if (k === p || k.startsWith(p + '/')) files.delete(k); for (const k of Array.from(dirs)) if (k === p || k.startsWith(p + '/')) dirs.delete(k); },
  async persist() {},
  async scanCharts() { return new Map(); },
  loadScanCache() { return {files:{}}; },
  async fetchText(url) {
    if (url === headerUrl) return JSON.stringify({name:'Synthetic Table',symbol:'S',data_url:newDataUrl});
    if (url === newDataUrl && newDataAvailable) return JSON.stringify({'1':[{md5:digest,title:'Recovered new chart',level:'1',rank:3}]});
    if (url === newDataUrl) throw new Error('synthetic offline');
    throw new Error('unexpected metadata request: ' + url);
  },
};
const context = vm.createContext({
  console, TextEncoder, TextDecoder, Uint8Array, URL, setTimeout, Event,
  window:{addEventListener(){},dispatchEvent(){}}, globalThis:null,
  LR2Storage:storage, LR2App:{escapeHtml:String,formatBytes:String},
});
context.globalThis = context;
vm.runInContext(source, context, {filename:'tables.js'});
const item = {
  id:'synthetic',name:'Synthetic Table',symbol:'S',category:'SP',status:'available',
  sourceUrl:'https://provider.invalid/',sourceHeaderUrl:headerUrl,sourceDataUrl:newDataUrl,
};
const catalog = {schemaVersion:1,tables:[item]};

test('catalog normalization retains valid judge/rank values and rejects unknown values', () => {
  const parsed = context.LR2Tables.parseTableData({name:'Synthetic Table',symbol:'S'}, {
    '1': [
      {md5:'1'.repeat(32), title:'Judge zero', judge:0},
      {md5:'2'.repeat(32), title:'Rank three', rank:3},
      {md5:'3'.repeat(32), title:'Unknown rank', rank:4},
      {md5:'4'.repeat(32), title:'No rank'},
      {md5:'5'.repeat(32), title:'Boolean is not a rank', rank:true},
    ],
  }, {name:'Synthetic Table'});
  assert.deepEqual(Array.from(parsed.levels[0].entries, entry => entry.judge), [0,3,undefined,undefined,undefined]);
});

test('failed catalog body refresh preserves the old URL and retries after recovery', async () => {
  const first = await context.LR2Tables.ensureCatalogTables(undefined,catalog);
  assert.equal(first.failed.length,1);
  const afterFailure = context.LR2Tables.manifest;
  const saved = afterFailure.tables.find(t => t.catalogId === 'synthetic');
  assert.equal(saved.catalogDataUrl,oldDataUrl,'failed fetch must not stamp the old body with the new URL');
  assert.equal(saved.levels[0].entries[0].title,'Old offline-safe chart','old table stays usable offline');
  assert.equal(afterFailure.catalogVersion,4,'a partial refresh does not advance catalog identity');

  newDataAvailable = true;
  const recovered = await context.LR2Tables.ensureCatalogTables(undefined,catalog);
  assert.equal(recovered.failed.length,0);
  const refreshed = context.LR2Tables.manifest.tables.find(t => t.catalogId === 'synthetic');
  assert.equal(refreshed.catalogDataUrl,newDataUrl);
  assert.equal(refreshed.levels[0].entries[0].title,'Recovered new chart');
  assert.equal(context.LR2Tables.manifest.catalogVersion,5);
  assert.equal(refreshed.levels[0].entries[0].judge,3,'recovered catalog rank metadata is normalized into native judge value');
});
