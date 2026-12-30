// Offline admission experiment. NOT wired into Pilot or desktop execution.
// Coverage annotations are fixture inputs, not an automatic semantic judge.
const { ExecutionRecovery } = require("../app/pilot/response-loops");
const { parse } = require("../app/pilot/dsl");
const fixture = require("./fixtures/semantic-search-history.json");

function resourceIdentity(value) {
  // This prototype counts article resources, not string variants of a URL.
  // Preserve query parameters (they may identify different documents).
  // Collapsing fragments is conservative: hash-routed pages need an explicit
  // source adapter before they can prove multiple distinct articles.
  if (typeof value !== "string" || /\s/u.test(value)) return null;
  try {
    const url = new URL(value);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      !url.hostname ||
      url.username ||
      url.password
    )
      return null;
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

function admitCollection(state, proposal) {
  if (proposal?.kind !== "collect")
    return {
      decision: "outside-scope",
      reason: "preserve-action-verification",
    };
  if (
    !state ||
    !/^[a-zA-Z0-9_-]{1,40}$/u.test(state.obligationId || "") ||
    !Number.isSafeInteger(state.requirementVersion) ||
    state.requirementVersion < 1 ||
    state.requirementVersion !== proposal.requirementVersion ||
    state.obligationId !== proposal.obligationId
  )
    return { decision: "inspect", reason: "requirement-changed-or-unbound" };
  if (state.invalidated)
    return { decision: "allow", reason: state.invalidated };
  if (state.coverage === "incomplete")
    return { decision: "allow", reason: "known-unfilled-requirement" };
  if (state.coverage !== "verified")
    return { decision: "inspect", reason: "material-coverage-unknown" };
  if (
    !Number.isSafeInteger(state.requiredCount) ||
    state.requiredCount < 1 ||
    !Array.isArray(state.records) ||
    state.records.some((r) => !r || typeof r !== "object" || Array.isArray(r))
  )
    return { decision: "inspect", reason: "coverage-contract-invalid" };
  const records = state.records;
  if (records.some((r) => !r.readable))
    return {
      decision: "read-retained",
      reason: "full-material-not-in-context",
    };
  const usable = records.filter(
    (r) =>
      r.qualifiesVerified === true &&
      r.provenance === "review-and-source" &&
      r.requirementVersion === state.requirementVersion &&
      typeof r.title === "string" &&
      r.title.trim() &&
      resourceIdentity(r.url) &&
      r.stale === false,
  );
  const unique = new Set(usable.map((r) => resourceIdentity(r.url)));
  if (unique.size < state.requiredCount)
    return { decision: "allow", reason: "distinct-qualified-material-missing" };
  if (state.selectionVerified !== true)
    return { decision: "inspect", reason: "selection-condition-unverified" };
  return { decision: "reuse", reason: "requirement-already-covered" };
}

function historicalDecision(row) {
  const assessment = fixture.assessment;
  // Do not use later success, another revision, or redacted URL placeholders
  // as proof that a collection was already complete at dispatch time.
  const current =
    assessment.availableAt <= row.time &&
    assessment.goalRevision === row.goalRevision;
  return {
    recordSequence: row.recordSequence,
    decision: current ? "allow" : "inspect",
    reason: current
      ? "historical-review-still-missing-second-link"
      : "no-current-complete-material-proof",
  };
}

function completeState() {
  // Explicit counterfactual: these material receipts were NOT recovered from
  // the historical export. The real commands below are replayed against them.
  return {
    obligationId: "collect-news",
    requirementVersion: 1,
    requiredCount: 2,
    coverage: "verified",
    selectionVerified: true,
    records: ["a", "b"].map((id) => ({
      title: `中国相关新闻 ${id}`,
      url: `https://example.test/news/${id}`,
      readable: true,
      stale: false,
      qualifiesVerified: true,
      provenance: "review-and-source",
      requirementVersion: 1,
    })),
  };
}

function replayProgress(useCoverageGate) {
  const rows = [];
  const memory = {};
  const loop = new ExecutionRecovery(memory, {
    scope: "desktop",
    goalId: 1,
    revision: 1,
  });
  const proposal = {
    kind: "collect",
    obligationId: "collect-news",
    requirementVersion: 1,
  };
  for (const row of fixture.searches) {
    loop.enter("no-new-material", {
      frame: row.frame,
      evidence: "Counterfactual: both qualified materials already retained.",
    });
    while (loop.plan()) {} // Exhaust exactly the local recovery allowance.
    const decision = admitCollection(completeState(), proposal);
    let executed = false;
    if (!useCoverageGate || decision.decision !== "reuse") {
      executed = true;
      const verified = row.reviews.find((r) => r.state === "verified");
      if (!verified)
        throw Error("Fixture has no independent step verification.");
      loop.progress(`step:${row.recordSequence}`, {
        frame: verified.frame,
        evidence: "Historical step verification, NOT new material evidence.",
        steps: parse(row.commands),
      });
    }
    rows.push({
      recordSequence: row.recordSequence,
      executed,
      mode: loop.state.mode,
      nextLocalPlanAdmitted: loop.plan(),
    });
  }
  return rows;
}

function report() {
  const historical = [...fixture.searches, fixture.returnToBrowser].map(
    historicalDecision,
  );
  const baseline = replayProgress(false);
  const proposed = replayProgress(true);
  return {
    baselineCommit: "b5c8380",
    source: fixture.source,
    historical: {
      decisions: historical,
      blocked: historical.filter((r) => r.decision === "reuse").length,
      interpretation:
        "Zero confirmed redundant searches in this selected sample; missing/redacted evidence prevents a stronger claim.",
    },
    counterfactual: {
      assumption:
        "Inject two distinct readable qualified materials and verified selection coverage BEFORE replay; these are synthetic receipts.",
      baseline,
      proposed,
      baselineExecutedBatches: baseline.filter((r) => r.executed).length,
      proposedExecutedBatches: proposed.filter((r) => r.executed).length,
      baselineReadmission: baseline.filter((r) => r.nextLocalPlanAdmitted)
        .length,
      proposedReadmission: proposed.filter((r) => r.nextLocalPlanAdmitted)
        .length,
    },
    limitations: [
      "Recovery-class simulation, not a full Pilot/model/desktop replay.",
      "Action proposals are already known; skipped batches are not saved model requests.",
      "No wall-time saving or counterfactual task completion estimate.",
      "No automated semantic classifier; trusted coverage is an explicit fixture precondition.",
    ],
  };
}

if (require.main === module) console.log(JSON.stringify(report(), null, 2));
module.exports = {
  admitCollection,
  historicalDecision,
  completeState,
  replayProgress,
  report,
};
