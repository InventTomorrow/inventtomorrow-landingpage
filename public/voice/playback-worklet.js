import { PCMPlaybackBuffer } from './playback-buffer.js?v=20261201-audio4';

class PCMPlayback extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.buffer = new PCMPlaybackBuffer({ sampleRate, encoding: options?.processorOptions?.encoding, onState: state => this.port.postMessage({ type: state, underruns: this.buffer.underruns }) });
    this.port.onmessage = ({ data }) => {
      if (data.type === 'audio') this.buffer.pushPCM(data.buffer);
      else if (data.type === 'end') this.buffer.finish();
      else if (data.type === 'clear') this.buffer.reset();
    };
  }
  process(_inputs, outputs) {
    const channels = outputs[0];
    if (channels?.[0]) {
      this.buffer.render(channels[0]);
      for (let i = 1; i < channels.length; i++) channels[i].set(channels[0]);
    }
    return true;
  }
}
registerProcessor('pcm-playback', PCMPlayback);
