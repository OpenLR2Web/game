import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'lr2-legacy-mpeg-'));
try {
  const exe = join(temp, 'test-legacy-mpeg');
  const compile = spawnSync('cc', ['-std=c99', '-O2', '-I' + join(root, 'web/platform/third_party'),
    join(root, 'tools/test_legacy_mpeg_decoder.c'), join(root, 'web/platform/src/legacy_mpeg_decoder.c'), '-lm', '-o', exe],
  { encoding: 'utf8', timeout: 120000 });
  assert.equal(compile.status, 0, compile.stderr || compile.stdout);
  const make = (name, codec, container) => {
    const out = join(temp, name);
    const generated = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=24:duration=2', '-an',
      '-c:v', codec, '-b:v', '350k', '-f', container, out], { encoding: 'utf8', timeout: 120000 });
    assert.equal(generated.status, 0, generated.stderr || `could not create synthetic ${codec} ${container}`);
    return out;
  };
  const mpeg1 = make('synthetic-mpeg1.mpg', 'mpeg1video', 'mpeg');
  const decoded = spawnSync(exe, [mpeg1, 'mpeg1'], { encoding: 'utf8', timeout: 120000 });
  assert.equal(decoded.status, 0, decoded.stderr || decoded.stdout || 'generated MPEG-1 stream failed to decode');
  const mpeg2 = make('synthetic-mpeg2.mpg', 'mpeg2video', 'mpeg');
  const rejected = spawnSync(exe, [mpeg2, 'reject'], { encoding: 'utf8', timeout: 120000 });
  assert.equal(rejected.status, 0, rejected.stderr || rejected.stdout || 'MPEG-2 was incorrectly accepted by MPEG-1 decoder');
  const bad = join(temp, 'malformed.mpg');
  const { writeFileSync } = await import('node:fs');
  writeFileSync(bad, Buffer.from('synthetic-not-a-program-stream'));
  const malformed = spawnSync(exe, [bad, 'reject'], { encoding: 'utf8', timeout: 120000 });
  assert.equal(malformed.status, 0, malformed.stderr || malformed.stdout || 'malformed stream was not rejected');
  const oversized = spawnSync(exe, [bad, 'oversize'], { encoding: 'utf8', timeout: 120000 });
  assert.equal(oversized.status, 0, oversized.stderr || oversized.stdout || 'oversize input limit failed');
  console.log('Legacy MPEG worker decoder tests passed (synthetic MPEG-1 PS frames/seek, MPEG-2 rejection, malformed and size bounds)');
} finally { rmSync(temp, { recursive: true, force: true }); }
