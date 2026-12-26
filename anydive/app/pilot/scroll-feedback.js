// Small grayscale evidence only; never contains/replays input or model plans.
// The cursor and unrelated toolbar animation must not count as a page scroll.
function evidence(before, after, { x = 500, y = 500, dy = 1 } = {}) {
  if (before?.length !== 5760 || after?.length !== 5760) return "unknown";
  const cx = Math.round((x * 96) / 1000),
    cy = Math.round((y * 60) / 1000);
  const left = Math.max(2, cx - 25),
    right = Math.min(94, cx + 25);
  const differences = (shift) => {
    let sum = 0,
      count = 0,
      texture = 0;
    for (let row = 7; row < 55; row++) {
      const next = row + shift;
      if (next < 7 || next >= 55) continue;
      for (let col = left; col < right; col++) {
        if (
          Math.abs(col - cx) <= 5 &&
          (Math.abs(row - cy) <= 4 || Math.abs(next - cy) <= 4)
        )
          continue;
        const i = row * 96 + col;
        sum += Math.abs(before[i] - after[next * 96 + col]);
        texture += Math.abs(before[i] - before[i - 1]);
        count++;
      }
    }
    return {
      delta: sum / Math.max(1, count),
      texture: texture / Math.max(1, count),
    };
  };
  const base = differences(0);
  if (base.delta < 1.5) return "unchanged";
  if (base.texture < 2) return "unknown";
  // Positive wheel-down moves page content upward. Require broad translational
  // agreement, not any pixel difference (cursor, hover, clock, video).
  for (let n = 1; n <= 24; n++) {
    const match = differences(dy >= 0 ? -n : n);
    if (match.delta < 8 && match.delta < base.delta * 0.48) return "moved";
  }
  return "unknown";
}
function surface({ page, app } = {}) {
  const url = require("../browser-tabs").normalizeUrl(page?.url, {
    preserveFragment: true,
  });
  return { app, ...(url && { url, pid: page.pid }) };
}
function differentSurface(a, b) {
  return !!(
    a &&
    b &&
    ((a.app && b.app && a.app !== b.app) ||
      (a.url && (a.url !== b.url || a.pid !== b.pid)))
  );
}
class ScrollFeedback {
  constructor() {
    this.misses = 0;
  }
  observe(sample, context) {
    const current = surface(context);
    if (
      (this.pending || this.result) &&
      differentSurface(this.surface, current)
    ) {
      // A navigation is not evidence that the earlier page scrolled. Do not
      // carry its failure budget or successful displacement onto a new page.
      this.result = "context-changed";
      this.misses = 0;
      this.pending = null;
    }
    if (this.pending) {
      const pending = this.pending;
      this.lastInput = pending.input;
      this.result = evidence(pending.sample, sample, pending);
      this.misses = this.result === "moved" ? 0 : this.misses + 1;
      this.pending = null;
    }
    this.sample = sample?.length === 5760 ? Uint8Array.from(sample) : null;
    this.surface = current;
    return this.result;
  }
  sent(step, point) {
    this.pending = {
      ...point,
      dy: step.dy,
      sample: this.sample,
      input: step.keyboard ? "keyboard" : "wheel",
    };
    this.result = "pending";
  }
  violation(next) {
    if (this.pending)
      return {
        code: "scroll-unobserved",
        reason:
          "The earlier scroll was dispatched but not observed. Inspect a fresh frame before any further scroll; dispatch is not page movement.",
      };
    if (this.misses >= 2)
      return {
        code: "scroll-no-progress",
        reason:
          "Two scroll attempts have no verified page movement. Do not vary the delta or move the pointer and retry again. Ask which scrollable pane the user means; do not claim success.",
      };
    if (next && this.misses && this.lastInput === "wheel" && !next.keyboard)
      return {
        code: "scroll-change-method",
        reason:
          "The wheel produced no verified movement. Do not retry another wheel coordinate/delta. Inspect the intended scrollable pane and focus, then use ONE appropriate keyboard scroll (up/down for a small move, PageUp/PageDown for a page), or ask if focus/boundary is unclear. Never send keys into an editor/player or count key dispatch as success.",
      };
    return null;
  }
}
module.exports = { ScrollFeedback, evidence };
