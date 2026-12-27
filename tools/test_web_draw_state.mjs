import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('renderer caches unchanged WebGL draw state and avoids redundant invert uniform', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const dxlib = readFileSync(join(root, 'web/platform/src/dxlib_web.cpp'), 'utf8');
  const drawVerts = dxlib.slice(dxlib.indexOf('void DrawVerts('), dxlib.indexOf('\nvoid BindTarget('));
  assert.match(drawVerts, /needsProgram\(g_prog\)/);
  assert.match(drawVerts, /needsActiveTexture\(GL_TEXTURE0\)/);
  assert.equal((drawVerts.match(/glUniform1f\(g_locInvert/g) || []).length, 1);
  const dir = mkdtempSync(join(tmpdir(), 'openlr2-draw-state-'));
  try {
    const binary = join(dir, 'test_web_draw_state');
    const compile = spawnSync(process.env.CXX || 'g++', [
      '-std=c++17', '-Wall', '-Wextra', '-Werror',
      join(root, 'tools/test_web_draw_state.cpp'), '-o', binary,
    ], { encoding: 'utf8' });
    assert.equal(compile.status, 0, compile.stderr || compile.stdout);
    const run = spawnSync(binary, [], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr || run.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
