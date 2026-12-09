import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';
import { fromPCM16, toMulaw, toPCM16 } from '../src/voice/audio.ts';
import { OrbMotion, createOrbAnimator, sampleVoice } from '../src/voice/orbRenderer.ts';
// The audio worklets are plain files served as they are, so the tests load the served copies.
import { PCMPlaybackBuffer } from '../public/voice/playback-buffer.js';

test('PCM conversion clamps audio and emits signed little-endian samples', () => {
  const buffer = toPCM16(new Float32Array([-2, -1, 0, 1, 2]));
  assert.deepEqual([...new Uint8Array(buffer)], [0, 128, 0, 128, 0, 0, 255, 127, 255, 127]);
});
test('received PCM decodes into normalized playback samples', () => {
  const decoded = fromPCM16(toPCM16(new Float32Array([-1, -.5, 0, .5, 1])));
  assert.equal(decoded[0], -1); assert.equal(decoded[1], -.5); assert.equal(decoded[2], 0);
  assert.ok(Math.abs(decoded[3] - .5) < 0.00004); assert.ok(decoded[4] <= 1);
});
test('mu-law encoding survives a round trip through the playback decoder', () => {
  const samples = Float32Array.from({ length: 2001 }, (_, i) => (i - 1000) / 1000);
  const player = new PCMPlaybackBuffer({ encoding: 'mulaw' });
  player.pushPCM(toMulaw(samples)); player.finish();
  const decoded = new Float32Array(samples.length);
  assert.equal(player.render(decoded), samples.length);
  samples.forEach((value, i) => assert.ok(Math.abs(decoded[i] - value) <= Math.abs(value) * .04 + .0005, `sample ${value} became ${decoded[i]}`));
  assert.deepEqual([...new Uint8Array(toMulaw(Float32Array.of(0, 1, -1)))], [0xff, 0x80, 0x00]);
});

function pcm(values) {
  const buffer = new ArrayBuffer(values.length * 2);
  const view = new DataView(buffer);
  values.forEach((value, i) => view.setInt16(i * 2, value, true));
  return buffer;
}

test('continuous playback tolerates 50 ms packet jitter without gaps or lost samples', () => {
  const states = [];
  const player = new PCMPlaybackBuffer({ onState: state => states.push(state) });
  const packetSamples = 480;
  const jitter = [0, 15, 50, 0, 30, 5, 40, 0];
  const packets = [];
  const expected = [];
  let lastArrival = 0;
  for (let i = 0; i < 120; i++) {
    const values = Array.from({ length: packetSamples }, (_, j) => (i * packetSamples + j) % 16000 + 100);
    expected.push(...values.map(value => value / 32768));
    const arrival = Math.max(lastArrival, i * packetSamples + jitter[i % jitter.length] * 24);
    packets.push({ arrival, buffer: pcm(values) }); lastArrival = arrival;
  }
  let nextPacket = 0;
  let finished = false;
  const actual = [];
  const output = new Float32Array(128);
  for (let clock = 0; clock < expected.length + 24000; clock += output.length) {
    while (nextPacket < packets.length && packets[nextPacket].arrival <= clock) player.pushPCM(packets[nextPacket++].buffer);
    if (nextPacket === packets.length && !finished) { player.finish(); finished = true; }
    const written = player.render(output);
    actual.push(...output.subarray(0, written));
  }
  assert.equal(player.underruns, 0);
  assert.deepEqual(actual, expected);
  assert.deepEqual(states, ['playing', 'idle']);
});

test('a real network stall re-buffers with a bounded target and retains every sample', () => {
  const states = [];
  const player = new PCMPlaybackBuffer({ startupMs: 80, stepMs: 20, maxStartupMs: 160, onState: state => states.push(state) });
  const output = new Float32Array(128);
  const actual = [];
  player.pushPCM(pcm(Array(2400).fill(1000)));
  for (let i = 0; i < 40; i++) { const written = player.render(output); actual.push(...output.subarray(0, written)); }
  assert.equal(player.underruns, 1);
  assert.equal(player.targetSamples, 2400);
  player.pushPCM(pcm(Array(1000).fill(-1000))); player.finish();
  for (let i = 0; i < 10; i++) { const written = player.render(output); actual.push(...output.subarray(0, written)); }
  assert.equal(actual.length, 3400);
  assert.ok(actual.slice(0, 2400).every(value => value === 1000 / 32768));
  assert.ok(actual.slice(2400).every(value => value === -1000 / 32768));
  assert.deepEqual(states, ['playing', 'buffering', 'playing', 'idle']);
  for (let i = 0; i < 20; i++) {
    player.reset(); player.pushPCM(pcm(Array(4000).fill(1)));
    for (let block = 0; block < 70; block++) player.render(output);
  }
  assert.ok(player.targetSamples <= 3840);
});

test('end-of-audio flushes short speech and never truncates its trailing samples', () => {
  const states = [];
  const player = new PCMPlaybackBuffer({ onState: state => states.push(state) });
  const values = [32767, -32768, 123, -456, 789];
  player.pushPCM(pcm(values));
  const output = new Float32Array(128);
  assert.equal(player.render(output), 0);
  player.finish();
  assert.equal(player.render(output), values.length);
  assert.deepEqual([...output.subarray(0, values.length)], values.map(value => value / 32768));
  assert.ok(output.subarray(values.length).every(value => value === 0));
  player.render(output); assert.deepEqual(states, ['playing', 'idle']);
});

test('a short packet starts within the maximum prefill wait even before the end event', () => {
  const player = new PCMPlaybackBuffer();
  const output = new Float32Array(128);
  player.pushPCM(pcm(Array(240).fill(200)));
  let blocks = 0;
  while (!player.render(output)) { blocks++; assert.ok(blocks < 61); }
  assert.ok((blocks + 1) * 128 / 24000 <= .325);
});

test('odd byte boundaries and interruptions preserve PCM alignment without old audio leaking', () => {
  const player = new PCMPlaybackBuffer();
  const original = new Uint8Array(pcm([-32768, 1024, 32767]));
  for (const byte of original) player.pushPCM(Uint8Array.of(byte).buffer);
  player.finish();
  const output = new Float32Array(128);
  assert.equal(player.render(output), 3);
  assert.deepEqual([...output.subarray(0, 3)], [-1, 1024 / 32768, 32767 / 32768]);
  player.pushPCM(pcm(Array(24000).fill(1111)));
  player.pushPCM(Uint8Array.of(255).buffer);
  player.reset();
  player.pushPCM(pcm([2222])); player.finish();
  assert.equal(player.render(output), 1);
  assert.equal(output[0], 2222 / 32768);
  assert.equal(player.queuedSamples, 0);
});

test('actual worklet consumes messages and renders audio without main-thread scheduling', async () => {
  let Processor;
  const events = [];
  class WorkletBase { constructor() { this.port = { postMessage: event => events.push(event) }; } }
  const source = (await readFile(new URL('../public/voice/playback-worklet.js', import.meta.url), 'utf8')).replace(/^import .*\r?\n/, '');
  vm.runInNewContext(source, { AudioWorkletProcessor: WorkletBase, PCMPlaybackBuffer, sampleRate: 24000, registerProcessor: (name, value) => { assert.equal(name, 'pcm-playback'); Processor = value; } });
  const processor = new Processor();
  processor.port.onmessage({ data: { type: 'audio', buffer: pcm([1000, -1000, 2000]) } });
  processor.port.onmessage({ data: { type: 'end' } });
  const left = new Float32Array(128); const right = new Float32Array(128);
  assert.equal(processor.process([], [[left, right]]), true);
  assert.deepEqual([...left.subarray(0, 3)], [1000 / 32768, -1000 / 32768, 2000 / 32768]);
  assert.deepEqual(left, right);
  assert.deepEqual(events.map(event => event.type), ['playing', 'idle']);
  processor.port.onmessage({ data: { type: 'audio', buffer: pcm(Array(2400).fill(500)) } });
  processor.port.onmessage({ data: { type: 'clear' } });
  processor.process([], [[left]]);
  assert.ok(left.every(value => value === 0));
});

test('repeated stalls grow the prefill in steps up to its limit', () => {
  const player = new PCMPlaybackBuffer({ sampleRate: 8000, encoding: 'mulaw' });
  const output = new Float32Array(128);
  const targets = [player.targetSamples];
  for (let i = 0; i < 6; i++) {
    player.pushPCM(new Uint8Array(player.targetSamples).buffer);
    for (let block = 0; block < 100 && player.underruns === i; block++) player.render(output);
    targets.push(player.targetSamples);
  }
  assert.deepEqual(targets, [1280, 2240, 3200, 4160, 5120, 5120, 5120]);
});

test('mu-law playback decodes one sample per byte', () => {
  const player = new PCMPlaybackBuffer({ sampleRate: 8000, encoding: 'mulaw' });
  player.pushPCM(Uint8Array.of(0x00, 0x80, 0xff).buffer); player.finish();
  const output = new Float32Array(128);
  assert.equal(player.render(output), 3);
  assert.deepEqual([...output.subarray(0, 3)], [-32124 / 32768, 32124 / 32768, 0]);
});

test('voice envelopes converge at the same speed on 30, 60 and 120 Hz displays', () => {
  const results = [30, 60, 120].map(fps => {
    const motion = new OrbMotion();
    motion.setState('speaking');
    for (let frame = 0; frame < fps / 5; frame++) motion.step(1 / fps, { energy: .8, bass: .6, air: .2 });
    return motion.values;
  });
  for (const result of results.slice(1)) {
    for (const key of ['energy', 'bass', 'air', 'speed', 'glow', 'direction']) assert.ok(Math.abs(results[0][key] - result[key]) < 1e-9, key);
  }
});

test('voice attack responds quickly and release decays gently without overshooting', () => {
  const motion = new OrbMotion();
  for (let i = 0; i < 6; i++) motion.step(1 / 60, { energy: 1 });
  const peak = motion.values.energy;
  assert.ok(peak > .8 && peak < 1);
  for (let i = 0; i < 6; i++) motion.step(1 / 60);
  assert.ok(motion.values.energy > peak * .6);
  for (let i = 0; i < 120; i++) motion.step(1 / 60);
  assert.ok(motion.values.energy < .001);
});

test('rapid state changes retain phase and a hidden-tab time gap cannot jump the surface', () => {
  const motion = new OrbMotion();
  for (const state of ['connecting', 'listening', 'thinking', 'speaking', 'listening', 'idle']) {
    const phase = motion.values.time;
    const glow = motion.values.glow;
    motion.setState(state);
    assert.equal(motion.values.time, phase, 'state switches never reset the phase');
    motion.step(1 / 60, { energy: .4 });
    assert.ok(motion.values.time > phase);
    assert.ok(Math.abs(motion.values.glow - glow) < .04);
  }
  const phase = motion.values.time;
  motion.step(3600, { energy: Infinity, bass: NaN, air: -1 });
  assert.ok(motion.values.time - phase < .06);
  assert.ok(Object.values(motion.values).every(Number.isFinite));
  motion.setState('invalid');
  assert.equal(motion.state, 'idle');
});

function signal(amplitude, offset = 128) {
  return {
    waveform: new Uint8Array(512), spectrum: new Uint8Array(256), sampleRate: 8000,
    analyser: {
      getByteTimeDomainData: samples => samples.forEach((_, i) => { samples[i] = Math.round(offset + Math.sin(i / 8) * amplitude); }),
      getByteFrequencyData: spectrum => spectrum.fill(190),
    },
  };
}

test('audio sampling gates silence and room noise, ignores DC offset, and extracts bounded speech bands', () => {
  for (const input of [null, signal(0), signal(0, 180), signal(1)]) assert.equal(sampleVoice(input).energy, 0);
  const speech = sampleVoice(signal(20));
  assert.ok(speech.energy > .5 && speech.energy < .8);
  assert.ok(speech.bass > 0 && speech.bass <= speech.energy);
  assert.ok(speech.air > 0 && speech.air <= speech.energy);
  assert.equal(sampleVoice(signal(120)).energy, 1);
});

test('rendering pauses when hidden, reduced motion is static, context recovery restores rendering, and cleanup cancels work', t => {
  const original = new Map();
  function global(name, value) {
    original.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  t.after(() => { for (const [name, descriptor] of original) descriptor ? Object.defineProperty(globalThis, name, descriptor) : delete globalThis[name]; });
  const pending = new Map(); let frameId = 0; let draws = 0; let samples = 0; let observer;
  const listeners = new Map();
  const preference = { matches: false, addEventListener: (_, cb) => listeners.set('motion', cb), removeEventListener: () => listeners.delete('motion') };
  const document = { hidden: false, addEventListener: (_, cb) => listeners.set('visibility', cb), removeEventListener: () => listeners.delete('visibility') };
  const gl = new Proxy({
    getShaderPrecisionFormat: () => ({ precision: 23 }), getShaderParameter: () => true, getProgramParameter: () => true,
    getUniformLocation: (_, name) => name, drawArrays: () => { draws++; },
    uniform1f: (_, value) => assert.ok(Number.isFinite(value), 'all shader inputs stay finite'),
  }, { get: (target, key) => key in target ? target[key] : () => ({}) });
  const field = { dataset: {}, style: { setProperty() {} } };
  const canvas = {
    clientWidth: 340, width: 0, height: 0,
    getContext: () => gl,
    parentElement: field,
    addEventListener: (event, cb) => listeners.set(event, cb), removeEventListener: event => listeners.delete(event),
  };
  global('window', { devicePixelRatio: 3, matchMedia: () => preference });
  global('document', document);
  global('ResizeObserver', class { constructor(cb) { this.callback = cb; observer = this; } observe() {} disconnect() { this.disconnected = true; } });
  global('requestAnimationFrame', cb => { pending.set(++frameId, cb); return frameId; });
  global('cancelAnimationFrame', id => pending.delete(id));
  function frame(timestamp) { const callbacks = [...pending.values()]; pending.clear(); for (const cb of callbacks) cb(timestamp); }
  const animator = createOrbAnimator(canvas, { readAudio: () => { samples++; return signal(20); } });
  assert.equal(pending.size, 1);
  frame(20);
  assert.equal(draws, 1); assert.equal(samples, 1);
  assert.ok(canvas.width <= 512, 'GPU resolution is bounded on high-DPI displays');
  document.hidden = true; listeners.get('visibility')();
  assert.equal(pending.size, 0);
  document.hidden = false; listeners.get('visibility')();
  assert.equal(pending.size, 1);
  preference.matches = true; listeners.get('motion')();
  const staticDraws = draws;
  assert.equal(pending.size, 0);
  animator.setState('thinking');
  assert.equal(draws, staticDraws + 1, 'reduced motion updates the static state without a loop');
  assert.equal(samples, 1, 'reduced motion does not repeatedly sample audio');
  listeners.get('webglcontextlost')({ preventDefault() {} });
  assert.equal(field.dataset.rendered, undefined, 'CSS fallback is visible after context loss');
  listeners.get('webglcontextrestored')();
  assert.equal(field.dataset.rendered, 'true');
  preference.matches = false; listeners.get('motion')();
  assert.equal(pending.size, 1);
  animator.destroy();
  assert.equal(pending.size, 0); assert.equal(observer.disconnected, true); assert.equal(listeners.size, 0);
});

test('unsupported or blocked WebGL keeps the CSS fallback usable', () => {
  for (const canvas of [null, {}, { getContext: () => null }, { getContext: () => { throw new Error('Blocked'); } }]) {
    const animator = createOrbAnimator(canvas);
    assert.doesNotThrow(() => { animator.setState('speaking'); animator.destroy(); });
  }
});

test('silence, microphone speech and agent playback have distinct motion', () => {
  const motion = new OrbMotion();
  function advance(state, energy, frames = 100) {
    motion.setState(state);
    for (let i = 0; i < frames; i++) motion.step(1 / 60, { energy });
    return motion.values.direction;
  }
  assert.equal(advance('listening', 0), 0);
  assert.ok(advance('listening', .6) < -.9);
  assert.ok(advance('listening', 0, 5) < -.9, 'short gaps preserve the microphone treatment');
  assert.ok(Math.abs(advance('listening', 0, 150)) < .01);
  assert.ok(advance('speaking', .6) > .9);
});
