// GingerRush song download provider + download queue.
//
// The provider is isolated behind a small interface (id/name/lookup/download)
// so other song sources can be added without touching the engine or tables.
//
// Actual GingerRush endpoint (no CORS headers, so it is fetched through the
// optional local proxy backend):
//   GET https://gingerrush.com/download/package/{md5}
// Response JSON: id, fileName, fileSize, banned, downloadURL (pixeldrain),
// songs[{md5, sha256, title, ...}], songCount.
// The download URL (pixeldrain) points at a .7z/.zip package.
(function () {
  'use strict';

  const GINGER_BASE = 'https://gingerrush.com';
  const REQUEST_SPACING_MS = 250;

  function storage() { return globalThis.LR2Storage; }
  function app() { return globalThis.LR2App; }
  function tables() { return globalThis.LR2Tables; }
  function esc(s) { return app() ? app().escapeHtml(s) : String(s == null ? '' : s); }
  function fmtBytes(n) { return app() ? app().formatBytes(n) : String(n); }
  function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

  // -------------------------------------------------------------------
  // Provider interface + GingerRush implementation
  // -------------------------------------------------------------------
  const providers = new Map();

  function registerProvider(provider) {
    providers.set(provider.id, provider);
  }

  async function fetchGingerText(url) {
    const st = storage();
    if (st.backendAvailable) {
      return await st.fetchText(url);
    }
    // Try a direct fetch (works if a CORS proxy or extension makes it
    // available); otherwise surface a clear error.
    try {
      return await st.fetchText(url);
    } catch (e) {
      const err = new Error('GingerRush cannot be reached directly from the browser (CORS). ' +
        'Start the optional local backend (node web/backend/server.mjs) and reload.');
      err.code = 'NO_BACKEND';
      throw err;
    }
  }

  const gingerRushProvider = {
    id: 'gingerrush',
    name: 'GingerRush',
    baseUrl: GINGER_BASE,

    async lookup(md5) {
      const id = String(md5 || '').trim().toLowerCase();
      if (!/^[0-9a-f]{32}$/.test(id)) {
        const err = new Error('Invalid MD5 identifier');
        err.code = 'BAD_HASH';
        throw err;
      }
      const url = GINGER_BASE + '/download/package/' + encodeURIComponent(id);
      let text;
      try {
        text = await fetchGingerText(url);
      } catch (e) {
        if (e && e.status === 404) {
          return { available: false, reason: 'not found', status: 404, url };
        }
        if (e && e.code === 'NO_BACKEND') throw e;
        throw new Error('GingerRush lookup failed: ' + (e && e.message ? e.message : e));
      }
      let json;
      try {
        json = JSON.parse(text);
      } catch (e) {
        throw new Error('Invalid JSON from GingerRush');
      }
      if (!json || typeof json !== 'object') {
        throw new Error('Unexpected GingerRush response');
      }
      if (json.banned) {
        return {
          available: false,
          reason: json.bannedReason ? String(json.bannedReason) : 'package is banned on GingerRush',
          status: 200,
          url,
          raw: json,
        };
      }
      if (!json.downloadURL) {
        return { available: false, reason: 'no download URL in response', status: 200, url, raw: json };
      }
      let downloadURL = String(json.downloadURL);
      if (downloadURL.startsWith('/')) downloadURL = GINGER_BASE + downloadURL;
      const songs = Array.isArray(json.songs) ? json.songs.map(function (s) {
        return {
          md5: String(s.md5 || '').toLowerCase(),
          sha256: String(s.sha256 || '').toLowerCase(),
          title: s.title || '',
        };
      }) : [];
      return {
        available: true,
        status: 200,
        url,
        lookupUrl: url,
        package: {
          id: json.id,
          fileName: json.fileName || ('gingerrush_' + id + '.7z'),
          fileSize: Number(json.fileSize || 0),
          downloadURL,
          songCount: Number(json.songCount || songs.length),
          banned: 0,
          songs,
          containsRequested: songs.some(s => s.md5 === id) || songs.length === 0,
        },
      };
    },

    async download(pkg, opts) {
      const options = opts || {};
      const st = storage();
      if (!st.backendAvailable) {
        const err = new Error('Downloading packages needs the optional local backend (CORS).');
        err.code = 'NO_BACKEND';
        throw err;
      }
      return await st.fetchWithProgress(pkg.downloadURL, { signal: options.signal }, function (received, total) {
        if (options.onProgress) options.onProgress(received, total || pkg.fileSize || 0);
      });
    },
  };
  registerProvider(gingerRushProvider);

  // -------------------------------------------------------------------
  // Queue
  // -------------------------------------------------------------------
  const Q = {
    items: [],
    nextId: 1,
    running: false,
    chartsLoaded: false,
    packageCache: new Map(), // downloadURL -> {destDir, fileName, importedAt}
    uiContainer: null,
  };

  function makeQueueItem(entry, extra) {
    return {
      id: Q.nextId++,
      md5: (entry.md5 || '').toLowerCase(),
      sha256: (entry.sha256 || '').toLowerCase(),
      title: entry.title || '',
      artist: entry.artist || '',
      levelName: entry.levelName || entry.level || '',
      tableName: (extra && extra.tableName) || entry.tableName || '',
      status: 'queued', // queued | checking | lookup | downloading | extracting | verifying | done | missing | unavailable | error | cancelled | installed
      message: '',
      pkg: null,
      progress: { phase: '', done: 0, total: 0, bytes: 0 },
      abort: null,
      runToken: 0,
      attempts: 0,
    };
  }

  function addEntryToQueue(entry, extra) {
    const md5 = (entry.md5 || '').toLowerCase();
    const sha = (entry.sha256 || '').toLowerCase();
    if (!md5 && !sha) {
      return null;
    }
    // Duplicate detection in queue: same md5 or sha256 already present and not failed/cancelled.
    const dup = Q.items.find(function (i) {
      if (i.status === 'error' || i.status === 'cancelled') return false;
      if (md5 && i.md5 === md5) return true;
      if (sha && i.sha256 === sha) return true;
      return false;
    });
    if (dup) return dup;
    const item = makeQueueItem(entry, extra);
    Q.items.push(item);
    return item;
  }

  function render() {
    if (!Q.uiContainer) return;
    renderQueueInto(Q.uiContainer);
  }

  function hasBackend() {
    return storage() && storage().backendAvailable;
  }

  function statusLabel(item) {
    switch (item.status) {
      case 'queued': return 'Queued';
      case 'checking': return 'Checking library';
      case 'lookup': return 'Looking up';
      case 'downloading': return 'Downloading';
      case 'extracting': return 'Extracting';
      case 'verifying': return 'Verifying';
      case 'done': return 'Installed';
      case 'installed': return 'Already installed';
      case 'missing': return 'Unavailable';
      case 'unavailable': return 'Unavailable';
      case 'error': return 'Failed';
      case 'cancelled': return 'Cancelled';
      default: return item.status;
    }
  }

  function progressText(item) {
    const p = item.progress || {};
    if (item.status === 'downloading') {
      if (p.total > 0) {
        const pct = Math.min(100, Math.round(p.done / p.total * 100));
        return fmtBytes(p.done) + ' / ' + fmtBytes(p.total) + ' (' + pct + '%)';
      }
      return fmtBytes(p.done);
    }
    if (item.status === 'extracting') {
      if (p.total > 0) return p.done + ' / ' + p.total + ' files (' + fmtBytes(p.bytes || 0) + ')';
      return p.name || 'Extracting...';
    }
    if (item.status === 'verifying') return p.name || 'Scanning library...';
    return item.message || '';
  }

  async function processItem(item) {
    if (item.status === 'cancelled') return;
    const st = storage();
    const tbl = tables();
    if (!st || !tbl) {
      item.status = 'error';
      item.message = 'Storage/table modules unavailable';
      return;
    }
    item.attempts++;
    const runToken = ++item.runToken;
    const stale = function () { return item.status === 'cancelled' || item.runToken !== runToken; };
    item.abort = typeof AbortController !== 'undefined' ? new AbortController() : null;

    // 1. Check installed library first (duplicate detection / rescan state).
    item.status = 'checking';
    item.message = 'Scanning library...';
    render();
    let charts = null;
    try {
      charts = await tbl.ensureCharts(false, function (p) {
        item.progress.name = 'Scanning library ' + p.done + '/' + p.total;
        render();
      });
    } catch (e) {
      item.status = 'error';
      item.message = 'Library scan failed: ' + (e && e.message ? e.message : e);
      return;
    }
    const checkInstalled = async function () {
      if (item.md5 && charts.has(item.md5)) return true;
      if (item.sha256) {
        try {
          const map = await tbl.ensureSha256Map(false);
          if (map && map.has(item.sha256)) return true;
        } catch (e) {}
      }
      return false;
    };
    if (await checkInstalled()) {
      item.status = 'installed';
      item.message = 'Already installed in the BMS library';
      return;
    }
    if (!item.md5) {
      // GingerRush lookup is MD5 based.
      if (item.sha256) {
        try {
          const map = await tbl.ensureSha256Map(false);
          const mapped = map && map.get(item.sha256);
          if (mapped) item.md5 = mapped;
        } catch (e) {}
      }
      if (!item.md5) {
        item.status = 'missing';
        item.message = 'Chart has no MD5 in the table; GingerRush lookup is MD5-based';
        return;
      }
    }
    if (stale()) return;

    // 2. Lookup on GingerRush.
    item.status = 'lookup';
    item.message = 'GET ' + GINGER_BASE + '/download/package/' + item.md5;
    render();
    let lookup;
    try {
      lookup = await gingerRushProvider.lookup(item.md5);
    } catch (e) {
      if (stale()) return;
      if (e && e.code === 'NO_BACKEND') {
        item.status = 'error';
        item.message = e.message;
        return;
      }
      if (e && e.code === 'BAD_HASH') {
        item.status = 'missing';
        item.message = e.message;
        return;
      }
      item.status = 'error';
      item.message = e && e.message ? e.message : String(e);
      return;
    }
    if (stale()) return;
    if (!lookup.available) {
      if (lookup.status === 404 || lookup.reason === 'not found') {
        item.status = 'missing';
        item.message = 'Not available on GingerRush (404)';
      } else {
        item.status = 'unavailable';
        item.message = lookup.reason || 'Unavailable';
      }
      return;
    }
    if (stale()) return;
    const pkg = lookup.package;
    item.pkg = pkg;

    // 3. Reuse an already downloaded package if its installed folder still exists.
    if (Q.packageCache.has(pkg.downloadURL)) {
      const cached = Q.packageCache.get(pkg.downloadURL);
      if (!cached || !st.exists(cached.destDir)) Q.packageCache.delete(pkg.downloadURL);
    }
    if (Q.packageCache.has(pkg.downloadURL)) {
      item.status = 'verifying';
      item.message = 'Chart already imported from this package; verifying...';
      render();
      charts = await refreshLibraryForItem(item);
      if (await checkInstalled()) {
        item.status = 'done';
        item.message = 'Installed (from cached package ' + pkg.fileName + ')';
      } else {
        item.status = 'error';
        item.message = 'Previously imported package did not provide chart ' + item.md5;
      }
      return;
    }

    // 4. Download package.
    item.status = 'downloading';
    item.message = pkg.fileName;
    item.progress = { phase: 'download', done: 0, total: pkg.fileSize || 0, bytes: 0 };
    render();
    let archiveBuf;
    try {
      archiveBuf = await gingerRushProvider.download(pkg, {
        signal: item.abort ? item.abort.signal : undefined,
        onProgress: function (received, total) {
          item.progress.done = received;
          item.progress.total = total || item.progress.total;
          const now = performance.now();
          if (!item._lastRender || now - item._lastRender > 120) {
            item._lastRender = now;
            render();
          }
        },
      });
    } catch (e) {
      if (stale() || (e && e.name === 'AbortError')) {
        if (item.runToken === runToken) {
          item.status = 'cancelled';
          item.message = 'Cancelled';
        }
      } else {
        item.status = 'error';
        item.message = 'Download failed: ' + (e && e.message ? e.message : e);
      }
      return;
    }
    if (stale()) return;

    // 5. Extract + install into the library.
    item.status = 'extracting';
    item.progress = { phase: 'extract', done: 0, total: 0, bytes: 0 };
    item.message = 'Extracting ' + pkg.fileName + '...';
    render();
    try {
      const res = await st.importBmsArchive(archiveBuf, pkg.fileName, function (p) {
        if (p.phase === 'extract') {
          item.progress.done = p.done;
          item.progress.total = p.total;
          item.progress.bytes = p.bytes;
          item.progress.name = p.name;
          const now = performance.now();
          if (!item._lastRender || now - item._lastRender > 120) {
            item._lastRender = now;
            render();
          }
        } else if (p.phase === 'install') {
          item.progress.name = 'Installing ' + p.done + ' files...';
          const now = performance.now();
          if (!item._lastRender || now - item._lastRender > 200) {
            item._lastRender = now;
            render();
          }
        }
      });
      if (!stale()) {
        Q.packageCache.set(pkg.downloadURL, { destDir: res.destDir, fileName: pkg.fileName, importedAt: Date.now() });
      }
    } catch (e) {
      if (stale()) return;
      console.error(e);
      item.status = 'error';
      item.message = 'Extraction failed: ' + (e && e.message ? e.message : e);
      return;
    }
    if (stale()) return;

    // 6. Incremental rescan + verification that the requested chart is present.
    item.status = 'verifying';
    item.message = 'Scanning library to verify chart...';
    render();
    charts = await refreshLibraryForItem(item);
    if (stale()) return;
    if (await checkInstalled()) {
      item.status = 'done';
      item.message = 'Installed from ' + pkg.fileName + (pkg.songCount ? ' (' + pkg.songCount + ' charts in package)' : '');
      window.dispatchEvent(new CustomEvent('lr2-library-changed'));
    } else {
      item.status = 'error';
      item.message = 'Package ' + pkg.fileName + ' did not contain requested chart MD5 ' + item.md5;
      window.dispatchEvent(new CustomEvent('lr2-library-changed'));
    }
  }

  async function refreshLibraryForItem(item) {
    const tbl = tables();
    const st = storage();
    if (!tbl || !st) return new Map();
    try {
      tbl.invalidateScanCache();
      const charts = await tbl.ensureCharts(true, function (p) {
        item.progress.name = 'Scanning ' + p.done + ' / ' + p.total;
        const now = performance.now();
        if (!item._lastRender || now - item._lastRender > 150) {
          item._lastRender = now;
          render();
        }
      });
      // Re-export the native LR2 table folders for the updated library.
      if (tbl.syncTableFolders) {
        try { await tbl.syncTableFolders(); } catch (e) { console.warn('[gingerrush] table folder sync failed', e); }
      }
      window.dispatchEvent(new CustomEvent('lr2-tables-changed'));
      if (item.sha256 && tbl.ensureSha256Map) {
        try { await tbl.ensureSha256Map(false); } catch (e) {}
      }
      return charts;
    } catch (e) {
      return new Map();
    }
  }

  async function pump() {
    if (Q.running) return;
    Q.running = true;
    try {
      for (;;) {
        const next = Q.items.find(i => i.status === 'queued');
        if (!next) break;
        await processItem(next);
        render();
        await sleep(REQUEST_SPACING_MS);
      }
    } finally {
      Q.running = false;
    }
    render();
  }

  function startQueue() {
    pump().catch(function (e) { console.error('[gingerrush] queue error', e); });
  }

  // -------------------------------------------------------------------
  // UI
  // -------------------------------------------------------------------
  function renderQueueInto(container) {
    // Keep manual lookup section stable; re-render queue area only.
    const queueArea = container.querySelector('#gr-queue-area');
    if (!queueArea) {
      renderFullUi(container);
      return;
    }
    queueArea.innerHTML = '';
    buildQueueTable(queueArea, container);
  }

  function renderFullUi(container) {
    container.innerHTML = '';
    const backendOk = hasBackend();

    const intro = document.createElement('p');
    intro.textContent =
      'GingerRush is a community BMS package download service. OpenLR2 looks up charts by MD5 using ' +
      'GET https://gingerrush.com/download/package/{md5}, downloads the returned package, extracts it safely into ' +
      'LR2files/BMS/, rescans the library and verifies that the requested chart is present.';
    container.appendChild(intro);

    if (!backendOk) {
      const w = document.createElement('div');
      w.className = 'warn';
      w.textContent =
        'GingerRush and Pixeldrain do not send CORS headers for direct browser access. ' +
        'Start the bundled lightweight backend (node web/backend/server.mjs) and open this site through it to use downloads.';
      container.appendChild(w);
    }

    const lookupRow = document.createElement('div');
    lookupRow.className = 'row';
    const input = document.createElement('input');
    input.type = 'text';
    input.id = 'gr-md5';
    input.placeholder = 'Chart MD5 (32 hex characters)';
    input.style.flex = '1 1 280px';
    const btn = document.createElement('button');
    btn.className = 'lr2btn';
    btn.textContent = 'Lookup + download';
    btn.disabled = !backendOk;
    const lookupInfo = document.createElement('div');
    lookupInfo.className = 'note';
    const doLookup = async function () {
      const md5 = input.value.trim().toLowerCase();
      if (!/^[0-9a-f]{32}$/.test(md5)) {
        lookupInfo.className = 'error';
        lookupInfo.textContent = 'Enter a 32-character hex MD5.';
        return;
      }
      lookupInfo.className = 'note';
      lookupInfo.textContent = 'Looking up ' + md5 + ' on GingerRush...';
      try {
        const res = await gingerRushProvider.lookup(md5);
        if (!res.available) {
          lookupInfo.className = 'warn';
          lookupInfo.textContent = 'Unavailable: ' + (res.reason || 'not found') + (res.status ? ' (HTTP ' + res.status + ')' : '');
          return;
        }
        const p = res.package;
        lookupInfo.className = 'ok';
        lookupInfo.textContent = 'Found "' + p.fileName + '" (' + fmtBytes(p.fileSize) + ', ' + p.songCount +
          ' charts). Queued download.';
        const extra = { tableName: 'Manual lookup' };
        const item = addEntryToQueue({ md5, title: p.fileName, levelName: '', sha256: '' }, extra);
        if (item) {
          if (item.status === 'error' || item.status === 'cancelled' || item.status === 'missing' || item.status === 'unavailable') {
            item.status = 'queued';
            item.message = '';
          }
          startQueue();
          render();
        }
      } catch (e) {
        lookupInfo.className = 'error';
        lookupInfo.textContent = e && e.message ? e.message : String(e);
      }
    };
    btn.addEventListener('click', doLookup);
    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') doLookup();
    });
    lookupRow.appendChild(input);
    lookupRow.appendChild(btn);
    container.appendChild(lookupRow);
    container.appendChild(lookupInfo);

    const queueArea = document.createElement('div');
    queueArea.id = 'gr-queue-area';
    container.appendChild(queueArea);
    buildQueueTable(queueArea, container);
  }

  function buildQueueTable(area, container) {
    const items = Q.items;
    const active = items.filter(i => ['queued', 'checking', 'lookup', 'downloading', 'extracting', 'verifying'].includes(i.status)).length;
    const summary = document.createElement('div');
    summary.className = 'row';
    const stat = document.createElement('span');
    stat.className = 'note';
    const done = items.filter(i => i.status === 'done' || i.status === 'installed').length;
    const failed = items.filter(i => ['missing', 'unavailable', 'error'].includes(i.status)).length;
    stat.textContent = 'Queue: ' + items.length + ' items | active: ' + active + ' | installed: ' + done + ' | failed/unavailable: ' + failed;
    summary.appendChild(stat);
    const spacer = document.createElement('span');
    spacer.style.flex = '1 1 auto';
    summary.appendChild(spacer);

    const mkBtn = function (label, handler) {
      const b = document.createElement('button');
      b.className = 'lr2btn';
      b.textContent = label;
      b.addEventListener('click', handler);
      return b;
    };
    summary.appendChild(mkBtn('Retry failed', function () {
      let any = false;
      for (const i of items) {
        if (['error', 'missing', 'unavailable', 'cancelled'].includes(i.status)) {
          i.status = 'queued';
          i.message = '';
          i.progress = { phase: '', done: 0, total: 0, bytes: 0 };
          any = true;
        }
      }
      if (any) { startQueue(); render(); }
    }));
    summary.appendChild(mkBtn('Clear finished', function () {
      Q.items = Q.items.filter(i => !['done', 'installed', 'missing', 'unavailable', 'cancelled'].includes(i.status));
      render();
    }));
    summary.appendChild(mkBtn('Reload game', function () {
      location.reload();
    }));
    area.appendChild(summary);

    if (items.length === 0) {
      const p = document.createElement('p');
      p.className = 'note';
      p.textContent = 'No downloads queued. Open a difficulty table and choose "Download missing", or enter an MD5 above.';
      area.appendChild(p);
      return;
    }

    const table = document.createElement('table');
    table.className = 'lr2table';
    table.innerHTML = '<thead><tr><th>Chart</th><th>MD5</th><th>Status</th><th>Progress / details</th><th></th></tr></thead>';
    const tbody = document.createElement('tbody');
    for (const item of items) {
      const tr = document.createElement('tr');
      if (item.status === 'done' || item.status === 'installed') tr.className = 'installed';
      else if (['missing', 'unavailable', 'error'].includes(item.status)) tr.className = 'missing';
      const tdTitle = document.createElement('td');
      const title = item.title || item.pkg && item.pkg.fileName || '(unknown title)';
      tdTitle.textContent = title + (item.levelName ? ' [' + item.levelName + ']' : '');
      if (item.tableName) {
        const sub = document.createElement('div');
        sub.className = 'note';
        sub.textContent = item.tableName;
        tdTitle.appendChild(sub);
      }
      tr.appendChild(tdTitle);
      const tdMd5 = document.createElement('td');
      tdMd5.style.fontFamily = 'monospace';
      tdMd5.textContent = item.md5 || item.sha256 || '';
      tr.appendChild(tdMd5);
      const tdStatus = document.createElement('td');
      tdStatus.textContent = statusLabel(item);
      tr.appendChild(tdStatus);
      const tdProg = document.createElement('td');
      tdProg.textContent = progressText(item);
      if (item.status === 'downloading' && item.progress.total > 0) {
        const pbar = document.createElement('div');
        pbar.className = 'progress';
        const bar = document.createElement('div');
        bar.className = 'bar';
        bar.style.width = Math.min(100, Math.round(item.progress.done / item.progress.total * 100)) + '%';
        pbar.appendChild(bar);
        tdProg.appendChild(pbar);
      } else if (item.status === 'extracting' && item.progress.total > 0) {
        const pbar = document.createElement('div');
        pbar.className = 'progress';
        const bar = document.createElement('div');
        bar.className = 'bar';
        bar.style.width = Math.min(100, Math.round(item.progress.done / item.progress.total * 100)) + '%';
        pbar.appendChild(bar);
        tdProg.appendChild(pbar);
      }
      tr.appendChild(tdProg);
      const tdAct = document.createElement('td');
      if (['queued', 'checking', 'lookup', 'downloading', 'extracting', 'verifying'].includes(item.status)) {
        const b = document.createElement('button');
        b.className = 'lr2btn';
        b.textContent = 'Cancel';
        b.addEventListener('click', function () {
          item.status = 'cancelled';
          item.message = 'Cancelled';
          if (item.abort) { try { item.abort.abort(); } catch (e) {} }
          render();
        });
        tdAct.appendChild(b);
      } else if (['error', 'missing', 'unavailable', 'cancelled'].includes(item.status)) {
        const b = document.createElement('button');
        b.className = 'lr2btn';
        b.textContent = 'Retry';
        b.addEventListener('click', function () {
          item.status = 'queued';
          item.message = '';
          item.progress = { phase: '', done: 0, total: 0, bytes: 0 };
          startQueue();
          render();
        });
        tdAct.appendChild(b);
      }
      tr.appendChild(tdAct);
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    const scroll = document.createElement('div');
    scroll.className = 'scrollbox';
    scroll.appendChild(table);
    area.appendChild(scroll);

    const hint = document.createElement('div');
    hint.className = 'note';
    hint.style.marginTop = '6px';
    hint.textContent =
      'New songs are saved to persistent storage and hashed incrementally. LR2 reloads a song folder ' +
      'when you open it, so go back and open the folder again (or use "Reload game") to see new songs and table folders.';
    area.appendChild(hint);
  }

  function open(opts) {
    const appObj = (opts && opts.app) || app();
    appObj.openModal('GingerRush downloads', function (container) {
      Q.uiContainer = container;
      renderFullUi(container);
    }, { wide: true });
  }

  function openQueueForEntries(entries, extra) {
    const appObj = app();
    if (!appObj) return;
    appObj.openModal('GingerRush downloads', function (container) {
      Q.uiContainer = container;
      renderFullUi(container);
      const list = entries || [];
      let added = 0;
      for (const e of list) {
        const item = addEntryToQueue(e, extra || {});
        if (item) added++;
      }
      if (globalThis.LR2GingerRush && globalThis.LR2GingerRush._start) globalThis.LR2GingerRush._start();
      render();
    }, { wide: true });
  }

  globalThis.LR2GingerRush = {
    open,
    openQueueForEntries,
    provider: gingerRushProvider,
    registerProvider,
    providers,
    addEntryToQueue,
    queue: Q,
    _start: startQueue,
  };
  // Also expose providers registry globally for future sources.
  globalThis.LR2SongProviders = { register: registerProvider, get providers() { return providers; } };
})();
