// BMS difficulty table manager.
//
// Supports the community table format used by beatoraja / BeMusicSeeker /
// LR2 table tools: an HTML page with <meta name="bmstable" content="header.json">,
// a header JSON (name, symbol, data_url, level_order, course) and a data JSON
// (grouped levels or a flat entry array; MD5 and/or SHA-256 identifiers).
// Installed tables are exported as native LR2 *.lr2folder custom folders that
// query song.db by chart hash, so table charts are browsable in LR2's own Song
// Select screen.
(function () {
  'use strict';

  const MANIFEST_PATH = 'LR2files/CustomFolder/OPENLR2_TABLES.json';
  const TABLES_DIR = 'LR2files/CustomFolder/TABLES';
  const CATALOG_URL = 'https://openlr2web.github.io/tables/catalog.json';
  const CATALOG_ROOT = 'https://openlr2web.github.io';
  const CATALOG_VERSION = 1;

  const T = {
    manifest: null,
    charts: null, // md5 -> {path,size,mtime}
    sha256Map: null, // sha256 -> md5
    listeners: new Set(),
    busy: false,
  };

  function storage() { return globalThis.LR2Storage; }
  function app() { return globalThis.LR2App; }
  function esc(s) { return app() ? app().escapeHtml(s) : String(s == null ? '' : s); }
  function fmtBytes(n) { return app() ? app().formatBytes(n) : String(n); }

  function loadManifest() {
    if (T.manifest) return T.manifest;
    let m = null;
    try {
      if (storage().exists(MANIFEST_PATH)) {
        m = JSON.parse(storage().readText(MANIFEST_PATH));
      }
    } catch (e) {
      console.warn('[tables] failed to read manifest', e);
    }
    if (!m || m.version !== 1 || !Array.isArray(m.tables)) {
      m = { version: 1, tables: [] };
    }
    T.manifest = m;
    return m;
  }

  function saveManifest() {
    const m = loadManifest();
    storage().writeFileAtomic(MANIFEST_PATH, new TextEncoder().encode(JSON.stringify(m)));
    storage().persist().catch(function () {});
    notify();
  }

  function notify() {
    for (const fn of Array.from(T.listeners)) {
      try { fn(); } catch (e) {}
    }
  }

  // -------------------------------------------------------------------
  // Parsing helpers
  // -------------------------------------------------------------------
  function looksLikeJson(text) {
    const t = text.replace(/^\uFEFF/, '').trimStart();
    return t.startsWith('{') || t.startsWith('[');
  }

  function resolveUrl(baseUrl, rel) {
    try {
      return new URL(rel, baseUrl).href;
    } catch (e) {
      return rel;
    }
  }

  function normalizeInputUrl(u) {
    let s = String(u || '').trim();
    if (!s) throw new Error('Enter a table URL');
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'https://' + s;
    return s;
  }

  function discoverHeaderRefFromHtml(html, pageUrl) {
    // <meta name="bmstable" content="header.json"> (attribute order may vary)
    const metas = html.match(/<meta\b[^>]*>/gi) || [];
    for (const tag of metas) {
      const name = /\bname\s*=\s*["']?([^"'\s>]+)/i.exec(tag);
      if (name && name[1].toLowerCase() === 'bmstable') {
        const content = /\bcontent\s*=\s*["']([^"']+)["']/i.exec(tag) ||
          /\bcontent\s*=\s*([^\s>]+)/i.exec(tag);
        if (content && content[1]) return resolveUrl(pageUrl, content[1].trim());
      }
    }
    // Some table pages use a refresh redirect to the header.
    const refresh = /<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*content\s*=\s*["']([^"']+)["']/i.exec(html);
    if (refresh) {
      const m = /url\s*=\s*([^"';]+)/i.exec(refresh[1]);
      if (m) {
        const target = m[1].trim().replace(/^["']|["']$/g, '');
        if (/\.json(\?|$)/i.test(target)) return resolveUrl(pageUrl, target);
      }
    }
    // Any explicit link to header.json
    const direct = /["'=(\s]((?:https?:\/\/|\/|\.\.?\/)?[^"'<>()\s]*header\.json(?:\?[^"'<>()\s]*)?)/i.exec(html);
    if (direct && direct[1]) return resolveUrl(pageUrl, direct[1]);
    // Default convention: header.json next to the HTML page.
    return resolveUrl(pageUrl, 'header.json');
  }

  function isHeaderObject(obj) {
    return obj && typeof obj === 'object' && !Array.isArray(obj) &&
      (obj.data_url || obj.name || obj.symbol || obj.level_order || obj.course);
  }

  function normalizeEntry(raw, defaultLevel) {
    const e = raw && typeof raw === 'object' ? raw : {};
    let md5 = e.md5 || e.hash_md5 || e.hashMd5 || e.md5sum || '';
    md5 = String(md5).trim().toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(md5)) md5 = '';
    let sha256 = e.sha256 || e.hash_sha256 || e.sha256sum || '';
    sha256 = String(sha256).trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(sha256)) sha256 = '';
    return {
      md5: md5 || undefined,
      sha256: sha256 || undefined,
      title: e.title != null ? String(e.title) : (e.name != null ? String(e.name) : ''),
      artist: e.artist != null ? String(e.artist) : (e.subtitle != null ? String(e.subtitle) : ''),
      url: e.url || e.song_url || '',
      url_diff: e.url_diff || e.diff_url || e.urlDiff || '',
      level: e.level != null ? String(e.level) : (defaultLevel != null ? String(defaultLevel) : ''),
      id: e.id != null ? e.id : undefined,
    };
  }

  function levelOrderName(levelOrder, index) {
    if (!Array.isArray(levelOrder)) return null;
    const v = levelOrder[index];
    if (v == null) return null;
    if (typeof v === 'string' || typeof v === 'number') return String(v);
    if (typeof v === 'object') {
      if (v.name != null) return String(v.name);
      if (v.level != null) return String(v.level);
    }
    return null;
  }

  function levelOrderByKey(levelOrder, key) {
    if (!Array.isArray(levelOrder)) return null;
    for (let i = 0; i < levelOrder.length; i++) {
      const v = levelOrder[i];
      if (v && typeof v === 'object' && String(v.level) === String(key) && v.name != null) return String(v.name);
      if (String(i) === String(key)) {
        const n = levelOrderName(levelOrder, i);
        if (n) return n;
      }
    }
    return null;
  }

  function normalizeCourse(raw) {
    const c = raw && typeof raw === 'object' ? raw : {};
    let hashes = c.md5 || c.hashes || c.charts || [];
    const md5s = [];
    if (Array.isArray(hashes)) {
      for (const h of hashes) {
        const s = typeof h === 'string' ? h : (h && (h.md5 || h.hash)) || '';
        const m = String(s).trim().toLowerCase();
        if (/^[0-9a-f]{32}$/.test(m)) md5s.push(m);
      }
    }
    return {
      name: c.name != null ? String(c.name) : (c.title != null ? String(c.title) : 'Course'),
      md5: md5s,
      constraint: Array.isArray(c.constraint) ? c.constraint.map(String) : [],
    };
  }

  function parseTableData(header, data, info) {
    header = header && typeof header === 'object' && !Array.isArray(header) ? header : {};
    const name = String(header.name || header.title || info.name || 'Table');
    const symbol = String(header.symbol || '');
    const levelOrder = header.level_order || header.levelOrder || null;
    const levels = [];

    const pushLevel = function (nameText, keyText, entriesRaw) {
      const entries = [];
      if (Array.isArray(entriesRaw)) {
        for (const r of entriesRaw) {
          const e = normalizeEntry(r, nameText);
          if (e.md5 || e.sha256) entries.push(e);
        }
      }
      if (entries.length === 0 && !nameText) return;
      levels.push({
        key: String(keyText == null ? nameText : keyText),
        name: String(nameText),
        level: String(nameText),
        entries,
      });
    };

    if (Array.isArray(data)) {
      const grouped = data.some(x => x && typeof x === 'object' && Array.isArray(x.entries));
      if (grouped) {
        data.forEach(function (lv, idx) {
          if (!lv || typeof lv !== 'object') return;
          let lvName = lv.level != null ? String(lv.level) : (lv.name != null ? String(lv.name) : null);
          if (lvName == null) lvName = levelOrderName(levelOrder, idx) || (symbol + String(idx + 1));
          const key = lv.key != null ? lv.key : (lv.level != null ? lv.level : String(idx));
          pushLevel(lvName, key, lv.entries);
        });
      } else {
        // Flat entry array (e.g. Satellite score.json): group by entry.level.
        const groups = new Map();
        for (const raw of data) {
          if (!raw || typeof raw !== 'object') continue;
          let lv = raw.level != null ? String(raw.level) : '';
          if (lv === '') lv = '0';
          if (!groups.has(lv)) groups.set(lv, []);
          groups.get(lv).push(raw);
        }
        let keys = Array.from(groups.keys());
        const allNumeric = keys.every(k => /^-?\d+$/.test(k));
        if (allNumeric) keys.sort((a, b) => Number(a) - Number(b));
        keys.forEach(function (k, idx) {
          let lvName = levelOrderByKey(levelOrder, k);
          if (!lvName && /^\d+$/.test(k) && Array.isArray(levelOrder)) lvName = levelOrderName(levelOrder, Number(k));
          if (!lvName) lvName = symbol ? symbol + k : ('Level ' + k);
          pushLevel(lvName, k, groups.get(k));
        });
      }
    } else if (data && typeof data === 'object') {
      if (Array.isArray(data.levels)) {
        return parseTableData(header, data.levels, info);
      }
      if (Array.isArray(data.entries)) {
        const lvName = data.level != null ? String(data.level) : (data.name != null ? String(data.name) : symbol || 'Table');
        pushLevel(lvName, data.level != null ? data.level : '0', data.entries);
      } else {
        for (const [k, v] of Object.entries(data)) {
          if (Array.isArray(v)) {
            pushLevel(levelOrderByKey(levelOrder, k) || k, k, v);
          } else if (v && typeof v === 'object' && Array.isArray(v.entries)) {
            const lvName = v.level != null ? String(v.level) : (v.name != null ? String(v.name) : (levelOrderByKey(levelOrder, k) || k));
            pushLevel(lvName, k, v.entries);
          }
        }
      }
    } else {
      throw new Error('Table data is not a JSON array or object');
    }

    // Courses (header.course is an array of course groups; each group is an
    // array of course definitions; some tables use a flat array of objects).
    const courses = [];
    let rawCourse = header.course || header.courses;
    if (Array.isArray(rawCourse)) {
      for (const g of rawCourse) {
        if (Array.isArray(g)) {
          for (const c of g) courses.push(normalizeCourse(c));
        } else if (g && typeof g === 'object') {
          if (Array.isArray(g.md5)) courses.push(normalizeCourse(g));
          else if (Array.isArray(g.courses)) {
            for (const c of g.courses) courses.push(normalizeCourse(c));
          }
        }
      }
    }
    for (const lv of levels) {
      if (Array.isArray(lv.entries)) {
        for (const e of lv.entries) {
          if (!e.level) e.level = lv.name;
        }
      }
    }
    const id = makeTableId(info.sourceUrl || info.headerUrl || name, symbol, name);
    return {
      id,
      name,
      symbol,
      sourceUrl: info.sourceUrl || '',
      headerUrl: info.headerUrl || '',
      dataUrl: info.dataUrl || '',
      addedAt: Date.now(),
      updatedAt: Date.now(),
      levels,
      courses,
    };
  }

  function makeTableId(sourceUrl, symbol, name) {
    let base = '';
    try {
      const u = new URL(sourceUrl);
      base = (symbol ? symbol + '_' : '') + u.hostname.replace(/^www\./, '') + u.pathname.replace(/[^a-zA-Z0-9]+/g, '_');
    } catch (e) {
      base = (symbol || name || 'table').replace(/[^a-zA-Z0-9]+/g, '_');
    }
    base = base.replace(/^_+|_+$/g, '').slice(0, 48) || 'table';
    const existing = loadManifest().tables.find(t => t.sourceUrl === sourceUrl);
    if (existing) return existing.id;
    let id = base;
    let n = 2;
    while (loadManifest().tables.some(t => t.id === id)) {
      id = base + '_' + (n++);
    }
    return id;
  }

  async function fetchTableByUrl(inputUrl) {
    const sourceUrl = normalizeInputUrl(inputUrl);
    let text;
    try {
      text = await storage().fetchText(sourceUrl);
    } catch (e) {
      throw new Error('Could not fetch table URL: ' + (e && e.message ? e.message : e));
    }
    let header = null;
    let data = null;
    let headerUrl = '';
    let dataUrl = '';
    let dataSourceUrl = sourceUrl;
    let displayName = '';
    try { displayName = new URL(sourceUrl).hostname; } catch (e) { displayName = 'Table'; }

    if (looksLikeJson(text)) {
      let json;
      try { json = JSON.parse(text.replace(/^\uFEFF/, '')); }
      catch (e) { throw new Error('Invalid JSON at table URL: ' + e.message); }
      if (isHeaderObject(json) && !Array.isArray(json)) {
        header = json;
        headerUrl = sourceUrl;
      } else {
        // Data JSON directly
        data = json;
        header = { name: json.name || displayName, symbol: json.symbol || '' };
        headerUrl = sourceUrl;
        dataUrl = sourceUrl;
        dataSourceUrl = sourceUrl;
      }
    } else {
      const ref = discoverHeaderRefFromHtml(text, sourceUrl);
      headerUrl = ref;
      try {
        const htext = await storage().fetchText(headerUrl);
        header = JSON.parse(htext.replace(/^\uFEFF/, ''));
        if (!header || typeof header !== 'object' || Array.isArray(header)) {
          throw new Error('header JSON is not an object');
        }
      } catch (e) {
        throw new Error('Could not load table header (' + headerUrl + '): ' + (e && e.message ? e.message : e));
      }
    }

    if (data == null) {
      const dataRef = header.data_url || header.dataUrl || header.data || 'data.json';
      dataUrl = resolveUrl(headerUrl, String(dataRef));
      dataSourceUrl = dataUrl;
      let dtext;
      try {
        dtext = await storage().fetchText(dataUrl);
      } catch (e) {
        throw new Error('Could not load table data (' + dataUrl + '): ' + (e && e.message ? e.message : e));
      }
      try { data = JSON.parse(dtext.replace(/^\uFEFF/, '')); }
      catch (e) { throw new Error('Invalid table data JSON: ' + e.message); }
    }

    return parseTableData(header, data, {
      sourceUrl: dataSourceUrl || sourceUrl,
      headerUrl: headerUrl || sourceUrl,
      dataUrl: dataUrl || dataSourceUrl || sourceUrl,
      name: displayName,
    });
  }

  async function ensureCatalogTables(onProgress) {
    const manifest = loadManifest();
    const cached = new Map(manifest.tables.filter(t => t.catalogId).map(t => [t.catalogId, t]));
    let catalog;
    try {
      catalog = JSON.parse(await storage().fetchText(CATALOG_URL));
    } catch (e) {
      if (cached.size) return { tables: cached.size, failed: [], cached: true };
      throw new Error('Could not load public difficulty table catalog: ' + (e && e.message ? e.message : e));
    }
    if (!catalog || !Array.isArray(catalog.tables)) throw new Error('Public table catalog has an invalid format');
    const entries = catalog.tables.filter(t => t && (t.classification === 'General' || t.id === 'table-53'));
    const normal = entries.find(t => t.id === 'table-33');
    const normal2 = entries.find(t => t.id === 'table-53');
    if (!normal || normal.name !== '通常難易度表' || normal.symbol !== '☆' ||
        !/\/normal1\/?$/.test(String(normal.sourceUrl || '')) ||
        !normal2 || normal2.name !== 'カスタム通常難易度表' || normal2.symbol !== 'c☆' ||
        !/custom_normal2\.html(?:\?|$)/.test(String(normal2.sourceUrl || ''))) {
      throw new Error('Catalog Normal / Normal 2 identity check failed');
    }
    const ordered = [normal, normal2, ...entries.filter(t => t.id !== normal.id && t.id !== normal2.id)];
    const failed = [];
    let cursor = 0;
    let completed = 0;
    async function worker() {
      for (;;) {
        const index = cursor++;
        if (index >= ordered.length) return;
        const item = ordered[index];
        if (onProgress) onProgress({ done: completed, total: ordered.length, name: item.name, cached: cached.has(item.id) });
        if (!cached.has(item.id)) {
          try {
            const url = new URL(item.useUrl, CATALOG_ROOT).href;
            const table = await fetchTableByUrl(url);
            table.id = item.id;
            table.catalogId = item.id;
            table.catalogClassification = item.classification;
            table.catalogOrder = index;
            table.catalogName = item.name;
            table.catalogSymbol = item.symbol || '';
            table.catalogSourceUrl = item.sourceUrl || '';
            table.catalogHeaderUrl = item.sourceHeaderUrl || '';
            table.catalogDataUrl = item.sourceDataUrl || '';
            table.mode = /(?:^|\b)DP(?:\b|$)/i.test(String(item.category || '')) ? 14 : 7;
            if (table.name !== item.name || table.symbol !== (item.symbol || '')) {
              throw new Error('Catalog metadata identity mismatch for ' + item.id);
            }
            cached.set(item.id, table);
          } catch (e) {
            failed.push({ id: item.id, name: item.name, reason: e && e.message ? e.message : String(e) });
          }
        }
        completed++;
        if (onProgress) onProgress({ done: completed, total: ordered.length, name: item.name, failed: failed.length });
        // Yield so metadata ingestion never monopolizes the game UI thread.
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    }
    await Promise.all([worker(), worker()]);
    const catalogIds = new Set(ordered.map(t => t.id));
    const otherTables = manifest.tables.filter(t => !t.catalogId);
    manifest.tables = ordered.filter(t => cached.has(t.id)).map(t => cached.get(t.id)).concat(otherTables);
    manifest.catalogVersion = CATALOG_VERSION;
    saveManifest();
    await syncTableFolders(onProgress);
    return { tables: cached.size, failed, cached: false, count: ordered.length, catalogIds: Array.from(catalogIds) };
  }

  // -------------------------------------------------------------------
  // Hash resolution (MD5 + SHA-256)
  // -------------------------------------------------------------------
  async function ensureCharts(forceScan, onProgress) {
    if (T.charts && !forceScan) return T.charts;
    T.charts = await storage().scanCharts(onProgress);
    return T.charts;
  }

  async function ensureSha256Map(force) {
    if (T.sha256Map && !force) return T.sha256Map;
    const charts = T.charts || await ensureCharts(false);
    const cache = storage().loadScanCache();
    const map = new Map();
    const hasSubtle = typeof crypto !== 'undefined' && crypto.subtle && crypto.subtle.digest;
    if (!hasSubtle) { T.sha256Map = map; return map; }
    for (const [md5, info] of charts) {
      const entry = cache.files[info.path];
      let sha = entry && /^[0-9a-f]{64}$/.test(entry.sha256 || '') ? entry.sha256 : null;
      if (!sha) {
        try {
          const data = storage().readFile(info.path);
          const digest = await crypto.subtle.digest('SHA-256', data);
          const u8 = new Uint8Array(digest);
          let s = '';
          for (let i = 0; i < u8.length; i++) s += u8[i].toString(16).padStart(2, '0');
          sha = s;
          if (cache.files[info.path]) cache.files[info.path].sha256 = sha;
        } catch (e) {}
      }
      if (sha) map.set(sha, md5);
      // Yield occasionally so large libraries do not block the UI.
      if (map.size % 20 === 0) await new Promise(r => setTimeout(r, 0));
    }
    storage().saveScanCache();
    T.sha256Map = map;
    return map;
  }

  function tablesNeedSha256(tables) {
    for (const t of tables) {
      for (const lv of t.levels || []) {
        for (const e of lv.entries || []) {
          if (!e.md5 && e.sha256) return true;
        }
      }
    }
    return false;
  }

  function entryInstalled(entry, charts, shaMap) {
    if (entry.md5 && charts.has(entry.md5)) return true;
    if (entry.sha256 && shaMap && shaMap.has(entry.sha256)) return true;
    return false;
  }

  // -------------------------------------------------------------------
  // Native LR2 custom folders (*.lr2folder)
  // -------------------------------------------------------------------
  function encodeCp932(text) {
    const mod = app() && app().module;
    if (mod && mod._malloc && mod.ccall && mod.HEAPU8) {
      try {
        const est = text.length * 3 + 32;
        const outPtr = mod._malloc(est);
        const n = mod.ccall('web_utf8_to_cp932', 'number', ['string', 'number', 'number'], [text, outPtr, est]);
        let bytes = null;
        if (n > 0) {
          bytes = new Uint8Array(mod.HEAPU8.subarray(outPtr, outPtr + n)).slice();
        }
        mod._free(outPtr);
        if (bytes) return bytes;
        if (n === 0) return new Uint8Array(0);
      } catch (e) {}
    }
    return new TextEncoder().encode(text);
  }

  function sanitizeLine(s, maxLen) {
    let out = String(s == null ? '' : s).replace(/[\r\n]+/g, ' ').trim();
    if (maxLen && out.length > maxLen) out = out.slice(0, maxLen);
    return out;
  }

  function buildLr2FolderText(table, title, sub, hashes) {
    const cmd = 'song.hash IN (' + hashes.map(h => "'" + h + "'").join(',') + ')';
    return [
      '#COMMAND ' + cmd,
      '#MAXTRACKS 0',
      '#CATEGORY ' + sanitizeLine(table.name, 80),
      '#TITLE ' + sanitizeLine(title, 120),
      '#INFORMATION_A ' + sanitizeLine(sub, 120),
      '#INFORMATION_B ' + sanitizeLine((table.symbol ? table.symbol + ' ' : '') + 'OpenLR2 difficulty table', 120),
      '',
    ].join('\r\n');
  }

  async function syncTableFolders(onProgress) {
    const m = loadManifest();
    const charts = await ensureCharts(false, onProgress);
    let shaMap = null;
    if (tablesNeedSha256(m.tables)) {
      shaMap = await ensureSha256Map(false);
    }
    // Remove our previous native table hierarchy, preserving user files in
    // TABLES that do not carry the OPENLR2_TABLE_ prefix.
    for (const f of storage().listDir(TABLES_DIR)) {
      if (/\.lr2folder$/i.test(f)) storage().unlink(TABLES_DIR + '/' + f);
      else if (f.startsWith('OPENLR2_TABLE_') && storage().removeRecursive) {
        storage().removeRecursive(TABLES_DIR + '/' + f);
      }
    }
    const resolveHash = function (e) {
      if (e.md5 && charts.has(e.md5)) return e.md5;
      if (e.sha256 && shaMap && shaMap.has(e.sha256)) return shaMap.get(e.sha256);
      return null;
    };
    let generated = 0;
    const placeholders = [];
    for (let tableIndex = 0; tableIndex < m.tables.length; tableIndex++) {
      const table = m.tables[tableIndex];
      const order = Number.isInteger(table.catalogOrder) ? table.catalogOrder : (1000 + tableIndex);
      const folderName = 'OPENLR2_TABLE_' + String(order).padStart(3, '0') + '_' + String(table.id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
      const tableDir = TABLES_DIR + '/' + folderName;
      storage().mkdirp(tableDir);
      const folderInfo = [
        '#TITLE ' + sanitizeLine(table.name, 120),
        '#INFORMATION_A ' + sanitizeLine(table.symbol || '', 120),
        '#INFORMATION_B OpenLR2 difficulty table',
        '',
      ].join('\r\n');
      storage().writeFileAtomic(tableDir + '/folderinfo.txt', encodeCp932(folderInfo));
      let levelIdx = 0;
      for (const lv of table.levels || []) {
        const hashes = new Set();
        for (const e of lv.entries || []) {
          const h = resolveHash(e);
          if (h) {
            hashes.add(h);
          } else if (e.md5 && /^[0-9a-f]{32}$/i.test(e.md5)) {
            hashes.add(e.md5.toLowerCase());
            const clean = function (v) { return sanitizeLine(v, 120).replace(/[|\t]/g, ' '); };
            const levelText = String(e.level != null ? e.level : lv.key != null ? lv.key : '0');
            const levelNumber = (levelText.match(/\d+/) || ['0'])[0];
            placeholders.push([
              e.md5.toLowerCase(), clean(e.title || table.name), clean(e.artist || ''),
              clean(table.name + ' / ' + lv.name), levelNumber,
              String(Number(table.mode) === 14 ? 14 : 7),
            ].join('\t'));
          }
        }
        if (hashes.size > 0) {
          const arr = Array.from(hashes);
          const title = lv.name;
          const localCount = Array.from(hashes).filter(h => charts.has(h)).length;
          const sub = lv.name + ' - ' + localCount + ' installed of ' + (lv.entries || []).length;
          const text = buildLr2FolderText(table, title, sub, arr);
          if (text.length < 100000) {
            const name = 'LEVEL_' + String(levelIdx).padStart(3, '0') + '.lr2folder';
            storage().writeFileAtomic(tableDir + '/' + name, encodeCp932(text));
            generated++;
          }
        }
        levelIdx++;
      }
    }
    // Native OpenLR2 creates one lightweight song.db placeholder for each
    // missing MD5 listed here. It is never playable; Scene02 gates explicit
    // Play on its sentinel path and resumes only after an exact MD5 is found.
    storage().writeFileAtomic(TABLES_DIR + '/.openlr2-table-placeholders.tsv',
      encodeCp932(placeholders.join('\r\n') + (placeholders.length ? '\r\n' : '')));
    await storage().persist();
    // Native LR2 reads this file on startup; do not force a reload here.
    return generated;
  }

  function invalidateScanCache() {
    T.charts = null;
    T.sha256Map = null;
    try {
      if (storage().exists('.openlr2-web/chart-hashes.json')) {
        // Keep the file; scanCharts verifies size+mtime and updates incrementally.
      }
    } catch (e) {}
    notify();
  }

  // -------------------------------------------------------------------
  // Table management operations (manifest)
  // -------------------------------------------------------------------
  async function addOrUpdateTableFromUrl(url, opts) {
    const table = await fetchTableByUrl(url);
    const m = loadManifest();
    table.updatedAt = Date.now();
    const existingIdx = m.tables.findIndex(t => t.id === table.id || (t.sourceUrl && t.sourceUrl === table.sourceUrl));
    // Preserve the stable id for an updated table with the same source.
    if (existingIdx >= 0) {
      table.addedAt = m.tables[existingIdx].addedAt || Date.now();
      table.id = m.tables[existingIdx].id;
      table.updatedAt = Date.now();
      m.tables[existingIdx] = table;
    } else {
      m.tables.push(table);
    }
    saveManifest();
    const folders = await syncTableFolders(opts && opts.onProgress);
    return { table, folders, updated: existingIdx >= 0 };
  }

  async function importTableFromFiles(files) {
    if (!files || !files.length) throw new Error('Select header.json and/or data JSON files');
    const fileMap = new Map();
    const parsed = [];
    for (const f of files) {
      const text = await f.text();
      let json;
      try { json = JSON.parse(text.replace(/^\uFEFF/, '')); }
      catch (e) { continue; }
      fileMap.set(f.name.toLowerCase(), json);
      parsed.push({ name: f.name, json });
    }
    if (parsed.length === 0) throw new Error('No valid JSON files were selected');
    let header = null;
    let headerName = '';
    let data = null;
    let dataName = '';
    for (const p of parsed) {
      if (!Array.isArray(p.json) && isHeaderObject(p.json) && (p.json.data_url || p.json.dataUrl || p.json.name)) {
        if (!header) { header = p.json; headerName = p.name; }
      }
    }
    if (header) {
      const ref = String(header.data_url || header.dataUrl || header.data || '').split(/[\\/]/).pop().toLowerCase();
      if (ref && fileMap.has(ref)) {
        data = fileMap.get(ref);
        dataName = ref;
      }
    }
    if (data == null) {
      for (const p of parsed) {
        if (p.name.toLowerCase() === (headerName || '').toLowerCase()) continue;
        if (Array.isArray(p.json) || (p.json && typeof p.json === 'object' && Array.isArray(p.json.levels))) {
          data = p.json;
          dataName = p.name;
          if (header) break;
        }
      }
    }
    if (data == null) {
      for (const p of parsed) {
        if (Array.isArray(p.json)) { data = p.json; dataName = p.name; break; }
      }
    }
    if (data == null) throw new Error('Could not find the table data JSON (expected an array or {"levels": [...]})');
    if (!header) {
      header = { name: dataName.replace(/\.json$/i, '') || 'Imported table', symbol: '' };
    }
    const sourceUrl = 'import://' + (headerName || dataName || 'table') + '/' + Date.now();
    const table = parseTableData(header, data, {
      sourceUrl: sourceUrl,
      headerUrl: sourceUrl,
      dataUrl: sourceUrl,
      name: header.name || 'Imported table',
    });
    const m = loadManifest();
    table.updatedAt = Date.now();
    m.tables.push(table);
    saveManifest();
    const folders = await syncTableFolders();
    return { table, folders };
  }

  async function removeTable(id) {
    const m = loadManifest();
    const idx = m.tables.findIndex(t => t.id === id);
    if (idx < 0) return;
    m.tables.splice(idx, 1);
    saveManifest();
    await syncTableFolders();
  }

  async function updateTable(id) {
    const m = loadManifest();
    const t = m.tables.find(t => t.id === id);
    if (!t) throw new Error('Table not found');
    if (!t.sourceUrl || t.sourceUrl.startsWith('import://')) {
      throw new Error('This table was imported from local files; import the updated files again.');
    }
    const res = await addOrUpdateTableFromUrl(t.sourceUrl);
    return res;
  }

  function tableStats(table, charts, shaMap) {
    let total = 0, installed = 0;
    const levels = [];
    for (const lv of table.levels || []) {
      let lvTotal = 0, lvInstalled = 0;
      for (const e of lv.entries || []) {
        lvTotal++;
        total++;
        if (entryInstalled(e, charts, shaMap)) { lvInstalled++; installed++; }
      }
      levels.push({ level: lv, total: lvTotal, installed: lvInstalled, missing: lvTotal - lvInstalled });
    }
    return { total, installed, missing: total - installed, levels };
  }

  function missingEntries(table, charts, shaMap, levelKey) {
    const out = [];
    for (const lv of table.levels || []) {
      if (levelKey != null && String(lv.key) !== String(levelKey) && lv.name !== levelKey) continue;
      for (const e of lv.entries || []) {
        if (!entryInstalled(e, charts, shaMap)) {
          out.push({ ...e, levelName: lv.name, tableId: table.id, tableName: table.name });
        }
      }
    }
    return out;
  }

  // -------------------------------------------------------------------
  // UI
  // -------------------------------------------------------------------
  const ui = {
    tab: 'installed',
    selectedId: null,
    status: '',
    busyText: '',
    message: '',
    messageKind: '',
    expandedLevel: null,
  };

  function renderUi(container) {
    if (!container) return;
    container.innerHTML = '';
    const tabs = document.createElement('div');
    tabs.className = 'tabs';
    const mkTab = function (id, label) {
      const b = document.createElement('button');
      b.textContent = label;
      b.className = ui.tab === id ? 'active' : '';
      b.addEventListener('click', function () {
        ui.tab = id;
        ui.message = '';
        renderUi(container);
      });
      return b;
    };
    tabs.appendChild(mkTab('installed', 'Installed tables'));
    tabs.appendChild(mkTab('add', 'Add table'));
    container.appendChild(tabs);

    if (ui.busyText) {
      const st = document.createElement('div');
      st.className = 'progress-label';
      st.textContent = ui.busyText;
      container.appendChild(st);
    }
    if (ui.message) {
      const msg = document.createElement('div');
      msg.className = ui.messageKind === 'error' ? 'error' : (ui.messageKind === 'ok' ? 'ok' : 'warn');
      msg.textContent = ui.message;
      container.appendChild(msg);
    }

    if (ui.tab === 'add') renderAddTab(container);
    else renderInstalledTab(container);
  }

  function renderAddTab(container) {
    const p = document.createElement('p');
    p.textContent =
      'Enter a BMS difficulty table URL (table HTML page or header.json/JSON). ' +
      'Standard tables are discovered through <meta name="bmstable" content="header.json">, header JSON ' +
      'and data JSON (grouped levels or flat entries, MD5 and/or SHA-256 chart IDs). ' +
      'You can also import downloaded table JSON files directly.';
    container.appendChild(p);

    const row = document.createElement('div');
    row.className = 'row';
    const input = document.createElement('input');
    input.type = 'text';
    input.id = 'table-url';
    input.placeholder = 'https://stellabms.xyz/sl/table.html';
    const btn = document.createElement('button');
    btn.className = 'lr2btn';
    btn.id = 'table-add-url';
    btn.textContent = 'Add table by URL';
    row.appendChild(input);
    row.appendChild(btn);
    container.appendChild(row);

    const row2 = document.createElement('div');
    row2.className = 'row';
    const fileBtn = document.createElement('button');
    fileBtn.className = 'lr2btn';
    fileBtn.textContent = 'Import table JSON files...';
    row2.appendChild(fileBtn);
    const note = document.createElement('span');
    note.className = 'note';
    note.textContent = 'Select header.json together with its data JSON (e.g. data.json / score.json).';
    row2.appendChild(note);
    container.appendChild(row2);

    const progress = document.createElement('div');
    progress.className = 'progress hidden';
    progress.innerHTML = '<div class="bar"></div>';
    container.appendChild(progress);
    const label = document.createElement('div');
    label.className = 'progress-label';
    container.appendChild(label);

    const setBusy = function (text) {
      ui.busyText = text;
      label.textContent = text || '';
      progress.classList.toggle('hidden', !text);
    };

    btn.addEventListener('click', async function () {
      if (T.busy) return;
      ui.message = '';
      T.busy = true;
      try {
        setBusy('Fetching table...');
        await new Promise(r => setTimeout(r, 20));
        const res = await addOrUpdateTableFromUrl(input.value, {
          onProgress: function (pr) {
            if (pr.phase === 'scan') setBusy('Scanning installed charts: ' + pr.done + ' / ' + pr.total);
          },
        });
        const stats = tableStats(res.table, T.charts || new Map(), null);
        ui.selectedId = res.table.id;
        ui.tab = 'installed';
        ui.message = (res.updated ? 'Updated' : 'Added') + ' table "' + res.table.name + '": ' +
          res.table.levels.length + ' levels, ' + stats.total + ' charts, ' + stats.installed + ' installed, ' +
          stats.missing + ' missing. ' + res.folders + ' native LR2 folder(s) updated.';
        ui.messageKind = 'ok';
        ui.busyText = '';
        T.busy = false;
        renderUi(container);
        window.dispatchEvent(new CustomEvent('lr2-tables-changed'));
      } catch (e) {
        console.error(e);
        T.busy = false;
        ui.busyText = '';
        ui.message = 'Could not add table: ' + (e && e.message ? e.message : String(e));
        ui.messageKind = 'error';
        renderUi(container);
      }
    });

    fileBtn.addEventListener('click', function () {
      const picker = document.createElement('input');
      picker.type = 'file';
      picker.accept = '.json,application/json';
      picker.multiple = true;
      picker.style.display = 'none';
      picker.addEventListener('change', async function () {
        if (T.busy) return;
        T.busy = true;
        ui.message = '';
        ui.busyText = 'Importing table...';
        renderUi(container);
        try {
          const res = await importTableFromFiles(Array.from(picker.files || []));
          const stats = tableStats(res.table, T.charts || new Map(), null);
          ui.selectedId = res.table.id;
          ui.tab = 'installed';
          ui.message = 'Imported table "' + res.table.name + '": ' + res.table.levels.length + ' levels, ' +
            stats.total + ' charts, ' + res.folders + ' native LR2 folder(s) updated.';
          ui.messageKind = 'ok';
          T.busy = false;
          ui.busyText = '';
          renderUi(container);
          window.dispatchEvent(new CustomEvent('lr2-tables-changed'));
        } catch (e) {
          T.busy = false;
          ui.busyText = '';
          ui.message = 'Import failed: ' + (e && e.message ? e.message : String(e));
          ui.messageKind = 'error';
          renderUi(container);
        }
      });
      document.body.appendChild(picker);
      picker.click();
      setTimeout(function () { picker.remove(); }, 30000);
    });
  }

  function renderInstalledTab(container) {
    const m = loadManifest();
    if (m.tables.length === 0) {
      const p = document.createElement('p');
      p.textContent = 'No difficulty tables installed yet. Use the "Add table" tab to add one by URL or import JSON files.';
      container.appendChild(p);
      return;
    }
    const layout = document.createElement('div');
    layout.style.display = 'flex';
    layout.style.gap = '10px';
    layout.style.alignItems = 'flex-start';
    const left = document.createElement('div');
    left.style.flex = '0 0 240px';
    const right = document.createElement('div');
    right.style.flex = '1 1 auto';
    right.style.minWidth = '0';
    layout.appendChild(left);
    layout.appendChild(right);
    container.appendChild(layout);

    const list = document.createElement('div');
    list.className = 'list';
    left.appendChild(list);
    for (const t of m.tables) {
      const item = document.createElement('div');
      item.className = 'item' + (ui.selectedId === t.id ? ' active' : '');
      const name = document.createElement('span');
      name.textContent = t.name;
      const cnt = document.createElement('span');
      cnt.textContent = (t.symbol ? '[' + t.symbol + '] ' : '') + (t.levels || []).reduce((a, l) => a + (l.entries || []).length, 0);
      item.appendChild(name);
      item.appendChild(cnt);
      item.addEventListener('click', function () {
        ui.selectedId = t.id;
        ui.message = '';
        renderUi(container);
      });
      list.appendChild(item);
    }

    const row = document.createElement('div');
    row.className = 'row';
    const refreshBtn = document.createElement('button');
    refreshBtn.className = 'lr2btn';
    refreshBtn.textContent = 'Rescan library';
    refreshBtn.addEventListener('click', async function () {
      if (T.busy) return;
      T.busy = true;
      ui.busyText = 'Scanning BMS library for chart hashes...';
      renderUi(container);
      try {
        invalidateScanCache();
        await ensureCharts(true, function (p) {
          ui.busyText = 'Scanning BMS library: ' + p.done + ' / ' + p.total;
          const el = container.querySelector('.progress-label');
          if (el) el.textContent = ui.busyText;
        });
        if (tablesNeedSha256(loadManifest().tables)) await ensureSha256Map(true);
        await syncTableFolders();
        ui.message = 'Library scan complete.';
        ui.messageKind = 'ok';
      } catch (e) {
        ui.message = 'Scan failed: ' + (e && e.message ? e.message : e);
        ui.messageKind = 'error';
      }
      T.busy = false;
      ui.busyText = '';
      renderUi(container);
    });
    row.appendChild(refreshBtn);
    left.appendChild(row);

    const selected = m.tables.find(t => t.id === ui.selectedId) || m.tables[0];
    if (!selected) return;
    ui.selectedId = selected.id;

    ensureCharts(false).then(async function (charts) {
      let shaMap = null;
      try {
        if (tablesNeedSha256([selected])) shaMap = await ensureSha256Map(false);
      } catch (e) {}
      // Re-render details only if still looking at the same table.
      if (ui.selectedId !== selected.id || ui.tab !== 'installed') return;
      renderTableDetails(right, selected, charts, shaMap, container);
    }).catch(function (e) {
      right.innerHTML = '<p class="error">Failed to scan installed songs: ' + esc(e && e.message ? e.message : e) + '</p>';
    });

    const placeholder = document.createElement('p');
    placeholder.className = 'note';
    placeholder.textContent = 'Scanning installed charts...';
    right.appendChild(placeholder);
  }

  function renderTableDetails(right, table, charts, shaMap, container) {
    right.innerHTML = '';
    const stats = tableStats(table, charts, shaMap);
    const h = document.createElement('h3');
    h.textContent = table.name + (table.symbol ? ' [' + table.symbol + ']' : '');
    right.appendChild(h);
    const info = document.createElement('div');
    info.className = 'note';
    info.textContent = 'Levels: ' + table.levels.length + ' | Charts: ' + stats.total +
      ' | Installed: ' + stats.installed + ' | Missing: ' + stats.missing +
      (table.courses && table.courses.length ? ' | Courses: ' + table.courses.length : '');
    right.appendChild(info);
    if (table.sourceUrl && !table.sourceUrl.startsWith('import://')) {
      const src = document.createElement('div');
      src.className = 'note';
      src.textContent = 'Source: ' + table.sourceUrl;
      right.appendChild(src);
    }

    const actions = document.createElement('div');
    actions.className = 'row';
    const mkBtn = function (label, handler) {
      const b = document.createElement('button');
      b.className = 'lr2btn';
      b.textContent = label;
      b.addEventListener('click', handler);
      return b;
    };
    actions.appendChild(mkBtn('Update table', async function () {
      if (T.busy) return;
      T.busy = true;
      ui.message = '';
      ui.busyText = 'Updating table...';
      renderUi(container);
      try {
        await updateTable(table.id);
        ui.message = 'Table updated.';
        ui.messageKind = 'ok';
        window.dispatchEvent(new CustomEvent('lr2-tables-changed'));
      } catch (e) {
        ui.message = 'Update failed: ' + (e && e.message ? e.message : e);
        ui.messageKind = 'error';
      }
      T.busy = false;
      ui.busyText = '';
      renderUi(container);
    }));
    actions.appendChild(mkBtn('Download missing via GingerRush', function () {
      const missing = missingEntries(table, charts, shaMap);
      if (!globalThis.LR2GingerRush || !globalThis.LR2GingerRush.openQueueForEntries) {
        ui.message = 'GingerRush integration is not loaded.';
        ui.messageKind = 'error';
        renderUi(container);
        return;
      }
      globalThis.LR2GingerRush.openQueueForEntries(missing, { tableName: table.name });
    }));
    actions.appendChild(mkBtn('Remove table', async function () {
      if (!confirm('Remove table "' + table.name + '" from OpenLR2? Downloaded songs stay in the library.')) return;
      T.busy = true;
      ui.busyText = 'Removing table...';
      renderUi(container);
      try {
        await removeTable(table.id);
        ui.selectedId = null;
        ui.message = 'Removed table "' + table.name + '".';
        ui.messageKind = 'ok';
        window.dispatchEvent(new CustomEvent('lr2-tables-changed'));
      } catch (e) {
        ui.message = 'Remove failed: ' + (e && e.message ? e.message : e);
        ui.messageKind = 'error';
      }
      T.busy = false;
      ui.busyText = '';
      renderUi(container);
    }));
    right.appendChild(actions);

    const tableEl = document.createElement('table');
    tableEl.className = 'lr2table';
    tableEl.innerHTML = '<thead><tr><th>Level</th><th class="num">Installed</th><th class="num">Missing</th><th>Actions</th></tr></thead>';
    const tbody = document.createElement('tbody');
    for (const ls of stats.levels) {
      const tr = document.createElement('tr');
      tr.className = ls.missing === 0 ? 'installed' : 'missing';
      const tdName = document.createElement('td');
      tdName.textContent = ls.level.name;
      if ((ls.level.entries || []).length > 0) {
        tdName.style.cursor = 'pointer';
        tdName.title = 'Show charts in this level';
        tdName.addEventListener('click', function () {
          ui.expandedLevel = String(ui.expandedLevel) === String(ls.level.key) ? null : ls.level.key;
          renderTableDetails(right, table, charts, shaMap, container);
        });
      }
      tr.appendChild(tdName);
      const tdI = document.createElement('td');
      tdI.className = 'num';
      tdI.textContent = String(ls.installed);
      tr.appendChild(tdI);
      const tdM = document.createElement('td');
      tdM.className = 'num';
      tdM.textContent = String(ls.missing);
      tr.appendChild(tdM);
      const tdA = document.createElement('td');
      if ((ls.level.entries || []).length > 0) {
        const cb = document.createElement('button');
        cb.className = 'lr2btn';
        cb.textContent = String(ui.expandedLevel) === String(ls.level.key) ? 'Hide charts' : 'Charts';
        cb.addEventListener('click', function () {
          ui.expandedLevel = String(ui.expandedLevel) === String(ls.level.key) ? null : ls.level.key;
          renderTableDetails(right, table, charts, shaMap, container);
        });
        tdA.appendChild(cb);
      }
      if (ls.missing > 0) {
        const b = document.createElement('button');
        b.className = 'lr2btn';
        b.style.marginLeft = '4px';
        b.textContent = 'Download missing';
        b.addEventListener('click', function () {
          const missing = missingEntries(table, charts, shaMap, ls.level.key)
            .filter(e => String(e.level) === String(ls.level.key) || e.levelName === ls.level.name);
          if (missing.length > 60 && !confirm('Queue ' + missing.length + ' missing charts from ' + table.name + ' / ' + ls.level.name + ' for GingerRush download?')) return;
          if (globalThis.LR2GingerRush && globalThis.LR2GingerRush.openQueueForEntries) {
            globalThis.LR2GingerRush.openQueueForEntries(missing, { tableName: table.name + ' / ' + ls.level.name });
          }
        });
        tdA.appendChild(b);
      }
      tr.appendChild(tdA);
      tbody.appendChild(tr);
    }
    tableEl.appendChild(tbody);
    const scroll = document.createElement('div');
    scroll.className = 'scrollbox';
    scroll.appendChild(tableEl);
    right.appendChild(scroll);

    // Individual chart list for the selected level.
    if (ui.expandedLevel != null) {
      const lv = table.levels.find(l => String(l.key) === String(ui.expandedLevel));
      if (lv) {
        const ls = stats.levels.find(s => s.level === lv);
        const eh = document.createElement('h3');
        eh.textContent = 'Charts - ' + lv.name + ' (' + ls.installed + ' installed, ' + ls.missing + ' missing)';
        right.appendChild(eh);
        const et = document.createElement('table');
        et.className = 'lr2table';
        et.innerHTML = '<thead><tr><th>Title</th><th>Artist</th><th>ID</th><th>Status</th><th>Actions</th></tr></thead>';
        const etb = document.createElement('tbody');
        const entries = lv.entries || [];
        const maxRows = 800;
        for (const e of entries.slice(0, maxRows)) {
          const tr = document.createElement('tr');
          const installed = entryInstalled(e, charts, shaMap);
          tr.className = installed ? 'installed' : 'missing';
          const tdT = document.createElement('td');
          tdT.textContent = e.title || '';
          tdT.title = e.title || '';
          tr.appendChild(tdT);
          const tdAr = document.createElement('td');
          tdAr.textContent = e.artist || '';
          tr.appendChild(tdAr);
          const tdId = document.createElement('td');
          tdId.textContent = (e.md5 || e.sha256 || '').slice(0, 8);
          tdId.title = e.md5 || e.sha256 || '';
          tr.appendChild(tdId);
          const tdS = document.createElement('td');
          tdS.textContent = installed ? 'Installed' : 'Missing';
          tr.appendChild(tdS);
          const tdAct = document.createElement('td');
          if (!installed) {
            const b = document.createElement('button');
            b.className = 'lr2btn';
            b.textContent = 'Download';
            b.addEventListener('click', function () {
              if (globalThis.LR2GingerRush && globalThis.LR2GingerRush.openQueueForEntries) {
                globalThis.LR2GingerRush.openQueueForEntries([
                  { ...e, levelName: lv.name, tableName: table.name },
                ], { tableName: table.name + ' / ' + lv.name });
              }
            });
            tdAct.appendChild(b);
          }
          tr.appendChild(tdAct);
          etb.appendChild(tr);
        }
        et.appendChild(etb);
        const escroll = document.createElement('div');
        escroll.className = 'scrollbox';
        escroll.style.maxHeight = '220px';
        escroll.appendChild(et);
        right.appendChild(escroll);
        if (entries.length > maxRows) {
          const more = document.createElement('div');
          more.className = 'note';
          more.textContent = 'Showing the first ' + maxRows + ' of ' + entries.length + ' charts in this level.';
          right.appendChild(more);
        }
      }
    }

    if (table.courses && table.courses.length) {
      const ch = document.createElement('h3');
      ch.textContent = 'Courses';
      right.appendChild(ch);
      const ul = document.createElement('div');
      ul.className = 'note';
      for (const c of table.courses) {
        let inst = 0;
        for (const hsh of c.md5) if (charts.has(hsh)) inst++;
        const line = document.createElement('div');
        line.textContent = c.name + ' - ' + c.md5.length + ' charts (' + inst + ' installed)' +
          (c.constraint.length ? ' [' + c.constraint.join(', ') + ']' : '');
        ul.appendChild(line);
      }
      right.appendChild(ul);
    }
    const hint = document.createElement('div');
    hint.className = 'note';
    hint.style.marginTop = '6px';
    hint.textContent =
      'Table levels are exported as native LR2 custom folders in "TABLES" (LR2files/CustomFolder/TABLES). ' +
      'LR2 reloads the song folder when you open it: go back and open "TABLES" again after changing tables.';
    right.appendChild(hint);
  }

  function open(opts) {
    const appObj = (opts && opts.app) || app();
    ui.message = '';
    appObj.openModal('Difficulty tables', function (container) {
      renderUi(container);
    }, { wide: true });
    // Refresh details when tables change elsewhere.
    const refreshIfOpen = function () {
      if (globalThis.LR2App && document.getElementById('modal') &&
          !document.getElementById('modal').classList.contains('hidden')) {
        const tabs = document.querySelector('#modal-panel .tabs');
        if (tabs) renderUi(tabs.parentElement);
      }
    };
    if (!T._listenerAdded) {
      T._listenerAdded = true;
      T.listeners.add(refreshIfOpen);
      window.addEventListener('lr2-tables-changed', refreshIfOpen);
      window.addEventListener('lr2-library-changed', refreshIfOpen);
    }
  }

  globalThis.LR2Tables = {
    open,
    loadManifest,
    saveManifest,
    fetchTableByUrl,
    ensureCatalogTables,
    parseTableData,
    addOrUpdateTableFromUrl,
    importTableFromFiles,
    removeTable,
    updateTable,
    ensureCharts,
    ensureSha256Map,
    missingEntries,
    tableStats,
    entryInstalled,
    syncTableFolders,
    invalidateScanCache,
    get charts() { return T.charts; },
    get sha256Map() { return T.sha256Map; },
    get manifest() { return loadManifest(); },
  };
})();
