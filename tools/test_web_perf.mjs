import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('opt-in frame diagnostic distinguishes ScreenFlip timing from rAF callback gaps', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const source = readFileSync(join(root, 'web/site/js/perf.js'), 'utf8');
  const callbacks = [];
  const box = { style: {}, textContent: '' };
  const document = { body: { appendChild() {} }, createElement: () => box, visibilityState: 'visible' };
  const window = {};
  const context = {
    window, document, URLSearchParams, location: { search: '?debugperf=1' },
    requestAnimationFrame: fn => callbacks.push(fn),
    PerformanceObserver: class { observe() {} },
    Float32Array, Array, Math,
  };
  vm.runInNewContext(source, context);
  assert.equal(window.__lr2Perf.enabled, true);
  for (let i = 0; i < 12; i++) window.__lr2Perf.record(100 + i * 16, 1, 15);
  callbacks.shift()(100);
  callbacks.shift()(116);
  callbacks.shift()(132);
  const stats = window.__lr2Perf.getStats();
  assert.equal(stats.frames, 12);
  assert.equal(stats.rafCallbacks, 2);
  assert.equal(stats.avgTotal, 16);
  assert.equal(stats.rafGapMax, 16);
  assert.equal(stats.maxWorkWindow, 0);
  assert.equal(stats.maxWorkLifetime, 0);
  assert.equal(stats.previewYields, 0);
  assert.equal('presentedFrames' in stats, false);
});

test('preview yields do not count as engine frames and lifetime spikes are distinct from the ring window', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const source = readFileSync(join(root, 'web/site/js/perf.js'), 'utf8');
  const box = { style: {}, textContent: '' };
  const window = {};
  const context = {
    window, document: { body: { appendChild() {} }, createElement: () => box, visibilityState: 'visible' },
    URLSearchParams, location: { search: '?debugperf=1' }, requestAnimationFrame() {},
    PerformanceObserver: class { observe() {} }, Float32Array, Array, Math,
  };
  vm.runInNewContext(source, context);
  window.__lr2Perf.record(100, 1, 15, true);
  window.__lr2Perf.record(116, 7, 0, false);
  window.__lr2Perf.record(1200, 1, 15, true);
  const stats = window.__lr2Perf.getStats();
  assert.equal(stats.frames, 2);
  assert.equal(stats.previewYields, 1);
  assert.equal(stats.maxWorkWindow, 1084);
  assert.equal(stats.maxWorkLifetime, 1084);
  assert.equal(stats.documentHidden, false);
});

test('frame timing reset separates selected-preview work from startup', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const source = readFileSync(join(root, 'web/site/js/perf.js'), 'utf8');
  const box = { style: {}, textContent: '' };
  const window = {};
  const context = {
    window, document: { body: { appendChild() {} }, createElement: () => box, visibilityState: 'visible' },
    URLSearchParams, location: { search: '?debugperf=1' }, requestAnimationFrame() {},
    PerformanceObserver: class { observe() {} }, Float32Array, Array, Math,
  };
  vm.runInNewContext(source, context);
  window.__lr2Perf.record(100, 5, 10, true);
  window.__lr2Perf.record(120, 5, 10, true);
  assert.equal(window.__lr2Perf.getStats().frames, 2);
  assert.equal(window.__lr2Perf.getStats().maxWorkLifetime, 5);

  assert.equal(typeof window.__lr2Perf.reset, 'function');
  window.__lr2Perf.reset();
  const reset = window.__lr2Perf.getStats();
  assert.equal(reset.frames, 0);
  assert.equal(reset.maxFrame, 0);
  assert.equal(reset.maxWorkLifetime, 0);
  assert.equal(reset.rafCallbacks, 0);
  assert.equal(reset.longTasksTotal, 0);

  window.__lr2Perf.record(500, 2, 8, true);
  assert.equal(window.__lr2Perf.getStats().frames, 1);
  assert.equal(window.__lr2Perf.getStats().maxFrame, 10);
});
