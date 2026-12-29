// OpenLR2 Web application shell: boots the Emscripten module, mounts the
// persistent filesystem, installs LR2 assets when needed and starts the
// original OpenLR2 engine.
(function () {
  'use strict';

  const $ = function (id) { return document.getElementById(id); };
  const state = {
    Module: null,
    engineStarted: false,
    booting: false,
    modalOpen: false,
    assetsInstalled: false,
    profileConfigured: false,
    filePickerHandler: null,
  };

  const canvas = $('canvas');
  const stage = $('stage');
  const bootEl = $('boot');
  const bootBody = $('boot-body');
  const modalEl = $('modal');
  const modalPanel = $('modal-panel');
  const statusEl = $('status');
  const browserWarning = $('browser-performance-warning');
  const filePicker = $('file-picker');

  // -------------------------------------------------------------------
  // Status / layout
  // -------------------------------------------------------------------
  function setStatus(text) {
    statusEl.textContent = text || '';
  }

  function formatBytes(n) {
    if (!n || n < 0) return '0 B';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
    return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  }

  function resizeCanvas() {
    if (!canvas || !stage) return;
    const rect = stage.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
  }

  window.addEventListener('resize', resizeCanvas);
  function syncFullscreenChrome() {
    document.body.classList.toggle('is-fullscreen', !!(document.fullscreenElement || document.webkitFullscreenElement));
    setTimeout(resizeCanvas, 0);
  }
  document.addEventListener('fullscreenchange', syncFullscreenChrome);
  document.addEventListener('webkitfullscreenchange', syncFullscreenChrome);
  syncFullscreenChrome();
  if (window.ResizeObserver) {
    new ResizeObserver(resizeCanvas).observe(stage);
  }

  // -------------------------------------------------------------------
  // Modal system
  // -------------------------------------------------------------------
  function setInputBlocked(blocked) {
    if (globalThis.__lr2Host) {
      globalThis.__lr2Host.inputBlocked = !!blocked;
      if (blocked && globalThis.__lr2HostResetKeys) globalThis.__lr2HostResetKeys();
    }
  }

  function closeModal() {
    state.modalOpen = false;
    modalEl.classList.add('hidden');
    modalPanel.innerHTML = '';
    setInputBlocked(false);
    if (canvas) canvas.focus();
  }

  function openModal(title, renderFn, options) {
    const opts = options || {};
    state.modalOpen = true;
    modalEl.classList.remove('hidden');
    modalPanel.classList.toggle('wide', opts.wide !== false);
    modalPanel.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'row';
    head.style.justifyContent = 'space-between';
    const h = document.createElement('h2');
    h.textContent = title;
    h.style.margin = '0';
    const closeBtn = document.createElement('button');
    closeBtn.className = 'lr2btn';
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', closeModal);
    head.appendChild(h);
    head.appendChild(closeBtn);
    const content = document.createElement('div');
    modalPanel.appendChild(head);
    modalPanel.appendChild(content);
    setInputBlocked(true);
    if (renderFn) renderFn(content, { close: closeModal, setTitle: function (t) { h.textContent = t; } });
    return content;
  }

  function showFilePicker(accept, handler) {
    filePicker.value = '';
    filePicker.accept = accept || '';
    state.filePickerHandler = handler;
    filePicker.click();
  }
  filePicker.addEventListener('change', function () {
    const f = filePicker.files && filePicker.files[0];
    const handler = state.filePickerHandler;
    if (f && handler) handler(f);
  });

  // -------------------------------------------------------------------
  // Boot / LR2 asset installer UI
  // -------------------------------------------------------------------
  function renderBootInstaller(message, kind) {
    const freshProfile = !globalThis.LR2Storage.exists('LR2files/Config/config.xml') &&
      !globalThis.LR2Storage.exists('LR2files/Config/openlr2-config.xml');
    bootEl.classList.remove('hidden');
    bootBody.innerHTML = '';
    const intro = document.createElement('p');
    intro.textContent =
      'OpenLR2 needs the original Lunatic Rave 2 Beta 3 data files (skins, sounds, fonts and config templates). ' +
      'They are not included with OpenLR2. The original LR2_100201.zip archive from the Internet Archive is used; ' +
      'Windows executables in the archive are skipped and never run.';
    bootBody.appendChild(intro);

    const row = document.createElement('div');
    row.className = 'row';

    const dl = document.createElement('button');
    dl.className = 'lr2btn';
    dl.id = 'boot-download';
    dl.textContent = 'Download + install from archive.org (54 MB)';
    const backendOk = globalThis.LR2Storage.backendAvailable;
    let configuredProxy = false;
    try { configuredProxy = !!globalThis.LR2Storage.getCorsProxyTemplate(); } catch (e) {}
    dl.title = configuredProxy
      ? 'Download the preset LR2 archive through the saved public-file proxy.'
      : backendOk
      ? 'Download the preset LR2 archive using the optional local download backend.'
      : 'Download the preset LR2 archive directly in this browser, or through the saved public-file proxy.';
    row.appendChild(dl);
    const cancelDownload = document.createElement('button');
    cancelDownload.className = 'lr2btn';
    cancelDownload.textContent = 'Cancel download';
    cancelDownload.hidden = true;
    row.appendChild(cancelDownload);

    const imp = document.createElement('button');
    imp.className = 'lr2btn';
    imp.id = 'boot-import';
    imp.textContent = 'Import LR2_100201.zip manually...';
    row.appendChild(imp);
    const sourceLink = document.createElement('a');
    sourceLink.className = 'lr2btn';
    sourceLink.href = 'https://web.archive.org/web/20250124085742/http://www.dream-pro.info/~lavalse/LR2_100201.zip';
    sourceLink.target = '_blank';
    sourceLink.rel = 'noopener noreferrer';
    sourceLink.textContent = 'Download LR2 ZIP (opens new tab)';
    row.appendChild(sourceLink);
    bootBody.appendChild(row);

    const note = document.createElement('div');
    note.className = 'note';
    note.id = 'boot-download-reason';
    if (!backendOk || configuredProxy) {
      note.textContent =
        'This button uses the preset archive.org URL and downloads it in your browser. It uses the saved public-file proxy when enabled, otherwise direct access. ' +
        'Browsers may block the request unless the source or proxy allows CORS. You can also import an authorized local ZIP or individual LR2files; these local paths do not need a proxy.';
    } else {
      note.textContent = 'This fixed download uses the optional local download backend. Asset files are stored in this browser (IndexedDB).';
    }
    dl.setAttribute('aria-describedby', note.id);
    bootBody.appendChild(note);

    const remoteHead = document.createElement('p');
    remoteHead.textContent = 'Or download another authorized public ZIP from a URL you enter. This uses the same configured public-file proxy when enabled, otherwise direct browser access.';
    bootBody.appendChild(remoteHead);
    const remoteRow = document.createElement('div'); remoteRow.className = 'row';
    const remoteUrl = document.createElement('input'); remoteUrl.type = 'url'; remoteUrl.id = 'boot-zip-url';
    remoteUrl.placeholder = 'https://files.example/path/assets.zip';
    remoteUrl.setAttribute('aria-label', 'Authorized public LR2 ZIP URL');
    const remoteButton = document.createElement('button'); remoteButton.className = 'lr2btn';
    remoteButton.id = 'boot-download-url'; remoteButton.textContent = 'Download and install ZIP from URL';
    const cancelRemote = document.createElement('button'); cancelRemote.className = 'lr2btn';
    cancelRemote.textContent = 'Cancel'; cancelRemote.hidden = true;
    remoteRow.append(remoteUrl, remoteButton, cancelRemote); bootBody.appendChild(remoteRow);
    const remoteStatus = document.createElement('div'); remoteStatus.className = 'note';
    remoteStatus.textContent = 'Direct public HTTP(S) requests are used by default. Save an HTTPS proxy template in Settings to opt in. Maximum download size: 128 MiB. ZIP import is stored locally in this browser.';
    bootBody.appendChild(remoteStatus);
    let remoteAbort = null;
    cancelRemote.addEventListener('click', function () { if (remoteAbort) remoteAbort.abort(); });
    remoteButton.addEventListener('click', async function () {
      remoteButton.disabled = true;
      cancelRemote.hidden = false;
      remoteStatus.className = 'progress-label'; remoteStatus.textContent = 'Starting user-requested ZIP download...';
      remoteAbort = new AbortController();
      try {
        const file = await globalThis.LR2Storage.downloadPublicFile(remoteUrl.value, {
          signal: remoteAbort.signal,
          maxBytes: 128 * 1024 * 1024,
          onProgress: function (p) {
            remoteStatus.textContent = 'Downloading ' + formatBytes(p.received) +
              (p.total ? ' / ' + formatBytes(p.total) : '') + (p.viaProxy ? ' through configured proxy...' : ' directly...');
          },
        });
        if (!/\.zip$/i.test(file.filename)) throw new Error('The URL must point to a .zip file. Use Import files for other public files.');
        upd({ phase: 'verify', name: 'Validating ' + file.filename + ' ...' });
        const res = await globalThis.LR2Storage.installLr2AssetsFromZip(file.buffer, upd);
        setStatus('LR2 assets installed from user-selected URL (' + res.files + ' files)');
        remoteStatus.className = 'note'; remoteStatus.textContent = 'ZIP imported successfully. The native engine can now be started; no CORS proxy is needed for launch.';
        finish();
      } catch (e) {
        remoteStatus.className = 'error';
        remoteStatus.textContent = (e && e.code === 'CANCELLED' ? 'Download cancelled. ' : 'Download/import failed: ') +
          (e && e.message ? e.message : String(e));
      } finally {
        remoteAbort = null;
        cancelRemote.hidden = true;
        remoteButton.disabled = false;
      }
    });

    const progress = document.createElement('div');
    progress.className = 'progress hidden';
    progress.id = 'boot-progress';
    const bar = document.createElement('div');
    bar.className = 'bar';
    progress.appendChild(bar);
    bootBody.appendChild(progress);

    const plabel = document.createElement('div');
    plabel.className = 'progress-label hidden';
    plabel.id = 'boot-progress-label';
    bootBody.appendChild(plabel);

    const err = document.createElement('div');
    err.className = 'error';
    err.id = 'boot-error';
    if (message) err.textContent = message;
    bootBody.appendChild(err);

    const upd = function (p) {
      progress.classList.remove('hidden');
      plabel.classList.remove('hidden');
      if (p.phase === 'download') {
        if (p.total > 0) {
          const pct = Math.min(100, Math.round(p.done / p.total * 100));
          bar.style.width = pct + '%';
          plabel.textContent = 'Downloading LR2_100201.zip: ' + formatBytes(p.done) + ' / ' + formatBytes(p.total) + ' (' + pct + '%)';
        } else {
          bar.style.width = '0%';
          plabel.textContent = 'Downloading LR2_100201.zip: ' + formatBytes(p.done);
        }
      } else if (p.phase === 'verify') {
        bar.style.width = '50%';
        plabel.textContent = p.name || 'Validating archive...';
      } else if (p.phase === 'extract') {
        const pct = p.total > 0 ? Math.min(100, Math.round(p.done / p.total * 100)) : 0;
        bar.style.width = pct + '%';
        plabel.textContent = 'Extracting assets: ' + p.done + ' / ' + p.total + ' files (' + formatBytes(p.bytes) + ')';
      }
    };

    const finish = function () {
      state.assetsInstalled = true;
      renderBootStart();
      updateTopbar();
    };

    const runInstall = async function (fn) {
      dl.disabled = true;
      imp.disabled = true;
      err.textContent = '';
      try {
        await fn();
        if (freshProfile && !state.profileConfigured && globalThis.LR2LauncherSettings && globalThis.LR2LauncherSettings.applyFreshDefaults) {
          await globalThis.LR2LauncherSettings.applyFreshDefaults(state.Module, globalThis.LR2Storage);
          setStatus('Fresh profile defaults set: title sort, BGA Extend, BGA size Extend, Average hi-speed fix, speed 150.');
          state.profileConfigured = true;
        }
        finish();
      } catch (e) {
        console.error(e);
        dl.disabled = false;
        imp.disabled = false;
        err.textContent = 'Installation failed: ' + (e && e.message ? e.message : String(e));
        renderBootInstaller('', '');
        const newErr = $('boot-error');
        if (newErr) newErr.textContent = 'Installation failed: ' + (e && e.message ? e.message : String(e));
      }
    };

    let presetAbort = null;
    cancelDownload.addEventListener('click', function () { if (presetAbort) presetAbort.abort(); });
    dl.addEventListener('click', function () {
      runInstall(async function () {
        presetAbort = new AbortController();
        cancelDownload.hidden = false;
        const res = await globalThis.LR2Storage.downloadAndInstallLr2Assets(upd, { signal: presetAbort.signal });
        setStatus('LR2 assets installed (' + res.files + ' files)');
      }).finally(function () { presetAbort = null; cancelDownload.hidden = true; });
    });
    imp.addEventListener('click', function () {
      showFilePicker('.zip,application/zip', async function (file) {
        await runInstall(async function () {
          const buf = await file.arrayBuffer();
          upd({ phase: 'verify', name: 'Validating ' + file.name + ' ...' });
          const res = await globalThis.LR2Storage.installLr2AssetsFromZip(buf, upd);
          setStatus('LR2 assets installed from ' + file.name + ' (' + res.files + ' files)');
        });
      });
    });
  }

  function renderBootStart() {
    bootEl.classList.remove('hidden');
    const previousActions = bootBody.querySelector('.boot-actions');
    const stash = $('launcher-action-stash');
    if (previousActions && stash) {
      for (const id of ['btn-existing-folder', 'btn-tables', 'btn-files', 'btn-free-space']) {
        const button = previousActions.querySelector('#' + id);
        if (button) stash.appendChild(button);
      }
    }
    bootBody.innerHTML = '';
    const p = document.createElement('p');
    p.textContent = 'LR2 files are installed in this browser.';
    bootBody.appendChild(p);
    const note = document.createElement('div');
    note.className = 'note';
    note.textContent = 'Select the "TABLES" in-game, select a difficulty folder (1-3 is recommended for new players), then select a chart and press Enter. Default 1P keys: Shift for scratch, then Z S X D C F V. Use the arrow keys to adjust speed in game. Gamepads and arcade controllers also work.';
    bootBody.appendChild(note);
    const actions = document.createElement('div');
    actions.className = 'boot-actions';
    const start = document.createElement('button');
    start.className = 'lr2btn';
    start.id = 'boot-start';
    start.textContent = 'Launch game';
    actions.appendChild(start);
    for (const id of ['btn-existing-folder', 'btn-tables', 'btn-files', 'btn-free-space']) {
      const button = $(id);
      if (button) {
        button.classList.add('lr2btn');
        actions.appendChild(button);
      }
    }
    if (stash) stash.hidden = true;
    bootBody.appendChild(actions);
    start.addEventListener('click', function () {
      startEngine();
    });
  }

  function updateTopbar() {
    const btnInstall = $('btn-install');
    if (btnInstall) {
      btnInstall.classList.toggle('hidden', state.assetsInstalled || state.engineStarted);
    }
    for (const id of ['btn-bms', 'btn-tables', 'btn-ginger', 'btn-backup', 'btn-restore', 'btn-free-space', 'btn-files']) {
      const b = $(id);
      if (b) b.disabled = !state.assetsInstalled && !state.engineStarted;
    }
    const existing = $('btn-existing-folder');
    if (existing) existing.classList.toggle('hidden', typeof window.showDirectoryPicker !== 'function' || state.engineStarted);
    const settings = $('btn-settings');
    if (settings) settings.disabled = !state.Module;
  }

  // -------------------------------------------------------------------
  // Engine startup
  // -------------------------------------------------------------------
  async function createModule() {
    const Module = await globalThis.createOpenLR2({
      canvas: canvas,
      noInitialRun: true,
      locateFile: function (path) {
        // Keep the loader, WASM module and data package on one release URL.
        // Some older service-worker caches contain the same unversioned paths
        // from a previous release, which can pair incompatible JS/WASM builds.
        if (path.endsWith('.wasm')) return 'openlr2.wasm?v=0.9.5';
        if (path.endsWith('.data')) return 'openlr2.data?v=0.9.5';
        return path;
      },
      print: function (t) { if (t) console.log('[openlr2] ' + t); },
      printErr: function (t) { if (t) console.warn('[openlr2] ' + t); },
    });
    return Module;
  }

  async function boot() {
    resizeCanvas();
    if (globalThis.__lr2Input) globalThis.__lr2Input.setCanvas(canvas);
    updateTopbar();

    // Show loading state in the boot panel while assets are still unknown.
    const assetsMaybe = globalThis.LR2Storage.exists('LR2files/Theme/LR2/Select/select.csv');
    state.assetsInstalled = globalThis.LR2Storage.hasRequiredAssets();
    bootBody.innerHTML = '<p>Starting engine runtime...</p>';

    setStatus('Loading engine...');
    await globalThis.LR2Storage.detectBackend();

    try {
      state.Module = await createModule();
    } catch (e) {
      console.error(e);
      bootBody.innerHTML = '<p class="error">Failed to load the OpenLR2 WebAssembly module: ' +
        (e && e.message ? e.message : String(e)) + '</p>';
      return;
    }

    setStatus('Loading saved data...');
    await globalThis.LR2Storage.initPersistence(state.Module);
    globalThis.LR2Storage.startAutoPersist();

    state.assetsInstalled = globalThis.LR2Storage.hasRequiredAssets();
    updateTopbar();
    if (state.assetsInstalled) {
      renderBootStart();
      setStatus('Ready');
    } else {
      renderBootInstaller('', '');
      setStatus('LR2 assets not installed');
    }
  }

  async function startEngine() {
    if (state.booting || state.engineStarted) return;
    state.booting = true;
    // Must be called from a user gesture for the AudioContext.
    try { globalThis.__lr2Audio.init(); globalThis.__lr2Audio.resume(); } catch (e) {}
    bootEl.classList.add('hidden');
    setStatus('Starting OpenLR2...');
    await new Promise(r => setTimeout(r, 30));
    try {
      // Seed only the user's selected public table metadata and missing-chart
      // placeholders before the native engine opens song.db. Unselected table
      // data is never requested; chart packages still require explicit Play.
      if (globalThis.LR2Tables && globalThis.LR2Tables.ensureCatalogTables) {
        try {
          const tableCatalog = await globalThis.LR2Tables.ensureCatalogTables(function (p) {
            if (p.done < p.total) setStatus('Caching selected table metadata: ' + p.done + ' / ' + p.total);
            else setStatus('Preparing native table wheel…');
          });
          if (tableCatalog.failed && tableCatalog.failed.length) {
            setStatus('Selected table metadata partly unavailable; ' + tableCatalog.failed.length + ' source(s) failed.');
          }
        } catch (e) {
          console.warn('[tables] public catalog bootstrap unavailable', e);
          setStatus('Public table metadata unavailable; starting with the saved library…');
        }
      }
      state.engineStarted = true;
      updateTopbar();
      canvas.focus();
      const ret = state.Module.callMain([]);
      if (typeof ret === 'number' && ret !== 0) {
        throw new Error('Native startup failed (' + ret + '). Back up your files and check Config/config.xml and Database/Score. See the console for details.');
      }
      if (ret && typeof ret.then === 'function') {
        ret.then(function () {
          setStatus('OpenLR2 engine stopped');
        }).catch(function (e) {
          console.error('[openlr2] engine exited', e);
          setStatus('Engine error: ' + (e && e.message ? e.message : String(e)));
        });
      }
      setStatus('OpenLR2 running');
    } catch (e) {
      console.error('[openlr2] engine failed to start', e);
      state.engineStarted = false;
      state.booting = false;
      bootEl.classList.remove('hidden');
      bootBody.innerHTML = '';
      const p = document.createElement('p');
      p.className = 'error';
      p.textContent = 'OpenLR2 failed to start: ' + (e && e.message ? e.message : String(e));
      bootBody.appendChild(p);
      setStatus('Engine error');
    }
  }

  function safeRelativePath(value) {
    const clean = globalThis.LR2Storage.sanitizeArchivePath(String(value || ''));
    if (!clean || clean.startsWith('/') || clean.split('/').some(function (part) { return part === '..' || part === '.'; })) return '';
    return clean;
  }

  async function importExistingFolder() {
    if (typeof window.showDirectoryPicker !== 'function') return;
    let picked;
    try { picked = await window.showDirectoryPicker({ mode: 'read' }); }
    catch (e) { if (e && e.name === 'AbortError') return; throw e; }
    let lr2 = picked;
    if (String(picked.name || '').toLowerCase() !== 'lr2files') {
      const entries = [];
      for await (const entry of picked.values()) entries.push(entry);
      lr2 = entries.find(function (entry) { return entry.kind === 'directory' && entry.name.toLowerCase() === 'lr2files'; });
    }
    if (!lr2 || lr2.kind !== 'directory') throw new Error('Choose an OpenLR2 folder that contains LR2files.');
    const entries = [];
    async function walk(dir, prefix, depth) {
      if (depth > 32) throw new Error('Folder depth exceeds the safe import limit.');
      for await (const child of dir.values()) {
        const relative = prefix ? prefix + '/' + child.name : child.name;
        const clean = safeRelativePath(relative);
        if (!clean) continue;
        if (child.kind === 'directory') await walk(child, clean, depth + 1);
        else if (child.kind === 'file') {
          const file = await child.getFile();
          if (!/\.(?:exe|dll|sys)$/i.test(file.name)) entries.push({ relative: clean, file: file, size: file.size || 0 });
        }
        if (entries.length > 100000) throw new Error('This folder has too many files to import safely.');
      }
    }
    await walk(lr2, '', 0);
    const bytes = entries.reduce(function (sum, entry) { return sum + entry.size; }, 0);
    const existing = entries.filter(function (entry) { return globalThis.LR2Storage.exists('LR2files/' + entry.relative); }).length;
    if (!window.confirm('Import ' + entries.length + ' files (' + formatBytes(bytes) + ') from LR2files? ' +
        existing + ' existing files will be kept.')) return;
    let copied = 0, skipped = 0, copiedBytes = 0, lastYield = performance.now();
    setStatus('Importing existing OpenLR2 folder…');
    for (const entry of entries) {
      const destination = 'LR2files/' + entry.relative;
      if (globalThis.LR2Storage.exists(destination)) { skipped++; continue; }
      const data = new Uint8Array(await entry.file.arrayBuffer());
      globalThis.LR2Storage.writeFileAtomic(destination, data);
      copied++; copiedBytes += data.byteLength;
      if (performance.now() - lastYield > 35) {
        setStatus('Importing OpenLR2 folder: ' + copied + ' / ' + entries.length + ' (' + formatBytes(copiedBytes) + ')');
        await new Promise(function (resolve) { setTimeout(resolve, 0); });
        lastYield = performance.now();
      }
    }
    await globalThis.LR2Storage.persist();
    if (entries.some(function (entry) { return /^Config\/(?:config|openlr2-config)\.xml$/i.test(entry.relative); })) {
      state.profileConfigured = true;
    }
    state.assetsInstalled = globalThis.LR2Storage.hasRequiredAssets();
    updateTopbar();
    if (state.assetsInstalled) renderBootStart();
    setStatus('Imported ' + copied + ' files; kept ' + skipped + ' existing files.');
  }

  function storageInventory() {
    const storage = globalThis.LR2Storage;
    const candidates = [];
    function sizeOf(path) {
      const info = storage.statInfo(path);
      if (!info) return 0;
      if (!info.isDir) return info.size;
      return storage.listDir(path).reduce(function (total, name) { return total + sizeOf(path + '/' + name); }, 0);
    }
    function add(path, label, kind) {
      const info = storage.statInfo(path);
      if (info) candidates.push({ path: path, label: label, kind: kind, size: sizeOf(path) });
    }
    const bmsRoot = 'LR2files/BMS';
    function scanBms(path) {
      let hasDirectChart = false;
      const directories = [];
      for (const name of storage.listDir(path)) {
        const child = path + '/' + name;
        if (storage.isDir(child)) directories.push(child);
        else if (/\.(?:bms|bme|bml|pms|bmson)$/i.test(name)) hasDirectChart = true;
      }
      if (path !== bmsRoot && hasDirectChart && !(storage.isProtectedAssetPath && storage.isProtectedAssetPath(path))) {
        add(path, 'BMS song folder · ' + path.slice(bmsRoot.length + 1), 'song-folder');
      }
      for (const child of directories) scanBms(child);
    }
    scanBms(bmsRoot);
    for (const root of ['LR2files/Theme', 'LR2files/Sound']) {
      for (const name of storage.listDir(root)) {
        const path = root + '/' + name;
        if (storage.isProtectedAssetPath && storage.isProtectedAssetPath(path)) continue;
        if (storage.isDir(path)) add(path, (root.endsWith('/Theme') ? 'Skin folder · ' : 'Sound set folder · ') + name, 'skin-folder');
        else if (/\.(?:lr2skin|lr2ss)$/i.test(name)) add(path, 'Skin or sound set · ' + name, 'skin-file');
      }
    }
    return candidates.sort(function (a, b) { return a.path.localeCompare(b.path); });
  }

  function openStorageCleanupModal() {
    openModal('Free up space', function (el) {
      const candidates = storageInventory();
      const candidateSizes = new Map(candidates.map(function (item) { return [item.path, item.size]; }));
      if (!candidates.length) {
        el.innerHTML = '<p>No removable BMS song folders or imported skin and sound sets are stored in this browser profile.</p>';
        return;
      }
      el.innerHTML = '<p>Choose BMS song folders and imported skins or sound sets stored inside this browser profile. Score databases, replay files, configuration, individual chart files, and linked external folders are not included.</p>' +
        '<div class="row"><button class="lr2btn" id="space-all">Select all listed items</button><button class="lr2btn" id="space-none">Clear selection</button></div>' +
        '<div class="scrollbox" id="space-items"></div><p id="space-summary" aria-live="polite"></p><div class="error" id="space-error"></div>' +
        '<div class="row"><button class="lr2btn" id="space-delete" disabled>Delete selected items</button></div>';
      const list = el.querySelector('#space-items');
      const checkboxes = [];
      for (const item of candidates) {
        const row = document.createElement('label');
        row.className = 'storage-row';
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.value = item.path;
        box.dataset.bytes = String(item.size);
        row.appendChild(box);
        const text = document.createElement('span');
        text.textContent = item.label;
        row.appendChild(text);
        const size = document.createElement('span');
        size.className = 'storage-size';
        size.textContent = formatBytes(item.size);
        row.appendChild(size);
        list.appendChild(row);
        checkboxes.push(box);
      }
      const summary = el.querySelector('#space-summary');
      const deleteButton = el.querySelector('#space-delete');
      function selectedBytes(selected) {
        return selected.reduce(function (total, box, index) {
          const nested = selected.some(function (parent, parentIndex) {
            return parentIndex !== index && box.value.startsWith(parent.value.replace(/\/$/, '') + '/');
          });
          return total + (nested ? 0 : Number(box.dataset.bytes || 0));
        }, 0);
      }
      function update() {
        const selected = checkboxes.filter(function (box) { return box.checked; });
        const bytes = selectedBytes(selected);
        summary.textContent = selected.length + ' items selected · ' + formatBytes(bytes) + ' estimated space';
        deleteButton.disabled = selected.length === 0;
      }
      for (const box of checkboxes) box.addEventListener('change', update);
      el.querySelector('#space-all').addEventListener('click', function () { checkboxes.forEach(function (box) { box.checked = true; }); update(); });
      el.querySelector('#space-none').addEventListener('click', function () { checkboxes.forEach(function (box) { box.checked = false; }); update(); });
      deleteButton.addEventListener('click', async function () {
        const selected = checkboxes.filter(function (box) { return box.checked; }).map(function (box) { return box.value; });
        if (!selected.length) return;
      const paths = selected.filter(function (path) {
          return /^(?:LR2files\/BMS|LR2files\/Theme|LR2files\/Sound)\//i.test(path) &&
            !(globalThis.LR2Storage.isProtectedAssetPath && globalThis.LR2Storage.isProtectedAssetPath(path));
        }).filter(function (path, index, all) {
          return !all.some(function (parent, parentIndex) { return parentIndex !== index && path.startsWith(parent.replace(/\/$/, '') + '/'); });
        });
        if (!paths.length) return;
        const bytes = paths.reduce(function (total, path) { return total + (candidateSizes.get(path) || 0); }, 0);
        if (!window.confirm('Delete ' + paths.length + ' selected stored paths (' + formatBytes(bytes) + ' estimated)? This cannot be undone.')) return;
        deleteButton.disabled = true;
        try {
          for (const path of paths) {
            if (globalThis.LR2Storage.removeRecursive(path) === false) throw new Error('A protected or unavailable folder was not removed: ' + path);
          }
          await globalThis.LR2Storage.persist();
          if (globalThis.LR2Tables) globalThis.LR2Tables.invalidateScanCache();
          setStatus('Removed ' + paths.length + ' stored folders (' + formatBytes(bytes) + ' freed).');
          openStorageCleanupModal();
        } catch (e) {
          el.querySelector('#space-error').textContent = 'Delete failed: ' + (e && e.message ? e.message : String(e));
          deleteButton.disabled = false;
        }
      });
      update();
    });
  }

  // -------------------------------------------------------------------
  // Top bar actions
  // -------------------------------------------------------------------
  function wireTopbar() {
    $('btn-existing-folder').addEventListener('click', function () {
      importExistingFolder().catch(function (e) {
        openModal('Import existing OpenLR2 folder', function (el) {
          el.innerHTML = '<p class="error">' + escapeHtml(e && e.message ? e.message : String(e)) + '</p>';
        });
      });
    });
    $('btn-free-space').addEventListener('click', openStorageCleanupModal);
    const btnInstall = $('btn-install');
    if (btnInstall) btnInstall.addEventListener('click', function () {
      bootEl.classList.remove('hidden');
      if (globalThis.LR2Storage.hasRequiredAssets()) renderBootStart();
      else renderBootInstaller('', '');
    });

    $('btn-bms').addEventListener('click', openImportBmsModal);
    $('btn-settings').addEventListener('click', function () {
      if (globalThis.LR2LauncherSettings) globalThis.LR2LauncherSettings.open({ app: globalThis.LR2App });
    });
    $('btn-files').addEventListener('click', function () { openImportFilesModal('LR2files/Theme'); });
    $('btn-tables').addEventListener('click', function () {
      if (globalThis.LR2Tables && globalThis.LR2Tables.open) {
        globalThis.LR2Tables.open({ app: globalThis.LR2App });
      } else {
        openModal('Difficulty tables', function (el) {
          el.innerHTML = '<p class="error">Difficulty table module is not loaded.</p>';
        });
      }
    });
    $('btn-ginger').addEventListener('click', function () {
      if (globalThis.LR2GingerRush && globalThis.LR2GingerRush.open) {
        globalThis.LR2GingerRush.open({ app: globalThis.LR2App });
      } else {
        openModal('GingerRush downloads', function (el) {
          el.innerHTML = '<p class="error">GingerRush module is not loaded.</p>';
        });
      }
    });
    $('btn-backup').addEventListener('click', function () {
      try {
        const blob = globalThis.LR2Storage.backupUserData();
        const d = new Date();
        const pad = function (n) { return String(n).padStart(2, '0'); };
        const name = 'openlr2-backup-' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' +
          pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) + '.zip';
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = name;
        document.body.appendChild(a);
        a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
        setStatus('Backup created: ' + name + ' (' + formatBytes(blob.size) + ')');
      } catch (e) {
        setStatus('Backup failed: ' + (e && e.message ? e.message : e));
      }
    });
    $('btn-restore').addEventListener('click', function () {
      showFilePicker('.zip,application/zip', async function (file) {
        try {
          setStatus('Restoring ' + file.name + '...');
          const buf = await file.arrayBuffer();
          const res = await globalThis.LR2Storage.restoreUserData(buf);
          const restored = Number.isFinite(res.restored) ? res.restored : res.files;
          setStatus('Imported ' + restored + ' files; kept ' + res.skipped + ' existing files. Reload to apply.');
          openModal('Restore complete', function (el) {
            el.innerHTML = '<p>Imported ' + restored + ' files from ' + escapeHtml(file.name) +
              ' and kept ' + res.skipped + ' files already in this profile.</p><p>Reload the page to load imported configuration and scores.</p>';
            const row = document.createElement('div');
            row.className = 'row';
            const b = document.createElement('button');
            b.className = 'lr2btn';
            b.textContent = 'Reload now';
            b.addEventListener('click', function () { location.reload(); });
            row.appendChild(b);
            el.appendChild(row);
          });
        } catch (e) {
          setStatus('Restore failed: ' + (e && e.message ? e.message : e));
        }
      });
    });
    $('btn-fullscreen').addEventListener('click', function () {
      const active = document.fullscreenElement || document.webkitFullscreenElement;
      if (active) {
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        if (exit) {
          try { Promise.resolve(exit.call(document)).catch(function () {}); } catch (e) {}
        }
      } else {
        const enter = document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen;
        if (enter) {
          try { Promise.resolve(enter.call(document.documentElement)).catch(function () {}); } catch (e) {}
        }
      }
    });
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function openImportBmsModal() {
    openModal('Import BMS songs', function (el) {
      el.innerHTML =
        '<p>Import a BMS package (.zip or .7z) or a local folder into the LR2 song library ' +
        '(<code>LR2files/BMS/</code>). Existing files with the same names are replaced. ' +
        'Archives are extracted in the browser and saved to persistent storage.</p>' +
        '<div class="row">' +
        '  <button class="lr2btn" id="bms-file">Import archive (.zip / .7z)...</button>' +
        '  <button class="lr2btn" id="bms-folder">Import folder...</button>' +
        '</div>' +
        '<div class="progress hidden" id="bms-progress"><div class="bar"></div></div>' +
        '<div class="progress-label" id="bms-label"></div>' +
        '<div class="error" id="bms-error"></div>' +
        '<div class="note">After importing, use LR2\'s song list reload in Song Select (or reopen this page) to see new songs. ' +
        'Installed charts are matched by MD5/SHA-256 for difficulty tables.</div>';

      const progress = el.querySelector('#bms-progress');
      const bar = el.querySelector('#bms-progress .bar');
      const label = el.querySelector('#bms-label');
      const err = el.querySelector('#bms-error');
      const upd = function (p) {
        progress.classList.remove('hidden');
        if (p.phase === 'extract' && p.total > 0) {
          const pct = Math.round(p.done / p.total * 100);
          bar.style.width = pct + '%';
          label.textContent = 'Extracting ' + p.done + ' / ' + p.total + ' (' + formatBytes(p.bytes) + ')';
        } else if (p.phase === 'install') {
          label.textContent = 'Installing ' + p.done + ' files...';
        } else if (p.name) {
          label.textContent = p.name;
        }
      };

      el.querySelector('#bms-file').addEventListener('click', function () {
        showFilePicker('.zip,.7z,.rar', async function (file) {
          err.textContent = '';
          try {
            const buf = await file.arrayBuffer();
            const res = await globalThis.LR2Storage.importBmsArchive(buf, file.name, upd);
            bar.style.width = '100%';
            label.textContent = 'Installed ' + res.moved + ' files into ' + res.destDir;
            setStatus('Imported BMS package: ' + res.destDir);
            if (globalThis.LR2Tables) globalThis.LR2Tables.invalidateScanCache();
          } catch (e) {
            console.error(e);
            err.textContent = 'Import failed: ' + (e && e.message ? e.message : String(e));
          }
        });
      });

      el.querySelector('#bms-folder').addEventListener('click', function () {
        const input = document.createElement('input');
        input.type = 'file';
        input.webkitdirectory = true;
        input.multiple = true;
        input.style.display = 'none';
        input.addEventListener('change', async function () {
          const files = Array.from(input.files || []);
          if (!files.length) return;
          err.textContent = '';
          try {
            const firstPath = files[0].webkitRelativePath || files[0].name;
            const rootName = globalThis.LR2Storage.sanitizeFolderName(firstPath.split('/')[0] || 'folder');
            const destDir = 'LR2files/BMS/' + rootName;
            progress.classList.remove('hidden');
            let i = 0;
            let bytes = 0;
            let lastYield = performance.now();
            for (const f of files) {
              if (/\.(exe|dll)$/i.test(f.name)) { i++; continue; }
              const rel = f.webkitRelativePath || f.name;
              const clean = globalThis.LR2Storage.sanitizeArchivePath(rel);
              if (!clean) { i++; continue; }
              const data = new Uint8Array(await f.arrayBuffer());
              globalThis.LR2Storage.writeFileAtomic(destDir + '/' + clean, data);
              bytes += data.length;
              i++;
              if (performance.now() - lastYield > 40) {
                lastYield = performance.now();
                const pct = Math.round(i / files.length * 100);
                bar.style.width = pct + '%';
                label.textContent = 'Importing ' + i + ' / ' + files.length + ' (' + formatBytes(bytes) + ')';
                await new Promise(r => setTimeout(r, 0));
              }
            }
            await globalThis.LR2Storage.persist();
            bar.style.width = '100%';
            label.textContent = 'Installed folder into ' + destDir + ' (' + files.length + ' files)';
            setStatus('Imported folder: ' + destDir);
            if (globalThis.LR2Tables) globalThis.LR2Tables.invalidateScanCache();
          } catch (e) {
            console.error(e);
            err.textContent = 'Folder import failed: ' + (e && e.message ? e.message : String(e));
          }
        });
        document.body.appendChild(input);
        input.click();
        setTimeout(function () { input.remove(); }, 30000);
      });
    });
  }

  function openImportFilesModal(defaultDestination) {
    openModal('Import files into LR2files', function (el) {
      el.innerHTML =
        '<p>Import a folder or archive into the persistent LR2 file tree. Native .lr2skin and .lr2ss files are scanned under <code>LR2files/Theme</code> and <code>LR2files/Sound</code>. Import key configuration into <code>LR2files/Config</code>. Existing files with the same names are replaced.</p>' +
        '<div class="row"><label>Destination folder</label><input type="text" id="files-dest"></div>' +
        '<div class="row">' +
        '  <button class="lr2btn" id="files-archive">Import archive (.zip / .7z)...</button>' +
        '  <button class="lr2btn" id="files-folder">Import folder...</button>' +
        '</div>' +
        '<div class="row"><input type="url" id="files-download-url" placeholder="https://files.example/path/package.zip" aria-label="Public file URL">' +
        '<button class="lr2btn" id="files-download-start">Download public file to destination</button>' +
        '<button class="lr2btn" id="files-download-cancel" hidden>Cancel</button></div>' +
        '<div class="note">Enter a public HTTP(S) URL and start the request yourself. Direct access is the default; the saved HTTPS proxy template is used only when enabled in Settings. Maximum size: 256 MiB. Archives are extracted into the destination; other files are saved there.</div>' +
        '<div class="progress hidden" id="files-progress"><div class="bar"></div></div>' +
        '<div class="progress-label" id="files-label"></div>' +
        '<div class="error" id="files-error"></div>' +
        '<div class="note">After importing skins, reload the game or reopen Song Select to see them. Back up your data first if needed.</div>';

      const progress = el.querySelector('#files-progress');
      const bar = el.querySelector('#files-progress .bar');
      const label = el.querySelector('#files-label');
      const err = el.querySelector('#files-error');
      const destInput = el.querySelector('#files-dest');
      const downloadUrl = el.querySelector('#files-download-url');
      const downloadStart = el.querySelector('#files-download-start');
      const downloadCancel = el.querySelector('#files-download-cancel');
      destInput.value = defaultDestination || 'LR2files/Theme';
      const normalizeDest = function (v) {
        const s = String(v || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        if (!s) return null;
        const parts = s.split('/');
        if (parts.some(function (p) { return p === '' || p === '.' || p === '..'; })) return null;
        return s;
      };
      const upd = function (p) {
        progress.classList.remove('hidden');
        if (p && p.phase === 'extract' && p.total > 0) {
          const pct = Math.round(p.done / p.total * 100);
          bar.style.width = pct + '%';
          label.textContent = 'Extracting ' + p.done + ' / ' + p.total + ' (' + formatBytes(p.bytes) + ')';
        } else if (p && p.phase === 'install') {
          label.textContent = 'Installing ' + p.done + ' files...';
        } else if (p && p.name) {
          label.textContent = p.name;
        }
      };

      let downloadController = null;
      downloadCancel.addEventListener('click', function () { if (downloadController) downloadController.abort(); });
      downloadStart.addEventListener('click', async function () {
        const dest = normalizeDest(destInput.value);
        if (!dest) { err.textContent = 'Invalid destination folder.'; return; }
        err.textContent = '';
        downloadStart.disabled = true;
        downloadCancel.hidden = false;
        downloadController = new AbortController();
        try {
          const downloaded = await globalThis.LR2Storage.downloadPublicFile(downloadUrl.value, {
            signal: downloadController.signal,
            maxBytes: 256 * 1024 * 1024,
            onProgress: function (p) {
              progress.classList.remove('hidden');
              label.textContent = 'Downloading ' + formatBytes(p.received) +
                (p.total ? ' / ' + formatBytes(p.total) : '') + (p.viaProxy ? ' through configured proxy...' : ' directly...');
            },
          });
          const archive = /\.(?:zip|7z|rar)$/i.test(downloaded.filename);
          if (archive) {
            label.textContent = 'Downloaded ' + downloaded.filename + '; extracting...';
            const res = await globalThis.LR2Storage.extractArchive(downloaded.buffer, downloaded.filename, { destDir: dest, onProgress: upd });
            await globalThis.LR2Storage.persist();
            if (/^LR2files\/Config(?:\/|$)/i.test(dest)) state.profileConfigured = true;
            label.textContent = 'Downloaded and installed ' + res.files + ' files into ' + dest;
          } else {
            globalThis.LR2Storage.writeFileAtomic(dest + '/' + downloaded.filename, new Uint8Array(downloaded.buffer));
            await globalThis.LR2Storage.persist();
            if (/^LR2files\/Config(?:\/|$)/i.test(dest)) state.profileConfigured = true;
            label.textContent = 'Downloaded ' + downloaded.filename + ' into ' + dest + ' (' + formatBytes(downloaded.bytes) + ')';
          }
          setStatus('Downloaded public file into ' + dest);
        } catch (e) {
          err.textContent = (e && e.code === 'CANCELLED' ? 'Download cancelled. ' : 'Download/import failed: ') +
            (e && e.message ? e.message : String(e));
        } finally {
          downloadController = null;
          downloadCancel.hidden = true;
          downloadStart.disabled = false;
        }
      });

      el.querySelector('#files-archive').addEventListener('click', function () {
        showFilePicker('.zip,.7z,.rar', async function (file) {
          const dest = normalizeDest(destInput.value);
          if (!dest) { err.textContent = 'Invalid destination folder.'; return; }
          err.textContent = '';
          try {
            const buf = await file.arrayBuffer();
            const res = await globalThis.LR2Storage.extractArchive(buf, file.name, { destDir: dest, onProgress: upd });
            await globalThis.LR2Storage.persist();
            if (/^LR2files\/Config(?:\/|$)/i.test(dest)) state.profileConfigured = true;
            bar.style.width = '100%';
            label.textContent = 'Installed ' + res.files + ' files into ' + dest;
            setStatus('Imported files: ' + dest);
          } catch (e) {
            console.error(e);
            err.textContent = 'Import failed: ' + (e && e.message ? e.message : String(e));
          }
        });
      });

      el.querySelector('#files-folder').addEventListener('click', function () {
        const input = document.createElement('input');
        input.type = 'file';
        input.webkitdirectory = true;
        input.multiple = true;
        input.style.display = 'none';
        input.addEventListener('change', async function () {
          const files = Array.from(input.files || []);
          if (!files.length) return;
          const dest = normalizeDest(destInput.value);
          if (!dest) { err.textContent = 'Invalid destination folder.'; return; }
          err.textContent = '';
          try {
            progress.classList.remove('hidden');
            let i = 0;
            let bytes = 0;
            let lastYield = performance.now();
            for (const f of files) {
              if (/\.(exe|dll)$/i.test(f.name)) { i++; continue; }
              const rel = f.webkitRelativePath || f.name;
              const clean = globalThis.LR2Storage.sanitizeArchivePath(rel);
              if (!clean) { i++; continue; }
              const data = new Uint8Array(await f.arrayBuffer());
              globalThis.LR2Storage.writeFileAtomic(dest + '/' + clean, data);
              bytes += data.length;
              i++;
              if (performance.now() - lastYield > 40) {
                lastYield = performance.now();
                const pct = Math.round(i / files.length * 100);
                bar.style.width = pct + '%';
                label.textContent = 'Importing ' + i + ' / ' + files.length + ' (' + formatBytes(bytes) + ')';
                await new Promise(r => setTimeout(r, 0));
              }
            }
            await globalThis.LR2Storage.persist();
            if (/^LR2files\/Config(?:\/|$)/i.test(dest)) state.profileConfigured = true;
            bar.style.width = '100%';
            label.textContent = 'Installed folder into ' + dest + ' (' + files.length + ' files)';
            setStatus('Imported files: ' + dest);
          } catch (e) {
            console.error(e);
            err.textContent = 'Folder import failed: ' + (e && e.message ? e.message : String(e));
          }
        });
        document.body.appendChild(input);
        input.click();
        setTimeout(function () { input.remove(); }, 30000);
      });
    });
  }

  // Global keyboard: Escape closes modal.
  window.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && state.modalOpen) {
      ev.preventDefault();
      closeModal();
    }
  });

  globalThis.LR2App = {
    openModal,
    closeModal,
    setInputBlocked,
    setStatus,
    formatBytes,
    escapeHtml,
    showFilePicker,
    importFiles: openImportFilesModal,
    importExistingFolder,
    openStorageCleanupModal,
    storageInventory,
    markProfileConfigured() { state.profileConfigured = true; },
    get module() { return state.Module; },
    get engineStarted() { return state.engineStarted; },
    get assetsInstalled() { return state.assetsInstalled; },
  };

  window.addEventListener('DOMContentLoaded', function () {
    if (browserWarning && globalThis.LR2LauncherSettings &&
        globalThis.LR2LauncherSettings.isGeckoEngine(navigator.userAgent, navigator.platform)) {
      browserWarning.textContent = 'This browser uses the Gecko engine (Firefox-family). Some OpenLR2 Web graphics and audio work may run more slowly here. If performance is poor, try a Chromium or Safari browser.';
      browserWarning.classList.remove('hidden');
    }
    wireTopbar();
    boot().catch(function (e) {
      console.error(e);
      bootBody.innerHTML = '<p class="error">Startup error: ' + (e && e.message ? e.message : String(e)) + '</p>';
    });
  });

  // PWA/offline app-shell cache (assets and songs stay in IndexedDB).
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js', { scope: './' }).catch(function () {});
    });
  }
})();
