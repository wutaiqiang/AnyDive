const { CaptionTrack } = require("./caption-track");
const { LatestRun } = require("./latest-run");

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

// Samples the subtitle area of the screen, turns stable OCR lines into
// translated captions and keeps only the newest translation in flight.
class LiveCaptions {
  constructor({
    grab,
    ocr,
    translate,
    target = "Simplified Chinese",
    onCaption,
    onError,
    interval = 300,
    stable = 2,
    cacheSize = 32,
  }) {
    this.grab = grab;
    this.ocr = ocr;
    this.translate = translate;
    this.target = target;
    this.onCaption = onCaption;
    this.onError = onError;
    this.interval = interval;
    this.stable = stable;
    this.cacheSize = cacheSize;
    this.running = false;
    this.suspended = false;
    this.cache = new Map();
    this.stats = { ocrMs: 0, translateMs: 0 };
    this.track = new CaptionTrack({ stable });
    // Newest subtitle wins: a superseded translation is cancelled and its late
    // output is dropped instead of being shown ahead of the current line.
    this.jobs = new LatestRun({
      run: (source, { signal, partial }) =>
        this.translateLine(source, signal, partial),
      onPartial: (source, value) => {
        if (
          this.running &&
          !this.suspended &&
          typeof value === "string" &&
          value.trim()
        )
          this.emit(source, value, true);
      },
      onResult: (source, translation) => {
        if (!this.running || this.suspended || !translation) return;
        this.remember(source, translation);
        this.emit(source, translation);
      },
      onError: (error) => {
        if (this.running && !this.suspended) this.fail(error);
      },
    });
  }
  get active() {
    return this.running;
  }
  get paused() {
    return this.suspended;
  }
  // Kept for callers that inspect whether a line is in flight.
  get pending() {
    return this.jobs.input ?? "";
  }
  start() {
    if (this.running) return;
    this.running = true;
    this.suspended = false;
    this.controller = new AbortController();
    this.track = new CaptionTrack({ stable: this.stable });
    void this.loop(this.controller.signal);
  }
  async stop() {
    if (!this.running) return;
    this.running = false;
    this.suspended = false;
    this.jobs.abort();
    this.controller?.abort();
    this.controller = null;
    this.track.reset();
  }
  pause() {
    if (!this.running || this.suspended) return;
    this.suspended = true;
    this.jobs.abort();
    this.track.reset();
  }
  resume() {
    if (!this.running || !this.suspended) return;
    this.suspended = false;
    this.track.reset();
  }
  async loop(signal) {
    while (this.running && !signal.aborted) {
      const started = Date.now();
      if (!this.suspended) {
        try {
          await this.tick(signal);
        } catch (error) {
          if (!signal.aborted) this.fail(error);
        }
      }
      // Keep a steady sampling cadence; waiting the full interval after a slow
      // OCR pass would stretch every subtitle by a second or more.
      await sleep(Math.max(5, this.interval - (Date.now() - started)), signal);
    }
  }
  async tick(signal) {
    const started = performance.now();
    const frame = await this.grab(signal);
    if (!frame || signal.aborted || this.suspended) return;
    const seen = await this.ocr.recognize(frame, signal);
    if (signal.aborted || this.suspended) return;
    this.stats.ocrMs = Math.round(performance.now() - started);
    const text = seen?.text && seen.confidence >= 0.4 ? seen.text.trim() : "";
    const line = this.track.push(text, Date.now());
    if (line) this.surface(line);
  }
  surface(text) {
    if (text && this.running && !this.suspended) this.jobs.submit(text);
  }
  async translateLine(source, signal, partial) {
    const cached = this.cache.get(source);
    if (cached) return cached;
    const started = performance.now();
    const translated = await this.translate(source, {
      signal,
      target: this.target,
      onPartial: partial,
    });
    if (signal.aborted) return "";
    this.stats.translateMs = Math.round(performance.now() - started);
    return translated;
  }
  remember(source, translation) {
    this.cache.delete(source);
    this.cache.set(source, translation);
    while (this.cache.size > this.cacheSize)
      this.cache.delete(this.cache.keys().next().value);
  }
  emit(source, translation, partial = false) {
    try {
      this.onCaption?.(
        partial
          ? { source, translation, partial: true }
          : { source, translation },
      );
    } catch {}
  }
  fail(error) {
    try {
      this.onError?.(error);
    } catch {}
  }
}

module.exports = { LiveCaptions };
