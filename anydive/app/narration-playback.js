// Main-process transport. Only audio produced by our TTS worker reaches the
// renderer; replies are bound to one playback ID and its abort signal.
const observation = require("./runtime-diagnostics");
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
  play({ samples, sampleRate, speechId }, signal) {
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
    const startedAt = performance.now();
    const report = (state, fields = {}) =>
      observation.record("voice-playback", {
        stage: "playback",
        audioPhase: "playback",
        state,
        playbackId: id,
        speechId,
        durationMs: Math.round(performance.now() - startedAt),
        ducked: this.ducked,
        ...fields,
      });
    report("started", {
      sampleRate,
      audioDurationMs: Math.round((samples.length / sampleRate) * 1000),
    });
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
        report(
          error
            ? error.name === "AbortError"
              ? "cancelled"
              : "failed"
            : "ended",
          {
            ...require("./diagnostics").errorFields(error),
            wasPlaying: started,
            echoControlled,
          },
        );
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(
        () =>
          finish(
            Object.assign(Error("Speech playback timed out."), {
              audioReason: "playback-timeout",
            }),
          ),
        (samples.length / sampleRate) * 1000 + 15000,
      );
      this.pending = {
        id,
        finish,
        report,
        started: false,
        echoControlled: false,
      };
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
      if (!this.pending.started)
        this.pending.report("playing", {
          echoControlled: value.echoControlled === true,
        });
      this.pending.started = true;
      this.pending.echoControlled = value.echoControlled === true;
      if (this.pending.echoControlled) this.quietUntil = 0;
    } else if (value.state === "ended") this.pending.finish();
    else if (value.state === "failed")
      this.pending.finish(
        Object.assign(Error("Speech playback failed."), {
          audioReason: value.reason,
        }),
      );
    else return false;
    return true;
  }
  duck(active) {
    const changed = this.ducked !== (active === true);
    this.ducked = active === true;
    if (changed) this.pending?.report(this.ducked ? "ducked" : "restored");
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
