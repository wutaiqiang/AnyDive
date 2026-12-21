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
    pending = 0.6,
    keep = 3000,
    silence = 4,
  } = {}) {
    this.stable = stable;
    this.same = same;
    this.pending = pending;
    this.keep = keep;
    this.silence = silence;
    this.reset();
  }
  reset() {
    this.accepted = "";
    this.acceptedAt = 0;
    this.candidate = "";
    this.candidateCount = 0;
    this.misses = 0;
  }
  // Returns the line to surface, or null when nothing changed. `now` is in
  // milliseconds and only used to expire a repeated line after a pause.
  push(text, now = Date.now()) {
    const value = clean(text);
    const normalized = key(value);
    if (!value || value.length < 2 || !normalized) {
      this.misses++;
      if (this.misses >= this.silence) {
        this.candidate = "";
        this.candidateCount = 0;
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
      this.candidate = "";
      this.candidateCount = 0;
      return null;
    }
    if (
      this.candidate &&
      similarity(key(this.candidate), normalized) >= this.pending
    ) {
      this.candidate = value;
      this.candidateCount++;
    } else {
      this.candidate = value;
      this.candidateCount = 1;
    }
    if (this.candidateCount < this.stable) return null;
    this.accepted = value;
    this.acceptedAt = now;
    this.candidate = "";
    this.candidateCount = 0;
    return value;
  }
}

module.exports = { CaptionTrack, clean, similarity };
