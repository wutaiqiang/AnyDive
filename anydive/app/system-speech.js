// Tracks whether the video (system audio) is speaking so the caption
// scheduler only calls the vision model while there may be a subtitle to read.
// The bundled Silero VAD is used as a cheap activity signal; subtitle text is
// still read and translated by the vision model.
class SystemSpeechGate {
  constructor({
    vad = null,
    threshold = 0.55,
    hold = 800,
    stale = 1500,
    maxDepth = 16,
    clock = () => performance.now(),
  } = {}) {
    this.threshold = threshold;
    this.hold = hold;
    this.stale = stale;
    this.maxDepth = maxDepth;
    this.clock = clock;
    this.vad = null;
    this.lastVoice = -Infinity;
    this.lastChunk = -Infinity;
    this.depth = 0;
    this.chain = Promise.resolve();
    this.closed = false;
    if (vad) this.attach(vad);
  }
  get ready() {
    return !!this.vad && !this.closed;
  }
  attach(vad) {
    if (!vad) return;
    if (this.closed) {
      void Promise.resolve(vad.close?.()).catch(() => {});
      return;
    }
    const previous = this.vad;
    this.vad = vad;
    if (previous && previous !== vad)
      void Promise.resolve(previous.close?.()).catch(() => {});
  }
  // Accepts 24 kHz mono Int16 PCM from ScreenCaptureKit (usually ~200 ms).
  push(pcm) {
    if (!this.vad || this.closed || !pcm?.length) return;
    const now = this.clock();
    this.lastChunk = now;
    for (let offset = 0; offset + 480 <= pcm.length; offset += 480) {
      if (this.depth >= this.maxDepth) break;
      const chunk = Buffer.allocUnsafe(960);
      for (let i = 0; i < 480; i++) chunk.writeInt16LE(pcm[offset + i], i * 2);
      this.depth++;
      this.chain = this.chain.then(async () => {
        try {
          const probability = await this.vad?.score(chunk);
          if (probability !== undefined && probability >= this.threshold)
            this.lastVoice = this.clock();
        } catch {
        } finally {
          this.depth--;
        }
      });
    }
  }
  // While the detector is loading, or if system audio is not arriving, do not
  // throttle caption polling: the time-based scheduler remains the fallback.
  active() {
    if (!this.vad || this.closed) return true;
    const now = this.clock();
    if (!Number.isFinite(this.lastChunk) || now - this.lastChunk > this.stale)
      return true;
    return now - this.lastVoice <= this.hold;
  }
  reset() {
    this.lastVoice = -Infinity;
    this.lastChunk = -Infinity;
    this.vad?.reset?.();
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    await this.chain.catch(() => {});
    const vad = this.vad;
    this.vad = null;
    await Promise.resolve(vad?.close?.()).catch(() => {});
  }
}

module.exports = { SystemSpeechGate };
