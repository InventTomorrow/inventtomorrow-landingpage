import { toMulaw, toPCM16 } from './audio.ts';
import { VOICE_AGENT_URL, VOICE_API_PATH, VOICE_AUDIO, VOICE_SESSION_LIMIT_MS } from './config.ts';
import type { VoiceSignal } from './orbRenderer.ts';

export type VoiceState = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking';
export interface VoiceError { message: string; label: string }
export interface VoiceView { state: VoiceState; error: VoiceError | null }

export const VOICE_STATUS: Record<VoiceState, string> = {
  idle: 'Ready to start a conversation.',
  connecting: 'Connecting. Allow microphone access when asked.',
  listening: 'Listening.',
  thinking: 'Thinking.',
  speaking: 'The assistant is speaking.',
};

/** What the one button says. Errors appear in the button, with the full text for screen readers. */
export function buttonLabel({ state, error }: VoiceView): string {
  if (state === 'idle') return error?.label ?? 'Start conversation';
  return state === 'connecting' ? 'Cancel connection' : 'End conversation';
}

export function statusText({ state, error }: VoiceView): string {
  return state === 'idle' && error ? error.message : VOICE_STATUS[state];
}

export interface VoiceSession {
  /** Starts a conversation, or cancels or ends the current one. */
  toggle(): void;
  /** What the orb should follow right now: the microphone while listening, the agent while speaking. */
  readAudio(): VoiceSignal | null;
  destroy(): void;
}

interface Run {
  ready: boolean;
  ctx?: AudioContext;
  stream?: MediaStream;
  source?: MediaStreamAudioSourceNode;
  capture?: AudioWorkletNode;
  silent?: GainNode;
  playback?: AudioWorkletNode;
  outputAnalyser?: AnalyserNode;
  micAnalyser?: AnalyserNode;
  outputSignal?: VoiceSignal;
  micSignal?: VoiceSignal;
  socket?: WebSocket;
  timeout?: ReturnType<typeof setTimeout>;
  keepalive?: ReturnType<typeof setInterval>;
  limit?: ReturnType<typeof setTimeout>;
}

interface Grant { token: string; settings: unknown }

const CONNECTION_TIMEOUT_MS = 20_000;
const KEEPALIVE_MS = 7_000;

function errorLabel(message: string): string {
  if (/blocked/.test(message)) return 'Microphone blocked. Try again';
  if (/No microphone/.test(message)) return 'No microphone. Try again';
  if (/microphone/i.test(message)) return 'Check microphone. Try again';
  if (/demo ended/i.test(message)) return 'Demo ended. Start again';
  return 'Connection unavailable. Try again';
}

/** Asks the server for a short-lived token and the agent's settings. Null when the server cannot provide them. */
async function requestGrant(): Promise<Grant | null> {
  try {
    const response = await fetch(VOICE_API_PATH, { method: 'POST', cache: 'no-store', credentials: 'same-origin' });
    if (!response.ok) return null;
    const body = (await response.json()) as { token?: unknown; settings?: unknown; audio?: { encoding?: unknown; sampleRate?: unknown } };
    if (typeof body.token !== 'string' || !body.token || !body.settings) return null;
    // The audio device was opened for this format before the server was asked.
    if (body.audio?.encoding !== VOICE_AUDIO.encoding || body.audio?.sampleRate !== VOICE_AUDIO.sampleRate) return null;
    return { token: body.token, settings: body.settings };
  } catch {
    return null;
  }
}

/**
 * One voice conversation at a time, from microphone to speaker.
 *
 * The browser asks the server for a token that lasts two minutes, opens the voice
 * socket with it and sends the agent's settings once the service says hello. The
 * account key never reaches the browser. All state changes are reported through
 * `onChange`; nothing here touches the page.
 */
export function createVoiceSession(onChange: (view: VoiceView) => void): VoiceSession {
  let state: VoiceState = 'idle';
  let lastError: VoiceError | null = null;
  let active: Run | null = null;
  let destroyed = false;

  const emit = () => { if (!destroyed) onChange({ state, error: lastError }); };
  const setState = (next: VoiceState) => { state = next; emit(); };

  function notify(message: string) {
    lastError = { message, label: errorLabel(message) };
    emit();
  }

  function interrupt(run: Run) { run.playback?.port.postMessage({ type: 'clear' }); }

  function playAudio(run: Run, data: ArrayBuffer) {
    if (!run.ready || !run.ctx || run.ctx.state === 'closed') return;
    run.playback?.port.postMessage({ type: 'audio', buffer: data }, [data]);
  }

  async function startSession() {
    const AudioContextClass = globalThis.AudioContext;
    if (!navigator.mediaDevices?.getUserMedia || !AudioContextClass) {
      notify('Voice chat needs a supported browser on HTTPS or localhost.');
      return;
    }
    const run: Run = { ready: false };
    active = run;
    lastError = null;
    setState('connecting');
    const { encoding, sampleRate } = VOICE_AUDIO;
    try {
      // Opened here, inside the tap, because Safari only lets audio start from a tap.
      run.ctx = new AudioContextClass({ sampleRate, latencyHint: 'interactive' });
      const ctx = run.ctx;
      const resumed = ctx.resume();
      const grant = await requestGrant();
      if (active !== run) return;
      if (!grant) { notify('The voice assistant is not available right now.'); endSession(); return; }
      await resumed;
      if (active !== run) return;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (active !== run) { stream.getTracks().forEach((track) => track.stop()); return; }
      run.stream = stream;
      stream.getAudioTracks().forEach((track) => track.addEventListener('ended', () => {
        if (active === run) { notify('Microphone disconnected. Reconnect it and try again.'); endSession(); }
      }));
      await Promise.all([
        ctx.audioWorklet.addModule('/voice/capture-worklet.js'),
        ctx.audioWorklet.addModule('/voice/playback-worklet.js'),
      ]);
      if (active !== run) return;
      const capture = new AudioWorkletNode(ctx, 'pcm-capture');
      const source = ctx.createMediaStreamSource(stream);
      const silent = ctx.createGain();
      silent.gain.value = 0;
      const playback = new AudioWorkletNode(ctx, 'pcm-playback', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { encoding } });
      playback.connect(ctx.destination);
      const outputAnalyser = ctx.createAnalyser();
      outputAnalyser.fftSize = 512;
      playback.connect(outputAnalyser);
      const micAnalyser = ctx.createAnalyser();
      micAnalyser.fftSize = 512;
      source.connect(micAnalyser);
      Object.assign(run, { capture, source, silent, playback, outputAnalyser, micAnalyser });
      for (const [kind, analyser] of [['output', outputAnalyser], ['mic', micAnalyser]] as const) {
        analyser.smoothingTimeConstant = .65;
        run[`${kind}Signal`] = {
          analyser,
          waveform: new Uint8Array(new ArrayBuffer(analyser.fftSize)),
          spectrum: new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount)),
          sampleRate: ctx.sampleRate,
        };
      }
      playback.port.onmessage = ({ data }) => {
        if (active !== run || !run.ready) return;
        if (data.type === 'playing') setState('speaking');
        // An interruption can flush playback after AgentThinking has already arrived.
        // Do not let a late idle acknowledgement erase the thinking state.
        if (data.type === 'idle' && state === 'speaking') setState('listening');
      };
      playback.onprocessorerror = () => {
        if (active === run) { notify('Audio playback stopped. Tap to start again.'); endSession(); }
      };
      source.connect(capture);
      capture.connect(silent);
      silent.connect(ctx.destination);
      const encode = encoding === 'mulaw' ? toMulaw : toPCM16;
      // Give up once about 20 seconds of microphone audio is waiting to upload.
      const maxBacklog = sampleRate * (encoding === 'mulaw' ? 1 : 2) * 20;
      capture.port.onmessage = ({ data }) => {
        const socket = run.socket;
        if (active === run && run.ready && socket?.readyState === WebSocket.OPEN) {
          if (socket.bufferedAmount > maxBacklog) { notify('The connection is too slow for live audio. Please try again.'); endSession(); return; }
          socket.send(encode(data as Float32Array));
        }
      };
      const socket = new WebSocket(VOICE_AGENT_URL, ['bearer', grant.token]);
      run.socket = socket;
      socket.binaryType = 'arraybuffer';
      run.timeout = setTimeout(() => {
        if (active === run) { notify('The assistant did not respond. Please try again.'); endSession(); }
      }, CONNECTION_TIMEOUT_MS);
      socket.onmessage = (event) => {
        if (active !== run) return;
        if (event.data instanceof ArrayBuffer) { playAudio(run, event.data); return; }
        let msg: { type?: string };
        try { msg = JSON.parse(String(event.data)); } catch { return; }
        switch (msg.type) {
          // The agent is configured here, from the server's settings, once the service says hello.
          case 'Welcome': socket.send(JSON.stringify(grant.settings)); break;
          case 'SettingsApplied':
            clearTimeout(run.timeout);
            run.ready = true;
            run.keepalive = setInterval(() => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'KeepAlive' })); }, KEEPALIVE_MS);
            run.limit = setTimeout(() => {
              if (active === run) { notify('The demo ended after 15 minutes. Tap to start again.'); endSession(); }
            }, VOICE_SESSION_LIMIT_MS);
            setState('listening');
            break;
          case 'AgentAudioDone': run.playback?.port.postMessage({ type: 'end' }); break;
          case 'UserStartedSpeaking': interrupt(run); setState('listening'); break;
          case 'AgentThinking': setState('thinking'); break;
          case 'Error': notify('The assistant could not continue. Tap to try again.'); endSession(); break;
        }
      };
      socket.onerror = () => {
        if (active !== run) return;
        notify('Could not connect. Check your connection and try again.');
        endSession();
      };
      socket.onclose = (event) => {
        if (active !== run) return;
        if (event.code !== 1000) notify('The connection closed. Tap to start again.');
        endSession();
      };
    } catch (error) {
      if (active !== run) return;
      const name = (error as { name?: string })?.name;
      notify(name === 'NotAllowedError' ? 'Microphone access was blocked. Allow it in your browser settings and try again.'
        : name === 'NotFoundError' ? 'No microphone was found. Connect one and try again.'
        : name === 'NotReadableError' ? 'Your microphone is in use or unavailable. Check your device and try again.'
        : 'Could not start voice chat. Check your microphone and browser support.');
      endSession();
    }
  }

  function endSession() {
    const run = active;
    if (!run) return;
    active = null;
    clearTimeout(run.timeout);
    clearInterval(run.keepalive);
    clearTimeout(run.limit);
    if (run.socket) {
      run.socket.onmessage = null;
      run.socket.onclose = null;
      run.socket.onerror = null;
      run.socket.close();
    }
    run.stream?.getTracks().forEach((track) => track.stop());
    run.source?.disconnect();
    run.capture?.disconnect();
    run.capture?.port.close();
    run.silent?.disconnect();
    interrupt(run);
    run.playback?.disconnect();
    run.playback?.port.close();
    run.outputAnalyser?.disconnect();
    run.micAnalyser?.disconnect();
    if (run.ctx && run.ctx.state !== 'closed') run.ctx.close().catch(() => {});
    setState('idle');
  }

  const onPageHide = () => { if (active) endSession(); };
  globalThis.addEventListener?.('pagehide', onPageHide);

  return {
    toggle() { if (active) endSession(); else void startSession(); },
    readAudio() {
      if (!active?.ready) return null;
      if (state === 'speaking') return active.outputSignal ?? null;
      return state === 'listening' ? active.micSignal ?? null : null;
    },
    destroy() {
      globalThis.removeEventListener?.('pagehide', onPageHide);
      endSession();
      destroyed = true;
    },
  };
}
