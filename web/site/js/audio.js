// Web Audio backend for the FMOD compatibility layer (fmod_web.cpp).
//
// Mirrors the FMOD channel group tree and applies the effects used by LR2.
// A voice is an AudioBufferSourceNode -> GainNode -> its group's effects.
(function () {
  'use strict';

  const audio = {
    ctx: null,
    masterGain: null,
    buffers: new Map(), // bufferId -> AudioBuffer
    voices: new Map(), // voiceId -> voice
    groups: new Map(), // groupId -> { id, name, parent, volume, pitch, dspPitch, gain }
    nextBufferId: 1,
    nextVoiceId: 1,
    nextGroupId: 2,
    unlocked: false,
  };
  let activeLegacyAudioWorkers = 0;
  const maxLegacyAudioWorkers = 2;

  function makeGroup(id, name, parent) {
    const g = {
      id,
      name: name || '',
      parent: parent || 0,
      volume: 1.0,
      pitch: 1.0,
      dspPitch: 1.0,
      gain: null,
      dsps: new Map(),
    };
    audio.groups.set(id, g);
    return g;
  }

  function ensureContext() {
    if (audio.ctx) return audio.ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    let ctx;
    try {
      ctx = new AC({ latencyHint: 'interactive' });
    } catch (e) {
      ctx = new AC();
    }
    audio.ctx = ctx;
    audio.masterGain = ctx.createGain();
    audio.masterGain.gain.value = 1.0;
    audio.masterGain.connect(ctx.destination);
    const master = makeGroup(1, 'master', 0);
    master.gain = audio.masterGain;
    return ctx;
  }

  function unlockAudio() {
    const ctx = ensureContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(function () {});
    }
    audio.unlocked = true;
  }
  window.addEventListener('pointerdown', unlockAudio, { capture: true });
  window.addEventListener('keydown', unlockAudio, { capture: true });
  window.addEventListener('touchstart', unlockAudio, { capture: true });

  document.addEventListener('visibilitychange', function () {
    if (!audio.ctx) return;
    if (document.hidden) {
      audio.ctx.suspend().catch(function () {});
    } else if (audio.unlocked) {
      audio.ctx.resume().catch(function () {});
    }
  });

  function groupEffectiveVolume(groupId) {
    let vol = 1.0;
    let g = audio.groups.get(groupId);
    let guard = 0;
    while (g && guard++ < 16) {
      vol *= g.volume;
      if (g.id === 1) break;
      g = audio.groups.get(g.parent);
    }
    return vol;
  }

  function groupEffectivePitch(groupId) {
    let pitch = 1.0;
    let g = audio.groups.get(groupId);
    let guard = 0;
    while (g && guard++ < 16) {
      pitch *= g.pitch * g.dspPitch;
      if (g.id === 1) break;
      g = audio.groups.get(g.parent);
    }
    return pitch;
  }

  function targetGainNode(groupId) {
    const g = audio.groups.get(groupId) || audio.groups.get(1);
    return g ? g.gain : audio.masterGain;
  }

  function connectGroupGraph(g) {
    if (!g || !g.gain || !audio.ctx) return;
    try { g.gain.disconnect(); } catch (e) {}
    // Each DSP output can still hold an external connection from the previous
    // graph. Remove those edges before rebuilding so an inserted or bypassed
    // DSP cannot keep a parallel dry path to its parent.
    for (const dsp of g.dsps.values()) {
      try { dsp.output.disconnect(); } catch (e) {}
    }
    let previous = g.gain;
    for (const dsp of g.dsps.values()) {
      if (!dsp.active || dsp.bypass || dsp.type === 13) continue;
      previous.connect(dsp.input);
      previous = dsp.output;
    }
    if (g.id === 1) {
      previous.connect(audio.ctx.destination);
    } else {
      const parent = audio.groups.get(g.parent) || audio.groups.get(1);
      previous.connect(parent.id === 1 ? audio.masterGain : parent.gain);
    }
  }

  function dbToGain(db) { return Math.pow(10, Math.max(-80, Math.min(20, db)) / 20); }

  function createDspGraph(type) {
    const ctx = audio.ctx;
    const input = ctx.createGain();
    const output = ctx.createGain();
    const nodes = [];
    const params = {};
    const addFilter = (filterType, frequency, q, gain) => {
      const node = ctx.createBiquadFilter();
      node.type = filterType; node.frequency.value = frequency; node.Q.value = q; node.gain.value = gain;
      nodes.push(node); return node;
    };
    if (type === 32) { // FMOD multiband EQ: five bands, one per configured DSP.
      let previous = input;
      for (let i = 0; i < 5; i++) {
        const node = addFilter('peaking', [63, 160, 400, 1000, 2500][i], 1.5, 0);
        previous.connect(node); previous = node;
      }
      previous.connect(output);
      params.bands = nodes;
    } else if (type === 3 || type === 5) {
      const node = addFilter(type === 3 ? 'lowpass' : 'highpass', 1000, 1, 0);
      input.connect(node); node.connect(output); params.filter = node;
    } else if (type === 6) { // Echo with a bounded feedback loop and wet/dry mix.
      const delay = ctx.createDelay(5), feedback = ctx.createGain(), wet = ctx.createGain(), dry = ctx.createGain();
      delay.delayTime.value = 0.25; feedback.gain.value = 0.25; wet.gain.value = 0.25;
      input.connect(dry); dry.connect(output); input.connect(delay); delay.connect(wet); wet.connect(output);
      delay.connect(feedback); feedback.connect(delay);
      nodes.push(delay, feedback, wet, dry); Object.assign(params, { delay, feedback, wet, dry });
    } else if (type === 17) { // Synthetic impulse response keeps reverb entirely local.
      const convolver = ctx.createConvolver(), wet = ctx.createGain(), dry = ctx.createGain();
      const frames = Math.max(1, Math.floor(ctx.sampleRate * 1.5));
      const impulse = ctx.createBuffer(2, frames, ctx.sampleRate);
      let seed = 0x4c5232;
      for (let ch = 0; ch < 2; ch++) {
        const channel = impulse.getChannelData(ch);
        for (let i = 0; i < frames; i++) {
          seed = (seed * 1664525 + 1013904223) >>> 0;
          channel[i] = ((seed / 0xffffffff) * 2 - 1) * Math.pow(1 - i / frames, 3.2);
        }
      }
      convolver.buffer = impulse; wet.gain.value = 0.2;
      input.connect(dry); dry.connect(output); input.connect(convolver); convolver.connect(wet); wet.connect(output);
      nodes.push(convolver, wet, dry); Object.assign(params, { convolver, wet, dry });
    } else if (type === 9) { // Soft-clipped distortion.
      const shaper = ctx.createWaveShaper();
      input.connect(shaper); shaper.connect(output); params.shaper = shaper;
    } else if (type === 8 || type === 14) { // Flange and chorus share a modulated delay.
      const delay = ctx.createDelay(1), lfo = ctx.createOscillator(), depth = ctx.createGain();
      const wet = ctx.createGain(), dry = ctx.createGain();
      delay.delayTime.value = type === 8 ? 0.003 : 0.018; lfo.frequency.value = 0.25; depth.gain.value = 0.002;
      input.connect(dry); dry.connect(output); input.connect(delay); delay.connect(wet); wet.connect(output);
      lfo.connect(depth); depth.connect(delay.delayTime); lfo.start();
      nodes.push(delay, lfo, depth, wet, dry); Object.assign(params, { delay, lfo, depth, wet, dry });
    } else {
      input.connect(output);
    }
    return { type, input, output, nodes, params, values: {} };
  }

  function updateDsp(dsp) {
    const p = dsp.values, type = dsp.type;
    if (dsp.params.bands) {
      const groups = [0, 4, 8, 12, 16];
      for (let i = 0; i < 5; i++) {
        const base = groups[i], node = dsp.params.bands[i];
        const filter = p[base] === undefined ? 9 : p[base];
        node.type = ({ 7: 'lowshelf', 8: 'highshelf', 9: 'peaking', 10: 'bandpass', 11: 'notch', 12: 'allpass', 1: 'lowpass', 4: 'highpass' })[filter] || 'peaking';
        if (p[base + 1] !== undefined) node.frequency.value = Math.max(10, Math.min(audio.ctx.sampleRate * 0.49, p[base + 1]));
        if (p[base + 2] !== undefined) node.Q.value = Math.max(0.1, Math.min(18, p[base + 2]));
        if (p[base + 3] !== undefined) node.gain.value = Math.max(-24, Math.min(24, p[base + 3]));
      }
    } else if (type === 3 || type === 5) {
      const f = dsp.params.filter;
      if (p[0] !== undefined) f.frequency.value = Math.max(10, Math.min(audio.ctx.sampleRate * 0.49, p[0]));
      if (p[1] !== undefined) f.Q.value = Math.max(0.1, Math.min(20, p[1]));
    } else if (type === 6) {
      if (p[0] !== undefined) dsp.params.delay.delayTime.value = Math.max(0.001, Math.min(5, p[0] / 1000));
      if (p[1] !== undefined) dsp.params.feedback.gain.value = Math.max(0, Math.min(0.9, p[1] / 100));
      if (p[2] !== undefined) dsp.params.dry.gain.value = dbToGain(p[2]);
      if (p[3] !== undefined) dsp.params.wet.gain.value = dbToGain(p[3]);
    } else if (type === 17) {
      if (p[0] !== undefined) dsp.params.wet.gain.value = Math.max(0, Math.min(1, (p[0] / 20000) * 0.6));
      if (p[12] !== undefined) dsp.params.wet.gain.value = dbToGain(p[12]);
      if (p[13] !== undefined) dsp.params.dry.gain.value = dbToGain(p[13]);
    } else if (type === 9) {
      const amount = Math.max(0, Math.min(1, (p[0] || 0) * 0.01));
      const curve = new Float32Array(2048), k = 1 + amount * 80;
      for (let i = 0; i < curve.length; i++) { const x = i * 2 / (curve.length - 1) - 1; curve[i] = Math.tanh(k * x) / Math.tanh(k); }
      dsp.params.shaper.curve = curve;
    } else if (type === 8 || type === 14) {
      const q = dsp.params;
      const rate = type === 8 ? p[2] : p[1], depth = type === 8 ? p[1] : p[2];
      if (rate !== undefined) q.lfo.frequency.value = Math.max(0.01, Math.min(20, rate));
      if (depth !== undefined) q.depth.gain.value = Math.max(0.0001, Math.min(0.02, depth * (type === 8 ? 0.01 : 0.0001)));
      if (p[0] !== undefined) q.wet.gain.value = Math.max(0, Math.min(1, p[0] / 100));
    }
  }

  function refreshGroupGains() {
    for (const g of audio.groups.values()) {
      if (g.id === 1) continue;
      g.gain.gain.value = g.volume;
    }
    for (const v of audio.voices.values()) {
      if (!v.active) continue;
      v.gain.gain.value = v.volume;
      setVoicePlaybackRate(v, v.pitch * groupEffectivePitch(v.groupId));
    }
  }

  // Keep FMOD's source-position clock in samples played, not just wall time.
  // WebAudio advances an AudioBufferSourceNode at playbackRate, and a group
  // pitch change can happen while a voice is running.
  function advanceVoicePosition(v, now) {
    if (now === undefined) now = audio.ctx ? audio.ctx.currentTime : v.positionTime;
    if (v.active && now > v.positionTime) {
      v.positionMs += (now - v.positionTime) * 1000.0 * v.playbackRate;
    }
    v.positionTime = now;
    return v.positionMs;
  }

  function setVoicePlaybackRate(v, rate) {
    const bounded = Math.max(0.05, Math.min(8.0, rate));
    if (v.playbackRate !== bounded) advanceVoicePosition(v);
    v.playbackRate = bounded;
    if (v.source) {
      try { v.source.playbackRate.value = bounded; } catch (e) {}
    }
  }

  // ------------------------------------------------------------------
  // JS bridge API consumed by fmod_web.cpp
  // ------------------------------------------------------------------
  const bridge = {
    init() {
      const ctx = ensureContext();
      if (!ctx) return false;
      if (ctx.state === 'suspended') ctx.resume().catch(function () {});
      return true;
    },

    close() {
      for (const v of audio.voices.values()) {
        try { v.source && v.source.stop(); } catch (e) {}
        v.active = false;
      }
      audio.voices.clear();
      for (const b of audio.buffers.values()) {
        try { b.ctx = null; } catch (e) {}
      }
      audio.buffers.clear();
    },

    async decode(arrayBuffer) {
      const ctx = ensureContext();
      if (!ctx) return -1;
      let copy = arrayBuffer;
      // decodeAudioData detaches the input buffer in some browsers; pass a copy
      // so callers can safely reuse their data.
      try {
        copy = arrayBuffer.slice(0);
      } catch (e) {}
      let decoded;
      try {
        decoded = await ctx.decodeAudioData(copy);
      } catch (e) {
        // Safari/older browsers may reject a locally provided codec that the
        // bundled, LGPL-only FFmpeg worker can decode. Never send file bytes
        // off-device; the dedicated worker returns bounded PCM only.
        const fallback = await decodeLegacyAudio(arrayBuffer);
        if (!fallback) return -1;
        return bridge.decodePcm(fallback.samples, fallback.frames, fallback.channels, fallback.sampleRate);
      }
      const id = audio.nextBufferId++;
      audio.buffers.set(id, decoded);
      return id;
    },

    async decodePcm(interleaved, frames, channels, sampleRate) {
      const ctx = ensureContext();
      if (!ctx || !interleaved || !Number.isInteger(frames) || frames < 1 || frames > 8 * 1024 * 1024 ||
          !Number.isInteger(channels) || channels < 1 || channels > 2 || !Number.isInteger(sampleRate) ||
          sampleRate < 8000 || sampleRate > 96000 || interleaved.length < frames * channels) return -1;
      let decoded;
      try {
        decoded = ctx.createBuffer(channels, frames, sampleRate);
        for (let base = 0; base < frames; base += 32768) {
          const end = Math.min(frames, base + 32768);
          for (let ch = 0; ch < channels; ch++) {
            const dst = decoded.getChannelData(ch);
            for (let frame = base, src = base * channels + ch; frame < end; frame++, src += channels) dst[frame] = interleaved[src];
          }
          if (end < frames) await new Promise((resolve) => setTimeout(resolve, 0));
        }
      } catch (e) { return -1; }
      const id = audio.nextBufferId++;
      audio.buffers.set(id, decoded);
      return id;
    },

    bufferDurationMs(bufferId) {
      const buf = audio.buffers.get(bufferId);
      return buf ? buf.duration * 1000.0 : 0.0;
    },

    bufferSampleRate(bufferId) {
      const buf = audio.buffers.get(bufferId);
      return buf ? buf.sampleRate : (audio.ctx ? audio.ctx.sampleRate : 44100);
    },

    bufferChannels(bufferId) {
      const buf = audio.buffers.get(bufferId);
      return buf ? buf.numberOfChannels : 2;
    },

    release(bufferId) {
      for (const v of audio.voices.values()) {
        if (v.bufferId === bufferId) {
          bridge.stop(v.id);
        }
      }
      audio.buffers.delete(bufferId);
    },

    play(bufferId, loop, volume, groupId) {
      const ctx = ensureContext();
      if (!ctx) return -1;
      const buf = audio.buffers.get(bufferId);
      if (!buf) return -1;
      const gid = audio.groups.has(groupId) ? groupId : 1;
      const source = ctx.createBufferSource();
      source.buffer = buf;
      source.loop = !!loop;
      const gain = ctx.createGain();
      gain.gain.value = (volume === undefined ? 1.0 : volume);
      source.connect(gain);
      gain.connect(targetGainNode(gid));
      const id = audio.nextVoiceId++;
      const voice = {
        id,
        bufferId,
        source,
        gain,
        groupId: gid,
        volume: volume === undefined ? 1.0 : volume,
        pitch: 1.0,
        loop: !!loop,
        startTime: ctx.currentTime,
        positionTime: ctx.currentTime,
        positionMs: 0.0,
        playbackRate: Math.max(0.05, Math.min(8.0, groupEffectivePitch(gid))),
        endTime: null,
        duration: buf.duration,
        active: true,
      };
      source.onended = function () {
        if (voice.active && !voice.loop) {
          advanceVoicePosition(voice);
          voice.active = false;
          voice.endTime = ctx.currentTime;
        }
      };
      source.playbackRate.value = voice.playbackRate;
      audio.voices.set(id, voice);
      try {
        source.start(0);
      } catch (e) {
        source.start();
      }
      return id;
    },

    stop(voiceId) {
      const v = audio.voices.get(voiceId);
      if (!v) return;
      v.active = false;
      try { v.source.stop(); } catch (e) {}
      try { v.gain.disconnect(); } catch (e) {}
      try { v.source.disconnect(); } catch (e) {}
      audio.voices.delete(voiceId);
    },

    voiceActive(voiceId) {
      const v = audio.voices.get(voiceId);
      return !!(v && v.active);
    },

    voicePositionMs(voiceId) {
      const v = audio.voices.get(voiceId);
      if (!v) return 0.0;
      const ctx = audio.ctx;
      if (!ctx) return 0.0;
      let elapsed = advanceVoicePosition(v, ctx.currentTime) / 1000.0;
      if (v.loop && v.duration > 0) {
        elapsed = elapsed % v.duration;
      }
      return elapsed * 1000.0;
    },

    setVoiceVolume(voiceId, volume) {
      const v = audio.voices.get(voiceId);
      if (!v) return;
      v.volume = volume;
      v.gain.gain.value = volume;
    },

    setVoicePitch(voiceId, pitch) {
      const v = audio.voices.get(voiceId);
      if (!v) return;
      v.pitch = pitch;
      const p = pitch * groupEffectivePitch(v.groupId);
      setVoicePlaybackRate(v, p);
    },

    setVoiceGroup(voiceId, groupId) {
      const v = audio.voices.get(voiceId);
      if (!v) return;
      const gid = audio.groups.has(groupId) ? groupId : 1;
      v.groupId = gid;
      try {
        v.gain.disconnect();
        v.gain.connect(targetGainNode(gid));
      } catch (e) {}
      v.gain.gain.value = v.volume;
      setVoicePlaybackRate(v, v.pitch * groupEffectivePitch(gid));
    },

    createGroup(name) {
      const ctx = ensureContext();
      if (!ctx) return 1;
      const id = audio.nextGroupId++;
      const g = makeGroup(id, name, 1);
      g.gain = ctx.createGain();
      g.gain.gain.value = 1.0;
      connectGroupGraph(g);
      return id;
    },

    setGroupParent(childId, parentId) {
      const g = audio.groups.get(childId);
      if (!g) return;
      const parent = audio.groups.get(parentId) || audio.groups.get(1);
      g.parent = parent.id;
      connectGroupGraph(g);
      refreshGroupGains();
    },

    setGroupVolume(groupId, volume) {
      const g = audio.groups.get(groupId);
      if (!g || !g.gain) return;
      g.volume = volume;
      refreshGroupGains();
    },

    setGroupPitch(groupId, pitch) {
      const g = audio.groups.get(groupId);
      if (!g) return;
      g.pitch = pitch;
      refreshGroupGains();
    },

    setGroupDspPitch(groupId, pitch) {
      const g = audio.groups.get(groupId);
      if (!g) return;
      g.dspPitch = pitch;
      refreshGroupGains();
    },

    attachDsp(groupId, dspId, type, active, bypass) {
      const g = audio.groups.get(groupId);
      if (!g || !audio.ctx) return;
      const dsp = createDspGraph(type);
      dsp.id = dspId; dsp.active = !!active; dsp.bypass = !!bypass;
      g.dsps.set(dspId, dsp);
      connectGroupGraph(g);
      return dsp;
    },

    removeDsp(groupId, dspId) {
      const g = audio.groups.get(groupId);
      if (!g) return;
      const dsp = g.dsps.get(dspId);
      if (dsp) {
        for (const node of dsp.nodes) {
          try { node.stop && node.stop(); } catch (e) {}
          try { node.disconnect(); } catch (e) {}
        }
        try { dsp.input.disconnect(); dsp.output.disconnect(); } catch (e) {}
        g.dsps.delete(dspId);
      }
      connectGroupGraph(g);
    },

    setDspState(dspId, active, bypass) {
      for (const g of audio.groups.values()) {
        const dsp = g.dsps.get(dspId);
        if (!dsp) continue;
        dsp.active = !!active; dsp.bypass = !!bypass;
        connectGroupGraph(g);
        return;
      }
    },

    setDspParameter(dspId, index, value) {
      for (const g of audio.groups.values()) {
        const dsp = g.dsps.get(dspId);
        if (!dsp) continue;
        dsp.values[index] = value;
        updateDsp(dsp);
        return;
      }
    },

    stopGroup(groupId) {
      for (const v of Array.from(audio.voices.values())) {
        let g = audio.groups.get(v.groupId);
        let guard = 0;
        while (g && guard++ < 16) {
          if (g.id === groupId) {
            bridge.stop(v.id);
            break;
          }
          if (g.id === 1) break;
          g = audio.groups.get(g.parent);
        }
      }
    },

    // Helpers for the browser UI.
    resume() { unlockAudio(); },
    // Read-only runtime evidence used by the native WebGL smoke runner. It
    // exposes timing and metadata only, never audio samples or file contents.
    inspectState() {
      return {
        state: audio.ctx ? audio.ctx.state : 'none',
        buffers: Array.from(audio.buffers, ([id, buffer]) => ({
          id, durationMs: buffer.duration * 1000, sampleRate: buffer.sampleRate,
          channels: buffer.numberOfChannels,
        })),
        voices: Array.from(audio.voices.values(), voice => ({
          id: voice.id, bufferId: voice.bufferId, groupId: voice.groupId,
          group: (audio.groups.get(voice.groupId) || {}).name || '',
          active: !!voice.active, loop: !!voice.loop, durationMs: voice.duration * 1000,
          positionMs: bridge.voicePositionMs(voice.id), playbackRate: voice.playbackRate,
        })),
        groups: Array.from(audio.groups.values(), group => ({ id: group.id, name: group.name,
          effects: Array.from(group.dsps.values(), dsp => ({ id: dsp.id, type: dsp.type, active: dsp.active,
            bypass: dsp.bypass, parameters: Object.assign({}, dsp.values) })) })),
      };
    },
    get state() { return audio.ctx ? audio.ctx.state : 'none'; },
    get context() { return audio.ctx; },
  };

  async function decodeLegacyAudio(arrayBuffer) {
    if (!window.Worker || !window.URL || !document.baseURI) return null;
    if (activeLegacyAudioWorkers >= maxLegacyAudioWorkers) return null;
    let worker;
    try {
      worker = new Worker(new URL('js/legacy_audio_worker.js?v=0.9.5', document.baseURI));
    } catch (e) { return null; }
    activeLegacyAudioWorkers++;
    const copy = arrayBuffer.slice(0);
    return new Promise(resolve => {
      let settled = false;
      const finish = value => {
        if (settled) return;
        settled = true;
        activeLegacyAudioWorkers--;
        clearTimeout(timer);
        worker.terminate();
        resolve(value);
      };
      const timer = setTimeout(() => finish(null), 45000);
      worker.onmessage = event => {
        const msg = event.data || {};
        if (msg.type === 'error') {
          console.warn('[fmod_web] local compressed-audio fallback failed: ' + msg.error);
          finish(null);
        } else if (msg.type === 'decoded' && msg.samples instanceof ArrayBuffer) {
          finish({ samples: new Float32Array(msg.samples), frames: msg.frames, channels: msg.channels, sampleRate: msg.sampleRate });
        }
      };
      worker.onerror = event => {
        console.warn('[fmod_web] local compressed-audio worker failed', event.message || event);
        finish(null);
      };
      worker.postMessage({ type: 'decode', generation: 1, bytes: copy }, [copy]);
    });
  }

  globalThis.__lr2Audio = bridge;
  globalThis.__lr2AudioBridge = bridge;
})();
