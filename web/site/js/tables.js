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
  const CATALOG_VERSION = 5;
  const DEFAULT_CATALOG_IDS = ['table-33', 'new-generation'];
  // Explicit IDs are taken from the published OpenLR2Web table catalog. Keep
  // this list curated: the rest of the catalog remains opt-in under Additional.
  const PRIMARY_GROUPS = [
    { name: 'Starter', ids: ['table-33', 'new-generation'] },
    { name: 'Insane', ids: ['satellite', 'bms-7', 'new-generation-2'] },
    { name: 'Overjoy', ids: ['stella', 'overjoy'] },
    { name: 'DP', ids: ['dp-satellite', 'dp-stella', 'table-77', 'dp-3', 'dp-overjoy'] },
    { name: 'Gimmick', ids: ['luminous', 'ln', 'scramble', '3rd', '16'] },
    { name: 'Others', ids: ['3', 'table-28', 'bms-16', 'solomon', 'bms-11', 'bms-12', 'joy-3', 'bms-13', '5keys-aery', 'stella-uploader-full'] },
    { name: 'PMS', ids: ['pms-7'] },
  ];
  const PRIMARY_IDS = new Set(PRIMARY_GROUPS.flatMap(group => group.ids));
  const PRIMARY_FALLBACKS = [
    { id: '5keys-aery', name: '5KEYS AERY', symbol: '⑤', category: 'Others', classification: 'Primary GingerRush table', status: 'available',
      sourceUrl: 'https://asumatoki.kr/table/aery/', sourceHeaderUrl: 'https://asumatoki.kr/table/aery/header.json',
      sourceDataUrl: 'https://5aery.com/table/aery/data.json' },
    { id: 'stella-uploader-full', name: 'Stella Uploader (Full)', symbol: 'sU', category: 'Others', classification: 'Primary GingerRush table', status: 'available',
      sourceUrl: 'https://stellabms.xyz/upload_full.html', sourceHeaderUrl: 'https://stellabms.xyz/header_upload_full.json',
      sourceDataUrl: 'https://stellabms.xyz/score_upload_full.json' },
  ];
  // Historical AERY catalog ID used by existing GingerRush profiles. Keep the
  // user's opt-in while converging its selection and wheel entry to one ID.
  const CATALOG_ID_ALIASES = { aery: '5keys-aery' };
  const UNSUPPORTED_DISCLAIMER = 'GingerRush does not fully support these tables. Some charts may not be downloadable.';
  const EASY_NAMES = {
    'table-33': 'Normal 1',
    'bms-7': 'Insane 1',
    'new-generation': 'Normal 2',
    'new-generation-2': 'Insane 2',
  };

  const T = {
    manifest: null,
    charts: null, // md5 -> {path,size,mtime}
    sha256Map: null, // sha256 -> md5
    catalog: null,
    listeners: new Set(),
    busy: false,
  };

  function storage() { return globalThis.LR2Storage; }
  function app() { return globalThis.LR2App; }
  function esc(s) { return app() ? app().escapeHtml(s) : String(s == null ? '' : s); }
  function fmtBytes(n) { return app() ? app().formatBytes(n) : String(n); }

  function catalogEasyName(item) {
    return String((item && item.easyName) || EASY_NAMES[item && item.id] || '').trim();
  }

  function tableDisplayName(table) {
    const symbol = String(table && (table.catalogSymbol || table.symbol) || '').trim();
    const name = String(table && (table.catalogName || table.name) || 'Table').trim();
    const displayName = String(table && table.catalogDisplayName || '').trim();
    if (displayName) return displayName;
    const easy = String(table && (table.catalogEasyName || table.easyName) || '').trim();
    return (symbol ? '[' + symbol + '] ' : '') + name + (easy ? ' (' + easy + ')' : '');
  }

  function levelOrderFields(value) {
    if (value && typeof value === 'object') {
      return {
        keys: [value.key, value.level, value.value, value.id].filter(v => v != null).map(String),
        label: value.name ?? value.label ?? value.level ?? value.key ?? value.value ?? value.id,
      };
    }
    return { keys: value == null ? [] : [String(value)], label: value };
  }

  function normalizedLevelOrderKey(value, symbol) {
    let text = String(value == null ? '' : value).trim();
    const prefix = String(symbol || '').trim();
    if (prefix && text.startsWith(prefix)) text = text.slice(prefix.length).trim();
    return text;
  }

  function levelOrderByKey(levelOrder, key, symbol, allowPosition) {
    if (!Array.isArray(levelOrder)) return null;
    const wanted = String(key);
    const normalized = normalizedLevelOrderKey(wanted, symbol);
    for (let i = 0; i < levelOrder.length; i++) {
      const fields = levelOrderFields(levelOrder[i]);
      if (fields.keys.some(value => value === wanted || normalizedLevelOrderKey(value, symbol) === normalized)) {
        return fields.label == null ? null : String(fields.label);
      }
    }
    if (allowPosition) {
      const i = Number(wanted);
      if (Number.isInteger(i) && i >= 0 && i < levelOrder.length && String(i) === wanted) {
        return levelOrderName(levelOrder, i);
      }
    }
    return null;
  }

  function repairStoredLevelNames(table) {
    const order = table && (table.levelOrder || table.sourceLevelOrder);
    if (!Array.isArray(order) || !Array.isArray(table.levels)) return table;
    const symbol = table.catalogSymbol || table.symbol || '';
    table.levels = table.levels.map(level => {
      const label = levelOrderByKey(order, level.key, symbol, false);
      return label == null ? level : { ...level, name: label, level: label };
    });
    return table;
  }

  function levelSortKey(value) {
    const text = String(value == null ? '' : value).trim();
    const number = /^-?\d+(?:\.\d+)?$/.exec(text);
    if (number) return { kind: 0, first: Number(text), second: 0, text };
    const range = /^(-?\d+(?:\.\d+)?)\s*[-~〜～]\s*(-?\d+(?:\.\d+)?)$/.exec(text);
    if (range) return { kind: 1, first: Number(range[1]), second: Number(range[2]), text };
    return { kind: 2, first: 0, second: 0, text };
  }

  function compareLevelNames(a, b, firstSeenA, firstSeenB) {
    const aa = levelSortKey(a), bb = levelSortKey(b);
    if (aa.kind !== bb.kind) return aa.kind - bb.kind;
    if (aa.first !== bb.first) return aa.first - bb.first;
    if (aa.second !== bb.second) return aa.second - bb.second;
    return (firstSeenA || 0) - (firstSeenB || 0);
  }

  function orderedLevels(table) {
    const levels = (table.levels || []).slice();
    const firstSeen = new Map(levels.map((level, index) => [level, index]));
    const order = table.levelOrder || table.sourceLevelOrder;
    if (Array.isArray(order) && order.length) {
      const rank = new Map();
      order.forEach((entry, index) => {
        for (const key of levelOrderFields(entry).keys) rank.set(normalizedLevelOrderKey(key, table.catalogSymbol || table.symbol), index);
      });
      levels.sort((a, b) => {
        const symbol = table.catalogSymbol || table.symbol;
        const ar = rank.get(normalizedLevelOrderKey(a.key, symbol)) ?? rank.get(normalizedLevelOrderKey(a.name, symbol));
        const br = rank.get(normalizedLevelOrderKey(b.key, symbol)) ?? rank.get(normalizedLevelOrderKey(b.name, symbol));
        if (ar != null || br != null) {
          if (ar == null) return 1;
          if (br == null) return -1;
          if (ar !== br) return ar - br;
        }
        return compareLevelNames(a.name, b.name, firstSeen.get(a), firstSeen.get(b));
      });
      return levels;
    }
    return levels.sort((a, b) => compareLevelNames(a.name, b.name, firstSeen.get(a), firstSeen.get(b)));
  }

  function nativeLevelName(table, level) {
    const symbol = String(table.catalogSymbol || table.symbol || '').trim();
    let label = String(level.name || level.level || level.key || '');
    if (symbol && label.startsWith(symbol)) label = label.slice(symbol.length).trim();
    return symbol + label;
  }

  function mergePrimaryFallbacks(catalog) {
    catalog.tables = catalog.tables.filter(item => item && !Object.prototype.hasOwnProperty.call(CATALOG_ID_ALIASES, String(item.id)));
    const known = new Set(catalog.tables.filter(t => t && t.id).map(t => String(t.id)));
    for (const item of PRIMARY_FALLBACKS) if (!known.has(item.id)) catalog.tables.push({ ...item });
    return catalog;
  }

  function migrateCatalogAliases(manifest) {
    let changed = false;
    const canonicalize = id => CATALOG_ID_ALIASES[String(id)] || String(id);
    if (Array.isArray(manifest.enabledCatalogIds)) {
      const migrated = Array.from(new Set(manifest.enabledCatalogIds.map(canonicalize)));
      if (migrated.some((id, index) => id !== String(manifest.enabledCatalogIds[index])) || migrated.length !== manifest.enabledCatalogIds.length) {
        manifest.enabledCatalogIds = migrated;
        changed = true;
      }
    }
    if (Array.isArray(manifest.tables)) {
      const seen = new Set();
      manifest.tables = manifest.tables.filter(table => {
        if (!table || !table.catalogId) return true;
        const canonical = canonicalize(table.catalogId);
        if (canonical !== String(table.catalogId)) {
          table.catalogId = canonical;
          changed = true;
        }
        if (seen.has(canonical)) {
          changed = true;
          return false;
        }
        seen.add(canonical);
        return true;
      });
    }
    return changed;
  }

  function nativeNumericLevel(value) {
    const match = /^\s*[^0-9+\-]*(-?\d+(?:\.\d+)?)/.exec(String(value == null ? '' : value));
    if (!match) return 0;
    const number = Number(match[1]);
    return Number.isFinite(number) ? Math.trunc(number) : 0;
  }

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
    const rawJudge = e.judge != null ? e.judge : e.rank;
    const validJudgeInput = typeof rawJudge === 'number' || (typeof rawJudge === 'string' && /^[0-3]$/.test(rawJudge.trim()));
    const parsedJudge = validJudgeInput ? Number(rawJudge) : NaN;
    const judge = Number.isInteger(parsedJudge) && parsedJudge >= 0 && parsedJudge <= 3 ? parsedJudge : undefined;
    return {
      md5: md5 || undefined,
      sha256: sha256 || undefined,
      title: e.title != null ? String(e.title) : (e.name != null ? String(e.name) : ''),
      artist: e.artist != null ? String(e.artist) : (e.subtitle != null ? String(e.subtitle) : ''),
      genre: e.genre != null ? String(e.genre) : '',
      url: e.url || e.song_url || '',
      url_diff: e.url_diff || e.diff_url || e.urlDiff || '',
      level: e.level != null ? String(e.level) : (defaultLevel != null ? String(defaultLevel) : ''),
      judge,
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
          let lvName = lv.level != null ? (levelOrderByKey(levelOrder, lv.level, symbol, false) || String(lv.level)) : (lv.name != null ? String(lv.name) : null);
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
          let lvName = levelOrderByKey(levelOrder, k, symbol, false);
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
            pushLevel(levelOrderByKey(levelOrder, k, symbol, true) || k, k, v);
          } else if (v && typeof v === 'object' && Array.isArray(v.entries)) {
            const lvName = v.level != null ? (levelOrderByKey(levelOrder, v.level, symbol, false) || String(v.level)) : (v.name != null ? String(v.name) : (levelOrderByKey(levelOrder, k, symbol, true) || k));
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
      // Imported table headers may carry an explicit native key mode. Keep
      // only the modes supported by the LR2 table placeholder exporter.
      mode: [5, 7, 14].includes(Number(header.mode)) ? Number(header.mode) : undefined,
      levelOrder: Array.isArray(levelOrder) ? levelOrder.slice() : null,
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

  async function loadCatalog(force) {
    if (T.catalog && !force) return T.catalog;
    let catalog;
    try { catalog = JSON.parse(await storage().fetchText(CATALOG_URL)); }
    catch (e) { throw new Error('Could not load public difficulty table catalog: ' + (e && e.message ? e.message : e)); }
    if (!catalog || !Array.isArray(catalog.tables)) throw new Error('Public table catalog has an invalid format');
    const expected = {
      'table-33': ['通常難易度表', '☆'],
      'bms-7': ['発狂BMS難易度表', '★'],
      'new-generation': ['NEW GENERATION 通常難易度表', '▽'],
      'new-generation-2': ['NEW GENERATION 発狂難易度表', '▼'],
      '5keys-aery': ['5KEYS AERY', '⑤'],
      'stella-uploader-full': ['Stella Uploader (Full)', 'sU'],
    };
    const byId = new Map(catalog.tables.filter(t => t && t.id).map(t => [String(t.id), t]));
    for (const [id, identity] of Object.entries(expected)) {
      const item = byId.get(id);
      if (item && (item.name !== identity[0] || item.symbol !== identity[1])) {
        throw new Error('Table catalog identity mismatch for ' + id);
      }
    }
    T.catalog = mergePrimaryFallbacks(catalog);
    return T.catalog;
  }

  function catalogDisplayName(item) {
    const displayName = String(item && item.displayName || '').trim();
    if (displayName) return displayName;
    const symbol = String(item && item.symbol || '').trim();
    const name = String(item && item.name || 'Unnamed table').trim();
    const easyName = catalogEasyName(item);
    return '[' + symbol + '] ' + name + (easyName ? ' (' + easyName + ')' : '');
  }

  function enabledCatalogIds() {
    const manifest = loadManifest();
    migrateCatalogAliases(manifest);
    if (!Array.isArray(manifest.enabledCatalogIds)) {
      // Preserve any catalog entries already present in a legacy manifest.
      // The defaults apply only when there is no prior selection to recover.
      const cachedIds = manifest.tables.filter(t => t.catalogId).map(t => String(t.catalogId));
      manifest.enabledCatalogIds = cachedIds.length ? Array.from(new Set(cachedIds)) : DEFAULT_CATALOG_IDS.slice();
      manifest.catalogSelectionVersion = 2;
      saveManifest();
    }
    return new Set(manifest.enabledCatalogIds.map(String));
  }

  async function fetchCatalogTable(item) {
    const headerUrl = item.headerUrlLocal
      ? new URL(item.headerUrlLocal, CATALOG_ROOT).href
      : String(item.sourceHeaderUrl || '');
    if (!headerUrl) throw new Error('Catalog entry has no header JSON URL');
    let header;
    try { header = JSON.parse((await storage().fetchText(headerUrl)).replace(/^\uFEFF/, '')); }
    catch (e) { throw new Error('Could not load table header (' + headerUrl + '): ' + (e && e.message ? e.message : e)); }
    if (!header || typeof header !== 'object' || Array.isArray(header)) throw new Error('Table header is not an object');
    const dataUrl = item.dataLocalUrl
      ? new URL(item.dataLocalUrl, CATALOG_ROOT).href
      : (item.sourceDataUrl || resolveUrl(headerUrl, String(header.data_url || header.dataUrl || header.data || 'data.json')));
    let data;
    try { data = JSON.parse((await storage().fetchText(dataUrl)).replace(/^\uFEFF/, '')); }
    catch (e) { throw new Error('Could not load table data (' + dataUrl + '): ' + (e && e.message ? e.message : e)); }
    const table = parseTableData(header, data, {
      sourceUrl: item.sourceUrl || item.useUrl || headerUrl,
      headerUrl,
      dataUrl,
      name: item.name,
    });
    if (table.name !== item.name || table.symbol !== String(item.symbol || '')) {
      throw new Error('Catalog metadata identity mismatch for ' + item.id);
    }
    return table;
  }

  function annotateCatalogTable(table, item, index) {
    table.id = item.id;
    table.catalogId = item.id;
    table.catalogClassification = item.classification || '';
    table.catalogOrder = index;
    table.catalogName = item.name;
    table.catalogSymbol = item.symbol || '';
    table.catalogEasyName = catalogEasyName(item);
    table.catalogDisplayName = catalogDisplayName(item);
    table.catalogSourceUrl = item.sourceUrl || '';
    table.catalogHeaderUrl = item.sourceHeaderUrl || '';
    table.catalogDataUrl = item.dataLocalUrl || item.sourceDataUrl || '';
    table.mode = String(item.id) === '5keys-aery' || /5\s*keys?/i.test(String(item.category || '')) ? 5 :
      (/(?:^|\b)DP(?:\b|$)/i.test(String(item.category || '')) ? 14 : 7);
    return table;
  }

  async function ensureCatalogTables(onProgress, suppliedCatalog) {
    const manifest = loadManifest();
    migrateCatalogAliases(manifest);
    const cached = new Map(manifest.tables.filter(t => t.catalogId).map(t => [t.catalogId, repairStoredLevelNames(t)]));
    const catalogNeedsRefresh = manifest.catalogVersion !== CATALOG_VERSION;
    let catalog;
    try { catalog = mergePrimaryFallbacks(suppliedCatalog || await loadCatalog()); }
    catch (e) {
      if (cached.size && Array.isArray(manifest.enabledCatalogIds)) {
        for (const table of cached.values()) repairStoredLevelNames(table);
        await syncTableFolders(onProgress);
        return { tables: cached.size, failed: [], cached: true };
      }
      throw e;
    }
    const allEntries = catalog.tables.filter(t => t && t.id && t.name && t.status !== 'removed');
    const selectedIds = enabledCatalogIds();
    const ordered = allEntries.map((item, index) => ({ item, index })).filter(({ item }) => selectedIds.has(String(item.id)));
    const failed = [];
    const selectedTables = [];
    let completed = 0;
    for (const { item, index } of ordered) {
      if (onProgress) onProgress({ done: completed, total: ordered.length, name: catalogDisplayName(item), cached: cached.has(item.id) });
      let table = cached.get(item.id);
      let sourcesBeforeFetch = null;
      let fetchFailed = false;
      if (!table || catalogNeedsRefresh || table.catalogDataUrl !== (item.dataLocalUrl || item.sourceDataUrl || '')) {
        if (table) {
          sourcesBeforeFetch = {
            catalogSourceUrl: table.catalogSourceUrl,
            catalogHeaderUrl: table.catalogHeaderUrl,
            catalogDataUrl: table.catalogDataUrl,
          };
        }
        try { table = await fetchCatalogTable(item); }
        catch (e) {
          fetchFailed = true;
          failed.push({ id: item.id, name: item.name, reason: e && e.message ? e.message : String(e) });
          if (!table) { completed++; continue; }
        }
      }
      if (table) {
        const annotated = annotateCatalogTable(table, item, index);
        // Keep the last successfully fetched source identity when a refresh
        // fails. Otherwise the stale body is stamped with the new URL and
        // future boots never retry it.
        if (fetchFailed && sourcesBeforeFetch) Object.assign(annotated, sourcesBeforeFetch);
        selectedTables.push(annotated);
      }
      completed++;
      if (onProgress) onProgress({ done: completed, total: ordered.length, name: catalogDisplayName(item), failed: failed.length });
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    const otherTables = manifest.tables.filter(t => !t.catalogId);
    manifest.tables = selectedTables.concat(otherTables);
    // A failed selected table keeps the previous catalog version so the next
    // boot retries the catalog refresh instead of treating a partial update as
    // complete.
    if (!failed.length) manifest.catalogVersion = CATALOG_VERSION;
    saveManifest();
    await syncTableFolders(onProgress);
    return { tables: selectedTables.length, failed, cached: false, count: ordered.length, catalogIds: ordered.map(x => x.item.id) };
  }

  async function setCatalogTableEnabled(id, enabled, onProgress, suppliedCatalog) {
    const manifest = loadManifest();
    const ids = enabledCatalogIds();
    if (enabled) ids.add(String(id)); else ids.delete(String(id));
    manifest.enabledCatalogIds = Array.from(ids);
    manifest.catalogSelectionVersion = 1;
    saveManifest();
    return ensureCatalogTables(onProgress, suppliedCatalog);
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

  function tableMembershipToken(table, levelIdx) {
    const id = String(table.id || 'table').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
    return 'openlr2_' + id + '_' + String(levelIdx);
  }

  function buildLr2FolderText(table, title, sub, hashes, membershipToken) {
    const cmd = membershipToken
      ? "song.hash IN (SELECT hash FROM openlr2_table_membership WHERE token='" + membershipToken + "')"
      : 'song.hash IN (' + hashes.map(h => "'" + h + "'").join(',') + ')';
    return [
      '#COMMAND ' + cmd,
      '#MAXTRACKS 0',
      '#CATEGORY ' + sanitizeLine(tableDisplayName(table), 80),
      '#TITLE ' + sanitizeLine(title, 120),
      '#INFORMATION_A ' + sanitizeLine(sub, 120),
      '#INFORMATION_B ' + sanitizeLine((table.symbol ? table.symbol + ' ' : '') + 'OpenLR2 difficulty table', 120),
      '',
    ].join('\r\n');
  }

  function writeFolderInfo(path, title, info) {
    storage().mkdirp(path);
    const text = ['#TITLE ' + sanitizeLine(title, 120), '#INFORMATION_A ' + sanitizeLine(info || '', 120),
      '#INFORMATION_B OpenLR2 difficulty tables', ''].join('\r\n');
    storage().writeFileAtomic(path + '/folderinfo.txt', encodeCp932(text));
  }

  function primaryGroupFor(id) {
    return PRIMARY_GROUPS.find(group => group.ids.includes(String(id))) || null;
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
      if (f.startsWith('OPENLR2_TABLE_') && storage().removeRecursive) {
        storage().removeRecursive(TABLES_DIR + '/' + f);
      }
    }
    const resolveHash = function (e) {
      if (e.md5 && charts.has(e.md5)) return e.md5;
      if (e.sha256 && shaMap && shaMap.has(e.sha256)) return shaMap.get(e.sha256);
      return null;
    };
    let generated = 0;
    const placeholders = new Map();
    const memberships = new Set();
    const primaryRoot = TABLES_DIR + '/OPENLR2_TABLE_000_PRIMARY';
    const additionalRoot = TABLES_DIR + '/OPENLR2_TABLE_999_ADDITIONAL';
    writeFolderInfo(primaryRoot, 'Supported tables', 'GingerRush primary list');
    writeFolderInfo(additionalRoot, 'Additional tables', 'Optional catalog tables');
    const groupPaths = new Map();
    PRIMARY_GROUPS.forEach((group, index) => {
      const path = primaryRoot + '/OPENLR2_TABLE_' + String(index).padStart(3, '0') + '_' + group.name;
      groupPaths.set(group.name, path);
      writeFolderInfo(path, group.name, '');
    });
    for (let tableIndex = 0; tableIndex < m.tables.length; tableIndex++) {
      const table = m.tables[tableIndex];
      const order = Number.isInteger(table.catalogOrder) ? table.catalogOrder : (1000 + tableIndex);
      const group = table.catalogId && primaryGroupFor(table.catalogId);
      const parent = group ? groupPaths.get(group.name) : additionalRoot;
      const folderName = 'OPENLR2_TABLE_' + String(order).padStart(3, '0') + '_' + String(table.id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
      const tableDir = parent + '/' + folderName;
      writeFolderInfo(tableDir, tableDisplayName(table), table.symbol || '');
      let levelIdx = 0;
      for (const lv of orderedLevels(table)) {
        const hashes = new Set();
        const token = tableMembershipToken(table, levelIdx);
        for (const e of lv.entries || []) {
          const resolved = resolveHash(e);
          const md5 = resolved || (/^[0-9a-f]{32}$/i.test(e.md5 || '') ? e.md5.toLowerCase() : '');
          if (!md5) continue;
          hashes.add(md5);
          memberships.add(md5 + '\t' + token);
          const clean = function (v) { return sanitizeLine(v, 120).replace(/[|\t]/g, ' '); };
          const levelText = String(e.level != null ? e.level : lv.key != null ? lv.key : '0');
          const levelNumber = String(nativeNumericLevel(levelText));
          const rawJudge = e.judge != null ? e.judge : e.rank;
          const hasJudge = rawJudge != null && String(rawJudge).trim() !== '' && Number.isInteger(Number(rawJudge));
          const judge = hasJudge && Number(rawJudge) >= 0 && Number(rawJudge) <= 3
            ? String(Number(rawJudge)) : '-1';
          if (!placeholders.has(md5)) placeholders.set(md5, [
            md5, clean(e.title), clean(e.artist || ''), clean(e.genre || ''), levelNumber,
            String([5, 7, 14].includes(Number(table.mode)) ? Number(table.mode) : 7), judge,
          ].join('\t'));
        }
        if (hashes.size > 0) {
          const arr = Array.from(hashes);
          const title = nativeLevelName(table, lv);
          const localCount = Array.from(hashes).filter(h => charts.has(h)).length;
          const sub = lv.name + ' - ' + localCount + ' installed of ' + (lv.entries || []).length;
          const text = buildLr2FolderText(table, title, sub, arr, token);
          const name = 'LEVEL_' + String(levelIdx).padStart(3, '0') + '.lr2folder';
          storage().writeFileAtomic(tableDir + '/' + name, encodeCp932(text));
          generated++;
        }
        levelIdx++;
      }
    }
    // Native imports a fallback row only when its own database has no real
    // chart. Browser-imported files can exist outside its jukebox roots, so
    // include them too. Play resolves the exact MD5 to the local file.
    const placeholderText = ['#OPENLR2_TABLE_PLACEHOLDERS\t2\tUTF-8', ...placeholders.values()].join('\r\n') + '\r\n';
    storage().writeFileAtomic(TABLES_DIR + '/.openlr2-table-placeholders.tsv', new TextEncoder().encode(placeholderText));
    const membershipText = ['#OPENLR2_TABLE_MEMBERSHIP\t1\tUTF-8', ...memberships].join('\r\n') + '\r\n';
    storage().writeFileAtomic(TABLES_DIR + '/.openlr2-table-membership.tsv', new TextEncoder().encode(membershipText));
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
    const table = m.tables[idx];
    if (table.catalogId && Array.isArray(m.enabledCatalogIds)) {
      m.enabledCatalogIds = m.enabledCatalogIds.filter(value => String(value) !== String(table.catalogId));
    }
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
    tab: 'catalog',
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
    tabs.appendChild(mkTab('catalog', 'Choose tables'));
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
    else if (ui.tab === 'catalog') renderCatalogTab(container);
    else renderInstalledTab(container);
  }

  function renderCatalogTab(container) {
    const intro = document.createElement('p');
    intro.textContent = 'Choose which tables appear in the native song wheel. Normal 1 and Normal 2 are enabled for new players; other tables stay opt-in. Only checked tables load their metadata. Existing selections and imported tables are preserved.';
    container.appendChild(intro);
    const search = document.createElement('input');
    search.type = 'search';
    search.id = 'table-catalog-search';
    search.placeholder = 'Search table name, symbol, or classification';
    search.setAttribute('aria-label', 'Search available difficulty tables');
    container.appendChild(search);
    const list = document.createElement('div');
    list.id = 'table-catalog-list';
    list.style.display = 'grid';
    list.style.gap = '6px';
    list.style.marginTop = '10px';
    container.appendChild(list);
    const status = document.createElement('div');
    status.className = 'note';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.textContent = 'Loading table directory…';
    container.appendChild(status);
    let rows = [];
    search.addEventListener('input', function () {
      const q = search.value.trim().toLocaleLowerCase();
      for (const row of rows) {
        const hidden = !!q && !row.search.includes(q);
        // Catalog rows use an inline flex layout; set display explicitly as
        // well as the semantic hidden flag so the filter always takes effect.
        row.el.hidden = hidden;
        row.el.style.display = hidden ? 'none' : 'flex';
      }
    });
    loadCatalog().then(function (catalog) {
      const enabled = enabledCatalogIds();
      list.innerHTML = '';
      rows = [];
      const byId = new Map(catalog.tables.filter(t => t && t.id && t.name).map(item => [String(item.id), item]));
      const supported = document.createElement('section');
      const supportedTitle = document.createElement('h3');
      supportedTitle.textContent = 'GingerRush primary tables';
      supported.appendChild(supportedTitle);
      list.appendChild(supported);
      const additional = document.createElement('details');
      additional.className = 'table-additional';
      const additionalSummary = document.createElement('summary');
      additionalSummary.textContent = 'Additional tables';
      additional.appendChild(additionalSummary);
      const disclaimer = document.createElement('p');
      disclaimer.className = 'note';
      disclaimer.textContent = UNSUPPORTED_DISCLAIMER;
      additional.appendChild(disclaimer);
      list.appendChild(additional);
      function appendItem(item, parent, category) {
        const row = document.createElement('label');
        row.className = 'table-catalog-item';
        row.style.display = 'flex';
        row.style.gap = '10px';
        row.style.alignItems = 'flex-start';
        row.style.padding = '8px';
        row.style.border = '1px solid var(--border, #555)';
        const check = document.createElement('input');
        check.type = 'checkbox';
        check.dataset.catalogId = String(item.id);
        check.checked = enabled.has(String(item.id));
        check.disabled = item.status && item.status !== 'available';
        const text = document.createElement('span');
        text.style.flex = '1';
        const title = document.createElement('strong');
        title.textContent = catalogDisplayName(item);
        text.appendChild(title);
        const details = document.createElement('div');
        details.className = 'note';
        details.textContent = String(category || item.classification || 'Unclassified') + ' · ' +
          String(item.category || 'Unknown mode') + ' · ' +
          (item.status === 'available' ? 'Available' : (item.status || 'Status unknown'));
        text.appendChild(details);
        row.appendChild(check);
        row.appendChild(text);
        parent.appendChild(row);
        rows.push({ el: row, search: (catalogDisplayName(item) + ' ' + item.classification + ' ' + item.category + ' ' + item.id).toLocaleLowerCase() });
        check.addEventListener('change', async function () {
          if (T.busy) { check.checked = !check.checked; return; }
          T.busy = true;
          check.disabled = true;
          status.textContent = check.checked ? 'Adding ' + catalogDisplayName(item) + '…' : 'Removing ' + catalogDisplayName(item) + '…';
          try {
            const result = await setCatalogTableEnabled(item.id, check.checked, function (p) {
              status.textContent = p.total ? 'Loading selected metadata: ' + p.done + ' / ' + p.total : 'Updating native table folders…';
            }, catalog);
            status.textContent = result.failed.length
              ? 'Selection saved. Some selected table metadata is unavailable: ' + result.failed.map(x => x.name).join(', ')
              : 'Selection saved. Changes are ready for the next native song select (reload the game if it is already running).';
            window.dispatchEvent(new CustomEvent('lr2-tables-changed'));
          } catch (e) {
            check.checked = !check.checked;
            status.textContent = 'Could not update table selection: ' + (e && e.message ? e.message : String(e));
            status.className = 'error';
          } finally {
            check.disabled = !!(item.status && item.status !== 'available');
            T.busy = false;
          }
        });
      }
      for (const group of PRIMARY_GROUPS) {
        const heading = document.createElement('h4');
        heading.textContent = group.name;
        supported.appendChild(heading);
        if (group.name === 'PMS') {
          const note = document.createElement('p');
          note.className = 'note';
          note.textContent = 'Catalog identity pms-7 is labeled “発狂PMS難易度” (without “表”); the catalog entry is shown under its canonical name.';
          supported.appendChild(note);
        }
        for (const id of group.ids) {
          const item = byId.get(id);
          if (item) appendItem(item, supported, group.name);
        }
      }
      for (const item of catalog.tables.filter(t => t && t.id && t.name && !PRIMARY_IDS.has(String(t.id)))) {
        appendItem(item, additional, 'Additional');
      }
      status.className = 'note';
      status.textContent = 'Primary list: ' + PRIMARY_IDS.size + ' requested tables. Additional catalog entries: ' + catalog.tables.filter(t => t && t.id && !PRIMARY_IDS.has(String(t.id))).length + '. Unchecked tables do not download metadata.';
      search.dispatchEvent(new Event('input'));
    }).catch(function (e) {
      status.className = 'error';
      status.textContent = 'Could not load public table directory: ' + (e && e.message ? e.message : String(e));
    });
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
      name.textContent = tableDisplayName(t);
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
    h.textContent = tableDisplayName(table);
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
    loadCatalog,
    ensureCatalogTables,
    setCatalogTableEnabled,
    enabledCatalogIds: function () { return Array.from(enabledCatalogIds()); },
    primaryCatalogGroups: function () { return PRIMARY_GROUPS.map(group => ({ name: group.name, ids: group.ids.slice() })); },
    primaryFallbacks: function () { return PRIMARY_FALLBACKS.map(item => ({ ...item })); },
    additionalDisclaimer: UNSUPPORTED_DISCLAIMER,
    catalogDisplayName,
    tableDisplayName,
    orderedLevels,
    nativeLevelName,
    nativeNumericLevel,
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
