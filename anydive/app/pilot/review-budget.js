// A deadline is a ceiling, not an added delay. Quick eyes release immediately;
// an inconclusive first sample gets one larger, bounded fresh-frame review.
const FAST_MS = 2500;
const RECOVERY_MS = 5000;
const { visualMs, stepTotalMs } = require("../model-timeouts");
function reviewBudget(attempt = 0) {
  return visualMs(attempt > 0 ? RECOVERY_MS : FAST_MS);
}
function boundedReviewBudget(value) {
  return Number.isFinite(value)
    ? Math.max(
        visualMs(0) ? 1 : FAST_MS,
        Math.min(visualMs(RECOVERY_MS), value),
      )
    : visualMs(FAST_MS);
}
// A desktop step is not an optional preflight. Do not kill a healthy,
// in-flight eye at the 2.5 s fast-path target and start it again from zero.
// The planner still runs concurrently; only dependent input/speech waits.
// All recaptures of ONE step share a deadline, including page transitions.
const STEP_MS = 8000;
function stepReviewBudget(pending, now = performance.now()) {
  pending.reviewDeadline ??= now + stepTotalMs();
  return Math.max(
    0,
    Math.min(visualMs(STEP_MS), Math.ceil(pending.reviewDeadline - now)),
  );
}
function boundedStepReviewBudget(value) {
  return Number.isFinite(value)
    ? Math.max(1, Math.min(visualMs(STEP_MS), value))
    : visualMs(STEP_MS);
}
module.exports = {
  reviewBudget,
  boundedReviewBudget,
  stepReviewBudget,
  boundedStepReviewBudget,
};
