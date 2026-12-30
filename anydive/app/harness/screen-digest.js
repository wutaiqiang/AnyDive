// Screen digest cache: remembers the latest screen's hash, frame metadata and
// optional background analysis (OCR words, visual centers, app name). Warm
// paths read the digest instead of waiting for a fresh capture and VLM round
// trip; the hash keeps every cached value verifiably fresh.
const { createHash } = require("node:crypto");
const { abortable } = require("../visual-lanes");
const trace = require("../interaction-trace");

function defaultHash(image) {
  return createHash("sha256").update(String(image)).digest("hex").slice(0, 24);
}

class ScreenDigest {
  constructor({
    analyze = null,
    hash = defaultHash,
    clock = () => Date.now(),
    maxAge = 8000,
  } = {}) {
    this.analyze = analyze;
    this.hash = hash;
    this.clock = clock;
    this.maxAge = maxAge;
    this.current = null;
  }
  update(image, description = {}, options = {}) {
    if (!image) return this.current?.digest ?? null;
    const hash = options.hash ?? this.hash(image);
    const context = Object.fromEntries(
      ["app", "display", "displayId", "displayBounds", "scaleFactor"].map(
        (key) => [
          key,
          description[key] ??
            (this.current?.hash === hash
              ? this.current.context?.[key]
              : null) ??
            null,
        ],
      ),
    );
    if (context.displayBounds)
      context.displayBounds = { ...context.displayBounds };
    if (
      this.current?.hash === hash &&
      JSON.stringify(this.current.context) === JSON.stringify(context)
    ) {
      this.current.at = this.clock();
      if (options.visualCenters)
        this.current.digest.visualCenters = options.visualCenters;
      if (options.controls) this.current.digest.controls = options.controls;
      if (options.summary) this.current.digest.summary = options.summary;
      if (description.app) this.current.digest.app = description.app;
      if (!this.current.digest.analyzed)
        this.analyzeEntry(this.current, image, description, options);
      return this.current.digest;
    }
    this.current?.controller?.abort();
    const entry = {
      hash,
      context,
      at: this.clock(),
      digest: {
        hash,
        ...context,
        frame: description.frame ?? null,
        app: description.app ?? null,
        visualCenters: options.visualCenters ?? null,
        words: options.words ?? null,
        controls: options.controls ?? null,
        summary: options.summary ?? null,
        analyzed: false,
        analyzedAt: null,
      },
      pending: null,
    };
    this.current = entry;
    this.analyzeEntry(entry, image, description, options);
    return entry.digest;
  }
  analyzeEntry(entry, image, description, options) {
    const analyze = options.analyze ?? this.analyze;
    if (
      !analyze ||
      options.signal?.aborted ||
      (entry.pending && !entry.analysisSignal?.aborted)
    )
      return entry;
    entry.controller?.abort();
    entry.controller = new AbortController();
    const signal = (entry.analysisSignal = AbortSignal.any(
      [entry.controller.signal, options.signal].filter(Boolean),
    ));
    const pending = abortable(
      Promise.resolve().then(
        trace.bind(
          () => {
            signal.throwIfAborted();
            return analyze(image, description, { ...options, signal });
          },
          trace.current().interactionSource === "screen"
            ? trace.current()
            : trace.create("screen"),
        ),
      ),
      signal,
    )
      .then((result) => {
        if (
          this.current !== entry ||
          signal.aborted ||
          entry.pending !== pending
        )
          return entry.digest;
        if (result && typeof result === "object") {
          if (result.words) entry.digest.words = result.words;
          if (result.width) entry.digest.width = result.width;
          if (result.height) entry.digest.height = result.height;
          if (result.summary) entry.digest.summary = result.summary;
          if (result.app && !entry.digest.app) entry.digest.app = result.app;
          if (result.visualCenters)
            entry.digest.visualCenters = result.visualCenters;
          if (result.controls) entry.digest.controls = result.controls;
          if (result.methodControls)
            entry.digest.methodControls = result.methodControls;
        }
        entry.digest.analyzed = true;
        entry.digest.analyzedAt = this.clock();
        return entry.digest;
      })
      .catch(() => entry.digest)
      .finally(() => {
        if (entry.pending === pending) entry.pending = null;
      });
    entry.pending = pending;
    return entry;
  }
  get({ maxAge = this.maxAge } = {}) {
    const entry = this.current;
    if (!entry) return null;
    if (this.clock() - entry.at > maxAge) return null;
    return entry.digest;
  }
  fresh(image, options = {}) {
    const digest = this.get(options);
    return !!digest && !!image && digest.hash === this.hash(image);
  }
  async wait(options = {}) {
    const entry = this.current;
    if (!entry) return null;
    if (entry.pending) await entry.pending.catch(() => null);
    return this.get(options);
  }
  cancelAnalysis() {
    this.current?.controller?.abort();
  }
  reset() {
    this.cancelAnalysis();
    this.current = null;
  }
}

module.exports = { ScreenDigest, defaultHash };
