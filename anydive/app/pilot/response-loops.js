// Scheduling state, NOT a second goal/permission ledger. The microcycle owns
// dispatch receipts and fresh step evidence; Harness owns the admitted goal.
// Recovery uses the next planner turn, never an extra always-on review model.
const { keys, same } = require("./loop-guard");
const preparatory = (steps) =>
  steps.length === 1 && ["switch", "open", "focus"].includes(steps[0].action);
const methodAttemptCap = 4;
const adviceRouteCap = 4;
const normalizeRouteText = (value) =>
  String(value || "")
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/\s+/gu, " ");
const adviceRouteKey = (next, obligationId) =>
  JSON.stringify([
    normalizeRouteText(obligationId),
    // Changing target prose or a URL is not a new way of overcoming the
    // obstacle. Legacy untyped advice gets ONE opaque route, not unlimited
    // distinct routes minted by paraphrasing purpose/target.
    normalizeRouteText(next.strategy || "unspecified"),
  ]);
const preparation = (steps) => {
  if (!steps?.length) return false;
  const { describe, navigationSteps } = require("./action-semantics");
  const navigating = steps.some((step) => describe(step).browserNavigation);
  return steps.every(
    (step) =>
      [
        "open",
        "switch",
        "focus",
        "open_url",
        "observe",
        "inspect",
        "sleep",
        "wait",
      ].includes(step.action) ||
      require("./focus-navigation").isFocusNavigation(step) ||
      describe(step).browserNavigation ||
      navigationSteps([step]).length ||
      (navigating &&
        ["type", "paste", "press", "hotkey"].includes(step.action)),
  );
};
const terminalFailure = new Set(["unavailable", "ambiguous", "invalid"]);
const transientFailure = new Set([
  "transient",
  "stale-target",
  "stale-context",
]);
const matchesMethod = (row, method, target) =>
  same(row.method, method) ||
  (!!target &&
    // Two observed different controls must not collapse merely because the
    // planner reused the same target phrase or approximate coordinate.
    !row.method.some(
      (v, i) => v.controlIdentity && method[i]?.controlIdentity,
    ) &&
    row.target === target &&
    // A shared purpose can absorb coordinate jitter, not different shortcut,
    // text or scroll arguments. Otherwise the alternative interface is vetoed
    // simply because it still serves the same goal.
    same(
      row.method.map(({ x, y, ...rest }) => rest),
      method.map(({ x, y, ...rest }) => rest),
    ));

class ExecutionRecovery {
  constructor(
    memory,
    token,
    {
      report = () => {},
      limit = 2,
      clock = () => performance.now(),
      resume = false,
    } = {},
  ) {
    this.token = token;
    this.report = report;
    this.limit = limit;
    this.clock = clock;
    const prior = memory?.executionRecovery;
    this.state =
      prior &&
      prior.scope === token?.scope &&
      prior.goalId === token?.goalId &&
      (prior.revision === token?.revision || resume)
        ? prior
        : {
            ...token,
            mode: "working",
            rounds: 0,
            incidents: [],
            progressKeys: [],
          };
    const ownerResumed =
      this.state === prior &&
      resume &&
      prior.revision !== token?.revision &&
      prior.mode === "recovery";
    Object.assign(this.state, token);
    if (memory) memory.executionRecovery = this.state;
    // Protocol repair is independent of action recovery. Ordinary continue,
    // worker/model replacement and unrelated valid actions do not refund it.
    const protocol = memory?.protocolRecovery;
    this.protocol =
      protocol &&
      protocol.scope === token?.scope &&
      protocol.goalId === token?.goalId
        ? protocol
        : { scope: token?.scope, goalId: token?.goalId, corrections: 0 };
    if (memory) memory.protocolRecovery = this.protocol;
    this.state.methods ||= [];
    this.state.routes ||= [];
    this.state.obstacleVersion ||= 0;
    this.state.faults ||= [];
    this.state.attempts ||= [];
    this.state.adviceRoutes ||= [];
    this.state.admissions ||= [];
    this.state.preparations ||= [];
    this.state.obligationId ||= "goal";
    if (ownerResumed) {
      // The owner admitted a NEW inspection of the same unfinished task.
      // Keep action attempts, exclusions, used strategies, fallback and format
      // budgets. Only the read-only evidence window belongs to this resume.
      // Reconstructing a worker in the SAME revision must not renew it again.
      this.state.evidenceAfter = this.clock();
      delete this.state.waitUntil;
      delete this.state.waitReviewJoined;
      delete this.state.scene;
      delete this.state.sceneEvidence;
      this.state.sceneWakes = 0;
      this.report("reassessing", { reason: "owner-resume" });
    }
  }
  admission(reason, key) {
    const s = this.state;
    s.admission = {
      reason,
      key,
      obligationId: s.obligationId,
      at: Math.round(this.clock()),
    };
    s.admissions.push(s.admission);
    if (s.admissions.length > 24) s.admissions.shift();
    this.report("admitted", {
      reason,
      admittedAt: s.admission.at,
      recoveryRounds: s.rounds,
      obligationKey: require("node:crypto")
        .createHash("sha256")
        .update(JSON.stringify([s.scope, s.goalId, s.obligationId]))
        .digest("hex")
        .slice(0, 24),
    });
  }
  bind(contract) {
    // A host-retained contract supplies the unfinished item. Binding is NOT
    // a budget reset: visiting another item/app cannot launder this obstacle.
    const advice = contract?.assessment;
    if (this.state.mode === "recovery" && this.state.obligationId !== "goal")
      return; // Renaming the unresolved item cannot mint another route/wait.
    if (
      contract?.goalId === this.state.goalId &&
      contract?.scope === this.state.scope &&
      contract?.revision === this.state.revision &&
      advice &&
      ["version", "progressVersion", "outputVersion"].every(
        (key) => advice[key] === contract[key],
      ) &&
      (advice.materialVersion || 0) === (contract.materialVersion || 0) &&
      advice.obligations?.some(
        (row) =>
          row.id === advice.nextStep?.obligationId && row.state === "pending",
      )
    )
      this.state.obligationId = advice.nextStep.obligationId;
  }
  activeMethod(row) {
    return preparatory(row.method) || row.surface === this.state.surface;
  }
  observeSurface({ app, page, display } = {}) {
    if (!app) return false;
    const base = require("node:crypto")
      .createHash("sha256")
      .update(JSON.stringify([app, page?.url || page || "", display ?? ""]))
      .digest("hex")
      .slice(0, 16);
    const s = this.state;
    if (s.surfaceBase === base) return false;
    s.surfaceBase = base;
    s.surface = base;
    return true;
  }
  failed(
    steps,
    {
      frame,
      evidence = "",
      attempt,
      retryable = false,
      target = "",
      failureKind = "definite",
    } = {},
  ) {
    const method = keys(steps);
    // Only settled failures enter this lane. An unknown effect is reconciled
    // separately, including when an adapter claims it could be retried.
    if (!method.length || !evidence || !attempt || failureKind === "unknown")
      return false;
    const s = this.state;
    target ||= steps.target || "";
    let row = s.attempts.find(
      (r) => this.activeMethod(r) && matchesMethod(r, method, target),
    );
    if (!row) {
      row = {
        method,
        target,
        surface: s.surface,
        app: s.foreground,
        failures: 0,
        attempts: [],
        attemptLimit: 2,
        obligationId: s.obligationId,
      };
      s.attempts.push(row);
    }
    if (row.attempts.includes(attempt)) return false;
    row.attempts.push(attempt);
    row.failures++;
    row.frame = frame;
    row.evidence = evidence.slice(0, 240);
    row.failureKind =
      terminalFailure.has(failureKind) || transientFailure.has(failureKind)
        ? failureKind
        : "definite";
    // Default: one correction. Measured transient/stale pre-dispatch state:
    // up to two. A verified, relevant prerequisite repair may add a bounded
    // opportunity later. Model prose/hand-offs cannot grant attempts.
    row.attemptLimit = terminalFailure.has(row.failureKind)
      ? row.failures
      : Math.min(
          methodAttemptCap,
          Math.max(
            row.attemptLimit || 2,
            transientFailure.has(row.failureKind) ? 3 : 2,
          ),
        );
    row.retryable = retryable && row.failures < row.attemptLimit;
    this.enter("method-failed", { frame, evidence });
    if (!row.retryable) this.reject(steps, { frame, evidence });
    // Failure is not progress and cannot replenish planning rounds. The
    // initial recovery window already permits correction + route selection.
    this.report(row.retryable ? "retry-available" : "method-exhausted", {
      frame,
      failures: row.failures,
      attemptLimit: row.attemptLimit,
    });
    return row.retryable;
  }
  retry(steps) {
    if (this.excluded(steps)) return false;
    const method = keys(steps);
    const row = this.state.attempts.find(
      (r) => this.activeMethod(r) && matchesMethod(r, method, steps.target),
    );
    const attempt = row?.attempts.at(-1);
    if (
      !row?.retryable ||
      row.failures >= (row.attemptLimit || 2) ||
      row.retryUsedFor === attempt
    )
      return false;
    row.retryUsedFor = attempt;
    this.report("corrected-retry", {
      frame: row.frame,
      failures: row.failures,
      attemptLimit: row.attemptLimit,
    });
    return true;
  }
  sceneUpdated(row) {
    const s = this.state;
    s.sceneWakes = (s.sceneWakes || 0) + 1;
    s.obstacleVersion++;
    s.sceneEvidence = {
      version: (s.sceneEvidence?.version || 0) + 1,
      source: "screen",
      frameHash: row.frameHash,
      capturedAt: row.capturedAt,
      sceneFacts: row.sceneFacts
        .filter((value) => typeof value === "string" && value.trim())
        .slice(0, 3)
        .map((value) => value.slice(0, 300)),
      policy:
        "Read-only scene evidence from its own capture, not the attached planner frame or proof of action success. Assess relevance to the unresolved prerequisite before proposing a route. Changed pixels/windows alone do not replenish planning rounds.",
    };
    this.report("scene-updated", {
      frame: row.frame,
      capturedAt: row.capturedAt,
    });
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
    // Bound semantic updates sent to supervision; these are not automatic
    // main-planner admissions. Real verified progress starts the next obstacle.
    this.sceneUpdated(row);
    // Let the async supervisor interpret relevance; changed sceneFacts alone
    // do not buy another main-model request or certify task progress.
    return false;
  }
  wakeObservation(row, after) {
    const s = this.state;
    if (
      s.mode !== "recovery" ||
      (s.sceneWakes || 0) >= this.limit ||
      row?.source !== "screen" ||
      !(row.capturedAt > after) ||
      !(row.capturedAt <= this.clock()) ||
      row.capturedAt <= (s.sceneEvidence?.capturedAt || 0) ||
      row.contextMatched !== true ||
      !row.goals?.some(
        (goal) =>
          goal.id === s.goalId &&
          goal.scope === s.scope &&
          goal.revision === s.revision,
      ) ||
      !row.frameHash ||
      !Array.isArray(row.sceneFacts)
    )
      return false;
    const facts = JSON.stringify(
      row.sceneFacts.filter((v) => typeof v === "string" && v.trim()).sort(),
    );
    if (
      facts === "[]" ||
      facts === s.scene?.facts ||
      row.frameHash === s.scene?.hash
    )
      return false;
    s.scene = { facts, hash: row.frameHash };
    this.sceneUpdated(row);
    // Async evidence belongs to its own frame. It neither verifies an action
    // nor releases a failed method or the exhausted main-planning budget.
    return false;
  }
  reject(steps, { frame, evidence = "" } = {}) {
    const method = keys(steps);
    if (!method.length) return;
    const s = this.state;
    const previous = s.methods.find(
      (row) => this.activeMethod(row) && same(row.method, method),
    );
    if (previous) {
      previous.rejections++;
      return;
    }
    s.methods.push({
      method,
      surface: s.surface,
      frame,
      evidence: evidence.slice(0, 240),
      rejections: 1,
      obligationId: s.obligationId,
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
    return (
      this.state.methods.find(
        (row) =>
          this.activeMethod(row) &&
          next.some((_, i) =>
            same(row.method, next.slice(i, i + row.method.length)),
          ),
      ) ||
      this.state.attempts.find(
        (row) =>
          this.activeMethod(row) &&
          !row.retryable &&
          next.some((_, i) =>
            matchesMethod(
              row,
              next.slice(i, i + row.method.length),
              steps.target,
            ),
          ),
      )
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
    const arrived = (method) =>
      preparatory(method) &&
      require("./task-state").appMatch(method[0].text, app) === true;
    s.methods = s.methods.filter((row) => !arrived(row.method));
    // The preparation may now be unnecessary, but its history and the
    // unresolved item's budget survive Safari -> WeChat -> Safari.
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
        this.admission(
          "alternate-interface",
          `${candidate[0].action}:${target}`,
        );
        this.report("alternate-method", { method: candidate[0].action });
        return `${candidate[0].action} ${JSON.stringify(target)}`;
      }
    }
    return null;
  }
  enter(reason, { frame, evidence = "", pendingEffect = false } = {}) {
    const s = this.state;
    s.evidenceAfter ??= this.clock();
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
    this.admission(s.nextAdmission || "bounded-correction", s.rounds);
    delete s.nextAdmission;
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
  waitBudget(timeoutMs) {
    const s = this.state;
    // ONE evidence window per unresolved obstacle/admitted owner resume, not
    // one per screenshot, worker reconstruction or advisory handoff.
    // A late VLM result must be compared with the fault, not a moving capture
    // watermark. Neither advice nor handoff refills this wall-clock budget.
    s.waitUntil ??= this.clock() + timeoutMs;
    return {
      after: s.evidenceAfter ?? this.clock(),
      remaining: Math.max(0, Math.ceil(s.waitUntil - this.clock())),
    };
  }
  fallbackDecision(reason = "recovery-fallback-ready") {
    const s = this.state;
    if (s.mode !== "recovery" || s.waitFallbackUsed) return false;
    s.waitFallbackUsed = true;
    s.rounds = Math.min(s.rounds, this.limit - 1);
    s.nextAdmission = "bounded-alternative-decision";
    this.report("fallback-decision", { reason });
    // A fresh decision may choose an untried route, but NONE of the failed
    // inputs/effect receipts is released. A second empty wait cannot spin.
    return true;
  }
  waitExpired() {
    return this.fallbackDecision("recovery-wait-expired");
  }
  joinCurrentReview() {
    const s = this.state;
    if (s.mode !== "recovery" || s.waitReviewJoined) return false;
    s.waitReviewJoined = true;
    // Adopting an already-started read does not buy a planning turn. Join at
    // most one immutable request deadline, never a rolling supervisor queue.
    return true;
  }
  resetScheduling() {
    const s = this.state;
    s.adviceRoutes = [];
    delete s.advised; // migrate the former task-wide one-shot latch
    delete s.evidenceAfter;
    delete s.waitUntil;
    delete s.waitFallbackUsed;
    delete s.waitReviewJoined;
    delete s.nextAdmission;
  }
  progress(key, { frame, evidence, steps, newSurface = false } = {}) {
    const s = this.state;
    // A recaptured frame, request completion or dispatched input is NOT
    // progress. Call only at accepted microcycle/output evidence boundaries.
    if (!key || !evidence || s.progressKeys.includes(key)) return false;
    s.progressKeys.push(key);
    if (s.progressKeys.length > 24) s.progressKeys.shift();
    if (preparation(steps) || newSurface || key.startsWith("grounding:")) {
      // Preparation is useful evidence, but it is not a completed news item,
      // recipient or delivery. It can repair the matching stale prerequisite
      // once, never erase all failures or refill every route's allowance.
      const method = keys(steps || []);
      const fingerprint = JSON.stringify([
        s.obligationId,
        s.surfaceBase,
        method,
      ]);
      let repaired = false;
      if (
        s.preparations.length < this.limit &&
        !s.preparations.includes(fingerprint) &&
        method.length === 1 &&
        method[0].action === "focus"
      ) {
        for (const row of s.attempts) {
          if (
            !this.activeMethod(row) ||
            row.failureKind !== "stale-context" ||
            row.frame > frame ||
            row.failures >= methodAttemptCap ||
            require("./task-state").appMatch(method[0].text, row.app) !== true
          )
            continue;
          row.attemptLimit = Math.min(
            methodAttemptCap,
            Math.max(row.attemptLimit || 2, row.failures + 1),
          );
          row.retryable = true;
          row.retryUsedFor = undefined;
          row.repair = { key, frame, evidence: evidence.slice(0, 240) };
          s.methods = s.methods.filter(
            (r) => !this.activeMethod(r) || !same(r.method, row.method),
          );
          repaired = true;
        }
      }
      if (repaired) {
        s.preparations.push(fingerprint);
        s.rounds = Math.min(s.rounds, this.limit - 1);
        s.nextAdmission = "repaired-matching-prerequisite";
      }
      if (newSurface) s.surface = s.surfaceBase;
      this.report("preparation-verified", { frame, key, repaired });
      return true;
    }
    if (s.mode === "recovery") this.report("recovered", { frame });
    s.mode = "working";
    s.rounds = 0;
    s.incidents = [];
    this.resetScheduling();
    s.faults = [];
    s.sceneWakes = 0;
    s.preparations = [];
    // Unrelated progress must not refill another obstacle's method budget.
    if (steps) {
      const method = keys(steps);
      s.methods = s.methods.filter(
        (row) => !this.activeMethod(row) || !same(row.method, method),
      );
      s.attempts = s.attempts.filter(
        (row) => !this.activeMethod(row) || !same(row.method, method),
      );
      s.routes = s.routes.filter((row) => !same(row, method));
    }
    s.obstacleVersion++;
    return true;
  }
  admittedUpdate() {
    // A real owner answer changes available information, not proof of success.
    this.state.mode = "working";
    this.state.rounds = 0;
    this.state.incidents = [];
    this.resetScheduling();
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
        assessment.outputVersion !== contract.outputVersion) ||
      (assessment.materialVersion || 0) !== (contract.materialVersion || 0)
    )
      return false;
    this.bind({ ...contract, assessment });
    const key = adviceRouteKey(assessment.nextStep, s.obligationId);
    if (
      s.adviceRoutes.some((row) => row.key === key) ||
      s.adviceRoutes.length >= adviceRouteCap
    )
      return false;
    // Bound each distinct route, NOT the task's first slow-model response.
    // A later keyboard/structured route remains eligible after a failed
    // pointer proposal. These are scheduling permits, never retry permits.
    s.adviceRoutes.push({
      key,
      frame: assessment.frame,
      ...structuredClone(assessment.nextStep),
    });
    s.obstacleVersion++;
    s.rounds = Math.min(s.rounds, this.limit - 1);
    s.nextAdmission = "distinct-advisory-route";
    this.report("advised", {
      frame: assessment.frame,
      count: s.adviceRoutes.length,
      recoveryStrategy: assessment.nextStep.strategy,
    });
    return true;
  }
  resolved(reason, { frame } = {}) {
    const s = this.state;
    const retained = s.incidents.filter((row) => row.reason !== reason);
    if (retained.length === s.incidents.length) return false;
    s.incidents = retained;
    // Removing a local symptom (e.g. app focus) is not evidence that the
    // unfinished item advanced. Accepted task progress owns scheduling reset.
    this.report("prerequisite-resolved", { reason, frame });
    return true;
  }
  canCorrectFormat(limit = 1) {
    return this.protocol.corrections < limit;
  }
  formatRetry(limit = 1) {
    if (!this.canCorrectFormat(limit)) return false;
    this.protocol.corrections++;
    // One targeted protocol repair can run independently of a spent business
    // decision budget. It cannot reset rounds, methods or obstacle evidence.
    this.formatPending = true;
    return true;
  }
  consumeFormatRetry() {
    const pending = this.formatPending === true;
    this.formatPending = false;
    return pending;
  }
  context() {
    const s = this.state;
    return {
      mode: s.mode,
      recoveryRounds: s.rounds,
      recoveryLimit: this.limit,
      obligationId: s.obligationId,
      ...(s.admission && { admission: structuredClone(s.admission) }),
      ...(s.mode === "recovery" &&
        s.sceneEvidence && {
          sceneEvidence: structuredClone(s.sceneEvidence),
        }),
      formatCorrections: this.protocol.corrections,
      handoffVersion: s.handoffVersion || 0,
      ...(s.incidents.length && { incidents: structuredClone(s.incidents) }),
      ...(s.methods.some((r) => this.activeMethod(r)) && {
        excludedMethods: structuredClone(
          s.methods.filter((r) => this.activeMethod(r)),
        ),
      }),
      ...(s.routes.length && { attemptedRepairs: structuredClone(s.routes) }),
      ...(s.attempts.length && {
        methodAttempts: s.attempts.map((row) => ({
          ...structuredClone(row),
          retriesRemaining: row.retryable
            ? Math.max(0, (row.attemptLimit || 2) - row.failures)
            : 0,
        })),
      }),
      methodAttemptCap,
      adviceRouteCap,
      ...(s.adviceRoutes.length && {
        attemptedAdvice: s.adviceRoutes.map(({ key, ...row }) => row),
      }),
      ...(s.waitFallbackUsed && { fallbackDecisionUsed: true }),
      ...(Number.isFinite(s.waitUntil) && {
        evidenceWaitExpired: this.clock() >= s.waitUntil,
      }),
      admissionPolicy:
        "App/page changes, recaptures, new frame IDs and renamed questions are not task progress and do not replenish recovery rounds. Reuse the executed prefix and retained results. An admitted owner resume permits a fresh bounded inspection, not replay of failed actions. A further round needs a bounded correction, a verified matching prerequisite repair, or an untried typed strategy for the same unfinished obligation; purpose/target paraphrases are not new strategies.",
      methodPolicy:
        "Choose whether a corrected retry is useful from the actual failure and fresh evidence; retryable is permission, never an instruction to exhaust the budget. Ordinary failures allow up to 2 attempts; measured transient/stale pre-dispatch failures up to 3; a verified relevant prerequisite repair can reopen the related method, never beyond 4 total attempts on the same obstacle. Unsupported/ambiguous interfaces require another route, not waiting. Unknown effects must be inspected, not retried. excludedMethods are dispatch exclusions. Handoffs, advice, model changes, recaptures and unrelated progress never reset methodAttempts. Exhaustion excludes a method, not the Goal: change interface/route or advance independent work, retaining completed work.",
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
    (["version", "outputVersion", "progressVersion"].some(
      (key) => review[key] !== result[key],
    ) ||
      (review.materialVersion ?? 0) !== (result.materialVersion ?? 0))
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
    (["version", "outputVersion", "progressVersion"].some(
      (key) => assessment[key] !== result[key],
    ) ||
      (assessment.materialVersion ?? 0) !== (result.materialVersion ?? 0))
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
    const sceneVersion = recovery?.sceneEvidence?.version || 0;
    const key = [
      input.goal.scope,
      input.goal.id,
      input.goal.revision,
      c.version,
      c.progressVersion,
      c.outputVersion,
      c.materialVersion || 0,
      fault,
      handoff,
      sceneVersion,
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
    const newMaterials =
      (c.materialVersion || 0) > (this.lastMaterialVersion || 0);
    if (
      !urgent &&
      !newMaterials &&
      sceneVersion <= (this.lastSceneVersion || 0) &&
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
    this.lastSceneVersion =
      input.taskContext?.executionLoop?.sceneEvidence?.version || 0;
    this.lastProgress = input.taskContract.progressVersion;
    this.lastMaterialVersion = input.taskContract.materialVersion || 0;
    this.lastDelivered = new Set(
      (input.taskContract.outputs || [])
        .filter((row) => row.state === "delivered")
        .map((row) => row.id),
    );
    this.lastVersion = input.taskContract.version;
    this.lastAt = this.clock();
    const reviewBudgetMs = require("../model-timeouts").visualMs(11000) + 1000;
    const signal = AbortSignal.any([
      this.signal,
      AbortSignal.timeout(reviewBudgetMs),
    ]);
    const review = { frame: input.frame, state: "started" };
    this.review = review;
    this.report("started", { frame: input.frame, reviewBudgetMs });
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
        review.state = accepted ? "completed" : "discarded";
        this.report(review.state, {
          frame: input.frame,
        });
      })
      .catch(() => {
        review.state = this.signal.aborted ? "cancelled" : "unavailable";
        this.report(review.state, {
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
  async waitForCurrentAdvice() {
    const running = this.running;
    const review = this.review;
    if (!running || this.signal.aborted) return review;
    // `running` already owns a fixed model deadline and the task's abort
    // signal. Do not cancel it merely because an older evidence wait expired,
    // nor follow a newer mailbox request that drain() may start afterwards.
    await running;
    return review;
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
