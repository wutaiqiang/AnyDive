// Lower the system volume while the owner talks over audio that plays through
// the speakers, then put it back as soon as the utterance ends.
//
// Headphones keep playback out of the microphone, so ducking only engages when
// the caller's `audible` check confirms the microphone is picking up the
// captured system audio. The volume keys are the same media keys a person
// presses, so nothing else in the audio pipeline (ScreenCaptureKit, captions,
// the voiceprint buffer) needs special handling.
const DEFAULT_STEPS = 3;
const DEFAULT_HOLD_MS = 12000;
const STEP_GAP_MS = 45;

class MediaDuck {
  constructor({
    press,
    audible,
    steps = DEFAULT_STEPS,
    holdMs = DEFAULT_HOLD_MS,
    gapMs = STEP_GAP_MS,
    delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    onEvent,
  } = {}) {
    this.press = press;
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
    return this.issued > 0 || this.down;
  }

  // Start ducking for one utterance. Returns false when nothing is playing
  // through the microphone or a duck is already in progress.
  async maybeDuck() {
    if (this.down || this.issued > 0) return false;
    if (!this.audible?.()) return false;
    const generation = ++this.generation;
    this.down = true;
    this.onEvent?.({ state: "started", count: this.steps });
    try {
      for (let i = 0; i < this.steps; i++) {
        if (generation !== this.generation) break;
        this.press("volumedown");
        this.issued++;
        if (i + 1 < this.steps) await this.delay(this.gapMs);
      }
    } catch {
      this.onEvent?.({ state: "failed", count: this.issued });
      this.restore();
      return false;
    } finally {
      this.down = false;
      if (generation === this.generation && this.issued > 0) this.arm();
    }
    return true;
  }

  // Keep the safety timer alive while partial transcripts keep arriving.
  touch() {
    if (this.timer) this.arm();
  }

  arm() {
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.restore();
    }, this.holdMs);
    this.timer?.unref?.();
  }

  clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  // Restore exactly the number of steps that were lowered. Called when the
  // utterance finalizes, is cancelled, or AnyDive stops listening.
  restore() {
    this.clearTimer();
    this.generation++;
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
