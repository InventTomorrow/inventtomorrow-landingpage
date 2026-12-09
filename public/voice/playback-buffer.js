// G.711 mu-law byte to normalized sample.
const MULAW = Float32Array.from({ length: 256 }, (_, byte) => {
  const bits = ~byte & 0xff;
  const magnitude = ((((bits & 0x0f) << 3) + 132) << ((bits >> 4) & 7)) - 132;
  return (bits & 0x80 ? -magnitude : magnitude) / 32768;
});

// Audio is consumed continuously by the audio thread, independent of DOM work.
export class PCMPlaybackBuffer {
  constructor({ sampleRate = 24000, encoding = 'linear16', startupMs = 160, stepMs = 120, maxStartupMs = 640, onState = () => {} } = {}) {
    this.sampleRate = sampleRate;
    this.encoding = encoding;
    this.stepSamples = Math.ceil(sampleRate * stepMs / 1000);
    this.targetSamples = Math.ceil(sampleRate * startupMs / 1000);
    this.maxTargetSamples = Math.ceil(sampleRate * maxStartupMs / 1000);
    this.onState = onState;
    this.underruns = 0;
    this.reset();
  }

  reset() {
    this.chunks = [];
    this.head = 0;
    this.offset = 0;
    this.queuedSamples = 0;
    this.waitedSamples = 0;
    this.pendingByte = null;
    this.finished = false;
    this.playing = false;
    this.idleReported = true;
  }

  pushPCM(buffer) {
    const bytes = new Uint8Array(buffer);
    if (!bytes.length) return;
    if (this.encoding === 'mulaw') { this.enqueue(Float32Array.from(bytes, byte => MULAW[byte])); return; }
    const samples = new Float32Array(Math.floor((bytes.length + (this.pendingByte === null ? 0 : 1)) / 2));
    const view = new DataView(buffer);
    let byteOffset = 0;
    let sampleOffset = 0;
    if (this.pendingByte !== null) {
      let value = this.pendingByte | (bytes[0] << 8);
      if (value & 0x8000) value -= 0x10000;
      samples[sampleOffset++] = value / 32768;
      byteOffset = 1;
      this.pendingByte = null;
    }
    for (; byteOffset + 1 < bytes.length; byteOffset += 2) samples[sampleOffset++] = view.getInt16(byteOffset, true) / 32768;
    if (byteOffset < bytes.length) this.pendingByte = bytes[byteOffset];
    if (samples.length) this.enqueue(samples);
  }

  enqueue(samples) {
    this.chunks.push(samples);
    this.queuedSamples += samples.length;
    this.finished = false;
    this.idleReported = false;
  }

  finish() {
    this.finished = true;
    this.pendingByte = null;
  }

  reportIdle() {
    this.playing = false;
    if (!this.idleReported) { this.idleReported = true; this.onState('idle'); }
  }

  render(output) {
    output.fill(0);
    if (!this.playing) {
      if (!this.queuedSamples) {
        if (this.finished) this.reportIdle();
        return 0;
      }
      this.waitedSamples += output.length;
      if (!this.finished && this.queuedSamples < this.targetSamples && this.waitedSamples < this.targetSamples * 2) return 0;
      this.playing = true;
      this.waitedSamples = 0;
      this.onState('playing');
    }
    let written = 0;
    while (written < output.length && this.queuedSamples > 0) {
      const chunk = this.chunks[this.head];
      const count = Math.min(chunk.length - this.offset, output.length - written);
      output.set(chunk.subarray(this.offset, this.offset + count), written);
      written += count;
      this.offset += count;
      this.queuedSamples -= count;
      if (this.offset === chunk.length) { this.head++; this.offset = 0; }
    }
    if (this.head > 64) { this.chunks = this.chunks.slice(this.head); this.head = 0; }
    if (!this.queuedSamples && this.finished) this.reportIdle();
    else if (written < output.length) {
      this.playing = false;
      this.waitedSamples = 0;
      this.underruns++;
      this.targetSamples = Math.min(this.maxTargetSamples, this.targetSamples + this.stepSamples);
      this.onState('buffering');
    }
    return written;
  }
}
