// Native-backed launcher settings. Values are written to the same LR2 config
// files that Main.cpp reads before entering the original game scenes.
(function () {
  'use strict';

  const fields = {
    main: [
      { section: 'play', tag: 'hs', label: 'Hi speed', type: 'number', def: 150, min: 10, max: 990, step: 1 },
      { section: 'play', tag: 'bga', label: 'BGA display', type: 'select', def: 3, options: [[0, 'Off'], [1, 'On'], [2, 'Auto'], [3, 'Extend']] },
      { section: 'play', tag: 'bgasize', label: 'BGA size', type: 'select', def: 0, options: [[0, 'Normal'], [1, 'Extend']] },
      { section: 'play', tag: 'hsmin', label: 'Minimum hi speed', type: 'number', def: 10, min: 10, max: 990, step: 1 },
      { section: 'play', tag: 'hsmax', label: 'Maximum hi speed', type: 'number', def: 900, min: 10, max: 990, step: 1 },
      { section: 'play', tag: 'hsmargin', label: 'Hi speed adjustment step', type: 'number', def: 10, min: 1, max: 100, step: 1 },
      { section: 'play', tag: 'gauge', label: 'Gauge', type: 'select', def: 0, options: [[0, 'Groove'], [1, 'Hard'], [2, 'Death'], [3, 'Easy'], [4, 'P-Attack'], [5, 'G-Attack']] },
      { section: 'play', tag: 'random', label: 'Random', type: 'select', def: 0, options: [[0, 'Off'], [1, 'Mirror'], [2, 'Random'], [3, 'S-Random'], [4, 'Scatter'], [5, 'Converge']] },
      { section: 'select', tag: 'sort', label: 'Song sort', type: 'select', def: 0, options: [[0, 'Off'], [1, 'Title'], [2, 'Level'], [3, 'Folder'], [4, 'Clear'], [5, 'Rank']] },
      { section: 'select', tag: 'key', label: 'Key filter', type: 'select', def: 1, options: [[0, 'All'], [1, 'Single'], [2, '7 keys'], [3, '5 keys'], [4, 'Double'], [5, '14 keys'], [6, '10 keys'], [7, '9 keys']] },
      { section: 'select', tag: 'difficulty', label: 'Difficulty filter', type: 'select', def: 0, options: [[0, 'All'], [1, 'Easy'], [2, 'Standard'], [3, 'Hard'], [4, 'Expert'], [5, 'Ultimate']] },
      { section: 'select', tag: 'preview', label: 'Song preview', type: 'select', def: 0, options: [[0, 'Off'], [1, 'On']] },
      { section: 'select', tag: 'control', label: 'Force 9-key controls', type: 'select', def: 0, options: [[0, 'Off'], [1, 'On']] },
      { section: 'select', tag: 'buttonselect', label: 'Button song selection', type: 'select', def: 0, options: [[0, 'Off'], [1, 'On']] },
      { section: 'select', tag: 'ignorekeyall', label: 'Ignore all-key charts', type: 'select', def: 0, options: [[0, 'Off'], [1, 'On']] },
      { section: 'select', tag: 'ignorekeysingle', label: 'Ignore single-key charts', type: 'select', def: 0, options: [[0, 'Off'], [1, 'On']] },
      { section: 'select', tag: 'ignorekeydouble', label: 'Ignore double-key charts', type: 'select', def: 0, options: [[0, 'Off'], [1, 'On']] },
      { section: 'select', tag: 'ignoredp', label: 'Ignore DP charts', type: 'select', def: 0, options: [[0, 'Off'], [1, 'On']] },
      { section: 'select', tag: 'ignorepms', label: 'Ignore PMS charts', type: 'select', def: 0, options: [[0, 'Off'], [1, 'On']] },
      { section: 'select', tag: 'ignoredifficultyall', label: 'Ignore charts with all difficulties', type: 'select', def: 0, options: [[0, 'Off'], [1, 'On']] },
      { section: 'select', tag: 'ignore5key', label: 'Ignore 5-key charts', type: 'select', def: 0, options: [[0, 'Off'], [1, 'On']] },
      { section: 'select', tag: 'disablesubtitle', label: 'Hide chart subtitles', type: 'select', def: 0, options: [[0, 'Off'], [1, 'On']] },
      { section: 'select', tag: 'speedfirst', label: 'First folder repeat delay', type: 'number', def: 300, min: 1, max: 5000, step: 1 },
      { section: 'select', tag: 'speednext', label: 'Next folder repeat delay', type: 'number', def: 70, min: 1, max: 5000, step: 1 },
      { section: 'play', tag: 'scoregraph', label: 'Score graph', type: 'select', def: 0, options: [[0, 'Off'], [1, 'On']] },
      { section: 'play', tag: 'autokey', label: 'Auto key', type: 'select', def: 0, options: [[0, 'Off'], [1, 'On']] },
      { section: 'sound', tag: 'volumemaster', label: 'Master volume', type: 'number', def: 100, min: 0, max: 100, step: 1 },
      { section: 'sound', tag: 'volumebgm', label: 'BGM volume', type: 'number', def: 100, min: 0, max: 100, step: 1 },
      { section: 'sound', tag: 'volumekey', label: 'Keysound volume', type: 'number', def: 100, min: 0, max: 100, step: 1 },
      { section: 'play', tag: 'disablecurspeedchange', label: 'Disable in-game speed changes', type: 'select', def: 0, options: [[0, 'Off'], [1, 'On']] },
      { section: 'skin', tag: 'disableimagefont', label: 'Disable skin image fonts', type: 'select', def: 0, options: [[0, 'Off'], [1, 'On']] },
      { section: 'skin', tag: 'fontname', label: 'Font name', type: 'text', def: 'Ariel' },
    ],
    openlr2: [
      { section: 'system', tag: 'resolution', label: 'Fallback skin resolution', type: 'select', def: 0, options: [[0, 'SD · 640×480'], [1, 'HD · 1280×720'], [2, 'Full HD · 1920×1080']] },
      { section: 'play', tag: 'hstype', label: 'Hi speed fix', type: 'select', def: 3, options: [[0, 'Off'], [1, 'Max BPM'], [2, 'Min BPM'], [3, 'Average BPM'], [4, 'Constant'], [5, 'Main BPM']] },
      { section: 'play', tag: 'gaugeautoshift', label: 'Gauge Auto Shift', type: 'select', def: 0, options: [[0, 'Off'], [1, 'On']] },
      { section: 'play', tag: 'lift', label: 'Lift amount', type: 'number', def: 0, min: 0, max: 100, step: 1 },
      { section: 'play', tag: 'lifttype', label: 'Lift', type: 'select', def: 0, options: [[0, 'Off'], [1, 'On']] },
      { section: 'play', tag: 'newrandomrestart', label: 'Shuffle on result restart', type: 'select', def: 0, options: [[0, 'Off'], [1, 'On']] },
      { section: 'network', tag: 'display_ir', label: 'Local custom IR folder', type: 'text', def: '' },
    ],
  };

  const skinTags = [
    ['play_7', 'Play · 7 key'], ['play_5', 'Play · 5 key'], ['play_14', 'Play · 14 key'],
    ['play_10', 'Play · 10 key'], ['play_9', 'Play · 9 key'], ['select', 'Song select'],
    ['decide', 'Decide'], ['result', 'Result'], ['keyconfig', 'Key config scene'],
    ['skinselect', 'Skin select'], ['soundset', 'Sound set'], ['theme', 'Theme'],
    ['play_7_b', 'Play · 7 key battle'], ['play_5_b', 'Play · 5 key battle'],
    ['play_9_b', 'Play · 9 key battle'],
  ];

  function isGeckoEngine(userAgent, platform) {
    const ua = String(userAgent || '');
    const p = String(platform || '');
    if (/(?:FxiOS|CriOS|EdgiOS|OPiOS)\//i.test(ua) || /iPhone|iPad|iPod/i.test(ua) || /iPhone|iPad|iPod/i.test(p)) return false;
    if (/(?:Chrome|Chromium|CriOS|Edg|OPR|Safari)\//i.test(ua)) return false;
    return /\bGecko\/\d/i.test(ua) && (/\brv:\d/i.test(ua) || /(?:Firefox|Waterfox|PaleMoon|SeaMonkey|Basilisk)\//i.test(ua));
  }

  function findSkinFiles(storage) {
    const found = [];
    const roots = ['LR2files/Theme', 'LR2files/Sound'];
    function visit(dir, depth) {
      if (depth > 16 || found.length >= 5000) return;
      let names;
      try { names = storage.listDir(dir); } catch (_) { return; }
      for (const name of names) {
        if (name === '.' || name === '..' || name.charAt(0) === '.') continue;
        const path = dir + '/' + name;
        if (storage.isDir(path)) visit(path, depth + 1);
        else if (/\.(?:lr2skin|lr2ss)$/i.test(name)) found.push(path);
        if (found.length >= 5000) return;
      }
    }
    for (const root of roots) visit(root, 0);
    return found.sort((a, b) => a.localeCompare(b));
  }

  function xmlEscape(value) {
    return String(value == null ? '' : value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function sectionPattern(section) {
    return new RegExp('(<' + section + '(?:\\s[^>]*)?>)([\\s\\S]*?)(</' + section + '\\s*>)', 'i');
  }
  function readTag(xml, section, tag, fallback) {
    const sec = String(xml || '').match(sectionPattern(section));
    if (!sec) return fallback;
    const re = new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '\\s*>', 'i');
    const m = sec[2].match(re);
    return m ? m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim() : fallback;
  }
  function writeTag(xml, section, tag, value) {
    const secRe = sectionPattern(section);
    const sec = String(xml || '').match(secRe);
    const tagRe = new RegExp('<' + tag + '(?:\\s[^>]*)?>[\\s\\S]*?</' + tag + '\\s*>', 'i');
    const node = '<' + tag + '>' + xmlEscape(value) + '</' + tag + '>';
    if (sec) {
      const body = tagRe.test(sec[2]) ? sec[2].replace(tagRe, node) : sec[2] + '\n\t\t' + node + '\n';
      return String(xml).replace(secRe, sec[1] + body + sec[3]);
    }
    return String(xml || '').replace(/<\/config\s*>/i, '\t<' + section + '>\n\t\t' + node + '\n\t</' + section + '>\n</config>');
  }
  function readPaths(xml, useDefaults) {
    if (useDefaults == null) useDefaults = true;
    const sec = String(xml || '').match(sectionPattern('jukebox'));
    if (!sec) return useDefaults ? ['LR2files/BMS/', 'LR2files/CustomFolder/TABLES/'] : [];
    const out = [];
    const re = /<path(?:\s[^>]*)?>([\s\S]*?)<\/path\s*>/gi;
    let m;
    while ((m = re.exec(sec[2]))) out.push(m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim());
    return out.length ? out : (useDefaults ? ['LR2files/BMS/'] : []);
  }
  function writePaths(xml, paths) {
    const nodes = paths.map(p => '\t\t<path>' + xmlEscape(p) + '</path>').join('\n');
    const re = sectionPattern('jukebox');
    const sec = String(xml || '').match(re);
    if (sec) return String(xml).replace(re, sec[1] + '\n' + nodes + '\n\t' + sec[3]);
    return String(xml || '').replace(/<\/config\s*>/i, '\t<jukebox>\n' + nodes + '\n\t</jukebox>\n</config>');
  }
  function clampField(field, raw) {
    if (field.type === 'text') return String(raw == null ? '' : raw).slice(0, 255);
    if (field.type === 'select') {
      const n = Number(raw);
      return String(field.options.some(o => o[0] === n) ? n : field.def);
    }
    const n = Number(raw);
    if (!Number.isFinite(n)) return String(field.def);
    return String(Math.max(field.min, Math.min(field.max, Math.round(n))));
  }
  function applyValues(configXml, openXml, values, options) {
    let main = String(configXml || '<config>\n</config>\n');
    let open = String(openXml || '<config>\n</config>\n');
    if ((!options || options.ensurePlayerId !== false) && !readTag(main, 'player', 'id', '')) main = writeTag(main, 'player', 'id', 'player');
    const minimum = Number(clampField(fields.main.find(f => f.tag === 'hsmin'), values['play.hsmin']));
    const maximum = Number(clampField(fields.main.find(f => f.tag === 'hsmax'), values['play.hsmax']));
    if (minimum > maximum) throw new Error('Minimum hi speed must not exceed maximum hi speed.');
    for (const f of fields.main) {
      const key = f.section + '.' + f.tag;
      let value = clampField(f, values[key]);
      if (f.tag === 'hs') value = String(Math.max(minimum, Math.min(maximum, Number(value))));
      main = writeTag(main, f.section, f.tag, value);
    }
    for (const f of fields.openlr2) open = writeTag(open, f.section, f.tag, clampField(f, values[f.section + '.' + f.tag]));
    const paths = String(values.jukeboxPaths || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (paths.length > 1000 || paths.some(p => /[\0\r\n]/.test(p) || /(^|[\\/])\.\.([\\/]|$)/.test(p))) throw new Error('Song roots must be valid LR2 paths (up to 1000 entries).');
    main = writePaths(main, paths);
    for (const [tag] of skinTags) main = writeTag(main, 'skin', tag, values['skin.' + tag] || '');
    open = writeTag(open, 'skin', 'courseresult', values['skin.courseresult'] || '');
    return { config: main, openlr2: open };
  }
  function readValues(configXml, openXml) {
    const values = { jukeboxPaths: readPaths(configXml).join('\n') };
    for (const f of fields.main) values[f.section + '.' + f.tag] = readTag(configXml, f.section, f.tag, String(f.def));
    for (const f of fields.openlr2) values[f.section + '.' + f.tag] = readTag(openXml, f.section, f.tag, String(f.def));
    for (const [tag] of skinTags) values['skin.' + tag] = readTag(configXml, 'skin', tag, '');
    values['skin.courseresult'] = readTag(openXml, 'skin', 'courseresult', '');
    return values;
  }

  function inputRow(container, label, input) {
    const row = document.createElement('label');
    row.className = 'launcher-setting';
    const title = document.createElement('span');
    title.textContent = label;
    row.appendChild(title);
    row.appendChild(input);
    container.appendChild(row);
  }
  function makeControl(field, value) {
    const input = document.createElement(field.type === 'select' ? 'select' : 'input');
    input.dataset.setting = field.section + '.' + field.tag;
    if (field.type === 'select') {
      for (const [n, label] of field.options) {
        const option = document.createElement('option');
        option.value = n;
        option.textContent = label;
        input.appendChild(option);
      }
    } else if (field.type === 'number') {
      input.type = 'number'; input.min = field.min; input.max = field.max; input.step = field.step;
    } else {
      input.type = 'text'; input.maxLength = field.maxLength || 255;
    }
    input.value = value;
    return input;
  }

  async function readConfig(storage) {
    const decoder = new TextDecoder('shift_jis');
    const text = p => { try { return decoder.decode(storage.readFile(p)); } catch (_) { return '<config>\n</config>\n'; } };
    return { config: text('LR2files/Config/config.xml'), openlr2: text('LR2files/Config/openlr2-config.xml') };
  }
  function saveConfig(module, storage, docs) {
    const paths = ['LR2files/Config/config.xml', 'LR2files/Config/openlr2-config.xml'];
    storage.mkdirp('LR2files/Config');
    for (let i = 0; i < paths.length; i++) {
      const result = module.ccall('web_write_config_utf8', 'number', ['string', 'string'], [paths[i], i ? docs.openlr2 : docs.config]);
      if (!result) throw new Error('Native config write failed for ' + paths[i]);
      // Native writes bypass LR2Storage.writeFile; mark them explicitly so a
      // same-size update in the same MEMFS timestamp tick is still mirrored.
      if (storage.markDirty) storage.markDirty(paths[i]);
    }
  }
  async function applyFreshDefaults(module, storage) {
    const docs = await readConfig(storage);
    const values = readValues(docs.config, docs.openlr2);
    values['play.hs'] = '150';
    values['play.bga'] = '3';
    values['play.bgasize'] = '1';
    values['play.hstype'] = '3';
    values['select.sort'] = '1';
    const updated = applyValues(docs.config, docs.openlr2, values);
    saveConfig(module, storage, updated);
    return storage.persist();
  }

  function createSettingsSaveQueue(saveSnapshot, onState) {
    let pending = null;
    let running = null;
    function drain() {
      if (running) return running;
      running = (async function () {
        while (pending) {
          const snapshot = pending;
          pending = null;
          onState('saving');
          try { await saveSnapshot(snapshot); onState('saved'); }
          catch (error) { onState('error', error); }
        }
      })().finally(function () {
        running = null;
        if (pending) drain();
      });
      return running;
    }
    return function enqueue(snapshot) { pending = snapshot; return drain(); };
  }

  async function open(options) {
    const app = options.app;
    const storage = globalThis.LR2Storage;
    const appUi = app;
    let docs = await readConfig(storage);
    const skinFiles = findSkinFiles(storage);
    const current = readValues(docs.config, docs.openlr2);
    let proxyTemplate = '';
    let proxySettingError = '';
    try { proxyTemplate = storage.getCorsProxyTemplate(); }
    catch (e) { proxySettingError = e && e.message ? e.message : String(e); }
    appUi.openModal('OpenLR2 settings', function (el, modal) {
      el.innerHTML = '<p>These controls edit the native LR2 configuration read by the original engine at startup. Launcher changes save automatically. If the game is already running, restart the page to apply startup settings.</p>';
      const roots = document.createElement('textarea');
      roots.rows = 3; roots.value = current.jukeboxPaths; roots.dataset.setting = 'jukeboxPaths';
      inputRow(el, 'Song library roots', roots);
      const rootHelp = document.createElement('div'); rootHelp.className = 'note';
      rootHelp.textContent = 'One LR2 path per line. Imported BMS files are stored under LR2files/BMS; the native jukebox scans the configured roots.';
      el.appendChild(rootHelp);

      const sceneHead = document.createElement('h3'); sceneHead.textContent = 'Scene skins and sound set'; el.appendChild(sceneHead);
      const skinList = document.createElement('datalist'); skinList.id = 'lr2-skin-paths';
      for (const path of skinFiles) { const option = document.createElement('option'); option.value = path; skinList.appendChild(option); }
      el.appendChild(skinList);
      for (const [tag, label] of skinTags) {
        const i = document.createElement('input'); i.type = 'text'; i.setAttribute('list', 'lr2-skin-paths'); i.value = current['skin.' + tag] || ''; i.dataset.setting = 'skin.' + tag;
        inputRow(el, label, i);
      }
      const skinHint = document.createElement('div'); skinHint.className = 'note';
      skinHint.textContent = skinFiles.length ? 'Choose an installed native .lr2skin or .lr2ss path. The list comes from the engine scan roots LR2files/Theme and LR2files/Sound.' : 'No native skin files found yet. Import scene skins into LR2files/Theme and sound sets into LR2files/Sound.';
      el.appendChild(skinHint);
      const courseSkin = document.createElement('input'); courseSkin.type = 'text'; courseSkin.setAttribute('list', 'lr2-skin-paths'); courseSkin.value = current['skin.courseresult'] || ''; courseSkin.dataset.setting = 'skin.courseresult';
      inputRow(el, 'Course result skin', courseSkin);
      const fontNameField = fields.main.find(f => f.tag === 'fontname');
      inputRow(el, fontNameField.label, makeControl(fontNameField, current['skin.fontname'] || fontNameField.def));
      const imageFontField = fields.main.find(f => f.tag === 'disableimagefont');
      inputRow(el, imageFontField.label, makeControl(imageFontField, current['skin.disableimagefont'] || imageFontField.def));

      const groups = [
        ['Song select and gameplay', fields.main.filter(f => ['play', 'select'].includes(f.section))],
        ['Display and sound', fields.main.filter(f => ['system', 'sound'].includes(f.section)).concat(fields.openlr2.filter(f => f.section === 'system'))],
        ['OpenLR2 gameplay', fields.openlr2.filter(f => f.section === 'play')],
      ];
      for (const [title, group] of groups) {
        const h = document.createElement('h3'); h.textContent = title; el.appendChild(h);
        for (const f of group) inputRow(el, f.label, makeControl(f, current[f.section + '.' + f.tag] == null ? f.def : current[f.section + '.' + f.tag]));
      }
      const customIr = fields.openlr2.find(f => f.tag === 'display_ir');
      const irHead = document.createElement('h3'); irHead.textContent = 'Local ranking display'; el.appendChild(irHead);
      inputRow(el, customIr.label, makeControl(customIr, current[customIr.section + '.' + customIr.tag] || ''));

      const corsHead = document.createElement('h3'); corsHead.textContent = 'Optional CORS proxy for public metadata and explicit downloads'; el.appendChild(corsHead);
      const corsField = document.createElement('input'); corsField.type = 'url'; corsField.maxLength = 2048;
      corsField.placeholder = 'https://proxy.example/fetch?url={url}'; corsField.value = proxyTemplate;
      inputRow(el, 'Custom proxy URL template (leave blank/off)', corsField);
      const corsExample = document.createElement('div'); corsExample.className = 'note';
      corsExample.textContent = 'Paste a URL template with the literal {url} placeholder, such as https://proxy.example/fetch?url={url}. If a proxy gives you a plain endpoint or a URL ending in ?url=, add {url} where its target URL belongs. Save proxy preference to activate it; after reload the saved template is shown here. An invalid edit is not saved.';
      corsExample.id = 'cors-template-help'; el.appendChild(corsExample);
      const corsNote = document.createElement('div'); corsNote.className = 'note';
      corsNote.textContent = 'Use an HTTPS URL with exactly one literal {url} placeholder; OpenLR2 URL-encodes the public target once. A saved template opts in for eligible public table and metadata text requests and for explicit public-file downloads that you start from a URL field in the boot ZIP installer, the preset archive.org button, or Import files. Local file imports do not use this proxy. Private/local destinations, credential URLs, secret query/path parameters, cookies, and request headers are never sent to this custom proxy; chart/audio/executable file extensions are rejected by the public-file action. Downloads have a 128 or 256 MiB size cap and can be cancelled. With this setting blank, browser requests are direct by default. HTTP errors are reported separately from browser CORS/network or blocked-redirect failures. This setting does not bypass network or environment access restrictions. Browsers may block cross-origin requests. A reputable site-scoped CORS extension may help with trusted sources, but disabling CORS broadly is risky: restrict it to this app and necessary origins, disable it after use, and never enable it globally or on logged-in sites. Prefer a trusted user-configured proxy or a source that already sends correct CORS headers.';
      corsNote.id = 'cors-template-scope'; el.appendChild(corsNote);
      const corsStatus = document.createElement('div'); corsStatus.className = proxySettingError ? 'error' : 'note';
      corsStatus.id = 'cors-template-status'; corsStatus.setAttribute('role', 'status'); corsStatus.setAttribute('aria-live', 'polite');
      corsField.setAttribute('aria-describedby', 'cors-template-help cors-template-scope cors-template-status');
      corsStatus.textContent = proxySettingError
        ? 'Saved proxy setting is invalid: ' + proxySettingError
        : proxyTemplate
          ? 'Custom proxy is saved and enabled for eligible metadata and explicitly started public-file requests.'
          : 'Custom proxy is off; browser requests use direct access by default.';
      if (proxySettingError) corsField.setAttribute('aria-invalid', 'true');
      el.appendChild(corsStatus);
      corsField.addEventListener('input', function () { corsField.removeAttribute('aria-invalid'); });
      const corsRow = document.createElement('div'); corsRow.className = 'row';
      const saveCors = document.createElement('button'); saveCors.className = 'lr2btn'; saveCors.textContent = 'Save proxy preference';
      saveCors.addEventListener('click', function () {
        try {
          storage.setCorsProxyTemplate(corsField.value);
          corsField.value = storage.getCorsProxyTemplate();
          corsField.removeAttribute('aria-invalid');
          corsStatus.className = 'note';
          corsStatus.textContent = corsField.value ? 'Custom proxy saved and enabled for eligible metadata and explicitly started public-file requests.' : 'Custom proxy cleared; requests use direct browser access.';
        } catch (e) {
          corsField.setAttribute('aria-invalid', 'true');
          corsStatus.className = 'error';
          corsStatus.textContent = e && e.message ? e.message : String(e);
          corsField.focus();
        }
      });
      corsRow.appendChild(saveCors); el.appendChild(corsRow);

      const unavailable = document.createElement('div'); unavailable.className = 'note';
      unavailable.textContent = 'Unavailable in a browser: exclusive and borderless native display modes, native fullscreen scaling filters, window-size controls, physical audio output device/driver and DSP selection, MIDI and native controller IDs. The browser fullscreen button controls fullscreen. Use the original in-game Key Config scene for keyboard/gamepad bindings; import keyconfig XML through Import files → LR2files/Config. Native IR credentials, updater and desktop conversion tools are not exposed here.';
      el.appendChild(unavailable);
      const error = document.createElement('div'); error.className = 'error'; el.appendChild(error);
      const autosaveStatus = document.createElement('div');
      autosaveStatus.className = 'note';
      autosaveStatus.setAttribute('role', 'status');
      autosaveStatus.setAttribute('aria-live', 'polite');
      autosaveStatus.textContent = 'Launcher changes save automatically when a field is changed. Save now forces another sync.';
      el.appendChild(autosaveStatus);
      function collectValues() {
        const values = {};
        el.querySelectorAll('[data-setting]').forEach(i => { values[i.dataset.setting] = i.value; });
        return values;
      }
      async function saveSnapshot(values) {
        error.textContent = '';
        const previousValues = readValues(docs.config, docs.openlr2);
        const next = applyValues(docs.config, docs.openlr2, values);
        if (app.assetsInstalled) for (const path of readPaths(next.config, false)) {
          const normalized = path.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
          if (!normalized || !storage.isDir(normalized)) throw new Error('Song root is not an imported browser folder: ' + path);
        }
        if (app.assetsInstalled) for (const tag of skinTags.map(x => x[0]).concat(['courseresult'])) {
          const value = values['skin.' + tag] || '';
          if (value && skinFiles.indexOf(value) < 0) throw new Error('Skin path is not a native file under LR2files/Theme or LR2files/Sound: ' + value);
        }
        docs = next;
        saveConfig(app.module, storage, docs);
        await (storage.persistLauncherSettings
          ? storage.persistLauncherSettings(values, previousValues)
          : storage.persist());
        if (app.markProfileConfigured) app.markProfileConfigured();
      }
      const enqueueSave = createSettingsSaveQueue(saveSnapshot, function (state, cause) {
        if (state === 'saving') {
          autosaveStatus.className = 'note';
          autosaveStatus.textContent = 'Saving launcher settings…';
          error.textContent = '';
        } else if (state === 'saved') {
          autosaveStatus.className = 'note';
          autosaveStatus.textContent = 'Launcher settings saved to native config.';
          app.setStatus(app.engineStarted ? 'Settings saved; reload to apply startup values' : 'Native settings saved');
        } else {
          autosaveStatus.className = 'error';
          autosaveStatus.textContent = 'Could not save launcher settings: ' + (cause && cause.message ? cause.message : cause);
        }
      });
      el.querySelectorAll('[data-setting]').forEach(input => {
        input.addEventListener('change', function () { enqueueSave(collectValues()); });
      });
      const row = document.createElement('div'); row.className = 'row';
      const save = document.createElement('button'); save.className = 'lr2btn'; save.textContent = 'Save native settings';
      save.addEventListener('click', function () { enqueueSave(collectValues()); });
      const importSkin = document.createElement('button'); importSkin.className = 'lr2btn'; importSkin.textContent = 'Import scene skins';
      importSkin.addEventListener('click', function () { modal.close(); app.importFiles('LR2files/Theme'); });
      const importSound = document.createElement('button'); importSound.className = 'lr2btn'; importSound.textContent = 'Import sound sets';
      importSound.addEventListener('click', function () { modal.close(); app.importFiles('LR2files/Sound'); });
      const importConfig = document.createElement('button'); importConfig.className = 'lr2btn'; importConfig.textContent = 'Import key configuration';
      importConfig.addEventListener('click', function () { modal.close(); app.importFiles('LR2files/Config'); });
      row.append(save, importSkin, importSound, importConfig); el.appendChild(row);
    }, { wide: true });
  }

  globalThis.LR2LauncherSettings = { fields, skinTags, isGeckoEngine, readTag, readPaths, writeTag, writePaths, readValues, applyValues, clampField, saveConfig, applyFreshDefaults, createSettingsSaveQueue, open };
})();
