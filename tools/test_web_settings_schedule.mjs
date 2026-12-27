import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

test('native settings snapshots are rate limited and requested at a completed main-loop boundary', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const main = readFileSync(join(root, 'LR2/Main.cpp'), 'utf8');
  const storage = readFileSync(join(root, 'web/site/js/storage.js'), 'utf8');
  assert.match(main, /SettingsSaveThrottle g_webSettingsSaveThrottle/);
  assert.match(main, /g_webSettingsSaveThrottle\.due\(emscripten_get_now\(\)\)/);
  assert.match(main, /MaybeSaveCurrentSettings\(\);[\s\S]*?\}\n\s*\/\/main loop end/);
  assert.match(main, /if \(WebSaveCurrentSettings\(\) > 0\) web_request_settings_persist\(\)/);
  assert.doesNotMatch(storage, /_web_save_current_settings/);
  const dir = mkdtempSync(join(tmpdir(), 'openlr2-settings-schedule-'));
  try {
    const binary = join(dir, 'settings_schedule');
    const compile = spawnSync(process.env.CXX || 'g++', [
      '-std=c++17', '-Wall', '-Wextra', '-Werror',
      join(root, 'tools/test_web_settings_schedule.cpp'), '-o', binary,
    ], { encoding: 'utf8' });
    assert.equal(compile.status, 0, compile.stderr || compile.stdout);
    const run = spawnSync(binary, [], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr || run.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
