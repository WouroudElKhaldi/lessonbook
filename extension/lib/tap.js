// Passes the sound on to lib/listen.js in pieces of about a quarter of a second, as one channel.
class Tap extends AudioWorkletProcessor {
  piece = new Float32Array(4096);
  filled = 0;

  process([channels]) {
    if (!channels.length) return true;
    for (let i = 0; i < channels[0].length; i++) {
      let sum = 0;
      for (const channel of channels) sum += channel[i];
      this.piece[this.filled++] = sum / channels.length;
      if (this.filled === this.piece.length) {
        this.port.postMessage(this.piece);
        this.filled = 0;
      }
    }
    return true;
  }
}
registerProcessor("tap", Tap);
