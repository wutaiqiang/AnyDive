// A task result is not a step receipt. Only the independent, scoped reviewer
// supplies this shape; neither a planner's "done" nor an observer summary does.
const modes = ["read-aloud", "translation"];
const text = (value, max) =>
  typeof value === "string" && !!value.trim() && value.length <= max;
const keys = (value, allowed) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).every((key) => allowed.includes(key));

function validate(value) {
  if (
    !keys(value, [
      "outcome",
      "evidence",
      "message",
      "obligations",
      "remaining",
      "proposalDecisions",
      "readingCoverage",
      "nextStep",
      "externalBlocker",
    ]) ||
    !["complete", "continue", "blocked", "partial"].includes(value.outcome) ||
    !text(value.evidence, 600) ||
    (value.message != null && !text(value.message, 400)) ||
    !Array.isArray(value.obligations) ||
    !value.obligations.length ||
    value.obligations.length > 8 ||
    !Array.isArray(value.remaining) ||
    value.remaining.length > 6 ||
    value.remaining.some((row) => !text(row, 200)) ||
    !Array.isArray(value.proposalDecisions) ||
    value.proposalDecisions.length > 4
  )
    throw Error("Invalid task outcome.");
  const ids = new Set();
  for (const row of value.obligations) {
    if (
      !keys(row, ["id", "description", "state", "evidence", "supersededBy"]) ||
      !/^[a-zA-Z0-9_-]{1,40}$/u.test(row.id || "") ||
      ids.has(row.id) ||
      !text(row.description, 200) ||
      !["satisfied", "pending", "blocked", "superseded"].includes(row.state) ||
      !text(row.evidence, 300) ||
      (row.state === "superseded"
        ? !Number.isSafeInteger(row.supersededBy)
        : row.supersededBy != null)
    )
      throw Error("Invalid task obligation.");
    ids.add(row.id);
  }
  const pending = value.obligations.some((row) =>
    ["pending", "blocked"].includes(row.state),
  );
  if (
    (value.outcome === "complete" && (pending || value.remaining.length)) ||
    (value.outcome !== "complete" && (!pending || !value.remaining.length)) ||
    (["blocked", "partial"].includes(value.outcome) &&
      !text(value.message, 400))
  )
    throw Error("Task outcome contradicts its obligations.");
  const proposals = new Set();
  if (value.externalBlocker != null) {
    const blocker = value.externalBlocker;
    if (
      value.outcome === "complete" ||
      !keys(blocker, ["kind", "obligationIds", "evidence"]) ||
      !["authentication", "permission", "payment", "user-choice"].includes(
        blocker.kind,
      ) ||
      !text(blocker.evidence, 400) ||
      !Array.isArray(blocker.obligationIds) ||
      !blocker.obligationIds.length ||
      blocker.obligationIds.length > 8 ||
      new Set(blocker.obligationIds).size !== blocker.obligationIds.length ||
      blocker.obligationIds.some(
        (id) =>
          !value.obligations.some(
            (row) => row.id === id && row.state === "blocked",
          ),
      )
    )
      throw Error("Invalid external task blocker.");
  }
  if (value.nextStep != null) {
    const next = value.nextStep;
    if (
      value.outcome !== "continue" ||
      !keys(next, [
        "obligationId",
        "purpose",
        "target",
        "expectedResult",
        "strategy",
      ]) ||
      (next.strategy != null &&
        ![
          "pointer",
          "keyboard-find",
          "keyboard-navigation",
          "structured-ui",
          "direct-navigation",
          "focus",
          "inspect",
        ].includes(next.strategy)) ||
      !value.obligations.some(
        (row) => row.id === next.obligationId && row.state === "pending",
      ) ||
      !text(next.purpose, 240) ||
      typeof next.target !== "string" ||
      next.target.length > 240 ||
      !text(next.expectedResult, 320)
    )
      throw Error("Invalid advisory next step.");
  }
  for (const row of value.proposalDecisions) {
    if (
      !keys(row, ["replyMode", "decision", "reason"]) ||
      !modes.includes(row.replyMode) ||
      proposals.has(row.replyMode) ||
      !["adopt", "reject"].includes(row.decision) ||
      !text(row.reason, 300)
    )
      throw Error("Invalid task proposal decision.");
    proposals.add(row.replyMode);
  }
  if (value.readingCoverage != null) {
    const coverage = value.readingCoverage;
    if (
      !keys(coverage, ["complete", "outputIds", "endEvidence"]) ||
      typeof coverage.complete !== "boolean" ||
      !Array.isArray(coverage.outputIds) ||
      coverage.outputIds.length > 8 ||
      coverage.outputIds.some((id) => !Number.isSafeInteger(id) || id < 1) ||
      new Set(coverage.outputIds).size !== coverage.outputIds.length ||
      !text(coverage.endEvidence, 400) ||
      (coverage.complete && !coverage.outputIds.length)
    )
      throw Error("Invalid source reading coverage.");
  }
  return structuredClone(value);
}

// A negative model verdict is evidence for replanning, not authority to stop
// the entire Goal. Only a specific external prerequisite covering ALL remaining
// outcomes can yield to the user. An independent pending outcome stays runnable.
// This consumes the fresh, version-bound review; it does not certify success or
// clear any uncertain input receipt.
function requiresUserIntervention(review, { pendingQuestion } = {}) {
  const blocker = review?.externalBlocker;
  if (
    !["blocked", "partial"].includes(review?.outcome) ||
    !blocker ||
    (blocker.kind === "user-choice" && !pendingQuestion)
  )
    return false;
  const remaining = review.obligations.filter((row) =>
    ["pending", "blocked"].includes(row.state),
  );
  return (
    remaining.length > 0 &&
    remaining.every(
      (row) =>
        row.state === "blocked" && blocker.obligationIds.includes(row.id),
    )
  );
}

function completionBlock(contract) {
  if (!contract) return null;
  if (contract.proposals.some((row) => row.state === "proposed"))
    return "task-conflict-unresolved";
  const review = contract.review;
  const fresh =
    review &&
    review.version === contract.version &&
    review.outputVersion === contract.outputVersion &&
    review.progressVersion === contract.progressVersion &&
    (review.materialVersion ?? 0) === (contract.materialVersion ?? 0);
  if (contract.reviewRequired && (!fresh || review.outcome !== "complete"))
    return "task-outcome-unverified";
  if (contract.outputs.some((row) => row.state === "queued"))
    return "task-output-outstanding";
  if (contract.replyMode === "read-aloud") {
    if (
      !contract.outputs.some(
        (row) => row.purpose === "reading" && row.state === "delivered",
      ) ||
      contract.outputs.some((row) => row.state === "queued")
    )
      return "task-output-outstanding";
    if (contract.reviewRequired && !review.readingCoverage?.complete)
      return "task-coverage-unverified";
  }
  return null;
}
module.exports = { validate, completionBlock, requiresUserIntervention };
