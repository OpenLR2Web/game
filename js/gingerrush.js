// GingerRush song download provider + download queue.
//
// The provider is isolated behind a small interface (id/name/lookup/download)
// so other song sources can be added without touching the engine or tables.
//
// Actual GingerRush endpoint. Requests use the browser directly when CORS is
// permitted, or an explicitly configured proxy / optional local backend.
//   GET https://gingerrush.com/download/package/{md5}
// Response JSON: id, fileName, fileSize, banned, downloadURL (pixeldrain),
// songs[{md5, sha256, title, ...}], songCount.
// The download URL (pixeldrain) points at a .7z/.zip package.
(function () {
  'use strict';

  const GINGER_BASE = 'https://gingerrush.com';
  const DEFAULT_RESOLVER_BASE = 'https://gingerrush2pixeldrain-api.dokishep.workers.dev';
  const RESOLVER_SETTING_KEY = 'openlr2-web-gingerrush-resolver-v1:0.9.0';
  const REQUEST_SPACING_MS = 250;
  const RESOLVER_BODY_LIMIT = 128 * 1024;
  const RESOLVER_RETRY_DELAY_MS = 500;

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
  // The native song wheel calls this only after the player presses Play on a
  // table placeholder. Keep this path separate from the preview/hover flow and
  // serialize it so one selection can never start duplicate package downloads.
  const nativePlay = {
    md5: '', state: 'idle', error: '', path: '', controller: null,
    promise: null, clearOnSettled: false, manualFallbackOpen: false,
    sourceUrl: '', importPromise: null, downloadWindow: null,
  };
  let nativePlayPanel = null;

  function registerProvider(provider) {
    providers.set(provider.id, provider);
  }

  async function readBoundedText(response, maxBytes) {
    const declared = Number(response.headers && response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) throw new Error('Resolver response exceeded the metadata size limit');
    if (!response.body || typeof response.body.getReader !== 'function') {
      const text = await response.text();
      if (new TextEncoder().encode(text).length > maxBytes) throw new Error('Resolver response exceeded the metadata size limit');
      return text;
    }
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const item = await reader.read();
        if (item.done) break;
        total += item.value.byteLength;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch (_) {}
          throw new Error('Resolver response exceeded the metadata size limit');
        }
        chunks.push(item.value);
      }
    } finally {
      try { reader.releaseLock(); } catch (_) {}
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  }

  function resolverFailure(response, text) {
    let body = null;
    try { body = JSON.parse(text); } catch (_) {}
    const rawCode = body && typeof body === 'object' && (body.error || body.code);
    const code = typeof rawCode === 'string' && /^[a-z0-9_-]{1,64}$/i.test(rawCode) ? rawCode : '';
    const upstreamStatus = body && Number.isInteger(body.upstreamStatus) && body.upstreamStatus >= 100 && body.upstreamStatus <= 599
      ? body.upstreamStatus : 0;
    const detail = code ? ' (' + code + ')' : '';
    const upstream = upstreamStatus ? '; upstream HTTP ' + upstreamStatus : '';
    const error = new Error('Resolver HTTP ' + response.status + upstream + detail);
    error.status = response.status;
    error.upstreamStatus = upstreamStatus || null;
    error.resolverCode = code;
    error.url = GINGER_BASE;
    // A single same-endpoint retry can help transient gateway failures. Known
    // schema, lookup, and denial codes stay manual and are never retried.
    const permanentCodes = new Set(['invalid_metadata', 'invalid_download_url', 'invalid_song_list', 'requested_chart_not_listed', 'package_denied']);
    error.retryable = response.status === 502 && !permanentCodes.has(code);
    return error;
  }

  function waitForResolverRetry(signal) {
    return new Promise(function (resolve, reject) {
      if (signal && signal.aborted) { reject(new DOMException('Cancelled', 'AbortError')); return; }
      const timer = setTimeout(done, RESOLVER_RETRY_DELAY_MS);
      function done() {
        if (signal) signal.removeEventListener('abort', aborted);
        resolve();
      }
      function aborted() {
        clearTimeout(timer);
        signal.removeEventListener('abort', aborted);
        reject(new DOMException('Cancelled', 'AbortError'));
      }
      if (signal) signal.addEventListener('abort', aborted, { once: true });
    });
  }

  async function fetchGingerText(url, options) {
    const signal = options && options.signal;
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await fetch(url, {
        credentials: 'omit', mode: 'cors', redirect: 'error', referrerPolicy: 'no-referrer', signal,
      });
      const text = await readBoundedText(response, RESOLVER_BODY_LIMIT);
      if (response.ok) return text;
      const error = resolverFailure(response, text);
      if (!error.retryable || attempt !== 0 || (signal && signal.aborted)) throw error;
      await waitForResolverRetry(signal);
    }
    throw new Error('Resolver request did not complete');
  }

  function resolverBase() {
    try {
      const value = localStorage.getItem(RESOLVER_SETTING_KEY) || DEFAULT_RESOLVER_BASE;
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return DEFAULT_RESOLVER_BASE;
      const st = storage();
      if (st && st.eligiblePublicUrl && !st.eligiblePublicUrl(url.href)) return DEFAULT_RESOLVER_BASE;
      return url.href.replace(/\/$/, '');
    } catch (_) { return DEFAULT_RESOLVER_BASE; }
  }

  function setResolverBase(value) {
    const url = new URL(String(value || '').trim());
    const st = storage();
    const publicUrl = st && st.eligiblePublicUrl ? st.eligiblePublicUrl(url.href) : null;
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !url.hostname || !publicUrl) {
      throw new Error('Resolver must be a public HTTPS base URL without credentials, query, or fragment');
    }
    const clean = url.href.replace(/\/$/, '');
    localStorage.setItem(RESOLVER_SETTING_KEY, clean);
    return clean;
  }

  function safePixeldrainDownload(value) {
    if (typeof value !== 'string' || value.length > 4096 || /[\s\\\x00-\x1f\x7f]/u.test(value)) return '';
    // Validate the raw path so URL normalization cannot hide traversal.
    const link = /^(https:\/\/(?:www\.)?pixeldrain\.(?:com|net))(\/[^?#]*)(?![\s\S])/i.exec(value);
    if (!link) return '';
    const [, origin, path] = link;
    const file = /^\/(?:u|api\/file)\/([A-Za-z0-9_-]{1,64})$/.exec(path);
    if (file) return origin + '/u/' + file[1];

    const isApi = path.startsWith('/api/filesystem/');
    const isViewer = path.startsWith('/d/');
    if (!isApi && !isViewer) return '';
    const [id, ...segments] = path.slice(isApi ? '/api/filesystem/'.length : '/d/'.length).split('/');
    if (!/^[A-Za-z0-9]{8}$/.test(id) || segments.length > 64 || (isApi && !segments.length)) return '';
    const safe = segments.every(function (segment) {
      if (!/^(?:[A-Za-z0-9._~!$&'()*+,;=:@-]|%[\da-f]{2})+$/i.test(segment)) return false;
      try {
        const decoded = decodeURIComponent(segment);
        return decoded !== '.' && decoded !== '..' &&
          !/[\/\\\x00-\x1f\x7f]|%[\da-f]{2}/i.test(decoded) &&
          new TextEncoder().encode(decoded).length <= 255;
      } catch (_) { return false; }
    });
    if (!safe) return '';
    // Pixeldrain's /d/ viewer accepts the full shared filesystem path.
    // Keep the encoded filename and directories exactly as returned.
    return isApi ? origin + '/d/' + path.slice('/api/filesystem/'.length) : value;
  }

  async function resolveNativePackage(md5, signal) {
    const id = String(md5 || '').trim().toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(id)) throw new Error('Invalid MD5 identifier');
    const url = resolverBase() + '/download/package/' + id;
    const text = await fetchGingerText(url, { signal });
    let json;
    try { json = JSON.parse(text); } catch (_) { throw new Error('Resolver returned invalid JSON'); }
    if (!json || typeof json !== 'object') throw new Error('Resolver returned an unexpected response');
    if (json.banned || json.denied || json.error || json.success === false) {
      const reason = json.bannedReason || (typeof json.error === 'string' ? json.error : '') || 'package_denied';
      const error = new Error('Resolver HTTP ' + Number(json.status || 403) + ' (' + String(reason).slice(0, 120) + ')');
      error.status = Number(json.status || 403);
      error.resolverCode = typeof json.error === 'string' ? json.error : 'package_denied';
      error.url = GINGER_BASE;
      throw error;
    }
    const link = safePixeldrainDownload(json.downloadURL || json.downloadUrl || json.url || '');
    if (!link) {
      const error = new Error('Resolver did not return a permitted public Pixeldrain link');
      error.url = GINGER_BASE;
      throw error;
    }
    const songs = Array.isArray(json.songs) ? json.songs : [];
    if (!songs.some(function (song) { return String(song?.md5 || '').toLowerCase() === id; })) {
      throw new Error('Resolver package metadata does not contain the selected chart MD5');
    }
    return { url, downloadURL: link, fileName: String(json.fileName || ('chart-' + id + '.zip')) };
  }

  function reserveDownloadTab() {
    if (typeof window === 'undefined' || typeof window.open !== 'function') return null;
    try {
      const tab = window.open('about:blank', '_blank');
      if (tab) { try { tab.opener = null; } catch (_) {} }
      return tab;
    } catch (_) { return null; }
  }

  async function tryAutomaticArchivePicker(md5) {
    if (typeof window === 'undefined' || typeof window.showOpenFilePicker !== 'function') return false;
    try {
      const handles = await window.showOpenFilePicker({
        multiple: false,
        types: [{ description: 'Chart archive', accept: { 'application/zip': ['.zip'], 'application/x-7z-compressed': ['.7z'] } }],
      });
      if (!handles || !handles[0] || nativePlay.md5 !== md5) return false;
      const file = await handles[0].getFile();
      await importNativeChartFile(md5, file);
      return true;
    } catch (_) { return false; }
  }

  function closeManualFallback() {
    if (!nativePlay.manualFallbackOpen) return false;
    nativePlay.manualFallbackOpen = false;
    nativePlay.state = 'cancelled';
    nativePlay.error = 'Local archive selection cancelled';
    renderNativePlay('', false);
    return true;
  }

  function safeProviderPage(value) {
    try {
      const url = new URL(String(value || GINGER_BASE));
      return url.protocol === 'https:' && !url.username && !url.password && !url.hash
        ? url.href : GINGER_BASE;
    } catch (_) { return GINGER_BASE; }
  }

  function renderNativePlay(message, canCancel, fallback) {
    if (typeof document === 'undefined') return;
    if (!nativePlayPanel) {
      const panel = document.createElement('div');
      panel.id = 'lr2-native-table-download';
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-label', 'Selected table chart download');
      panel.style.cssText = 'position:fixed;z-index:10000;left:50%;top:12px;transform:translateX(-50%);max-width:80vw;padding:10px 14px;background:#181818;color:#fff;border:1px solid #777;border-radius:4px;font:14px sans-serif;box-shadow:0 2px 12px #0009';
      const label = document.createElement('span');
      label.className = 'lr2-native-table-download-label';
      label.setAttribute('aria-live', 'polite');
      const source = document.createElement('a');
      source.className = 'lr2-native-table-source';
      source.textContent = 'Open provider page';
      source.target = '_blank';
      source.rel = 'noopener noreferrer';
      source.style.marginLeft = '12px';
      const choose = document.createElement('button');
      choose.className = 'lr2-native-table-choose';
      choose.textContent = 'Choose local ZIP/7z';
      choose.style.marginLeft = '12px';
      const retry = document.createElement('button');
      retry.className = 'lr2-native-table-retry';
      retry.textContent = 'Retry provider';
      retry.style.marginLeft = '8px';
      const cancel = document.createElement('button');
      cancel.className = 'lr2-native-table-cancel';
      cancel.textContent = 'Cancel';
      cancel.style.marginLeft = '8px';
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.zip,.7z,application/zip,application/x-7z-compressed';
      input.className = 'lr2-native-table-file';
      input.hidden = true;
      choose.addEventListener('click', function () { input.click(); });
      input.addEventListener('change', function () {
        const file = input.files && input.files[0];
        input.value = '';
        if (!file || !nativePlay.manualFallbackOpen || nativePlay.importPromise) return;
        importNativeChartFile(nativePlay.md5, file).catch(function () {});
      });
      retry.addEventListener('click', function () {
        if (!nativePlay.manualFallbackOpen || nativePlay.importPromise || nativePlay.promise) return;
        const id = nativePlay.md5;
        nativePlay.manualFallbackOpen = false;
        nativePlay.sourceUrl = '';
        nativePlay.error = '';
        renderNativePlay('Retrying the selected chart from the configured provider…', true);
        startNativeChart(id).catch(function () {});
      });
      cancel.addEventListener('click', function () {
        if (nativePlay.controller) nativePlay.controller.abort();
        else closeManualFallback();
      });
      panel.appendChild(label);
      panel.appendChild(source);
      panel.appendChild(choose);
      panel.appendChild(retry);
      panel.appendChild(cancel);
      panel.appendChild(input);
      document.body.appendChild(panel);
      nativePlayPanel = panel;
      document.addEventListener('keydown', function (event) {
        if (!nativePlay.manualFallbackOpen || event.key !== 'Escape') return;
        event.preventDefault();
        event.stopImmediatePropagation();
        closeManualFallback();
      }, true);
    }
    const label = nativePlayPanel.querySelector('.lr2-native-table-download-label');
    if (label) label.textContent = message;
    const source = nativePlayPanel.querySelector('.lr2-native-table-source');
    const choose = nativePlayPanel.querySelector('.lr2-native-table-choose');
    const retry = nativePlayPanel.querySelector('.lr2-native-table-retry');
    const cancel = nativePlayPanel.querySelector('.lr2-native-table-cancel');
    const fallbackOpen = !!fallback || nativePlay.manualFallbackOpen;
    if (source) {
      source.href = safeProviderPage((fallback && fallback.sourceUrl) || nativePlay.sourceUrl);
      source.textContent = /pixeldrain\.(?:com|net)\//i.test(source.href) ? 'Open Pixeldrain download' : 'Open provider page';
      source.hidden = !fallbackOpen;
    }
    if (choose) choose.hidden = !fallbackOpen;
    if (retry) retry.hidden = !fallbackOpen;
    const importing = !!nativePlay.importPromise;
    if (choose) choose.disabled = importing;
    if (retry) retry.disabled = importing;
    if (cancel) {
      cancel.hidden = !canCancel && !fallbackOpen;
      cancel.textContent = fallbackOpen ? 'Cancel' : 'Cancel download';
      cancel.disabled = importing;
    }
    const input = nativePlayPanel.querySelector('.lr2-native-table-file');
    if (input) input.disabled = importing;
    nativePlayPanel.hidden = !message;
    if (fallbackOpen && nativePlayPanel.hidden === false) {
      nativePlayPanel.setAttribute('aria-modal', 'false');
    }
  }

  async function importNativeChartArchive(id, archive, fileName) {
    const st = storage();
    const tbl = tables();
    if (!st || !tbl) throw new Error('Local chart import is unavailable');
    nativePlay.state = 'verifying';
    renderNativePlay('Importing local archive and verifying the selected chart MD5…', false, { sourceUrl: nativePlay.sourceUrl });
    const imported = await st.importBmsArchive(archive, fileName || ('table-chart-' + id + '.zip'), function (p) {
      if (p.phase === 'extract') renderNativePlay('Importing local chart archive: ' + p.done + ' / ' + (p.total || '?') + ' files', false, { sourceUrl: nativePlay.sourceUrl });
      else if (p.phase === 'install') renderNativePlay('Saving local chart files…', false, { sourceUrl: nativePlay.sourceUrl });
    });
    await st.persist();
    tbl.invalidateScanCache();
    const charts = await tbl.ensureCharts(true);
    if (!charts.has(id)) throw new Error('Imported package did not contain the selected chart MD5 ' + id);
    nativePlay.path = charts.get(id).path;
    if (tbl.syncTableFolders) await tbl.syncTableFolders();
    window.dispatchEvent(new CustomEvent('lr2-library-changed'));
    nativePlay.manualFallbackOpen = false;
    nativePlay.state = 'ready';
    nativePlay.error = '';
    renderNativePlay('Chart verified. Starting selected chart…', false);
    return { md5: id, path: nativePlay.path, destDir: imported && imported.destDir, ready: true, local: true };
  }

  function importNativeChartFile(md5, file) {
    const id = String(md5 || '').trim().toLowerCase();
    if (!nativePlay.manualFallbackOpen || id !== nativePlay.md5 || !file) {
      return Promise.reject(new Error('The selected chart changed before local import started'));
    }
    if (nativePlay.importPromise) return nativePlay.importPromise;
    nativePlay.importPromise = (async function () {
      try {
        const name = String(file.name || 'local-chart.zip');
        if (!/\.(?:zip|7z)$/i.test(name)) throw new Error('Choose a ZIP or 7z chart archive');
        const result = await importNativeChartArchive(id, await file.arrayBuffer(), name);
        return result;
      } catch (e) {
        nativePlay.manualFallbackOpen = true;
        nativePlay.state = 'manual';
        nativePlay.error = e && e.message ? e.message : String(e);
        renderNativePlay(nativePlay.error + ' Choose another archive or retry the provider.', false, { sourceUrl: nativePlay.sourceUrl });
        throw e;
      } finally {
        nativePlay.importPromise = null;
        if (nativePlay.manualFallbackOpen) {
          renderNativePlay(nativePlay.error + ' Choose another archive or retry the provider.', false,
            { sourceUrl: nativePlay.sourceUrl });
        }
      }
    })();
    return nativePlay.importPromise;
  }

  async function startNativeChart(md5) {
    const id = String(md5 || '').trim().toLowerCase();
    if (!/^[0-9a-f]{32}$/.test(id)) throw new Error('Table chart has an invalid MD5');
    if (nativePlay.promise) {
      if (nativePlay.md5 === id) return nativePlay.promise;
      throw new Error('Another table chart retrieval is already active');
    }
    const st = storage();
    const tbl = tables();
    if (!st || !tbl || !globalThis.LR2GingerRush?.provider) throw new Error('Table chart retrieval is unavailable');
    nativePlay.md5 = id;
    nativePlay.state = 'checking';
    nativePlay.error = '';
    nativePlay.downloadWindow = reserveDownloadTab();
    nativePlay.controller = new AbortController();
    const signal = nativePlay.controller.signal;
    nativePlay.promise = (async function () {
      let pkg;
      try {
        renderNativePlay('Checking local chart library…', true);
        const localCharts = await tbl.ensureCharts(false);
        if (localCharts.has(id)) {
          if (nativePlay.downloadWindow) { try { nativePlay.downloadWindow.close(); } catch (_) {} }
          nativePlay.downloadWindow = null;
          nativePlay.path = localCharts.get(id).path;
          nativePlay.state = 'ready';
          renderNativePlay('Local chart found. Starting selected chart…', false);
          return { md5: id, path: nativePlay.path, ready: true, local: true };
        }
        renderNativePlay('Checking authorized GingerRush package metadata…', true);
        pkg = await resolveNativePackage(id, signal);
        if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
        nativePlay.sourceUrl = pkg.downloadURL;
        nativePlay.manualFallbackOpen = true;
        nativePlay.state = 'manual';
        nativePlay.error = 'Download from the official Pixeldrain page, then choose the saved ZIP/7z archive here to verify it and resume this chart.';
        if (nativePlay.downloadWindow) {
          try { nativePlay.downloadWindow.location.replace(pkg.downloadURL); }
          catch (_) { try { nativePlay.downloadWindow.location.href = pkg.downloadURL; } catch (_) {} }
        }
        renderNativePlay(nativePlay.error, false, { sourceUrl: pkg.downloadURL });
        // The browser may have consumed transient activation while resolving metadata.
        // Try the native picker once; the visible Choose local ZIP/7z button is the
        // reliable fallback when the browser blocks this automatic request.
        if (await tryAutomaticArchivePicker(id)) return { md5: id, path: nativePlay.path, ready: true, local: true };
        return { md5: id, ready: false, pendingLocalImport: true };
      } catch (e) {
        const cancelled = signal.aborted || (e && e.name === 'AbortError');
        if (nativePlay.downloadWindow) {
          try { if (String(nativePlay.downloadWindow.location.href) === 'about:blank') nativePlay.downloadWindow.close(); } catch (_) {}
        }
        nativePlay.state = cancelled ? 'cancelled' : 'manual';
        nativePlay.error = cancelled ? 'Download cancelled' : (e && e.message ? e.message : String(e));
        nativePlay.manualFallbackOpen = !cancelled;
        const candidate = (e && e.url) || (pkg && pkg.lookupUrl) || GINGER_BASE;
        const candidateUrl = safeProviderPage(candidate);
        nativePlay.sourceUrl = /^https:\/\/(?:gingerrush\.com|pixeldrain\.(?:com|net))(?:\/|$)/i.test(candidateUrl)
          ? candidateUrl : GINGER_BASE;
        renderNativePlay(cancelled ? nativePlay.error : nativePlay.error + ' You can open the provider page or choose a local archive.', false,
          cancelled ? null : { sourceUrl: nativePlay.sourceUrl });
        throw e;
      } finally {
        nativePlay.downloadWindow = null;
        nativePlay.controller = null;
        nativePlay.promise = null;
        if (nativePlay.clearOnSettled) {
          nativePlay.clearOnSettled = false;
          nativePlay.state = 'idle';
          nativePlay.error = '';
          nativePlay.path = '';
          nativePlay.md5 = '';
          renderNativePlay('', false);
        }
      }
    })();
    return nativePlay.promise;
  }

  function nativeChartStatus(md5) {
    if (String(md5 || '').toLowerCase() !== nativePlay.md5) return 'idle';
    return nativePlay.state;
  }

  function nativeChartPath(md5) {
    return String(md5 || '').toLowerCase() === nativePlay.md5 && nativePlay.state === 'ready'
      ? nativePlay.path : '';
  }

  function nativeChartError(md5) {
    return String(md5 || '').toLowerCase() === nativePlay.md5 ? nativePlay.error : '';
  }

  function clearNativeChartStatus(md5) {
    if (String(md5 || '').toLowerCase() !== nativePlay.md5) return false;
    if (nativePlay.manualFallbackOpen) return true;
    // The native select loop may observe cancelled/failed just before this
    // async operation reaches finally. Remember the clear so its settled
    // status cannot remain stuck after native stops polling this MD5.
    if (nativePlay.promise) {
      nativePlay.clearOnSettled = true;
      return true;
    }
    nativePlay.state = 'idle';
    nativePlay.error = '';
    nativePlay.path = '';
    nativePlay.md5 = '';
    renderNativePlay('', false);
    return true;
  }

  function cancelNativeChart(md5) {
    if (String(md5 || '').toLowerCase() !== nativePlay.md5) return false;
    if (nativePlay.controller) nativePlay.controller.abort();
    else if (nativePlay.manualFallbackOpen) closeManualFallback();
    else return false;
    return true;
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
        text = await storage().fetchText(url);
      } catch (e) {
        if (e && e.status === 404) {
          return { available: false, reason: 'not found', status: 404, url };
        }
        const err = new Error('GingerRush metadata lookup failed: ' + (e && e.message ? e.message : e));
        if (e && e.code) err.code = e.code;
        if (e && e.status) err.status = e.status;
        err.url = url;
        throw err;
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
      const result = await st.downloadPublicFile(pkg.downloadURL, {
        signal: options.signal,
        maxBytes: Math.min(Number(pkg.fileSize) > 0 ? Number(pkg.fileSize) * 2 + 1024 * 1024 : 256 * 1024 * 1024, 256 * 1024 * 1024),
        onProgress: function (progress) {
          if (options.onProgress) options.onProgress(progress.received, progress.total || pkg.fileSize || 0);
        },
      });
      return result.buffer;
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
      'GingerRush metadata is resolved through the configured URL-only Worker. On Play, the permitted Pixeldrain link opens in a new tab; choose the downloaded archive here to import it locally. OpenLR2 never fetches the archive in this flow.';
    container.appendChild(intro);

    const resolverRow = document.createElement('div');
    resolverRow.className = 'row';
    const resolverLabel = document.createElement('label');
    resolverLabel.textContent = 'URL-only metadata resolver';
    resolverLabel.htmlFor = 'gr-resolver-base';
    const resolverInput = document.createElement('input');
    resolverInput.type = 'url';
    resolverInput.id = 'gr-resolver-base';
    resolverInput.value = resolverBase();
    resolverInput.style.flex = '1 1 420px';
    const resolverSave = document.createElement('button');
    resolverSave.className = 'lr2btn';
    resolverSave.textContent = 'Save resolver';
    resolverRow.append(resolverLabel, resolverInput, resolverSave);
    container.appendChild(resolverRow);
    const resolverStatus = document.createElement('div');
    resolverStatus.className = 'note';
    resolverStatus.textContent = 'The resolver is used for chart metadata only. Pixeldrain archives are opened as ordinary browser downloads; provider access checks remain in effect.';
    container.appendChild(resolverStatus);
    resolverSave.addEventListener('click', function () {
      try {
        resolverInput.value = setResolverBase(resolverInput.value);
        resolverStatus.className = 'note';
        resolverStatus.textContent = 'Resolver saved for this browser.';
      } catch (error) {
        resolverStatus.className = 'error';
        resolverStatus.textContent = error.message || String(error);
      }
    });

    if (!backendOk) {
      const w = document.createElement('div');
      w.className = 'warn';
      w.textContent = 'Direct downloads use the browser and any site-scoped CORS extension you have enabled. If the source blocks CORS, configure an approved public proxy in Settings or use the optional local backend.';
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
    btn.disabled = false;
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
    startNativeChart,
    nativeChartStatus,
    nativeChartPath,
    nativeChartError,
    clearNativeChartStatus,
    cancelNativeChart,
    importNativeChartFile,
    resolveNativePackage,
    safePixeldrainDownload,
    resolverBase,
    setResolverBase,
    defaultResolverBase: DEFAULT_RESOLVER_BASE,
  };
  // Also expose providers registry globally for future sources.
  globalThis.LR2SongProviders = { register: registerProvider, get providers() { return providers; } };
})();
