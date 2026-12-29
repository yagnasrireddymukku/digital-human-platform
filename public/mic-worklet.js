// Turns microphone audio into 50 ms chunks of 16 kHz, 16-bit mono PCM.
const CHUNK = 800;

class MicCapture extends AudioWorkletProcessor {
  ratio = sampleRate / 16000;
  phase = 0;
  sum = 0;
  count = 0;
  chunk = new Int16Array(CHUNK);
  filled = 0;

  process([input]) {
    const samples = input[0];
    if (!samples) return true;
    for (const sample of samples) {
      // Averaging the samples between outputs avoids most aliasing.
      this.sum += sample;
      this.count += 1;
      this.phase += 1;
      if (this.phase < this.ratio) continue;
      this.phase -= this.ratio;
      const value = Math.max(-1, Math.min(1, this.sum / this.count));
      this.sum = this.count = 0;
      this.chunk[this.filled++] = value * 32767;
      if (this.filled === CHUNK) {
        this.port.postMessage(this.chunk.buffer, [this.chunk.buffer]);
        this.chunk = new Int16Array(CHUNK);
        this.filled = 0;
      }
    }
    return true;
  }
}
registerProcessor('mic-capture', MicCapture);
