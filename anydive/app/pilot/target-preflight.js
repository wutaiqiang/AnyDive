const { parse } = require("./dsl");
const { verifiedPoint } = require("./grounding");
const { abortable } = require("../visual-lanes");
const { BUDGETS } = require("../harness/budget");

// Read-only eyes run alongside the brain, never in front of it. Only evidence
// ready when planning finishes is reusable; a slow precheck adds NO wait.
class TargetPreflight {
  constructor(
    prepare,
    { image, goal, taskContext, signal },
    timeoutMs = require("../model-timeouts").visualMs(BUDGETS.groundHardMs),
  ) {
    this.parent = signal;
    this.image = image;
    this.goal = goal;
    this.contextKey = JSON.stringify(taskContext);
    this.maxAgeMs = require("../model-timeouts").visualMs(0)
      ? timeoutMs + 500
      : Math.min(5000, timeoutMs + 500);
    this.controller = new AbortController();
    this.signal = signal
      ? AbortSignal.any([signal, this.controller.signal])
      : this.controller.signal;
    this.timer = setTimeout(() => this.close(), timeoutMs);
    this.timer.unref?.();
    this.started = performance.now();
    this.response = abortable(
      Promise.resolve().then(() => {
        this.signal.throwIfAborted();
        return prepare({
          image,
          goal,
          taskContext: structuredClone(taskContext),
          signal: this.signal,
        });
      }),
      this.signal,
    )
      .then((result) => {
        this.signal.throwIfAborted();
        // Do not promote a lone prediction or an action button into an early
        // navigation proof. The normal grounding path still handles those.
        if (
          verifiedPoint(result) &&
          result.role === "navigation" &&
          typeof result.label === "string" &&
          result.label.trim() &&
          result.confidence >= 0.85 &&
          result.targetVotes >= 2 &&
          Array.isArray(result.box) &&
          result.box.length === 4 &&
          result.box.every((n) => Number.isFinite(n) && n >= 0 && n <= 1000) &&
          result.box[2] > result.box[0] &&
          result.box[3] > result.box[1] &&
          result.box[2] - result.box[0] <= 500 &&
          result.box[3] - result.box[1] <= 450 &&
          (result.box[2] - result.box[0]) * (result.box[3] - result.box[1]) <=
            150000 &&
          result.x > result.box[0] &&
          result.x < result.box[2] &&
          result.y > result.box[1] &&
          result.y < result.box[3]
        )
          this.result = structuredClone(result);
      })
      .catch(() => {})
      .finally(() => clearTimeout(this.timer));
  }
  close() {
    clearTimeout(this.timer);
    this.controller.abort();
  }
  take({ image, goal, taskContext, commands }) {
    const result = this.result;
    this.result = null; // one capture, one planning round, at most one consumer
    if (
      this.parent?.aborted ||
      performance.now() - this.started > this.maxAgeMs ||
      !result ||
      this.image !== image ||
      this.goal !== goal ||
      this.contextKey !== JSON.stringify(taskContext)
    )
      return null;
    let steps;
    try {
      steps = parse(commands);
    } catch {
      return null;
    }
    const step = steps[0];
    if (
      steps.length !== 1 ||
      step.action !== "click" ||
      step.deletion ||
      step.focusAnchor ||
      // Early eyes did not know the newly planned semantic target. Reuse only
      // an exact named match; otherwise do normal independent grounding.
      (steps.target && steps.target.trim() !== result.label.trim()) ||
      // Independent early localization cannot silently replace a different
      // planned target. A disagreement takes the normal grounding route.
      !(step.x > result.box[0] && step.x < result.box[2]) ||
      !(step.y > result.box[1] && step.y < result.box[3])
    )
      return null;
    return result;
  }
}
module.exports = { TargetPreflight };
