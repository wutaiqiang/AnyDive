const { key, similarity } = require("./caption-track");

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

// Samples the subtitle area and asks the configured vision model to read the
// subtitle and translate it in one step. Only one model call runs at a time:
// the next frame is sampled as soon as the current answer is in, so a fast
// backend can keep up with the video while a slow one never builds a queue of
// stale requests.
class LiveCaptions {
  constructor({
    grab,
    read,
    target = "Simplified Chinese",
    onCaption,
    onError,
    interval = 600,
    retry = 1500,
    same = 0.86,
    contextSize = 3,
  }) {
    this.grab = grab;
    this.read = read;
    this.target = target;
    this.onCaption = onCaption;
    this.onError = onError;
    this.interval = interval;
    this.retry = retry;
    this.same = same;
    this.contextSize = contextSize;
    this.running = false;
    this.suspended = false;
    this.history = [];
    this.lastSource = "";
    this.lastTranslation = "";
    this.misses = 0;
    this.idleStreak = 0;
    this.request = null;
    this.stats = {
      scanCount: 0,
      sameCount: 0,
      noneCount: 0,
      captionCount: 0,
      partialCount: 0,
      translateFailed: 0,
      translateMs: 0,
      translateTotalMs: 0,
      firstTokenMs: 0,
      captionChars: 0,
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
    this.lastSource = "";
    this.lastTranslation = "";
    this.misses = 0;
    this.idleStreak = 0;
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
      const started = performance.now();
      let delay = this.interval;
      if (!this.suspended) {
        try {
          delay = await this.tick(signal);
        } catch (error) {
          if (!signal.aborted) {
            this.stats.translateFailed++;
            this.fail(error);
            delay = this.retry;
          }
        }
      }
      await sleep(Math.max(50, delay - (performance.now() - started)), signal);
    }
  }
  async tick(signal) {
    const started = performance.now();
    const image = await this.grab(signal);
    if (!image || signal.aborted || this.suspended) return this.interval;
    const url = typeof image === "string" ? image : image.url;
    if (!url) return this.interval;
    this.stats.scanCount++;
    const request = new AbortController();
    this.request = request;
    const limited = AbortSignal.any([signal, request.signal]);
    let firstPartial = false;
    let outcome;
    try {
      outcome = await this.read(url, {
        signal: limited,
        target: this.target,
        context: this.history.slice(-this.contextSize),
        previousSource: this.lastSource,
        onPartial: (partial) => {
          if (!this.running || this.suspended || !partial?.translation) return;
          const source = partial.source || "";
          if (source && this.sameSource(source)) return;
          if (!firstPartial) {
            firstPartial = true;
            this.stats.firstTokenMs = Math.round(performance.now() - started);
          }
          this.stats.partialCount++;
          this.emit({
            source: source || this.lastSource || "",
            translation: partial.translation,
            partial: true,
          });
        },
      });
    } catch (error) {
      if (request.signal.aborted || signal.aborted) return this.interval;
      throw error;
    } finally {
      if (this.request === request) this.request = null;
    }
    if (signal.aborted || this.suspended || !outcome) return this.interval;
    const elapsed = Math.max(0, Math.round(performance.now() - started));
    this.stats.translateMs = elapsed;
    this.stats.translateTotalMs += elapsed;
    if (outcome.same) {
      this.stats.sameCount++;
      this.misses = 0;
      return this.idleDelay();
    }
    if (outcome.none || !outcome.translation) {
      this.stats.noneCount++;
      this.misses++;
      if (this.misses >= 3) this.lastSource = "";
      return this.idleDelay();
    }
    const source = outcome.source || "";
    if (
      (source && this.sameSource(source)) ||
      (!source && this.sameTranslation(outcome.translation))
    ) {
      this.stats.sameCount++;
      this.misses = 0;
      return this.idleDelay();
    }
    this.idleStreak = 0;
    this.misses = 0;
    this.stats.captionCount++;
    this.stats.captionChars = source.length;
    if (source) {
      this.lastSource = source;
      this.history.push({ source, translation: outcome.translation });
      if (this.history.length > this.contextSize) this.history.shift();
    }
    this.lastTranslation = outcome.translation;
    this.emit({ source, translation: outcome.translation });
    // A new subtitle was found; check again soon in case the video has
    // already moved on to the next line.
    return Math.min(this.interval, 180);
  }
  // Repeated SAME/NONE replies back off towards 1s so a paused video or a
  // silent stretch does not call the vision model several times a second.
  idleDelay() {
    this.idleStreak++;
    return Math.min(
      1000,
      Math.round(
        this.interval * Math.pow(1.4, Math.min(4, this.idleStreak - 1)),
      ),
    );
  }
  sameSource(source) {
    if (!this.lastSource) return false;
    const a = key(this.lastSource);
    const b = key(source);
    if (!a || !b) return false;
    return similarity(a, b) >= this.same;
  }
  sameTranslation(translation) {
    if (!this.lastTranslation) return false;
    const a = key(this.lastTranslation);
    const b = key(translation);
    if (!a || !b) return false;
    return similarity(a, b) >= this.same;
  }
  emit(caption) {
    try {
      this.onCaption?.(caption);
    } catch {}
  }
  fail(error) {
    try {
      this.onError?.(error);
    } catch {}
  }
  // Metrics only; subtitle text itself never leaves this object.
  snapshot() {
    const s = this.stats;
    return {
      translateMs: s.scanCount
        ? Math.round(s.translateTotalMs / s.scanCount)
        : 0,
      firstTokenMs: s.firstTokenMs,
      scanCount: s.scanCount,
      sameCount: s.sameCount,
      noneCount: s.noneCount,
      captionCount: s.captionCount,
      partialCount: s.partialCount,
      translateFailed: s.translateFailed,
      captionChars: s.captionChars,
    };
  }
}

module.exports = { LiveCaptions };
