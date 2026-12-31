// Independent evidence has separate dimensions: an effect can be confirmed
// while its content still needs repair. Neither is the whole-task outcome.
const object = (v, keys) =>
  v &&
  typeof v === "object" &&
  !Array.isArray(v) &&
  Object.keys(v).every((key) => keys.includes(key));
const text = (v, max) => typeof v === "string" && !!v.trim() && v.length <= max;
function facets(value, { reconciling = false, contentChecks = [] } = {}) {
  const result = {};
  if (value.effect != null) {
    const e = value.effect;
    if (
      !object(e, ["kind", "target", "observation", "outcome"]) ||
      !["submission", "state-change"].includes(e.kind) ||
      !["matched", "mismatched", "uncertain"].includes(e.target) ||
      !["new-result", "current-result", "none"].includes(e.observation) ||
      (e.outcome != null &&
        !["verified", "not-achieved", "uncertain"].includes(e.outcome))
    )
      throw Error("Invalid step effect.");
    // No prose heuristic can override a mismatched recipient, an old message,
    // or lack of evidence. Current-state reconciliation never proves causation.
    const outcome = e.outcome ?? value.outcome;
    if (
      outcome === "verified" &&
      (e.target !== "matched" ||
        e.observation === "none" ||
        (e.kind === "submission" &&
          !reconciling &&
          e.observation !== "new-result"))
    )
      throw Error("Step effect is not established by this observation.");
    result.effect = { ...e };
    result.outcome = outcome; // the independently assessed effect, not future/content work
  }
  if (value.content != null) {
    const c = value.content;
    if (
      !object(c, ["outcome", "evidence"]) ||
      !["complete", "incomplete", "uncertain", "not-applicable"].includes(
        c.outcome,
      ) ||
      !text(c.evidence, 320)
    ) {
      // Bad optional content metadata cannot undo an independently confirmed
      // effect. Keep a content obligation; never promote malformed text to
      // content-complete or ask the planner to resend an observed submission.
      result.content = {
        outcome: "uncertain",
        evidence:
          "Content evidence was malformed; completeness still needs independent checking.",
      };
    } else result.content = { outcome: c.outcome, evidence: c.evidence.trim() };
  }
  if (value.remaining != null) {
    if (
      !Array.isArray(value.remaining) ||
      value.remaining.length > 4 ||
      value.remaining.some((v) => !text(v, 200))
    )
      throw Error("Invalid remaining step work.");
    result.remaining = value.remaining.map((v) => v.trim());
  }
  if (value.resolvedContent != null) {
    const rows = value.resolvedContent;
    if (
      !Array.isArray(rows) ||
      rows.length > 12 ||
      new Set(rows.map((r) => r?.stepId)).size !== rows.length ||
      rows.some(
        (r) =>
          !object(r, ["stepId", "evidence"]) ||
          !Number.isSafeInteger(r.stepId) ||
          r.stepId < 1 ||
          !text(r.evidence, 320),
      ) ||
      (rows.length && (result.outcome ?? value.outcome) !== "verified")
    )
      throw Error("Invalid content repair evidence.");
    // A planner cannot erase obligations by naming random IDs. Only defects
    // supplied to THIS reviewer can be resolved, with their own fresh evidence.
    if (rows.some((r) => !contentChecks.some((c) => c.stepId === r.stepId)))
      throw Error("Unknown content repair step.");
    result.resolvedContent = rows.map((r) => ({
      stepId: r.stepId,
      evidence: r.evidence.trim(),
    }));
  }
  if (value.readiness != null) {
    if (
      !["loading", "ready", "failed"].includes(value.readiness) ||
      (value.readiness !== "ready" &&
        (result.outcome ?? value.outcome) === "verified")
    )
      throw Error("Invalid step readiness.");
    result.readiness = value.readiness;
  }
  return result;
}
module.exports = { facets };
