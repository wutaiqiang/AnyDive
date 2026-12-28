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
  play({ samples, sampleRate, speechId, captionEnd, onProgress }, signal) {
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
    const origin = require("./interaction-trace").current();
    const startedAt = performance.now();
    const report = (state, fields = {}) =>
      observation.record("voice-playback", {
        ...origin,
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
        onPlaying: () => onProgress?.(captionEnd),
      };
      signal.addEventListener("abort", abort, { once: true });
      try {
        this.send({ id, samples, sampleRate, volume: this.ducked ? 0.25 : 1 });
      } catch (error) {
        finish(error);
      }
    });
  }
  // A whole reply owns one playback generation. Four 100 ms blocks may be
  // outstanding; renderer consumption grants credits, never arbitrary ACKs.
  playStream({ chunks, speechId, onProgress }, signal) {
    signal.throwIfAborted();
    if (!chunks?.[Symbol.asyncIterator])
      return Promise.reject(Error("Invalid speech stream."));
    this.stop();
    const id = ++this.sequence;
    const origin = require("./interaction-trace").current();
    const startedAt = performance.now();
    const report = (state, values = {}) =>
      observation.record("voice-playback", {
        ...origin,
        stage: "playback",
        audioPhase: "playback",
        state,
        playbackId: id,
        speechId,
        streamed: true,
        ducked: this.ducked,
        durationMs: Math.round(performance.now() - startedAt),
        ...values,
      });
    report("started");
    return new Promise((resolve, reject) => {
      let timer,
        ready = false,
        ended = false,
        sequence = 0,
        consumed = 0;
      let wake;
      const captions = new Map();
      let lastCaption = 0;
      const cancelled = Promise.withResolvers();
      cancelled.promise.catch(() => {});
      const touch = () => {
        clearTimeout(timer);
        timer = setTimeout(
          () =>
            finish(
              Object.assign(Error("Speech playback timed out."), {
                audioReason: "playback-timeout",
              }),
            ),
          15000,
        );
      };
      const notify = () => {
        wake?.();
        wake = null;
      };
      const abort = () => finish(signal.reason);
      const finish = (error) => {
        if (this.pending?.id !== id) return;
        const { started, echoControlled } = this.pending;
        this.pending = null;
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        cancelled.reject(
          error || new DOMException("Speech finished", "AbortError"),
        );
        notify();
        if (started && !echoControlled)
          this.quietUntil = performance.now() + 350;
        try {
          this.send({ id, stop: true });
        } catch {}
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
      const receive = (value) => {
        if (value.state === "ready") {
          if (ready) return false;
          ready = true;
        } else if (value.state === "consumed") {
          if (
            !Number.isSafeInteger(value.chunk) ||
            value.chunk !== consumed + 1 ||
            value.chunk > sequence
          )
            return false;
          consumed = value.chunk;
          const end = captions.get(consumed);
          captions.delete(consumed);
          if (Number.isSafeInteger(end) && end > lastCaption) {
            lastCaption = end;
            onProgress?.(end);
          }
        } else if (value.state === "ended") {
          if (!ended || consumed !== sequence) return false;
          finish();
          return true;
        } else return null;
        touch();
        notify();
        return true;
      };
      this.pending = {
        id,
        finish,
        report,
        receive,
        started: false,
        echoControlled: false,
      };
      signal.addEventListener("abort", abort, { once: true });
      const wait = () =>
        Promise.race([
          new Promise((resolve) => {
            wake = resolve;
          }),
          cancelled.promise,
        ]);
      touch();
      const pump = async () => {
        let iterator;
        try {
          iterator = chunks[Symbol.asyncIterator]();
          this.send({ id, stream: true, volume: this.ducked ? 0.25 : 1 });
          while (!ready) await wait();
          for (;;) {
            const item = await Promise.race([
              iterator.next(),
              cancelled.promise,
            ]);
            if (item.done) break;
            const { samples, sampleRate } = item.value || {};
            if (
              !(samples instanceof Float32Array) ||
              !samples.length ||
              ![16000, 22050, 24000, 44100, 48000].includes(sampleRate) ||
              samples.length > sampleRate * 120 ||
              samples.some((n) => !Number.isFinite(n) || Math.abs(n) > 1.01)
            )
              throw Error("Invalid speech audio.");
            const size = Math.ceil(sampleRate / 10);
            for (let offset = 0; offset < samples.length; offset += size) {
              while (sequence - consumed >= 4) await wait();
              signal.throwIfAborted();
              if (this.pending?.id !== id) return;
              const chunk = ++sequence;
              if (Number.isSafeInteger(item.value.captionEnd))
                captions.set(chunk, item.value.captionEnd);
              this.send({
                id,
                chunk,
                samples: samples.slice(offset, offset + size),
                sampleRate,
              });
            }
          }
          signal.throwIfAborted();
          if (this.pending?.id !== id) return;
          ended = true;
          this.send({ id, end: true, chunks: sequence });
        } catch (error) {
          finish(error);
        } finally {
          // Do not await a noncooperative upstream iterator after cancellation.
          try {
            Promise.resolve(iterator?.return?.()).catch(() => {});
          } catch {}
        }
      };
      void pump();
      if (signal.aborted) abort();
    });
  }
  receive(value) {
    if (!this.pending || value?.id !== this.pending.id) return false;
    const accepted = this.pending.receive?.(value);
    if (accepted !== undefined && accepted !== null) return accepted;
    if (value.state === "playing") {
      if (!this.pending.started) {
        this.pending.onPlaying?.();
        this.pending.report("playing", {
          echoControlled: value.echoControlled === true,
        });
      }
      this.pending.started = true;
      this.pending.echoControlled = value.echoControlled === true;
      if (this.pending.echoControlled) this.quietUntil = 0;
    } else if (value.state === "ended") this.pending.finish();
    else if (value.state === "failed")
      this.pending.finish(
        Object.assign(Error("Speech playback failed."), {
          audioReason: value.reason,
          ...require("./diagnostics").fields({
            audioFailure: value.audioFailure,
            chunk: value.chunk,
            expectedChunk: value.expectedChunk,
            pendingBlocks: value.pendingBlocks,
            sampleRate: value.sampleRate,
            sampleCount: value.sampleCount,
            audioContextState: value.audioContextState,
          }),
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
