// A deadline is a ceiling, not an added delay. Quick eyes release immediately;
// an inconclusive first sample gets one larger, bounded fresh-frame review.
const FAST_MS = 2500;
const RECOVERY_MS = 5000;
function reviewBudget(attempt = 0) {
  return attempt > 0 ? RECOVERY_MS : FAST_MS;
}
function boundedReviewBudget(value) {
  return Number.isFinite(value)
    ? Math.max(FAST_MS, Math.min(RECOVERY_MS, value))
    : FAST_MS;
}
// A desktop step is not an optional preflight. Do not kill a healthy,
// in-flight eye at the 2.5 s fast-path target and start it again from zero.
// The planner still runs concurrently; only dependent input/speech waits.
// All recaptures of ONE step share a deadline, including page transitions.
const STEP_MS = 8000;
const STEP_TOTAL_MS = 12000;
function stepReviewBudget(pending, now = performance.now()) {
  pending.reviewDeadline ??= now + STEP_TOTAL_MS;
  return Math.max(
    0,
    Math.min(STEP_MS, Math.ceil(pending.reviewDeadline - now)),
  );
}
function boundedStepReviewBudget(value) {
  return Number.isFinite(value)
    ? Math.max(1, Math.min(STEP_MS, value))
    : STEP_MS;
}
module.exports = {
  reviewBudget,
  boundedReviewBudget,
  stepReviewBudget,
  boundedStepReviewBudget,
};
