// Small hot-path projection of existing ledgers, not another task store.
// Put fresh progress before historical dialogue; slow advice never becomes
// an executable queue or an authority to change the admitted goal.
function decisionState(goal, cycle) {
  const contract = goal?.taskContract;
  if (
    !goal ||
    !contract ||
    contract.scope !== goal.scope ||
    contract.goalId !== goal.id ||
    contract.revision !== goal.revision
  )
    return undefined;
  const steps = cycle?.steps || [];
  const compact = (row) => ({
    id: row.id,
    revision: row.revision,
    status: row.status,
    frame: row.frame,
    observedFrame: row.observedFrame,
    target: row.target,
    expectation: row.expectation,
    evidence: row.evidence,
  });
  const advice = contract.assessment;
  const current =
    advice &&
    ["version", "progressVersion", "outputVersion"].every(
      (key) => advice[key] === contract[key],
    );
  return structuredClone({
    role: "fast-decision",
    scope: goal.scope,
    goalId: goal.id,
    revision: goal.revision,
    version: contract.version,
    progressVersion: contract.progressVersion,
    outputVersion: contract.outputVersion,
    verifiedProgress: steps
      .filter((row) => row.status === "verified")
      .slice(-4)
      .map(compact),
    ...(steps.length && { lastStep: compact(steps.at(-1)) }),
    backgroundPlan: {
      state: current ? "current" : advice ? "historical" : "not-ready",
      ...(advice && { frame: advice.frame }),
      ...(current && {
        remaining: advice.remaining,
        ...(advice.nextStep && { nextStep: advice.nextStep }),
      }),
    },
    policy:
      "Continue one useful step from the admitted request, current image and verified progress without waiting for background planning. Emit the action AND its local expected result in one desktop call (expect/target metadata); do not repeat a verified step. Pending results are checked independently before dependent input. A current background nextStep is advice, not input or permission. Historical advice cannot undo newer progress; reconcile it in the background instead of restarting this task. Only new admitted user input may steer/queue work; model advice cannot do so.",
  });
}
module.exports = { decisionState };
