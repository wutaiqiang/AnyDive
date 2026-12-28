const { ScreenDigest } = require("./screen-digest");
const { abortable } = require("../visual-lanes");
const trace = require("../interaction-trace");

function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(done, Math.max(0, ms));
    timer.unref?.();
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

// Keeps one low-frequency screen semantic reader alive for the lifetime of an
// enabled screen subscription (not tied to the microphone). Capture and VLM
// fan-out do not wait for AX/OCR. The local reader skips unchanged frames and
// leaves a hash-keyed ScreenDigest for task planning and fast note selection.
class ScreenSemantic {
  constructor({
    grab,
    analyze,
    digest = new ScreenDigest(),
    active = () => true,
    interval = 1200,
    retry = 3000,
    onset = 120,
    clock = () => performance.now(),
    onUpdate = null,
    onSample = null,
    onError = null,
  } = {}) {
    this.grab = grab;
    this.analyze = analyze;
    this.digest = digest;
    this.active = active;
    this.interval = interval;
    this.retry = retry;
    this.onset = onset;
    this.clock = clock;
    this.onUpdate = onUpdate;
    this.onSample = onSample;
    this.onError = onError;
    this.running = false;
    this.paused = false;
    this.controller = null;
    this.inflight = null;
    this.refreshController = null;
    this.analysisPending = null;
    this.sample = null;
    this.sampleSequence = 0;
    this.stats = {
      scans: 0,
      analyzed: 0,
      unchanged: 0,
      empty: 0,
      failed: 0,
      latencyMs: 0,
      lastAt: 0,
    };
  }
  get current() {
    return this.digest.get();
  }
  get busy() {
    return !!this.inflight;
  }
  start() {
    if (this.running) return;
    this.running = true;
    this.paused = false;
    this.controller = new AbortController();
    void this.loop(this.controller.signal);
  }
  stop() {
    this.running = false;
    this.paused = false;
    this.controller?.abort("stop");
    this.controller = null;
    this.cancelRefresh();
  }
  pause() {
    this.paused = true;
    this.cancelRefresh();
  }
  resume() {
    this.paused = false;
  }
  cancelRefresh() {
    this.refreshController?.abort();
    this.refreshController = null;
    this.inflight = null;
    this.sample = null;
    this.digest.cancelAnalysis();
    this.analysisPending = null;
  }
  // Bounded in-memory reuse only. Reading this does not take another picture
  // or rejuvenate its age; two stability samples must have distinct sequence.
  latestFrame({ maxAge = 2500 } = {}) {
    const sample = this.sample;
    return sample && this.clock() - sample.at <= maxAge ? sample : null;
  }
  refresh(signal, options) {
    return trace.run(trace.create("screen"), () =>
      this.refreshSample(signal, options),
    );
  }
  async refreshSample(signal, { waitAnalysis = true } = {}) {
    if (this.inflight) return this.inflight;
    if (this.paused || signal?.aborted) return null;
    const controller = new AbortController();
    this.refreshController = controller;
    signal = signal
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal;
    const task = (async () => {
      if (signal?.aborted) return null;
      const grabbed = await abortable(
        Promise.resolve().then(() => {
          signal.throwIfAborted();
          return this.grab(signal);
        }),
        signal,
      );
      if (signal?.aborted) return null;
      const image =
        typeof grabbed === "string" ? grabbed : (grabbed?.image ?? null);
      if (!image) {
        this.stats.empty++;
        return null;
      }
      const description =
        typeof grabbed === "object" ? (grabbed.description ?? {}) : {};
      const hash = this.digest.hash(image);
      if (grabbed?.frame) {
        this.sample = {
          frame: grabbed.frame,
          context: grabbed.context,
          at: grabbed.frame.meta?.frameTime ?? this.clock(),
          sequence:
            grabbed.frame.meta?.captureSequence ?? ++this.sampleSequence,
        };
      }
      // Fan out the captured frame BEFORE AX/OCR. A slow local reader must
      // not serialize the independent VLM observer behind its own analysis.
      this.onSample?.({ image, description, sample: this.sample });
      const started = this.clock();
      this.digest.update(image, description, {
        signal,
        analyze: async (frame, notes, options) => {
          if (typeof this.analyze !== "function") return {};
          return (
            (await this.analyze(frame, notes, {
              ...options,
              hash,
            })) || {}
          );
        },
      });
      if (!this.digest.current?.pending) {
        this.stats.unchanged++;
        return this.digest.get();
      }
      const entry = this.digest.current;
      const pending = entry.pending;
      if (this.analysisPending === pending)
        return waitAnalysis ? abortable(pending, signal) : this.digest.get();
      this.analysisPending = pending;
      this.stats.scans++;
      const analysis = abortable(pending, signal)
        .then((result) => {
          if (
            signal.aborted ||
            this.digest.current !== entry ||
            !result?.analyzed
          )
            return null;
          this.stats.analyzed++;
          this.stats.latencyMs = Math.round(this.clock() - started);
          this.stats.lastAt = this.clock();
          this.onUpdate?.(result);
          return result;
        })
        .finally(() => {
          if (this.analysisPending === pending) this.analysisPending = null;
        });
      // Sensor sampling and VLM fan-out cannot queue behind AX/OCR. Explicit
      // refresh callers may still await their local digest; the resident loop
      // always releases its capture lease and schedules the next sample now.
      if (!waitAnalysis) {
        void analysis.catch((error) => {
          if (!signal.aborted) this.onError?.(error);
        });
        return this.digest.get();
      }
      return analysis;
    })();
    const pending = task
      .catch((error) => {
        if (signal.aborted) return null;
        throw error;
      })
      .finally(() => {
        if (this.inflight === pending) this.inflight = null;
        if (this.refreshController === controller)
          this.refreshController = null;
      });
    this.inflight = pending;
    return pending;
  }
  async loop(signal) {
    let waitMs = this.onset;
    while (this.running && !signal.aborted) {
      await sleep(waitMs, signal);
      if (!this.running || signal.aborted) break;
      if (this.paused || !this.active()) {
        waitMs = 250;
        continue;
      }
      try {
        await this.refresh(signal, { waitAnalysis: false });
        waitMs = this.interval;
      } catch (error) {
        if (signal.aborted || !this.running) break;
        // Foreground input/capture can retire a pre-action sample. Yield the
        // read-only lane, then sample again; cancellation is not a broken
        // reader and must not impose the multi-second failure backoff.
        if (error?.name === "AbortError") {
          waitMs = this.onset;
          continue;
        }
        this.stats.failed++;
        this.onError?.(error);
        waitMs = this.retry;
      }
    }
  }
  snapshot() {
    return {
      running: this.running,
      paused: this.paused,
      ...this.stats,
      digest: this.current,
    };
  }
}

module.exports = { ScreenSemantic };
