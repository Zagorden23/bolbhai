// Turns the microphone sound into what the voice model needs: 16 kHz, 16-bit, mono, 40 milliseconds at a time.
// Uses a 3-tap low-pass anti-aliasing filter + linear interpolation resampling so 44.1 kHz (iPhone/Bluetooth)
// and 48 kHz streams preserve crisp Bengali/Hindi aspirated & retroflex consonants without decimation aliasing.
const PIECE = 640;

class Mic extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.phase = 0;
    this.prev2 = 0;
    this.prev1 = 0;
    this.lastFilt = 0;
    this.piece = new Int16Array(PIECE);
    this.filled = 0;
  }

  process([input]) {
    const ch = input?.[0];
    if (!ch || !ch.length) return true;
    const ratio = this.ratio;

    for (let i = 0; i < ch.length; i += 1) {
      const s = ch[i];
      // Light 3-tap anti-aliasing low-pass filter [0.25, 0.5, 0.25] before downsampling
      const filt = ratio > 1.05 ? 0.25 * this.prev2 + 0.5 * this.prev1 + 0.25 * s : s;
      this.prev2 = this.prev1;
      this.prev1 = s;

      this.phase += 1;
      while (this.phase >= ratio) {
        this.phase -= ratio;
        // Linear interpolation between previous filtered sample and current filtered sample
        const frac = ratio > 1 ? Math.max(0, Math.min(1, 1 - this.phase)) : 1;
        const val = this.lastFilt + (filt - this.lastFilt) * frac;
        const clamped = Math.max(-1, Math.min(1, val));
        this.piece[this.filled] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
        this.filled += 1;
        if (this.filled === PIECE) {
          this.port.postMessage(this.piece.buffer, [this.piece.buffer]);
          this.piece = new Int16Array(PIECE);
          this.filled = 0;
        }
      }
      this.lastFilt = filt;
    }
    return true;
  }
}

registerProcessor('mic', Mic);
