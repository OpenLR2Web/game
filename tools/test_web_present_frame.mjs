import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

test('native preview frame replay and preview work budgets are deterministic', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const dxlib = readFileSync(join(root, 'web/platform/src/dxlib_web.cpp'), 'utf8');
  const bms = readFileSync(join(root, 'LR2/LR2_bmsload.cpp'), 'utf8');
  const scene = readFileSync(join(root, 'LR2/Scene02_Songselect.cpp'), 'utf8');
  const presentStart = dxlib.indexOf('extern "C" EMSCRIPTEN_KEEPALIVE void web_present_frame()');
  const captureStart = dxlib.indexOf('extern "C" EMSCRIPTEN_KEEPALIVE void web_capture_frame()');
  const present = dxlib.slice(presentStart, captureStart);
  assert.match(present, /PresentTextureToDefault\(g_back\.tex/);
  assert.doesNotMatch(present, /capture|glCopyTexSubImage2D|glGetError/);
  assert.match(dxlib, /g_presentedFrame\.capture\(/);
  assert.match(dxlib, /void web_capture_frame\(\)[\s\S]*?g_presentedFrame\.capture\(/);
  assert.match(dxlib, /g_presentedFrame\.presentCached\(/);
  const copyCall = dxlib.indexOf('glCopyTexSubImage2D');
  const copyStart = dxlib.lastIndexOf('[](int width, int height) {', copyCall);
  const copy = dxlib.slice(copyStart, dxlib.indexOf('});', copyCall));
  assert.match(copy, /glCopyTexSubImage2D/);
  assert.match(copy, /glGetError\(\)/);
  assert.doesNotMatch(copy, /GL_TEXTURE_BINDING_2D/);
  assert.match(copy, /glBindFramebuffer\(GL_FRAMEBUFFER, previousFramebuffer\)/);
  const cachedStart = dxlib.indexOf('extern "C" EMSCRIPTEN_KEEPALIVE void web_present_cached_frame()\n{');
  const cachedPath = cachedStart >= 0 ? dxlib.slice(cachedStart).split('// DxLib API implementation')[0] : '';
  assert.doesNotMatch(cachedPath, /g_back\.tex/);
  assert.match(dxlib, /if \(captured\) web_present_cached_frame\(\)/);
  assert.match(bms, /previewLineBudget\.afterItem\(previewLineBytes, emscripten_get_now\(\)\)/);
  assert.match(bms, /previewNoteBudget\.afterItem\(sizeof\(NoteStruct\), emscripten_get_now\(\)\)/);
  assert.match(bms, /previewScanBudget\.afterItem\(sizeof\(NoteStruct\), emscripten_get_now\(\)\)/);
  assert.match(bms, /web_await_next_frame\(0\)[\s\S]*?previewToken\.isCurrent/);
  assert.match(bms, /if \(isWebPreview\)[\s\S]*?LoadSound\(aud, &gp->keysound/);
  assert.match(bms, /PreviewWorkBudget previewLineBudget\(128, 256 \* 1024, 4\.0\)/);
  assert.match(scene, /web_await_next_frame\(0\)/);
  assert.match(scene, /PreviewRequestToken previewToken/);
  assert.match(scene, /IsFileExist\(g->sSelect\.bmsList\[g->sSelect\.cur_song\]\.filepath\)[\s\S]*?ThreadProc_LoadPreview/);
  assert.match(scene, /web_capture_frame\(\)/);
  assert.match(dxlib, /if \(unlocked \|\| !presentCurrent\)/);
  const dir = mkdtempSync(join(tmpdir(), 'openlr2-preview-frame-'));
  try {
    const binary = join(dir, 'test_web_present_frame');
    const compile = spawnSync(process.env.CXX || 'g++', [
      '-std=c++17', '-Wall', '-Wextra', '-Werror',
      join(root, 'tools/test_web_present_frame.cpp'), '-o', binary,
    ], { encoding: 'utf8' });
    assert.equal(compile.status, 0, compile.stderr || compile.stdout);
    const run = spawnSync(binary, [], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr || run.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
