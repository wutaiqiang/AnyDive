// Harness bus for AnyDive's sensor → decision → action pipelines.
//
// Components publish typed events instead of calling each other directly.
// Every admitted intent gets a monotonically increasing
// revision; delayed async results carry that revision and are discarded when
// a newer intent supersedes them. Lanes label scheduling priority; they are
// not yet a global preemptive queue. Subscribers must bound/cancel their work.
const LANES = Object.freeze({
  P0: 0, // interrupt, cancel, stop
  P1: 1, // local fast paths and pre-selected commits
  P2: 2, // planning and grounding
  P3: 3, // background: memory, warm-up, captions, prefill
});
const LANE_PRIORITY = LANES;
const DEFAULT_SCOPE = "desktop";
const GOAL_STATUSES = Object.freeze([
  "idle",
  "active",
  "paused",
  "completed",
  "cancelled",
  "superseded",
]);
const { WorkRegistry } = require("./work-context");
const { EffectLedger } = require("./effect-ledger");
const { InputArbiter } = require("./input-arbiter");
const taskOutcome = require("./task-outcome");

function normalizeLane(value) {
  return Object.hasOwn(LANES, value) ? value : "P2";
}

function clean(value, limit = 2000) {
  const text = String(value ?? "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/gu, " ")
    .trim();
  return text.length <= limit ? text : text.slice(0, limit);
}

function goalSummary(goal) {
  if (!goal) return null;
  return {
    id: goal.id,
    scope: goal.scope,
    ...(goal.speakerId && { speakerId: goal.speakerId }),
    revision: goal.revision,
    status: goal.status,
    objective: goal.objective,
    latestInstruction: goal.latestInstruction || goal.objective,
    original: goal.original,
    source: goal.source,
    parent: goal.parent,
    ...(goal.resumeParent === true && { resumeParent: true }),
    updates: goal.updates.slice(-4),
    constraints: goal.constraints.slice(-8),
    notes: goal.notes.slice(-8),
    plan: goal.plan ? structuredClone(goal.plan) : null,
    ...(goal.taskContract && {
      taskContract: structuredClone(goal.taskContract),
    }),
    ...(goal.evidenceWait && { evidenceWait: { ...goal.evidenceWait } }),
    pendingQuestion: goal.pendingQuestion
      ? structuredClone(goal.pendingQuestion)
      : null,
    pendingPrerequisite: goal.pendingPrerequisite
      ? structuredClone(goal.pendingPrerequisite)
      : null,
    blockers: structuredClone(goal.blockers || []),
    outcome: goal.outcome,
    createdAt: goal.createdAt,
    updatedAt: goal.updatedAt,
    pausedAt: goal.pausedAt,
    endedAt: goal.endedAt,
  };
}

class HarnessBus {
  constructor({
    clock = () => performance.now(),
    history = 200,
    maxIntents = 32,
    maxGoals = 32,
  } = {}) {
    this.clock = clock;
    this.historySize = history;
    this.maxIntents = maxIntents;
    this.maxGoals = maxGoals;
    this.listeners = new Map();
    this.intents = new Map();
    this.scopedIntents = new Map();
    this.goals = new Map();
    this.goalOrder = [];
    this.scopes = new Map();
    this.currentGoal = null;
    this.goalSerial = 0;
    this.questionSerial = 0;
    this.queueSerial = 0;
    this.sideCheckpoints = new WeakMap();
    this.outputLifetimes = new WeakSet();
    this.evidenceWaitSerial = 0;
    this.current = null;
    this.sequence = 0;
    // Evidence frames belong to the BUS lifetime, not a replaceable Pilot.
    // Never compare a resumed Pilot's local 17 with an old Pilot's 155.
    this.frameSequence = 0;
    this.log = [];
    this.effects = new EffectLedger({
      clock,
      publish: (type, row) => {
        void this.publish(type, row, {
          lane: "P1",
          source: "effect-ledger",
          scope: row.scope,
          goalId: row.goalId,
        }).catch(() => {});
      },
    });
    this.input = new InputArbiter({
      clock,
      report: (row) => {
        void this.publish("input." + row.operation, row, {
          lane: "P1",
          source: "input-arbiter",
          scope: "desktop",
        }).catch(() => {});
      },
    });
    this.work = new WorkRegistry(this);
  }
  beginWork(options) {
    return this.work.begin(options);
  }
  invalidateSource(source, reason) {
    this.work.invalidate(source, reason);
  }
  _scope(scope = DEFAULT_SCOPE) {
    const key = String(scope || DEFAULT_SCOPE);
    if (!this.scopes.has(key))
      this.scopes.set(key, {
        currentId: null,
        stackIds: [],
        queue: [],
        scheduleRevision: 0,
      });
    return this.scopes.get(key);
  }
  _current(scope = DEFAULT_SCOPE) {
    const id = this._scope(scope).currentId;
    return id == null ? null : this.goals.get(id) || null;
  }
  _setCurrent(scope = DEFAULT_SCOPE, goal = null) {
    const key = String(scope || DEFAULT_SCOPE);
    this._scope(key).currentId = goal?.id ?? null;
    if (key === DEFAULT_SCOPE) this.currentGoal = goal || null;
  }
  intent(
    text,
    { source = "user", lane = "P0", goalId, scope = DEFAULT_SCOPE } = {},
  ) {
    const previous = this.scopedIntents.get(String(scope || DEFAULT_SCOPE));
    if (previous) previous.controller.abort("superseded");
    const scopedGoal = this._current(scope);
    const id = ++this.sequence;
    const record = {
      id,
      // Cancelling clears current, but never makes an old revision current again.
      revision: id,
      text: String(text ?? ""),
      source,
      lane: normalizeLane(lane),
      parent: previous?.id ?? null,
      goalId: goalId !== undefined ? goalId : (scopedGoal?.id ?? null),
      scope: String(scope || DEFAULT_SCOPE),
      createdAt: this.clock(),
      controller: new AbortController(),
    };
    this.intents.set(id, record);
    if (this.intents.size > this.maxIntents) {
      const oldest = this.intents.values().next().value;
      oldest.controller.abort("evicted");
      if (this.scopedIntents.get(oldest.scope) === oldest)
        this.scopedIntents.delete(oldest.scope);
      this.intents.delete(oldest.id);
    }
    this.scopedIntents.set(record.scope, record);
    this.current = record;
    return record;
  }
  _goal(id = this._current()?.id) {
    return id == null ? null : this.goals.get(id) || null;
  }
  _scopedGoal(id, scope = DEFAULT_SCOPE) {
    const key = String(scope || DEFAULT_SCOPE);
    const goal = this._goal(id ?? this._current(key)?.id);
    return goal?.scope === key ? goal : null;
  }
  _newGoal(
    objective,
    {
      source = "user",
      intent,
      parent = null,
      scope = DEFAULT_SCOPE,
      speakerId = null,
      instruction,
    } = {},
  ) {
    const text = clean(objective, 12000);
    if (!text) return null;
    const key = String(scope || DEFAULT_SCOPE);
    const id = ++this.goalSerial;
    const now = this.clock();
    const goal = {
      id,
      scope: key,
      speakerId: speakerId ? String(speakerId) : null,
      revision: 1,
      status: "active",
      objective: text,
      latestInstruction: clean(instruction, 4000) || text,
      original: text,
      source,
      parent,
      previous: parent,
      updates: [],
      constraints: [],
      notes: [],
      plan: null,
      pendingQuestion: null,
      blockers: [],
      outcome: "",
      createdAt: now,
      updatedAt: now,
      pausedAt: 0,
      endedAt: 0,
      controller: new AbortController(),
      lastIntentId: intent?.id ?? this.current?.id ?? null,
    };
    this.goals.set(id, goal);
    this.goalOrder.push(id);
    this._setCurrent(key, goal);
    // History is disposable; live scope/stack ownership is not. The bound
    // may be exceeded by referenced goals, never by evicting their work.
    for (const old of [...this.goalOrder]) {
      if (this.goalOrder.length <= this.maxGoals) break;
      const row = this.goals.get(old);
      const referenced = [...this.scopes.values()].some(
        (state) => state.currentId === old || state.stackIds.includes(old),
      );
      if (referenced || ["active", "paused"].includes(row?.status)) continue;
      row?.controller?.abort("evicted");
      this.goals.delete(old);
      this.goalOrder.splice(this.goalOrder.indexOf(old), 1);
    }
    if (intent?.scope === key) intent.goalId = id;
    return goal;
  }
  goalCurrent(scope = DEFAULT_SCOPE) {
    const goal = this._current(scope);
    return goal ? goalSummary(goal) : null;
  }
  goal(id = this._current()?.id) {
    const goal = this._goal(id);
    return goal ? goalSummary(goal) : null;
  }
  goalHistory(limit = 4, scope = DEFAULT_SCOPE) {
    const key = String(scope || DEFAULT_SCOPE);
    const current = this._current(key)?.id;
    return this.goalOrder
      .filter((id) => id !== current)
      .map((id) => this.goals.get(id))
      .filter((goal) => goal && goal.scope === key)
      .slice(-Math.max(1, limit))
      .reverse()
      .map((goal) => ({
        id: goal.id,
        status: goal.status,
        objective: clean(goal.objective, 240),
        outcome: clean(goal.outcome, 160),
        parent: goal.parent,
        updatedAt: goal.updatedAt,
        endedAt: goal.endedAt,
      }));
  }
  goalId(scope = DEFAULT_SCOPE) {
    return this._current(scope)?.id ?? null;
  }
  // A turn captures this token once. Async writers cannot complete or repair
  // whichever goal happens to be current when their result arrives.
  goalToken(scope = DEFAULT_SCOPE) {
    const goal = this._current(scope);
    return goal
      ? Object.freeze({
          scope: goal.scope,
          goalId: goal.id,
          revision: goal.revision,
        })
      : null;
  }
  retainFrame(value) {
    if (Number.isSafeInteger(value) && value >= 0)
      this.frameSequence = Math.max(this.frameSequence, value);
    return this.frameSequence;
  }
  taskMaterials(token, key = "") {
    const goal = this._guardedGoal(token || {});
    if (
      !token?.scope ||
      token.goalId !== goal?.id ||
      token.revision !== goal?.revision
    )
      return null;
    return require("./task-materials").context(goal.materials, key);
  }
  putTaskMaterial(value, source, token) {
    const goal = this._guardedGoal(token || {});
    if (
      !token?.scope ||
      goal?.status !== "active" ||
      token.goalId !== goal.id ||
      token.revision !== goal.revision
    )
      return null;
    const before = require("./task-materials").version(goal.materials);
    const row = require("./task-materials").put(
      (goal.materials ??= { rows: [] }),
      value,
      source,
    );
    // Acquisition changes available data, not effect verification or user
    // authority. Older advice cannot keep recommending collection as current.
    if (goal.taskContract)
      goal.taskContract.materialVersion = require("./task-materials").version(
        goal.materials,
      );
    this.materialArchive?.save(goal, goal.materials);
    if (before !== require("./task-materials").version(goal.materials))
      void this.publish(
        "task.material",
        { key: row.key, source: row.source, version: row.version },
        {
          ...token,
          lane: "P1",
          source: "task-material",
        },
      ).catch(() => {});
    return row;
  }
  setTaskPrerequisite(value, token) {
    const goal = this._guardedGoal(token || {});
    if (
      !token?.scope ||
      goal?.status !== "active" ||
      goal.id !== token.goalId ||
      goal.revision !== token.revision
    )
      return null;
    goal.pendingPrerequisite = value
      ? { ...value, at: this.clock(), revision: token.revision }
      : null;
    return goal.pendingPrerequisite;
  }
  _guardedGoal({ scope = DEFAULT_SCOPE, goalId, revision } = {}) {
    const goal = this._current(scope);
    return goal &&
      ["active", "paused"].includes(goal.status) &&
      (goalId == null || goal.id === goalId) &&
      (revision == null || goal.revision === revision)
      ? goal
      : null;
  }
  // Contract revision is separate from user/goal revision: correcting our
  // interpretation must not cancel source observation or grant input authority.
  // Only the current scoped producer can publish; late workers cannot repair
  // a replacement task. The bus owns this state, taskMemory is a checkpoint.
  updateTaskContract(value, token) {
    if (
      !token?.scope ||
      !Number.isSafeInteger(token.goalId) ||
      !Number.isSafeInteger(token.revision)
    )
      return null;
    const goal = this._guardedGoal(token);
    if (!goal) return null;
    const old = goal.taskContract;
    const replyMode = ["read-aloud", "translation"].includes(value?.replyMode)
      ? value.replyMode
      : undefined;
    const completion =
      !replyMode && value?.completion
        ? structuredClone(value.completion)
        : undefined;
    const sameTurn = old?.revision === token.revision;
    const proposals = (sameTurn ? old?.proposals || [] : []).map((row) => ({
      ...row,
      ...(row.replyMode === replyMode && { state: "adopted" }),
    }));
    goal.taskContract = {
      ...token,
      version: (old?.version || 0) + 1,
      ...(replyMode && { replyMode }),
      ...(completion && { completion }),
      proposals,
      progressVersion: old?.progressVersion || 0,
      materialVersion: require("./task-materials").version(goal.materials),
      ...(old?.reviewRequired && { reviewRequired: true }),
      // Keep remaining outcomes across steering; the old review is context,
      // never a fresh certificate for this interpretation/revision.
      ...(old?.review && { review: structuredClone(old.review) }),
      outputVersion: old?.outputVersion || 0,
      outputs: (old?.outputs || []).map((row) => ({
        ...row,
        ...(!sameTurn && row.state === "queued" && { state: "interrupted" }),
      })),
    };
    if (!this.outputLifetimes.has(goal.controller)) {
      this.outputLifetimes.add(goal.controller);
      const revision = token.revision;
      const retire = () => {
        if (goal.taskContract?.revision === revision)
          this._retireTaskOutputs(goal);
      };
      if (goal.controller.signal.aborted) retire();
      else
        goal.controller.signal.addEventListener("abort", retire, {
          once: true,
        });
    }
    void this.publish("task.contract", structuredClone(goal.taskContract), {
      ...token,
      lane: "P1",
      source: "task-contract",
    }).catch(() => {});
    return structuredClone(goal.taskContract);
  }
  recordTaskAssessment(value, snapshot, token) {
    const goal = this._guardedGoal(token || {});
    const contract = goal?.taskContract;
    if (
      !token?.scope ||
      !Number.isSafeInteger(token.goalId) ||
      !Number.isSafeInteger(token.revision) ||
      goal?.status !== "active" ||
      contract?.revision !== token.revision ||
      snapshot?.scope !== token.scope ||
      snapshot?.goalId !== token.goalId ||
      snapshot?.revision !== token.revision ||
      snapshot?.version !== contract.version ||
      !Number.isSafeInteger(snapshot.frame) ||
      snapshot.frame < 1 ||
      !Number.isSafeInteger(snapshot.progressVersion) ||
      !Number.isSafeInteger(snapshot.outputVersion) ||
      snapshot.progressVersion < 0 ||
      snapshot.outputVersion < 0 ||
      snapshot.progressVersion > contract.progressVersion ||
      snapshot.outputVersion > contract.outputVersion ||
      (snapshot.materialVersion || 0) !== (contract.materialVersion || 0)
    )
      return null;
    const previous = contract.assessment;
    if (
      previous?.version === snapshot.version &&
      ["frame", "progressVersion", "outputVersion"].some(
        (key) => snapshot[key] < previous[key],
      )
    )
      return null;
    const assessment = taskOutcome.validate(value);
    if (
      assessment.obligations.some(
        (row) =>
          row.state === "superseded" &&
          !goal.updates.some((update) => update.revision === row.supersededBy),
      )
    )
      return null;
    // Advisory only: does not revise permissions, settle effects, mark the
    // task complete, require a blocking review, or cancel a prepared action.
    // Progress may have advanced while this slower reader was working. Keep
    // its provenance instead of pretending it describes the latest frame.
    contract.assessment = {
      ...assessment,
      ...(typeof snapshot.surface === "string" &&
        /^[a-f0-9]{16}$/u.test(snapshot.surface) && {
          surface: snapshot.surface,
        }),
      frame: snapshot.frame,
      version: snapshot.version,
      progressVersion: snapshot.progressVersion,
      outputVersion: snapshot.outputVersion,
      materialVersion: snapshot.materialVersion || 0,
      referenceOnly: true,
      policy:
        "Background whole-task advice at the recorded frame, not present visual proof or new authority. Apply only where consistent with the latest admitted instruction and newer verified progress. Do not replay effects or announce completion from this assessment.",
    };
    void this.publish("task.assessment", structuredClone(contract.assessment), {
      ...token,
      lane: "P2",
      source: "task-supervisor",
    }).catch(() => {});
    return structuredClone(contract.assessment);
  }
  requireTaskReview(token) {
    const goal = this._guardedGoal(token || {});
    if (
      !token?.scope ||
      !Number.isSafeInteger(token.goalId) ||
      !Number.isSafeInteger(token.revision) ||
      goal?.status !== "active" ||
      goal.taskContract?.revision !== token.revision
    )
      return null;
    goal.taskContract.reviewRequired = true;
    return structuredClone(goal.taskContract);
  }
  recordTaskReview(value, snapshot, token) {
    const goal = this._guardedGoal(token || {});
    const contract = goal?.taskContract;
    if (
      !token?.scope ||
      !Number.isSafeInteger(token.goalId) ||
      !Number.isSafeInteger(token.revision) ||
      goal?.status !== "active" ||
      contract?.revision !== token.revision ||
      !contract.reviewRequired ||
      !snapshot ||
      !Number.isSafeInteger(snapshot.frame) ||
      snapshot.frame < 1 ||
      ["version", "outputVersion", "progressVersion"].some(
        (key) => snapshot[key] !== contract[key],
      ) ||
      (snapshot.materialVersion ?? 0) !== (contract.materialVersion ?? 0)
    )
      return null;
    const review = taskOutcome.validate(value);
    const pending = contract.proposals.filter(
      (row) => row.state === "proposed",
    );
    if (
      pending.length !== review.proposalDecisions.length ||
      pending.some(
        (row) =>
          !review.proposalDecisions.some(
            (decision) => decision.replyMode === row.replyMode,
          ),
      )
    )
      throw Error("Task review must resolve every current proposal.");
    for (const row of review.obligations) {
      if (
        row.state === "superseded" &&
        !goal.updates.some((update) => update.revision === row.supersededBy)
      )
        throw Error("Only an admitted goal update can supersede an outcome.");
    }
    if (
      contract.review?.obligations.some(
        (row) => !review.obligations.some((next) => next.id === row.id),
      )
    )
      throw Error("Task review dropped a retained outcome.");
    const adopted = review.proposalDecisions.filter(
      (row) => row.decision === "adopt",
    );
    if (adopted.length > 1) throw Error("Conflicting output interpretations.");
    const replyMode = adopted[0]?.replyMode || contract.replyMode;
    if (
      review.readingCoverage?.outputIds.some(
        (id) =>
          !contract.outputs.some(
            (row) =>
              row.id === id &&
              row.purpose === "reading" &&
              row.state === "delivered",
          ),
      )
    )
      throw Error("Reading coverage cites an undelivered output.");
    if (
      review.outcome === "complete" &&
      replyMode === "read-aloud" &&
      (!review.readingCoverage?.complete ||
        contract.outputs.some((row) => row.state === "queued"))
    )
      throw Error("Task completion requires delivered source coverage.");
    // Validate the entire result before resolving anything. A malformed/late
    // review cannot partially adopt a proposal or discard an obligation.
    for (const decision of review.proposalDecisions) {
      Object.assign(
        pending.find((row) => row.replyMode === decision.replyMode),
        {
          state: decision.decision === "adopt" ? "adopted" : "rejected",
          reason: decision.reason,
        },
      );
    }
    if (adopted.length) {
      contract.replyMode = replyMode;
      delete contract.completion;
    }
    contract.version++;
    contract.review = {
      ...review,
      version: contract.version,
      outputVersion: contract.outputVersion,
      progressVersion: contract.progressVersion,
      materialVersion: contract.materialVersion || 0,
      frame: snapshot.frame,
    };
    void this.publish("task.review", structuredClone(contract.review), {
      ...token,
      lane: "P1",
      source: "task-review",
    }).catch(() => {});
    return structuredClone(contract);
  }
  waitForTaskEvidence({ source, after, stepId }, token) {
    const goal = this._guardedGoal(token || {});
    if (
      !token?.scope ||
      !Number.isSafeInteger(token.goalId) ||
      !Number.isSafeInteger(token.revision) ||
      goal?.status !== "active" ||
      goal.taskContract?.revision !== token.revision ||
      !["screen", "camera"].includes(source) ||
      !Number.isFinite(after)
    )
      return null;
    const lease = { id: ++this.evidenceWaitSerial, source, after, stepId };
    goal.evidenceWait = lease;
    void this.publish(
      "task.evidence-wait",
      { ...lease, state: "waiting" },
      {
        ...token,
        lane: "P1",
        source: "task-evidence",
      },
    ).catch(() => {});
    return { ...lease };
  }
  clearTaskEvidenceWait(lease, token) {
    const goal = this._guardedGoal(token || {});
    if (!lease || goal?.evidenceWait?.id !== lease.id) return false;
    delete goal.evidenceWait;
    void this.publish(
      "task.evidence-wait",
      { ...lease, state: "released" },
      {
        ...token,
        lane: "P1",
        source: "task-evidence",
      },
    ).catch(() => {});
    return true;
  }
  proposeTaskRepair(
    { replyMode, frame, evidence, contractVersion } = {},
    token,
  ) {
    if (
      !token?.scope ||
      !Number.isSafeInteger(token.goalId) ||
      !Number.isSafeInteger(token.revision) ||
      !["read-aloud", "translation"].includes(replyMode) ||
      !Number.isSafeInteger(frame) ||
      frame < 1 ||
      typeof evidence !== "string" ||
      !evidence.trim()
    )
      return null;
    const goal = this._guardedGoal(token);
    if (!goal) return null;
    const contract = goal.taskContract;
    if (
      !contract ||
      contract.revision !== token.revision ||
      contract.version !== contractVersion ||
      contract.replyMode === replyMode ||
      contract.proposals.some((row) => row.replyMode === replyMode)
    )
      return null;
    const proposal = {
      replyMode,
      frame,
      evidence: clean(evidence, 240),
      state: "proposed",
      policy:
        "Read-only interpretation proposal, not a new user instruction or proof of delivery. Reconcile with the latest admitted request; do not execute or speak solely because the observer suggested it.",
    };
    contract.proposals.push(proposal);
    contract.proposals = contract.proposals.slice(-4);
    contract.version++;
    void this.publish(
      "task.reconcile",
      { ...proposal, version: contract.version },
      {
        ...token,
        lane: "P1",
        source: "task-evidence",
      },
    ).catch(() => {});
    return structuredClone(proposal);
  }
  recordTaskOutput(row, token) {
    if (
      !token?.scope ||
      !Number.isSafeInteger(token.goalId) ||
      !Number.isSafeInteger(token.revision)
    )
      return false;
    const goal = this._guardedGoal(token);
    if (
      !goal?.taskContract ||
      goal.status !== "active" ||
      goal.taskContract.revision !== token.revision ||
      !Number.isSafeInteger(row?.id) ||
      !["queued", "delivered", "interrupted"].includes(row.state)
    )
      return false;
    const receipt = {
      id: row.id,
      purpose: clean(row.purpose, 40),
      state: row.state,
      source: structuredClone(row.source),
      channel: row.channel,
    };
    const rows = goal.taskContract.outputs;
    const index = rows.findIndex((value) => value.id === row.id);
    // Delivery is monotonic within this producer; duplicate/late queued events
    // cannot undo a completed receipt. Never turn an output into goal success.
    if (index >= 0 && rows[index].state !== "queued") return false;
    if (index >= 0) rows[index] = receipt;
    else rows.push(receipt);
    goal.taskContract.outputs = rows.slice(-8);
    goal.taskContract.outputVersion++;
    this._publishTaskOutput(goal, receipt);
    return true;
  }
  _retireTaskOutputs(goal) {
    delete goal.evidenceWait;
    // Lifecycle retirement belongs to the bus, not a late playback worker.
    // Keep delivered history; queued text may only have been partially heard.
    for (const row of goal.taskContract?.outputs || []) {
      if (row.state !== "queued") continue;
      row.state = "interrupted";
      goal.taskContract.outputVersion++;
      this._publishTaskOutput(goal, row);
    }
  }
  _publishTaskOutput(goal, receipt) {
    const { scope, goalId, revision } = goal.taskContract;
    void this.publish(
      "task.output",
      structuredClone({
        ...receipt,
        version: goal.taskContract.version,
        outputVersion: goal.taskContract.outputVersion,
      }),
      {
        scope,
        goalId,
        revision,
        lane: "P1",
        source: "output-lane",
      },
    ).catch(() => {});
  }
  // Opaque, process-local bookmark for recognizing an assistant-settings
  // side operation *after* the model selects its tool. No model/summary can
  // construct it, and it never restores screenshots or executable queues.
  checkpointGoal(scope = DEFAULT_SCOPE) {
    const checkpoint = Object.freeze({});
    const current = this._current(scope);
    // goalCurrent() is a bounded model projection, not a lossless checkpoint.
    // Restoring it would silently erase older constraints/notes/updates.
    const { controller, ...state } = current || {};
    this.sideCheckpoints.set(checkpoint, {
      scope,
      goal: current ? structuredClone(state) : null,
      intent: this.scopedIntents.get(scope) || null,
      stack: [...this._scope(scope).stackIds],
      queue: structuredClone(this._scope(scope).queue),
      scheduleRevision: this._scope(scope).scheduleRevision,
      parked: this._scope(scope).stackIds.map((id) => {
        const row = this.goals.get(id);
        return { id, revision: row?.revision, status: row?.status };
      }),
      effects: this.effects.serial,
    });
    return checkpoint;
  }
  finishGoalAside(outcome, { checkpoint, token } = {}) {
    const saved = this.sideCheckpoints.get(checkpoint);
    this.sideCheckpoints.delete(checkpoint);
    if (!saved || !token || token.scope !== saved.scope) return null;
    const goal = this._guardedGoal(token);
    const intent = this.scopedIntents.get(saved.scope) || null;
    const schedule = this._scope(saved.scope);
    const replaced =
      ["active", "paused"].includes(saved.goal?.status) &&
      goal?.id !== saved.goal.id;
    // Only the immediate replacement made by this same settings turn can
    // restore its discarded schedule. An enqueue/pop/cancel in between wins.
    const scheduleUnchanged = replaced
      ? schedule.scheduleRevision === saved.scheduleRevision + 1 &&
        !schedule.stackIds.length &&
        !schedule.queue.length &&
        saved.parked.every((row) => {
          const current = this.goals.get(row.id);
          return (
            row.status === "paused" &&
            current?.status === "superseded" &&
            current.revision === row.revision
          );
        })
      : schedule.scheduleRevision === saved.scheduleRevision ||
        (!["active", "paused"].includes(saved.goal?.status) &&
          goal?.parent === saved.goal?.id &&
          schedule.scheduleRevision === saved.scheduleRevision + 1 &&
          !schedule.stackIds.length &&
          !schedule.queue.length);
    if (
      !goal ||
      !["active", "paused"].includes(goal.status) ||
      intent !== saved.intent ||
      intent?.controller.signal.aborted ||
      this.effects.serial !== saved.effects ||
      !scheduleUnchanged
    )
      return null;
    const prior = saved.goal;
    if (!prior || !["active", "paused"].includes(prior.status))
      return this.completeGoal(outcome, token);
    const parent = this.goals.get(prior.id);
    if (!parent || parent.scope !== saved.scope) return null;
    if (goal.id === prior.id) {
      // Only this turn's one refinement/pause is reversible. Further changes
      // mean another writer took over; never roll those changes back.
      if (goal.revision < prior.revision || goal.revision > prior.revision + 1)
        return null;
    } else {
      if (
        goal.parent !== prior.id ||
        parent.status !== "superseded" ||
        parent.revision !== prior.revision ||
        !this.completeGoal(outcome, token)
      )
        return null;
    }
    if (replaced) {
      schedule.stackIds = [...saved.stack];
      schedule.queue = structuredClone(saved.queue);
      schedule.scheduleRevision++;
      for (const row of saved.parked) {
        const parked = this.goals.get(row.id);
        parked.status = "paused";
        parked.pendingPrerequisite = null;
        parked.revision++;
        parked.endedAt = 0;
        parked.updatedAt = this.clock();
        // Its old controller stays aborted; fresh resume creates new work.
      }
    }
    const revision = Math.max(parent.revision, prior.revision) + 1;
    parent.controller.abort("aside-settled");
    Object.assign(parent, structuredClone(prior), {
      revision,
      status: "paused",
      pausedAt: this.clock(),
      updatedAt: this.clock(),
      endedAt: 0,
      outcome: "",
      controller: new AbortController(),
    });
    // Resuming requires a new explicit instruction and a fresh visual plan.
    this._retireTaskOutputs(parent);
    parent.controller.abort("paused");
    this._setCurrent(saved.scope, parent);
    if (intent) intent.goalId = parent.id;
    void this.publish(
      "goal.aside-settled",
      {
        goalId: parent.id,
        scope: parent.scope,
        revision: parent.revision,
        status: parent.status,
      },
      {
        lane: "P1",
        source: "goal-ledger",
        scope: parent.scope,
        goalId: parent.id,
      },
    ).catch(() => {});
    return goalSummary(parent);
  }
  blockGoal(key, detail = {}, token = {}) {
    const goal = this._guardedGoal(token);
    if (!goal || !["active", "paused"].includes(goal.status)) return null;
    this.retainFrame(detail.frame);
    const id = clean(key, 80);
    if (!id) return null;
    const previous = goal.blockers.find((row) => row.key === id);
    const row = {
      key: id,
      kind: clean(detail.kind || id, 40),
      reason: clean(detail.reason, 500),
      expected: clean(detail.expected, 120),
      actual: clean(detail.actual, 120),
      frame: Number.isInteger(detail.frame) ? detail.frame : null,
      resolved: false,
      at: this.clock(),
    };
    if (previous) {
      Object.assign(previous, row);
      delete previous.evidence;
      delete previous.resolvedAt;
    } else goal.blockers.push(row);
    goal.updatedAt = row.at;
    // Keep unresolved obligations. Only old resolved entries are disposable.
    goal.blockers = goal.blockers
      .filter((item) => !item.resolved)
      .concat(goal.blockers.filter((item) => item.resolved).slice(-4));
    void this.publish(
      "goal.blocked",
      { goalId: goal.id, scope: goal.scope, blocker: { ...row } },
      { lane: "P1", source: "goal-ledger", goalId: goal.id, scope: goal.scope },
    )?.catch?.(() => {});
    return goalSummary(goal);
  }
  resolveGoalBlock(key, evidence, token = {}) {
    const goal = this._guardedGoal(token);
    const row = goal?.blockers.find(
      (item) => item.key === key && !item.resolved,
    );
    if (
      !row ||
      !["observation", "receipt"].includes(evidence?.type) ||
      !Number.isInteger(evidence?.frame) ||
      evidence.frame < 0 ||
      (Number.isInteger(row.frame) && evidence.frame < row.frame) ||
      !clean(evidence?.detail, 240)
    )
      return null;
    row.resolved = true;
    row.evidence = {
      type: evidence.type,
      frame: evidence.frame,
      detail: clean(evidence.detail, 240),
    };
    row.resolvedAt = this.clock();
    goal.updatedAt = row.resolvedAt;
    void this.publish(
      "goal.unblocked",
      {
        goalId: goal.id,
        scope: goal.scope,
        key,
        evidence: { ...row.evidence },
      },
      { lane: "P1", source: "goal-ledger", goalId: goal.id, scope: goal.scope },
    )?.catch?.(() => {});
    return goalSummary(goal);
  }
  goalSignal(scope = DEFAULT_SCOPE) {
    return this._current(scope)?.controller.signal ?? null;
  }
  goalSnapshot(scope = DEFAULT_SCOPE) {
    const state = this._scope(scope);
    return {
      current: this.goalCurrent(scope),
      stack: state.stackIds
        .map((id) => this.goals.get(id))
        .filter(Boolean)
        .map(goalSummary),
      history: this.goalHistory(8, scope),
    };
  }
  beginGoal(
    objective,
    {
      source = "user",
      intent = this.current,
      parent = null,
      scope = DEFAULT_SCOPE,
      speakerId = null,
      instruction,
    } = {},
  ) {
    if (["active", "paused"].includes(this._current(scope)?.status))
      return this.replaceGoal(objective, {
        source,
        intent,
        scope,
        speakerId,
        instruction,
      });
    const goal = this._newGoal(objective, {
      source,
      intent,
      parent,
      scope,
      speakerId,
      instruction,
    });
    if (!goal) return null;
    void this.publish(
      "goal.started",
      {
        goalId: goal.id,
        scope: goal.scope,
        ...(goal.speakerId && { speakerId: goal.speakerId }),
        objective: goal.objective,
        status: goal.status,
        revision: goal.revision,
      },
      {
        lane: "P1",
        source: "goal-ledger",
        intent,
        goalId: goal.id,
        scope: goal.scope,
      },
    )?.catch?.(() => {});
    return goalSummary(goal);
  }
  replaceGoal(
    objective,
    {
      source = "user",
      intent = this.current,
      scope = DEFAULT_SCOPE,
      speakerId = null,
      instruction,
    } = {},
  ) {
    if (!clean(objective, 12000)) return null;
    // An independent replacement abandons the old schedule, not other scopes.
    const schedule = this._scope(scope);
    schedule.scheduleRevision++;
    schedule.queue = [];
    for (const id of schedule.stackIds) {
      const parked = this.goals.get(id);
      if (parked?.status !== "paused") continue;
      parked.status = "superseded";
      parked.updatedAt = parked.endedAt = this.clock();
      parked.controller.abort("superseded");
    }
    schedule.stackIds = [];
    const previous = this._current(scope);
    if (previous && ["active", "paused"].includes(previous.status)) {
      previous.status = "superseded";
      previous.endedAt = this.clock();
      previous.outcome = "replaced";
      previous.updatedAt = previous.endedAt;
      previous.controller.abort("superseded");
    }
    const goal = this._newGoal(objective, {
      source,
      intent,
      parent: previous?.id ?? null,
      scope,
      speakerId,
      instruction,
    });
    if (!goal) return null;
    if (previous) {
      void this.publish(
        "goal.replaced",
        {
          previousId: previous.id,
          goalId: goal.id,
          scope: goal.scope,
          objective: goal.objective,
          previousObjective: previous.objective,
        },
        {
          lane: "P1",
          source: "goal-ledger",
          intent,
          goalId: goal.id,
          scope: goal.scope,
        },
      )?.catch?.(() => {});
    }
    void this.publish(
      "goal.started",
      {
        goalId: goal.id,
        scope: goal.scope,
        ...(goal.speakerId && { speakerId: goal.speakerId }),
        objective: goal.objective,
        status: goal.status,
        revision: goal.revision,
        ...(previous && { previousId: previous.id }),
      },
      {
        lane: "P1",
        source: "goal-ledger",
        intent,
        goalId: goal.id,
        scope: goal.scope,
      },
    )?.catch?.(() => {});
    return goalSummary(goal);
  }
  updateGoal(
    text,
    {
      objective,
      source = "user",
      intent = this.current,
      scope = DEFAULT_SCOPE,
      speakerId = null,
      goalId,
      revision,
    } = {},
  ) {
    const goal = this._current(scope);
    if (!goal && (goalId != null || revision != null)) return null;
    if (!goal)
      return this.beginGoal(objective || text, {
        source,
        intent,
        scope,
        speakerId,
        instruction: text,
      });
    if (!this._guardedGoal({ scope, goalId, revision })) return null;
    const update = clean(text, 2000);
    if (update && goal.updates.at(-1)?.text !== update)
      goal.updates.push({ revision: goal.revision + 1, text: update });
    if (goal.updates.length > 64)
      goal.updates.splice(0, goal.updates.length - 64);
    goal.revision += 1;
    goal.objective = clean(objective || goal.objective, 12000);
    if (update) goal.latestInstruction = update;
    goal.status = "active";
    goal.pausedAt = 0;
    goal.pendingQuestion = null;
    goal.pendingPrerequisite = null;
    goal.updatedAt = this.clock();
    goal.lastIntentId = intent?.id ?? this.current?.id ?? null;
    goal.controller.abort("updated");
    goal.controller = new AbortController();
    if (intent?.scope === goal.scope) intent.goalId = goal.id;
    void this.publish(
      "goal.updated",
      {
        goalId: goal.id,
        scope: goal.scope,
        objective: goal.objective,
        update,
        status: goal.status,
        revision: goal.revision,
      },
      {
        lane: "P1",
        source: "goal-ledger",
        intent,
        goalId: goal.id,
        scope: goal.scope,
      },
    )?.catch?.(() => {});
    return goalSummary(goal);
  }
  pauseGoal(
    reason = "paused",
    {
      source = "user",
      intent = this.current,
      scope = DEFAULT_SCOPE,
      goalId,
      revision,
    } = {},
  ) {
    const goal = this._guardedGoal({ scope, goalId, revision });
    if (!goal) return null;
    if (goal.status === "paused") return goalSummary(goal);
    goal.pausedAt = this.clock();
    goal.revision += 1;
    goal.status = "paused";
    goal.pendingPrerequisite = null;
    goal.updatedAt = this.clock();
    goal.controller.abort(reason);
    void this.publish(
      "goal.paused",
      {
        goalId: goal.id,
        scope: goal.scope,
        objective: goal.objective,
        status: goal.status,
        revision: goal.revision,
        reason,
      },
      {
        lane: "P0",
        source: "goal-ledger",
        intent,
        goalId: goal.id,
        scope: goal.scope,
      },
    )?.catch?.(() => {});
    return goalSummary(goal);
  }
  resumeGoal({
    instruction,
    source = "user",
    intent = this.current,
    scope = DEFAULT_SCOPE,
    speakerId = null,
    goalId,
    revision,
  } = {}) {
    const goal = this._guardedGoal({ scope, goalId, revision });
    if (!goal) return null;
    goal.status = "active";
    goal.pendingPrerequisite = null;
    goal.pausedAt = 0;
    goal.revision += 1;
    goal.updatedAt = this.clock();
    goal.lastIntentId = intent?.id ?? this.current?.id ?? null;
    // A continuation keeps progress, not an obsolete instruction. This is
    // durable task state; transient ASR context may expire independently.
    const update = clean(instruction, 4000);
    if (update) {
      // "Continue" can carry a new instruction, not just resume a clock.
      // All admitted changes must be available to outcome reconciliation;
      // otherwise it cannot retire an obsolete duty using a real revision.
      if (goal.updates.at(-1)?.text !== update)
        goal.updates.push({ revision: goal.revision, text: update });
      if (goal.updates.length > 64)
        goal.updates.splice(0, goal.updates.length - 64);
      goal.latestInstruction = update;
    }
    goal.controller.abort("resumed");
    goal.controller = new AbortController();
    if (intent?.scope === goal.scope) intent.goalId = goal.id;
    void this.publish(
      "goal.resumed",
      {
        goalId: goal.id,
        scope: goal.scope,
        objective: goal.objective,
        status: goal.status,
        revision: goal.revision,
      },
      {
        lane: "P1",
        source: "goal-ledger",
        intent,
        goalId: goal.id,
        scope: goal.scope,
      },
    )?.catch?.(() => {});
    return goalSummary(goal);
  }
  recordGoalAnswer(answer, token) {
    const goal = this._guardedGoal(token || {});
    if (
      !token?.scope ||
      !Number.isSafeInteger(token.goalId) ||
      !Number.isSafeInteger(token.revision) ||
      goal?.status !== "active" ||
      typeof answer?.question !== "string" ||
      typeof answer?.userAnswer !== "string" ||
      !answer.userAnswer.trim()
    )
      return null;
    // The caller has already admitted this answer for its scoped question.
    // Keep the question with short answers ("the former", "yes"). Answers
    // can also correct the task; they are not necessarily one of the options.
    const text = clean(
      JSON.stringify({
        question: answer.question.slice(0, 1200),
        userAnswer: answer.userAnswer.slice(0, 2000),
      }),
      4000,
    );
    if (goal.updates.at(-1)?.text === text) return goalSummary(goal);
    goal.updates.push({ revision: goal.revision, text, kind: "answer" });
    if (goal.updates.length > 64)
      goal.updates.splice(0, goal.updates.length - 64);
    goal.latestInstruction = text;
    goal.updatedAt = this.clock();
    // Do not cancel the worker that is awaiting this answer. Invalidate its
    // interpretation proof instead, before it prepares its next checkpoint.
    if (goal.taskContract) goal.taskContract.version++;
    return goalSummary(goal);
  }
  completeGoal(
    outcome = "",
    {
      source = "system",
      intent = this.current,
      scope = DEFAULT_SCOPE,
      goalId,
      revision,
    } = {},
  ) {
    const goal = this._guardedGoal({ scope, goalId, revision });
    if (!goal || ["cancelled", "superseded", "completed"].includes(goal.status))
      return null;
    const uncertainEffects = this.effects.unresolved(scope, goal.id);
    const taskBlock = taskOutcome.completionBlock(goal.taskContract);
    if (
      taskBlock ||
      goal.evidenceWait ||
      goal.pendingQuestion ||
      goal.pendingPrerequisite ||
      goal.blockers.some((row) => !row.resolved) ||
      uncertainEffects.length
    ) {
      void this.publish(
        "goal.completion-blocked",
        {
          goalId: goal.id,
          scope,
          pendingQuestion: !!goal.pendingQuestion,
          taskBlock,
          waitingEvidence: !!goal.evidenceWait,
          uncertainEffects,
          blockers: goal.blockers
            .filter((row) => !row.resolved)
            .map((row) => row.key),
        },
        { lane: "P1", source: "goal-ledger", goalId: goal.id, scope },
      )?.catch?.(() => {});
      return null;
    }
    goal.status = "completed";
    goal.pausedAt = 0;
    goal.endedAt = this.clock();
    goal.updatedAt = goal.endedAt;
    goal.outcome = clean(outcome, 500);
    goal.controller.abort("completed");
    void this.publish(
      "goal.completed",
      {
        goalId: goal.id,
        scope: goal.scope,
        objective: goal.objective,
        status: goal.status,
        outcome: goal.outcome,
        revision: goal.revision,
      },
      { lane: "P1", source, intent, goalId: goal.id, scope: goal.scope },
    )?.catch?.(() => {});
    return goalSummary(goal);
  }
  cancelGoal(
    reason = "cancelled",
    {
      source = "user",
      intent = this.current,
      scope = DEFAULT_SCOPE,
      goalId,
      revision,
    } = {},
  ) {
    const goal = this._guardedGoal({ scope, goalId, revision });
    if (!goal) return null;
    const schedule = this._scope(scope);
    schedule.scheduleRevision++;
    schedule.queue = schedule.queue.filter(
      (row) => row.afterGoalId !== (goal.queueRootId || goal.id),
    );
    goal.status = "cancelled";
    goal.pendingPrerequisite = null;
    goal.pausedAt = 0;
    goal.endedAt = this.clock();
    goal.updatedAt = goal.endedAt;
    goal.outcome = clean(reason, 500);
    goal.controller.abort(reason);
    void this.publish(
      "goal.cancelled",
      {
        goalId: goal.id,
        scope: goal.scope,
        objective: goal.objective,
        status: goal.status,
        reason,
        revision: goal.revision,
      },
      { lane: "P0", source, intent, goalId: goal.id, scope: goal.scope },
    )?.catch?.(() => {});
    return goalSummary(goal);
  }
  stackGoal(
    objective,
    {
      source = "user",
      intent = this.current,
      scope = DEFAULT_SCOPE,
      speakerId = null,
      resumeParent = false,
    } = {},
  ) {
    if (!clean(objective, 12000)) return null;
    const previous = this._current(scope);
    const state = this._scope(scope);
    if (state.stackIds.length >= 8) throw Error("Task stack is full.");
    state.scheduleRevision++;
    const park = previous && ["active", "paused"].includes(previous.status);
    if (park) {
      previous.status = "paused";
      previous.pendingPrerequisite = null;
      previous.revision += 1;
      if (!previous.pausedAt) previous.pausedAt = this.clock();
      previous.updatedAt = this.clock();
      previous.controller.abort("stacked");
      state.stackIds.push(previous.id);
    }
    const goal = this._newGoal(objective, {
      source,
      intent,
      parent: previous?.id ?? null,
      scope,
      speakerId,
    });
    if (!goal) return null;
    goal.resumeParent = !!park && resumeParent === true;
    void this.publish(
      "goal.stacked",
      {
        previousId: previous?.id ?? null,
        goalId: goal.id,
        scope: goal.scope,
        objective: goal.objective,
        status: goal.status,
        revision: goal.revision,
      },
      {
        lane: "P1",
        source: "goal-ledger",
        intent,
        goalId: goal.id,
        scope: goal.scope,
      },
    )?.catch?.(() => {});
    return goalSummary(goal);
  }
  popGoal({ intent = this.current, scope = DEFAULT_SCOPE } = {}) {
    const state = this._scope(scope);
    let goal;
    if (state.stackIds.length) state.scheduleRevision++;
    while (state.stackIds.length) {
      const candidate = this.goals.get(state.stackIds.pop());
      if (candidate?.status === "paused") {
        goal = candidate;
        break;
      }
    }
    if (!goal) return null; // Never resurrect a cancelled/superseded lifetime.
    this._setCurrent(scope, goal);
    goal.status = "paused";
    goal.pendingPrerequisite = null;
    goal.revision += 1;
    if (!goal.pausedAt) goal.pausedAt = this.clock();
    goal.updatedAt = this.clock();
    goal.controller = new AbortController();
    goal.controller.abort("restored-paused");
    if (intent?.scope === goal.scope) intent.goalId = goal.id;
    void this.publish(
      "goal.restored",
      {
        goalId: goal.id,
        scope: goal.scope,
        objective: goal.objective,
        status: goal.status,
        revision: goal.revision,
      },
      {
        lane: "P1",
        source: "goal-ledger",
        intent,
        goalId: goal.id,
        scope: goal.scope,
      },
    )?.catch?.(() => {});
    return goalSummary(goal);
  }
  goalStack(scope = DEFAULT_SCOPE) {
    return this._scope(scope)
      .stackIds.map((id) => this.goals.get(id))
      .filter(Boolean)
      .map(goalSummary);
  }
  queueGoal(objective, token = {}) {
    const goal = this._guardedGoal(token);
    const text = clean(objective, 500);
    if (!goal || !text) return null;
    const state = this._scope(goal.scope);
    if (state.queue.length >= 8) throw Error("Task queue is full.");
    const row = {
      id: ++this.queueSerial,
      objective: text,
      afterGoalId: goal.queueRootId || goal.id,
      source: token.source || "user",
      createdAt: this.clock(),
    };
    state.queue.push(row);
    state.scheduleRevision++;
    void this.publish(
      "goal.queued",
      {
        goalId: goal.id,
        queueId: row.id,
        queueLength: state.queue.length,
      },
      { scope: goal.scope, goalId: goal.id, lane: "P1", source: "goal-ledger" },
    ).catch(() => {});
    return structuredClone(row);
  }
  queuedGoals(scope = DEFAULT_SCOPE) {
    return structuredClone(this._scope(scope).queue);
  }
  nextQueuedGoal({ scope = DEFAULT_SCOPE, intent = this.current } = {}) {
    const previous = this._current(scope);
    if (previous?.status !== "completed") return null;
    const state = this._scope(scope);
    const root = previous.queueRootId || previous.id;
    const index = state.queue.findIndex((row) => row.afterGoalId === root);
    if (index < 0) return null;
    const [row] = state.queue.splice(index, 1);
    state.scheduleRevision++;
    const goal = this._newGoal(row.objective, {
      scope,
      intent,
      source: row.source,
      speakerId: previous.speakerId,
      parent: previous.parent,
    });
    goal.queueRootId = root;
    goal.resumeParent = previous.resumeParent === true;
    // Fresh admission/vision is required before this explicit future request runs.
    this.pauseGoal("queued-ready", {
      scope,
      goalId: goal.id,
      revision: goal.revision,
    });
    return goalSummary(goal);
  }
  setGoalPlan(plan, { goalId, revision, intent, scope = DEFAULT_SCOPE } = {}) {
    const goal = this._guardedGoal({ goalId, revision, scope });
    if (!goal || !plan) return null;
    const value =
      typeof plan === "string"
        ? { summary: clean(plan, 1200) }
        : plan && typeof plan === "object"
          ? {
              ...(plan.summary && { summary: clean(plan.summary, 1200) }),
              ...(Array.isArray(plan.steps) && {
                steps: plan.steps.slice(0, 12).map((step) =>
                  typeof step === "string"
                    ? clean(step, 240)
                    : {
                        ...(step?.text && { text: clean(step.text, 240) }),
                        ...(step?.status && {
                          status: clean(step.status, 24),
                        }),
                      },
                ),
              }),
              ...(plan.current && { current: clean(plan.current, 240) }),
            }
          : null;
    if (!value) return null;
    const prior = goal.plan && { ...goal.plan };
    if (prior) delete prior.updatedAt;
    if (goal.taskContract && JSON.stringify(prior) !== JSON.stringify(value))
      goal.taskContract.progressVersion++;
    goal.plan = { ...value, updatedAt: this.clock() };
    goal.updatedAt = this.clock();
    void this.publish(
      "goal.planned",
      {
        goalId: goal.id,
        scope: goal.scope,
        plan: goal.plan,
        revision: goal.revision,
      },
      {
        lane: "P3",
        source: "goal-ledger",
        intent,
        goalId: goal.id,
        scope: goal.scope,
      },
    )?.catch?.(() => {});
    return goalSummary(goal);
  }
  rememberGoal(
    value,
    { goalId, revision, kind = "note", intent, scope = DEFAULT_SCOPE } = {},
  ) {
    const goal = this._guardedGoal({ goalId, revision, scope });
    const text = clean(value, 500);
    if (!goal || !text) return null;
    const rows = kind === "constraint" ? goal.constraints : goal.notes;
    if (!rows.includes(text)) rows.push(text);
    while (rows.length > 12) rows.shift();
    goal.updatedAt = this.clock();
    void this.publish(
      kind === "constraint" ? "memory.constraint" : "memory.updated",
      { goalId: goal.id, scope: goal.scope, kind, value: text },
      {
        lane: "P3",
        source: "goal-ledger",
        intent,
        goalId: goal.id,
        scope: goal.scope,
      },
    )?.catch?.(() => {});
    return goalSummary(goal);
  }
  setGoalQuestion(
    question,
    { goalId, revision, intent = this.current, scope = DEFAULT_SCOPE } = {},
  ) {
    const goal = this._guardedGoal({ goalId, revision, scope });
    const text = clean(question?.text ?? question?.question ?? question, 500);
    if (!goal || !text) return null;
    const options = Array.isArray(question?.options)
      ? question.options
          .map((value) => clean(value, 120))
          .filter(Boolean)
          .slice(0, 8)
      : [];
    goal.pendingQuestion = {
      id: ++this.questionSerial,
      text,
      options,
      askedAt: this.clock(),
    };
    goal.updatedAt = this.clock();
    void this.publish(
      "goal.question",
      {
        goalId: goal.id,
        scope: goal.scope,
        question: text,
        options,
      },
      {
        lane: "P1",
        source: "goal-ledger",
        intent,
        goalId: goal.id,
        scope: goal.scope,
      },
    )?.catch?.(() => {});
    return goalSummary(goal);
  }
  clearGoalQuestion({
    goalId,
    revision,
    questionId,
    scope = DEFAULT_SCOPE,
  } = {}) {
    // A cancelled worker may retire exactly its own question after a pause
    // changed Goal revision. It must never clear a newer question or Goal.
    const goal = this._guardedGoal({
      goalId,
      scope,
      revision: questionId == null ? revision : undefined,
    });
    if (
      !goal ||
      !goal.pendingQuestion ||
      (questionId != null && goal.pendingQuestion.id !== questionId)
    )
      return null;
    goal.pendingQuestion = null;
    goal.updatedAt = this.clock();
    return goalSummary(goal);
  }
  revision() {
    return this.current?.revision ?? 0;
  }
  id() {
    return this.current?.id ?? 0;
  }
  text() {
    return this.current?.text ?? "";
  }
  intentCurrent(scope = DEFAULT_SCOPE) {
    return this.scopedIntents.get(scope) || null;
  }
  signal(scope) {
    const current =
      scope === undefined ? this.current : this.intentCurrent(scope);
    return current?.controller.signal ?? null;
  }
  isCurrent(revision, scope) {
    const current =
      scope === undefined ? this.current : this.intentCurrent(scope);
    return (
      !!current &&
      !current.controller.signal.aborted &&
      current.revision === revision
    );
  }
  cancel(reason = "cancelled", { scope } = {}) {
    const records =
      scope == null
        ? [...this.scopedIntents.values()]
        : [this.scopedIntents.get(scope)].filter(Boolean);
    for (const previous of records) {
      this.scopedIntents.delete(previous.scope);
      previous.controller.abort(reason);
    }
    if (scope == null || this.current?.scope === scope)
      this.current =
        [...this.scopedIntents.values()]
          .filter((row) => !row.controller.signal.aborted)
          .sort((a, b) => b.id - a.id)[0] || null;
  }
  on(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(handler);
    return () => this.listeners.get(type)?.delete(handler);
  }
  handlers(type) {
    const result = [];
    for (const [pattern, set] of this.listeners) {
      if (
        pattern === type ||
        pattern === "*" ||
        (pattern.endsWith(".*") && type.startsWith(pattern.slice(0, -1)))
      )
        result.push(...set);
    }
    return result;
  }
  event(type, payload = {}, options = {}) {
    const intent =
      options.intent ??
      (options.intentId != null ? this.intents.get(options.intentId) : null) ??
      (options.scope ? this.scopedIntents.get(options.scope) : null) ??
      this.current;
    const scope = options.scope ?? intent?.scope ?? DEFAULT_SCOPE;
    const scopedIntent = intent?.scope === scope ? intent : null;
    const goal = this._current(scope);
    return {
      type,
      lane: normalizeLane(options.lane ?? "P2"),
      source: options.source ?? "system",
      ts: options.ts ?? this.clock(),
      intentId: scopedIntent?.id ?? null,
      scope,
      goalId: options.goalId ?? scopedIntent?.goalId ?? goal?.id ?? null,
      revision: options.revision ?? scopedIntent?.revision ?? 0,
      payload,
    };
  }
  async publish(type, payload = {}, options = {}) {
    const event = this.event(type, payload, options);
    this.log.push(event);
    if (this.log.length > this.historySize) this.log.shift();
    const targets = this.handlers(type);
    if (!targets.length) return event;
    await Promise.allSettled(
      targets.map((handler) => {
        try {
          return handler(event);
        } catch (error) {
          return Promise.reject(error);
        }
      }),
    );
    return event;
  }
  // True when a delayed result still belongs to the live intent revision.
  stale(revision) {
    return !this.isCurrent(revision);
  }
  staleGoal(goalId, scope = DEFAULT_SCOPE) {
    const goal = this._current(scope);
    return !goal || goal.id !== goalId;
  }
  // Bounded deadline combined with the caller's signal.
  budget(ms, { signal } = {}) {
    const controller = new AbortController();
    const timer =
      Number(ms) > 0
        ? setTimeout(
            () => controller.abort("budget"),
            Math.min(Number(ms), 2 ** 31 - 1),
          )
        : null;
    const combined = signal
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal;
    return {
      signal: combined,
      deadline: Number(ms) > 0 ? this.clock() + Number(ms) : Infinity,
      close() {
        if (timer) clearTimeout(timer);
        controller.abort("done");
      },
    };
  }
  snapshot() {
    const goal = this._current();
    return {
      id: this.id(),
      revision: this.revision(),
      intents: this.intents.size,
      goalId: goal?.id ?? null,
      goalStatus: goal?.status ?? "idle",
      goals: this.goals.size,
      events: this.log.length,
    };
  }
  reset() {
    this.sideCheckpoints = new WeakMap();
    this.work.reset();
    this.effects.reset();
    this.cancel("reset");
    this.intents.clear();
    for (const goal of this.goals.values()) goal.controller?.abort("reset");
    this.goals.clear();
    this.goalOrder = [];
    this.scopes.clear();
    this.currentGoal = null;
    this.log = [];
  }
}

module.exports = {
  HarnessBus,
  LANES,
  LANE_PRIORITY,
  GOAL_STATUSES,
  normalizeLane,
};
