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
    interval = 500,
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
      if (!this.suspended) {
        try {
          await this.tick(signal);
        } catch (error) {
          if (!signal.aborted) this.fail(error);
        }
      }
      await sleep(this.interval, signal);
    }
  }
  async tick(signal) {
    const frame = await this.grab(signal);
    if (!frame || signal.aborted || this.suspended) return;
    const seen = await this.ocr.recognize(frame, signal);
    if (signal.aborted || this.suspended) return;
    const text = seen?.text && seen.confidence >= 0.4 ? seen.text.trim() : "";
    const line = this.track.push(text, Date.now());
    if (line) this.surface(line);
  }
  surface(text) {
    if (!text) return;
    this.pending = text;
    if (this.draining) return;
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
        try {
          const translated = await this.translate(source, {
            signal: controller.signal,
            target: this.target,
          });
          if (
            !this.running ||
            this.suspended ||
            controller.signal.aborted ||
            !translated
          )
            continue;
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
  emit(source, translation) {
    try {
      this.onCaption?.({ source, translation });
    } catch {}
  }
  fail(error) {
    try {
      this.onError?.(error);
    } catch {}
  }
}

module.exports = { LiveCaptions };
