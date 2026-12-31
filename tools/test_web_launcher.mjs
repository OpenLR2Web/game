import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../web/site/js/launcher.js', import.meta.url), 'utf8');
const appSource = fs.readFileSync(new URL('../web/site/js/app.js', import.meta.url), 'utf8');
const context = { globalThis: {}, document: {}, TextDecoder, TextEncoder };
vm.runInNewContext(source, context);
const launcher = context.globalThis.LR2LauncherSettings;

const mainTemplate = `<?xml version="1.0" encoding="shift_jis"?>\n<config>\n  <system><screenmode>1</screenmode></system>\n  <jukebox><path>LR2files/BMS/</path></jukebox>\n  <play><hs>100</hs><gauge>0</gauge></play>\n  <sound><volumemaster>100</volumemaster></sound>\n  <select><key>1</key><preview>1</preview></select>\n  <skin><select>old</select><soundset></soundset></skin>\n</config>\n`;
const openTemplate = `<?xml version="1.0" encoding="shift_jis"?>\n<config>\n  <system><resolution>0</resolution></system>\n  <play><gaugeautoshift>0</gaugeautoshift></play>\n  <skin></skin>\n</config>\n`;

test('native launcher field defaults match LR2 enum meanings', () => {
  const defaults = Object.fromEntries(launcher.fields.main.concat(launcher.fields.openlr2).map(f => [f.section + '.' + f.tag, f.def]));
  assert.equal(defaults['play.hs'], 150);
  assert.equal(defaults['play.bga'], 3);
  assert.equal(launcher.fields.main.find(f => f.tag === 'bga').options[3][1], 'Extend');
  assert.equal(launcher.fields.main.find(f => f.tag === 'bgasize').options[1][1], 'Expand');
  assert.equal(launcher.fields.main.find(f => f.tag === 'bgasize').def, 0, 'missing tags in existing profiles retain LR2 native default');
  assert.deepEqual(Array.from(launcher.fields.main.find(f => f.tag === 'bgasize').options, option => option[0]), [0, 1]);
  assert.deepEqual(Array.from(launcher.fields.main.find(f => f.tag === 'sort').options, option => Array.from(option)), [
    [0, 'Directory'], [1, 'Level'], [2, 'Title'], [3, 'Clear'], [4, 'Score'],
  ]);
  assert.equal(launcher.fields.main.find(f => f.tag === 'sort').def, 0, 'missing existing sort tags retain LR2 native default');
  assert.equal(defaults['play.hstype'], 3);
  assert.equal(defaults['play.hsmin'], 10);
  assert.equal(defaults['play.hsmax'], 900);
  assert.equal(defaults['play.gauge'], 0);
  assert.equal(defaults['play.random'], 0);
  assert.equal(defaults['select.key'], 1);
  assert.equal(defaults['sound.volumemaster'], 100);
  assert.deepEqual(Array.from(launcher.fields.openlr2.find(f => f.tag === 'resolution').options, x => x[0]), [0, 1, 2]);
  assert.deepEqual(Array.from(launcher.fields.main.find(f => f.tag === 'gauge').options, x => x[0]), [0, 1, 2, 3, 4, 5]);
  const songmanage = fs.readFileSync(new URL('../LR2/LR2_songmanage.cpp', import.meta.url), 'utf8');
  assert.match(songmanage, /case 0:[\s\S]*?CMP_SongDataByDirectory[\s\S]*?case 1:[\s\S]*?CMP_SongDataByDifficulty[\s\S]*?case 2:[\s\S]*?CMP_SongDataByTitle[\s\S]*?case 3:[\s\S]*?CMP_SongDataByClear[\s\S]*?case 4:[\s\S]*?CMP_SongDataByScore/,
    'sort labels follow the native sort switch');
  const skinobject = fs.readFileSync(new URL('../LR2/LR2_skinobject.cpp', import.meta.url), 'utf8');
  const selectScene = fs.readFileSync(new URL('../LR2/Scene02_Songselect.cpp', import.meta.url), 'utf8');
  const fixture = fs.readFileSync(new URL('../tools/generate_browser_fixture.py', import.meta.url), 'utf8');
  assert.match(skinobject, /ReadOptionstr\(&arrOpStr\[8\], csv\);/);
  assert.match(selectScene, /option_str\[8\]\.str\[g->config\.play\.bgasize\]/);
  assert.match(fixture, /#BGASIZE,Normal,Expand/);
});

test('fresh asset install applies native title sort, BGA Expand, speed defaults and keeps unrelated config fields', async () => {
  const files = new Map([
    ['LR2files/Config/config.xml', new TextEncoder().encode(mainTemplate)],
    ['LR2files/Config/openlr2-config.xml', new TextEncoder().encode(openTemplate)],
  ]);
  const storage = {
    readFile: path => files.get(path),
    mkdirp() {},
    markDirty() {},
    async persist() {},
  };
  const module = { ccall(name, _ret, _types, args) {
    assert.equal(name, 'web_write_config_utf8');
    files.set(args[0], new TextEncoder().encode(args[1]));
    return 1;
  } };
  await launcher.applyFreshDefaults(module, storage);
  const config = new TextDecoder('shift_jis').decode(files.get('LR2files/Config/config.xml'));
  const open = new TextDecoder('shift_jis').decode(files.get('LR2files/Config/openlr2-config.xml'));
  assert.equal(launcher.readTag(config, 'play', 'hs', ''), '150');
  assert.equal(launcher.readTag(config, 'play', 'bga', ''), '3');
  assert.equal(launcher.readTag(config, 'play', 'bgasize', ''), '1');
  assert.equal(launcher.readTag(config, 'select', 'sort', ''), '2');
  assert.equal(launcher.readTag(open, 'play', 'hstype', ''), '3');
  assert.equal(launcher.readTag(config, 'select', 'preview', ''), '1', 'starter setup leaves the imported preview preference alone');
  assert.equal(launcher.readTag(config, 'play', 'gauge', ''), '0', 'other native settings are unchanged');
});

test('saving an existing profile preserves its native sort and BGA choices', () => {
  for (const sort of [0, 1, 2, 3, 4]) {
    const existing = `<config><select><sort>${sort}</sort></select><play><bga>2</bga><bgasize>0</bgasize></play></config>`;
    const values = launcher.readValues(existing, openTemplate);
    const saved = launcher.applyValues(existing, openTemplate, values).config;
    assert.equal(launcher.readTag(saved, 'select', 'sort', ''), String(sort));
    assert.equal(launcher.readTag(saved, 'play', 'bga', ''), '2');
    assert.equal(launcher.readTag(saved, 'play', 'bgasize', ''), '0');
  }
});

test('fresh native config disables previews without replacing saved preferences', () => {
  const platform = fs.readFileSync(new URL('../web/platform/src/web_main.cpp', import.meta.url), 'utf8');
  assert.match(platform, /if \(needCfg\)[\s\S]*?<preview>0<\/preview>/);
  assert.match(platform, /configs \(including an explicit preview=1\) are never rewritten/);
  assert.doesNotMatch(platform, /g->config\.select\.isPreview\s*=\s*true/);
  assert.match(platform, /web_preview_config_diagnostic\(g->config\.select\.isPreview \? 1 : 0\)/);
  assert.equal(launcher.fields.main.find(f => f.section === 'select' && f.tag === 'preview').def, 0);
  const old = '<config><select><preview>1</preview></select></config>';
  const values = launcher.readValues(old, openTemplate);
  assert.equal(values['select.preview'], '1');
  assert.equal(launcher.readTag(launcher.applyValues(old, openTemplate, values).config, 'select', 'preview', ''), '1');
});

test('launcher field changes persist automatically and coalesce to the newest native snapshot', async () => {
  const saved = [];
  const states = [];
  let releaseFirst;
  const queue = launcher.createSettingsSaveQueue(async snapshot => {
    saved.push(snapshot);
    if (saved.length === 1) await new Promise(resolve => { releaseFirst = resolve; });
  }, (state, error) => states.push([state, error && error.message]));
  const first = queue({ 'select.preview': '0' });
  await Promise.resolve();
  const second = queue({ 'select.preview': '1' });
  const latest = queue({ 'select.preview': '0', 'play.hs': '340' });
  releaseFirst();
  await Promise.all([first, second, latest]);
  assert.deepEqual(saved, [
    { 'select.preview': '0' },
    { 'select.preview': '0', 'play.hs': '340' },
  ]);
  assert.deepEqual(states.map(x => x[0]), ['saving', 'saved', 'saving', 'saved']);
  const source = fs.readFileSync(new URL('../web/site/js/launcher.js', import.meta.url), 'utf8');
  assert.match(source, /Launcher changes save automatically/);
  assert.match(source, /input\.addEventListener\('change',[\s\S]*?enqueueSave\(collectValues\(\)\)/);
  assert.match(source, /saveConfig\(app\.module, storage, docs\);[\s\S]*?persistLauncherSettings\(values, previousValues\)/);
});

test('Gecko warning detects engine identity without matching Chromium or iOS WebKit UAs', () => {
  const cases = [
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:125.0) Gecko/20100101 Firefox/125.0', 'Win32', true],
    ['Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0', 'Linux x86_64', true],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36', 'Win32', false],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15', 'MacIntel', false],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/125.0 Mobile/15E148 Safari/605.1.15', 'iPhone', false],
  ];
  for (const [ua, platform, expected] of cases) assert.equal(launcher.isGeckoEngine(ua, platform), expected, ua);
});

test('settings round-trip updates native XML sections, root paths and scene routing', () => {
  const values = launcher.readValues(mainTemplate, openTemplate);
  values['play.hs'] = '250';
  values['select.key'] = '4';
  values['sound.volumemaster'] = '83';
  values['system.resolution'] = '2';
  values['play.lift'] = '100';
  values['skin.select'] = 'LR2files/Skin/Test/select';
  values['skin.soundset'] = 'LR2files/Skin/Test/soundset';
  values['skin.courseresult'] = 'LR2files/Skin/Test/course';
  values.jukeboxPaths = 'LR2files/BMS/\nLR2files/CustomFolder/TABLES/\nLR2files/BMS/曲';
  const next = launcher.applyValues(mainTemplate, openTemplate, values);
  const again = launcher.readValues(next.config, next.openlr2);
  assert.equal(again['play.hs'], '250');
  assert.equal(again['select.key'], '4');
  assert.equal(again['sound.volumemaster'], '83');
  assert.equal(again['system.resolution'], '2');
  assert.equal(again['play.lift'], '100');
  assert.equal(again['skin.select'], 'LR2files/Skin/Test/select');
  assert.equal(again['skin.soundset'], 'LR2files/Skin/Test/soundset');
  assert.equal(again['skin.courseresult'], 'LR2files/Skin/Test/course');
  assert.deepEqual(Array.from(launcher.readPaths(next.config)), ['LR2files/BMS/', 'LR2files/CustomFolder/TABLES/', 'LR2files/BMS/曲']);
  const noRoots = launcher.applyValues(mainTemplate, openTemplate, { jukeboxPaths: '' });
  assert.deepEqual(Array.from(launcher.readPaths(noRoots.config, false)), []);
});

test('every visible launcher field maps to a native startup reader and survives edit-save-reload round trips', () => {
  const native = fs.readFileSync(new URL('../LR2/LR2_configsave.cpp', import.meta.url), 'utf8');
  const mainReader = native.slice(native.indexOf('int ReadConfig('), native.indexOf('int ReadOpenLr2Config('));
  const openReader = native.slice(native.indexOf('int ReadOpenLr2Config('));
  function readerHas(source, section, tag) {
    const escapedSection = section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const escapedTag = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('ReadXml_[A-Za-z]+\\("config",\\s*"' + escapedSection + '",\\s*"' + escapedTag + '"').test(source);
  }
  for (const f of launcher.fields.main) assert.ok(readerHas(mainReader, f.section, f.tag), 'native ReadConfig missing ' + f.section + '.' + f.tag);
  for (const f of launcher.fields.openlr2) assert.ok(readerHas(openReader, f.section, f.tag), 'native ReadOpenLr2Config missing ' + f.section + '.' + f.tag);
  for (const [tag] of launcher.skinTags) assert.ok(readerHas(mainReader, 'skin', tag), 'native skin reader missing ' + tag);
  assert.ok(readerHas(openReader, 'skin', 'courseresult'));

  const first = launcher.readValues(mainTemplate, openTemplate);
  for (const f of launcher.fields.main.concat(launcher.fields.openlr2)) {
    const key = f.section + '.' + f.tag;
    first[key] = f.type === 'select' ? String(f.options[f.options.length - 1][0]) :
      f.type === 'number' ? String(f.min + Math.floor((f.max - f.min) / 2)) : 'Test Font';
  }
  for (const [tag] of launcher.skinTags) first['skin.' + tag] = 'LR2files/Theme/Test/' + tag;
  first['skin.courseresult'] = 'LR2files/Theme/Test/course';
  first.jukeboxPaths = 'LR2files/BMS/';
  const saved = launcher.applyValues(mainTemplate, openTemplate, first);
  const reloaded = launcher.readValues(saved.config, saved.openlr2);
  for (const f of launcher.fields.main.concat(launcher.fields.openlr2)) {
    const key = f.section + '.' + f.tag;
    assert.equal(reloaded[key], launcher.clampField(f, first[key]), 'round trip ' + key);
  }
  for (const [tag] of launcher.skinTags) assert.equal(reloaded['skin.' + tag], first['skin.' + tag]);
  assert.equal(reloaded['skin.courseresult'], first['skin.courseresult']);

  first['select.preview'] = '0';
  first['play.hsmin'] = '10';
  first['play.hsmax'] = '900';
  first['play.hs'] = '377';
  first['play.gauge'] = '3';
  const second = launcher.applyValues(saved.config, saved.openlr2, first);
  const restarted = launcher.readValues(second.config, second.openlr2);
  assert.equal(restarted['select.preview'], '0');
  assert.equal(restarted['play.hs'], '377');
  assert.equal(restarted['play.gauge'], '3');
});

test('invalid values clamp to native launcher ranges and root traversal is rejected', () => {
  assert.equal(launcher.clampField({ type: 'number', def: 100, min: 0, max: 100, step: 1 }, '500'), '100');
  assert.equal(launcher.clampField({ type: 'number', def: 100, min: 0, max: 100, step: 1 }, '-4'), '0');
  assert.equal(launcher.clampField({ type: 'select', def: 0, options: [[0, 'Off'], [1, 'On']] }, '8'), '0');
  assert.throws(() => launcher.applyValues(mainTemplate, openTemplate, { jukeboxPaths: 'LR2files/BMS/../bad' }), /valid LR2 paths/);
  assert.throws(() => launcher.applyValues(mainTemplate, openTemplate, { jukeboxPaths: '', 'play.hsmin': '900', 'play.hsmax': '100' }), /Minimum hi speed/);
  const bounded = launcher.applyValues(mainTemplate, openTemplate, { jukeboxPaths: '', 'play.hs': '990', 'play.hsmin': '100', 'play.hsmax': '700' });
  assert.equal(launcher.readTag(bounded.config, 'play', 'hs', ''), '700');
});

test('save calls the native CP932 config writer for both upstream config files', () => {
  const calls = [];
  const module = { ccall: (...args) => { calls.push(args); return 1; } };
  const docs = { config: mainTemplate, openlr2: openTemplate };
  const dirty = [];
  assert.equal(launcher.saveConfig(module, { mkdirp: () => {}, markDirty: p => dirty.push(p) }, docs), undefined);
  assert.equal(calls.length, 2);
  assert.equal(calls[0][0], 'web_write_config_utf8');
  assert.equal(calls[0][3][0], 'LR2files/Config/config.xml');
  assert.equal(calls[1][3][0], 'LR2files/Config/openlr2-config.xml');
  assert.deepEqual(dirty, ['LR2files/Config/config.xml', 'LR2files/Config/openlr2-config.xml']);
  const native = fs.readFileSync(new URL('../web/platform/src/web_main.cpp', import.meta.url), 'utf8');
  const cmake = fs.readFileSync(new URL('../web/CMakeLists.txt', import.meta.url), 'utf8');
  assert.match(native, /EMSCRIPTEN_KEEPALIVE int web_write_config_utf8/);
  assert.match(native, /utf2ansi\(std::string_view\(contents\), 932\)/);
  assert.match(native, /std::string\("\/persist\/"\) \+ path/);
  assert.match(cmake, /_web_write_config_utf8/);
});

test('proxy preference has an exact template example and points out activation scope', () => {
  const storage = fs.readFileSync(new URL('../web/site/js/storage.js', import.meta.url), 'utf8');
  assert.match(storage, /exactly one literal \{url\} placeholder.*plain proxy URL or \?url= without \{url\} cannot be activated/);
  assert.match(source, /Save proxy preference to activate it; after reload the saved template is shown here/);
  assert.match(source, /Custom proxy is saved and enabled for eligible metadata and explicitly started public-file requests/);
  assert.match(appSource, /uses the saved public-file proxy when enabled, otherwise direct access/);
  assert.match(source, /preset archive\.org button/);
  assert.match(source, /aria-live', 'polite'/);
});

test('archive preset remains enabled without backend; local ZIP import and start use local asset completeness', () => {
  const installer = appSource.slice(appSource.indexOf('function renderBootInstaller'), appSource.indexOf('function renderBootStart'));
  assert.match(installer, /const backendOk = globalThis\.LR2Storage\.backendAvailable/);
  assert.doesNotMatch(installer, /if\s*\(!backendOk\)\s*\{\s*dl\.disabled\s*=/);
  assert.match(installer, /Download the preset LR2 archive directly in this browser, or through the saved public-file proxy/);
  assert.match(installer, /downloadAndInstallLr2Assets\(upd, \{ signal: presetAbort\.signal \}\)/);
  const importSetup = installer.slice(installer.indexOf("const imp = document.createElement('button')"), installer.indexOf('const runInstall'));
  assert.doesNotMatch(importSetup, /imp\.disabled\s*=/);
  assert.match(installer, /these local paths do not need a proxy/);
  assert.match(installer, /state\.assetsInstalled = true;\s*renderBootStart\(\)/);
  assert.match(appSource, /state\.assetsInstalled = globalThis\.LR2Storage\.hasRequiredAssets\(\)/);
});

test('explicit URL ZIP route uses bounded download transport and native asset installer', () => {
  assert.match(appSource, /id = 'boot-download-url'/);
  assert.match(appSource, /downloadPublicFile\(remoteUrl\.value/);
  assert.match(appSource, /installLr2AssetsFromZip\(file\.buffer/);
  assert.match(appSource, /maxBytes: 128 \* 1024 \* 1024/);
  assert.match(appSource, /remoteAbort\.abort\(\)/);
  assert.match(appSource, /id="files-download-start"/);
  assert.match(appSource, /downloadPublicFile\(downloadUrl\.value/);
  assert.match(appSource, /maxBytes: 256 \* 1024 \* 1024/);
});

test('fixed archive button calls the preset ZIP installer flow with cancellable user activation', () => {
  const installer = appSource.slice(appSource.indexOf('function renderBootInstaller'), appSource.indexOf('function renderBootStart'));
  assert.match(installer, /dl\.addEventListener\('click'/);
  assert.match(installer, /downloadAndInstallLr2Assets\(upd, \{ signal: presetAbort\.signal \}\)/);
  assert.match(installer, /cancelDownload\.addEventListener\('click', function \(\) \{ if \(presetAbort\) presetAbort\.abort\(\); \}\)/);
});

test('fresh defaults only run when neither native config file existed before asset install', () => {
  const installer = appSource.slice(appSource.indexOf('function renderBootInstaller'), appSource.indexOf('function renderBootStart'));
  assert.match(installer, /const freshProfile = !globalThis\.LR2Storage\.exists\('LR2files\/Config\/config\.xml'\)[\s\S]*?!globalThis\.LR2Storage\.exists\('LR2files\/Config\/openlr2-config\.xml'\)/);
  assert.match(installer, /if \(freshProfile && !state\.profileConfigured && globalThis\.LR2LauncherSettings[\s\S]*?applyFreshDefaults/);
  assert.match(source, /if \(app\.markProfileConfigured\) app\.markProfileConfigured\(\)/);
});

test('free-up-space inventory is restricted to BMS, theme, and sound paths', () => {
  const elements = new Map();
  const element = () => ({
    width: 640,
    height: 480,
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener() {},
    getBoundingClientRect() { return { width: 640, height: 480 }; },
    focus() {},
  });
  const appContext = {
    globalThis: {},
    window: { addEventListener() {} },
    navigator: {},
    location: { protocol: 'file:' },
    document: {
      body: { classList: { toggle() {} } },
      getElementById(id) { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); },
      addEventListener() {},
    },
    setTimeout, clearTimeout, console, URL, AbortController,
  };
  vm.runInNewContext(appSource, appContext);
  const paths = new Map([
    ['LR2files/BMS', { isDir: true }],
    ['LR2files/BMS/pack', { isDir: true }],
    ['LR2files/BMS/pack/chart.bms', { size: 20, isDir: false }],
    ['LR2files/BMS/pack/sub/second.bme', { size: 8, isDir: false }],
    ['LR2files/BMS/direct.bms', { size: 4, isDir: false }],
    ['LR2files/BMS/pack/sub', { isDir: true }],
    ['LR2files/Theme', { isDir: true }],
    ['LR2files/Theme/LR2', { isDir: true }],
    ['LR2files/Theme/LR2/Select/select.csv', { size: 77, isDir: false }],
    ['LR2files/Theme/custom', { isDir: true }],
    ['LR2files/Theme/custom/select.lr2skin', { size: 45, isDir: false }],
    ['LR2files/Sound', { isDir: true }],
    ['LR2files/Sound/lr2', { isDir: true }],
    ['LR2files/Sound/lr2/decide.wav', { size: 66, isDir: false }],
    ['LR2files/Sound/lr2.lr2ss', { size: 34, isDir: false }],
    ['LR2files/Sound/lr2-alt.lr2ss', { size: 39, isDir: false }],
    ['LR2files/Sound/fixture.lr2ss', { size: 12, isDir: false }],
    ['LR2files/Config/config.xml', { size: 99, isDir: false }],
    ['LR2files/Database/Score/player.db', { size: 999, isDir: false }],
  ]);
  const mockStorage = {
    statInfo: path => paths.get(path) || null,
    isDir: path => !!paths.get(path)?.isDir,
    isProtectedAssetPath(path) {
      const value = String(path).replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/\/$/, '').toLowerCase();
      return ['lr2files/theme/lr2', 'lr2files/sound/lr2', 'lr2files/sound/lr2.lr2ss', 'lr2files/sound/lr2-alt.lr2ss']
        .some(stock => value === stock || value.startsWith(stock + '/') || stock.startsWith(value + '/'));
    },
    listDir: path => Array.from(paths.keys()).filter(key => {
      const rest = key.startsWith(path + '/') ? key.slice(path.length + 1) : '';
      return rest && !rest.includes('/');
    }).map(key => key.slice(path.length + 1)),
  };
  appContext.globalThis.LR2Storage = mockStorage;
  appContext.LR2Storage = mockStorage;
  assert.deepEqual(mockStorage.listDir('LR2files/BMS'), ['pack', 'direct.bms']);
  const inventory = (appContext.globalThis.LR2App || appContext.LR2App).storageInventory();
  assert.deepEqual(Array.from(inventory, item => item.path), [
    'LR2files/BMS/pack', 'LR2files/BMS/pack/sub',
    'LR2files/Sound/fixture.lr2ss', 'LR2files/Theme/custom',
  ]);
  assert.equal(inventory.reduce((sum, item) => sum + item.size, 0), 93);
  assert.ok(inventory.every(item => /^(?:LR2files\/BMS|LR2files\/Theme|LR2files\/Sound)\//.test(item.path)));
  assert.ok(inventory.every(item => item.kind !== 'chart'));
  assert.ok(inventory.every(item => !item.path.toLowerCase().includes('/lr2/')));
});

test('launcher update bumps matching service-worker cache and app version', () => {
  const version = JSON.parse(fs.readFileSync(new URL('../web/site/version.json', import.meta.url), 'utf8')).version;
  const sw = fs.readFileSync(new URL('../web/site/sw.js', import.meta.url), 'utf8');
  const index = fs.readFileSync(new URL('../web/site/index.html', import.meta.url), 'utf8');
  assert.ok(sw.includes("const CACHE_NAME = 'openlr2-web-" + version + "';"));
  for (const script of ['js/storage.js', 'js/launcher.js', 'js/tables.js', 'js/audio.js', 'js/app.js']) {
    assert.ok(index.includes(script + '?v=' + version));
  }
});

test('launcher controls wrap in the top bar and hide during fullscreen', () => {
  const css = fs.readFileSync(new URL('../web/site/css/lr2.css', import.meta.url), 'utf8');
  const index = fs.readFileSync(new URL('../web/site/index.html', import.meta.url), 'utf8');
  assert.match(index, /<nav id="topbar" aria-label="Launcher controls">/);
  assert.match(css, /#topbar\s*\{[^}]*flex-wrap:\s*wrap/s);
  assert.match(css, /body\.is-fullscreen #topbar\s*\{\s*display:\s*none;?\s*\}/);
  assert.doesNotMatch(css, /\.advanced-menu/);
});

test('native select skin routes Skin & Sound and Key Config buttons to their labeled scenes', () => {
  const source = fs.readFileSync(new URL('../LR2/LR2_skinobject.cpp', import.meta.url), 'utf8');
  const start = source.indexOf('//Buttons');
  const end = source.indexOf('//SongSelect Option', start);
  const buttons = source.slice(start, end);
  const skinButton = buttons.match(/case 13:[\s\S]*?break;/)?.[0] || '';
  const keyButton = buttons.match(/case 14:[\s\S]*?break;/)?.[0] || '';
  // In the rendered stock system panel Key Config is the left button (op 13)
  // and Skin/Sound is the right button (op 14); assert the label-to-scene map.
  assert.match(skinButton, /is_clicked_keyconfig\s*=\s*1/);
  assert.match(keyButton, /is_clicked_skinselect\s*=\s*1/);
});

test('GingerRush package downloads use guarded browser transport without requiring the local backend', async () => {
  const ginger = fs.readFileSync(new URL('../web/site/js/gingerrush.js', import.meta.url), 'utf8');
  const download = ginger.slice(ginger.indexOf('async download(pkg, opts)'), ginger.indexOf('registerProvider(gingerRushProvider)'));
  assert.match(download, /st\.downloadPublicFile\(pkg\.downloadURL/);
  assert.doesNotMatch(download, /if\s*\(!st\.backendAvailable\)/);
  assert.match(download, /signal:\s*options\.signal/);
  assert.match(download, /maxBytes:/);
  assert.match(fs.readFileSync(new URL('../web/site/js/tables.js', import.meta.url), 'utf8'), /Download missing via GingerRush/);
  const calls = [];
  const context = {
    globalThis: {}, Map, Set, Promise, Number, String, Math, Object, Date,
    setTimeout, clearTimeout, console,
    LR2Storage: { backendAvailable: false, async downloadPublicFile(url, options) {
      calls.push({ url, options });
      options.onProgress({ received: 3, total: 3, phase: 'download' });
      return { buffer: new Uint8Array([80, 75, 3]).buffer };
    } },
  };
  context.globalThis = context;
  vm.runInNewContext(ginger, context);
  const progress = [];
  const bytes = await context.LR2GingerRush.provider.download(
    { downloadURL: 'https://packages.example/synthetic.zip', fileSize: 3 },
    { onProgress: (received, total) => progress.push([received, total]) },
  );
  assert.deepEqual(Array.from(new Uint8Array(bytes)), [80, 75, 3]);
  assert.equal(calls[0].url, 'https://packages.example/synthetic.zip');
  assert.equal(calls[0].options.maxBytes, 1024 * 1024 + 6);
  assert.deepEqual(progress, [[3, 3]]);
});

test('GingerRush queue shows Pixeldrain 403 guidance without automatic retry', async () => {
  const ginger = fs.readFileSync(new URL('../web/site/js/gingerrush.js', import.meta.url), 'utf8');
  const md5 = '0123456789abcdef0123456789abcdef';
  let downloadCalls = 0;
  const context = {
    globalThis: {}, Map, Set, Promise, Number, String, Math, Object, Date,
    setTimeout, clearTimeout, console,
    LR2Storage: {
      backendAvailable: false,
      async fetchText() {
        return JSON.stringify({
          id: 'synthetic-package', fileName: 'synthetic.zip', fileSize: 64,
          downloadURL: 'https://pixeldrain.com/api/file/synthetic-id',
          songs: [{ md5, title: 'Synthetic silent chart' }],
        });
      },
      async downloadPublicFile() {
        downloadCalls++;
        const error = new Error('HTTP 403 from source for pixeldrain.com/api/file/synthetic-id (provider code: hotlink_detected). Open the Pixeldrain file page and use the download option allowed by the provider; if permitted, import the saved archive with OpenLR2 Web’s Import files action.');
        error.code = 'HTTP_ERROR'; error.status = 403; error.providerCode = 'hotlink_detected';
        throw error;
      },
    },
    LR2Tables: { async ensureCharts() { return new Set(); } },
  };
  context.globalThis = context;
  vm.runInNewContext(ginger, context);
  const item = context.LR2GingerRush.addEntryToQueue({ md5, title: 'Synthetic silent chart' });
  context.LR2GingerRush._start();
  for (let i = 0; i < 50 && context.LR2GingerRush.queue.running; i++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(item.status, 'error');
  assert.match(item.message, /HTTP 403/);
  assert.match(item.message, /hotlink_detected/);
  assert.match(item.message, /Pixeldrain file page/);
  assert.match(item.message, /Import files/);
  assert.equal(downloadCalls, 1);
});

test('web wildcard soundset selection is stable and soundset remains configurable', () => {
  const native = fs.readFileSync(new URL('../LR2/En_fileutil.cpp', import.meta.url), 'utf8');
  const resolver = native.slice(native.indexOf('GetRandomFileOnDir(CSTR path'), native.indexOf('#else\n\t// FIXME(linux)', native.indexOf('GetRandomFileOnDir(CSTR path')));
  assert.match(resolver, /stableBgmWildcard[\s\S]*matches\.front\(\)/);
  assert.match(resolver, /matches\[GetRand/);
  const scene = fs.readFileSync(new URL('../LR2/Scene07_Skinselect.cpp', import.meta.url), 'utf8');
  assert.match(scene, /ReadLR2SoundSet\(g, g->config\.skin\.skinFilePath\[10\], 0\)/);
});

test('first settings save creates the web player and preserves existing identities', () => {
  for (const id of ['', '音楽']) {
    const xml = '<config><player><id>' + id + '</id></player></config>';
    const docs = launcher.applyValues(xml, '<config></config>', launcher.readValues(xml, ''));
    assert.equal(launcher.readTag(docs.config, 'player', 'id', ''), id || 'player');
  }
});

test('runtime settings snapshots use native serializers at a bounded loop boundary', () => {
  const main = fs.readFileSync(new URL('../LR2/Main.cpp', import.meta.url), 'utf8');
  const cmake = fs.readFileSync(new URL('../web/CMakeLists.txt', import.meta.url), 'utf8');
  const storage = fs.readFileSync(new URL('../web/site/js/storage.js', import.meta.url), 'utf8');
  assert.match(main, /WebSaveCurrentSettings/);
  assert.match(main, /WriteConfigXml\(g_webActiveGame, path\)/);
  assert.match(main, /WriteOpenLr2ConfigXml\(g_webActiveGame, path\)/);
  assert.match(main, /std::filesystem::rename\(temporary, target, ec\)/);
  assert.doesNotMatch(cmake, /_web_save_current_settings/);
  assert.match(main, /MaybeSaveCurrentSettings\(\);[\s\S]*?\/\/main loop end/);
  assert.match(main, /web_request_settings_persist\(\)/);
  assert.doesNotMatch(storage, /snapshotNativeSettings|_web_save_current_settings/);
  assert.match(storage, /visibilitychange[\s\S]*?flushSettingsAndFiles\(\)/);
});
