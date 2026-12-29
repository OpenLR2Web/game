// Opt-in browser frame/work diagnostic. Activate with ?debugperf=1 or ?perf=1.
// ScreenFlip timings describe engine work and its rAF wait; the rAF callback gap
// is a browser scheduling signal, not proof that the compositor displayed pixels.
(function () {
  'use strict';
  const on = new URLSearchParams(location.search).has('debugperf') || new URLSearchParams(location.search).has('perf');
  if (!on) {
    window.__lr2Perf = { record: function () {}, enabled: false };
    return;
  }
  const box = document.createElement('div');
  box.id = 'lr2-perf';
  box.style.cssText = 'position:fixed;top:8px;right:8px;z-index:9999;background:rgba(0,0,0,.75);color:#0f0;font:11px/1.3 monospace;padding:6px 8px;border-radius:4px;white-space:pre;pointer-events:none;';
  document.body.appendChild(box);

  const MAX = 240;
  const work = new Float32Array(MAX), present = new Float32Array(MAX), vsync = new Float32Array(MAX), total = new Float32Array(MAX);
  const rafGap = new Float32Array(MAX);
  const longTasks = [];
  let count = 0, cursor = 0, lastT2 = 0, maxFrame = 0, maxWork = 0, maxWorkAt = 0, longTaskTotal = 0;
  let previewYields = 0;
  let rafCount = 0, rafCursor = 0, lastRaf = 0, lastOverlay = 0;
  try {
    const po = new PerformanceObserver(list => {
      for (const e of list.getEntries()) if (e.duration >= 50) {
        longTaskTotal++;
        longTasks.push({ start: e.startTime, dur: e.duration });
      }
      while (longTasks.length > 100) longTasks.shift();
    });
    po.observe({ entryTypes: ['longtask'] });
  } catch (e) {}

  function recentLongTasks(t2) {
    const oldest = count ? lastT2 - 4000 : t2;
    let n = 0;
    for (const lt of longTasks) if (lt.start <= t2 && lt.start + lt.dur >= oldest) n++;
    return n;
  }
  function average(values, n) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += values[i];
    return n ? sum / n : 0;
  }
  function percentile(values, n, p) {
    if (!n) return 0;
    const copy = Array.from(values.subarray(0, n)).sort((a, b) => a - b);
    return copy[Math.min(n - 1, Math.ceil(n * p) - 1)] || 0;
  }
  function stats() {
    const n = count;
    const order = new Float32Array(n);
    for (let i = 0; i < n; i++) order[i] = work[(cursor - n + i + MAX) % MAX];
    const gaps = new Float32Array(rafCount);
    for (let i = 0; i < rafCount; i++) gaps[i] = rafGap[(rafCursor - rafCount + i + MAX) % MAX];
    return {
      frames: n,
      avgWork: average(work, n), avgPresent: average(present, n), avgVsync: average(vsync, n), avgTotal: average(total, n),
      p95Work: percentile(order, n, .95), maxFrame,
      maxWorkWindow: order.length ? Math.max(...order) : 0,
      maxWorkLifetime: maxWork, maxWorkAgeMs: maxWorkAt ? Math.max(0, lastT2 - maxWorkAt) : 0,
      previewYields, documentHidden: document.visibilityState === 'hidden',
      rafCallbacks: rafCount, rafGapP95: percentile(gaps, rafCount, .95), rafGapMax: gaps.length ? Math.max(...gaps) : 0,
      longTasksTotal: longTaskTotal, longTasksRecent: recentLongTasks(lastT2)
    };
  }
  function reset() {
    count = 0;
    cursor = 0;
    lastT2 = 0;
    maxFrame = 0;
    maxWork = 0;
    maxWorkAt = 0;
    longTaskTotal = 0;
    longTasks.length = 0;
    previewYields = 0;
    rafCount = 0;
    rafCursor = 0;
    lastRaf = 0;
    lastOverlay = 0;
  }
  function render(now) {
    if (now - lastOverlay < 500) return;
    lastOverlay = now;
    const s = stats();
    box.textContent = 'engine avg rate: ' + (s.avgTotal > 0 ? (1000 / s.avgTotal).toFixed(0) : '—') + ' /s (ScreenFlip timing)\n' +
      'rAF callback rate: ' + (s.rafCallbacks && s.rafGapP95 > 0 ? (1000 / average(rafGap, rafCount)).toFixed(0) : '—') + ' /s\n' +
      'engine frames: ' + s.frames + '\n' +
      'work p95/window max: ' + s.p95Work.toFixed(1) + ' / ' + s.maxWorkWindow.toFixed(1) + ' ms\n' +
      'work lifetime max/age: ' + s.maxWorkLifetime.toFixed(1) + ' / ' + (s.maxWorkAgeMs / 1000).toFixed(1) + ' s' + (s.documentHidden ? ' (hidden)' : '') + '\n' +
      'present avg: ' + s.avgPresent.toFixed(1) + ' ms; rAF wait avg: ' + s.avgVsync.toFixed(1) + ' ms\n' +
      'rAF callback gap p95/max: ' + s.rafGapP95.toFixed(1) + ' / ' + s.rafGapMax.toFixed(1) + ' ms\n' +
      'long tasks >=50ms in window: ' + s.longTasksRecent;
  }
  function raf(now) {
    if (lastRaf) {
      rafGap[rafCursor] = now - lastRaf;
      rafCursor = (rafCursor + 1) % MAX;
      if (rafCount < MAX) rafCount++;
    }
    lastRaf = now;
    render(now);
    requestAnimationFrame(raf);
  }
  requestAnimationFrame(raf);

  function record(t0, presentMs, vsyncMs, isScreenFlip) {
    if (isScreenFlip === false) { previewYields++; return; }
    const t2 = t0 + presentMs + vsyncMs;
    const workMs = lastT2 ? t0 - lastT2 : 0;
    const totalMs = workMs + presentMs + vsyncMs;
    work[cursor] = workMs; present[cursor] = presentMs; vsync[cursor] = vsyncMs; total[cursor] = totalMs;
    cursor = (cursor + 1) % MAX;
    if (count < MAX) count++;
    lastT2 = t2;
    if (totalMs > maxFrame) maxFrame = totalMs;
    if (workMs > maxWork) { maxWork = workMs; maxWorkAt = t2; }
  }
  window.__lr2Perf = { record, enabled: true, getStats: stats, reset };
})();
