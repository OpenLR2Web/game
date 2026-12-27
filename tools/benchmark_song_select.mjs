#!/usr/bin/env node
// Deterministic local-library scan benchmark. The chart bytes are synthetic
// metadata-only BMS files; this never reads or fetches audio or song packs.
import fs from 'node:fs';
import vm from 'node:vm';
import { performance } from 'node:perf_hooks';

function makeFs() {
  const dirs = new Set(['/persist']);
  const children = new Map([['/persist', new Set()]]);
  const files = new Map();
  function norm(value) {
    const parts = String(value || '').replace(/\\/g, '/').split('/').filter(Boolean);
    const out = [];
    for (const part of parts) { if (part === '..') out.pop(); else if (part !== '.') out.push(part); }
    return '/' + out.join('/');
  }
  function ensureDir(value) {
    let path = '';
    for (const part of norm(value).split('/').filter(Boolean)) {
      const parent = path || '/';
      path += '/' + part;
      dirs.add(path);
      if (!children.has(path)) children.set(path, new Set());
      if (!children.has(parent)) children.set(parent, new Set());
      children.get(parent).add(part);
    }
  }
  function parentAndName(path) {
    const normalized = norm(path);
    const cut = normalized.lastIndexOf('/');
    return [cut ? normalized.slice(0, cut) : '/', normalized.slice(cut + 1)];
  }
  const FS = {
    analyzePath(path) { const p = norm(path); return { exists: dirs.has(p) || files.has(p) }; },
    isDir(mode) { return (mode & 0x4000) !== 0; },
    stat(path) { const p = norm(path); if (dirs.has(p)) return { mode: 0x4000, size: 0, mtime: new Date(0) }; const f = files.get(p); if (!f) throw Error('ENOENT ' + p); return { mode: 0x8000, size: f.length, mtime: new Date(1) }; },
    readdir(path) { const p = norm(path); if (!dirs.has(p)) throw Error('ENOTDIR ' + p); return ['.', '..', ...(children.get(p) || [])]; },
    mkdir(path) { ensureDir(path); }, mkdirTree(path) { ensureDir(path); },
    readFile(path) { const f = files.get(norm(path)); if (!f) throw Error('ENOENT'); return f.slice(); },
    writeFile(path, bytes) { const p = norm(path); const [parent, name] = parentAndName(p); ensureDir(parent); children.get(parent).add(name); files.set(p, bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes)); },
    rename(from, to) { const a = norm(from), b = norm(to); const value = files.get(a); if (!value) throw Error('ENOENT'); const [ap, an] = parentAndName(a), [bp, bn] = parentAndName(b); ensureDir(bp); children.get(ap).delete(an); children.get(bp).add(bn); files.set(b, value); files.delete(a); },
    unlink(path) { const p = norm(path); const [parent, name] = parentAndName(p); if (!files.delete(p)) throw Error('ENOENT'); children.get(parent)?.delete(name); },
    rmdir(path) { const p = norm(path); const [parent, name] = parentAndName(p); dirs.delete(p); children.get(parent)?.delete(name); children.delete(p); },
  };
  return { FS, writeFile: FS.writeFile };
}

async function loadStorage(FS, storagePath) {
  const context = {
    globalThis: {}, TextEncoder, TextDecoder, URL, URLSearchParams, Uint8Array, ArrayBuffer, DataView,
    Map, Set, Date, JSON, Math, Number, String, RegExp, Object, Promise,
    performance, setTimeout, clearTimeout, window: { addEventListener() {} },
    document: { addEventListener() {}, hidden: false, currentScript: { src: 'https://bench.invalid/js/storage.js' } },
    console, indexedDB: undefined, AbortController, fetch: async () => { throw Error('network is forbidden in benchmark'); },
    localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
  };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(new URL('../web/site/js/md5.js', import.meta.url), 'utf8'), context);
  vm.runInNewContext(fs.readFileSync(storagePath || new URL('../web/site/js/storage.js', import.meta.url), 'utf8'), context);
  await context.LR2Storage.initPersistence({ FS });
  return context.LR2Storage;
}

async function run(size, storagePath) {
  const { FS, writeFile } = makeFs();
  const enc = new TextEncoder();
  writeFile('/persist/LR2files/Config/config.xml', enc.encode('<config><jukebox><path>LR2files/BMS/Bench</path></jukebox></config>'));
  let chartBytes = 0;
  for (let i = 0; i < size; i++) {
    const label = String(i).padStart(6, '0');
    const bytes = enc.encode(`#TITLE Synthetic ${label}\n#BPM 120\n#00111:01\n`);
    chartBytes += bytes.byteLength;
    writeFile(`/persist/LR2files/BMS/Bench/${label}.bms`, bytes);
  }
  const storage = await loadStorage(FS, storagePath);
  const t0 = performance.now();
  let coldYields = 0;
  const cold = await storage.scanCharts(() => { coldYields++; });
  const t1 = performance.now();
  let warmYields = 0;
  const warm = await storage.scanCharts(() => { warmYields++; });
  const t2 = performance.now();
  if (cold.size !== size || warm.size !== size) throw Error(`expected ${size} unique chart hashes, got ${cold.size}/${warm.size}`);
  const keys = [...cold.keys()];
  const probe = performance.now();
  for (const key of keys) if (!storage.findChartByHash(key, cold)) throw Error('missing hash lookup');
  const probeMs = performance.now() - probe;
  return {
    charts: size, chartBytes,
    coldScanMs: +(t1 - t0).toFixed(1), warmScanMs: +(t2 - t1).toFixed(1),
    coldYields, warmYields,
    lookupAllMs: +probeMs.toFixed(1),
    heapAfterWarmScanMB: +(process.memoryUsage().heapUsed / (1024 * 1024)).toFixed(1),
  };
}

for (const size of [10000, 50000]) console.log(JSON.stringify(await run(size, process.argv[2])));
