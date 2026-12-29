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
}) {
  signal = AbortSignal.any(
    [signal, bus.goalSignal(token.scope)].filter(Boolean),
  );
  signal.throwIfAborted();
  const lease = bus.waitForTaskEvidence({ source, after, stepId }, token);
  if (!lease) return "stale";
  let timer, off, abort;
  try {
    return await new Promise((resolve, reject) => {
      abort = () => reject(signal.reason);
      const finish = (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      };
      signal.addEventListener("abort", abort, { once: true });
      signal.throwIfAborted();
      off = bus.on("perception.observed", ({ payload }) => {
        if (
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
        finish("observed");
      });
      timer = setTimeout(
        () => finish("recapture"),
        Math.max(1, Math.min(timeoutMs, 5000)),
      );
    });
  } finally {
    clearTimeout(timer);
    off?.();
    if (abort) signal.removeEventListener("abort", abort);
    bus.clearTaskEvidenceWait(lease, token);
  }
}
module.exports = { waitForEvidence };
