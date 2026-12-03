'use strict';
// Interleaved stereo int16, in 1024-frame blocks (about 21 ms at 48 kHz).
class CastPcm extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = 1024;
    this.pcm = new Int16Array(this.size * 2);
    this.used = 0;
  }
  process(inputs) {
    const channels = inputs[0] || [];
    const left = channels[0], right = channels[1] || left;
    const length = left ? left.length : 128;
    for (let i = 0; i < length; i++) {
      const l = left ? Math.max(-1, Math.min(1, left[i])) : 0;
      const r = right ? Math.max(-1, Math.min(1, right[i])) : 0;
      this.pcm[this.used * 2] = l < 0 ? l * 0x8000 : l * 0x7fff;
      this.pcm[this.used * 2 + 1] = r < 0 ? r * 0x8000 : r * 0x7fff;
      if (++this.used === this.size) {
        this.port.postMessage(this.pcm.buffer, [this.pcm.buffer]);
        this.pcm = new Int16Array(this.size * 2);
        this.used = 0;
      }
    }
    return true;
  }
}
registerProcessor('cast-pcm', CastPcm);
