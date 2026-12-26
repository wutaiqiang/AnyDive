const { key, similarity } = require("./text-match");
const { abortable } = require("./visual-lanes");
const trace = require("./interaction-trace");

function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

// Drives any continuous screen → vision-model task in the background:
// samples frames, gates calls with an optional activity signal, keeps one
// request in flight, adapts the cadence to model latency, streams partial
// updates and keeps a short history for context. Live captions are one
// consumer; screen monitoring, visual guidance and region translation can use
// the same loop without reimplementing scheduling.
class ScreenWatch {
  constructor({
    grab,
    analyze,
    gate,
    same = 0.86,
    historySize = 3,
    interval = 500,
    retry = 1500,
    onsetDelay = 140,
    freshMin = 180,
    freshMax = 600,
    freshFactor = 0.45,
    idleMax = 1200,
    onResult,
    onPartial,
    onError,
  }) {
    this.grab = grab;
    this.analyze = analyze;
    this.gate = gate;
    this.same = same;
    this.historySize = historySize;
    this.interval = interval;
    this.retry = retry;
    this.onsetDelay = onsetDelay;
    this.freshMin = freshMin;
    this.freshMax = freshMax;
    this.freshFactor = freshFactor;
    this.idleMax = idleMax;
    this.onResult = onResult;
    this.onPartial = onPartial;
    this.onError = onError;
    this.running = false;
    this.suspended = false;
    this.history = [];
    this.lastKey = "";
    this.lastValue = null;
    this.misses = 0;
    this.idleStreak = 0;
    this.silentStreak = 0;
    this.gateActive = true;
    this.latency = 0;
    this.request = null;
    this.stats = {
      scanCount: 0,
      unchangedCount: 0,
      emptyCount: 0,
      resultCount: 0,
      partialCount: 0,
      gatedSkips: 0,
      failedCount: 0,
      yieldedCount: 0,
      latencyMs: 0,
      totalMs: 0,
      firstTokenMs: 0,
      resultChars: 0,
    };
  }
  get active() {
    return this.running;
  }
  get paused() {
    return this.suspended;
  }
  start() {
    if (this.running) return;
    this.running = true;
    this.suspended = false;
    this.history = [];
    this.lastKey = "";
    this.lastValue = null;
    this.misses = 0;
    this.idleStreak = 0;
    this.silentStreak = 0;
    this.gateActive = true;
    this.latency = 0;
    this.controller = new AbortController();
    void this.loop(this.controller.signal);
  }
  async stop() {
    if (!this.running) return;
    this.running = false;
    this.suspended = false;
    this.request?.abort();
    this.request = null;
    this.controller?.abort();
    this.controller = null;
  }
  pause() {
    if (!this.running || this.suspended) return;
    this.suspended = true;
    this.request?.abort();
    this.request = null;
  }
  resume() {
    if (!this.running || !this.suspended) return;
    this.suspended = false;
  }
  async loop(signal) {
    while (this.running && !signal.aborted) {
      if (this.suspended) {
        await sleep(60, signal);
        continue;
      }
      const active = this.gate ? this.gate() : true;
      const onset = !!this.gate && active && !this.gateActive;
      this.gateActive = active;
      if (this.gate && !active) {
        this.stats.gatedSkips++;
        this.silentStreak++;
        await this.wait(this.silentDelay(), signal);
        continue;
      }
      if (onset) {
        // Let the screen settle after activity starts before sampling it.
        await this.wait(this.onsetDelay, signal);
        if (signal.aborted || !this.running || this.suspended) continue;
        if (this.gate && !this.gate()) continue;
      }
      try {
        await this.wait(await this.tick(signal), signal);
      } catch (error) {
        if (
          !signal.aborted &&
          (error?.name === "AbortError" || error?.code === "HARNESS_QUEUE_FULL")
        ) {
          // Capture/model admission yielding to the owner is not an invalid
          // Key or provider failure. Keep the subscription and retry boundedly.
          this.stats.yieldedCount++;
          await this.wait(Math.max(50, this.interval), signal);
        } else if (!signal.aborted) {
          this.stats.failedCount++;
          this.fail(error);
          await this.wait(this.retry, signal);
        }
      }
    }
  }
  // Sleeps for `ms`, returning early when the caller pauses or when the
  // activity signal changes so the scheduler can react without waiting out
  // the whole gap.
  async wait(ms, signal) {
    const until = performance.now() + Math.max(0, ms);
    let state = this.gate ? this.gate() : null;
    while (this.running && !signal.aborted && performance.now() < until) {
      await sleep(Math.min(50, Math.max(1, until - performance.now())), signal);
      if (this.suspended) return;
      if (this.gate) {
        const next = this.gate();
        if (next !== state) return;
      }
    }
  }
  tick(signal) {
    // A resident subscription must not inherit the command that enabled it.
    return trace.run(trace.create("screen"), () => this.sample(signal));
  }
  async sample(signal) {
    const started = performance.now();
    const request = new AbortController();
    // Own capture as well as analysis: pause/resume during a slow grab must
    // not revive the pre-pause screenshot or publish a late callback.
    this.request?.abort();
    this.request = request;
    const limited = AbortSignal.any([signal, request.signal]);
    const current = () =>
      !limited.aborted && this.request === request && !this.suspended;
    let firstPartial = false;
    let outcome;
    try {
      const image = await abortable(
        Promise.resolve().then(() => {
          limited.throwIfAborted();
          return this.grab(limited);
        }),
        limited,
      );
      if (!image || !current()) return this.interval;
      this.stats.scanCount++;
      outcome = await abortable(
        Promise.resolve().then(() => {
          limited.throwIfAborted();
          return this.analyze(image, {
            signal: limited,
            history: this.history.slice(-this.historySize),
            previous:
              this.lastValue === null
                ? null
                : { key: this.lastKey, value: this.lastValue },
            onPartial: trace.bind((partial) => {
              if (
                !this.running ||
                !current() ||
                !partial ||
                partial.value === undefined
              )
                return;
              const partKey = partial.key ?? "";
              if (partKey && this.lastKey && this.sameKey(partKey)) return;
              if (!firstPartial) {
                firstPartial = true;
                this.stats.firstTokenMs = Math.round(
                  performance.now() - started,
                );
              }
              this.stats.partialCount++;
              this.emitPartial(partial.value);
            }),
          });
        }),
        limited,
      );
    } catch (error) {
      if (request.signal.aborted || signal.aborted) return this.interval;
      throw error;
    } finally {
      if (this.request === request) this.request = null;
    }
    if (limited.aborted || this.suspended || !outcome) return this.interval;
    const elapsed = Math.max(0, Math.round(performance.now() - started));
    this.stats.latencyMs = elapsed;
    this.stats.totalMs += elapsed;
    this.latency = this.latency ? this.latency * 0.7 + elapsed * 0.3 : elapsed;
    this.silentStreak = 0;
    if (outcome.unchanged) {
      this.stats.unchangedCount++;
      this.misses = 0;
      return this.idleDelay();
    }
    if (outcome.empty || outcome.value == null) {
      this.stats.emptyCount++;
      this.misses++;
      if (this.misses >= 3) {
        this.lastKey = "";
        this.lastValue = null;
      }
      return this.idleDelay();
    }
    const nextKey = outcome.key ?? "";
    if (nextKey && this.lastKey && this.sameKey(nextKey)) {
      this.stats.unchangedCount++;
      this.misses = 0;
      return this.idleDelay();
    }
    this.idleStreak = 0;
    this.misses = 0;
    this.stats.resultCount++;
    this.stats.resultChars = typeof nextKey === "string" ? nextKey.length : 0;
    if (nextKey) {
      this.lastKey = nextKey;
      this.history.push({ key: nextKey, value: outcome.value });
      if (this.history.length > this.historySize) this.history.shift();
    }
    this.lastValue = outcome.value;
    this.emitResult(outcome.value);
    return this.freshDelay();
  }
  // After a fresh result, check sooner when the model is fast and leave a
  // little more room when it is slow.
  freshDelay() {
    const base = this.latency ? this.latency * this.freshFactor : 0;
    return Math.round(Math.max(this.freshMin, Math.min(this.freshMax, base)));
  }
  // Repeated unchanged/empty replies back off towards 1.2s, scaled by model
  // latency.
  idleDelay() {
    this.idleStreak++;
    return Math.min(
      this.idleMax,
      Math.round(
        Math.max(this.interval, this.latency * 0.65) *
          Math.pow(1.25, Math.min(4, this.idleStreak - 1)),
      ),
    );
  }
  // While the activity signal is inactive only a slow keep-alive check is
  // made so static/muted sources still work; activity wakes it immediately.
  silentDelay() {
    return Math.min(
      5000,
      Math.round(
        this.interval * 2 * Math.pow(1.6, Math.min(4, this.silentStreak - 1)),
      ),
    );
  }
  sameKey(next) {
    if (!this.lastKey) return false;
    if (this.lastKey === next) return true;
    if (typeof this.lastKey !== "string" || typeof next !== "string")
      return false;
    const a = key(this.lastKey);
    const b = key(next);
    if (!a || !b) return false;
    return similarity(a, b) >= this.same;
  }
  emitResult(value) {
    try {
      this.onResult?.(value);
    } catch {}
  }
  emitPartial(value) {
    try {
      this.onPartial?.(value);
    } catch {}
  }
  fail(error) {
    try {
      this.onError?.(error);
    } catch {}
  }
  snapshot() {
    const s = this.stats;
    return {
      latencyMs: s.scanCount ? Math.round(s.totalMs / s.scanCount) : 0,
      firstTokenMs: s.firstTokenMs,
      scanCount: s.scanCount,
      unchangedCount: s.unchangedCount,
      emptyCount: s.emptyCount,
      resultCount: s.resultCount,
      partialCount: s.partialCount,
      gatedSkips: s.gatedSkips,
      failedCount: s.failedCount,
      yieldedCount: s.yieldedCount,
      resultChars: s.resultChars,
    };
  }
}

module.exports = { ScreenWatch };
