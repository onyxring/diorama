// Mic capture worklet: downmixes to mono and posts ~11 ms blocks of float32 PCM (at the
// AudioContext's native rate) to the main thread. A 'flush' message sends the partial
// block and replies {flushed:true}, so a release never loses the last few milliseconds.
class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(512);
    this.n = 0;
    this.port.onmessage = (e) => {
      if (e.data === 'flush') { this.send(); this.port.postMessage({ flushed: true }); }
    };
  }

  send() {
    if (!this.n) return;
    const out = this.buf.slice(0, this.n);
    this.n = 0;
    this.port.postMessage(out, [out.buffer]);
  }

  process(inputs) {
    const chans = inputs[0];
    if (chans && chans.length) {
      const len = chans[0].length, k = chans.length;
      for (let i = 0; i < len; i++) {
        let v = chans[0][i];
        if (k > 1) { for (let c = 1; c < k; c++) v += chans[c][i]; v /= k; }
        this.buf[this.n++] = v;
        if (this.n === this.buf.length) this.send();
      }
    }
    return true;
  }
}

registerProcessor('capture', Capture);
