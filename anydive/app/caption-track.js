// Turns raw OCR text from successive screen samples into stable subtitle
// lines. A line is only surfaced after it appears unchanged (or nearly
// unchanged) in consecutive samples, so a half-drawn frame never becomes a
// spoken sentence.

function clean(text) {
  return (
    String(text || "")
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  );
}

function key(text) {
  return clean(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function editDistance(a, b) {
  const previous = new Uint16Array(b.length + 1);
  const current = new Uint16Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) previous[j] = j;
  for (let i = 1; i <= a.length; i++) {
    current[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + cost,
      );
    }
    previous.set(current);
  }
  return previous[b.length];
}

function similarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const length = Math.max(a.length, b.length);
  return 1 - editDistance(a, b) / length;
}

class CaptionTrack {
  constructor({
    stable = 2,
    same = 0.86,
    pending = 0.66,
    keep = 3000,
    silence = 4,
    window = 1500,
  } = {}) {
    this.stable = stable;
    this.same = same;
    this.pending = pending;
    this.keep = keep;
    this.silence = silence;
    this.window = window;
    this.reset();
  }
  reset() {
    this.accepted = "";
    this.acceptedAt = 0;
    this.history = [];
    this.misses = 0;
  }
  // Returns the line to surface, or null when nothing changed. `now` is in
  // milliseconds and only used to expire a repeated line after a pause.
  // Frames within `window` are compared as a cluster so a single noisy OCR
  // read between two matching reads does not restart the stability wait.
  push(text, now = Date.now(), confidence = 1) {
    const value = clean(text);
    const normalized = key(value);
    if (!value || value.length < 2 || !normalized) {
      this.misses++;
      if (this.misses >= this.silence) {
        this.history = [];
        if (this.accepted && now - this.acceptedAt >= this.keep)
          this.accepted = "";
      }
      return null;
    }
    this.misses = 0;
    if (
      this.accepted &&
      similarity(key(this.accepted), normalized) >= this.same
    ) {
      this.accepted = value;
      this.acceptedAt = now;
      this.history = [];
      return null;
    }
    this.history = this.history.filter(
      (entry) => now - entry.at <= this.window,
    );
    const matches = this.history.filter(
      (entry) => similarity(entry.key, normalized) >= this.pending,
    );
    const current = {
      value,
      key: normalized,
      at: now,
      confidence: Number.isFinite(confidence) ? confidence : 1,
    };
    this.history.push(current);
    if (matches.length + 1 < this.stable) return null;
    // Prefer the clearest read in the matching cluster; a high-confidence
    // complete line wins over a slightly truncated duplicate.
    const best = [current, ...matches].reduce((a, b) => {
      if (b.confidence !== a.confidence)
        return b.confidence > a.confidence ? b : a;
      return b.value.length > a.value.length ? b : a;
    });
    this.accepted = best.value;
    this.acceptedAt = now;
    this.history = [];
    return best.value;
  }
}

module.exports = { CaptionTrack, clean, key, similarity };
