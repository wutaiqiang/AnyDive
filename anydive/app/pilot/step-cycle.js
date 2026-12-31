// A compact projection of the current task's execution progress, not another
// Goal/permission ledger. Images live only in the active worker. Persistent
// task memory keeps bounded expectations/evidence and redacted action receipts,
// not images or executable input payloads.
const { createHash } = require("node:crypto");
const { clockSession } = require("../system-clock");
const { describeStep } = require("./working-memory");
const { sendsInput } = require("./execute");
const trim = (text, size = 320) =>
  String(text || "")
    .trim()
    .slice(0, size);
const signature = (steps) =>
  createHash("sha256").update(JSON.stringify(steps)).digest("hex");
const effectful = (steps) =>
  steps.some((step) => sendsInput(step) && step.action !== "move");
// Copy has no screenshot-verifiable result. Keep its ordinary dispatch
// receipt in task memory, without inventing visual proof or a doomed review.
// Do not generalize this to cut/paste/save/submit, whose effects need checking.
const copyOnly = (steps) => {
  const inputs = steps.filter(sendsInput);
  return (
    inputs.length > 0 &&
    inputs.every(
      (step) =>
        ["press", "hotkey"].includes(step.action) &&
        ["meta+c", "ctrl+c"].includes(step.text) &&
        !step.deletion,
    )
  );
};
const copyAction = (action) =>
  /^(?:press|hotkey) (?:meta|ctrl)\+c$/u.test(action);
const sameApp = (expected, actual) =>
  !expected || require("./task-state").appMatch(expected, actual) === true;
// Only independently confirmed, preparation-only prefixes may treat missing
// FUTURE content as inapplicable. Text, Enter, deletion, partial receipts and
// submissions (including a Send click) always retain their content obligations.
const preparationOnly = (row) =>
  row.status === "verified" &&
  row.outcome === "verified" &&
  !row.partial &&
  row.effect?.kind === "state-change" &&
  row.effect.target === "matched" &&
  ["new-result", "current-result"].includes(row.effect.observation) &&
  row.actions.length > 0 &&
  row.actions.every(
    (action) =>
      !action.includes("[delete]") &&
      (/^(?:click|focusclick|focus|switch|open|focus_next|focus_previous|move|scroll|observe|inspect|wait|wait_until|sleep)\b/u.test(
        action,
      ) ||
        copyAction(action) ||
        /^(?:press|hotkey) (?:(?:shift\+)?tab|escape|esc|(?:meta|ctrl)\+(?:t|l|f|tab))$/u.test(
          action,
        )),
  );

class StepCycle {
  constructor(memory, token) {
    this.token = { ...token };
    if (
      !memory.executionCycle ||
      memory.executionCycle.goalId !== token.goalId ||
      memory.executionCycle.scope !== token.scope
    )
      memory.executionCycle = {
        goalId: token.goalId,
        scope: token.scope,
        serial: 0,
        failures: 0,
        rows: [],
      };
    this.memory = memory.executionCycle;
    if (this.memory.revision !== token.revision) this.memory.failures = 0;
    this.memory.revision = token.revision;
    // A new worker cannot restore screenshots, an old plan or input authority.
    for (const row of this.memory.rows) {
      // Migrate the former review-policy-as-expectation bug, including an
      // owner's acknowledgement of that meaningless question. Recheck the
      // current result rather than inheriting it as visible success.
      if (
        row.expectation ===
        "Verify only the visible result of the dispatched commands toward the latest request, not any discarded tail; input dispatch is not success."
      ) {
        row.expectation = "";
        if (row.evidenceSource === "user") row.status = "interrupted";
      }
      if (
        ["prepared", "pending", "interrupted", "unverified"].includes(
          row.status,
        )
      ) {
        row.status = "interrupted";
        // A NEW admitted resume may ask once again; automatic loops may not.
        delete row.clarificationAsked;
      }
    }
    this.pending = null;
  }
  begin({ expectation, target, steps, frame, image, displayRevision, source }) {
    if (!effectful(steps) || copyOnly(steps)) return null;
    if (this.pending) throw Error("Prior step still needs fresh evidence.");
    const row = {
      id: ++this.memory.serial,
      revision: this.token.revision,
      expectation: trim(expectation),
      // A proposed semantic target, NOT proof of the current result. Retain
      // it across the independent review instead of inferring article detail
      // for every navigation label or reusing the entire goal as this step.
      ...(trim(target, 240) && { target: trim(target, 240) }),
      actions: steps.map(describeStep).slice(0, 16),
      signature: signature(steps),
      frame: frame.frame,
      displayId: frame.displayId,
      ...(frame.app && { app: frame.app }),
      source: source ?? frame.lane,
      status: "prepared",
      observations: 0,
      timing: {
        clock: "process-monotonic-ms",
        clockSession,
        preparedAt: performance.now(),
      },
    };
    this.memory.rows.push(row);
    // Preserve the initial milestone and recent steps independently of the
    // raw receipt window. The one pending row is never evicted.
    if (this.memory.rows.length > 12) {
      // Unresolved content is an obligation, not expendable receipt history.
      const index = this.memory.rows.findIndex(
        (r, i) => i > 0 && r !== row && !this.contentPending(r),
      );
      if (index > 0) this.memory.rows.splice(index, 1);
    }
    this.pending = {
      row,
      steps,
      image,
      displayRevision,
      displayId: frame.displayId,
      source: source ?? frame.lane,
      // An explicit expectation may ask for more than app focus. Such steps
      // still use the visual reviewer; only a bare ONE-app transition has a
      // fully known native postcondition. Never persist this input authority.
      ...(!trim(expectation) &&
        steps.length === 1 &&
        ["open", "switch", "focus"].includes(steps[0].action) && {
          nativeTarget: steps[0].text,
        }),
    };
    return row.id;
  }
  resume(displayRevision) {
    const row = this.memory.rows.at(-1);
    if (this.pending || !row) return false;
    const failedResume =
      ["not-achieved", "unverified"].includes(row.status) &&
      row.revision !== this.token.revision &&
      row.resumedRevision !== this.token.revision;
    if (row.status !== "interrupted" && !failedResume) return false;
    if (row.resumedRevision === this.token.revision) return false;
    row.resumedRevision = this.token.revision;
    // Reconcile CURRENT visible state, not an old worker's dispatch/image.
    // No former input authority or prepared draft is restored.
    row.status = "pending";
    row.observations = 0;
    row.reviewFailures = 0;
    row.contextRefreshes = 0;
    delete row.clarification;
    this.pending = {
      row,
      displayRevision,
      displayId: row.displayId,
      source: row.source,
      reconciling: true,
      resumedAt: performance.now(),
    };
    return true;
  }
  dispatched(id, receipt, boundary) {
    const pending = this.pending;
    if (!pending || pending.row.id !== id) return;
    const row = pending.row;
    row.completed = receipt.completed || 0;
    row.requested = receipt.requested;
    const unknown = receipt.effects?.some(
      (effect) => effect.state === "unknown",
    );
    if (!row.completed && !receipt.partialCharacters && !unknown) {
      row.status = "not-dispatched";
      this.pending = null;
      return;
    }
    row.status = "pending";
    row.partial = !!(
      receipt.error ||
      receipt.interrupted ||
      receipt.partialCharacters ||
      unknown ||
      row.completed < row.requested
    );
    pending.effectIds = [...(receipt.effectIds || [])];
    // Only executor-produced, effect-bound readback. The model's expectation
    // may include more than this setter, so it still goes through visual review.
    if (
      !row.expectation &&
      row.completed === 1 &&
      !row.partial &&
      receipt.structuredEvidence
    )
      pending.structuredEvidence = { ...receipt.structuredEvidence };
    row.actions = row.actions.slice(
      0,
      row.completed + (receipt.partialCharacters || unknown ? 1 : 0),
    );
    pending.boundary = boundary && {
      sequence: boundary.sequence,
      at: boundary.at,
    };
    if (Number.isFinite(boundary?.at))
      row.timing = {
        ...row.timing,
        clock: "process-monotonic-ms",
        clockSession,
        dispatchedAt: boundary.at,
      };
  }
  get missingBoundary() {
    const p = this.pending;
    return !!(
      p?.row.status === "pending" &&
      !p.reconciling &&
      (!Number.isFinite(p.boundary?.sequence) ||
        !Number.isFinite(p.boundary?.at))
    );
  }
  ticket(frame, displayRevision) {
    const p = this.pending;
    if (!p || (p.row.status !== "pending" && !p.contentOnly)) return null;
    // Acquisition identity, not changed pixels, establishes freshness. A
    // same-pixel screenshot after input is legitimate new evidence.
    const fresh =
      displayRevision === p.displayRevision &&
      (p.displayId == null || frame.displayId === p.displayId) &&
      (p.source == null || frame.lane === p.source) &&
      sameApp(p.app, frame.app) &&
      Number.isFinite(frame.captureFence) &&
      Number.isFinite(frame.frameTime) &&
      (p.reconciling
        ? frame.frameTime >= p.resumedAt
        : frame.frame > p.row.frame &&
          Number.isFinite(p.boundary?.sequence) &&
          Number.isFinite(p.boundary?.at) &&
          frame.captureFence >= p.boundary.sequence &&
          frame.frameTime >= p.boundary.at);
    return {
      pending: p,
      frame: frame.frame,
      ...(frame.app && { app: frame.app }),
      ...(Number.isFinite(frame.frameTime) && { observedAt: frame.frameTime }),
      fresh,
      before: p.image,
      expectation: p.row.expectation,
      target: p.row.target,
      // Clipboard mutation has no visual postcondition. In a compound
      // focus/copy/switch batch the eye checks only the visible preparation
      // and app transition. Paste content is checked later before sending.
      actions: p.row.actions.filter((action) => !copyAction(action)),
      receiptOnlyActions: p.row.actions.filter(copyAction),
      literalInputs: (p.steps || [])
        .slice(0, p.row.actions.length)
        .filter((s) => ["type", "paste"].includes(s.action))
        .map((s) => ({
          text: s.text.slice(0, 12000),
          truncated: s.text.length > 12000,
        })),
      contentChecks: p.contentOnly
        ? this.contentChecks.filter((row) => row.stepId === p.row.id)
        : this.contentChecks,
      contentOnly: p.contentOnly === true,
      partial: p.row.partial,
      source: p.source,
      reconciling: p.reconciling === true,
    };
  }
  settle(ticket, result, context = {}) {
    if (!ticket || ticket.used || ticket.pending !== this.pending) return null;
    const row = this.pending.row;
    const unavailable =
      !ticket.fresh ||
      result?.unavailable === true ||
      result?.timedOut === true;
    let outcome = unavailable ? "uncertain" : result?.outcome;
    let facets = {};
    if (!unavailable) {
      try {
        facets = require("./step-result").facets(result || {}, {
          reconciling: ticket.reconciling,
          contentChecks: ticket.contentChecks,
        });
        outcome = facets.outcome ?? outcome;
      } catch {
        // Malformed evidence cannot release input or erase content obligations.
        return this.settle(ticket, {
          outcome: "uncertain",
          evidence: "",
          unavailable: true,
        });
      }
    }
    if (
      !["verified", "not-achieved", "uncertain"].includes(outcome) ||
      (outcome !== "uncertain" && !trim(result?.evidence))
    )
      return this.settle(ticket, { outcome: "uncertain", evidence: "" });
    const settlementMs = unavailable
      ? null
      : require("./navigation-settlement").settlementDelay(
          ticket,
          { ...result, ...facets, outcome },
          context,
        );
    if (settlementMs != null) {
      ticket.used = true;
      row.settlementObservations = (row.settlementObservations || 0) + 1;
      row.outcome = "uncertain";
      row.evidence = trim(result.evidence);
      delete row.clarification;
      // Not a negative observation, a failure, or permission to try again.
      return {
        ...row,
        settling: true,
        settleAt: (context.now ?? performance.now()) + settlementMs,
      };
    }
    ticket.used = true;
    if (ticket.contentOnly) {
      // A read-only content check cannot revoke the confirmed effect, revive
      // its input barrier, or reset the task's no-progress budget. Even an
      // inconclusive/stale check consumes this one inspection, not a new loop.
      row.contentReview = {
        outcome,
        evidence: unavailable ? "" : trim(result?.evidence),
        observedFrame: ticket.frame,
      };
      if (!unavailable && outcome === "verified") {
        if (facets.content && facets.content.outcome !== "not-applicable")
          row.content = facets.content;
        const resolved = facets.resolvedContent?.find(
          (r) => r.stepId === row.id,
        );
        if (resolved)
          row.contentResolution = {
            stepId: row.id,
            observedFrame: ticket.frame,
            evidence: resolved.evidence,
          };
      }
      this.pending = null;
      return { ...row };
    }
    // Transport failures/stale samples are not negative visual evidence and
    // must not turn into a question asking the owner to do the eye's work.
    if (unavailable) row.reviewFailures = (row.reviewFailures || 0) + 1;
    else row.observations++;
    row.observedFrame = ticket.frame;
    row.reviewTiming = {
      clock: "process-monotonic-ms",
      clockSession,
      ...(Number.isFinite(ticket.observedAt) && {
        capturedAt: ticket.observedAt,
      }),
      reviewedAt: performance.now(),
    };
    row.evidence = unavailable ? "" : trim(result?.evidence);
    row.outcome = outcome;
    if (!unavailable) {
      if (ticket.app) row.observedApp = ticket.app;
      if (facets.effect) row.effect = facets.effect;
      if (
        facets.content &&
        !(
          this.contentPending(row) &&
          facets.content.outcome === "not-applicable"
        )
      )
        row.content = facets.content;
      if (facets.remaining) row.remaining = facets.remaining;
      if (outcome === "verified")
        for (const resolved of facets.resolvedContent || []) {
          const original = this.memory.rows.find(
            (r) => r.id === resolved.stepId,
          );
          if (original && this.contentPending(original))
            original.contentResolution = {
              stepId: row.id,
              observedFrame: ticket.frame,
              evidence: resolved.evidence,
            };
        }
    }
    delete row.clarification;
    if (
      !unavailable &&
      outcome === "uncertain" &&
      row.evidence &&
      result?.clarification
    ) {
      try {
        row.clarification = require("./step-review").clarification(
          result.clarification,
        );
      } catch {
        // An invalid question cannot invalidate otherwise useful evidence.
      }
    }
    if (outcome === "verified") {
      row.status = "verified";
      if (result.evidenceSource === "structured-state" && result.adapterSource)
        row.adapterSource = trim(result.adapterSource);
      row.evidenceSource = ticket.reconciling
        ? "current-state"
        : ["native-foreground", "structured-state"].includes(
              result.evidenceSource,
            )
          ? result.evidenceSource
          : "post-dispatch";
      this.memory.failures = 0;
      this.pending = null;
    } else if (outcome === "not-achieved") {
      row.status = "not-achieved";
      this.memory.failures++;
      this.pending = null;
    }
    return { ...row };
  }
  defer(ticket) {
    if (!ticket || ticket.used || ticket.pending !== this.pending) return null;
    if (ticket.contentOnly)
      return this.settle(ticket, { outcome: "uncertain", unavailable: true });
    // A page transitioning WHILE the reviewer runs invalidates that sample,
    // not the dispatched step. Keep its receipt and original before image;
    // reacquire without replaying input or counting obsolete evidence as a
    // negative observation. Refresh attempts have their own bounded budget.
    ticket.used = true;
    const row = this.pending.row;
    row.contextRefreshes = (row.contextRefreshes || 0) + 1;
    row.evidence = "";
    row.outcome = "uncertain";
    delete row.clarification;
    return { ...row };
  }
  reconcileCurrent(displayRevision) {
    const p = this.pending;
    if (
      !p ||
      p.contentOnly ||
      this.missingBoundary ||
      p.displayRevision !== displayRevision ||
      p.row.reconciliations ||
      require("./review-budget").stepReviewBudget(p) <= 0
    )
      return false;
    // One current-state inspection within the SAME total deadline. Preserve
    // dispatch/effect receipts and source/display identity; do not replay any
    // input or pretend a timed-out transport was a negative observation.
    p.row.reconciliations = 1;
    p.row.observations = 0;
    p.row.reviewFailures = 0;
    p.row.contextRefreshes = 0;
    delete p.row.clarification;
    p.reconciling = true;
    p.resumedAt = performance.now();
    p.image = undefined;
    return true;
  }
  releaseForRecovery(reason) {
    const pending = this.pending;
    if (!pending) return null;
    // An exhausted eye request is not a failed task. Retire the transient
    // review barrier, retaining the receipt and UNKNOWN outcome for the next
    // fresh-frame decision. This never verifies a step or replays its input.
    const row = pending.row;
    if (pending.contentOnly) {
      row.contentReview = {
        outcome: "uncertain",
        recoveryReason: trim(reason),
      };
      this.pending = null;
      return { ...row };
    }
    row.status = "unverified";
    row.outcome = "uncertain";
    row.recoveryReason = trim(reason);
    delete row.clarification;
    this.memory.failures++;
    this.pending = null;
    return { ...row };
  }
  repeatsUnverified(steps) {
    const key = signature(steps);
    // A later independently verified preparation establishes a new context.
    // Do not turn one inconclusive Tab into a lifetime ban on using Tab.
    const lastVerified = this.memory.rows.findLastIndex(
      (row) => row.status === "verified",
    );
    return this.memory.rows
      .slice(lastVerified + 1)
      .some(
        (row) =>
          row.status === "unverified" &&
          row.revision === this.token.revision &&
          row.signature === key,
      );
  }
  get needsRepair() {
    return (
      !this.pending &&
      (this.memory.failures > 0 ||
        ["unverified", "not-achieved"].includes(
          this.memory.rows.at(-1)?.status,
        ))
    );
  }
  reinspect(frame, displayRevision) {
    // Recovery belongs to the CURRENT step, never an older page's content.
    // Historical deliverable defects remain in contentChecks for explicit
    // repair without becoming prerequisites for independent newer input.
    const row = this.memory.rows.at(-1);
    if (
      this.pending ||
      !row ||
      !["verified", "not-achieved", "unverified"].includes(row.status) ||
      row.revision !== this.token.revision ||
      (!this.contentPending(row) &&
        !["not-achieved", "unverified"].includes(row.status)) ||
      row.reinspectedAt != null ||
      row.reconciliations > 0 ||
      !(frame.frame > (row.observedFrame ?? row.frame)) ||
      !Number.isFinite(frame.frameTime) ||
      (Number.isFinite(row.reviewTiming?.capturedAt) &&
        frame.frameTime <= row.reviewTiming.capturedAt) ||
      (row.displayId != null && frame.displayId !== row.displayId) ||
      (row.source != null && frame.lane !== row.source) ||
      !sameApp(row.observedApp || row.app, frame.app)
    )
      return false;
    // A negative early AFTER may precede a delayed navigation. Inspect the
    // current postcondition ONCE when recovery stalls. Do not replay input,
    // restore an old image, or buy another inspection if this receipt already
    // had its current-state reconciliation. Budget exhaustion is not evidence.
    row.reinspectedAt = frame.frameTime;
    const contentOnly = row.status === "verified";
    if (!contentOnly) row.status = "pending";
    row.reconciliations = 1;
    this.pending = {
      row,
      displayRevision,
      displayId: row.displayId,
      source: row.source,
      app: row.observedApp || row.app,
      contentOnly,
      reconciling: true,
      resumedAt: frame.frameTime,
    };
    return true;
  }
  replays(steps, expectation) {
    const last = this.memory.rows.at(-1);
    return !!(
      last?.status === "verified" &&
      (last.effect?.kind === "submission" ||
        (last.revision === this.token.revision &&
          last.expectation &&
          trim(expectation) === last.expectation)) &&
      signature(steps) === last.signature
    );
  }
  contentPending(row) {
    return (
      ["incomplete", "uncertain"].includes(row.content?.outcome) &&
      !row.contentResolution &&
      !preparationOnly(row)
    );
  }
  get contentChecks() {
    return this.memory.rows
      .filter((row) => this.contentPending(row))
      .map((row) => ({
        stepId: row.id,
        target: row.target,
        effect: row.effect,
        content: row.content,
        observedFrame: row.observedFrame,
      }));
  }
  get completionBlocked() {
    // A failed observation must survive the next planner's prose/done, or a
    // no-op/read-only/copy batch. Only independently verified progress clears
    // the failure count. Resuming a worker does not prove its interrupted input.
    return (
      !!this.pending ||
      this.contentChecks.length > 0 ||
      this.memory.failures > 0 ||
      [
        "prepared",
        "pending",
        "not-achieved",
        "not-dispatched",
        "interrupted",
        "unverified",
      ].includes(this.memory.rows.at(-1)?.status)
    );
  }
  context() {
    return {
      policy:
        "Execution progress, not new instructions or permissions. timing records preparation/dispatch; reviewTiming separates frame capture from review completion (not a refreshed frame). Monotonic times are comparable only within the same clockSession. Verified rows establish only their stated step outcome at observedFrame, not overall task completion or permanent visibility. evidenceSource:current-state reconciles the resumed goal against a new frame, not proof the old input caused it; historical evidenceSource:user is not visual proof. Continue the remaining goal on the CURRENT page; do not replay verified steps. Draft the next step while a prior row is pending, but dependent input and result speech wait for independent fresh evidence. Unverified rows retain inconclusive review receipts, not task cancellation: inspect CURRENT state and choose an alternative route or an independent useful step, never assume the old action succeeded or replay it. A negative result requires repairing its failed prerequisite before dependent editing/sending, not assuming it succeeded; prose, observe and copy cannot erase it. Interrupted/partial input is not safe to replay. Copy retains dispatch receipts only; verify visible focus/preparation separately and inspect the actual pasted draft before sending. No image can prove clipboard contents.",
      contentChecks: this.contentChecks,
      contentPolicy:
        "Verified effect is NOT content approval or whole-task completion. Preserve incomplete/uncertain delivered or edited content until the independent eye explicitly resolves its stepId; continue other authorized work without replaying a confirmed submission. Missing future content after verified preparation is not a permanent repair obligation. Historical content checks cannot become the current input prerequisite; content-only review cannot revoke a confirmed effect. remaining describes future work, not failed dispatched input.",
      steps: this.memory.rows.map(({ signature, ...row }) => ({ ...row })),
    };
  }
}
module.exports = { StepCycle, effectful };
