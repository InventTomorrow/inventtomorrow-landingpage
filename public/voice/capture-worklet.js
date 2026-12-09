class PCMCapture extends AudioWorkletProcessor {
  constructor() { super(); this.frames = []; this.size = 0; }
  process(inputs) {
    const samples = inputs[0]?.[0];
    if (samples) {
      this.frames.push(samples.slice());
      this.size += samples.length;
      // About 40 ms per packet at any sample rate.
      if (this.size >= sampleRate * .04) {
        const joined = new Float32Array(this.size);
        let offset = 0;
        for (const frame of this.frames) { joined.set(frame, offset); offset += frame.length; }
        this.port.postMessage(joined, [joined.buffer]);
        this.frames = []; this.size = 0;
      }
    }
    return true;
  }
}
registerProcessor('pcm-capture', PCMCapture);
