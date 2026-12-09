import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createVoiceSession, buttonLabel, statusText } from '../src/voice/voiceSession.ts';

// Run the real session controller against browser boundary fakes. Automated tests never open a
// paid voice session or a real microphone.
function browser(t, { grant, microphoneError, deferMicrophone = false } = {}) {
  const track = { stopped: false, stop() { this.stopped = true; }, addEventListener() {} };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const sockets = []; const contexts = []; const nodes = []; const requests = []; const views = [];
  let resolveMicrophone;
  const pendingMicrophone = new Promise((resolve) => { resolveMicrophone = resolve; });
  const audioNode = () => ({ connect() {}, disconnect() {} });
  const settings = { type: 'Settings', agent: { greeting: 'hello' } };
  const goodGrant = { token: 'short-lived-token', audio: { encoding: 'mulaw', sampleRate: 8000 }, settings };

  class AudioContext {
    constructor(options) {
      this.options = options; this.state = 'running'; this.sampleRate = options.sampleRate; this.destination = {};
      this.modules = []; this.audioWorklet = { addModule: async (url) => { this.modules.push(url); } };
      contexts.push(this);
    }
    async resume() {}
    async close() { this.state = 'closed'; }
    createMediaStreamSource() { return audioNode(); }
    createGain() { return { ...audioNode(), gain: { value: 1 } }; }
    createAnalyser() { return { ...audioNode(), fftSize: 512, frequencyBinCount: 256, getByteTimeDomainData: (data) => data.fill(128), getByteFrequencyData() {} }; }
  }
  class AudioWorkletNode {
    constructor(ctx, name, options) {
      Object.assign(this, audioNode());
      this.name = name; this.options = options; this.messages = [];
      this.port = { postMessage: (message) => this.messages.push(message), close() {} };
      nodes.push(this);
    }
  }
  class WebSocket {
    static OPEN = 1;
    constructor(url, protocols) { this.url = url; this.protocols = protocols; this.readyState = 1; this.bufferedAmount = 0; this.sent = []; sockets.push(this); }
    send(data) { this.sent.push(data); }
    close() { this.readyState = 3; }
    receive(message) { this.onmessage?.({ data: JSON.stringify(message) }); }
  }
  const fakes = {
    AudioContext, AudioWorkletNode, WebSocket,
    fetch: async (url, init) => {
      requests.push({ url, init });
      return grant === null ? { ok: false } : { ok: true, json: async () => grant ?? goodGrant };
    },
    navigator: { mediaDevices: { getUserMedia: async () => {
      if (microphoneError) throw Object.assign(new Error(), { name: microphoneError });
      return deferMicrophone ? pendingMicrophone : stream;
    } } },
  };
  for (const [name, value] of Object.entries(fakes)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() => (original ? Object.defineProperty(globalThis, name, original) : delete globalThis[name]));
  }
  const session = createVoiceSession((view) => views.push(view));
  t.after(() => session.destroy());
  return { session, sockets, contexts, nodes, requests, views, track, settings, resolveMicrophone: () => resolveMicrophone(stream), view: () => views.at(-1) };
}

const settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };

test('one button connects, follows agent audio, and releases everything when the conversation ends', async (t) => {
  const ui = browser(t);
  ui.session.toggle();
  // Opened inside the tap, before the server is asked anything: Safari only lets audio start from a tap.
  assert.equal(ui.contexts.length, 1);
  assert.equal(ui.contexts[0].options.sampleRate, 8000);
  assert.equal(ui.view().state, 'connecting');
  assert.equal(buttonLabel(ui.view()), 'Cancel connection');
  await settle();

  assert.equal(ui.requests.length, 1);
  assert.equal(ui.requests[0].url, '/api/voiceagent');
  assert.equal(ui.requests[0].init.method, 'POST');
  const socket = ui.sockets[0];
  assert.ok(socket);
  assert.equal(socket.url, 'wss://agent.deepgram.com/v1/agent/converse');
  assert.deepEqual(socket.protocols, ['bearer', 'short-lived-token']);
  assert.deepEqual(ui.contexts[0].modules, ['/voice/capture-worklet.js', '/voice/playback-worklet.js']);
  assert.deepEqual(socket.sent, [], 'nothing is sent until the service says hello');

  socket.receive({ type: 'Welcome' });
  assert.deepEqual(socket.sent.map((item) => JSON.parse(item)), [ui.settings], 'the server settings are sent once, on Welcome');
  assert.equal(ui.view().state, 'connecting');

  socket.receive({ type: 'SettingsApplied' });
  assert.equal(ui.view().state, 'listening');
  assert.equal(buttonLabel(ui.view()), 'End conversation');
  const microphoneSignal = ui.session.readAudio();
  assert.ok(microphoneSignal?.analyser);

  socket.receive({ type: 'AgentThinking' });
  assert.equal(ui.view().state, 'thinking');
  assert.equal(ui.session.readAudio(), null);
  const playback = ui.nodes.find((node) => node.name === 'pcm-playback');
  playback.port.onmessage({ data: { type: 'playing' } });
  assert.equal(ui.view().state, 'speaking');
  assert.ok(ui.session.readAudio());
  assert.notEqual(ui.session.readAudio(), microphoneSignal, 'the orb follows the agent while it speaks');

  ui.session.toggle();
  assert.equal(ui.view().state, 'idle');
  assert.equal(buttonLabel(ui.view()), 'Start conversation');
  assert.equal(ui.session.readAudio(), null);
  assert.equal(ui.track.stopped, true);
  assert.equal(ui.contexts[0].state, 'closed');
  assert.equal(socket.readyState, 3);
});

test('canceling while microphone permission is pending stops a late stream and never opens a socket', async (t) => {
  const ui = browser(t, { deferMicrophone: true });
  ui.session.toggle();
  await settle();
  assert.equal(ui.view().state, 'connecting');
  ui.session.toggle();
  ui.resolveMicrophone();
  await settle();
  assert.equal(ui.view().state, 'idle');
  assert.equal(ui.track.stopped, true);
  assert.equal(ui.contexts[0].state, 'closed');
  assert.equal(ui.sockets.length, 0);
});

test('an unavailable assistant shows a recoverable error in the button and asks for no microphone', async (t) => {
  for (const options of [{ grant: null }, { grant: { token: '', settings: {}, audio: { encoding: 'mulaw', sampleRate: 8000 } } }, { grant: { token: 'x', settings: {}, audio: { encoding: 'linear16', sampleRate: 24000 } } }]) {
    const ui = browser(t, options);
    ui.session.toggle();
    await settle();
    assert.equal(ui.view().state, 'idle');
    assert.match(buttonLabel(ui.view()), /Try again/);
    assert.match(statusText(ui.view()), /not available/);
    assert.equal(ui.sockets.length, 0);
    assert.equal(ui.contexts[0].state, 'closed', 'the audio device is released');
    ui.session.destroy();
  }
});

test('microphone denial shows a recoverable error within the single button', async (t) => {
  const ui = browser(t, { microphoneError: 'NotAllowedError' });
  ui.session.toggle();
  await settle();
  assert.equal(ui.view().state, 'idle');
  assert.equal(buttonLabel(ui.view()), 'Microphone blocked. Try again');
  assert.match(statusText(ui.view()), /Microphone access was blocked/);
  assert.equal(ui.sockets.length, 0);
  assert.equal(ui.contexts[0].state, 'closed');
});

test('interruptions return to listening and a late playback idle does not overwrite thinking', async (t) => {
  const ui = browser(t);
  ui.session.toggle();
  await settle();
  ui.sockets[0].receive({ type: 'Welcome' });
  ui.sockets[0].receive({ type: 'SettingsApplied' });
  const playback = ui.nodes.find((node) => node.name === 'pcm-playback');
  playback.port.onmessage({ data: { type: 'playing' } });
  ui.sockets[0].receive({ type: 'UserStartedSpeaking' });
  assert.equal(ui.view().state, 'listening');
  assert.equal(playback.messages.at(-1).type, 'clear');
  ui.sockets[0].receive({ type: 'AgentThinking' });
  playback.port.onmessage({ data: { type: 'idle' } });
  assert.equal(ui.view().state, 'thinking');
  ui.session.toggle();
});

test('a service error ends the conversation with a message instead of hanging', async (t) => {
  const ui = browser(t);
  ui.session.toggle();
  await settle();
  ui.sockets[0].receive({ type: 'Welcome' });
  ui.sockets[0].receive({ type: 'SettingsApplied' });
  ui.sockets[0].receive({ type: 'Error' });
  assert.equal(ui.view().state, 'idle');
  assert.match(statusText(ui.view()), /could not continue/);
  assert.equal(ui.track.stopped, true);
});

test('a closed connection is reported, and starting again clears the old error', async (t) => {
  const ui = browser(t);
  ui.session.toggle();
  await settle();
  ui.sockets[0].onclose({ code: 1006 });
  assert.equal(ui.view().state, 'idle');
  assert.match(statusText(ui.view()), /connection closed/);
  ui.session.toggle();
  assert.equal(ui.view().error, null);
  assert.equal(ui.view().state, 'connecting');
  ui.session.toggle();
});
