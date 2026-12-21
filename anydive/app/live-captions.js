const { CaptionTrack } = require("./caption-track");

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
    this.pending = "";
    this.draining = false;
    this.translating = null;
    this.cache = new Map();
    this.stats = { ocrMs: 0, translateMs: 0 };
    this.track = new CaptionTrack({ stable });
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
    this.controller = new AbortController();
    this.track = new CaptionTrack({ stable: this.stable });
    void this.loop(this.controller.signal);
  }
  async stop() {
    if (!this.running) return;
    this.running = false;
    this.suspended = false;
    this.pending = "";
    this.translating?.abort();
    this.translating = null;
    this.controller?.abort();
    this.controller = null;
    this.track.reset();
  }
  pause() {
    if (!this.running || this.suspended) return;
    this.suspended = true;
    this.pending = "";
    this.translating?.abort();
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
    if (!text) return;
    this.pending = text;
    if (this.draining) {
      // A newer subtitle supersedes the line currently being translated.
      // Cancel that request instead of showing a stale line first.
      const stale = this.translating;
      if (stale) {
        this.translating = null;
        stale.abort();
      }
      return;
    }
    this.draining = true;
    void this.drain();
  }
  async drain() {
    try {
      while (this.pending && this.running && !this.suspended) {
        const source = this.pending;
        this.pending = "";
        const cached = this.cache.get(source);
        if (cached) {
          this.emit(source, cached);
          continue;
        }
        const controller = (this.translating = new AbortController());
        const started = performance.now();
        try {
          const translated = await this.translate(source, {
            signal: controller.signal,
            target: this.target,
            onPartial: (value) => {
              if (controller.signal.aborted || !this.running || this.suspended)
                return;
              if (typeof value === "string" && value.trim())
                this.emit(source, value, true);
            },
          });
          if (
            !this.running ||
            this.suspended ||
            controller.signal.aborted ||
            !translated
          )
            continue;
          this.stats.translateMs = Math.round(performance.now() - started);
          this.remember(source, translated);
          this.emit(source, translated);
        } catch (error) {
          if (!controller.signal.aborted && this.running && !this.suspended)
            this.fail(error);
        } finally {
          if (this.translating === controller) this.translating = null;
        }
      }
    } finally {
      this.draining = false;
      if (this.pending && this.running && !this.suspended)
        this.surface(this.pending);
    }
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
