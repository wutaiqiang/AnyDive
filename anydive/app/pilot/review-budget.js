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
module.exports = { reviewBudget, boundedReviewBudget };
