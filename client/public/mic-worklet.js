// Turns the microphone sound into what the voice model needs: 16 kHz, 16-bit, mono, a tenth of a second at a time.
const PIECE = 1600;

class Mic extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / 16000;
    this.seen = 0;
    this.sum = 0;
    this.count = 0;
    this.piece = new Int16Array(PIECE);
    this.filled = 0;
  }

  process([input]) {
    for (const sample of input[0] || []) {
      this.sum += sample;
      this.count += 1;
      this.seen += 1;
      if (this.seen < this.step) continue;
      this.piece[this.filled] = Math.max(-1, Math.min(1, this.sum / this.count)) * 32767;
      this.filled += 1;
      this.seen -= this.step;
      this.sum = 0;
      this.count = 0;
      if (this.filled === PIECE) {
        this.port.postMessage(this.piece.buffer, [this.piece.buffer]);
        this.piece = new Int16Array(PIECE);
        this.filled = 0;
      }
    }
    return true;
  }
}

registerProcessor('mic', Mic);
