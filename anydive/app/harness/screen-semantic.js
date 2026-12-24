const { ScreenDigest } = require("./screen-digest");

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
// active voice session. It serializes captures and analysis, skips unchanged
// frames, and leaves a hash-keyed snapshot in ScreenDigest for task planning,
// idle prefill and fast local note selection.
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
    this.onError = onError;
    this.running = false;
    this.paused = false;
    this.controller = null;
    this.inflight = null;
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
    this.inflight = null;
  }
  pause() {
    this.paused = true;
  }
  resume() {
    this.paused = false;
  }
  async refresh(signal) {
    if (this.inflight) return this.inflight;
    const task = (async () => {
      if (signal?.aborted) return null;
      const grabbed = await this.grab(signal);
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
      const started = this.clock();
      this.digest.update(image, description, {
        analyze: async (frame, notes, options) => {
          if (typeof this.analyze !== "function") return {};
          return (
            (await this.analyze(frame, notes, {
              ...options,
              signal,
              hash,
            })) || {}
          );
        },
      });
      if (!this.digest.current?.pending) {
        this.stats.unchanged++;
        return this.digest.get();
      }
      this.stats.scans++;
      const result = await this.digest.wait({ maxAge: Infinity });
      if (signal?.aborted) return result;
      this.stats.analyzed++;
      this.stats.latencyMs = Math.round(this.clock() - started);
      this.stats.lastAt = this.clock();
      this.onUpdate?.(result);
      return result;
    })();
    const pending = task.finally(() => {
      if (this.inflight === pending) this.inflight = null;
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
        await this.refresh(signal);
        waitMs = this.interval;
      } catch (error) {
        if (signal.aborted || !this.running) break;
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
