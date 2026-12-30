// Browser input adapter for OpenLR2.
//
// Exposes globalThis.__lr2Host, which the Emscripten DxLib compatibility layer
// polls through js_poll_host_input()/js_poll_text_events(). Key states use
// DxLib 3.25a key codes (DirectInput scan codes, plus 0xC7-0xD3 for the
// navigation keys) so that the original LR2 key configuration applies
// unchanged.
(function () {
  'use strict';

  const host = {
    keys: new Uint8Array(256),
    latched: new Uint8Array(256),
    mouseX: 0,
    mouseY: 0,
    buttons: 0,
    wheel: 0,
    active: 1,
    view: { x: 0, y: 0, w: 640, h: 480 },
    pads: [null, null, null, null],
    textEvents: [],
    imeComposing: false,
    imeComposition: '',
    displayHz: 60,
    inputBlocked: false,
    previewCancelSerial: 0,
  };
  globalThis.__lr2Host = host;

  // KeyboardEvent.code -> DxLib key code table (physical layout, US scan codes).
  const CODE_MAP = {
    Escape: 0x01,
    Digit1: 0x02, Digit2: 0x03, Digit3: 0x04, Digit4: 0x05, Digit5: 0x06,
    Digit6: 0x07, Digit7: 0x08, Digit8: 0x09, Digit9: 0x0a, Digit0: 0x0b,
    Minus: 0x0c, Equal: 0x0d, Backspace: 0x0e, Tab: 0x0f,
    KeyQ: 0x10, KeyW: 0x11, KeyE: 0x12, KeyR: 0x13, KeyT: 0x14,
    KeyY: 0x15, KeyU: 0x16, KeyI: 0x17, KeyO: 0x18, KeyP: 0x19,
    BracketLeft: 0x1a, BracketRight: 0x1b, Enter: 0x1c, ControlLeft: 0x1d,
    KeyA: 0x1e, KeyS: 0x1f, KeyD: 0x20, KeyF: 0x21, KeyG: 0x22,
    KeyH: 0x23, KeyJ: 0x24, KeyK: 0x25, KeyL: 0x26,
    Semicolon: 0x27, Quote: 0x28, Backquote: 0x29, ShiftLeft: 0x2a, Backslash: 0x2b,
    KeyZ: 0x2c, KeyX: 0x2d, KeyC: 0x2e, KeyV: 0x2f, KeyB: 0x30,
    KeyN: 0x31, KeyM: 0x32, Comma: 0x33, Period: 0x34, Slash: 0x35,
    ShiftRight: 0x36, NumpadMultiply: 0x37, AltLeft: 0x38, Space: 0x39,
    CapsLock: 0x3a,
    F1: 0x3b, F2: 0x3c, F3: 0x3d, F4: 0x3e, F5: 0x3f,
    F6: 0x40, F7: 0x41, F8: 0x42, F9: 0x43, F10: 0x44,
    NumLock: 0x45, ScrollLock: 0x46,
    Numpad7: 0x47, Numpad8: 0x48, Numpad9: 0x49, NumpadSubtract: 0x4a,
    Numpad4: 0x4b, Numpad5: 0x4c, Numpad6: 0x4d, NumpadAdd: 0x4e,
    Numpad1: 0x4f, Numpad2: 0x50, Numpad3: 0x51, Numpad0: 0x52, NumpadDecimal: 0x53,
    IntlRo: 0x73, IntlYen: 0x7d,
    NumpadEnter: 0x9c, ControlRight: 0x9d,
    NumpadDivide: 0xb5, PrintScreen: 0xb7, AltRight: 0xb8,
    Pause: 0xc5,
    Home: 0xc7, ArrowUp: 0xc8, PageUp: 0xc9,
    ArrowLeft: 0xcb, ArrowRight: 0xcd,
    End: 0xcf, ArrowDown: 0xd0, PageDown: 0xd1,
    Insert: 0xd2, Delete: 0xd3,
    MetaLeft: 0xdb, MetaRight: 0xdc, ContextMenu: 0xdd,
    F11: 0x57, F12: 0x58,
  };

  globalThis.__lr2HostResetKeys = function () {
    host.keys.fill(0);
    host.latched.fill(0);
    host.buttons = 0;
    host.wheel = 0;
    host.textEvents.length = 0;
    host.imeComposing = false;
    host.imeComposition = '';
  };
  globalThis.__lr2HostResetKeys();

  function setKey(code, down) {
    if (!code) return;
    if (down) {
      if (host.keys[code] === 0) host.keyDown(code);
      host.keys[code] = 1;
      host.latched[code] = 1;
    } else {
      host.keys[code] = 0;
    }
  }
  host.keyDown = function () {};

  window.addEventListener('compositionstart', function () {
    host.imeComposing = true;
    host.imeComposition = '';
  });
  window.addEventListener('compositionupdate', function (ev) {
    host.imeComposing = true;
    host.imeComposition = String(ev.data || '');
  });
  window.addEventListener('compositionend', function (ev) {
    const committed = String(ev.data || '');
    host.imeComposing = false;
    host.imeComposition = '';
    if (committed) host.textEvents.push({ t: 'c', s: committed });
  });

  window.addEventListener('keydown', function (ev) {
    if (host.inputBlocked) return;
    const target = ev.target;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return;
    const composing = !!ev.isComposing || host.imeComposing;
    const code = composing ? 0 : (CODE_MAP[ev.code] || (ev.keyCode === 144 ? 0x45 : ev.keyCode === 19 ? 0xc5 : 0));
    // F11 is left to the browser/fullscreen button; avoid capturing it for LR2.
    if (ev.code === 'F11') return;
    if (code) {
      host.previewCancelSerial = (host.previewCancelSerial + 1) >>> 0;
      setKey(code, true);
      // Navigation keys must not scroll the page while LR2 is focused.
      if (ev.code.startsWith('Arrow') || ev.code === 'Space' || ev.code === 'Tab' ||
          ev.code === 'PageUp' || ev.code === 'PageDown' || ev.code === 'Home' || ev.code === 'End') {
        ev.preventDefault();
      }
      if (ev.code === 'Backspace' || ev.code === 'F5') ev.preventDefault();
    }
    // Text input events for LR2's MakeKeyInput fields.
    if (!composing && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      const textKey = ev.key;
      if (textKey && textKey.length === 1) {
        host.textEvents.push({ t: 'c', s: textKey });
      } else if (ev.key === 'Enter') {
        host.textEvents.push({ t: 'k', c: 13 });
      } else if (ev.key === 'Escape') {
        host.textEvents.push({ t: 'k', c: 27 });
      } else if (ev.key === 'Backspace') {
        host.textEvents.push({ t: 'k', c: 8 });
      } else if (ev.key === 'Delete') {
        host.textEvents.push({ t: 'k', c: 46 });
      } else if (ev.key === 'ArrowLeft') {
        host.textEvents.push({ t: 'k', c: 37 });
      } else if (ev.key === 'ArrowRight') {
        host.textEvents.push({ t: 'k', c: 39 });
      }
    }
    if (ev.repeat && code) {
      // Key repeat only affects text input, not LR2 held state.
    }
  }, { passive: false });

  window.addEventListener('keyup', function (ev) {
    const code = CODE_MAP[ev.code] || (ev.keyCode === 144 ? 0x45 : ev.keyCode === 19 ? 0xc5 : 0);
    if (code) setKey(code, false);
  });
  window.addEventListener('blur', function () {
    host.keys.fill(0);
    host.buttons = 0;
    host.active = 0;
  });
  window.addEventListener('focus', function () {
    host.active = document.hidden ? 0 : 1;
  });
  document.addEventListener('visibilitychange', function () {
    host.active = document.hidden ? 0 : 1;
    if (document.hidden) {
      host.keys.fill(0);
      host.buttons = 0;
    }
  });

  // ---------------------------------------------------------------------
  // Mouse
  // ---------------------------------------------------------------------
  let canvasEl = null;
  function setCanvas(el) {
    canvasEl = el;
    if (!el) return;
    el.addEventListener('mousemove', onMouseMove);
    el.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mouseup', onMouseUp);
    el.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    el.addEventListener('wheel', onWheel, { passive: false });
  }

  function updateMouseFromEvent(ev) {
    if (!canvasEl) return;
    const rect = canvasEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const cw = canvasEl.width || 640;
    const ch = canvasEl.height || 480;
    // Convert client coordinates into backbuffer pixels, then into LR2's
    // logical 640x480 skin coordinate space using the letterboxed view rect.
    const bx = (ev.clientX - rect.left) * (cw / rect.width);
    const by = (ev.clientY - rect.top) * (ch / rect.height);
    const v = host.view;
    const vw = v && v.w > 0 ? v.w : cw;
    const vh = v && v.h > 0 ? v.h : ch;
    const vx = v ? v.x : 0;
    const vy = v ? v.y : 0;
    const lx = (bx - vx) / vw * 640;
    const ly = (by - vy) / vh * 480;
    host.mouseX = Math.round(lx);
    host.mouseY = Math.round(ly);
  }

  function onMouseMove(ev) {
    if (host.inputBlocked) return;
    updateMouseFromEvent(ev);
  }
  function onMouseDown(ev) {
    if (host.inputBlocked) return;
    host.previewCancelSerial = (host.previewCancelSerial + 1) >>> 0;
    if (canvasEl) canvasEl.focus();
    updateMouseFromEvent(ev);
    if (ev.button === 0) host.buttons |= 1;
    else if (ev.button === 2) host.buttons |= 2;
    else if (ev.button === 1) { host.buttons |= 4; ev.preventDefault(); }
    ev.preventDefault();
  }
  function onMouseUp(ev) {
    if (ev.button === 0) host.buttons &= ~1;
    else if (ev.button === 2) host.buttons &= ~2;
    else if (ev.button === 1) host.buttons &= ~4;
  }
  function onWheel(ev) {
    if (host.inputBlocked) return;
    host.previewCancelSerial = (host.previewCancelSerial + 1) >>> 0;
    ev.preventDefault();
    const dir = ev.deltaY < 0 ? -1 : 1;
    host.wheel += dir;
  }

  // ---------------------------------------------------------------------
  // Gamepads (standard mapping -> DirectInput-like state)
  // ---------------------------------------------------------------------
  function pollPads() {
    const list = navigator.getGamepads ? navigator.getGamepads() : [];
    for (let i = 0; i < 4; i++) {
      const gp = list && list[i];
      if (!gp || !gp.connected) {
        host.pads[i] = { connected: false, axes: [0, 0, 0, 0], buttons: new Array(32).fill(0), pov: -1 };
        continue;
      }
      const axes = [gp.axes[0] || 0, gp.axes[1] || 0, gp.axes[2] || 0, gp.axes[3] || 0];
      const buttons = new Array(32).fill(0);
      for (let b = 0; b < 32; b++) {
        const btn = gp.buttons[b];
        buttons[b] = btn ? (btn.pressed || btn.value > 0.5 ? 1 : 0) : 0;
      }
      // D-pad (standard buttons 12..15) -> DirectInput POV in 1/100 degree.
      const dpad = [buttons[12], buttons[13], buttons[14], buttons[15]]; // up, down, left, right
      let pov = -1;
      if (dpad[0] || dpad[1] || dpad[2] || dpad[3]) {
        // Compute angle: up = 0, right = 9000, down = 18000, left = 27000.
        const dx = (dpad[3] ? 1 : 0) - (dpad[2] ? 1 : 0);
        const dy = (dpad[1] ? 1 : 0) - (dpad[0] ? 1 : 0);
        const angles = {
          '0,-1': 0, '1,-1': 4500, '1,0': 9000, '1,1': 13500,
          '0,1': 18000, '-1,1': 22500, '-1,0': 27000, '-1,-1': 31500,
        };
        const a = angles[dx + ',' + dy];
        pov = a === undefined ? -1 : a;
      }
      host.pads[i] = { connected: true, axes, buttons, pov };
    }
  }

  // Display refresh rate measurement from requestAnimationFrame.
  let hzSamples = [];
  let hzLast = 0;
  function sampleHz(ts) {
    if (hzLast > 0) {
      const dt = ts - hzLast;
      if (dt > 0 && dt < 200) {
        hzSamples.push(1000 / dt);
        if (hzSamples.length > 120) hzSamples.shift();
        if (hzSamples.length >= 20) {
          const sorted = hzSamples.slice().sort((a, b) => a - b);
          const med = sorted[Math.floor(sorted.length / 2)];
          const rounded = Math.round(med);
          host.displayHz = rounded > 0 ? rounded : 60;
        }
      }
    }
    hzLast = ts;
    requestAnimationFrame(sampleHz);
  }
  requestAnimationFrame(sampleHz);

  // Poll pads regularly (every frame via rAF is enough).
  function padLoop() {
    pollPads();
    requestAnimationFrame(padLoop);
  }
  requestAnimationFrame(padLoop);

  globalThis.__lr2Input = {
    setCanvas,
    host,
  };
})();
