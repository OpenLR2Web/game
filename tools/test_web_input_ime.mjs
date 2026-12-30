import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const windowListeners = new Map();
const context = vm.createContext({
  console,
  window: { addEventListener(type, fn) { windowListeners.set(type, fn); } },
  document: { hidden: false, addEventListener() {} },
  navigator: {},
  requestAnimationFrame() {},
  globalThis: null,
});
context.globalThis = context;
vm.runInContext(fs.readFileSync(new URL('../web/site/js/input.js', import.meta.url), 'utf8'), context, {filename:'input.js'});
const host = context.__lr2Input.host;
const canvasTarget = {tagName:'CANVAS'};
const send = (type, event) => windowListeners.get(type)(Object.assign({target:canvasTarget,preventDefault(){}},event));

send('keydown',{key:'a',code:'KeyA',keyCode:65});
assert.deepEqual(Array.from(host.textEvents, e => [e.t,e.s || e.c]), [['c','a']]);
host.textEvents.length = 0;
send('keydown',{key:'Backspace',code:'Backspace',keyCode:8});
send('keydown',{key:'ArrowLeft',code:'ArrowLeft',keyCode:37});
send('keydown',{key:'Enter',code:'Enter',keyCode:13});
send('keydown',{key:'Escape',code:'Escape',keyCode:27});
assert.deepEqual(Array.from(host.textEvents, e => e.c), [8,37,13,27]);

host.textEvents.length = 0;
host.keys.fill(0);
send('compositionstart',{});
send('compositionupdate',{data:'仮名🀄'});
assert.equal(host.imeComposing,true);
assert.equal(host.imeComposition,'仮名🀄');
send('keydown',{key:'Process',code:'Enter',keyCode:13,isComposing:true});
assert.equal(host.keys[0x1c],0,'composition control keys do not reach native confirm handling');
assert.equal(host.textEvents.length,0,'uncommitted composition is not inserted as committed text');
send('compositionend',{data:'仮名🀄'});
assert.equal(host.imeComposing,false);
assert.equal(host.imeComposition,'');
assert.deepEqual(Array.from(host.textEvents, e => [e.t,e.s]), [['c','仮名🀄']], 'IME commit arrives once with complete Unicode text');
send('keydown',{key:'Enter',code:'Enter',keyCode:13});
send('keydown',{key:'Escape',code:'Escape',keyCode:27});
assert.deepEqual(Array.from(host.textEvents.slice(1), e => e.c), [13,27]);
console.log('browser input adapter: typing, edit keys, cursor, Enter/Escape, and IME composition passed');
