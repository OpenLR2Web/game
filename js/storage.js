// Persistent filesystem, asset installer, archive import and backup helpers.
//
// All persistent data lives in /persist inside the Emscripten in-memory
// filesystem and is mirrored to IndexedDB by a small incremental adapter.
// Files are written atomically (temp file + rename) where possible and synced
// to IndexedDB in the background.
(function () {
  'use strict';

  const LR2_ASSET_URL =
    'https://web.archive.org/web/20250124085742id_/http://www.dream-pro.info/~lavalse/LR2_100201.zip';

  const REQUIRED_ASSET_FILES = [
    'LR2files/Theme/LR2/Select/select.csv',
    'LR2files/Config/keyconfig_def.xml',
    'LR2files/Sound/lr2/decide.wav',
  ];

  const APP_BASE_URL = (function () {
    try {
      const script = document.currentScript;
      if (script && script.src) return new URL('../', script.src).href;
    } catch (_) {}
    try { return new URL('./', globalThis.location && globalThis.location.href || 'http://localhost/').href; }
    catch (_) { return 'http://localhost/'; }
  })();

  function appAssetUrl(path) {
    return new URL(String(path || ''), APP_BASE_URL).href;
  }

  const S = {
    Module: null,
    FS: null,
    mountPath: '/persist',
    persistent: false,
    syncInFlight: false,
    syncQueued: false,
    syncPromise: null,
    synced: new Map(),
    // Explicit write notifications avoid missing same-size edits when MEMFS
    // timestamps have coarser resolution than consecutive config saves.
    dirty: new Map(),
    dirtySerial: 0,
    dbPromise: null,
    lastSyncAt: 0,
    lastCommittedLauncherSettings: null,
    pendingFallbackToken: null,
    launcherBaselineOverride: null,
    settingsGeneration: 0,
    backendAvailable: false,
    sevenZip: null,
    chartsCache: null,
  };

  // ---------------------------------------------------------------------
  // Filesystem helpers
  // ---------------------------------------------------------------------
  function fsPath(p) {
    if (!p) return S.mountPath;
    if (p.startsWith('/')) return p;
    return S.mountPath + '/' + p;
  }

  function exists(relOrAbs) {
    try {
      return S.FS.analyzePath(fsPath(relOrAbs)).exists;
    } catch (e) {
      return false;
    }
  }

  function isDir(relOrAbs) {
    try {
      return S.FS.isDir(S.FS.stat(fsPath(relOrAbs)).mode);
    } catch (e) {
      return false;
    }
  }

  function mkdirp(relOrAbs) {
    const full = fsPath(relOrAbs);
    const parts = full.split('/').filter(Boolean);
    let cur = '';
    for (const part of parts) {
      cur += '/' + part;
      try {
        S.FS.mkdir(cur);
      } catch (e) {
        if (e && e.errno !== 20 /* EEXIST */) {
          // Some Emscripten builds throw with name ErrnoError.
          try {
            const st = S.FS.stat(cur);
            if (!S.FS.isDir(st.mode)) throw e;
          } catch (e2) {
            throw e;
          }
        }
      }
    }
  }

  function readFile(relOrAbs) {
    return S.FS.readFile(fsPath(relOrAbs));
  }

  function readText(relOrAbs) {
    const data = readFile(relOrAbs);
    if (typeof TextDecoder !== 'undefined') {
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(data);
      } catch (e) {
        try {
          return new TextDecoder('shift_jis').decode(data);
        } catch (e2) {}
      }
    }
    let out = '';
    for (let i = 0; i < data.length; i++) out += String.fromCharCode(data[i]);
    return out;
  }

  function writeFile(relOrAbs, data) {
    const full = fsPath(relOrAbs);
    const idx = full.lastIndexOf('/');
    if (idx > 0) {
      try {
        S.FS.mkdirTree ? S.FS.mkdirTree(full.slice(0, idx)) : mkdirp(full.slice(0, idx));
      } catch (e) {
        mkdirp(full.slice(0, idx));
      }
    }
    S.FS.writeFile(full, data);
    markDirty(relOrAbs);
  }

  function writeFileAtomic(relOrAbs, data) {
    const full = fsPath(relOrAbs);
    const tmp = full + '.openlr2tmp';
    const idx = full.lastIndexOf('/');
    if (idx > 0) mkdirp(full.slice(0, idx));
    try {
      S.FS.writeFile(tmp, data);
      // Rename over an existing file is supported by Emscripten's rename.
      // Never unlink the destination as a fallback. A second rename failure
      // after unlink would destroy the last good config or score file.
      S.FS.rename(tmp, full);
      markDirty(relOrAbs);
    } catch (e) {
      try { S.FS.unlink(tmp); } catch (e2) {}
      throw e;
    }
  }

  const STOCK_ASSET_ROOTS = [
    'lr2files/theme/lr2', 'lr2files/sound/lr2',
    // These stock Beta 3 sound-set descriptors live beside the Sound tree.
    'lr2files/sound/lr2.lr2ss', 'lr2files/sound/lr2-alt.lr2ss',
  ];
  function normalizedRemovalPath(relOrAbs) {
    let raw = String(relOrAbs || '').replace(/\\/g, '/');
    const mount = String(S.mountPath || '/persist').replace(/\\/g, '/').replace(/\/$/, '');
    if (raw.startsWith('/')) {
      if (raw.toLowerCase() === mount.toLowerCase()) return '';
      if (raw.slice(0, mount.length + 1).toLowerCase() !== (mount + '/').toLowerCase()) return '';
      raw = raw.slice(mount.length + 1);
    }
    const parts = [];
    for (const part of raw.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') {
        if (!parts.length) return '';
        parts.pop();
      } else parts.push(part);
    }
    return parts.join('/');
  }

  function isProtectedAssetPath(relOrAbs) {
    const path = normalizedRemovalPath(relOrAbs).toLowerCase();
    if (!path) return true;
    return STOCK_ASSET_ROOTS.some(function (stock) {
      return path === stock || path.startsWith(stock + '/') || stock.startsWith(path + '/');
    });
  }

  function safeRemovalPath(relOrAbs) {
    const relative = normalizedRemovalPath(relOrAbs);
    if (!relative || isProtectedAssetPath(relative)) return '';
    return fsPath(relative);
  }

  function unlink(relOrAbs) {
    const full = safeRemovalPath(relOrAbs);
    if (!full) return false;
    try { S.FS.unlink(full); markDirty(relOrAbs); return true; } catch (e) { return false; }
  }

  function removeRecursive(relOrAbs) {
    const full = safeRemovalPath(relOrAbs);
    if (!full) return false;
    let st;
    try { st = S.FS.stat(full); } catch (e) { return false; }
    if (S.FS.isDir(st.mode)) {
      let names = [];
      try { names = S.FS.readdir(full).filter(n => n !== '.' && n !== '..'); } catch (e) {}
      for (const n of names) if (!removeRecursive(full + '/' + n)) return false;
      try { S.FS.rmdir(full); } catch (e) { return false; }
    } else {
      try { S.FS.unlink(full); } catch (e) { return false; }
    }
    markDirty(relOrAbs);
    return true;
  }

  function listDir(relOrAbs) {
    try {
      return S.FS.readdir(fsPath(relOrAbs)).filter(n => n !== '.' && n !== '..');
    } catch (e) {
      return [];
    }
  }

  function statInfo(relOrAbs) {
    try {
      const st = S.FS.stat(fsPath(relOrAbs));
      return {
        size: st.size || 0,
        mtime: mtimeMsOf(st),
        isDir: S.FS.isDir(st.mode),
      };
    } catch (e) {
      return null;
    }
  }

  // ---------------------------------------------------------------------
  // IndexedDB persistence adapter (mirrors /persist)
  // ---------------------------------------------------------------------
  const DB_NAME = 'openlr2-web-fs';
  const DB_VERSION = 1;
  const STORE = 'files';
  const CORS_PROXY_KEY = 'openlr2-web-cors-proxy-template-v1';
  const CONFIG_FALLBACK_KEY = 'openlr2-web-config-fallback-v1:' + encodeURIComponent(new URL(APP_BASE_URL).pathname);
  const CONFIG_FALLBACK_PATHS = ['LR2files/Config/config.xml', 'LR2files/Config/openlr2-config.xml'];
  const CONFIG_FALLBACK_MAX_BYTES = 1024 * 1024;

  function openDb() {
    if (S.dbPromise) return S.dbPromise;
    S.dbPromise = new Promise(function (resolve, reject) {
      let req;
      try {
        req = indexedDB.open(DB_NAME, DB_VERSION);
      } catch (e) {
        reject(e);
        return;
      }
      req.onupgradeneeded = function () {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: 'path' });
        }
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('IndexedDB open failed')); };
      req.onblocked = function () { reject(new Error('IndexedDB blocked')); };
    });
    return S.dbPromise;
  }

  function mtimeMsOf(st) {
    const m = st && st.mtime;
    if (!m) return 0;
    if (typeof m === 'number') return m < 1e12 ? Math.round(m * 1000) : Math.round(m);
    return new Date(m).getTime() || 0;
  }

  function launcherSettingsApi() {
    const api = globalThis.LR2LauncherSettings;
    return api && Array.isArray(api.fields && api.fields.main) && Array.isArray(api.fields && api.fields.openlr2) ? api : null;
  }

  function settingKeys(api) {
    const keys = new Set(['jukeboxPaths']);
    for (const field of api.fields.main.concat(api.fields.openlr2)) keys.add(field.section + '.' + field.tag);
    for (const pair of api.skinTags || []) keys.add('skin.' + pair[0]);
    keys.add('skin.courseresult');
    return keys;
  }

  function cleanSettings(values, api) {
    if (!values || typeof values !== 'object') return null;
    const out = {};
    const allowed = settingKeys(api);
    for (const key of allowed) {
      if (typeof values[key] === 'string' || typeof values[key] === 'number') {
        const value = String(values[key]);
        if (value.length > 8192) throw new Error('Launcher setting exceeds the emergency save limit');
        out[key] = value;
      }
    }
    return out;
  }

  function readLauncherSettings() {
    const api = launcherSettingsApi();
    if (!api) return null;
    const config = exists(CONFIG_FALLBACK_PATHS[0]) ? readText(CONFIG_FALLBACK_PATHS[0]) : '<config>\n</config>\n';
    const open = exists(CONFIG_FALLBACK_PATHS[1]) ? readText(CONFIG_FALLBACK_PATHS[1]) : '<config>\n</config>\n';
    return cleanSettings(api.readValues(config, open), api);
  }

  function readConfigFallback() {
    let raw;
    try { raw = localStorage.getItem(CONFIG_FALLBACK_KEY); } catch (e) { return null; }
    if (!raw || raw.length > CONFIG_FALLBACK_MAX_BYTES) return null;
    try {
      const snapshot = JSON.parse(raw);
      const api = launcherSettingsApi();
      if (!api || !snapshot || snapshot.version !== 2 || !Number.isSafeInteger(snapshot.generation) ||
          typeof snapshot.token !== 'string' || !snapshot.token || !snapshot.base || !snapshot.settings) return null;
      const base = cleanSettings(snapshot.base, api);
      const settings = cleanSettings(snapshot.settings, api);
      if (!base || !settings) return null;
      return { version: 2, generation: snapshot.generation, token: snapshot.token, base, settings };
    } catch (e) { return null; }
  }

  function writeConfigFallback(values, baseline) {
    const api = launcherSettingsApi();
    if (!api) return null;
    const current = cleanSettings(values || readLauncherSettings(), api);
    if (!current) return null;
    const pending = readConfigFallback();
    const base = cleanSettings(pending ? pending.base : (baseline || S.lastCommittedLauncherSettings || current), api);
    if (!base) return null;
    const snapshot = {
      version: 2,
      generation: Math.max(Number(S.settingsGeneration) || 0, pending ? pending.generation : 0) + 1,
      token: Date.now().toString(36) + '-' + Math.random().toString(36).slice(2),
      base,
      settings: current,
    };
    S.settingsGeneration = snapshot.generation;
    if (JSON.stringify(snapshot).length > CONFIG_FALLBACK_MAX_BYTES) throw new Error('Launcher settings snapshot exceeds the emergency save limit');
    localStorage.setItem(CONFIG_FALLBACK_KEY, JSON.stringify(snapshot));
    return snapshot.token;
  }

  function clearConfigFallback(token) {
    const snapshot = readConfigFallback();
    if (!snapshot || snapshot.token !== token) return false;
    try { localStorage.removeItem(CONFIG_FALLBACK_KEY); return true; } catch (e) { return false; }
  }

  function restoreConfigFallback() {
    const snapshot = readConfigFallback();
    if (!snapshot) return null;
    const api = launcherSettingsApi();
    const hasMainConfig = exists(CONFIG_FALLBACK_PATHS[0]);
    const hasOpenConfig = exists(CONFIG_FALLBACK_PATHS[1]);
    const config = exists(CONFIG_FALLBACK_PATHS[0]) ? readText(CONFIG_FALLBACK_PATHS[0]) : '<config>\n</config>\n';
    const open = exists(CONFIG_FALLBACK_PATHS[1]) ? readText(CONFIG_FALLBACK_PATHS[1]) : '<config>\n</config>\n';
    const current = cleanSettings(api.readValues(config, open), api);
    const merged = { ...current };
    let changed = false;
    for (const key of settingKeys(api)) {
      if (!Object.prototype.hasOwnProperty.call(snapshot.settings, key)) continue;
      const baseValue = snapshot.base[key];
      const savedValue = snapshot.settings[key];
      const currentValue = current[key];
      if (savedValue === baseValue || savedValue === currentValue) continue;
      // A DB value that no longer matches the saved baseline is newer or came
      // from another deliberate edit. Do not replace it with this snapshot.
      const inOpenConfig = api.fields.openlr2.some(field => key === field.section + '.' + field.tag) || key === 'skin.courseresult';
      if ((inOpenConfig ? hasOpenConfig : hasMainConfig) && currentValue !== baseValue) continue;
      merged[key] = savedValue;
      changed = true;
    }
    if (!changed) return snapshot.token;
    try {
      const next = api.applyValues(config, open, merged, { ensurePlayerId: false });
      api.saveConfig(S.Module, globalThis.LR2Storage, next);
      S.settingsGeneration = Math.max(Number(S.settingsGeneration) || 0, snapshot.generation);
      return snapshot.token;
    } catch (e) {
      console.warn('[openlr2-web] launcher settings snapshot restore failed', e);
      return null;
    }
  }

  function walkPersist() {
    const out = [];
    (function walk(dir, rel) {
      let names = [];
      try { names = S.FS.readdir(dir); } catch (e) { return; }
      for (const n of names) {
        if (n === '.' || n === '..') continue;
        const full = dir + '/' + n;
        let st;
        try { st = S.FS.stat(full); } catch (e) { continue; }
        const childRel = rel ? rel + '/' + n : n;
        if (S.FS.isDir(st.mode)) {
          walk(full, childRel);
        } else {
          out.push({ rel: childRel, full: full, size: st.size || 0, mtime: mtimeMsOf(st) });
        }
      }
    })('/persist', '');
    return out;
  }

  function markDirty(relOrAbs) {
    const full = fsPath(relOrAbs);
    const rel = full.replace(/^\/persist\/?/, '');
    if (rel) S.dirty.set(rel, ++S.dirtySerial);
  }

  function initPersistence(Module) {
    S.Module = Module;
    S.FS = Module.FS;
    try {
      if (!exists('/persist')) {
        try { S.FS.mkdir('/persist'); } catch (e) {}
      }
    } catch (e) {
      console.warn('[openlr2-web] could not create /persist', e);
    }
    if (typeof indexedDB === 'undefined') {
      console.warn('[openlr2-web] IndexedDB unavailable; changes will not persist');
      S.persistent = false;
      restoreConfigFallback();
      return Promise.resolve();
    }
    return new Promise(function (resolve) {
      let done = false;
      const finish = function () {
        if (done) return;
        done = true;
        resolve();
      };
      openDb().then(function (db) {
        return new Promise(function (res, rej) {
          const tx = db.transaction(STORE, 'readonly');
          const store = tx.objectStore(STORE);
          const req = store.openCursor();
          S.synced = new Map();
          req.onsuccess = function () {
            const cur = req.result;
            if (!cur) return;
            const rec = cur.value;
            try {
              if (rec && typeof rec.path === 'string') {
                const full = '/persist/' + rec.path;
                const slash = full.lastIndexOf('/');
                try { S.FS.mkdirTree(full.slice(0, slash)); } catch (e) { mkdirp(full.slice(0, slash)); }
                const data = rec.data instanceof Uint8Array
                  ? rec.data
                  : new Uint8Array(rec.data || new ArrayBuffer(0));
                S.FS.writeFile(full, data);
                const st = S.FS.stat(full);
                S.synced.set(rec.path, { size: st.size || data.length, mtime: mtimeMsOf(st) });
              }
            } catch (e) {
              console.warn('[openlr2-web] failed to restore ' + (rec && rec.path), e);
            }
            cur.continue();
          };
          tx.oncomplete = function () { res(); };
          tx.onerror = function () { rej(tx.error || new Error('IndexedDB read failed')); };
          tx.onabort = function () { rej(tx.error || new Error('IndexedDB read aborted')); };
        });
      }).then(function () {
        S.persistent = true;
        S.lastCommittedLauncherSettings = readLauncherSettings();
        const restoredToken = restoreConfigFallback();
        if (restoredToken) {
          return syncNow().then(function () {
            S.lastCommittedLauncherSettings = readLauncherSettings();
            clearConfigFallback(restoredToken);
          });
        }
        return undefined;
      }).then(function () { finish();
      }).catch(function (e) {
        console.warn('[openlr2-web] persistence disabled:', e);
        S.persistent = false;
        restoreConfigFallback();
        finish();
      });
      // Startup remains gated on completion of cursor restoration. Resolving
      // early here let a late cursor overwrite settings edited in the launcher
      // and skipped startAutoPersist because S.persistent was still false.
    });
  }

  async function syncNow() {
    const db = await openDb();
    const files = walkPersist();
    const seen = new Set();
    const changed = [];
    const removed = [];
    for (const f of files) {
      seen.add(f.rel);
      const prev = S.synced.get(f.rel);
      if (S.dirty.has(f.rel) || !prev || prev.size !== f.size || prev.mtime !== f.mtime) {
        changed.push({ ...f, dirtySerial: S.dirty.get(f.rel) || 0 });
      }
    }
    for (const rel of S.synced.keys()) {
      if (!seen.has(rel)) removed.push(rel);
    }
    if (!changed.length && !removed.length) return;
    // Limit one transaction to a reasonable batch so a very large initial
    // library sync does not hold a single long-lived transaction.
    const BATCH = 2000;
    for (let start = 0; start < changed.length || start === 0; start += BATCH) {
      const batch = changed.slice(start, start + BATCH);
      const del = start === 0 ? removed : [];
      if (!batch.length && !del.length) break;
      await new Promise(function (resolve, reject) {
        const tx = db.transaction(STORE, 'readwrite');
        const store = tx.objectStore(STORE);
        const doneFiles = [];
        tx.oncomplete = function () {
          for (const f of doneFiles) {
            S.synced.set(f.rel, { size: f.size, mtime: f.mtime });
            if (f.dirtySerial && S.dirty.get(f.rel) === f.dirtySerial) S.dirty.delete(f.rel);
          }
          for (const rel of del) S.synced.delete(rel);
          resolve();
        };
        tx.onerror = function () { reject(tx.error || new Error('IndexedDB write failed')); };
        tx.onabort = function () { reject(tx.error || new Error('IndexedDB write aborted')); };
        for (const f of batch) {
          let data;
          try { data = S.FS.readFile(f.full); } catch (e) { continue; }
          const copy = new Uint8Array(data.length);
          copy.set(data);
          store.put({ path: f.rel, data: copy.buffer, mtime: f.mtime, size: f.size });
          doneFiles.push(f);
        }
        for (const rel of del) store.delete(rel);
      });
      if (!changed.length) break;
    }
  }

  function persist() {
    // Do this synchronously before the first IndexedDB await so an immediate
    // reload cannot discard the latest launcher setting change.
    try {
      S.pendingFallbackToken = writeConfigFallback(null, S.launcherBaselineOverride);
    }
    catch (e) {
      if (!S.persistent) return Promise.reject(e);
      console.warn('[openlr2-web] settings emergency snapshot failed; IndexedDB remains available', e);
    }
    if (!S.persistent) return Promise.resolve();
    if (S.syncInFlight) {
      S.syncQueued = true;
      return S.syncPromise || Promise.resolve();
    }
    S.syncInFlight = true;
    S.syncPromise = (async function () {
      // Include writes queued while an earlier IndexedDB transaction runs.
      do {
        S.syncQueued = false;
        const committingToken = S.pendingFallbackToken;
        await syncNow();
        S.lastCommittedLauncherSettings = readLauncherSettings();
        if (committingToken) clearConfigFallback(committingToken);
      } while (S.syncQueued);
      S.lastSyncAt = Date.now();
    })().catch(function (e) {
      console.warn('[openlr2-web] persistence sync failed', e);
      throw e;
    }).finally(function () { S.syncInFlight = false; });
    return S.syncPromise;
  }

  function persistLauncherSettings(values, baseline) {
    S.launcherBaselineOverride = baseline || null;
    const result = persist();
    S.launcherBaselineOverride = null;
    return result;
  }

  function hasRequiredAssets() {
    for (const f of REQUIRED_ASSET_FILES) {
      if (!exists(f)) return false;
    }
    return true;
  }

  function missingAssetFiles() {
    return REQUIRED_ASSET_FILES.filter(f => !exists(f));
  }

  // ---------------------------------------------------------------------
  // Network (optional backend proxy)
  // ---------------------------------------------------------------------
  async function detectBackend() {
    try {
      const res = await fetch(appAssetUrl('api/health'), { cache: 'no-store' });
      if (!res.ok) { S.backendAvailable = false; return false; }
      const j = await res.json();
      S.backendAvailable = !!(j && j.openlr2Proxy);
    } catch (e) {
      S.backendAvailable = false;
    }
    return S.backendAvailable;
  }

  function proxyUrl(url) {
    return appAssetUrl('api/proxy') + '?url=' + encodeURIComponent(url);
  }

  function publicHost(hostname) {
    const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
    if (!host || host === 'localhost' || host.endsWith('.localhost') ||
        /\.(?:local|internal|lan|home|test|invalid)$/.test(host)) return false;
    if (/^[0-9.]+$/.test(host)) {
      const octets = host.split('.').map(Number);
      if (octets.length !== 4 || octets.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
      const [a, b] = octets;
      return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
        (a === 100 && b >= 64 && b <= 127) ||
        (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && (b === 0 || b === 168 || (b === 88 && octets[2] === 99))) ||
        (a === 198 && (b === 18 || b === 19 || b === 51)) ||
        (a === 203 && b === 0 && octets[2] === 113));
    }
    // IPv6 literals are intentionally excluded from proxy routing. DNS names
    // and public IPv4 addresses remain available for ordinary public metadata.
    return !host.includes(':');
  }

  function hasSecretQuery(url) {
    for (const key of url.searchParams.keys()) {
      if (/(?:token|secret|password|passwd|auth|credential|session|jwt|signature|(?:^|[_-])sig(?:$|[_-])|api[_-]?key|access[_-]?key)/i.test(key)) return true;
    }
    return false;
  }

  function hasSecretPath(url) {
    return /(?:^|\/)(?:token|secret|password|passwd|auth|credential|session|jwt|signature|sig|api[_-]?key|access[_-]?key)(?:\/|$)/i.test(url.pathname);
  }

  function eligiblePublicUrl(value) {
    let url;
    try { url = new URL(String(value || '')); } catch (_) { return null; }
    if (url.protocol !== 'https:' || url.username || url.password ||
        url.hash || !publicHost(url.hostname) || hasSecretQuery(url) || hasSecretPath(url)) return null;
    if (/\.(?:bms|bme|pms|wav|ogg|mp3|flac|zip|7z|rar|exe|dll)(?:$|\/)/i.test(url.pathname)) return null;
    return url;
  }

  function eligibleUserDownloadUrl(value) {
    let url;
    try { url = new URL(String(value || '')); } catch (_) { return null; }
    if (url.protocol !== 'https:' || url.username || url.password ||
        url.hash || !publicHost(url.hostname) || hasSecretQuery(url) || hasSecretPath(url)) return null;
    if (/\.(?:bms|bme|bml|pms|bmson|wav|ogg|mp3|flac|m4a|aac|exe|dll|so|dylib)(?:$|\/)/i.test(url.pathname)) return null;
    return url;
  }

  function validateCorsProxyTemplate(value) {
    const template = String(value == null ? '' : value).trim();
    if (!template) return '';
    if (template.length > 2048) throw new Error('Proxy template must be at most 2048 characters.');
    if ((template.match(/\{url\}/g) || []).length !== 1 || /[{}]/.test(template.replace('{url}', ''))) {
      throw new Error('Proxy template must contain exactly one literal {url} placeholder (for example, https://proxy.example/fetch?url={url}). A plain proxy URL or ?url= without {url} cannot be activated.');
    }
    if (/[\u0000-\u0020\u007f]/.test(template)) throw new Error('Proxy template cannot contain whitespace or control characters.');
    let parsed;
    try { parsed = new URL(template.replace('{url}', 'https%3A%2F%2Fexample.com%2Fmetadata.json')); }
    catch (_) { throw new Error('Proxy template must be an absolute HTTPS URL containing {url}.'); }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash || !publicHost(parsed.hostname)) {
      throw new Error('Proxy template must use HTTPS and a public host, with no credentials or fragment.');
    }
    if (hasSecretQuery(parsed) || hasSecretPath(parsed)) throw new Error('Proxy template cannot contain token, key, credential, or signature parameters or path segments.');
    return template;
  }

  function safeRedirectEndpoint(value) {
    let url;
    try { url = new URL(String(value || '')); } catch (_) { return null; }
    if (url.protocol !== 'https:' || url.username || url.password || url.hash ||
        !publicHost(url.hostname) || hasSecretQuery(url) || hasSecretPath(url)) return null;
    return url;
  }

  function rejectUnsafeRedirect(res, requestUrl, targetCheck, localBackendProxy) {
    if (!res || !res.redirected) return;
    let finalUrl;
    try { finalUrl = new URL(res.url || ''); } catch (_) { finalUrl = null; }
    const safeLocalBackend = localBackendProxy && finalUrl && finalUrl.origin === location.origin;
    if (safeLocalBackend) return;
    if (finalUrl && targetCheck(finalUrl.href)) return;
    const err = new Error('Redirect target must remain on a public HTTPS URL without credentials, secrets, or private hosts.');
    err.code = 'UNSAFE_REDIRECT';
    throw err;
  }

  function getCorsProxyTemplate() {
    return validateCorsProxyTemplate(localStorage.getItem(CORS_PROXY_KEY) || '');
  }

  function setCorsProxyTemplate(value) {
    const template = validateCorsProxyTemplate(value);
    if (template) localStorage.setItem(CORS_PROXY_KEY, template);
    else localStorage.removeItem(CORS_PROXY_KEY);
    return template;
  }

  function requestError(error, url, viaProxy, proxyKind) {
    const wrapped = new Error((viaProxy ? proxyKind + ' request failed' : 'Direct cross-origin/network request failed') +
      ' for ' + url.origin + url.pathname + '. The browser cannot reliably distinguish a CORS block, network failure, or redirect policy failure; check the source/proxy URL and CORS response headers for every redirect target.');
    wrapped.code = 'CORS_OR_NETWORK';
    wrapped.cause = error;
    return wrapped;
  }

  const HTTP_ERROR_BODY_LIMIT = 16 * 1024;
  const HTTP_ERROR_BODY_TIMEOUT_MS = 1500;

  async function readBoundedHttpErrorJson(res) {
    const body = res && res.body;
    if (!body || typeof body.getReader !== 'function') return null;
    const reader = body.getReader();
    let timer = 0;
    let cancelReader = false;
    try {
      const readBody = async function () {
        const chunks = [];
        let total = 0;
        while (total < HTTP_ERROR_BODY_LIMIT) {
          const part = await reader.read();
          if (!part || part.done) break;
          const bytes = part.value instanceof Uint8Array ? part.value : new Uint8Array(part.value);
          const keep = Math.min(bytes.byteLength, HTTP_ERROR_BODY_LIMIT - total);
          if (keep > 0) {
            chunks.push(bytes.subarray(0, keep));
            total += keep;
          }
          if (keep < bytes.byteLength || total >= HTTP_ERROR_BODY_LIMIT) return { chunks, total, truncated: true };
        }
        return { chunks, total, truncated: false };
      };
      const timeout = new Promise(function (_, reject) {
        timer = setTimeout(function () { cancelReader = true; reject(new Error('HTTP error body read timed out')); }, HTTP_ERROR_BODY_TIMEOUT_MS);
      });
      const payload = await Promise.race([readBody(), timeout]);
      if (payload.truncated || payload.total === 0) {
        cancelReader = payload.truncated;
        return null;
      }
      const out = new Uint8Array(payload.total);
      let offset = 0;
      for (const chunk of payload.chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
      const text = new TextDecoder().decode(out);
      try {
        const json = JSON.parse(text);
        return json && typeof json === 'object' && !Array.isArray(json) ? json : null;
      } catch (_) {
        return null;
      }
    } catch (_) {
      cancelReader = true;
      return null;
    } finally {
      clearTimeout(timer);
      if (cancelReader) {
        try { await reader.cancel(); } catch (_) {}
      }
      try { reader.releaseLock(); } catch (_) {}
    }
  }

  function safeProviderErrorText(value) {
    return String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\b(token|key|secret|signature|password|authorization)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
      .replace(/https?:\/\/[^\s<>'"]+/gi, '[URL]')
      .trim().slice(0, 240);
  }

  function providerErrorGuidance(host, code) {
    if (!/(^|\.)pixeldrain\.(?:com|net)$/i.test(host || '')) return '';
    const normalized = String(code || '').toLowerCase();
    if (normalized.endsWith('_captcha_required') || normalized === 'recaptcha_failed' || normalized === 'recpatcha_failed') {
      return ' Open the Pixeldrain file page and follow its CAPTCHA or access steps there; if the provider permits, download the archive manually and import it with OpenLR2 Web’s Import files action. This app will not bypass those checks.';
    }
    if (normalized === 'hotlink_detected' || normalized === 'embed_not_allowed' || normalized === 'forbidden') {
      return ' Open the Pixeldrain file page and use the download option allowed by the provider; if permitted, import the saved archive with OpenLR2 Web’s Import files action.';
    }
    if (normalized === 'max_concurrent_downloads' || normalized === 'transfer_limit_exceeded' || normalized === 'download_limit_exceeded') {
      return ' Pixeldrain is applying a download or transfer limit. Wait or review the provider page; do not retry repeatedly. If permitted, use its page to download manually and import the saved archive.';
    }
    return ' Check the Pixeldrain file page for the provider’s required action. If manual downloading is permitted, import the saved archive with OpenLR2 Web’s Import files action.';
  }

  async function makeHttpError(res, route, target) {
    const err = new Error('HTTP ' + res.status + ' from ' + route + ' for ' + target.origin + target.pathname);
    err.code = 'HTTP_ERROR';
    err.status = res.status;
    const json = await readBoundedHttpErrorJson(res);
    const providerCode = typeof (json && json.value) === 'string' && /^[a-z0-9_]{1,96}$/i.test(json.value)
      ? json.value : '';
    const providerMessage = safeProviderErrorText(json && json.message);
    if (providerCode) {
      err.providerCode = providerCode;
      err.message += ' (provider code: ' + providerCode + (providerMessage ? '; ' + providerMessage : '') + ')';
      err.message += providerErrorGuidance(target.hostname, providerCode);
    } else if (providerMessage) {
      err.providerMessage = providerMessage;
      err.message += ' (' + providerMessage + ')';
    }
    return err;
  }

  async function fetchPublicText(url, options) {
    const opts = options || {};
    let parsed;
    try { parsed = new URL(String(url || '')); }
    catch (_) {
      const err = new Error('Metadata URL must be an absolute HTTP(S) URL.');
      err.code = 'INVALID_URL';
      throw err;
    }
    const target = eligiblePublicUrl(url);
    if (!target) {
      const err = new Error('Metadata URL must be a public HTTPS URL without credentials, secrets, fragments, private hosts, or audio/archive files.');
      err.code = 'INELIGIBLE_URL';
      throw err;
    }
    const template = getCorsProxyTemplate();
    const customProxy = !!(template && target);
    const localBackendProxy = !!(!customProxy && S.backendAvailable && target);
    const viaProxy = customProxy || localBackendProxy;
    const requestUrl = customProxy
      ? template.replace('{url}', encodeURIComponent(target.href))
      : localBackendProxy ? proxyUrl(target.href) : String(url);
    let res;
    try {
      res = await fetch(requestUrl, {
        credentials: 'omit',
        mode: 'cors',
        redirect: 'follow',
        referrerPolicy: 'no-referrer',
        signal: opts.signal,
      });
    } catch (e) {
      throw requestError(e, target || parsed, viaProxy, customProxy ? 'Configured proxy' : 'Optional local backend proxy');
    }
    rejectUnsafeRedirect(res, requestUrl,
      customProxy || localBackendProxy ? safeRedirectEndpoint : eligiblePublicUrl,
      localBackendProxy);
    if (!res.ok) {
      const route = customProxy ? 'configured proxy' : localBackendProxy ? 'optional local backend proxy' : 'source';
      throw await makeHttpError(res, route, target || parsed);
    }
    return await res.text();
  }

  async function downloadPublicFile(value, options) {
    const opts = options || {};
    const target = eligibleUserDownloadUrl(value);
    if (!target) {
      const err = new Error('Enter a public HTTP(S) file URL without credentials, secret parameters, local/private hosts, or chart/audio/executable file extensions.');
      err.code = 'INELIGIBLE_URL';
      throw err;
    }
    const signal = opts.signal;
    const maxBytes = Math.max(1, Math.min(Number(opts.maxBytes) || 256 * 1024 * 1024, 256 * 1024 * 1024));
    if (signal && signal.aborted) {
      const err = new Error('Download cancelled.'); err.code = 'CANCELLED'; throw err;
    }
    const template = getCorsProxyTemplate();
    const customProxy = !!template;
    const localBackendProxy = !!(!customProxy && S.backendAvailable);
    const viaProxy = customProxy || localBackendProxy;
    const requestUrl = customProxy
      ? template.replace('{url}', encodeURIComponent(target.href))
      : localBackendProxy ? proxyUrl(target.href) : target.href;
    let res;
    try {
      res = await fetch(requestUrl, {
        credentials: 'omit', mode: 'cors', redirect: 'follow', referrerPolicy: 'no-referrer', signal,
      });
    } catch (e) {
      if (signal && signal.aborted) { const err = new Error('Download cancelled.'); err.code = 'CANCELLED'; throw err; }
      throw requestError(e, target, viaProxy, customProxy ? 'Configured proxy' : 'Optional local backend proxy');
    }
    rejectUnsafeRedirect(res, requestUrl,
      viaProxy ? safeRedirectEndpoint : eligibleUserDownloadUrl, localBackendProxy);
    if (!res.ok) {
      const route = customProxy ? 'configured proxy' : localBackendProxy ? 'optional local backend proxy' : 'source';
      throw await makeHttpError(res, route, target);
    }
    const declared = Number(res.headers && res.headers.get('Content-Length')) || 0;
    if (declared > maxBytes) {
      try { if (res.body && res.body.cancel) await res.body.cancel(); } catch (_) {}
      const err = new Error('Download exceeds the ' + maxBytes + ' byte size limit.'); err.code = 'TOO_LARGE'; throw err;
    }
    const abortPromise = signal ? new Promise(function (_, reject) {
      signal.addEventListener('abort', function () { const err = new Error('Download cancelled.'); err.code = 'CANCELLED'; reject(err); }, { once: true });
    }) : null;
    const raceAbort = promise => abortPromise ? Promise.race([promise, abortPromise]) : promise;
    let buffer;
    try {
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const chunks = [];
        let total = 0;
        for (;;) {
          const part = await raceAbort(reader.read());
          if (part.done) break;
          const chunk = part.value instanceof Uint8Array ? part.value : new Uint8Array(part.value);
          total += chunk.byteLength;
          if (total > maxBytes) {
            try { await reader.cancel(); } catch (_) {}
            const err = new Error('Download exceeds the ' + maxBytes + ' byte size limit.'); err.code = 'TOO_LARGE'; throw err;
          }
          chunks.push(chunk);
          if (opts.onProgress) opts.onProgress({ received: total, total: declared, phase: 'download', viaProxy });
        }
        buffer = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) { buffer.set(chunk, offset); offset += chunk.byteLength; }
      } else {
        const data = await raceAbort(res.arrayBuffer());
        if (data.byteLength > maxBytes) { const err = new Error('Download exceeds the ' + maxBytes + ' byte size limit.'); err.code = 'TOO_LARGE'; throw err; }
        buffer = new Uint8Array(data);
        if (opts.onProgress) opts.onProgress({ received: buffer.byteLength, total: declared || buffer.byteLength, phase: 'download', viaProxy });
      }
    } catch (e) {
      if (signal && signal.aborted) { const err = new Error('Download cancelled.'); err.code = 'CANCELLED'; throw err; }
      throw e;
    }
    let filename = target.pathname.slice(target.pathname.lastIndexOf('/') + 1);
    try { filename = decodeURIComponent(filename); } catch (_) {}
    filename = sanitizeArchivePath(filename) || 'download.bin';
    if (filename.includes('/')) filename = filename.slice(filename.lastIndexOf('/') + 1);
    return { buffer: buffer.buffer, filename, bytes: buffer.byteLength, viaProxy };
  }

  async function fetchWithProgress(url, opts, onProgress) {
    const fetchOpts = opts || {};
    let res;
    if (S.backendAvailable && /^https?:\/\//i.test(url)) {
      res = await fetch(proxyUrl(url), fetchOpts);
    } else {
      res = await fetch(url, fetchOpts);
    }
    if (!res.ok) {
      const err = new Error('HTTP ' + res.status + ' for ' + url);
      err.status = res.status;
      throw err;
    }
    const headerTotal = parseInt(res.headers.get('X-Content-Length') || res.headers.get('Content-Length') || '0', 10) || 0;
    if (!res.body || !res.body.getReader) {
      const ab = await res.arrayBuffer();
      if (onProgress) onProgress(ab.byteLength, ab.byteLength || headerTotal, 'download');
      return ab;
    }
    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;
      if (onProgress) onProgress(received, headerTotal, 'download');
    }
    const out = new Uint8Array(received);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.length;
    }
    return out.buffer;
  }

  async function fetchText(url, options) {
    const input = String(url || '');
    if (/^https?:\/\//i.test(input)) return await fetchPublicText(input, options);
    try {
      const opts = options || {};
      const res = await fetch(input, { credentials: 'omit', mode: 'same-origin', redirect: 'follow', referrerPolicy: 'no-referrer', signal: opts.signal });
      if (!res.ok) {
        const err = new Error('HTTP ' + res.status + ' for local URL');
        err.code = 'HTTP_ERROR';
        err.status = res.status;
        throw err;
      }
      return await res.text();
    } catch (e) {
      if (e && e.code) throw e;
      const err = new Error('Local/same-origin request failed. Check the URL and local server.');
      err.code = 'NETWORK_ERROR';
      err.cause = e;
      throw err;
    }
  }

  async function fetchBinary(url, onProgress) {
    return await fetchWithProgress(url, {}, onProgress);
  }

  // ---------------------------------------------------------------------
  // CRC32
  // ---------------------------------------------------------------------
  const crcTable = (function () {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  // ---------------------------------------------------------------------
  // ZIP reader (own central-directory parser for legacy CP932 filenames +
  // fflate raw inflate). Supports stored/deflate and basic ZIP64.
  // ---------------------------------------------------------------------
  const utf8Fatal = (function () {
    try { return new TextDecoder('utf-8', { fatal: true }); } catch (e) { return null; }
  })();
  let sjisDecoder = null;
  try { sjisDecoder = new TextDecoder('shift_jis'); } catch (e) {}

  function decodeZipName(bytes, utf8Flag) {
    if (utf8Flag) {
      try { return new TextDecoder('utf-8').decode(bytes); } catch (e) {}
    }
    if (utf8Fatal) {
      try { return utf8Fatal.decode(bytes); } catch (e) {}
    }
    if (sjisDecoder) {
      try { return sjisDecoder.decode(bytes); } catch (e) {}
    }
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return s;
  }

  function parseZip(arrayBuffer) {
    const u8 = new Uint8Array(arrayBuffer);
    const dv = new DataView(arrayBuffer);
    const len = u8.length;
    if (len < 22) throw new Error('ZIP archive is too small');
    // Locate End Of Central Directory record.
    let eocd = -1;
    const minPos = Math.max(0, len - 22 - 65535);
    for (let i = len - 22; i >= minPos; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('ZIP end-of-central-directory not found');
    let totalEntries = dv.getUint16(eocd + 10, true);
    let cdSize = dv.getUint32(eocd + 12, true);
    let cdOffset = dv.getUint32(eocd + 16, true);
    // ZIP64
    if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      const locator = eocd - 20;
      if (locator >= 0 && dv.getUint32(locator, true) === 0x07064b50) {
        const z64off = Number(dv.getBigUint64(locator + 8, true));
        if (z64off + 56 <= len && dv.getUint32(z64off, true) === 0x06064b50) {
          totalEntries = Number(dv.getBigUint64(z64off + 32, true));
          cdSize = Number(dv.getBigUint64(z64off + 40, true));
          cdOffset = Number(dv.getBigUint64(z64off + 48, true));
        }
      }
    }
    const entries = [];
    let p = cdOffset;
    for (let i = 0; i < totalEntries && p + 46 <= len; i++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const flags = dv.getUint16(p + 8, true);
      const method = dv.getUint16(p + 10, true);
      const crc = dv.getUint32(p + 16, true);
      let compSize = dv.getUint32(p + 20, true);
      let uncompSize = dv.getUint32(p + 24, true);
      const nameLen = dv.getUint16(p + 28, true);
      const extraLen = dv.getUint16(p + 30, true);
      const commentLen = dv.getUint16(p + 32, true);
      const extAttr = dv.getUint32(p + 38, true);
      let localOffset = dv.getUint32(p + 42, true);
      const nameBytes = u8.subarray(p + 46, p + 46 + nameLen);
      // ZIP64 extra field
      if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff) {
        let ep = p + 46 + nameLen;
        const eEnd = ep + extraLen;
        while (ep + 4 <= eEnd) {
          const id = dv.getUint16(ep, true);
          const sz = dv.getUint16(ep + 2, true);
          if (id === 0x0001) {
            let q = ep + 4;
            if (uncompSize === 0xffffffff && q + 8 <= ep + 4 + sz) { uncompSize = Number(dv.getBigUint64(q, true)); q += 8; }
            if (compSize === 0xffffffff && q + 8 <= ep + 4 + sz) { compSize = Number(dv.getBigUint64(q, true)); q += 8; }
            if (localOffset === 0xffffffff && q + 8 <= ep + 4 + sz) { localOffset = Number(dv.getBigUint64(q, true)); q += 8; }
            break;
          }
          ep += 4 + sz;
        }
      }
      entries.push({
        name: decodeZipName(nameBytes, (flags & 0x800) !== 0),
        flags,
        method,
        crc,
        compSize,
        uncompSize,
        localOffset,
        extAttr,
        isDir: (extAttr & 0x10) !== 0 || (u8[p + 46 + nameLen - 1] === 0x2f),
      });
      p += 46 + nameLen + extraLen + commentLen;
    }
    return { u8, dv, entries };
  }

  function sanitizeArchivePath(name) {
    let n = String(name || '').replace(/\\/g, '/');
    n = n.replace(/[\u0000-\u001f]/g, '');
    n = n.replace(/^[A-Za-z]:/, '');
    const parts = n.split('/').filter(seg => seg !== '' && seg !== '.');
    const out = [];
    for (const seg of parts) {
      if (seg === '..') return null; // reject path traversal instead of silently clamping
      out.push(seg);
    }
    return out.join('/');
  }

  function detectCommonRoot(entries) {
    let root = null;
    for (const e of entries) {
      if (e.isDir) continue;
      const n = e.name.replace(/\\/g, '/').replace(/^\/+/, '');
      const idx = n.indexOf('/');
      if (idx <= 0) return null;
      const first = n.slice(0, idx);
      if (root === null) root = first;
      else if (root !== first) return null;
    }
    return root;
  }

  /**
   * Extract a ZIP archive into /persist (or destDir).
   * options: { destDir, stripRoot, skip(relPath), onProgress, label }
   */
  async function extractZip(arrayBuffer, options) {
    const opts = options || {};
    const zip = parseZip(arrayBuffer);
    const destDir = (opts.destDir || '').replace(/^\/+|\/+$/g, '');
    const stripRoot = opts.stripRoot === true;
    let rootPrefix = '';
    if (stripRoot) {
      const root = detectCommonRoot(zip.entries);
      if (root) rootPrefix = root + '/';
    }
    const files = zip.entries.filter(e => !e.isDir);
    const total = files.length;
    let done = 0;
    let bytesWritten = 0;
    let skipped = 0;
    let lastYield = performance.now();
    if (opts.onProgress) opts.onProgress({ phase: 'extract', done: 0, total, bytes: 0, name: '' });

    for (const e of files) {
      let rel = e.name.replace(/\\/g, '/').replace(/^\/+/, '');
      if (rootPrefix && rel.startsWith(rootPrefix)) rel = rel.slice(rootPrefix.length);
      // Strip leading common directory for LR2beta3 archives even if caller did not ask.
      if (!stripRoot && /^LR2beta3\//i.test(rel)) rel = rel.replace(/^LR2beta3\//i, '');
      const clean = sanitizeArchivePath(rel);
      if (!clean) { skipped++; continue; }
      if (opts.skip && opts.skip(clean, e)) { skipped++; done++; continue; }
      if (e.flags & 0x1) throw new Error('Encrypted ZIP entries are not supported: ' + e.name);
      if (e.method !== 0 && e.method !== 8) throw new Error('Unsupported ZIP compression method ' + e.method + ' for ' + e.name);
      // Local file header
      const lh = e.localOffset;
      if (lh + 30 > zip.u8.length || zip.dv.getUint32(lh, true) !== 0x04034b50) {
        throw new Error('Invalid ZIP local header for ' + e.name);
      }
      const nameLen = zip.dv.getUint16(lh + 26, true);
      const extraLen = zip.dv.getUint16(lh + 28, true);
      const dataStart = lh + 30 + nameLen + extraLen;
      if (dataStart + e.compSize > zip.u8.length) throw new Error('Truncated ZIP entry ' + e.name);
      const comp = zip.u8.subarray(dataStart, dataStart + e.compSize);
      let data;
      if (e.method === 0) {
        data = comp;
        if (e.uncompSize >= 0 && e.compSize !== e.uncompSize && e.compSize < e.uncompSize) {
          throw new Error('Stored entry size mismatch for ' + e.name);
        }
      } else {
        try {
          data = globalThis.fflate.inflateSync(comp);
        } catch (err) {
          throw new Error('Failed to inflate ' + e.name + ': ' + err.message);
        }
      }
      if (e.uncompSize !== 0xffffffff && data.length !== e.uncompSize) {
        throw new Error('Size mismatch for ' + e.name + ' (expected ' + e.uncompSize + ', got ' + data.length + ')');
      }
      if (e.crc && crc32(data) !== e.crc) {
        throw new Error('CRC mismatch for ' + e.name);
      }
      const target = (destDir ? destDir + '/' : '') + clean;
      writeFileAtomic(target, data);
      bytesWritten += data.length;
      done++;
      if (opts.onProgress && (done % 8 === 0 || done === total)) {
        opts.onProgress({ phase: 'extract', done, total, bytes: bytesWritten, name: clean });
      }
      const now = performance.now();
      if (now - lastYield > 40) {
        lastYield = now;
        await new Promise(r => setTimeout(r, 0));
      }
    }
    if (opts.onProgress) opts.onProgress({ phase: 'extract', done: total, total, bytes: bytesWritten, name: '' });
    return { files: done, skipped, bytes: bytesWritten };
  }

  // ---------------------------------------------------------------------
  // 7-Zip extraction via vendored 7z-wasm
  // ---------------------------------------------------------------------
  async function extract7z(bytes, options) {
    const opts = options || {};
    if (typeof globalThis.SevenZip !== 'function') {
      throw new Error('7z extractor is not loaded');
    }
    if (opts.onProgress) opts.onProgress({ phase: 'extract', done: 0, total: 0, bytes: 0, name: 'Starting 7-Zip...' });
    const z = await globalThis.SevenZip({
      locateFile: function (path) {
        if (path.endsWith('.wasm')) return appAssetUrl('vendor/7z-wasm.wasm');
        return path;
      },
      print: function () {},
      printErr: function () {},
    });
    const FS = z.FS;
    if (!FS) throw new Error('7z filesystem unavailable');
    try { FS.unlink('/in.7z'); } catch (e) {}
    try { FS.unlink('/in.7z'); } catch (e) {}
    try { FS.mkdir('/out'); } catch (e) {}
    try {
      const old = FS.readdir('/out').filter(n => n !== '.' && n !== '..');
      for (const n of old) {
        try { FS.unlink('/out/' + n); } catch (e) {}
      }
    } catch (e) {}
    FS.writeFile('/in.7z', bytes);
    const args = ['x', '-y', '-o/out', '/in.7z'];
    z.callMain(args);
    // Walk extracted tree
    const outFiles = [];
    function walk(dir, rel) {
      let names = [];
      try { names = FS.readdir(dir).filter(n => n !== '.' && n !== '..'); } catch (e) {}
      for (const n of names) {
        const full = dir + '/' + n;
        const r = rel ? rel + '/' + n : n;
        let st;
        try { st = FS.stat(full); } catch (e) { continue; }
        if (FS.isDir(st.mode)) walk(full, r);
        else outFiles.push({ full, rel: r, size: st.size || 0 });
      }
    }
    walk('/out', '');
    const destDir = (opts.destDir || '').replace(/^\/+|\/+$/g, '');
    let done = 0;
    let bytesWritten = 0;
    let skipped = 0;
    let lastYield = performance.now();
    for (const f of outFiles) {
      const clean = sanitizeArchivePath(f.rel);
      if (!clean) { skipped++; done++; continue; }
      if (opts.skip && opts.skip(clean, f)) { skipped++; done++; continue; }
      const data = FS.readFile(f.full);
      const target = (destDir ? destDir + '/' : '') + clean;
      writeFileAtomic(target, data);
      bytesWritten += data.length;
      done++;
      if (opts.onProgress && (done % 4 === 0 || done === outFiles.length)) {
        opts.onProgress({ phase: 'extract', done, total: outFiles.length, bytes: bytesWritten, name: clean });
      }
      const now = performance.now();
      if (now - lastYield > 40) {
        lastYield = now;
        await new Promise(r => setTimeout(r, 0));
      }
    }
    try { FS.unlink('/in.7z'); } catch (e) {}
    if (opts.onProgress) opts.onProgress({ phase: 'extract', done: outFiles.length, total: outFiles.length, bytes: bytesWritten, name: '' });
    return { files: done, skipped, bytes: bytesWritten };
  }

  async function extractArchive(arrayBuffer, filename, options) {
    const lower = String(filename || '').toLowerCase();
    if (lower.endsWith('.zip')) {
      return await extractZip(arrayBuffer, options);
    }
    if (typeof globalThis.SevenZip === 'function' && !/\.(tar|gz|tgz)$/i.test(lower)) {
      // 7z-wasm handles 7z, rar, and other archive types; use it for
      // everything that is not a plain ZIP.
      return await extract7z(new Uint8Array(arrayBuffer), options);
    }
    return await extractZip(arrayBuffer, options);
  }

  // ---------------------------------------------------------------------
  // LR2 Beta 3 asset installation
  // ---------------------------------------------------------------------
  function isLr2Binary(rel) {
    return /\.(exe|dll|so|dylib)$/i.test(rel);
  }

  async function installLr2AssetsFromZip(arrayBuffer, onProgress) {
    const res = await extractZip(arrayBuffer, {
      stripRoot: true,
      skip: function (rel) { return isLr2Binary(rel); },
      onProgress: onProgress,
    });
    await persist();
    if (!hasRequiredAssets()) {
      throw new Error('The ZIP was extracted but required LR2 files are missing: ' + missingAssetFiles().join(', '));
    }
    return res;
  }

  async function downloadAndInstallLr2Assets(onProgress, options) {
    const opts = options || {};
    if (onProgress) onProgress({ phase: 'download', done: 0, total: 0, bytes: 0, name: 'Connecting to archive.org...' });
    let buf;
    if (S.backendAvailable && !getCorsProxyTemplate()) {
      // Keep the existing optional local backend route when it is available.
      buf = await fetchWithProgress(LR2_ASSET_URL, { signal: opts.signal }, function (received, total, phase) {
        if (onProgress) onProgress({ phase: 'download', done: received, total: total, bytes: received, name: '' });
      });
    } else {
      // Static hosting uses the exact same validated, opt-in public-file transport
      // as the explicit URL action, with the preset archive URL and a 128 MiB cap.
      const file = await downloadPublicFile(LR2_ASSET_URL, {
        signal: opts.signal,
        maxBytes: 128 * 1024 * 1024,
        onProgress: function (p) {
          if (onProgress) onProgress({ phase: 'download', done: p.received, total: p.total, bytes: p.received, name: '' });
        },
      });
      buf = file.buffer;
    }
    if (onProgress) onProgress({ phase: 'verify', done: 1, total: 1, bytes: buf.byteLength, name: 'Validating archive...' });
    return await installLr2AssetsFromZip(buf, onProgress);
  }

  // ---------------------------------------------------------------------
  // BMS library import
  // ---------------------------------------------------------------------
  function sanitizeFolderName(name) {
    let n = String(name || 'import').replace(/\.[^.]+$/, '');
    n = n.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+|\.+$/g, '').trim();
    if (!n) n = 'import';
    return n.slice(0, 80);
  }

  async function importBmsArchive(arrayBuffer, filename, onProgress) {
    const lower = String(filename || '').toLowerCase();
    const baseName = sanitizeFolderName(filename || 'package');
    // Extract to a temporary folder first, then move into BMS/<name> only after success.
    const tmpDir = IMPORTED_BMS_ROOT + '/.import_' + baseName + '_' + Date.now();
    const res = await extractArchive(arrayBuffer, lower, {
      destDir: tmpDir,
      stripRoot: false,
      onProgress: onProgress,
    });
    // Determine actual folder structure: if archive had a single top-level dir and
    // no bms files directly at tmp root, strip that level when moving.
    const destDir = IMPORTED_BMS_ROOT + '/' + baseName;
    const entries = listDir(tmpDir);
    let sourceRoot = tmpDir;
    if (entries.length === 1 && isDir(tmpDir + '/' + entries[0])) {
      const inner = listDir(tmpDir + '/' + entries[0]);
      if (inner.some(n => /\.(bms|bme|bml|pms|bmson)$/i.test(n))) {
        sourceRoot = tmpDir + '/' + entries[0];
      }
    }
    // Move files
    let moved = 0;
    async function moveTree(from, to) {
      const names = listDir(from);
      const stTo = statInfo(to);
      if (!stTo || !stTo.isDir) mkdirp(to);
      for (const n of names) {
        const src = from + '/' + n;
        const dst = to + '/' + n;
        const st = statInfo(src);
        if (!st) continue;
        if (st.isDir) {
          await moveTree(src, dst);
        } else {
          const data = readFile(src);
          writeFileAtomic(dst, data);
          unlink(src);
          moved++;
          if (onProgress && moved % 10 === 0) {
            onProgress({ phase: 'install', done: moved, total: 0, bytes: 0, name: n });
          }
        }
      }
    }
    await moveTree(sourceRoot, destDir);
    removeRecursive(tmpDir);
    await persist();
    return { ...res, destDir, moved };
  }

  // ---------------------------------------------------------------------
  // Backup / restore user data
  // ---------------------------------------------------------------------
  const BACKUP_ROOTS = [
    'LR2files/Config',
    'LR2files/Database',
    'LR2files/Replay',
    'LR2files/Ghost',
    'LR2files/SkinCustomize',
    'LR2files/CustomFolder/TABLES',
    'LR2files/CustomFolder/OPENLR2_TABLES.json',
  ];

  function collectFiles(roots, out) {
    for (const root of roots) {
      const st = statInfo(root);
      if (!st) continue;
      if (st.isDir) {
        for (const n of listDir(root)) collectFiles([root + '/' + n], out);
      } else {
        out[root] = readFile(root);
      }
    }
  }

  function backupUserData() {
    if (typeof globalThis.fflate === 'undefined') throw new Error('fflate is not loaded');
    const files = {};
    collectFiles(BACKUP_ROOTS, files);
    const zipped = globalThis.fflate.zipSync(files, { level: 6 });
    return new Blob([zipped], { type: 'application/zip' });
  }

  async function restoreUserData(arrayBuffer) {
    // A backup from another origin is an explicit migration. Restore only
    // paths that are absent here so existing scores, keys, and settings stay
    // intact when both profiles contain the same file.
    const res = await extractZip(arrayBuffer, { skip: clean => exists(clean) });
    await persist();
    return { ...res, restored: Math.max(0, res.files - res.skipped) };
  }

  // ---------------------------------------------------------------------
  // BMS library scan + MD5 cache (used by difficulty tables)
  // ---------------------------------------------------------------------
  const SCAN_CACHE_FILE = '.openlr2-web/chart-hashes.json';
  const IMPORTED_BMS_ROOT = 'LR2files/BMS';
  const BMS_EXT = /\.(bms|bme|bml|pms|bmson)$/i;
  const SCAN_YIELD_CHECK_EVERY = 25;
  const SCAN_MAX_FILES_PER_SLICE = 100;
  const SCAN_SLICE_BUDGET_MS = 8;

  function configuredJukeboxRoots() {
    const fallback = [IMPORTED_BMS_ROOT];
    let xml;
    try { xml = new TextDecoder('shift_jis').decode(readFile('LR2files/Config/config.xml')); }
    catch (e) { return fallback; }
    const box = /<jukebox(?:\s[^>]*)?>([\s\S]*?)<\/jukebox\s*>/i.exec(xml);
    if (!box) return fallback;
    const roots = [];
    const seen = new Set();
    const re = /<path(?:\s[^>]*)?>([\s\S]*?)<\/path\s*>/gi;
    let m;
    while ((m = re.exec(box[1]))) {
      let path = m[1].trim()
        .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
        .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
        .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
        .replace(/\\/g, '/');
      path = path.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
      if (!path || /(^|\/)\.\.(?:\/|$)/.test(path) || /^[a-z]:/i.test(path)) continue;
      if (!seen.has(path)) { seen.add(path); roots.push(path); }
    }
    return roots.length ? roots : fallback;
  }

  function loadScanCache() {
    if (S.chartsCache) return S.chartsCache;
    let cache = { version: 1, files: {} };
    try {
      if (exists(SCAN_CACHE_FILE)) {
        const j = JSON.parse(readText(SCAN_CACHE_FILE));
        if (j && j.version === 1 && j.files) cache = j;
      }
    } catch (e) {}
    S.chartsCache = cache;
    return cache;
  }

  function saveScanCache() {
    if (!S.chartsCache) return;
    try {
      writeFileAtomic(SCAN_CACHE_FILE, new TextEncoder().encode(JSON.stringify(S.chartsCache)));
    } catch (e) {}
  }

  async function scanCharts(onProgress) {
    const cache = loadScanCache();
    const results = new Map(); // md5 -> {path, size, mtime, sha256?}
    const seen = new Set();
    // Archives imported by the browser belong to its library even if the
    // native jukebox shows only table folders or custom song locations.
    const bmsRoots = new Set([...configuredJukeboxRoots(), IMPORTED_BMS_ROOT]);
    const files = [];
    const walked = new Set();
    async function walk(dir) {
      if (walked.has(dir)) return;
      walked.add(dir);
      for (const n of listDir(dir)) {
        if (n.startsWith('.')) continue;
        const p = dir + '/' + n;
        const st = statInfo(p);
        if (!st) continue;
        if (st.isDir) await walk(p);
        else if (BMS_EXT.test(n)) files.push({ path: p, size: st.size, mtime: st.mtime });
      }
    }
    for (const r of bmsRoots) await walk(r);
    let done = 0;
    let lastYieldDone = 0;
    let sliceStart = performance.now();
    for (const f of files) {
      seen.add(f.path);
      const cached = cache.files[f.path];
      let md5 = null;
      if (cached && cached.size === f.size && cached.mtime === f.mtime && /^[0-9a-f]{32}$/.test(cached.md5 || '')) {
        md5 = cached.md5;
      } else {
        try {
          const data = readFile(f.path);
          md5 = globalThis.LR2MD5.hex(data);
          cache.files[f.path] = { size: f.size, mtime: f.mtime, md5: md5 };
        } catch (e) {}
      }
      if (md5) {
        results.set(md5, { path: f.path, size: f.size, mtime: f.mtime });
      }
      done++;
      if (done % SCAN_YIELD_CHECK_EVERY === 0 &&
          (done - lastYieldDone >= SCAN_MAX_FILES_PER_SLICE ||
           performance.now() - sliceStart >= SCAN_SLICE_BUDGET_MS)) {
        if (onProgress) onProgress({ phase: 'scan', done, total: files.length, name: f.path });
        await new Promise(r => setTimeout(r, 0));
        lastYieldDone = done;
        sliceStart = performance.now();
      }
    }
    // Drop stale cache entries
    for (const p of Object.keys(cache.files)) {
      if (!seen.has(p)) delete cache.files[p];
    }
    saveScanCache();
    S.chartsCache = cache;
    return results;
  }

  function findChartByHash(md5, chartsMap) {
    if (!md5) return null;
    return chartsMap.get(String(md5).toLowerCase()) || null;
  }

  let syncTimer = null;
  function flushSettingsAndFiles() {
    // The native main loop owns XML snapshots. Re-entering Wasm from this
    // handler could run while Asyncify has suspended the engine stack.
    return persist();
  }

  function startAutoPersist() {
    if (!S.persistent || syncTimer) return;
    syncTimer = setInterval(function () {
      if (!document.hidden) persist().catch(function () {});
    }, 15000);
    window.addEventListener('pagehide', function () { return flushSettingsAndFiles().catch(function () {}); });
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) return flushSettingsAndFiles().catch(function () {});
    });
  }

  globalThis.LR2Storage = {
    LR2_ASSET_URL,
    REQUIRED_ASSET_FILES,
    initPersistence,
    persist,
    persistLauncherSettings,
    hasRequiredAssets,
    missingAssetFiles,
    exists,
    isDir,
    mkdirp,
    readFile,
    readText,
    writeFile,
    writeFileAtomic,
    markDirty,
    unlink,
    removeRecursive,
    isProtectedAssetPath,
    listDir,
    statInfo,
    detectBackend,
    appAssetUrl,
    validateCorsProxyTemplate,
    getCorsProxyTemplate,
    setCorsProxyTemplate,
    eligiblePublicUrl: value => { const url = eligiblePublicUrl(value); return url ? url.href : null; },
    fetchWithProgress,
    fetchText,
    fetchBinary,
    downloadPublicFile,
    parseZip,
    extractZip,
    extract7z,
    extractArchive,
    installLr2AssetsFromZip,
    downloadAndInstallLr2Assets,
    importBmsArchive,
    sanitizeArchivePath,
    sanitizeFolderName,
    backupUserData,
    restoreUserData,
    scanCharts,
    loadScanCache,
    saveScanCache,
    findChartByHash,
    startAutoPersist,
    flushSettingsAndFiles,
    get backendAvailable() { return S.backendAvailable; },
    get persistent() { return S.persistent; },
  };
})();
