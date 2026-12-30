// Waiting for evidence keeps the task worker alive. It does not resume a
// manually paused/replaced task, and an ambient summary never verifies input.
async function waitForEvidence({
  bus,
  token,
  signal,
  source = "screen",
  after = 0,
  stepId,
  timeoutMs = 1200,
  assessmentReady,
  onObservation,
}) {
  signal = AbortSignal.any(
    [signal, bus.goalSignal(token.scope)].filter(Boolean),
  );
  signal.throwIfAborted();
  const lease = bus.waitForTaskEvidence({ source, after, stepId }, token);
  if (!lease) return "stale";
  let timer, off, offAssessment, abort;
  try {
    return await new Promise((resolve, reject) => {
      let settled = false;
      abort = () => {
        if (settled) return;
        settled = true;
        reject(signal.reason);
      };
      const finish = (value) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", abort);
        resolve(value);
      };
      signal.addEventListener("abort", abort, { once: true });
      signal.throwIfAborted();
      const observed = ({ payload }) => {
        if (
          settled ||
          payload?.source !== source ||
          !(payload.capturedAt > after) ||
          !payload.goals?.some(
            (goal) =>
              goal.id === token.goalId &&
              goal.scope === token.scope &&
              goal.revision === token.revision,
          )
        )
          return;
        if (onObservation && onObservation(payload) !== true) return;
        finish("observed");
      };
      off = bus.on("perception.observed", observed);
      if (assessmentReady) {
        offAssessment = bus.on("task.assessment", (event) => {
          if (
            !settled &&
            event.scope === token.scope &&
            event.goalId === token.goalId &&
            event.revision === token.revision &&
            assessmentReady()
          )
            finish("advice");
        });
        // Close the publish-before-subscribe race using the existing ledger.
        if (assessmentReady()) finish("advice");
      }
      if (onObservation && !settled) {
        for (const event of [...(bus.log || [])].reverse()) {
          if (event.type === "perception.observed") observed(event);
          if (settled) break;
        }
      }
      // null means a dormant event subscription, NOT another polling budget.
      // Goal/source cancellation still releases it immediately. A bounded
      // active review uses the usual numeric deadline above this stage.
      if (timeoutMs !== null && !settled)
        timer = setTimeout(
          () => finish("recapture"),
          Math.max(1, Math.min(timeoutMs, 65000)),
        );
    });
  } finally {
    clearTimeout(timer);
    off?.();
    offAssessment?.();
    if (abort) signal.removeEventListener("abort", abort);
    bus.clearTaskEvidenceWait(lease, token);
  }
}
module.exports = { waitForEvidence };
