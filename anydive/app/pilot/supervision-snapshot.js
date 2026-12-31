const { contractContext } = require("./response-loops");
const { decisionTime } = require("../system-clock");

// Both decision and post-action supervision read the SAME bounded stores.
// This is a projection, not a second memory/goal ledger or a new observer.
function goalContext(goal) {
  if (!goal) return goal;
  return Object.fromEntries(
    [
      "id",
      "scope",
      "revision",
      "createdAt",
      "updatedAt",
      "status",
      "original",
      "objective",
      "latestInstruction",
      "updates",
      "constraints",
      "plan",
      "notes",
      "pendingQuestion",
      "pendingPrerequisite",
      "blockers",
      "evidenceWait",
    ]
      .filter((key) => goal[key] !== undefined)
      .map((key) => [key, structuredClone(goal[key])]),
  );
}

function supervisionSnapshot({
  goal,
  token,
  shared,
  taskMaterials = shared.taskMaterials,
  description,
  environment,
  image,
  executionCycle,
  executionLoop,
  memory,
  effects,
  history,
  readingProgress,
  proceduralExperience,
  taskSchedule,
  stateAt,
}) {
  const contract = goal?.taskContract;
  if (
    !goal ||
    !contract ||
    goal.status !== "active" ||
    goal.scope !== token?.scope ||
    goal.id !== token?.goalId ||
    goal.revision !== token?.revision ||
    contract.scope !== goal.scope ||
    contract.goalId !== goal.id ||
    contract.revision !== goal.revision ||
    !Number.isSafeInteger(description?.frame) ||
    description.frame < 1 ||
    !image ||
    (taskMaterials?.version ?? 0) !== (contract.materialVersion ?? 0) ||
    (shared.goal &&
      (shared.goal.scope !== goal.scope ||
        shared.goal.id !== goal.id ||
        shared.goal.revision !== goal.revision))
  )
    return null;

  // Keep the image's capture clock distinct from the later state projection.
  // Never query resident eyes again here: their result may be for another frame.
  const stateTime = decisionTime();
  const snapshot = {
    scope: goal.scope,
    goalId: goal.id,
    revision: goal.revision,
    version: contract.version,
    progressVersion: contract.progressVersion,
    outputVersion: contract.outputVersion,
    materialVersion: contract.materialVersion || 0,
    frame: description.frame,
    source: "screen",
    stateAt: stateAt ?? stateTime.monotonicMs,
    stateWallTimeMs: stateTime.wallTimeMs,
    clockSession: stateTime.clockSession,
    clock: "process-monotonic-ms",
    ...(environment && { environment }),
    ...Object.fromEntries(
      ["app", "capturedAt", "frameTime", "captureSequence", "displayRevision"]
        .filter((key) => description[key] !== undefined)
        .map((key) => [key, description[key]]),
    ),
  };
  const contextFields = [
    "runtime",
    "outputContract",
    "inputSource",
    "speechPhonetics",
    "observationPolicy",
    "historyPolicy",
    "handbook",
    "hotkeys",
    "timeContext",
    "inputTiming",
  ];
  // The task contract has one authority. Do not carry a stale compatibility
  // copy from taskMemory beside the current goal's contract.
  const { taskContract: ignored, ...taskMemory } = memory || {};
  const interpretationChanged =
    shared.goal?.taskContract?.version !== contract.version;
  return structuredClone({
    goal: goalContext(goal),
    taskContract: contractContext(contract),
    frame: description.frame,
    image,
    taskContext: {
      snapshot,
      ...(taskMaterials && { taskMaterials }),
      ...Object.fromEntries(
        contextFields
          .filter((key) => shared[key] !== undefined)
          .map((key) => [key, shared[key]]),
      ),
      executionCycle,
      executionLoop,
      history: (history || [])
        .slice(-6)
        .map(require("./model-coordinates").receiptView),
      observations: (shared.observations || [])
        .filter((row) => row.source === "screen")
        .map((row) =>
          interpretationChanged
            ? { ...row, contextMatched: false, facts: [] }
            : row,
        ),
      visualEvidence: (shared.visualEvidence || []).filter(
        (row) => row.source === "screen",
      ),
      workingContext: shared.conversation?.workingContext,
      taskMemory,
      effects,
      proceduralExperience,
      ...(taskSchedule && {
        taskSchedule: {
          scope: goal.scope,
          activeGoalId: goal.id,
          // The bus owns admission/order. Keep only bounded descriptions,
          // never other tasks' screenshots, commands or full memory stores.
          suspended: (taskSchedule.suspended || [])
            .filter((row) => row.scope === goal.scope && row.id !== goal.id)
            .slice(-8)
            .map((row) => ({
              id: row.id,
              revision: row.revision,
              status: row.status,
              objective: String(row.objective || "").slice(0, 500),
            })),
          queued: (taskSchedule.queued || []).slice(0, 8).map((row) => ({
            id: row.id,
            afterGoalId: row.afterGoalId,
            objective: String(row.objective || "").slice(0, 500),
            createdAt: row.createdAt,
          })),
          policy:
            "Read-only admitted schedule, not instructions to start another task. Decompose ONLY the active goal; queued/suspended objectives are not its obligations or nextStep. The bus, not this assessment, owns steer/queue order and resumption. Never drop, reorder or complete these tasks from model advice.",
        },
      }),
      policy:
        "A bounded snapshot of ongoing work, not a reasoning transcript. Image capture time and stateAt differ: later progress does not refresh the image. Pending questions/unknown effects are not approval or failure. Delivered output, interrupted output and verified steps have different meanings. Use the current goal's updates and notes; never replay verified effects or output because old history/advice called them pending. Only the screen image is attached here; other runtime sources are not visual evidence in this request.",
    },
    readingProgress,
    // Decompose while the FIRST useful step runs, not only after failures.
    // This coalesced background request never gates the fast planner.
    bootstrap: true,
    urgent: executionLoop?.mode === "recovery" || !!goal.updates?.length,
  });
}

module.exports = { goalContext, supervisionSnapshot };
