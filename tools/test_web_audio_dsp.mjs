import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

class Param { value = 0; }
class Node {
  constructor() { this.connections = []; this.incoming = []; this.gain = new Param(); this.frequency = new Param(); this.Q = new Param();
    this.delayTime = new Param(); this.playbackRate = new Param(); }
  connect(node) { this.connections.push(node); if (node.incoming) node.incoming.push(this); return node; }
  disconnect() { this.connections = []; }
  start() { this.started = true; }
  stop() { this.stopped = true; }
}
class FakeAudioContext {
  state = 'running'; currentTime = 0; sampleRate = 48000; destination = new Node();
  createGain() { return new Node(); }
  createBiquadFilter() { const n = new Node(); n.type = 'peaking'; return n; }
  createDelay() { return new Node(); }
  createOscillator() { const n = new Node(); n.frequency = new Param(); return n; }
  createWaveShaper() { return new Node(); }
  createConvolver() { const n = new Node(); return n; }
  createBuffer(channels, frames) {
    const data = Array.from({ length: channels }, () => new Float32Array(frames));
    return { duration: frames / this.sampleRate, sampleRate: this.sampleRate, numberOfChannels: channels,
      getChannelData: channel => data[channel] };
  }
  resume() { return Promise.resolve(); }
  suspend() { return Promise.resolve(); }
}

const listeners = [];
const sandbox = {
  window: { AudioContext: FakeAudioContext, addEventListener: (...args) => listeners.push(args) },
  document: { addEventListener() {}, hidden: false, baseURI: 'https://example.test/' },
  console, setTimeout, clearTimeout, URL, Worker: undefined,
};
runInNewContext(readFileSync(new URL('../web/site/js/audio.js', import.meta.url), 'utf8'), sandbox);
const bridge = sandbox.__lr2Audio;
assert.equal(bridge.init(), true);
const group = bridge.createGroup('synthetic tone test');

const eqDsp = bridge.attachDsp(group, 101, 32, true, false);
for (const [index, value] of [[0, 9], [1, 1000], [2, 1.5], [3, 6]]) bridge.setDspParameter(101, index, value);
const filterDsp = bridge.attachDsp(group, 102, 3, true, false);
bridge.setDspParameter(102, 0, 1400);
bridge.setDspParameter(102, 1, 1.3);
const parentGain = bridge.context.destination.incoming[0];
assert.deepEqual(Array.from(eqDsp.output.connections), [filterDsp.input], 'inserting the second effect removes the old direct dry edge');
assert.deepEqual(Array.from(filterDsp.output.connections), [parentGain]);
bridge.setDspState(102, true, true);
assert.deepEqual(Array.from(eqDsp.output.connections), [parentGain], 'bypassing the second effect reconnects only the preceding active output');
assert.equal(filterDsp.output.connections.length, 0, 'bypassed output is disconnected from the parent');
bridge.setDspState(102, true, false);
assert.deepEqual(Array.from(eqDsp.output.connections), [filterDsp.input], 're-enabling restores a single serial edge');
assert.deepEqual(Array.from(filterDsp.output.connections), [parentGain]);
bridge.setDspState(102, true, true);
bridge.setDspState(102, true, false);
assert.deepEqual(Array.from(eqDsp.output.connections), [filterDsp.input], 'repeated bypass toggles never accumulate parallel connections');
bridge.attachDsp(group, 103, 6, true, false);
bridge.setDspParameter(103, 0, 250);
bridge.setDspParameter(103, 1, 45);
bridge.setDspParameter(103, 3, -8);
bridge.attachDsp(group, 104, 9, true, false);
bridge.setDspParameter(104, 0, 35);

let effects = bridge.inspectState().groups.find(g => g.id === group).effects;
assert.deepEqual(Array.from(effects, effect => effect.type), [32, 3, 6, 9]);
assert.equal(effects[0].parameters[3], 6);
assert.equal(effects[1].parameters[0], 1400);
assert.equal(effects[2].parameters[1], 45);
assert.equal(effects[3].parameters[0], 35);
assert.equal(sandbox.__lr2Audio.context.destination.incoming.length, 1);

bridge.setDspState(102, true, true);
effects = bridge.inspectState().groups.find(g => g.id === group).effects;
assert.equal(effects[1].bypass, true);
bridge.removeDsp(group, 102);
effects = bridge.inspectState().groups.find(g => g.id === group).effects;
assert.deepEqual(Array.from(effects, effect => effect.id), [101, 103, 104]);
bridge.attachDsp(1, 105, 3, true, false);
bridge.setDspParameter(105, 0, 1800);
assert.deepEqual(Array.from(bridge.inspectState().groups.find(g => g.id === 1).effects, effect => effect.id), [105]);
bridge.removeDsp(1, 105);
console.log('Web Audio FMOD DSP graph tests passed (EQ, filters, echo, distortion, bypass, removal)');
