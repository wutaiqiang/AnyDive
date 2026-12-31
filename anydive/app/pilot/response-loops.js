// Scheduling state, NOT a second goal/permission ledger. The microcycle owns
// dispatch receipts and fresh step evidence; Harness owns the admitted goal.
// Recovery uses the next planner turn, never an extra always-on review model.
const { keys, same } = require("./loop-guard");
const preparatory = (steps) =>
  steps.length === 1 && ["switch", "open", "focus"].includes(steps[0].action);
const methodAttemptCap = 4;
const adviceRouteCap = 4;
// Bound an unresolved route, not the lifetime/length of the whole task.
// Every slot requires its own dispatched-and-independently-verified receipt.
const routePreparationCap = 4;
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
const routeMatches = (strategy, steps) => {
  const chord = (s) => require("./action-semantics").describe(s).chord;
  switch (strategy) {
    case "focus":
      return steps.some((s) => ["open", "switch", "focus"].includes(s.action));
    case "structured-ui":
      return steps.some((s) =>
        ["activate", "focus_next", "focus_previous"].includes(s.action),
      );
    case "keyboard-find":
      return steps.some((s) => /^(meta|ctrl)\+f$/u.test(chord(s)));
    case "keyboard-navigation":
      return steps.some((s) => ["press", "hotkey"].includes(s.action));
    case "direct-navigation":
      return steps.some(
        (s) => s.action === "open_url" || /^(meta|ctrl)\+l$/u.test(chord(s)),
      );
    case "pointer":
      return steps.some((s) =>
        ["click", "double", "right", "drag", "scroll"].includes(s.action),
      );
    case "inspect":
      return steps.some((s) => ["inspect", "observe"].includes(s.action));
    default:
      return false;
  }
};
// Interface selection and destination identity are independent. Native app
// commands carry an explicit destination; require a POSITIVE identity match,
// including catalog/alias normalization. appMatch(null) is not permission to
// attribute an unknown app to the route. Free-form control prose is not an app
// identity either: supervision can clarify it on the same bounded route.
// Other commands still rely on their control binding / independent step eye;
// this does not turn coordinates or a successful shortcut into semantic proof.
const routeTargetMatches = (route, steps) =>
  steps.every(
    (step) =>
      !["open", "switch", "focus"].includes(step.action) ||
      require("./task-state").appMatch(route.target, step.text) === true,
  );
const sameRouteTarget = (a, b) =>
  normalizeRouteText(a) === normalizeRouteText(b) ||
  require("./task-state").appMatch(a, b) === true;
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
const activePreparation = (steps) =>
  preparation(steps) &&
  steps.some((step) => require("./action-semantics").describe(step).input);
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
      wallClock = () => Date.now(),
      resume = false,
    } = {},
  ) {
    this.token = token;
    this.report = report;
    this.limit = limit;
    this.clock = clock;
    this.wallClock = wallClock;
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
    // Protocol repair is independent of action recovery. A real verified
    // milestone starts a new formatting episode; continue, app switches and
    // unrelated valid preparation cannot refund an unresolved episode.
    const protocol = memory?.protocolRecovery;
    this.protocol =
      protocol &&
      protocol.scope === token?.scope &&
      protocol.goalId === token?.goalId
        ? protocol
        : { scope: token?.scope, goalId: token?.goalId, corrections: 0 };
    if (memory) memory.protocolRecovery = this.protocol;
    this.protocol.episodeCorrections ??= this.protocol.corrections;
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
      // budgets. The owner gets one fresh decision, not another slow-advice
      // admission ceremony or permission to replay any earlier input.
      // Reconstructing a worker in the SAME revision must not renew it again.
      this.state.evidenceAfter = this.clock();
      delete this.state.waitUntil;
      delete this.state.waitReviewJoined;
      delete this.state.reviewFallbackUsed;
      delete this.state.waiting;
      delete this.state.scene;
      delete this.state.sceneEvidence;
      this.state.sceneWakes = 0;
      const choice = memory?.questionMemory;
      const unanswered =
        choice?.scope === token.scope &&
        choice?.goalId === token.goalId &&
        choice.rows?.some((row) => row.state === "unanswered");
      // "Continue" is not an answer to a missing recipient/permission. Do
      // not spend another decision rephrasing the same unanswered question.
      if (!unanswered)
        this.continuePlanning("owner-resume-inspection", { ownerResumed });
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
    for (const route of s.adviceRoutes)
      if (route.state === "attempted" && same(route.method || [], method)) {
        route.verification = "failed";
        route.evidence = evidence.slice(0, 240);
      }
    this.enter("method-failed", { frame, evidence });
    if (!row.retryable) this.reject(steps, { frame, evidence, attempt });
    // A settled result deserves the next decision immediately, even if a
    // DIFFERENT method spent the old fast-recovery window. This is scheduling
    // only: the failed method's own retry limit/exclusion remains authoritative.
    this.continuePlanning("settled-method-failure");
    this.report(row.retryable ? "retry-available" : "method-exhausted", {
      frame,
      failures: row.failures,
      attemptLimit: row.attemptLimit,
    });
    return row.retryable;
  }
  reconcileStep(stepId, { frame, evidence } = {}) {
    // A fresh reinspection can overturn ONE earlier negative verdict. It is
    // not an unrelated successful action and must not clear other exclusions.
    if (
      !Number.isSafeInteger(stepId) ||
      !Number.isSafeInteger(frame) ||
      !evidence
    )
      return;
    const attempt = `step:${stepId}`;
    const rows = this.state.attempts.filter(
      (row) => row.attempts.includes(attempt) && frame > row.frame,
    );
    if (!rows.length) return;
    const steps = rows[0].method.map((s) => ({ ...s }));
    for (const row of rows) {
      row.attempts = row.attempts.filter((id) => id !== attempt);
      row.failures = Math.max(0, row.failures - 1);
    }
    this.state.attempts = this.state.attempts.filter((row) => row.failures > 0);
    this.state.methods = this.state.methods.filter((row) => {
      if (!row.failedAttempts?.includes(attempt)) return true;
      row.failedAttempts = row.failedAttempts.filter((id) => id !== attempt);
      return row.independentVeto || row.failedAttempts.length > 0;
    });
    this.report("step-reconciled", { frame, stepId });
    return steps; // evidence identity only; NEVER execute these old inputs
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
    const signature = this.sceneSignature(row);
    s.sceneHistory ||= [];
    if (!s.sceneHistory.includes(signature)) s.sceneHistory.push(signature);
    if (s.sceneHistory.length > 16) s.sceneHistory.shift();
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
  sceneSignature(row) {
    return require("node:crypto")
      .createHash("sha256")
      .update(
        JSON.stringify(
          row.sceneFacts
            .filter((v) => typeof v === "string" && v.trim())
            .sort(),
        ),
      )
      .digest("hex");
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
    // Parking is not a new obstacle. Raw scene prose/pixel changes get the
    // same bounded inspection before and after waiting; only actual progress
    // or an admitted owner update resets it, never another phrasing/frame.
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
      row.frameHash === s.scene?.hash ||
      s.sceneHistory?.includes(this.sceneSignature(row))
    )
      return false;
    s.scene = { facts, hash: row.frameHash };
    this.sceneUpdated(row);
    // Async evidence belongs to its own frame. It neither verifies an action
    // nor releases a failed method or the exhausted main-planning budget.
    return false;
  }
  reject(steps, { frame, evidence = "", attempt } = {}) {
    const method = keys(steps);
    if (!method.length) return;
    const s = this.state;
    const previous = s.methods.find(
      (row) => this.activeMethod(row) && same(row.method, method),
    );
    if (previous) {
      previous.rejections++;
      if (attempt) (previous.failedAttempts ||= []).push(attempt);
      else previous.independentVeto = true;
      return;
    }
    s.methods.push({
      method,
      surface: s.surface,
      frame,
      evidence: evidence.slice(0, 240),
      rejections: 1,
      failedAttempts: attempt ? [attempt] : [],
      independentVeto: !attempt,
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
      firstAt: Math.round(this.clock()),
      firstWallTime: this.wallClock(),
      lastAt: Math.round(this.clock()),
      lastWallTime: this.wallClock(),
      count: 1,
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
        lastAt: row.lastAt,
        lastWallTime: row.lastWallTime,
        count: (prior.count || 1) + 1,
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
  continuePlanning(reason, { ownerResumed = false } = {}) {
    const s = this.state;
    if (
      s.mode !== "recovery" ||
      (this.protocol.awaitingFrame != null && !ownerResumed)
    )
      return false;
    // Only the constructor's NEW admitted owner revision can cross a spent
    // protocol handoff. This buys one decision, not another format correction;
    // awaitingFrame and all protocol/effect records remain unchanged.
    // One decision per newly recorded dispatch result / admitted owner update.
    // Do not call for changed screenshots, repeated guard vetoes, duplicate
    // attempt IDs or late advice. None of the input/effect budgets are reset.
    s.rounds = Math.min(s.rounds, this.limit - 1);
    s.nextAdmission = reason;
    delete s.waiting;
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
    // ONE evidence window per current route/inspection, not one per capture,
    // worker reconstruction or advisory handoff. A genuinely admitted route
    // or a verified dependent preparation renews it explicitly below.
    // A late VLM result must be compared with the fault, not a moving capture
    // watermark. Merely receiving advice or handing off does not renew it.
    s.waitUntil ??= this.clock() + timeoutMs;
    return {
      after: s.evidenceAfter ?? this.clock(),
      remaining: Math.max(0, Math.ceil(s.waitUntil - this.clock())),
    };
  }
  fallbackDecision(reason = "recovery-fallback-ready") {
    const s = this.state;
    if (
      s.mode !== "recovery" ||
      s.waitFallbackUsed ||
      s.incidents.some((r) => r.reason === "protocol-format")
    )
      return false;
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
  retryReview(error) {
    const s = this.state;
    // A failed read is not a failed desktop method. Permit ONE cheaper,
    // non-thinking advisory request for this inspection, not more clicks or
    // a renewed decision budget. Authentication/user cancellation is not retryable.
    if (
      error?.name === "AbortError" ||
      [400, 401, 402, 403, 404, 422].includes(error?.status)
    )
      return false;
    const transient =
      error?.name === "TimeoutError" ||
      error?.retryable === true ||
      [408, 429, 500, 502, 503, 504].includes(error?.status) ||
      ["ECONNRESET", "ETIMEDOUT", "UND_ERR_SOCKET"].includes(
        error?.cause?.code,
      );
    if (s.mode !== "recovery" || s.reviewFallbackUsed || !transient)
      return false;
    s.reviewFallbackUsed = true;
    this.report("review-fallback");
    return true;
  }
  park(reason) {
    // Preserve the goal and a short event window, not an indefinite silent
    // stall. Re-entering/reconstructing this wait cannot extend its deadline.
    if (this.state.mode !== "recovery") return false;
    this.state.waiting ??= { since: Math.round(this.clock()) };
    this.state.waiting.reason = reason;
    this.report("waiting-change", { reason });
    return true;
  }
  parkedBudget() {
    const waiting = this.state.waiting;
    if (!waiting) return { remaining: 0 };
    // This is the final idle window AFTER bounded recovery/review, not a
    // lifetime task deadline. Expiry produces one explicit pause, never new
    // planner/observer requests. User prerequisites have their own lifecycle.
    waiting.until ??= waiting.since + 15000;
    return { remaining: Math.max(0, Math.ceil(waiting.until - this.clock())) };
  }
  resetScheduling() {
    const s = this.state;
    s.adviceRoutes = [];
    delete s.activeAdviceKey;
    delete s.advised; // migrate the former task-wide one-shot latch
    delete s.evidenceAfter;
    delete s.waitUntil;
    delete s.waitFallbackUsed;
    delete s.waitReviewJoined;
    delete s.reviewFallbackUsed;
    delete s.waiting;
    delete s.nextAdmission;
  }
  progress(
    key,
    {
      frame,
      dispatchedFrame,
      evidence,
      steps,
      newSurface = false,
      independentPreparation = false,
    } = {},
  ) {
    const s = this.state;
    // A recaptured frame, request completion or dispatched input is NOT
    // progress. Call only at accepted microcycle/output evidence boundaries.
    if (!key || !evidence || s.progressKeys.includes(key)) return false;
    const method = keys(steps || []);
    for (const route of s.adviceRoutes) {
      const actual = route.lastDispatch;
      if (
        actual &&
        actual.frame === dispatchedFrame &&
        Number.isSafeInteger(dispatchedFrame) &&
        frame > dispatchedFrame &&
        steps &&
        same(actual.method, method)
      ) {
        // Retain the fact even when it happened at the WRONG destination.
        // It must not certify the advised interface, repair, or protocol lane.
        actual.verification = "verified";
        actual.observedFrame = frame;
        actual.evidence = evidence.slice(0, 240);
        if (
          actual.successful &&
          actual.targetMatched &&
          routeTargetMatches(route, steps) &&
          (routeMatches(route.strategy, steps) || activePreparation(steps))
        ) {
          route.verification = "verified";
          route.evidence = actual.evidence;
          route.verifiedStep = {
            target: route.target,
            method,
            dispatchedFrame,
            frame,
          };
        }
      }
    }
    s.progressKeys.push(key);
    if (s.progressKeys.length > 24) s.progressKeys.shift();
    const activeRoute = s.adviceRoutes.find((r) => r.key === s.activeAdviceKey);
    if (activeRoute && steps && !routeTargetMatches(activeRoute, steps)) {
      this.report("route-target-mismatch", { frame });
      return false;
    }
    if (preparation(steps) || newSurface || key.startsWith("grounding:")) {
      // Preparation is useful evidence, but it is not a completed news item,
      // recipient or delivery. It can repair the matching stale prerequisite
      // once, never erase all failures or refill every route's allowance.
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
      const route = activeRoute;
      const preparations = (route && (route.preparations ||= [])) || [];
      if (
        route &&
        activePreparation(steps || []) &&
        Number.isSafeInteger(dispatchedFrame) &&
        frame > dispatchedFrame &&
        route.lastDispatch?.successful &&
        route.lastDispatch.targetMatched &&
        route.lastDispatch.frame === dispatchedFrame &&
        route.preparationFrame === dispatchedFrame &&
        same(route.preparationMethod || [], keys(steps)) &&
        preparations.length < routePreparationCap &&
        !preparations.some((r) => same(r.method, keys(steps)))
      ) {
        // Continue the verified route, not just one special app-focus case.
        // Focus -> address/control navigation -> next input may cross several
        // observation boundaries. Repeating a preparation cannot mint credit.
        preparations.push({ method: keys(steps), dispatchedFrame, frame });
        s.rounds = Math.min(s.rounds, this.limit - 1);
        s.nextAdmission = "verified-route-preparation";
        this.renewInspection();
        this.report("route-progress", {
          frame,
          recoveryStrategy: route.strategy,
        });
      }
      if (
        s.mode === "recovery" &&
        independentPreparation &&
        activePreparation(steps || []) &&
        Number.isSafeInteger(dispatchedFrame) &&
        frame > dispatchedFrame &&
        s.preparations.length < this.limit &&
        !s.preparations.includes(fingerprint)
      ) {
        // The dependency guard proved this route independent at dispatch and
        // the same step now has fresh verification. Continue once, just like
        // an admitted advisory route; do not require slow advice retroactively.
        // The per-obstacle cap survives owner resumes and URL paraphrases.
        s.preparations.push(fingerprint);
        s.rounds = Math.min(s.rounds, this.limit - 1);
        s.nextAdmission = "verified-independent-preparation";
        this.renewInspection();
        this.report("independent-route-progress", { frame });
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
    s.sceneHistory = [];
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
    this.protocol.episodeCorrections = 0;
    delete this.protocol.reviewedCorrection;
    delete this.protocol.awaitingFrame;
    delete this.protocol.coordinateRepair;
    delete this.protocol.lastRejectedProposal;
    return true;
  }
  renewInspection() {
    this.state.evidenceAfter = this.clock();
    delete this.state.waitUntil;
    delete this.state.waitReviewJoined;
    delete this.state.waiting;
    // Failed methods, route reservations and provider fallback remain spent.
  }
  proposed(steps, frame) {
    const row = this.state.adviceRoutes.find(
      (r) => r.key === this.state.activeAdviceKey,
    );
    if (!row) return;
    row.proposedFrame = frame;
    row.proposedMethod = keys(steps);
    const targetMatched = routeTargetMatches(row, steps);
    row.targetMismatch = !targetMatched;
    const matching = targetMatched && routeMatches(row.strategy, steps);
    row.proposalMismatch =
      !targetMatched || (!matching && !activePreparation(steps));
    if (matching && row.state !== "attempted") row.state = "selected";
    return row.key;
  }
  pendingNonPointerRoute() {
    return this.state.adviceRoutes.find(
      (row) =>
        row.key === this.state.activeAdviceKey &&
        row.state !== "attempted" &&
        row.verification !== "verified" &&
        [
          "keyboard-find",
          "keyboard-navigation",
          "structured-ui",
          "direct-navigation",
        ].includes(row.strategy),
    );
  }
  rejectOffRoute(steps, frame) {
    const row = this.pendingNonPointerRoute();
    if (
      !row ||
      !steps.some((s) =>
        [
          "move",
          "click",
          "double",
          "right",
          "drag",
          "down",
          "up",
          "scroll",
        ].includes(s.action),
      )
    )
      return null;
    // A proposal is not an attempted interface. Spend this route's EXISTING
    // one correction directly, without asking supervision to repeat it or
    // launching localization for a route that cannot execute.
    const corrected = !row.corrected;
    row.proposalMismatch = true;
    if (corrected) {
      row.corrected = true;
      this.formatPending = true;
    }
    this.report(corrected ? "route-correction" : "proposal-rejected", {
      frame,
      recoveryStrategy: row.strategy,
    });
    return { strategy: row.strategy, corrected };
  }
  dispatched(steps, receipt, frame, routeKey) {
    const row = this.state.adviceRoutes.find((r) => r.key === routeKey);
    if (!row || row.proposedFrame !== frame || !receipt.completed) return;
    const sent = steps.slice(0, receipt.completed);
    const targetMatched = routeTargetMatches(row, sent);
    row.lastDispatch = {
      frame,
      method: keys(sent),
      targetMatched,
      successful: !receipt.error && !receipt.interrupted,
      verification: "unverified",
    };
    row.verification = "unverified";
    delete row.verifiedStep;
    if (targetMatched && routeMatches(row.strategy, sent)) {
      row.state = "attempted";
      row.dispatchedFrame = frame;
      row.dispatchedAt = Math.round(this.clock());
      row.method = keys(sent);
      row.verification = "unverified";
    }
    if (
      targetMatched &&
      activePreparation(sent) &&
      row.lastDispatch.successful
    ) {
      row.preparationFrame = frame;
      row.preparationMethod = keys(sent);
    }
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
      (assessment.surface != null && assessment.surface !== s.surfaceBase) ||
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
    const existing = s.adviceRoutes.find((row) => row.key === key);
    if (existing) {
      if (
        Number.isSafeInteger(this.protocol.awaitingFrame) &&
        assessment.frame >= this.protocol.awaitingFrame &&
        !this.protocol.reviewedCorrection &&
        existing.verification === "verified" &&
        existing.verifiedStep &&
        sameRouteTarget(
          existing.verifiedStep.target,
          assessment.nextStep.target,
        ) &&
        routeTargetMatches(assessment.nextStep, existing.verifiedStep.method)
      ) {
        // A malformed, zero-dispatch continuation is a PROTOCOL failure,
        // not evidence that this independently verified route failed. One
        // current supervisory assessment may authorize a corrected decision
        // on that retained route without pretending the route is novel or
        // refunding failed input attempts. This credit survives reconstruction
        // and is spent even if the next response is malformed again.
        this.protocol.reviewedCorrection = assessment.frame;
        this.protocol.corrections++;
        this.protocol.episodeCorrections++;
        this.renewInspection();
        s.rounds = Math.min(s.rounds, this.limit - 1);
        s.nextAdmission = "supervised-protocol-repair";
        this.report("advised", {
          frame: assessment.frame,
          recoveryStrategy: existing.strategy,
        });
        return true;
      }
      // A suggestion is not an attempt. If the planner chose a DIFFERENT
      // interface, admit the still-untried route once more, never indefinitely.
      const clarifiedUnsentTarget =
        existing.targetMismatch &&
        existing.proposedMethod?.length &&
        existing.lastDispatch?.frame !== existing.proposedFrame &&
        assessment.frame >= existing.proposedFrame &&
        !sameRouteTarget(existing.target, assessment.nextStep.target) &&
        routeTargetMatches(assessment.nextStep, existing.proposedMethod);
      if (
        existing.state === "attempted" ||
        !existing.proposalMismatch ||
        existing.corrected ||
        // A repeated suggestion while an off-route action is still awaiting
        // evidence is not a correction. Reconcile its actual result first.
        (existing.targetMismatch &&
          !clarifiedUnsentTarget &&
          (!existing.lastDispatch ||
            existing.lastDispatch.frame !== existing.proposedFrame ||
            existing.lastDispatch.verification !== "verified" ||
            assessment.frame < existing.lastDispatch.observedFrame))
      )
        return false;
      existing.corrected = true;
      existing.proposalMismatch = false;
      existing.state = "admitted";
      existing.frame = assessment.frame;
      existing.admittedAt = Math.round(this.clock());
      // Clarify the immediate destination without minting a new route or
      // resetting method failures. This also handles free-form target prose
      // that could not positively identify a native app on the first attempt.
      existing.target = assessment.nextStep.target;
      existing.purpose = assessment.nextStep.purpose;
      existing.expectedResult = assessment.nextStep.expectedResult;
    } else if (s.adviceRoutes.length >= adviceRouteCap) return false;
    // Bound each distinct route, NOT the task's first slow-model response.
    // A later keyboard/structured route remains eligible after a failed
    // pointer proposal. These are scheduling permits, never retry permits.
    if (!existing)
      s.adviceRoutes.push({
        key,
        frame: assessment.frame,
        ...structuredClone(assessment.nextStep),
        state: "admitted",
        admittedAt: Math.round(this.clock()),
      });
    s.activeAdviceKey = key;
    this.renewInspection();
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
    return this.protocol.episodeCorrections < limit;
  }
  claimCoordinateRepair(frame) {
    const route = this.state.adviceRoutes.find(
      (r) => r.key === this.state.activeAdviceKey,
    );
    if (
      this.protocol.coordinateRepair ||
      (route && route.strategy !== "pointer") ||
      this.state.incidents.some((r) => r.pendingEffect)
    )
      return false;
    this.protocol.coordinateRepair = {
      frame,
      at: Math.round(this.clock()),
      wallTime: this.wallClock(),
    };
    this.report("coordinate-repair", { frame });
    return true;
  }
  rejectedProposal(error, frame) {
    // Invalid coordinates fail before parsed steps exist. Still record which
    // interface the planner proposed, but NEVER turn this into a dispatch,
    // method failure, or proof that the advised keyboard route was attempted.
    if (error?.code !== "coordinate-range" || !error.action) return false;
    const at = Math.round(this.clock());
    const previous = this.protocol.lastRejectedProposal;
    this.protocol.lastRejectedProposal = {
      code: error.code,
      action: error.action,
      frame,
      firstAt: previous?.firstAt ?? at,
      firstWallTime: previous?.firstWallTime ?? this.wallClock(),
      at,
      wallTime: this.wallClock(),
      count: (previous?.count || 0) + 1,
      completed: 0,
    };
    this.proposed([{ action: error.action }], frame);
    const row = this.state.adviceRoutes.find(
      (r) => r.key === this.state.activeAdviceKey,
    );
    if (row) row.rejectedProposal = { ...this.protocol.lastRejectedProposal };
    this.report("proposal-rejected", {
      frame,
      recoveryStrategy: row?.strategy,
    });
    if (
      !row ||
      !row.proposalMismatch ||
      row.corrected ||
      row.state === "attempted" ||
      (row.lastDispatch && row.lastDispatch.verification !== "verified") ||
      this.state.incidents.some((r) => r.pendingEffect)
    )
      return false;
    // This route was already admitted, but was not attempted. Correct the
    // interface once NOW rather than await the same slow advice again. This
    // consumes the route's existing correction allowance across handoffs and
    // reconstruction; it does not replenish format/action retry budgets.
    row.corrected = true;
    row.state = "admitted";
    this.renewInspection();
    this.formatPending = true;
    this.report("route-correction", { frame, recoveryStrategy: row.strategy });
    return true;
  }
  formatRetry(limit = 1) {
    if (!this.canCorrectFormat(limit)) return false;
    this.protocol.corrections++;
    this.protocol.episodeCorrections++;
    // One targeted protocol repair can run independently of a spent business
    // decision budget. It cannot reset rounds, methods or obstacle evidence.
    this.formatPending = true;
    return true;
  }
  handoffFormat(frame, evidence) {
    this.enter("protocol-format", { frame, evidence });
    this.protocol.awaitingFrame = frame;
    this.state.rounds = this.limit;
    this.handoff(frame);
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
      ...(this.protocol.lastRejectedProposal && {
        rejectedProposal: {
          ...this.protocol.lastRejectedProposal,
          elapsedMs: Math.max(
            0,
            Math.round(this.clock()) -
              this.protocol.lastRejectedProposal.firstAt,
          ),
        },
      }),
      ...(this.protocol.reviewedCorrection && {
        supervisedFormatCorrection: true,
      }),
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
      routePreparationCap,
      ...(s.waiting && { waiting: structuredClone(s.waiting) }),
      ...(s.adviceRoutes.length && {
        admittedAdvice: s.adviceRoutes
          .filter((r) => r.state !== "attempted")
          .map(({ key, ...row }) => row),
        attemptedAdvice: s.adviceRoutes
          .filter((r) => r.state === "attempted")
          .map(({ key, ...row }) => row),
        activeAdvice: s.adviceRoutes
          .filter((r) => r.key === s.activeAdviceKey)
          .map(({ key, ...row }) => row)[0],
      }),
      ...(s.waitFallbackUsed && { fallbackDecisionUsed: true }),
      ...(Number.isFinite(s.waitUntil) && {
        evidenceWaitExpired: this.clock() >= s.waitUntil,
      }),
      admissionPolicy:
        require("./keyboard-navigation").advicePolicy +
        " " +
        "An admitted, untried keyboard/structured/direct-navigation route excludes pointer input before localization. Use the existing one route correction; it does not refund method attempts. Native app preparation requires positive identity matching with activeAdvice.target; use an explicit app name rather than the overall task destination. lastDispatch preserves actual execution facts even when targetMatched:false; that does not certify the advised route, replenish decisions, or consume the intended interface. Reconcile such a receipt before one bounded correction of the same route. " +
        "App/page changes, recaptures, new frame IDs and renamed questions are not task progress and do not replenish recovery rounds. Reuse the executed prefix and retained results. A newly recorded settled dispatch failure or admitted owner resume permits one immediate decision by the main planner, without waiting for slow advice; it never permits replay of an excluded method or unknown effect. Choose a useful different method or independent unfinished work from current evidence. Follow activeAdvice's interface or establish why it is unavailable; do not substitute coordinates for keyboard-navigation or structured-ui. rejectedProposal records zero-dispatch protocol failures with monotonic and wall timestamps, not attempted desktop methods. Compare their age and the latest evidence; a delayed reply is not new progress. admittedAdvice records suggestions/reservations, not proof of execution; attemptedAdvice requires a matching dispatch receipt. Each distinct independently verified preparation of the admitted route permits a dependent decision, bounded by routePreparationCap; repeated preparation and passive waiting do not. Preparation preserves method exclusions and does not complete an obligation. When waiting, new scoped evidence can wake supervision without granting input or resetting attempts. Advice is another possible route, not required approval of an ordinary next decision; purpose/target paraphrases alone are not new strategies.",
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
    validateCurrent,
    retryFast,
    signal,
    report = () => {},
    interval = 4000,
    clock = () => performance.now(),
  }) {
    this.assess = assess;
    this.publish = publish;
    this.validateCurrent = validateCurrent;
    this.retryFast = retryFast;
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
  observe(input, { schedule = true } = {}) {
    if (this.signal.aborted || !input?.goal || !input.taskContract) return;
    const environment = input.taskContext?.snapshot?.environment;
    const surface = JSON.stringify([
      environment?.app,
      environment?.foreground?.name,
      environment?.foreground?.pid,
      environment?.foreground?.bundle,
      environment?.page?.url,
      environment?.displayId,
      environment?.displayRevision,
    ]);
    if (surface !== this.latestSurface) {
      this.latestSurface = surface;
      this.environmentRevision = (this.environmentRevision || 0) + 1;
    }
    input = { ...input, environmentRevision: this.environmentRevision };
    // Freshness follows committed state, not recapture timestamps or prose.
    // Track it even when one new milestone does not warrant another request.
    this.latestEpoch = this.epoch(input);
    if (!schedule) return;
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
  epoch(input) {
    const c = input.taskContract,
      loop = input.taskContext?.executionLoop;
    return JSON.stringify([
      input.goal.scope,
      input.goal.id,
      input.goal.revision,
      c.version,
      c.progressVersion,
      c.outputVersion,
      c.materialVersion || 0,
      // Dispatch changes the scene; merely re-reviewing the SAME receipt does
      // not. Do not discard useful rescue advice on pending/unverified churn.
      (input.taskContext?.executionCycle?.steps || [])
        .filter((row) => row.completed > 0 || row.partial)
        .map((row) => [row.id, row.completed, !!row.partial]),
      loop?.mode === "recovery"
        ? [...new Set((loop.incidents || []).map((r) => r.reason))].sort()
        : [],
      loop?.sceneEvidence?.version || 0,
      input.environmentRevision || 0,
    ]);
  }
  current(input) {
    return this.epoch(input) === this.latestEpoch;
  }
  async accept(result, input, signal) {
    signal.throwIfAborted();
    if (!this.current(input)) return false;
    if (
      this.validateCurrent &&
      !(await require("../visual-lanes").abortable(
        Promise.resolve().then(() => this.validateCurrent(input, signal)),
        signal,
      ))
    )
      return false;
    signal.throwIfAborted();
    // The native readback itself may overlap another state/goal update.
    return this.current(input) && this.publish(result, input);
  }
  drain() {
    if (this.running || !this.pending || this.signal.aborted) return;
    if (!this.current(this.pending.input)) {
      this.pending = null;
      return;
    }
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
      .then(async (result) => {
        signal.throwIfAborted();
        const accepted = await this.accept(result, input, signal);
        review.state = accepted ? "completed" : "discarded";
        this.report(review.state, {
          frame: input.frame,
        });
      })
      .catch(async (error) => {
        if (
          !this.signal.aborted &&
          !this.current(input) &&
          !(this.pending && this.current(this.pending.input))
        ) {
          review.state = "discarded";
          this.report(review.state, { frame: input.frame });
          return; // A stale failure cannot buy a fallback of obsolete advice.
        }
        if (!this.signal.aborted && this.retryFast?.(error)) {
          // A separate bounded request, NOT an extension of the timed-out
          // request and NOT a rolling queue join. Use the newest coalesced
          // snapshot of this same goal when available. Results remain advisory.
          const pending = this.pending;
          const current = pending?.input;
          const sameGoal =
            current &&
            ["scope", "id", "revision"].every(
              (key) => current.goal[key] === input.goal[key],
            );
          const fresh = sameGoal ? current : input;
          if (sameGoal) {
            this.pending = null;
            this.lastKey = pending.key;
          }
          const retryBudgetMs =
            require("../model-timeouts").visualMs(6000) + 1000;
          const retrySignal = AbortSignal.any([
            this.signal,
            AbortSignal.timeout(retryBudgetMs),
          ]);
          review.frame = fresh.frame;
          review.state = "review-fallback";
          this.report("review-fallback", {
            frame: fresh.frame,
            reviewBudgetMs: retryBudgetMs,
          });
          try {
            const result = await require("../visual-lanes").abortable(
              Promise.resolve().then(() => {
                retrySignal.throwIfAborted();
                return this.assess({
                  ...fresh,
                  purpose: "supervision",
                  fastRecovery: true,
                  signal: retrySignal,
                });
              }),
              retrySignal,
            );
            retrySignal.throwIfAborted();
            review.state = (await this.accept(result, fresh, retrySignal))
              ? "completed"
              : "discarded";
            this.report(review.state, { frame: fresh.frame });
            return;
          } catch {} // No recursive request and no replay of any input.
        }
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
