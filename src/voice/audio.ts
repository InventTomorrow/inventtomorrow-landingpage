// Microphone audio goes to the voice service in the format it asks for, one byte or two per sample.

// G.711 mu-law: one byte per sample.
export function toMulaw(samples: Float32Array): ArrayBuffer {
  const bytes = new Uint8Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const value = Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767);
    const magnitude = Math.min(Math.abs(value), 32635) + 132;
    const exponent = 24 - Math.clz32(magnitude);
    bytes[i] = ~((value < 0 ? 0x80 : 0) | (exponent << 4) | ((magnitude >> (exponent + 3)) & 0x0f));
  }
  return bytes.buffer;
}

// Linear16 frames are signed, little-endian PCM16.
export function toPCM16(samples: Float32Array): ArrayBuffer {
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
  }
  return buffer;
}

export function fromPCM16(buffer: ArrayBuffer): Float32Array {
  const view = new DataView(buffer);
  const samples = new Float32Array(Math.floor(buffer.byteLength / 2));
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
  return samples;
}
