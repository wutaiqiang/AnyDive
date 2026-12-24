// Explicit goal state for the voice/text instruction pipeline.
//
// Every utterance becomes a goal operation (start, continue, modify,
// interrupt, cancel, question, ignore or uncertain). The state is included in
// the planner checkpoint so the model knows which objective is active, how
// many times it was revised and which mis-steps must be undone before the
// goal can complete.
const { excerpt } = require("./memory");

class GoalState {
  constructor({ clock = () => performance.now() } = {}) {
    this.clock = clock;
    this.count = 0;
    this.reset();
  }
  reset() {
    this.id = 0;
    this.revision = 0;
    this.status = "idle";
    this.source = "";
    this.objective = "";
    this.original = "";
    this.createdAt = 0;
    this.updatedAt = 0;
    this.pausedAt = 0;
    this.endedAt = 0;
    this.lastOperation = "";
    this.uncertain = false;
    this.pendingQuestion = null;
    this.repairs = [];
    this.events = [];
    return this;
  }
  note(operation) {
    this.lastOperation = operation;
    this.updatedAt = this.clock();
    this.events.push({ operation, at: this.updatedAt });
    if (this.events.length > 12) this.events.shift();
  }
  start(text, { source = "text" } = {}) {
    const objective = String(text || "").trim();
    this.reset();
    this.id = ++this.count;
    this.status = objective ? "active" : "idle";
    this.source = source;
    this.objective = objective;
    this.original = objective;
    if (objective) {
      this.revision = 1;
      this.createdAt = this.clock();
    }
    this.note("start");
    return this;
  }
  modify(text) {
    const objective = String(text || "").trim();
    if (!objective) return this;
    if (!this.objective) return this.start(objective, { source: this.source });
    this.revision += 1;
    this.objective = objective;
    this.status = "active";
    this.pausedAt = 0;
    this.uncertain = false;
    this.note("modify");
    return this;
  }
  pause() {
    if (!this.objective) return this;
    if (this.status !== "paused") this.pausedAt = this.clock();
    this.status = "paused";
    this.note("interrupt");
    return this;
  }
  resume(text = "") {
    if (!this.objective) {
      if (!text) return this;
      this.start(text, { source: this.source || "text" });
    }
    this.status = "active";
    this.pausedAt = 0;
    this.uncertain = false;
    this.note("continue");
    return this;
  }
  complete() {
    if (!this.objective) return this;
    this.status = "completed";
    this.pausedAt = 0;
    this.endedAt = this.clock();
    this.note("complete");
    return this;
  }
  cancel() {
    if (!this.objective) return this;
    this.status = "cancelled";
    this.pausedAt = 0;
    this.endedAt = this.clock();
    this.note("cancel");
    return this;
  }
  // Project the Harness goal ledger into the compatibility view used by the
  // existing planner protocol. Repairs and local evidence are preserved.
  sync(goal) {
    if (!goal) return this;
    if (Number.isSafeInteger(goal.id) && goal.id !== this.id) this.reset();
    if (Number.isSafeInteger(goal.id)) {
      this.id = goal.id;
      this.count = Math.max(this.count, goal.id);
    }
    if (Number.isSafeInteger(goal.revision)) this.revision = goal.revision;
    if (goal.status) this.status = goal.status;
    if (typeof goal.source === "string") this.source = goal.source;
    if (typeof goal.objective === "string") this.objective = goal.objective;
    if (typeof goal.original === "string")
      this.original = goal.original || this.objective;
    if (Number.isFinite(goal.createdAt)) this.createdAt = goal.createdAt;
    if (Number.isFinite(goal.updatedAt)) this.updatedAt = goal.updatedAt;
    if (Number.isFinite(goal.pausedAt)) this.pausedAt = goal.pausedAt;
    if (Number.isFinite(goal.endedAt)) this.endedAt = goal.endedAt;
    this.pendingQuestion = goal.pendingQuestion
      ? { ...goal.pendingQuestion }
      : null;
    if (Array.isArray(goal.blockers))
      this.repairs = goal.blockers
        .filter((row) => row.kind === "repair")
        .map((row) => ({ ...row }));
    return this;
  }
  // Record a mis-step that must be undone before the goal can complete, for
  // example an open/switch that landed on a different app.
  repair({ expected = "", actual = "", frame = null } = {}) {
    if (!this.objective) return null;
    const wrong = excerpt(String(actual || ""), 80);
    const want = excerpt(String(expected || ""), 80);
    if (!wrong && !want) return null;
    const existing = this.repairs.find(
      (row) => !row.resolved && row.actual === wrong && row.expected === want,
    );
    if (existing) return existing;
    const row = {
      expected: want,
      actual: wrong,
      frame,
      resolved: false,
      at: this.clock(),
    };
    this.repairs.push(row);
    if (this.repairs.length > 4) this.repairs.shift();
    this.note("repair");
    return row;
  }
  resolveRepair() {
    for (let i = this.repairs.length - 1; i >= 0; i--)
      if (!this.repairs[i].resolved) {
        this.repairs[i].resolved = true;
        return true;
      }
    return false;
  }
  isFreshPause(now = this.clock(), windowMs = 120000) {
    return (
      this.status === "paused" &&
      this.pausedAt > 0 &&
      now - this.pausedAt <= windowMs
    );
  }
  context() {
    if (!this.objective || this.status === "cancelled") return null;
    const repairs = this.repairs.filter((row) => !row.resolved).slice(-2);
    // Keep the per-request checkpoint small. The goal text and every user
    // update already travel in `request`; only actionable state (open repairs
    // or an unresolved question) needs to be added here.
    if (!repairs.length && !this.uncertain && !this.pendingQuestion)
      return null;
    return {
      status: this.status,
      revision: this.revision,
      ...(this.uncertain && { uncertain: true }),
      ...(this.pendingQuestion && {
        pendingQuestion: this.pendingQuestion,
      }),
      ...(repairs.length && { repairs }),
    };
  }
  snapshot() {
    return {
      id: this.id,
      revision: this.revision,
      status: this.status,
      source: this.source,
      objective: this.objective,
      original: this.original,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
      pausedAt: this.pausedAt,
      endedAt: this.endedAt,
      lastOperation: this.lastOperation,
      uncertain: this.uncertain,
      pendingQuestion: this.pendingQuestion
        ? { ...this.pendingQuestion }
        : null,
      repairs: this.repairs.map((row) => ({ ...row })),
    };
  }
  restore(snapshot) {
    this.reset();
    if (!snapshot || typeof snapshot !== "object") return this;
    this.id = Number.isSafeInteger(snapshot.id) ? snapshot.id : 0;
    this.count = Math.max(this.count, this.id);
    this.revision = Number.isSafeInteger(snapshot.revision)
      ? snapshot.revision
      : 0;
    this.status = [
      "idle",
      "active",
      "paused",
      "completed",
      "cancelled",
    ].includes(snapshot.status)
      ? snapshot.status
      : "idle";
    this.source = snapshot.source || "";
    this.objective = snapshot.objective || "";
    this.original = snapshot.original || this.objective;
    this.createdAt = snapshot.createdAt || 0;
    this.updatedAt = snapshot.updatedAt || 0;
    this.pausedAt = snapshot.pausedAt || 0;
    this.endedAt = snapshot.endedAt || 0;
    this.lastOperation = snapshot.lastOperation || "";
    this.uncertain = snapshot.uncertain === true;
    this.pendingQuestion =
      snapshot.pendingQuestion && typeof snapshot.pendingQuestion === "object"
        ? { ...snapshot.pendingQuestion }
        : null;
    this.repairs = Array.isArray(snapshot.repairs)
      ? snapshot.repairs.map((row) => ({ ...row }))
      : [];
    return this;
  }
}

// Interpret a spoken or typed reply to the goal confirmation question.
function interpretGoalReply(reply) {
  const value = String(reply || "").trim();
  if (!value) return "new";
  const compact = value.replace(/[\s\p{P}\p{S}]+/gu, "").toLowerCase();
  if (/^(?:1|一|第一个)$/u.test(compact)) return "merge";
  if (/^(?:2|二|第二个)$/u.test(compact)) return "stack";
  if (/^(?:3|三|第三个)$/u.test(compact)) return "new";
  if (/^(?:4|四|第四个)$/u.test(compact)) return "continue";
  if (
    /(?:先做新|先执行新|先执行这个|先做这个|先做这个再|做完再|然后回到|再回原任务|回头再|稍后再|之后再|later|afterthat|firstthen|stack)/u.test(
      compact,
    )
  )
    return "stack";
  if (
    /^(?:继续|继续原任务|继续原来的?(?:任务)?|原任务|接着|接着做|继续执行|continue|resume|keepgoing|originaltask)/u.test(
      compact,
    )
  )
    return "continue";
  if (
    /^(?:取消|取消任务|不用了|算了|停止|不做了|放弃|cancel|stop|abort)/u.test(
      compact,
    )
  )
    return "cancel";
  if (
    /(?:合并|加到原任务|合在一起|修改原任务|在原任务上|merge|modify|addto)/u.test(
      compact,
    )
  )
    return "merge";
  if (
    /^(?:改为|改成|替换|换|新任务|新的?|重新|切换|直接做这个|change|new|replace)/u.test(
      compact,
    )
  )
    return "new";
  return "new-text";
}

module.exports = { GoalState, interpretGoalReply };
