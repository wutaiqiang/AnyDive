// Short-term memory for the current Pilot task.
//
// `history` in the model context only carries the last 12 raw receipts. This
// ledger keeps a compact record of every dispatched batch, pins the steps that
// matter later (typed input, key presses, failures, deletions, clicks that
// changed nothing), folds long runs into summaries, keeps the goal and user
// updates separate, and records whether the next frame differed after a batch.
// Typed text is never retained, only its length.

const { createHash } = require("node:crypto");

const INPUT = /^(?:type|paste|hotkey|press|delete)\b/;
const CLICK = /^(?:click|double|right)\b/;

function describeStep(step) {
  if (!step || typeof step.action !== "string") return "";
  const action = step.action;
  let text = action;
  switch (action) {
    case "type":
    case "paste":
    case "label":
      text = action + " [" + String(step.text || "").length + " chars]";
      break;
    case "click":
    case "double":
    case "right":
    case "move":
    case "drag":
      text =
        (step.focusAnchor ? "focusclick" : action) +
        " " +
        step.x +
        "," +
        step.y +
        (step.relative ? " rel" : "");
      break;
    case "scroll":
      text = action + " " + step.dy + (step.dx ? "," + step.dx : "");
      break;
    case "press":
    case "hotkey":
    case "keydown":
    case "keyup":
      text = action + " " + step.text;
      break;
    case "activate":
    case "focus_next":
    case "focus_previous":
    case "media_pause":
    case "media_play":
    case "media_seek":
    case "media_volume":
    case "open":
    case "switch":
    case "focus":
      // The named app is the scope of this action's expected visible result,
      // not private typed text. Losing it made app activation get judged as
      // completion of the entire cross-app goal.
      text = action + (step.text ? " " + String(step.text).slice(0, 120) : "");
      break;
    case "sleep":
    case "wait":
    case "observe":
      text =
        (action === "wait" ? "wait_until" : action) +
        (step.ms != null ? " " + step.ms : "");
      break;
    case "display":
      text = "display " + step.index;
      break;
    case "inspect":
      text =
        step.x != null
          ? "inspect " + [step.x, step.y, step.w, step.h].join(",")
          : "inspect";
      break;
    case "box":
    case "circle":
    case "highlight":
    case "line":
    case "arrow":
      text =
        action +
        " " +
        [step.x, step.y, step.w, step.h]
          .filter((n) => Number.isFinite(n))
          .join(",");
      break;
    case "done":
      text = "done";
      break;
  }
  return step.deletion ? text + " [delete]" : text;
}

function important(entry) {
  if (entry.error || entry.interrupted || entry.partial || entry.deletion)
    return true;
  if (entry.actions.some((item) => INPUT.test(item))) return true;
  // A click that left the next frame unchanged is a likely miss worth keeping.
  return (
    entry.changed === false && entry.actions.some((item) => CLICK.test(item))
  );
}

function plain(entry) {
  const out = { frame: entry.frame, actions: entry.actions.slice(0, 16) };
  if (entry.completed != null) out.completed = entry.completed;
  if (entry.requested != null && entry.requested !== entry.completed)
    out.requested = entry.requested;
  if (entry.changed != null) out.changed = entry.changed;
  if (entry.error) out.error = entry.error;
  if (entry.interrupted) out.interrupted = true;
  if (entry.partial) out.partial = entry.partial;
  if (entry.deletion) out.deletion = true;
  if (entry.note) out.note = entry.note;
  return out;
}

class WorkingMemory {
  constructor(options = {}) {
    this.maxEntries = options.maxEntries ?? 24;
    this.maxMilestones = options.maxMilestones ?? 8;
    this.maxSummary = options.maxSummary ?? 6;
    this.maxUpdates = options.maxUpdates ?? 8;
    this.maxChars = options.maxChars ?? 2200;
    this.clear();
  }
  clear() {
    this.original = "";
    this.updates = [];
    this.entries = [];
    this.milestones = [];
    this.summary = [];
    this.lastFrame = 0;
    this.completed = 0;
    this.lastPrint = "";
    this.lastChanged = undefined;
    this.pending = null;
  }
  start(goal) {
    this.clear();
    this.original = String(goal || "")
      .trim()
      .slice(0, 12000);
  }
  updateGoal(text) {
    const value = String(text || "")
      .trim()
      .slice(0, 2000);
    if (!value || value === this.original || this.updates.at(-1) === value)
      return;
    this.updates.push(value);
    while (this.updates.length > this.maxUpdates) this.updates.shift();
  }
  // Compare the next captured frame with the previous one. A false value after
  // a batch is useful evidence that the action may not have landed.
  observe(image) {
    if (typeof image !== "string" || !image) return undefined;
    const print = createHash("sha256").update(image).digest("hex").slice(0, 16);
    if (!this.lastPrint) {
      this.lastPrint = print;
      return undefined;
    }
    const changed = print !== this.lastPrint;
    this.lastPrint = print;
    this.lastChanged = changed;
    const entry = this.pending;
    if (entry) {
      this.pending = null;
      entry.changed = changed;
      if (entry.receipt) entry.receipt.changed = changed;
    }
    return changed;
  }
  record({ steps = [], receipt = {}, frame } = {}) {
    const completed = Math.max(0, Number(receipt.completed) || 0);
    const executed = Array.isArray(steps) ? steps.slice(0, completed) : [];
    const actions = executed.map(describeStep).filter(Boolean);
    if (
      !actions.length &&
      !receipt.error &&
      !receipt.interrupted &&
      !receipt.partialCharacters
    )
      return null;
    const index = Number.isFinite(receipt.frame) ? receipt.frame : frame;
    const entry = {
      frame: Number.isFinite(index) ? index : this.lastFrame + 1,
      actions,
      completed,
      requested: Number.isInteger(receipt.requested)
        ? receipt.requested
        : steps.length,
    };
    if (receipt.error) entry.error = String(receipt.error).slice(0, 200);
    if (receipt.interrupted) entry.interrupted = true;
    if (receipt.partialCharacters) entry.partial = receipt.partialCharacters;
    if (receipt.screenCheck)
      entry.note = String(receipt.screenCheck).slice(0, 160);
    if (executed.some((step) => step.deletion)) entry.deletion = true;
    if (entry.requested > completed)
      entry.remaining = entry.requested - completed;
    entry.receipt = receipt;
    this.lastFrame = Math.max(this.lastFrame, entry.frame);
    this.completed += completed;
    this.entries.push(entry);
    this.pending = entry;
    this.compact();
    return entry;
  }
  compact() {
    while (this.entries.length > this.maxEntries) {
      const old = this.entries.shift();
      if (important(old)) this.remember(old);
      else this.fold(old);
    }
    while (this.summary.length > this.maxSummary) {
      const older = this.summary.shift();
      const next = this.summary[0];
      if (!next) continue;
      next.first = Math.min(next.first, older.first);
      for (const [key, count] of Object.entries(older.counts))
        next.counts[key] = (next.counts[key] || 0) + count;
    }
  }
  remember(entry) {
    this.milestones.push(plain(entry));
    if (this.milestones.length > this.maxMilestones)
      this.milestones.splice(1, 1);
  }
  fold(entry) {
    const tail = this.summary.at(-1);
    let bucket =
      tail && tail.keys < 12
        ? tail
        : (this.summary.push({
            first: entry.frame,
            last: entry.frame,
            keys: 0,
            counts: {},
          }),
          this.summary.at(-1));
    bucket.first = Math.min(bucket.first, entry.frame);
    bucket.last = Math.max(bucket.last, entry.frame);
    for (const action of entry.actions) {
      const key = action.slice(0, 48);
      if (!Object.hasOwn(bucket.counts, key)) bucket.keys++;
      bucket.counts[key] = (bucket.counts[key] || 0) + 1;
    }
  }
  context(skipFrames = []) {
    const skip = new Set(
      (Array.isArray(skipFrames) ? skipFrames : []).filter(
        (frame) => frame != null,
      ),
    );
    const result = {};
    if (this.updates.length)
      result.goal = {
        original: this.original,
        updates: this.updates.slice(),
      };
    if (this.completed || this.lastFrame) {
      result.progress = {};
      if (this.completed) result.progress.completed = this.completed;
      if (this.lastFrame) result.progress.frame = this.lastFrame;
    }
    const steps = this.entries
      .filter((entry) => !skip.has(entry.frame))
      .map(plain);
    if (steps.length) result.steps = steps;
    const milestones = this.milestones.filter(
      (entry) => !skip.has(entry.frame),
    );
    if (milestones.length) result.milestones = milestones;
    if (this.summary.length)
      result.summary = this.summary.map((bucket) => ({
        frames:
          bucket.first === bucket.last
            ? String(bucket.first)
            : bucket.first + "-" + bucket.last,
        actions: Object.entries(bucket.counts)
          .map(([key, count]) => count + "× " + key)
          .join(", "),
      }));
    if (this.lastChanged !== undefined) result.screenChanged = this.lastChanged;
    if (steps.length || milestones.length || this.summary.length)
      result.note =
        "Historical, frame-scoped receipts, not current blockers. Dispatched actions are unverified; use current Goal/step evidence and confirm outcomes before retrying.";
    return this.budget(result);
  }
  budget(value) {
    const fit = () => JSON.stringify(value).length <= this.maxChars;
    while (!fit() && value.summary?.length) value.summary.shift();
    while (!fit() && value.steps?.length > 4) value.steps.shift();
    while (!fit() && value.milestones?.length > 2) value.milestones.shift();
    while (!fit() && value.milestones?.length) value.milestones.pop();
    while (!fit() && value.steps?.length) value.steps.shift();
    while (!fit() && value.goal?.updates?.length)
      value.goal.updates = value.goal.updates.slice(1);
    while (!fit() && value.goal?.original?.length > 200)
      value.goal.original = value.goal.original.slice(0, 200) + "…";
    if (value.goal && !value.goal.updates?.length)
      value.goal = value.goal.original;
    if (value.summary?.length === 0) delete value.summary;
    if (value.steps?.length === 0) delete value.steps;
    if (value.milestones?.length === 0) delete value.milestones;
    return Object.keys(value).length ? value : undefined;
  }
  snapshot() {
    return {
      original: this.original,
      updates: this.updates.slice(),
      entries: this.entries.map(({ receipt, ...entry }) => ({ ...entry })),
      milestones: this.milestones.map((entry) => ({ ...entry })),
      summary: this.summary.map((bucket) => ({
        first: bucket.first,
        last: bucket.last,
        keys: bucket.keys,
        counts: { ...bucket.counts },
      })),
      lastFrame: this.lastFrame,
      completed: this.completed,
      lastPrint: this.lastPrint,
      lastChanged: this.lastChanged,
    };
  }
  restore(state) {
    this.clear();
    if (!state || typeof state !== "object") return;
    this.original = typeof state.original === "string" ? state.original : "";
    this.updates = Array.isArray(state.updates)
      ? state.updates.slice(-this.maxUpdates)
      : [];
    this.entries = Array.isArray(state.entries)
      ? state.entries.map((entry) => ({ ...entry }))
      : [];
    this.milestones = Array.isArray(state.milestones)
      ? state.milestones.map((entry) => ({ ...entry }))
      : [];
    this.summary = Array.isArray(state.summary)
      ? state.summary.map((bucket) => ({
          ...bucket,
          counts: { ...(bucket.counts || {}) },
        }))
      : [];
    this.lastFrame = Number.isFinite(state.lastFrame) ? state.lastFrame : 0;
    this.completed = Number.isFinite(state.completed) ? state.completed : 0;
    this.lastPrint = typeof state.lastPrint === "string" ? state.lastPrint : "";
    this.lastChanged =
      typeof state.lastChanged === "boolean" ? state.lastChanged : undefined;
    this.pending = null;
  }
}

module.exports = { WorkingMemory, describeStep, important };
