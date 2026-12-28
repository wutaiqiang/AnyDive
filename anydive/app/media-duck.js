// Lower the system volume while the owner talks over audio that plays through
// the speakers, then put it back as soon as the utterance ends.
//
// Headphones keep playback out of the microphone, so ducking only engages when
// the caller's `audible` check confirms the microphone is picking up the
// captured system audio. The volume keys are the same media keys a person
// presses, so nothing else in the audio pipeline (ScreenCaptureKit, captions,
// the voiceprint buffer) needs special handling. macOS uses an exact,
// compare-before-restore volume lease; media keys are a legacy fallback only.
const DEFAULT_STEPS = 3;
const DEFAULT_HOLD_MS = 12000;
const STEP_GAP_MS = 45;

class MediaDuck {
  constructor({
    press,
    volume,
    audible,
    steps = DEFAULT_STEPS,
    holdMs = DEFAULT_HOLD_MS,
    gapMs = STEP_GAP_MS,
    delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    onEvent,
    clock = () => performance.now(),
    probeHoldMs = 1400,
  } = {}) {
    this.press = press;
    this.volume = volume;
    this.clock = clock;
    this.probeHoldMs = probeHoldMs;
    this.probeFrames = 0;
    this.probeFrameAt = -Infinity;
    this.lastBlockedAt = -Infinity;
    this.probeAfter = 0;
    this.provisional = false;
    this.lease = null;
    this.restoreAttempts = 0;
    this.restoring = false;
    this.audible = audible;
    this.steps = steps;
    this.holdMs = holdMs;
    this.gapMs = gapMs;
    this.delay = delay;
    this.onEvent = onEvent;
    this.issued = 0;
    this.down = false;
    this.generation = 0;
    this.timer = null;
  }

  get active() {
    return !!this.lease || this.issued > 0 || this.down;
  }

  // Acoustic etiquette is not speaker admission. Three consecutive VAD frames
  // plus independent near-end residual evidence may buy a SHORT quiet window
  // before the mixed voiceprint becomes usable. No task/TTS is cancelled here.
  consider(probability, media) {
    if (!this.volume || this.active || this.clock() < this.probeAfter) return;
    // PCM arrives every 20 ms, whereas Silero produces one score per 32 ms.
    // An undefined score means "not enough samples yet", NOT silence. Resetting
    // here made three consecutive scores impossible on the real audio clock.
    if (probability === undefined) return;
    const now = this.clock();
    if (now - this.probeFrameAt > 250) this.probeFrames = 0;
    this.probeFrameAt = now;
    if (!(probability >= 0.6 && media?.nearEnd && media.playing)) {
      this.probeFrames = 0;
      if (probability >= 0.6 && media?.playing)
        this.blocked("near-end-unconfirmed");
      return;
    }
    if (++this.probeFrames < 3) return;
    this.probeFrames = 0;
    void this.maybeDuck({ probe: true });
  }

  blocked(reason) {
    const now = this.clock();
    if (now - this.lastBlockedAt < 2000) return;
    this.lastBlockedAt = now;
    this.onEvent?.({ state: "skipped", reason });
  }

  // Start ducking for one utterance. Returns false when nothing is playing
  // through the microphone or a duck is already in progress.
  async maybeDuck({ probe = false } = {}) {
    if (this.active) {
      if (!probe && this.provisional && !this.restoring) {
        this.provisional = false;
        this.arm();
      }
      return false;
    }
    if (!this.audible?.()) {
      this.blocked("playback-not-audible");
      return false;
    }
    const generation = ++this.generation;
    this.down = true;
    this.restoreAttempts = 0;
    this.provisional = probe;
    try {
      if (this.volume) {
        this.lease = this.volume.lower(0.03);
        if (!this.lease) {
          this.blocked("volume-already-low");
          return false;
        }
        this.onEvent?.({
          state: "started",
          reason: probe ? "near-end-probe" : "owner-duck",
          volumeBefore: Math.round(
            Math.max(...this.lease.values.map((v) => v.before)) * 100,
          ),
          volumeAfter: Math.round(
            Math.max(...this.lease.values.map((v) => v.applied)) * 100,
          ),
        });
        return true;
      }
      this.onEvent?.({ state: "started", count: this.steps });
      for (let i = 0; i < this.steps; i++) {
        if (generation !== this.generation) break;
        this.press("volumedown");
        this.issued++;
        if (i + 1 < this.steps) await this.delay(this.gapMs);
      }
    } catch (error) {
      if (error?.volumeLease) this.lease = error.volumeLease;
      this.onEvent?.({
        state: "failed",
        count: this.issued,
        ...(this.volume && { reason: "volume-unavailable" }),
      });
      this.restore();
      return false;
    } finally {
      if (generation === this.generation) {
        this.down = false;
        if (this.active && !this.restoring) this.arm();
        else if (this.provisional) {
          this.provisional = false;
          this.probeAfter = this.clock() + 1500;
        }
      }
    }
    return true;
  }

  // Keep the safety timer alive while partial transcripts keep arriving.
  touch() {
    if (this.timer && !this.provisional && !this.restoring) this.arm();
  }

  arm() {
    this.clearTimer();
    this.timer = setTimeout(
      () => {
        this.timer = null;
        this.restore();
      },
      this.provisional ? this.probeHoldMs : this.holdMs,
    );
    this.timer?.unref?.();
  }

  clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  // An empty/early ASR result is not an acoustic endpoint. Preserve the short
  // near-end probe until its own deadline; only verified utterance leases end
  // with recognition. Explicit microphone stop/cancel still calls restore().
  settle() {
    if (this.provisional && !this.restoring) return false;
    return this.restore();
  }

  // Restore exactly the number of steps that were lowered. Called when the
  // utterance finalizes, is cancelled, or AnyDive stops listening.
  restore() {
    this.clearTimer();
    this.generation++;
    this.down = false;
    this.probeFrames = 0;
    this.probeFrameAt = -Infinity;
    if (this.provisional) this.probeAfter = this.clock() + 1500;
    this.provisional = false;
    const lease = this.lease;
    this.lease = null;
    if (lease) {
      try {
        const restored = this.volume.restore(lease);
        this.restoring = false;
        this.onEvent?.({
          state: restored ? "completed" : "skipped",
          reason: restored ? "volume-restored" : "volume-changed",
        });
        return restored;
      } catch {
        this.restoring = true;
        this.lease = lease;
        if (++this.restoreAttempts < 3) {
          this.timer = setTimeout(() => this.restore(), 150);
          this.timer?.unref?.();
        }
        this.onEvent?.({ state: "failed", reason: "volume-restore-failed" });
        return false;
      }
    }
    const count = this.issued;
    this.issued = 0;
    if (!count) return false;
    try {
      for (let i = 0; i < count; i++) this.press("volumeup");
    } catch {
      this.onEvent?.({ state: "failed", count });
      return false;
    }
    this.onEvent?.({ state: "completed", count });
    return true;
  }
}

module.exports = { MediaDuck, DEFAULT_STEPS };
