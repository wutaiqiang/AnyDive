// Screen digest cache: remembers the latest screen's hash, frame metadata and
// optional background analysis (OCR words, visual centers, app name). Warm
// paths read the digest instead of waiting for a fresh capture and VLM round
// trip; the hash keeps every cached value verifiably fresh.
const { createHash } = require("node:crypto");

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
    if (this.current?.hash === hash) {
      this.current.at = this.clock();
      if (options.visualCenters)
        this.current.digest.visualCenters = options.visualCenters;
      if (description.app) this.current.digest.app = description.app;
      return this.current.digest;
    }
    const entry = {
      hash,
      at: this.clock(),
      digest: {
        hash,
        frame: description.frame ?? null,
        app: description.app ?? null,
        visualCenters: options.visualCenters ?? null,
        words: options.words ?? null,
        summary: options.summary ?? null,
        analyzed: false,
      },
      pending: null,
    };
    this.current = entry;
    const analyze = options.analyze ?? this.analyze;
    if (analyze) {
      entry.pending = Promise.resolve()
        .then(() => analyze(image, description, options))
        .then((result) => {
          if (this.current !== entry) return entry.digest;
          if (result && typeof result === "object") {
            if (result.words) entry.digest.words = result.words;
            if (result.width) entry.digest.width = result.width;
            if (result.height) entry.digest.height = result.height;
            if (result.summary) entry.digest.summary = result.summary;
            if (result.app && !entry.digest.app) entry.digest.app = result.app;
            if (result.visualCenters)
              entry.digest.visualCenters = result.visualCenters;
          }
          entry.digest.analyzed = true;
          return entry.digest;
        })
        .catch(() => entry.digest)
        .finally(() => {
          if (entry.pending) entry.pending = null;
        });
    }
    return entry.digest;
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
  reset() {
    this.current = null;
  }
}

module.exports = { ScreenDigest, defaultHash };
