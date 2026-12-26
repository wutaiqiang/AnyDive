// A read-only projection of one Harness scope, not another goal state machine.
// There is deliberately no sync/restore/start API: a delayed receipt, settings
// snapshot or model summary cannot overwrite the ledger through this view.
const bindings = new WeakMap();

class GoalView {
  constructor(harness, scope = "desktop") {
    bindings.set(this, { harness, scope });
    Object.freeze(this);
  }
  get scope() {
    return bindings.get(this).scope;
  }
  snapshot() {
    const { harness, scope } = bindings.get(this);
    const goal = harness.goalCurrent(scope);
    return {
      id: 0,
      revision: 0,
      status: "idle",
      source: "",
      objective: "",
      original: "",
      createdAt: 0,
      updatedAt: 0,
      pausedAt: 0,
      endedAt: 0,
      pendingQuestion: null,
      ...goal,
      scope,
      repairs: goal?.blockers?.filter((row) => row.kind === "repair") || [],
      uncertain:
        !!goal && harness.effects.unresolved(scope, goal.id).length > 0,
    };
  }
  context() {
    const goal = this.snapshot();
    if (!goal.objective || ["cancelled", "superseded"].includes(goal.status))
      return null;
    const repairs = goal.repairs.filter((row) => !row.resolved).slice(-2);
    if (!repairs.length && !goal.uncertain && !goal.pendingQuestion)
      return null;
    return {
      status: goal.status,
      revision: goal.revision,
      ...(goal.uncertain && { uncertain: true }),
      ...(goal.pendingQuestion && { pendingQuestion: goal.pendingQuestion }),
      ...(repairs.length && { repairs }),
    };
  }
}

// Getter-only properties preserve the planner-facing protocol without local
// mutable lifecycle fields. Returned questions/repairs are detached copies.
for (const name of [
  "id",
  "revision",
  "status",
  "source",
  "objective",
  "original",
  "createdAt",
  "updatedAt",
  "pausedAt",
  "endedAt",
  "pendingQuestion",
  "repairs",
  "uncertain",
])
  Object.defineProperty(GoalView.prototype, name, {
    get() {
      return this.snapshot()[name];
    },
  });

module.exports = { GoalView };
