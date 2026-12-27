import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = path => fs.readFileSync(new URL(path, import.meta.url), 'utf8');

test('native Linux #CUSTOMFILE options include BGM directories', () => {
  const skin = source('../LR2/LR2_skinmanage.cpp');
  assert.match(skin, /if\s*\(is_directory\s*\|\|\s*fName\.right\(3\)\.isDiff\("txt"\)\)/);
  assert.match(skin, /if\s*\(!is_directory\)\s*fName\.nullAtPos/);
});

test('native soundset paths normalize before matching BGM wildcard', () => {
  const audio = source('../LR2/LR2_audio.cpp');
  const start = audio.indexOf('else if (fBuf.left(11).isSame("#CUSTOMFILE"))');
  const normalize = audio.indexOf('adjust_input_filepath(csv.str[1]);', start);
  const match = audio.indexOf('wildStr[i].isSame', start);
  assert.ok(start >= 0 && normalize > start && match > normalize);
});

test('native BGM resolution uses the saved custom folder without random fallback', () => {
  const audio = source('../LR2/LR2_audio.cpp');
  const start = audio.indexOf('else if (fBuf.left(11).isSame("#CUSTOMFILE"))');
  const end = audio.indexOf('adjust_input_filepath(csv.str[1]); // TODO: move up?', start);
  const resolve = audio.slice(start, end);
  assert.match(resolve, /wildCFilename\[i\]\.isDiff\("RANDOM"\)/);
  assert.match(resolve, /wildCFilename\[i\]\.isDiff\("ERROR"\)/);
  assert.match(resolve, /csv\.str\[1\]\.replace\("\*", wildCFilename\[i\]\)/);
});

test('native skin custom selection persists through config save and load', () => {
  const config = source('../LR2/LR2_configsave.cpp');
  assert.match(config, /sku->customize_value\[i\]\s*=\s*atol\(/);
  assert.match(config, /WriteXML_Tab2Int\(pFile,\s*"config_0",\s*sku->customize_value\[0\]\)/);
});
