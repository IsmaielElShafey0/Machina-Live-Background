// Audio worklet: hands the shell what flows through it as mono float32 batches, the same shape
// the desktop app's loopback helper streams (src/main/loopback.js). Nothing comes out of it.
class MachinaPcmTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = 1024; // ~21 ms at 48 kHz
    this.batch = new Float32Array(this.size);
    this.fill = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input.length) return true; // nothing connected: the page feeds itself silence
    const left = input[0];
    const right = input.length > 1 ? input[1] : null;
    for (let i = 0; i < left.length; i++) {
      this.batch[this.fill++] = right ? (left[i] + right[i]) * 0.5 : left[i];
      if (this.fill === this.size) {
        this.port.postMessage(this.batch, [this.batch.buffer]);
        this.batch = new Float32Array(this.size);
        this.fill = 0;
      }
    }
    return true;
  }
}

registerProcessor('machina-pcm-tap', MachinaPcmTap);
