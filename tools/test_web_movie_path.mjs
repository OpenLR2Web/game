import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

test('native BGA file types share case-insensitive movie detection and previews clear before compositing', () => {
  const dxlib = readFileSync(join(root, 'web/platform/src/dxlib_web.cpp'), 'utf8');
  const bms = readFileSync(join(root, 'LR2/LR2_bmsload.cpp'), 'utf8');
  const skin = readFileSync(join(root, 'LR2/Scene07_Skinselect.cpp'), 'utf8');
  assert.match(dxlib, /if \(!IsWebMoviePath\(path\)\) return nullptr;/);
  assert.match(bms, /if \(IsWebMoviePath\(gp->BMP_filename\[i\]\.data\(\)\)\)/);
  assert.match(bms, /SetTransColor\(0, 255, 0\);[\s\S]{0,240}LoadGraph\(gp->BMP_filename\[i\]\)/);

  const drawPreview = skin.slice(skin.indexOf('// effective resolution of the previewed skin'), skin.indexOf('int MakeSkinPreview'));
  const disablePreview = skin.slice(skin.indexOf('int MakeSkinPreview'), skin.indexOf('//enable', skin.indexOf('int MakeSkinPreview')));
  assert.match(drawPreview, /SetDrawScreen\(g->skstruct\.GrHandle\[GRHTYPE_PREVIEW_106\]\);[\s\S]{0,250}ClsDrawScreen\(\);/);
  assert.match(disablePreview, /ClsDrawScreen\(\);[\s\S]{0,250}DrawExtendGraph/);

  const dir = mkdtempSync(join(tmpdir(), 'openlr2-movie-path-'));
  try {
    const binary = join(dir, 'test_web_movie_path');
    const compile = spawnSync(process.env.CXX || 'g++', [
      '-std=c++17', '-Wall', '-Wextra', '-Werror',
      join(root, 'tools/test_web_movie_path.cpp'), '-o', binary,
    ], { encoding: 'utf8' });
    assert.equal(compile.status, 0, compile.stderr || compile.stdout);
    const run = spawnSync(binary, [], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr || run.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
