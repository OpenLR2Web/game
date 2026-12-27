// Performance measurement helper for OpenLR2 Web.
// Activate with ?debugperf=1 (or ?perf=1) in the URL. Shows an overlay with
// per-frame times and long-task counts. The engine's ScreenFlip path calls
// window.__lr2Perf.record(t0, presentMs, vsyncMs) for each frame.
(function () {
  'use strict';
  const params = new URLSearchParams(location.search);
  const on = params.has('debugperf') || params.has('perf');
  if (!on) {
    window.__lr2Perf = { record: function () {}, enabled: false };
    return;
  }
  const box = document.createElement('div');
  box.id = 'lr2-perf';
  box.style.cssText = 'position:fixed;top:8px;right:8px;z-index:9999;background:rgba(0,0,0,.75);color:#0f0;font:11px/1.3 monospace;padding:6px 8px;border-radius:4px;white-space:pre;pointer-events:none;';
  document.body.appendChild(box);

  const frames = [];
  const MAX = 240;
  const longTaskTimes = [];
  let maxFrame = 0;
  let lastT2 = 0;
  let maxWork = 0;

  try {
    const po = new PerformanceObserver(function (list) {
      for (const e of list.getEntries()) {
        if (e.duration >= 50) longTaskTimes.push({ start: e.startTime, dur: e.duration });
      }
    });
    po.observe({ entryTypes: ['longtask'] });
  } catch (e) {}

  function recentLongTasks(t2) {
    // Count tasks overlapping the measured frame window, including a task that
    // began just before its first frame was recorded.
    const oldest = frames.length ? frames[0].start : t2;
    let c = 0;
    for (const lt of longTaskTimes) if (lt.start <= t2 && lt.start + lt.dur >= oldest) c++;
    return c;
  }

  function record(t0, presentMs, vsyncMs) {
    const t2 = t0 + presentMs + vsyncMs;
    const workMs = lastT2 ? t0 - lastT2 : 0;
    const start = lastT2 || t0;
    lastT2 = t2;
    const totalMs = workMs + presentMs + vsyncMs;
    frames.push({ start: start, work: workMs, present: presentMs, vsync: vsyncMs, total: totalMs });
    if (frames.length > MAX) frames.shift();
    if (totalMs > maxFrame) maxFrame = totalMs;
    if (workMs > maxWork) maxWork = workMs;

    const n = frames.length;
    const avgWork = frames.reduce(function (a, f) { return a + f.work; }, 0) / n;
    const avgPresent = frames.reduce(function (a, f) { return a + f.present; }, 0) / n;
    const avgVsync = frames.reduce(function (a, f) { return a + f.vsync; }, 0) / n;
    const avgTotal = frames.reduce(function (a, f) { return a + f.total; }, 0) / n;
    const sorted = frames.map(function (f) { return f.work; }).sort(function (a, b) { return a - b; });
    const p95Work = sorted[Math.max(0, Math.ceil(n * 0.95) - 1)] || 0;
    const lt = recentLongTasks(t2);
    const fps = totalMs > 0 ? 1000 / totalMs : 0;
    const avgFps = avgTotal > 0 ? 1000 / avgTotal : 0;
    box.textContent =
      'fps: ' + fps.toFixed(0) + ' (avg ' + avgFps.toFixed(0) + ')\n' +
      'frames: ' + n + '\n' +
      'work: ' + workMs.toFixed(1) + ' (avg ' + avgWork.toFixed(1) + ', p95 ' + p95Work.toFixed(1) + ', max ' + maxWork.toFixed(1) + ')\n' +
      'present: ' + presentMs.toFixed(1) + ' (avg ' + avgPresent.toFixed(1) + ')\n' +
      'vsync: ' + vsyncMs.toFixed(1) + ' (avg ' + avgVsync.toFixed(1) + ')\n' +
      'total: ' + totalMs.toFixed(1) + ' (max ' + maxFrame.toFixed(1) + ')\n' +
      'long tasks(>=50ms) in window: ' + lt + ' (total ' + longTaskTimes.length + ')';
  }

  window.__lr2Perf = {
    record: record,
    enabled: true,
    getStats: function () {
      const n = frames.length;
      if (!n) return null;
      const avg = function (k) { return frames.reduce(function (a, f) { return a + f[k]; }, 0) / n; };
      const t2 = lastT2;
      return {
        frames: n,
        avgWork: avg('work'),
        avgPresent: avg('present'),
        avgVsync: avg('vsync'),
        avgTotal: avg('total'),
        maxFrame: maxFrame,
        maxWork: maxWork,
        longTasksTotal: longTaskTimes.length,
        longTasksRecent: recentLongTasks(t2)
      };
    }
  };
})();
