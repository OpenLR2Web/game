import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('captured image transparency and generated BMP/PNG pixels retain native BGA semantics', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const dxlib = readFileSync(join(root, 'web/platform/src/dxlib_web.cpp'), 'utf8');
  const shader = dxlib.slice(dxlib.indexOf('const char* kFragmentSrc'), dxlib.indexOf('GLuint CompileShader'));
  assert.match(dxlib, /movie\.transKey = CaptureWebImageTransKey/);
  assert.match(dxlib, /g\.transKey = CaptureWebImageTransKey/);
  assert.match(dxlib, /DrawVerts\(g\.tex,[\s\S]*?key\.red, key\.green, key\.blue/);
  assert.doesNotMatch(shader, /c\.g > 0\.92/);
  assert.match(shader, /max\(d\.r, max\(d\.g, d\.b\)\) < 0\.02/);
  const dir = mkdtempSync(join(tmpdir(), 'openlr2-image-key-'));
  try {
    const binary = join(dir, 'test_web_image_key');
    const compile = spawnSync(process.env.CXX || 'g++', [
      '-std=c++17', '-Wall', '-Wextra', '-Werror',
      join(root, 'tools/test_web_image_key.cpp'), '-o', binary,
    ], { encoding: 'utf8' });
    assert.equal(compile.status, 0, compile.stderr || compile.stdout);
    const run = spawnSync(binary, [], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr || run.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
