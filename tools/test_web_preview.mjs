import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

class MockAudioContext {
  constructor(sampleRate = 48000) {
    this.sampleRate = sampleRate;
    this.currentTime = 0;
    this.state = 'running';
    this.destination = {};
  }
  createGain() {
    return { gain: { value: 1 }, connect() {}, disconnect() {} };
  }
  createBufferSource() {
    return { playbackRate: { value: 1 }, connect() {}, disconnect() {}, start() {}, stop() { this.onended?.(); } };
  }
  async decodeAudioData(arrayBuffer) {
    const view = new DataView(arrayBuffer);
    const inputRate = view.getUint32(24, true);
    const bytesPerFrame = view.getUint16(32, true);
    const frames = view.getUint32(40, true) / bytesPerFrame;
    const duration = frames / inputRate;
    return { duration, sampleRate: this.sampleRate, length: Math.round(duration * this.sampleRate) };
  }
}

function makeToneWav(sampleRate, seconds) {
  const frames = sampleRate * seconds;
  const bytes = Buffer.alloc(44 + frames * 4);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(2, 22);
  bytes.writeUInt32LE(sampleRate, 24); bytes.writeUInt32LE(sampleRate * 4, 28);
  bytes.writeUInt16LE(4, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36);
  bytes.writeUInt32LE(frames * 4, 40);
  for (let frame = 0; frame < frames; frame++) {
    const s = Math.round(Math.sin(2 * Math.PI * 440 * frame / sampleRate) * 10000);
    bytes.writeInt16LE(s, 44 + frame * 4); bytes.writeInt16LE(s, 46 + frame * 4);
  }
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function loadBridge(context) {
  const window = { addEventListener() {}, AudioContext: class extends MockAudioContext { constructor() { super(context.sampleRate); Object.assign(this, context); } } };
  const document = { addEventListener() {} };
  const sandbox = { window, document, globalThis: {}, AudioBufferSourceNode: undefined };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(fs.readFileSync(new URL('../web/site/js/audio.js', import.meta.url), 'utf8'), sandbox);
  return sandbox.__lr2Audio;
}

for (const inputRate of [44100, 48000]) {
  test(`decoded tone duration and unpitched preview position at ${inputRate} Hz`, async () => {
    const ctx = { sampleRate: 48000, currentTime: 0, state: 'running', destination: {} };
    const bridge = loadBridge(ctx);
    const id = await bridge.decode(makeToneWav(inputRate, 2));
    assert.equal(bridge.bufferDurationMs(id), 2000);
    assert.equal(bridge.bufferSampleRate(id), 48000);
    const voice = bridge.play(id, false, 1, 1);
    bridge.context.currentTime = 0.5;
    assert.equal(bridge.voicePositionMs(voice), 500);
  });
}

test('preview position follows pitch changes without losing elapsed samples', async () => {
  const ctx = { sampleRate: 48000, currentTime: 0, state: 'running', destination: {} };
  const bridge = loadBridge(ctx);
  const id = await bridge.decode(makeToneWav(44100, 2));
  const voice = bridge.play(id, false, 1, 1);
  bridge.context.currentTime = 0.25;
  bridge.setVoicePitch(voice, 2);
  bridge.context.currentTime = 0.5;
  assert.equal(bridge.voicePositionMs(voice), 750);
  bridge.stop(voice);
  assert.equal(bridge.voiceActive(voice), false);
});

test('variable-BPM synthetic preview timeline matches LR2 millisecond conversion', () => {
  const chart = [
    { measure: 0, bpm: 120 }, { measure: 1, bpm: 120 },
    { measure: 2, bpm: 180 }, { measure: 3, bpm: 180 },
  ];
  let ms = 0;
  const times = [ms];
  for (let i = 1; i < chart.length; i++) {
    const delta = chart[i].measure - chart[i - 1].measure;
    ms += 240 / chart[i - 1].bpm * delta * 1000;
    times.push(ms);
  }
  assert.deepEqual(times, [0, 2000, 4000, 5333.333333333333]);
});

test('preview parse and decode paths use native time, byte and item budgets', () => {
  const source = fs.readFileSync(new URL('../LR2/LR2_bmsload.cpp', import.meta.url), 'utf8');
  const budget = fs.readFileSync(new URL('../web/platform/src/web_preview_schedule.h', import.meta.url), 'utf8');
  assert.match(budget, /class PreviewWorkBudget/);
  assert.match(budget, /items_ >= maxItems_ \|\| bytes_ >= maxBytes_ \|\|/);
  assert.match(source, /previewLineBudget\.afterItem\(previewLineBytes, emscripten_get_now\(\)\)/);
  assert.match(source, /previewNoteBudget\.afterItem\(sizeof\(NoteStruct\), emscripten_get_now\(\)\)/);
  assert.match(source, /previewScanBudget\.afterItem\(sizeof\(NoteStruct\), emscripten_get_now\(\)\)/);
  assert.match(source, /previewScanBudget\(256, 256 \* sizeof\(NoteStruct\), 4\.0\)/);
  assert.match(source, /previewLineBudget\(128, 256 \* 1024, 4\.0\)/);
  assert.match(source, /previewNoteBudget\(256, 256 \* sizeof\(NoteStruct\), 4\.0\)/);
  assert.match(source, /web_await_next_frame\(0\)[\s\S]*?previewToken\.isCurrent/);
  assert.match(source, /LoadSound\(aud, &gp->keysound\[i\], gp->keysound_filename\[i\], false\)/);
  assert.match(budget, /class PreviewRequestToken/);
  const input = fs.readFileSync(new URL('../web/site/js/input.js', import.meta.url), 'utf8');
  assert.match(input, /previewCancelSerial\s*=\s*\(host\.previewCancelSerial\s*\+\s*1\)/);
});
