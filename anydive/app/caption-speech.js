// Sequential narration for translated live captions.
//
// A new subtitle frame must not replace the previous line while it is still
// waiting to be spoken. Completed lines are kept in order, short bursts are
// merged so the English sounds continuous, and the speech rate rises while a
// backlog exists so narration can keep up with the video. Only a long backlog
// drops the oldest lines to stay in sync.

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const trace = require("./interaction-trace");

class CaptionSpeechQueue {
  constructor({
    say,
    busy = () => false,
    rate = 1,
    maxQueued = 6,
    maxAgeMs = 12000,
    mergeChars = 220,
    pollMs = 80,
    clock = () => Date.now(),
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = {}) {
    this.say = say;
    this.busy = busy;
    this.rate = rate;
    this.maxQueued = maxQueued;
    this.maxAgeMs = maxAgeMs;
    this.mergeChars = mergeChars;
    this.pollMs = pollMs;
    this.clock = clock;
    this.sleep = sleep;
    this.queue = [];
    this.generation = 0;
    this.draining = false;
    this.saying = false;
    this.stats = { queued: 0, spoken: 0, merged: 0, dropped: 0 };
  }
  get pending() {
    return this.queue.length;
  }
  get speaking() {
    return this.saying;
  }
  push(text, { key = "" } = {}) {
    const value = String(text || "").trim();
    if (!value) return false;
    if (key) {
      const last = this.queue.at(-1);
      if (last && last.key === key) {
        last.text = value;
        last.at = this.clock();
        last.origin = trace.current();
        this.stats.queued++;
        return true;
      }
    }
    this.queue.push({
      text: value,
      key,
      at: this.clock(),
      origin: trace.current(),
    });
    this.stats.queued++;
    while (this.queue.length > this.maxQueued) {
      this.queue.shift();
      this.stats.dropped++;
    }
    void this.drain();
    return true;
  }
  clear() {
    this.generation++;
    this.queue = [];
  }
  async drain() {
    if (this.draining || !this.queue.length) return;
    this.draining = true;
    const generation = this.generation;
    try {
      while (this.queue.length && generation === this.generation) {
        const now = this.clock();
        while (this.queue.length && now - this.queue[0].at > this.maxAgeMs) {
          this.queue.shift();
          this.stats.dropped++;
        }
        if (!this.queue.length) return;
        // An assistant reply is spoken first; captions wait instead of cutting
        // it off. Re-check the generation while waiting.
        while (this.busy() && generation === this.generation) {
          await this.sleep(this.pollMs);
          if (generation !== this.generation) return;
        }
        if (generation !== this.generation || !this.queue.length) return;
        // An owner reply can hold the queue longer than the subtitle TTL.
        // Recheck after that wait, not only before it.
        if (this.clock() - this.queue[0].at > this.maxAgeMs) continue;
        // Backlog that was waiting behind this line: speed up to catch up
        // with the video instead of dropping the queue.
        const backlog = this.queue.length - 1;
        const first = this.queue.shift();
        let text = first.text;
        const origins = [first.origin];
        // Join a short burst into one utterance so the English is continuous
        // and a backlog clears without making every fragment its own speech.
        while (
          this.queue.length &&
          text.length < this.mergeChars &&
          this.clock() - first.at <= 2500
        ) {
          const next = this.queue[0];
          if (text.length + next.text.length + 1 > this.mergeChars) break;
          this.queue.shift();
          text += " " + next.text;
          origins.push(next.origin);
          this.stats.merged++;
        }
        const factor = backlog >= 2 ? 1.3 : backlog >= 1 ? 1.12 : 1;
        const base = typeof this.rate === "function" ? this.rate() : this.rate;
        const rate = clamp((Number(base) || 1) * factor, 0.75, 1.6);
        try {
          this.saying = true;
          await trace.run(trace.merge(origins), () => this.say(text, rate));
          this.stats.spoken++;
        } catch {
        } finally {
          this.saying = false;
        }
      }
    } finally {
      this.draining = false;
      if (this.queue.length) void this.drain();
    }
  }
  snapshot() {
    return { ...this.stats, pending: this.queue.length };
  }
}

module.exports = { CaptionSpeechQueue };
