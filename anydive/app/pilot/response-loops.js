// Scheduling state, NOT a second goal/permission ledger. The microcycle owns
// dispatch receipts and fresh step evidence; Harness owns the admitted goal.
// Recovery uses the next planner turn, never an extra always-on review model.
const { keys, same } = require("./loop-guard");
const preparatory = (steps) =>
  steps.length === 1 && ["switch", "open", "focus"].includes(steps[0].action);

class ExecutionRecovery {
  constructor(memory, token, { report = () => {}, limit = 2 } = {}) {
    this.token = token;
    this.report = report;
    this.limit = limit;
    const prior = memory?.executionRecovery;
    this.state =
      prior &&
      prior.scope === token?.scope &&
      prior.goalId === token?.goalId &&
      prior.revision === token?.revision
        ? prior
        : {
            ...token,
            mode: "working",
            rounds: 0,
            incidents: [],
            progressKeys: [],
          };
    if (memory) memory.executionRecovery = this.state;
    this.state.methods ||= [];
    this.state.routes ||= [];
    this.state.obstacleVersion ||= 0;
    this.state.faults ||= [];
  }
  observeScene(row) {
    const s = this.state;
    if (
      row?.source !== "screen" ||
      row.imageMatched !== true ||
      row.contextMatched !== true ||
      !row.frameHash ||
      !Array.isArray(row.sceneFacts) ||
      !row.sceneFacts.length
    )
      return false;
    const facts = JSON.stringify(
      row.sceneFacts.filter((value) => typeof value === "string").sort(),
    );
    const previous = s.scene;
    s.scene = { facts, hash: row.frameHash };
    if (
      !previous ||
      previous.facts === facts ||
      previous.hash === row.frameHash ||
      s.mode !== "recovery" ||
      (s.sceneWakes || 0) >= this.limit
    )
      return false;
    // Fresh semantic change allows a new decision, not replay or success.
    // Bound observer-only wakes so paraphrase/cursor noise cannot manufacture
    // an unlimited budget. Real verified progress starts the next obstacle.
    s.sceneWakes = (s.sceneWakes || 0) + 1;
    s.rounds = Math.min(s.rounds, this.limit - 1);
    s.obstacleVersion++;
    this.report("new-evidence", { frame: row.frame });
    return true;
  }
  reject(steps, { frame, evidence = "" } = {}) {
    const method = keys(steps);
    if (!method.length) return;
    const s = this.state;
    const previous = s.methods.find((row) => same(row.method, method));
    if (previous) {
      previous.rejections++;
      return;
    }
    s.methods.push({
      method,
      frame,
      evidence: evidence.slice(0, 240),
      rejections: 1,
    });
    s.obstacleVersion++;
    this.report("method-excluded", {
      frame,
      method: method.map((row) => row.action).join(","),
    });
  }
  excluded(steps) {
    const next = keys(steps);
    // A passive prefix or wrapping the failed batch in more commands must
    // not re-admit it. Match the rejected contiguous input subsequence.
    return this.state.methods.find(({ method }) =>
      next.some((_, i) => same(method, next.slice(i, i + method.length))),
    );
  }
  observeForeground(app) {
    if (typeof app !== "string" || !app.trim()) return false;
    const s = this.state;
    const changed = s.foreground && s.foreground !== app;
    s.foreground = app;
    if (!changed) return false;
    // Native foreground transitions release ONLY preparation routes. Old
    // send/delete/click receipts and unrelated failures survive an app visit.
    s.methods = s.methods.filter((row) => !preparatory(row.method));
    s.routes = s.routes.filter((row) => !preparatory(row));
    s.rounds = 0;
    s.obstacleVersion++;
    return true;
  }
  route({ focus = false, switchApp = false, app } = {}) {
    const s = this.state;
    if (s.mode !== "recovery" || s.incidents.some((row) => row.pendingEffect))
      return null;
    for (const row of [...s.methods].reverse()) {
      const step = row.method[0];
      // Only reversible prerequisite repair. Never invent a click, typed
      // search, submission or deletion from a generic failure.
      if (!preparatory(row.method)) continue;
      const target = step.text;
      if (!target || /[\r\n]/u.test(target)) continue;
      if (app && require("./task-state").appMatch(target, app) === true)
        continue;
      const candidates = [
        ...(focus ? [[{ action: "focus", text: target }]] : []),
        ...(switchApp && preparatory(row.method)
          ? [[{ action: "switch", text: target }]]
          : []),
      ];
      for (const candidate of candidates) {
        if (
          this.excluded(candidate) ||
          s.routes.some((used) => same(used, candidate))
        )
          continue;
        s.routes.push(candidate);
        this.report("alternate-method", { method: candidate[0].action });
        return `${candidate[0].action} ${JSON.stringify(target)}`;
      }
    }
    return null;
  }
  enter(reason, { frame, evidence = "", pendingEffect = false } = {}) {
    const s = this.state;
    s.mode = "recovery";
    const row = {
      reason,
      frame,
      evidence: String(evidence).slice(0, 400),
      pendingEffect,
    };
    if (!s.faults.includes(reason)) {
      s.faults.push(reason);
      s.obstacleVersion++;
    }
    const prior = s.incidents.find((incident) => incident.reason === reason);
    if (prior)
      Object.assign(prior, {
        evidence: row.evidence,
        lastFrame: frame,
        pendingEffect: prior.pendingEffect || pendingEffect,
      });
    else s.incidents.push(row);
    if (s.incidents.length > 4) s.incidents.shift();
    this.report("enter", { reason, frame, pendingEffect });
  }
  plan() {
    const s = this.state;
    if (s.mode === "working") return true;
    if (s.rounds >= this.limit) {
      this.report("exhausted", { reason: s.incidents.at(-1)?.reason });
      return false;
    }
    s.rounds++;
    this.report("planning", { reason: s.incidents.at(-1)?.reason });
    return true;
  }
  handoff(frame) {
    const s = this.state;
    if (s.mode !== "recovery") return;
    // Exhausting fast decisions requests another slow assessment, NOT task
    // cancellation. Retain every unresolved method/effect and all progress;
    // neither this handoff nor slow advice certifies a desktop action.
    if (s.handedObstacle === s.obstacleVersion) return false;
    s.handedObstacle = s.obstacleVersion;
    s.handoffVersion = (s.handoffVersion || 0) + 1;
    this.report("handoff", { frame, reason: s.incidents.at(-1)?.reason });
    return true;
  }
  progress(key, { frame, evidence } = {}) {
    const s = this.state;
    // A recaptured frame, request completion or dispatched input is NOT
    // progress. Call only at accepted microcycle/output evidence boundaries.
    if (!key || !evidence || s.progressKeys.includes(key)) return false;
    s.progressKeys.push(key);
    if (s.progressKeys.length > 24) s.progressKeys.shift();
    if (s.mode === "recovery") this.report("recovered", { frame });
    s.mode = "working";
    s.rounds = 0;
    s.incidents = [];
    s.advised = false;
    s.faults = [];
    s.sceneWakes = 0;
    s.methods = [];
    s.routes = [];
    s.obstacleVersion++;
    return true;
  }
  admittedUpdate() {
    // A real owner answer changes available information, not proof of success.
    this.state.mode = "working";
    this.state.rounds = 0;
    this.state.incidents = [];
    this.state.advised = false;
    this.state.faults = [];
    this.state.sceneWakes = 0;
    // Owner-supplied information permits a new decision, but does not prove
    // a previously rejected method now works. Keep exclusions and receipts.
    this.state.obstacleVersion++;
  }
  advice(assessment, contract) {
    const s = this.state;
    const firstFault = s.incidents[0]?.frame;
    if (
      s.mode !== "recovery" ||
      s.advised ||
      !assessment ||
      contract?.scope !== s.scope ||
      contract?.goalId !== s.goalId ||
      contract?.revision !== s.revision ||
      !Number.isSafeInteger(assessment.version) ||
      assessment.version !== contract?.version ||
      !Number.isSafeInteger(firstFault) ||
      !Number.isSafeInteger(assessment.frame) ||
      assessment.frame < firstFault ||
      assessment.outcome !== "continue" ||
      !assessment.remaining?.length ||
      !assessment.nextStep?.purpose ||
      !assessment.nextStep?.target ||
      !assessment.nextStep?.expectedResult ||
      (assessment.progressVersion != null &&
        assessment.progressVersion !== contract.progressVersion) ||
      (assessment.outputVersion != null &&
        assessment.outputVersion !== contract.outputVersion)
    )
      return false;
    // One bounded handback, not progress or permission. A periodic slow
    // answer must not refill retries forever. Only real progress resets it.
    s.advised = true;
    s.rounds = Math.min(s.rounds, this.limit - 1);
    this.report("advised", { frame: assessment.frame });
    return true;
  }
  resolved(reason, { frame } = {}) {
    const s = this.state;
    const retained = s.incidents.filter((row) => row.reason !== reason);
    if (retained.length === s.incidents.length) return false;
    s.incidents = retained;
    if (!retained.length) {
      s.mode = "working";
      s.rounds = 0;
      this.report("recovered", { reason, frame });
    }
    return true;
  }
  formatRetry() {
    if (this.state.mode === "recovery")
      this.state.rounds = Math.max(0, this.state.rounds - 1);
  }
  context() {
    const s = this.state;
    return {
      mode: s.mode,
      recoveryRounds: s.rounds,
      recoveryLimit: this.limit,
      handoffVersion: s.handoffVersion || 0,
      ...(s.incidents.length && { incidents: structuredClone(s.incidents) }),
      ...(s.methods.length && { excludedMethods: structuredClone(s.methods) }),
      ...(s.routes.length && { attemptedRepairs: structuredClone(s.routes) }),
      methodPolicy:
        "excludedMethods are dispatch exclusions, not suggestions. Handoffs, advice and recaptures never restore them. Native prerequisite transitions release preparation routes; verified progress reconciles the obstacle. A fresh scene can wake a new decision without certifying any effect.",
      policy:
        s.mode === "working"
          ? "Use the current admitted goal and verified progress. Execute one useful small step while fresh eyes check the preceding step. Do not redo completed effects."
          : "Local recovery of the SAME admitted task, not a new goal. The fast decision budget schedules slow reassessment, not task expiry; handoffVersion is not progress or permission. Use the latest instruction, fresh frame, retained progress and handbook to identify the failed prerequisite. Choose a materially different safe method (focus/switch/keyboard/inspect/correct target), not the same rejected coordinates or repeated waiting. Keep the requested range and accumulated evidence when reading across pages. A changed page or missing location invalidates an old action, not the task. Unknown is not failure or success: never replay a pending external effect. Ask only for genuinely missing user information. Give one concise next step, not an explanation of internal guards.",
    };
  }
}

// Old obligations remain available for reconciliation, but never masquerade
// as fresh instructions next to a newer user update or newer step evidence.
function contractContext(contract) {
  if (!contract) return contract;
  const result = structuredClone(contract);
  const review = result.review;
  if (
    review &&
    ["version", "outputVersion", "progressVersion"].some(
      (key) => review[key] !== result[key],
    )
  ) {
    delete result.review;
    result.previousReview = {
      ...review,
      referenceOnly: true,
      policy:
        "Historical outcome checklist, NOT the current plan or permission to repeat it. Reconcile against latest admitted updates and fresh progress. Preserve unrelated unfinished work; never execute a superseded/completed obligation merely because it was pending here.",
    };
  }
  const assessment = result.assessment;
  if (
    assessment &&
    ["version", "outputVersion", "progressVersion"].some(
      (key) => assessment[key] !== result[key],
    )
  ) {
    delete result.assessment;
    result.previousAssessment = {
      ...assessment,
      referenceOnly: true,
      policy:
        "Background advice from BEFORE the current progress/output version, not a remaining-work command or current evidence. Reconcile with current verified steps, delivered output and admitted corrections. Retain only still-applicable route suggestions; never redo a completed step or narration to satisfy this old checklist.",
    };
  }
  return result;
}
// Slow closed loop: collect progress -> assess the whole goal asynchronously
// -> publish advisory state -> consume subsequent progress. Single-flight,
// latest-pending mailbox; neither frames nor timers create an unbounded queue.
// Normal input/execution never await this. Exhausted local recovery may join
// the active advice for a bounded interval, without restarting the task.
class TaskSupervisor {
  constructor({
    assess,
    publish,
    signal,
    report = () => {},
    interval = 4000,
    clock = () => performance.now(),
  }) {
    this.assess = assess;
    this.publish = publish;
    this.report = report;
    this.interval = interval;
    this.clock = clock;
    this.controller = new AbortController();
    this.signal = signal
      ? AbortSignal.any([signal, this.controller.signal])
      : this.controller.signal;
    this.lastAt = -Infinity;
    this.lastProgress = 0;
    this.lastDelivered = new Set();
    this.signal.addEventListener(
      "abort",
      () => {
        clearTimeout(this.timer);
        this.timer = null;
        this.pending = null;
      },
      { once: true },
    );
  }
  observe(input) {
    if (this.signal.aborted || !input?.goal || !input.taskContract) return;
    const c = input.taskContract;
    const recovery = input.taskContext?.executionLoop;
    // A new local fault is feedback even without verified progress. Its
    // semantic kind, not repeated frames/errors, can wake supervision once.
    const fault =
      recovery?.mode === "recovery"
        ? [...new Set((recovery.incidents || []).map((row) => row.reason))]
            .sort()
            .join(",")
        : "";
    const handoff = Number.isSafeInteger(recovery?.handoffVersion)
      ? recovery.handoffVersion
      : 0;
    const key = [
      input.goal.scope,
      input.goal.id,
      input.goal.revision,
      c.version,
      c.progressVersion,
      c.outputVersion,
      fault,
      handoff,
    ].join(":");
    if (key === this.lastKey) return;
    const bootstrap = input.bootstrap === true && this.lastKey == null;
    const urgent =
      bootstrap ||
      (input.urgent &&
        (c.version !== this.lastVersion ||
          (!!fault && fault !== this.lastFault)));
    if (key === this.pending?.key) {
      // Progress may be unchanged while the freshest evidence advances. Keep
      // the latest snapshot, and do not strand it behind the rate limit.
      this.pending.input = {
        ...structuredClone(input),
        urgent: urgent || this.pending.input.urgent,
      };
      this.drain();
      return;
    }
    // Initial decomposition is opt-in and concurrent. Subsequent supervision
    // follows actual milestones/faults, never every frame or queued output.
    const delivered = (c.outputs || []).filter(
      (row) => row.state === "delivered",
    );
    const verified =
      (input.taskContext?.executionCycle?.steps || []).filter(
        (row) => row.status === "verified",
      ).length + delivered.length;
    // Spoken/text delivery is real progress even without mouse/keyboard work.
    // Queued/interrupted output also increments outputVersion in the ledger,
    // but must not count as a delivered milestone or start extra requests.
    const advances =
      Math.max(0, c.progressVersion - this.lastProgress) +
      delivered.filter((row) => !this.lastDelivered.has(row.id)).length;
    if (
      !urgent &&
      handoff <= (this.lastHandoff || 0) &&
      (verified < 2 || advances < 2)
    )
      return;
    this.pending = { key, fault, input: { ...structuredClone(input), urgent } };
    this.drain();
  }
  drain() {
    if (this.running || !this.pending || this.signal.aborted) return;
    const remaining = this.interval - (this.clock() - this.lastAt);
    if (!this.pending.input.urgent && remaining > 0) {
      // One wake-up for the bounded mailbox, not a polling loop. Otherwise a
      // final progress event during cooldown could wait forever for new input.
      if (!this.timer) {
        this.timer = setTimeout(() => {
          this.timer = null;
          this.drain();
        }, remaining);
        this.timer.unref?.();
      }
      return;
    }
    clearTimeout(this.timer);
    this.timer = null;
    const { key, fault, input } = this.pending;
    this.pending = null;
    this.lastKey = key;
    this.lastFault = fault;
    this.lastHandoff = input.taskContext?.executionLoop?.handoffVersion || 0;
    this.lastProgress = input.taskContract.progressVersion;
    this.lastDelivered = new Set(
      (input.taskContract.outputs || [])
        .filter((row) => row.state === "delivered")
        .map((row) => row.id),
    );
    this.lastVersion = input.taskContract.version;
    this.lastAt = this.clock();
    const signal = AbortSignal.any([this.signal, AbortSignal.timeout(12000)]);
    this.report("started", { frame: input.frame });
    this.running = require("../visual-lanes")
      .abortable(
        Promise.resolve().then(() => {
          signal.throwIfAborted();
          return this.assess({ ...input, purpose: "supervision", signal });
        }),
        signal,
      )
      .then((result) => {
        signal.throwIfAborted();
        const accepted = this.publish(result, input);
        this.report(accepted ? "completed" : "discarded", {
          frame: input.frame,
        });
      })
      .catch(() => {
        this.report(this.signal.aborted ? "cancelled" : "unavailable", {
          frame: input.frame,
        });
      })
      .finally(() => {
        this.running = null;
        this.drain();
      });
  }
  close() {
    this.pending = null;
    this.controller.abort();
  }
  async waitForAdvice() {
    if (!this.running || this.signal.aborted) return;
    const signal = AbortSignal.any([this.signal, AbortSignal.timeout(2500)]);
    try {
      // An old in-flight snapshot can finish and drain the latest urgent
      // mailbox. Join that newer request too, but within ONE total budget.
      while (this.running) {
        signal.throwIfAborted();
        await require("../visual-lanes").abortable(this.running, signal);
      }
    } catch {} // A slow model never gets an unbounded recovery veto.
  }
}
module.exports = { ExecutionRecovery, TaskSupervisor, contractContext };
