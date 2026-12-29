// Small grayscale evidence only; never contains/replays input or model plans.
// The cursor and unrelated toolbar animation must not count as a page scroll.
function evidence(before, after, { x = 500, y = 500, dy = 1 } = {}) {
  if (before?.length !== 5760 || after?.length !== 5760) return "unknown";
  const cx = Math.round((x * 96) / 1000),
    cy = Math.round((y * 60) / 1000);
  const left = Math.max(2, cx - 25),
    right = Math.min(94, cx + 25);
  const differences = (shift, area = [left, 7, right, 55]) => {
    let sum = 0,
      count = 0,
      texture = 0;
    for (let row = area[1]; row < area[3]; row++) {
      const next = row + shift;
      if (next < 7 || next >= 55) continue;
      for (let col = area[0]; col < area[2]; col++) {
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
      coverage: count / ((area[2] - area[0]) * (area[3] - area[1])),
    };
  };
  const base = differences(0);
  // Positive wheel-down moves page content upward. Require broad translational
  // agreement, not any pixel difference (cursor, hover, clock, video).
  for (let n = 1; n <= 24; n++) {
    const match = differences(dy >= 0 ? -n : n);
    if (
      base.delta >= 1.5 &&
      base.texture >= 2 &&
      match.delta < 8 &&
      match.delta < base.delta * 0.48
    )
      return "moved";
  }
  // Sticky headers and sidebars need not translate with the document. Require
  // the SAME displacement in several textured tiles spanning rows AND columns;
  // one moving cursor, ticker or hover patch is not enough.
  const tiles = [];
  for (let row = 0; row < 3; row++)
    for (let col = 0; col < 3; col++) {
      const area = [
        Math.floor(left + ((right - left) * col) / 3),
        12 + row * 13,
        Math.floor(left + ((right - left) * (col + 1)) / 3),
        25 + row * 13,
      ];
      tiles.push({ row, col, area, base: differences(0, area) });
    }
  for (let n = 1; n <= 24; n++) {
    const matched = tiles.filter((tile) => {
      if (tile.base.delta < 1.5 || tile.base.texture < 2) return false;
      const match = differences(dy >= 0 ? -n : n, tile.area);
      // A tile shifted entirely above the viewport has zero error AND zero
      // evidence. Clipped/empty tiles must not fabricate a consensus.
      return (
        match.coverage >= 0.55 &&
        match.delta < 8 &&
        match.delta < tile.base.delta * 0.48
      );
    });
    if (
      matched.length >= 3 &&
      new Set(matched.map((tile) => tile.row)).size >= 2 &&
      new Set(matched.map((tile) => tile.col)).size >= 2
    )
      return "moved";
  }
  return base.delta < 1.5 ? "unchanged" : "unknown";
}
function surface({ page, app, display, identity } = {}) {
  const url = require("../browser-tabs").normalizeUrl(page?.url, {
    preserveFragment: true,
  });
  return {
    app,
    display,
    pid: identity?.pid,
    ...(url && { url, pagePid: page.pid }),
  };
}
function differentSurface(a, b) {
  return !!(
    a &&
    b &&
    ((a.app && a.app !== b.app) ||
      (a.display != null && a.display !== b.display) ||
      (a.pid != null && a.pid !== b.pid) ||
      (a.url && (a.url !== b.url || a.pagePid !== b.pagePid)))
  );
}
class ScrollFeedback {
  constructor({ clock = () => performance.now(), settleMs = 480 } = {}) {
    this.clock = clock;
    this.settleMs = settleMs;
    this.misses = 0;
    this.uncertain = 0;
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
      this.uncertain = 0;
      this.pending = null;
      this.lastAttempt = null;
      this.repair = null;
      this.repairUsed = false;
    }
    if (this.pending) {
      const pending = this.pending;
      const now = this.clock();
      const frameTime = context?.frameTime ?? now;
      const fresh =
        Number.isFinite(frameTime) &&
        frameTime >= pending.sentAt &&
        (pending.frameTime == null || frameTime > pending.frameTime);
      this.elapsedMs = Math.max(0, now - pending.sentAt);
      const result = fresh
        ? evidence(pending.sample, sample, pending)
        : "unknown";
      if (fresh) {
        pending.frameTime = frameTime;
        this.observations++;
      }
      // The first post-input frame may precede smooth-scroll/Mos animation.
      // Finish immediately on proof; otherwise passively recapture within one
      // bounded window. No new input or planner round consumes this budget.
      if (result === "moved" || this.elapsedMs >= this.settleMs) {
        this.result = result;
        if (result === "moved") {
          this.misses = this.uncertain = 0;
          this.repair = null;
          this.repairUsed = false;
        } else if (result === "unchanged") this.misses++;
        else this.uncertain++;
        this.pending = null;
        this.lastAttempt = pending;
      }
    }
    this.sample = sample?.length === 5760 ? Uint8Array.from(sample) : null;
    this.image = typeof context?.image === "string" ? context.image : null;
    this.surface = current;
    return this.result;
  }
  sent(step, point) {
    if (this.pending) return; // Never overwrite an unobserved dispatch.
    if (this.repair) {
      this.repairUsed = true;
      this.repair = null;
    }
    this.pending = {
      ...point,
      dy: step.dy,
      sample: this.sample,
      image: this.image,
      input: step.keyboard ? "keyboard" : "wheel",
      sentAt: this.clock(),
    };
    this.lastInput = this.pending.input;
    this.elapsedMs = 0;
    this.observations = 0;
    this.result = "pending";
    this.lastAttempt = null;
  }
  reviewCandidate() {
    const attempt = this.lastAttempt;
    if (
      !["unknown", "unchanged"].includes(this.result) ||
      !attempt?.image ||
      attempt.reviewed
    )
      return null;
    attempt.reviewed = true;
    return attempt;
  }
  reviewed(attempt, outcome) {
    if (
      attempt !== this.lastAttempt ||
      !["unknown", "unchanged"].includes(this.result) ||
      !["moved", "unchanged", "uncertain"].includes(outcome)
    )
      return false;
    if (outcome === "moved") {
      this.result = "moved";
      this.misses = this.uncertain = 0;
      this.repair = null;
      this.repairUsed = false;
      return true;
    }
    // A timeout/ambiguous scene is not proof that the wheel failed.
    if (this.result === "unchanged" && outcome === "uncertain") {
      this.misses = Math.max(0, this.misses - 1);
      this.uncertain++;
      this.result = "unknown";
    } else if (this.result === "unknown" && outcome === "unchanged") {
      this.uncertain = Math.max(0, this.uncertain - 1);
      this.misses++;
      this.result = "unchanged";
    }
    return false;
  }
  nextObservationDelay() {
    return this.pending
      ? Math.min(
          80,
          Math.max(0, this.settleMs - (this.clock() - this.pending.sentAt)),
        )
      : 0;
  }
  armRepair(frameTime) {
    if (this.repair) return true;
    if (
      this.pending ||
      this.repairUsed ||
      !this.lastAttempt ||
      !["unknown", "unchanged"].includes(this.result) ||
      !Number.isFinite(frameTime) ||
      frameTime < this.lastAttempt.sentAt
    )
      return false;
    // One materially changed, moderate probe on the CURRENT surface. This
    // neither erases failures nor certifies movement. It avoids forcing an
    // arrow-key fallback in apps where arrows edit text rather than scroll.
    this.repair = { ...this.lastAttempt };
    return true;
  }
  violation(next) {
    if (this.pending)
      return {
        code: "scroll-unobserved",
        reason:
          "The earlier scroll was dispatched but not observed. Inspect a fresh frame before any further scroll; dispatch is not page movement.",
      };
    if (
      this.repair &&
      next &&
      Math.sign(next.dy) === Math.sign(this.repair.dy) &&
      Math.abs(next.dy) <= 500 &&
      !next.dx &&
      ((next.keyboard && this.repair.input !== "keyboard") ||
        (!next.keyboard &&
          Number.isFinite(next.x) &&
          Number.isFinite(next.y) &&
          Number.isFinite(this.repair.x) &&
          Number.isFinite(this.repair.y) &&
          Math.hypot(next.x - this.repair.x, next.y - this.repair.y) >= 120))
    )
      return null;
    if (this.misses + this.uncertain >= 2)
      return {
        code: "scroll-no-progress",
        reason:
          "Two scroll attempts have no verified page movement. Do not vary the delta or move the pointer and retry again. Ask which scrollable pane the user means; do not claim success.",
      };
    if (
      next &&
      (this.misses || this.uncertain) &&
      this.lastInput === "wheel" &&
      !next.keyboard
    )
      return {
        code: "scroll-change-method",
        reason:
          "The wheel produced no verified movement. Do not retry another wheel coordinate/delta. Inspect the intended scrollable pane and focus, then use ONE appropriate keyboard scroll (up/down for a small move, PageUp/PageDown for a page), or ask if focus/boundary is unclear. Never send keys into an editor/player or count key dispatch as success.",
      };
    return null;
  }
}
module.exports = { ScrollFeedback, evidence };
