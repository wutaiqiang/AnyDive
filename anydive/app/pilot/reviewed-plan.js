const { abortable } = require("../visual-lanes");

// A read-only outcome can make an in-flight draft obsolete. Do not wait for
// that draft to finish merely to discard it. If it is already ready, preserve
// it for the caller's normal effect gate (including fast terminal replies).
async function reviewedPlan(
  plan,
  review,
  {
    signal,
    planSignal = signal,
    decisive = (outcome) => outcome === "opened",
  } = {},
) {
  let finished = false;
  const planned = abortable(Promise.resolve(plan), planSignal).then(
    (result) => {
      finished = true;
      return { result, preempted: false };
    },
    async (error) => {
      // A failed draft cannot erase independently confirmed arrival either.
      const outcome = review ? await abortable(review, signal) : null;
      if (review && decisive(outcome)) return { preempted: true };
      throw error;
    },
  );
  if (!review) return abortable(planned, signal);
  const observed = Promise.resolve(review).then(async (outcome) => {
    // Let an already-resolved model result settle in the same microtask turn;
    // this is not a timer or grace period added to interactive latency.
    await Promise.resolve();
    return decisive(outcome) && !finished ? { preempted: true } : planned;
  });
  return abortable(Promise.race([planned, observed]), signal);
}
module.exports = { reviewedPlan };
