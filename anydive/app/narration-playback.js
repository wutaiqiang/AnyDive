// Main-process transport. Only audio produced by our TTS worker reaches the
// renderer; replies are bound to one playback ID and its abort signal.
class NarrationPlayback {
  constructor(send) {
    this.send = send;
    this.sequence = 0;
    this.quietUntil = 0;
    this.ducked = false;
  }
  get blocksMicrophone() {
    return (
      (this.pending?.started && !this.pending.echoControlled) ||
      performance.now() < this.quietUntil
    );
  }
  play({ samples, sampleRate }, signal) {
    signal.throwIfAborted();
    if (
      !(samples instanceof Float32Array) ||
      ![16000, 22050, 24000, 44100, 48000].includes(sampleRate) ||
      !samples.length ||
      samples.length > sampleRate * 120
    )
      return Promise.reject(Error("Invalid speech audio."));
    this.stop();
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const abort = () => finish(signal.reason);
      const finish = (error) => {
        if (this.pending?.id !== id) return;
        const echoControlled = this.pending.echoControlled;
        const started = this.pending.started;
        this.pending = null;
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        if (started && !echoControlled)
          this.quietUntil = performance.now() + 350;
        this.send({ id, stop: true });
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(
        () => finish(Error("Speech playback timed out.")),
        (samples.length / sampleRate) * 1000 + 15000,
      );
      this.pending = { id, finish, started: false, echoControlled: false };
      signal.addEventListener("abort", abort, { once: true });
      try {
        this.send({ id, samples, sampleRate, volume: this.ducked ? 0.25 : 1 });
      } catch (error) {
        finish(error);
      }
    });
  }
  receive(value) {
    if (!this.pending || value?.id !== this.pending.id) return false;
    if (value.state === "playing") {
      this.pending.started = true;
      this.pending.echoControlled = value.echoControlled === true;
      if (this.pending.echoControlled) this.quietUntil = 0;
    } else if (value.state === "ended") this.pending.finish();
    else if (value.state === "failed")
      this.pending.finish(Error("Speech playback failed."));
    else return false;
    return true;
  }
  duck(active) {
    this.ducked = active === true;
    if (this.pending)
      this.send({ id: this.pending.id, volume: this.ducked ? 0.25 : 1 });
  }
  stop() {
    if (this.pending) {
      this.pending.finish(new DOMException("Narration stopped", "AbortError"));
      return;
    }
    // Even if the main-side promise already settled, tell the renderer to
    // clear any residual AudioBuffer or WebRTC jitter-buffer audio.
    if (this.sequence) this.send({ id: this.sequence, stop: true });
  }
}
module.exports = { NarrationPlayback };
