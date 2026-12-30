import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';

function makeFs() {
  const dirs = new Set(['/']);
  const files = new Map();
  function norm(p) { return ('/' + String(p || '').replace(/^\/+/, '').replace(/\\/g, '/')).replace(/\/{2,}/g, '/').replace(/\/$/, '') || '/'; }
  function ensureDir(path) {
    const p = norm(path); if (p === '/') return;
    const parts = p.split('/').filter(Boolean); let cur = '';
    for (const part of parts) { cur += '/' + part; dirs.add(cur); }
  }
  const FS = {
    analyzePath(p) { p = norm(p); return { exists: dirs.has(p) || files.has(p) }; },
    isDir(mode) { return (mode & 0x4000) !== 0; },
    stat(p) { p = norm(p); if (dirs.has(p)) return { mode: 0x4000, size: 0, mtime: new Date(0) }; const b = files.get(p); if (!b) throw new Error('ENOENT ' + p); return { mode: 0x8000, size: b.length, mtime: new Date(1000) }; },
    readdir(p) { p = norm(p); if (!dirs.has(p)) throw new Error('ENOTDIR ' + p); const prefix = p === '/' ? '/' : p + '/'; const out = ['.', '..']; for (const q of dirs) if (q.startsWith(prefix) && q !== p) { const rest = q.slice(prefix.length); if (rest && !rest.includes('/')) out.push(rest); } for (const q of files.keys()) if (q.startsWith(prefix)) { const rest = q.slice(prefix.length); if (rest && !rest.includes('/')) out.push(rest); } return [...new Set(out)]; },
    mkdir(p) { p = norm(p); if (dirs.has(p)) throw new Error('EEXIST'); ensureDir(p); },
    mkdirTree(p) { ensureDir(p); },
    readFile(p) { const b = files.get(norm(p)); if (!b) throw new Error('ENOENT'); return b.slice(); },
    writeFile(p, data) { p = norm(p); ensureDir(p.slice(0, p.lastIndexOf('/')) || '/'); files.set(p, data instanceof Uint8Array ? data.slice() : new Uint8Array(data)); },
    rename(a, b) { a = norm(a); b = norm(b); const data = files.get(a); if (!data) throw new Error('ENOENT'); ensureDir(b.slice(0, b.lastIndexOf('/')) || '/'); files.set(b, data); files.delete(a); },
    unlink(p) { if (!files.delete(norm(p))) throw new Error('ENOENT'); },
    rmdir(p) { if (!dirs.delete(norm(p))) throw new Error('ENOENT'); },
  };
  dirs.add('/persist');
  return FS;
}

function makeIndexedDB() {
  const files = new Map();
  let failWrite = false;
  const db = {
    objectStoreNames: { contains: () => true },
    createObjectStore() {},
    transaction(_store, mode) {
      const writes = [];
      const tx = { error: null, oncomplete: null, onerror: null, onabort: null };
      tx.objectStore = () => ({
        put(record) { writes.push(['put', record]); },
        delete(path) { writes.push(['delete', path]); },
        openCursor() {
          const req = { result: null, onsuccess: null, onerror: null };
          const records = Array.from(files.values());
          let index = 0;
          function next() {
            const record = records[index++];
            req.result = record ? { value: record, continue: next } : null;
            if (req.onsuccess) req.onsuccess();
          }
          setTimeout(next, 0);
          return req;
        },
      });
      setTimeout(() => {
        if (mode === 'readwrite' && failWrite) {
          failWrite = false;
          tx.error = new Error('synthetic transaction failure');
          if (tx.onerror) tx.onerror();
          return;
        }
        if (mode === 'readwrite') {
          for (const [op, value] of writes) {
            if (op === 'put') files.set(value.path, { ...value, data: value.data.slice(0) });
            else files.delete(value);
          }
        }
        if (tx.oncomplete) tx.oncomplete();
      }, mode === 'readwrite' ? 8 : 20);
      return tx;
    },
  };
  return {
    indexedDB: { open() {
      const request = { result: db };
      setTimeout(() => { if (request.onupgradeneeded) request.onupgradeneeded(); if (request.onsuccess) request.onsuccess(); }, 0);
      return request;
    } },
    files,
    failNextWrite() { failWrite = true; },
  };
}

async function loadStorage(fetchImpl, localData = new Map(), nativeSave = null, options = {}) {
  const listeners = { window: {}, document: {} };
  const intervals = [];
  const context = {
    globalThis: {}, TextEncoder, TextDecoder, URL, URLSearchParams, Uint8Array, ArrayBuffer, DataView,
    Map, Set, Date, JSON, Math, Number, String, RegExp, Object, Promise,
    performance: { now: () => 0 }, setTimeout: options.setTimeout || setTimeout, clearTimeout,
    setInterval(fn, ms) { intervals.push({ fn, ms }); return intervals.length; },
    window: { addEventListener(type, fn) { listeners.window[type] = fn; } },
    document: { addEventListener(type, fn) { listeners.document[type] = fn; }, hidden: false, currentScript: { src: 'https://pages.example/OpenLR2-Web/js/storage.js' } },
    console, indexedDB: options.indexedDB, AbortController,
    btoa(value) { return Buffer.from(value, 'binary').toString('base64'); },
    atob(value) { return Buffer.from(value, 'base64').toString('binary'); },
    fetch: fetchImpl || (async () => ({ ok: true, status: 200, text: async () => '', headers: { get: () => null } })),
    localStorage: {
      getItem(key) { return localData.has(key) ? localData.get(key) : null; },
      setItem(key, value) { localData.set(key, String(value)); },
      removeItem(key) { localData.delete(key); },
    },
  };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(new URL('../web/site/js/md5.js', import.meta.url), 'utf8'), context);
  vm.runInNewContext(fs.readFileSync(new URL('../web/site/js/launcher.js', import.meta.url), 'utf8'), context);
  vm.runInNewContext(fs.readFileSync(new URL('../web/site/js/storage.js', import.meta.url), 'utf8'), context);
  const FS = makeFs();
  await context.LR2Storage.initPersistence({
    FS, _web_save_current_settings: nativeSave,
    ccall(name, _ret, _types, args) {
      if (name !== 'web_write_config_utf8') return 1;
      FS.writeFile('/persist/' + args[0], new TextEncoder().encode(args[1]));
      return 1;
    },
  });
  if (options.details) return { storage: context.LR2Storage, FS, listeners, intervals, context };
  return context.LR2Storage;
}

test('visibility and explicit flush path request file persistence without re-entering native Wasm', async () => {
  let saves = 0;
  const storage = await loadStorage(null, new Map(), () => { saves++; return 1; });
  await storage.flushSettingsAndFiles();
  assert.equal(saves, 0);
  // Browser flush handlers cannot call back into an Asyncify-suspended engine.
  const absent = await loadStorage();
  await assert.doesNotReject(absent.flushSettingsAndFiles());
});

test('mock IndexedDB preserves native config, keyconfig and score bytes across reload', async () => {
  const idb = makeIndexedDB();
  const first = await loadStorage(null, new Map(), null, { indexedDB: idb.indexedDB, details: true });
  assert.equal(first.storage.persistent, true);
  const config = new Uint8Array([60, 104, 115, 62, 50, 50, 48, 60, 47, 104, 115, 62]);
  const keyconfig = new Uint8Array([0, 1, 2, 255, 128]);
  const score = new Uint8Array([83, 81, 76, 105, 116, 101, 0, 255]);
  first.storage.writeFile('LR2files/Config/config.xml', config);
  first.storage.writeFile('LR2files/Config/openlr2-keyconfig.xml', keyconfig);
  first.storage.writeFile('LR2files/Database/Score/player.db', score);
  await first.storage.persist();
  assert.deepEqual(Array.from(idb.files.keys()).sort(), [
    'LR2files/Config/config.xml', 'LR2files/Config/openlr2-keyconfig.xml', 'LR2files/Database/Score/player.db',
  ]);

  const second = await loadStorage(null, new Map(), null, { indexedDB: idb.indexedDB, details: true });
  assert.deepEqual(Array.from(second.storage.readFile('LR2files/Config/config.xml')), Array.from(config));
  assert.deepEqual(Array.from(second.storage.readFile('LR2files/Config/openlr2-keyconfig.xml')), Array.from(keyconfig));
  assert.deepEqual(Array.from(second.storage.readFile('LR2files/Database/Score/player.db')), Array.from(score));
});

test('launcher preview snapshot restores only the deliberate field when IndexedDB is unavailable', async () => {
  const localData = new Map();
  const first = await loadStorage(null, localData, null, { details: true });
  const configPath = 'LR2files/Config/config.xml';
  const openPath = 'LR2files/Config/openlr2-config.xml';
  const before = '<config><player><id>player-1</id><pass>secret-player</pass></player><network><lr1pass>secret-network</lr1pass></network><select><preview>1</preview></select><play><hs>250</hs></play><unknown><keep>yes</keep></unknown></config>';
  const open = '<config><play><hstype>4</hstype></play></config>';
  first.storage.writeFile(configPath, new TextEncoder().encode(before));
  first.storage.writeFile(openPath, new TextEncoder().encode(open));
  const api = first.context.LR2LauncherSettings;
  const previous = api.readValues(before, open);
  const changed = { ...previous, 'select.preview': '0' };
  first.storage.writeFile(configPath, new TextEncoder().encode(api.applyValues(before, open, changed).config));
  await first.storage.persistLauncherSettings(changed, previous);
  const snapshot = JSON.parse(Array.from(localData.values()).find(value => String(value).includes('"version":2')));
  assert.equal(snapshot.settings['select.preview'], '0');
  assert.equal(JSON.stringify(snapshot).includes('secret-player'), false);
  assert.equal(JSON.stringify(snapshot).includes('secret-network'), false);
  const second = await loadStorage(null, localData, null, { details: true });
  if (second.storage.exists(configPath)) {
    const result = new TextDecoder().decode(second.storage.readFile(configPath));
    assert.match(result, /<preview>0<\/preview>/);
    assert.doesNotMatch(result, /<pass>secret-player<\/pass>/, 'credential fields are not stored in the fallback');
  } else {
    assert.equal(snapshot.settings['select.preview'], '0', 'the native default already matches the explicit saved choice');
  }
});

test('launcher snapshot stays field-only when IndexedDB fails to open', async () => {
  const localData = new Map();
  const first = await loadStorage(null, localData, null, { details: true });
  const path = 'LR2files/Config/config.xml';
  const base = '<config><player><id>p1</id><pass>keep-player</pass></player><network><lr1pass>keep-network</lr1pass></network><select><preview>1</preview></select><play><hs>300</hs></play><unknown><keep>yes</keep></unknown></config>';
  const changed = '<config><player><id>p1</id><pass>keep-player</pass></player><network><lr1pass>keep-network</lr1pass></network><select><preview>0</preview></select><play><hs>330</hs></play><unknown><keep>yes</keep></unknown></config>';
  const open = '<config><play><hstype>3</hstype></play></config>';
  first.storage.writeFile(path, new TextEncoder().encode(changed));
  first.storage.writeFile('LR2files/Config/openlr2-config.xml', new TextEncoder().encode(open));
  const api = first.context.LR2LauncherSettings;
  await first.storage.persistLauncherSettings(api.readValues(changed, open), api.readValues(base, open));
  await first.storage.persist();
  const second = await loadStorage(null, localData, null, { details: true, indexedDB: { open() { throw new Error('UnknownError: backing store unavailable'); } } });
  const result = new TextDecoder().decode(second.storage.readFile(path));
  assert.match(result, /<preview>0<\/preview>/);
  assert.match(result, /<hs>330<\/hs>/);
  assert.doesNotMatch(result, /keep-player|keep-network|<keep>yes<\/keep>/, 'unavailable storage is not copied into localStorage');
  assert.equal(second.storage.persistent, false);
});

test('fallback follows the latest native BGM config and excludes player and network secrets', async () => {
  const localData = new Map();
  const state = await loadStorage(null, localData, null, { details: true });
  const path = 'LR2files/Config/config.xml';
  const xml = value => `<config><skin><soundset>${value}</soundset></skin><player><id>private-id</id><pass>private-password</pass><irid>private-irid</irid></player><network><lr1id>private-network-id</lr1id><lr1pass>private-network-password</lr1pass><mail>private@example.invalid</mail></network><play><hs>250</hs></play></config>`;
  const before = xml('BGM-A');
  const after = xml('BGM-B');
  state.storage.writeFile(path, new TextEncoder().encode(after));
  const api = state.context.LR2LauncherSettings;
  const baseline = api.readValues(before, '<config></config>');
  const values = api.readValues(after, '<config></config>');
  await state.storage.persistLauncherSettings(values, baseline);
  const saved = Array.from(localData.values()).find(value => String(value).includes('"version":2'));
  assert.ok(saved, 'localStorage should hold the bounded fallback snapshot');
  const savedSnapshot = JSON.parse(saved);
  assert.equal(savedSnapshot.version, 2);
  assert.ok(Number.isSafeInteger(savedSnapshot.generation) && savedSnapshot.generation > 0);
  assert.equal(typeof savedSnapshot.token, 'string');
  const decoded = JSON.stringify(savedSnapshot);
  for (const secret of ['private-id', 'private-password', 'private-irid', 'private-network-id', 'private-network-password', 'private@example.invalid']) {
    assert.equal(decoded.includes(secret), false, `fallback leaked ${secret}`);
  }
  const reloaded = await loadStorage(null, localData, null, { details: true });
  assert.match(new TextDecoder().decode(reloaded.storage.readFile(path)), /<soundset>BGM-B<\/soundset>/);
});

test('fallback merge survives failed writes, preserves profiles, and skips newer IndexedDB settings', async () => {
  const idb = makeIndexedDB();
  const localData = new Map();
  const first = await loadStorage(null, localData, null, { indexedDB: idb.indexedDB, details: true });
  const configPath = 'LR2files/Config/config.xml';
  const openPath = 'LR2files/Config/openlr2-config.xml';
  const keyPath = 'LR2files/Config/keyconfig.xml';
  const scorePath = 'LR2files/Database/Score/player.db';
  const base = '<config><player><id>profile-id</id><pass>private-pass</pass><irid>private-irid</irid></player><network><lr1id>network-id</lr1id><lr1pass>network-pass</lr1pass><mail>secret@example.invalid</mail></network><select><preview>1</preview></select><play><hs>100</hs><gauge>2</gauge></play><skin><soundset>BGM-A</soundset></skin><unknown><keep>opaque</keep></unknown></config>';
  const open = '<config><play><hstype>4</hstype></play><skin><courseresult>keep-result</courseresult></skin></config>';
  const keyBytes = new Uint8Array([0, 8, 255, 4]);
  const scoreBytes = new Uint8Array([83, 81, 76, 0, 33]);
  first.storage.writeFile(configPath, new TextEncoder().encode(base));
  first.storage.writeFile(openPath, new TextEncoder().encode(open));
  first.storage.writeFile(keyPath, keyBytes);
  first.storage.writeFile(scorePath, scoreBytes);
  await first.storage.persist();

  const edited = base.replace('<preview>1</preview>', '<preview>0</preview>').replace('<hs>100</hs>', '<hs>250</hs>').replace('BGM-A', 'BGM-B');
  first.storage.writeFile(configPath, new TextEncoder().encode(edited));
  const api = first.context.LR2LauncherSettings;
  idb.failNextWrite();
  await assert.rejects(first.storage.persistLauncherSettings(api.readValues(edited, open), api.readValues(base, open)), /synthetic transaction failure/);
  const snapshotRaw = Array.from(localData.values()).find(value => String(value).includes('"version":2'));
  assert.ok(snapshotRaw, 'fallback remains after failed IDB transaction');
  for (const secret of ['private-pass', 'private-irid', 'network-pass', 'secret@example.invalid']) assert.equal(snapshotRaw.includes(secret), false);

  // Model a newer in-game hi-speed update committed by another live writer
  // after the fallback was captured; preview remains at its original baseline.
  const newer = edited.replace('<preview>0</preview>', '<preview>1</preview>').replace('<hs>250</hs>', '<hs>300</hs>');
  idb.files.set(configPath, { path: configPath, data: new TextEncoder().encode(newer).buffer, size: new TextEncoder().encode(newer).length, mtime: 9999 });
  idb.failNextWrite();
  const retryFailed = await loadStorage(null, localData, null, { indexedDB: idb.indexedDB, details: true });
  assert.equal(retryFailed.storage.persistent, false);
  assert.ok(Array.from(localData.values()).some(value => String(value).includes('"version":2')), 'failed recovery does not acknowledge the snapshot');

  const recovered = await loadStorage(null, localData, null, { indexedDB: idb.indexedDB, details: true });
  const result = new TextDecoder().decode(recovered.storage.readFile(configPath));
  assert.match(result, /<preview>0<\/preview>/, 'the still-current launcher choice is restored');
  assert.match(result, /<hs>300<\/hs>/, 'the newer game-side setting wins');
  assert.match(result, /<soundset>BGM-B<\/soundset>/);
  assert.match(result, /<id>profile-id<\/id>/);
  assert.match(result, /<pass>private-pass<\/pass>/);
  assert.match(result, /<lr1pass>network-pass<\/lr1pass>/);
  assert.match(result, /<keep>opaque<\/keep>/);
  assert.deepEqual(Array.from(recovered.storage.readFile(keyPath)), Array.from(keyBytes));
  assert.deepEqual(Array.from(recovered.storage.readFile(scorePath)), Array.from(scoreBytes));
  assert.equal(Array.from(localData.keys()).some(key => String(key).includes('config-fallback')), false, 'snapshot clears only after successful commit');
});

test('normal IndexedDB keeps the newest native BGM choice and leaves key and score files intact', async () => {
  const idb = makeIndexedDB();
  const localData = new Map();
  const state = await loadStorage(null, localData, null, { indexedDB: idb.indexedDB, details: true });
  const config = 'LR2files/Config/config.xml';
  const key = 'LR2files/Config/keyconfig.xml';
  const score = 'LR2files/Database/Score/player.db';
  state.storage.writeFile(config, new TextEncoder().encode('<config><skin><soundset>BGM-A</soundset></skin></config>'));
  const keyBytes = new Uint8Array([0, 17, 255, 4]);
  const scoreBytes = new Uint8Array([83, 81, 76, 0, 9, 7]);
  state.storage.writeFile(key, keyBytes);
  state.storage.writeFile(score, scoreBytes);
  await state.storage.persist();
  state.storage.writeFile(config, new TextEncoder().encode('<config><skin><soundset>BGM-B</soundset></skin></config>'));
  await state.storage.persist();
  assert.equal(Array.from(localData.keys()).some(k => String(k).includes('config-fallback')), false);
  const reloaded = await loadStorage(null, localData, null, { indexedDB: idb.indexedDB, details: true });
  assert.match(new TextDecoder().decode(reloaded.storage.readFile(config)), /<soundset>BGM-B<\/soundset>/);
  assert.deepEqual(Array.from(reloaded.storage.readFile(key)), Array.from(keyBytes));
  assert.deepEqual(Array.from(reloaded.storage.readFile(score)), Array.from(scoreBytes));
});

test('rapid config edits coalesce during an in-flight sync and the latest bytes survive', async () => {
  const idb = makeIndexedDB();
  const testState = await loadStorage(null, new Map(), null, { indexedDB: idb.indexedDB, details: true });
  const path = 'LR2files/Config/config.xml';
  testState.storage.writeFile(path, new Uint8Array([1, 2, 3]));
  const first = testState.storage.persist();
  await new Promise(resolve => setTimeout(resolve, 2));
  testState.storage.writeFile(path, new Uint8Array([9, 8, 7, 6]));
  const queued = testState.storage.persist();
  await Promise.all([first, queued]);
  assert.deepEqual(Array.from(new Uint8Array(idb.files.get(path).data)), [9, 8, 7, 6]);
});

test('same-size config edits with an unchanged filesystem timestamp are still committed', async () => {
  const idb = makeIndexedDB();
  const state = await loadStorage(null, new Map(), null, { indexedDB: idb.indexedDB, details: true });
  const path = 'LR2files/Config/config.xml';
  const before = new TextEncoder().encode('<preview>1</preview>');
  const after = new TextEncoder().encode('<preview>0</preview>');
  assert.equal(before.length, after.length);
  state.storage.writeFile(path, before);
  await state.storage.persist();
  state.storage.writeFile(path, after);
  await state.storage.persist();
  assert.deepEqual(Array.from(new Uint8Array(idb.files.get(path).data)), Array.from(after));
});

test('native config notifications and launcher writes force IndexedDB sync', async () => {
  const idb = makeIndexedDB();
  const state = await loadStorage(null, new Map(), null, { indexedDB: idb.indexedDB, details: true });
  const config = 'LR2files/Config/config.xml';
  const open = 'LR2files/Config/openlr2-config.xml';
  state.FS.writeFile('/persist/' + config, new Uint8Array([1]));
  state.FS.writeFile('/persist/' + open, new Uint8Array([2]));
  state.storage.markDirty(config);
  state.storage.markDirty(open);
  await state.storage.persist();
  assert.equal(idb.files.get(config).data.byteLength, 1);
  assert.equal(idb.files.get(open).data.byteLength, 1);
});

test('launcher save reaches persistent storage and reloads without changing key or score data', async () => {
  const idb = makeIndexedDB();
  const first = await loadStorage(null, new Map(), null, { indexedDB: idb.indexedDB, details: true });
  const configPath = 'LR2files/Config/config.xml';
  const openPath = 'LR2files/Config/openlr2-config.xml';
  const keyPath = 'LR2files/Config/keyconfig.xml';
  const scorePath = 'LR2files/Database/Score/player.db';
  const config = '<config><player><id>dokishep</id></player><select><preview>1</preview></select></config>';
  const openConfig = '<config><play><hstype>0</hstype></play></config>';
  const keyBytes = new Uint8Array([0, 255, 1, 128]);
  const scoreBytes = new Uint8Array([83, 81, 76, 0, 7, 9]);
  first.storage.writeFile(configPath, new TextEncoder().encode(config));
  first.storage.writeFile(openPath, new TextEncoder().encode(openConfig));
  first.storage.writeFile(keyPath, keyBytes);
  first.storage.writeFile(scorePath, scoreBytes);
  await first.storage.persist();

  vm.runInContext(fs.readFileSync(new URL('../web/site/js/launcher.js', import.meta.url), 'utf8'), first.context);
  const launcher = first.context.LR2LauncherSettings;
  const docs = launcher.applyValues(config, openConfig, {
    ...launcher.readValues(config, openConfig), 'select.preview': '0', 'play.hs': '321', 'play.gauge': '2',
  });
  const module = { ccall(_name, _ret, _types, args) {
    first.FS.writeFile('/persist/' + args[0], new TextEncoder().encode(args[1]));
    return 1;
  } };
  launcher.saveConfig(module, first.storage, docs);
  await first.storage.persist();
  const afterLauncherSave = Array.from(new Uint8Array(idb.files.get(configPath).data));
  assert.match(new TextDecoder().decode(new Uint8Array(afterLauncherSave)), /<preview>0<\/preview>/);

  const restarted = await loadStorage(null, new Map(), null, { indexedDB: idb.indexedDB, details: true });
  const persistedXml = new TextDecoder().decode(restarted.storage.readFile(configPath));
  assert.match(persistedXml, /<preview>0<\/preview>/);
  assert.match(persistedXml, /<hs>321<\/hs>/);
  assert.match(persistedXml, /<gauge>2<\/gauge>/);
  assert.match(persistedXml, /<id>dokishep<\/id>/);
  assert.deepEqual(Array.from(restarted.storage.readFile(keyPath)), Array.from(keyBytes));
  assert.deepEqual(Array.from(restarted.storage.readFile(scorePath)), Array.from(scoreBytes));
});

test('sync failure leaves native files intact and a later flush can retry', async () => {
  const idb = makeIndexedDB();
  const testState = await loadStorage(null, new Map(), null, { indexedDB: idb.indexedDB, details: true });
  const path = 'LR2files/Config/config.xml';
  const bytes = new Uint8Array([7, 7, 1]);
  testState.storage.writeFile(path, bytes);
  idb.failNextWrite();
  await assert.rejects(testState.storage.persist(), /synthetic transaction failure/);
  assert.deepEqual(Array.from(testState.storage.readFile(path)), [7, 7, 1]);
  assert.equal(idb.files.has(path), false);
  await testState.storage.persist();
  assert.deepEqual(Array.from(new Uint8Array(idb.files.get(path).data)), [7, 7, 1]);
});

test('pagehide and hidden visibility request best-effort IndexedDB flushes', async () => {
  const idb = makeIndexedDB();
  const testState = await loadStorage(null, new Map(), null, { indexedDB: idb.indexedDB, details: true });
  testState.storage.writeFile('LR2files/Config/config.xml', new Uint8Array([1]));
  testState.storage.startAutoPersist();
  assert.equal(testState.intervals[0].ms, 15000);
  await testState.listeners.window.pagehide();
  assert.ok(idb.files.has('LR2files/Config/config.xml'));
  testState.storage.writeFile('LR2files/Config/config.xml', new Uint8Array([2, 3]));
  testState.context.document.hidden = true;
  testState.listeners.document.visibilitychange();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(Array.from(new Uint8Array(idb.files.get('LR2files/Config/config.xml').data)), [2, 3]);
});

function syntheticStoredZip() {
  const entries = [
    ['LR2beta3/LR2files/Theme/LR2/Select/select.csv', 'synthetic skin sentinel'],
    ['LR2beta3/LR2files/Config/keyconfig_def.xml', '<config/>'],
    ['LR2beta3/LR2files/Sound/lr2/decide.wav', 'synthetic silent sound sentinel'],
  ];
  const locals = [];
  const centrals = [];
  let localOffset = 0;
  for (const [path, contents] of entries) {
    const name = Buffer.from(path);
    const data = Buffer.from(contents);
    let crc = 0xffffffff;
    for (const byte of data) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    crc = (crc ^ 0xffffffff) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28); central.writeUInt32LE(localOffset, 42);
    centrals.push(central, name);
    localOffset += local.length + name.length + data.length;
  }
  const centralSize = centrals.reduce((total, buffer) => total + buffer.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(localOffset, 16);
  return new Uint8Array(Buffer.concat([...locals, ...centrals, end]));
}

test('explicit profile restore imports missing paths and preserves existing settings or scores', async () => {
  const storage = await loadStorage();
  storage.writeFile('LR2files/Config/keyconfig_def.xml', new Uint8Array([9, 8, 7]));
  const result = await storage.restoreUserData(syntheticStoredZip().buffer);
  assert.equal(result.restored, 2);
  assert.equal(result.skipped, 1);
  assert.deepEqual(Array.from(storage.readFile('LR2files/Config/keyconfig_def.xml')), [9, 8, 7]);
  assert.equal(new TextDecoder().decode(storage.readFile('LR2files/Theme/LR2/Select/select.csv')), 'synthetic skin sentinel');
  assert.equal(new TextDecoder().decode(storage.readFile('LR2files/Sound/lr2/decide.wav')), 'synthetic silent sound sentinel');
});

function streamResponse(bytes, options = {}) {
  let offset = 0;
  let cancelled = false;
  const chunkSize = options.chunkSize || 17;
  return {
    ok: options.ok !== false,
    status: options.status || 200,
    headers: { get(name) { return name.toLowerCase() === 'content-length' && options.noLength !== true ? String(bytes.length) : null; } },
    body: {
      getReader() {
        return {
          async read() {
            if (offset >= bytes.length) return { done: true };
            const value = bytes.subarray(offset, Math.min(bytes.length, offset + chunkSize));
            offset += value.length;
            return { done: false, value };
          },
          async cancel() { cancelled = true; },
        };
      },
      async cancel() { cancelled = true; },
    },
    wasCancelled() { return cancelled; },
  };
}

test('archive paths retain Japanese and spaces while rejecting traversal', async () => {
  const storage = await loadStorage();
  assert.equal(storage.sanitizeArchivePath('LR2beta3\\曲 名\\silent chart.bms'), 'LR2beta3/曲 名/silent chart.bms');
  assert.equal(storage.sanitizeArchivePath('C:\\BMS\\folder with spaces\\song.bme'), 'BMS/folder with spaces/song.bme');
  assert.equal(storage.sanitizeArchivePath('../escape.bms'), null);
  assert.equal(storage.sanitizeArchivePath('safe/../../escape.bms'), null);
});

test('site asset and optional backend URLs stay under a GitHub Pages project subpath', async () => {
  const storage = await loadStorage();
  assert.equal(storage.appAssetUrl('openlr2.wasm'), 'https://pages.example/OpenLR2-Web/openlr2.wasm');
  assert.equal(storage.appAssetUrl('vendor/7z-wasm.wasm'), 'https://pages.example/OpenLR2-Web/vendor/7z-wasm.wasm');
  assert.equal(storage.appAssetUrl('api/health'), 'https://pages.example/OpenLR2-Web/api/health');
});

test('custom proxy template validates and persists with blank disabled by default', async () => {
  const localData = new Map();
  const storage = await loadStorage(undefined, localData);
  assert.equal(storage.getCorsProxyTemplate(), '');
  assert.equal(storage.setCorsProxyTemplate(''), '');
  assert.equal(storage.getCorsProxyTemplate(), '');
  const template = 'https://proxy.example/fetch?target={url}';
  assert.equal(storage.setCorsProxyTemplate(template), template);
  assert.equal(storage.getCorsProxyTemplate(), template);
  const afterReload = await loadStorage(undefined, localData);
  assert.equal(afterReload.getCorsProxyTemplate(), template);
  assert.throws(() => storage.validateCorsProxyTemplate('http://proxy.example/?url={url}'), /HTTPS/);
  assert.throws(() => storage.validateCorsProxyTemplate('https://proxy.example/fetch'), /exactly one/);
  assert.throws(() => storage.validateCorsProxyTemplate('https://proxy.example/?url={url}&again={url}'), /exactly one/);
  assert.throws(() => storage.validateCorsProxyTemplate('https://user:pass@proxy.example/?url={url}'), /credentials/);
  assert.throws(() => storage.validateCorsProxyTemplate('https://proxy.example/?token=secret&url={url}'), /token/);
  assert.throws(() => storage.validateCorsProxyTemplate('https://127.0.0.1/?url={url}'), /public host/);
});

test('public metadata fetch is direct by default and encodes an opted-in proxy target once', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    return { ok: true, status: 200, text: async () => '{"name":"Synthetic table"}' };
  };
  const localData = new Map();
  const storage = await loadStorage(fetchImpl, localData);
  await storage.fetchText('https://table.example/index.json?mode=synthetic');
  assert.equal(calls[0].url, 'https://table.example/index.json?mode=synthetic');
  assert.equal(calls[0].options.credentials, 'omit');
  assert.equal(calls[0].options.referrerPolicy, 'no-referrer');
  assert.equal('headers' in calls[0].options, false);
  storage.setCorsProxyTemplate('https://proxy.example/fetch?target={url}');
  await storage.fetchText('https://table.example/index.json?mode=synthetic');
  assert.equal(calls[1].url, 'https://proxy.example/fetch?target=https%3A%2F%2Ftable.example%2Findex.json%3Fmode%3Dsynthetic');
  assert.equal(calls[1].options.credentials, 'omit');
  assert.equal(storage.eligiblePublicUrl('https://table.example/index.json?access_token=secret'), null);
  assert.equal(storage.eligiblePublicUrl('https://table.example/index.json?sig=secret'), null);
  assert.equal(storage.eligiblePublicUrl('http://table.example/index.json'), null);
  await assert.rejects(storage.fetchText('https://table.example/index.json?access_token=secret'), error => error.code === 'INELIGIBLE_URL');
  await assert.rejects(storage.fetchText('http://127.0.0.1/private/data.json'), error => error.code === 'INELIGIBLE_URL');
  await assert.rejects(storage.fetchText('https://10.2.3.4/private/data.json'), error => error.code === 'INELIGIBLE_URL');
  await assert.rejects(storage.fetchText('https://[::1]/private/data.json'), error => error.code === 'INELIGIBLE_URL');
  await assert.rejects(storage.fetchText('https://table.example/assets/private-song.mp3'), error => error.code === 'INELIGIBLE_URL');
  assert.equal(calls.length, 2, 'invalid or private metadata URLs must not reach fetch or the proxy');
});

test('HTTP errors stay distinct from direct and configured-proxy CORS/network failures', async () => {
  let failure = 'http';
  const fetchImpl = async () => {
    if (failure === 'network') throw new TypeError('blocked');
    return { ok: false, status: 503, text: async () => 'unavailable' };
  };
  const storage = await loadStorage(fetchImpl);
  await assert.rejects(storage.fetchText('https://table.example/index.json'), error => error.code === 'HTTP_ERROR' && error.status === 503);
  failure = 'network';
  await assert.rejects(storage.fetchText('https://table.example/index.json'), error => error.code === 'CORS_OR_NETWORK' && /Direct/.test(error.message));
  storage.setCorsProxyTemplate('https://proxy.example/fetch?target={url}');
  await assert.rejects(storage.fetchText('https://table.example/index.json'), error => error.code === 'CORS_OR_NETWORK' && /Configured proxy/.test(error.message));
  failure = 'http';
  await assert.rejects(storage.fetchText('https://table.example/index.json'), error => error.code === 'HTTP_ERROR' && error.status === 503 && /configured proxy/.test(error.message));
});

test('public metadata requests follow redirects only to public HTTPS destinations', async () => {
  const calls = [];
  const storage = await loadStorage(async (url, options) => {
    calls.push({ url: String(url), options });
    return { ok: true, status: 200, redirected: true, url: 'https://cdn.example/metadata/index.json', text: async () => '{"redirected":true}' };
  });
  assert.equal(await storage.fetchText('https://table.example/redirect.json'), '{"redirected":true}');
  assert.equal(calls[0].options.redirect, 'follow');
  assert.equal(calls[0].options.credentials, 'omit');
  assert.equal(calls[0].options.referrerPolicy, 'no-referrer');
});

test('metadata and archive redirects to private, secret, or insecure targets are rejected', async () => {
  let bodyReads = 0;
  const storage = await loadStorage(async () => ({
    ok: true, status: 200, redirected: true,
    url: 'https://192.168.1.10/private?token=local-secret',
    text: async () => { bodyReads++; return '{}'; },
    headers: { get: () => null }, body: null,
  }));
  await assert.rejects(storage.fetchText('https://table.example/redirect.json'), error => error.code === 'UNSAFE_REDIRECT');
  await assert.rejects(storage.downloadPublicFile('https://files.example/package.zip'), error => error.code === 'UNSAFE_REDIRECT');
  assert.equal(bodyReads, 0, 'unsafe redirect bodies are not consumed');
  for (const url of [
    'http://files.example/package.zip',
    'https://user:pass@files.example/package.zip',
    'https://files.example/package.zip?signature=secret',
    'https://files.example/package.zip?sig=secret',
    'https://files.example/secret/package.zip',
    'https://localhost/package.zip',
    'https://169.254.169.254/latest/meta-data/',
  ]) {
    await assert.rejects(storage.downloadPublicFile(url), error => error.code === 'INELIGIBLE_URL');
  }
});

test('relative metadata requests stay same-origin and follow same-origin redirects', async () => {
  let request;
  const storage = await loadStorage(async (url, options) => {
    request = { url: String(url), options };
    return { ok: true, status: 200, text: async () => '{"relative":true}' };
  });
  assert.equal(await storage.fetchText('tables/index.json'), '{"relative":true}');
  assert.equal(request.url, 'tables/index.json');
  assert.equal(request.options.mode, 'same-origin');
  assert.equal(request.options.redirect, 'follow');
  assert.equal(request.options.credentials, 'omit');
});

test('explicit public file download uses direct or opted-in proxy transport for a synthetic Archive.org-style ZIP', async () => {
  const calls = [];
  const fixture = syntheticStoredZip();
  const localData = new Map();
  const storage = await loadStorage(async (url, options) => {
    calls.push({ url: String(url), options });
    return streamResponse(fixture);
  }, localData);
  const progress = [];
  const direct = await storage.downloadPublicFile('https://files.example/packages/synthetic.zip', {
    signal: new AbortController().signal, maxBytes: 4096, onProgress: p => progress.push(p),
  });
  assert.equal(calls[0].url, 'https://files.example/packages/synthetic.zip');
  assert.equal(calls[0].options.credentials, 'omit');
  assert.equal(calls[0].options.redirect, 'follow');
  assert.equal(calls[0].options.referrerPolicy, 'no-referrer');
  assert.equal('headers' in calls[0].options, false);
  assert.equal(direct.filename, 'synthetic.zip');
  assert.equal(direct.bytes, fixture.length);
  assert.deepEqual(Buffer.from(direct.buffer), Buffer.from(fixture));
  assert.ok(progress.length > 0);

  storage.setCorsProxyTemplate('https://proxy.example/fetch?target={url}');
  const archiveStyleUrl = 'https://web.archive.org/web/20250124085742id_/http://assets.example/LR2_100201.zip';
  const proxied = await storage.downloadPublicFile(archiveStyleUrl);
  assert.equal(calls[1].url, 'https://proxy.example/fetch?target=' + encodeURIComponent(archiveStyleUrl));
  assert.equal(calls[1].options.credentials, 'omit');
  assert.equal(calls[1].options.referrerPolicy, 'no-referrer');
  assert.equal('headers' in calls[1].options, false);
  assert.equal(proxied.viaProxy, true);
  assert.equal(proxied.filename, 'LR2_100201.zip');
  assert.deepEqual(Buffer.from(proxied.buffer), Buffer.from(fixture));
  const installed = await storage.installLr2AssetsFromZip(proxied.buffer);
  assert.equal(installed.files, 3);
  assert.equal(storage.hasRequiredAssets(), true);
});

test('explicit public file download keeps the optional local backend as an available proxy route', async () => {
  const fixture = syntheticStoredZip();
  const calls = [];
  const storage = await loadStorage(async (url, options) => {
    calls.push({ url: String(url), options });
    if (String(url).endsWith('/api/health')) return { ok: true, json: async () => ({ openlr2Proxy: true }) };
    return streamResponse(fixture);
  });
  assert.equal(await storage.detectBackend(), true);
  const result = await storage.downloadPublicFile('https://packages.example/synthetic.zip');
  assert.equal(calls[1].url, storage.appAssetUrl('api/proxy') + '?url=' + encodeURIComponent('https://packages.example/synthetic.zip'));
  assert.equal(result.viaProxy, true);
  assert.deepEqual(Buffer.from(result.buffer), Buffer.from(fixture));
});

test('fixed archive.org preset uses bounded browser transport and installs mocked ZIP directly and through configured proxy', async () => {
  const fixture = syntheticStoredZip();
  const calls = [];
  const localData = new Map();
  const storage = await loadStorage(async (url, options) => {
    calls.push({ url: String(url), options });
    return streamResponse(fixture);
  }, localData);
  assert.equal(storage.backendAvailable, false);
  const direct = await storage.downloadAndInstallLr2Assets();
  assert.equal(calls[0].url, storage.LR2_ASSET_URL);
  assert.equal(calls[0].options.redirect, 'follow');
  assert.equal(calls[0].options.credentials, 'omit');
  assert.equal(direct.files, 3);
  assert.equal(storage.hasRequiredAssets(), true);

  const proxiedData = new Map();
  const proxiedStorage = await loadStorage(async (url, options) => {
    calls.push({ url: String(url), options });
    return streamResponse(fixture);
  }, proxiedData);
  proxiedStorage.setCorsProxyTemplate('https://proxy.example/fetch?target={url}');
  const proxied = await proxiedStorage.downloadAndInstallLr2Assets();
  assert.equal(calls[1].url, 'https://proxy.example/fetch?target=' + encodeURIComponent(proxiedStorage.LR2_ASSET_URL));
  assert.equal(calls[1].options.redirect, 'follow');
  assert.equal(proxied.files, 3);
  assert.equal(proxiedStorage.hasRequiredAssets(), true);
});

test('fixed archive.org preset retains the optional local backend route when detected', async () => {
  const fixture = syntheticStoredZip();
  const calls = [];
  const storage = await loadStorage(async (url, options) => {
    calls.push({ url: String(url), options });
    if (String(url).endsWith('/api/health')) return { ok: true, json: async () => ({ openlr2Proxy: true }) };
    return streamResponse(fixture);
  });
  assert.equal(await storage.detectBackend(), true);
  const result = await storage.downloadAndInstallLr2Assets();
  assert.equal(calls[1].url, storage.appAssetUrl('api/proxy') + '?url=' + encodeURIComponent(storage.LR2_ASSET_URL));
  assert.equal(result.files, 3);
  assert.equal(storage.hasRequiredAssets(), true);
});

test('fixed archive.org preset honors an explicitly saved proxy ahead of the optional backend', async () => {
  const fixture = syntheticStoredZip();
  const calls = [];
  const storage = await loadStorage(async (url, options) => {
    calls.push({ url: String(url), options });
    if (String(url).endsWith('/api/health')) return { ok: true, json: async () => ({ openlr2Proxy: true }) };
    return streamResponse(fixture);
  });
  assert.equal(await storage.detectBackend(), true);
  storage.setCorsProxyTemplate('https://proxy.example/fetch?target={url}');
  const result = await storage.downloadAndInstallLr2Assets();
  assert.equal(calls[1].url, 'https://proxy.example/fetch?target=' + encodeURIComponent(storage.LR2_ASSET_URL));
  assert.equal(result.files, 3);
  assert.equal(storage.hasRequiredAssets(), true);
});

test('explicit download rejects invalid proxy, ineligible URL and oversized content without fallback', async () => {
  let calls = 0;
  let response;
  const storage = await loadStorage(async () => { calls++; return response; });
  storage.setCorsProxyTemplate('');
  await assert.rejects(storage.downloadPublicFile('file:///private/package.zip'), error => error.code === 'INELIGIBLE_URL');
  await assert.rejects(storage.downloadPublicFile('https://files.example/package.zip?access_token=secret'), error => error.code === 'INELIGIBLE_URL');
  await assert.rejects(storage.downloadPublicFile('https://files.example/track.mp3'), error => error.code === 'INELIGIBLE_URL');
  assert.equal(calls, 0);
  assert.throws(() => storage.setCorsProxyTemplate('https://proxy.example/?url='), /plain proxy URL or \?url= without \{url\}/);
  const body = streamResponse(new Uint8Array([1, 2, 3, 4, 5]));
  response = body;
  await assert.rejects(storage.downloadPublicFile('https://files.example/synthetic.dat', { maxBytes: 4 }), error => error.code === 'TOO_LARGE');
  assert.equal(calls, 1);
  assert.equal(body.wasCancelled(), true);
  const streamed = streamResponse(new Uint8Array([1, 2, 3, 4, 5]), { noLength: true, chunkSize: 3 });
  response = streamed;
  await assert.rejects(storage.downloadPublicFile('https://files.example/synthetic.dat', { maxBytes: 4 }), error => error.code === 'TOO_LARGE');
  assert.equal(calls, 2);
  assert.equal(streamed.wasCancelled(), true);
});

test('explicit download reports HTTP/network errors and supports cancellation', async () => {
  let behavior = 'http';
  const fixture = new Uint8Array([0x7b, 0x7d]);
  const calls = [];
  const storage = await loadStorage(async (_url, options) => {
    calls.push(options);
    if (behavior === 'network') throw new TypeError('blocked');
    if (behavior === 'redirect') return streamResponse(fixture);
    if (behavior === 'cancel') return await new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
    return { ok: false, status: 502, headers: { get: () => null } };
  });
  await assert.rejects(storage.downloadPublicFile('https://files.example/synthetic.json'), error => error.code === 'HTTP_ERROR' && error.status === 502);
  behavior = 'network';
  await assert.rejects(storage.downloadPublicFile('https://files.example/synthetic.json'), error => error.code === 'CORS_OR_NETWORK' && /Direct/.test(error.message));
  behavior = 'redirect';
  const redirected = await storage.downloadPublicFile('https://files.example/synthetic.json');
  assert.equal(calls.at(-1).redirect, 'follow');
  assert.deepEqual(Buffer.from(redirected.buffer), Buffer.from(fixture));
  storage.setCorsProxyTemplate('https://proxy.example/fetch?target={url}');
  behavior = 'http';
  await assert.rejects(storage.downloadPublicFile('https://files.example/synthetic.json'), error => error.code === 'HTTP_ERROR' && /configured proxy/.test(error.message));
  behavior = 'cancel';
  const controller = new AbortController();
  const pending = storage.downloadPublicFile('https://files.example/synthetic.json', { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, error => error.code === 'CANCELLED');
});

test('Pixeldrain HTTP 403 details are bounded, actionable and distinct from CORS failures', async () => {
  const payload = new TextEncoder().encode(JSON.stringify({
    value: 'hotlink_detected',
    message: 'Download request rejected by provider; token=PRIVATE123 https://pixeldrain.com/api/file/private',
  }));
  const directResponse = streamResponse(payload, { ok: false, status: 403, chunkSize: 11 });
  const calls = [];
  const storage = await loadStorage(async (url, options) => {
    calls.push({ url, options });
    return directResponse;
  });
  await assert.rejects(
    storage.downloadPublicFile('https://pixeldrain.com/api/file/synthetic-id'),
    error => error.code === 'HTTP_ERROR' && error.status === 403 &&
      error.providerCode === 'hotlink_detected' &&
      /Download request rejected by provider/.test(error.message) &&
      !/PRIVATE123/.test(error.message) && /\[URL\]/.test(error.message) &&
      /open the Pixeldrain file page/i.test(error.message) &&
      /Import files/i.test(error.message)
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.credentials, 'omit');
  assert.equal(calls[0].options.referrerPolicy, 'no-referrer');
  assert.equal(directResponse.wasCancelled(), false);

  const captchaPayload = new TextEncoder().encode(JSON.stringify({
    value: 'file_rate_limited_captcha_required',
    message: 'CAPTCHA required',
  }));
  const captchaResponse = streamResponse(captchaPayload, { ok: false, status: 403, chunkSize: 9 });
  const captchaStorage = await loadStorage(async () => captchaResponse);
  await assert.rejects(
    captchaStorage.downloadPublicFile('https://pixeldrain.com/api/file/synthetic-id'),
    error => error.providerCode === 'file_rate_limited_captcha_required' && /CAPTCHA/.test(error.message)
  );

  const oversizedText = '{"value":"hotlink_detected","message":"' + 'x'.repeat(20000) + '"}';
  const oversized = streamResponse(new TextEncoder().encode(oversizedText), { ok: false, status: 403, chunkSize: 5000 });
  const boundedStorage = await loadStorage(async () => oversized);
  await assert.rejects(
    boundedStorage.downloadPublicFile('https://pixeldrain.com/api/file/synthetic-id'),
    error => error.code === 'HTTP_ERROR' && error.status === 403 && !error.providerCode
  );
  assert.equal(oversized.wasCancelled(), true);

  let stalledCancelled = false;
  const stalled = {
    ok: false, status: 403, headers: { get: () => null },
    body: { getReader() { return {
      read() { return new Promise(() => {}); },
      async cancel() { stalledCancelled = true; },
      releaseLock() {},
    }; } },
  };
  const stalledStorage = await loadStorage(async () => stalled);
  const start = Date.now();
  await assert.rejects(
    stalledStorage.downloadPublicFile('https://pixeldrain.com/api/file/synthetic-id'),
    error => error.code === 'HTTP_ERROR' && error.status === 403 && !error.providerCode
  );
  assert.ok(Date.now() - start < 3000, 'error-body parsing has a bounded time');
  assert.equal(stalledCancelled, true);
});

test('Pixeldrain .net filesystem HTTP errors expose API value and message', async () => {
  const payload = new TextEncoder().encode(JSON.stringify({
    value: 'permission_denied',
    message: 'Read permission is not enabled for this shared path',
  }));
  const storage = await loadStorage(async () => streamResponse(payload, { ok: false, status: 403 }));
  await assert.rejects(
    storage.downloadPublicFile('https://pixeldrain.net/api/filesystem/synthetic-id/folder/file.7z'),
    error => error.code === 'HTTP_ERROR' && error.status === 403 &&
      error.providerCode === 'permission_denied' &&
      /Read permission is not enabled/.test(error.message) &&
      /Pixeldrain file page/.test(error.message)
  );
});

test('configured alternate roots, direct root files, spaces and exact MD5 are indexed', async () => {
  const storage = await loadStorage();
  const chartA = Buffer.from('#TITLE Direct Root Silent\n#BPM 120\n#00111:01\n', 'ascii');
  const chartB = Buffer.from('#TITLE Alternate Root Silent\n#BPM 180\n#00111:01\n', 'ascii');
  storage.writeFile('LR2files/Config/config.xml', new TextEncoder().encode('<config><jukebox><path>LR2files/BMS/</path><path>LR2files/Songs With Space/</path></jukebox></config>\n'));
  storage.writeFile('LR2files/BMS/direct silent.bms', chartA);
  storage.writeFile('LR2files/Songs With Space/日本語 folder/alternate silent.bms', chartB);
  const indexed = await storage.scanCharts();
  const md5A = crypto.createHash('md5').update(chartA).digest('hex');
  const md5B = crypto.createHash('md5').update(chartB).digest('hex');
  assert.equal(storage.findChartByHash(md5A, indexed).path, 'LR2files/BMS/direct silent.bms');
  assert.equal(storage.findChartByHash(md5B, indexed).path, 'LR2files/Songs With Space/日本語 folder/alternate silent.bms');
  assert.equal(indexed.size, 2);
  // The persisted cache must be reused without changing chart identity.
  const second = await storage.scanCharts();
  assert.equal(second.get(md5B).path, 'LR2files/Songs With Space/日本語 folder/alternate silent.bms');
});

test('CP932 launcher config paths decode and scan Japanese roots', async () => {
  const storage = await loadStorage();
  // CP932 bytes for <path>LR2files/日本語 Path/</path> from the native config encoding.
  const config = Buffer.from('3c636f6e6669673e3c6a756b65626f783e3c706174683e4c523266696c65732f93fa967b8cea20506174682f3c2f706174683e3c2f6a756b65626f783e3c2f636f6e6669673e', 'hex');
  const chart = Buffer.from('#TITLE CP932 Root Silent\n#BPM 120\n#00111:01\n', 'ascii');
  storage.writeFile('LR2files/Config/config.xml', config);
  storage.writeFile('LR2files/日本語 Path/space chart.bms', chart);
  const indexed = await storage.scanCharts();
  const md5 = crypto.createHash('md5').update(chart).digest('hex');
  assert.equal(storage.findChartByHash(md5, indexed).path, 'LR2files/日本語 Path/space chart.bms');
});

test('browser-imported charts are discoverable with a table-only jukebox', async () => {
  const storage = await loadStorage();
  const config = '<config><jukebox><path>LR2files/CustomFolder/TABLES/</path></jukebox></config>';
  storage.writeFile('LR2files/Config/config.xml', new TextEncoder().encode(config));
  const chart = Buffer.from('#TITLE Imported Silent Fixture\n#BPM 120\n#00111:01\n');
  storage.writeFile('LR2files/BMS/imported/chart.bms', chart);
  const digest = crypto.createHash('md5').update(chart).digest('hex');
  const charts = await storage.scanCharts();
  assert.equal(charts.get(digest).path, 'LR2files/BMS/imported/chart.bms');
  assert.equal(new TextDecoder().decode(storage.readFile('LR2files/Config/config.xml')), config);
});

test('default Beta 3 skin and sound trees cannot be removed by path aliases', async () => {
  const { storage, FS } = await loadStorage(null, new Map(), null, { details: true });
  storage.mkdirp('LR2files/Theme/LR2/Select');
  storage.mkdirp('LR2files/Sound/lr2');
  storage.mkdirp('LR2files/Theme/Imported Player Skin');
  storage.writeFile('LR2files/Theme/LR2/Select/select.csv', new TextEncoder().encode('stock skin'));
  storage.writeFile('LR2files/Sound/lr2/decide.wav', new Uint8Array([1, 2, 3]));
  storage.writeFile('LR2files/Sound/lr2.lr2ss', new TextEncoder().encode('stock default sound set'));
  storage.writeFile('LR2files/Sound/lr2-alt.lr2ss', new TextEncoder().encode('stock alternate sound set'));
  storage.writeFile('LR2files/Theme/Imported Player Skin/custom.lr2skin', new Uint8Array([4]));

  assert.equal(storage.isProtectedAssetPath('LR2files/Theme/LR2'), true);
  assert.equal(storage.isProtectedAssetPath('lr2files/theme/lr2/Select/select.csv'), true);
  assert.equal(storage.isProtectedAssetPath('LR2files/Theme/other/../LR2'), true);
  assert.equal(storage.isProtectedAssetPath('/persist/LR2files/SOUND/LR2/decide.wav'), true);
  assert.equal(storage.isProtectedAssetPath('LR2files/Sound/../Sound/LR2.lr2ss'), true);
  assert.equal(storage.isProtectedAssetPath('/persist/lr2files/sound/LR2-ALT.LR2SS'), true);
  assert.equal(storage.isProtectedAssetPath('LR2files/Theme/LR2custom'), false);
  assert.equal(storage.removeRecursive('LR2files/Theme'), false, 'the default tree parent is protected');
  assert.equal(storage.removeRecursive('LR2files/Theme/LR2'), false);
  assert.equal(storage.unlink('LR2files/Sound/LR2/decide.wav'), false);
  assert.equal(storage.unlink('LR2files/Sound/lr2.lr2ss'), false);
  assert.equal(storage.removeRecursive('/persist/LR2files/Sound/LR2-alt.lr2ss'), false);
  assert.equal(storage.exists('LR2files/Theme/LR2/Select/select.csv'), true);
  assert.equal(storage.exists('LR2files/Sound/lr2/decide.wav'), true);
  assert.equal(storage.exists('LR2files/Sound/lr2.lr2ss'), true);
  assert.equal(storage.exists('LR2files/Sound/lr2-alt.lr2ss'), true);
  assert.equal(storage.removeRecursive('LR2files/Theme/Imported Player Skin'), true);
  assert.equal(storage.exists('LR2files/Theme/Imported Player Skin/custom.lr2skin'), false);
  assert.ok(FS.analyzePath('/persist/LR2files/Theme/LR2/Select/select.csv').exists);
});

test('atomic replacement keeps prior config and score bytes when temp write or rename fails', async () => {
  const state = await loadStorage(null, new Map(), null, { details: true });
  const targets = [
    ['LR2files/Config/config.xml', new Uint8Array([1, 2, 3])],
    ['LR2files/Database/Score/player.db', new Uint8Array([83, 81, 76, 0, 255])],
  ];
  for (const [path, original] of targets) {
    state.storage.writeFile(path, original);
    const write = state.FS.writeFile.bind(state.FS);
    state.FS.writeFile = (target, bytes) => {
      if (target === '/persist/' + path + '.openlr2tmp') throw new Error('synthetic temp write failure');
      return write(target, bytes);
    };
    assert.throws(() => state.storage.writeFileAtomic(path, new Uint8Array([9, 8, 7])), /synthetic temp write failure/);
    assert.deepEqual(Array.from(state.storage.readFile(path)), Array.from(original), 'temp write failure must retain original bytes: ' + path);
    state.FS.writeFile = write;
    const rename = state.FS.rename.bind(state.FS);
    state.FS.rename = (from, to) => {
      if (to === '/persist/' + path) throw new Error('synthetic rename failure');
      return rename(from, to);
    };
    assert.throws(() => state.storage.writeFileAtomic(path, new Uint8Array([9, 8, 7])), /synthetic rename failure/);
    assert.deepEqual(Array.from(state.storage.readFile(path)), Array.from(original), 'failed replacement must retain original bytes: ' + path);
    state.FS.rename = rename;
  }
});

test('slow IndexedDB cursor restoration finishes before launcher edits and autosave become available', async () => {
  const oldConfig = new TextEncoder().encode('<config><select><sort>1</sort></select></config>');
  const delayedIndexedDB = {
    open() {
      const request = { result: null };
      const db = {
        objectStoreNames: { contains: () => true },
        transaction() {
          const tx = { error: null, oncomplete: null, onerror: null, onabort: null };
          tx.objectStore = () => ({
            openCursor() {
              const req = { result: null, onsuccess: null, onerror: null };
              setTimeout(() => {
                req.result = {
                  value: { path: 'LR2files/Config/config.xml', data: oldConfig.slice().buffer },
                  continue() {
                    setTimeout(() => {
                      req.result = null;
                      req.onsuccess();
                      if (tx.oncomplete) tx.oncomplete();
                    }, 5);
                  },
                };
                req.onsuccess();
              }, 40);
              return req;
            },
          });
          return tx;
        },
      };
      setTimeout(() => { request.result = db; request.onsuccess(); }, 0);
      return request;
    },
  };
  const state = await loadStorage(null, new Map(), null, {
    details: true,
    indexedDB: delayedIndexedDB,
    // Reproduce the old 8 second safety timeout without waiting eight seconds.
    setTimeout(fn, ms, ...args) { return setTimeout(fn, ms === 8000 ? 5 : ms, ...args); },
  });
  state.storage.startAutoPersist();
  const newConfig = new TextEncoder().encode('<config><select><sort>2</sort></select></config>');
  state.storage.writeFile('LR2files/Config/config.xml', newConfig);
  await new Promise(resolve => setTimeout(resolve, 70));
  assert.equal(state.storage.persistent, true);
  assert.equal(state.intervals.length, 1, 'autosave starts only after restoration is complete');
  assert.equal(new TextDecoder().decode(state.storage.readFile('LR2files/Config/config.xml')), new TextDecoder().decode(newConfig));
});
