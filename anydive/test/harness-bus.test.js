const { test } = require("node:test");
const assert = require("node:assert/strict");
const { HarnessBus, LANES } = require("../app/harness/bus");

test("intents advance revisions and abort superseded work", () => {
  const bus = new HarnessBus();
  const first = bus.intent("选第一个", { source: "voice" });
  assert.equal(first.revision, 1);
  const firstSignal = first.controller.signal;
  const second = bus.intent("不，选第二个", { source: "voice" });
  assert.equal(second.revision, 2);
  assert.equal(firstSignal.aborted, true);
  assert.equal(second.controller.signal.aborted, false);
  assert.equal(bus.revision(), 2);
  assert.equal(bus.isCurrent(1), false);
  assert.equal(bus.isCurrent(2), true);
  assert.equal(bus.stale(1), true);
  assert.equal(bus.stale(2), false);
});

test("published events carry lane, intent and revision; wildcards match", async () => {
  const bus = new HarnessBus({ clock: () => 42 });
  const seen = [];
  bus.on("asr.final", (event) => seen.push(["final", event]));
  bus.on("asr.*", (event) => seen.push(["wild", event.type]));
  bus.on("*", (event) => seen.push(["any", event.type]));
  const intent = bus.intent("打开微信");
  const event = await bus.publish(
    "asr.final",
    { text: "打开微信" },
    { lane: "P0", source: "voice" },
  );
  assert.equal(event.lane, "P0");
  assert.equal(event.revision, intent.revision);
  assert.equal(event.intentId, intent.id);
  assert.equal(event.ts, 42);
  assert.deepEqual(seen, [
    ["final", event],
    ["wild", "asr.final"],
    ["any", "asr.final"],
  ]);
  assert.equal(LANES.P0 < LANES.P3, true);
});

test("cancel aborts the live intent and budget bounds a deadline", async () => {
  const bus = new HarnessBus();
  const intent = bus.intent("执行任务");
  bus.cancel("stop");
  assert.equal(intent.controller.signal.aborted, true);
  assert.equal(bus.revision(), 0);
  const budget = bus.budget(20);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(budget.signal.aborted, true);
  budget.close();
});

test("cancel and reset never revive a delayed intent revision", () => {
  const bus = new HarnessBus();
  const first = bus.intent("打开微信");
  bus.cancel("stop");
  const second = bus.intent("打开知乎");
  assert(second.revision > first.revision);
  assert.equal(bus.isCurrent(first.revision), false);
  bus.reset();
  const third = bus.intent("打开地图");
  assert(third.revision > second.revision);
  assert.equal(bus.stale(second.revision), true);
});

test("call plans, questions and memory stay in their own scope", () => {
  const bus = new HarnessBus();
  const intent = bus.intent("桌面任务");
  const desktop = bus.beginGoal("打开微信");
  const scope = "call:1:guest";
  const call = bus.beginGoal("规划周末活动", { scope });
  assert.equal(intent.goalId, desktop.id);
  bus.setGoalPlan("先确认地点", { scope });
  bus.rememberGoal("只考虑室内活动", { scope, kind: "constraint" });
  bus.setGoalQuestion(
    { text: "选哪个地点？", options: ["甲", "乙"] },
    { scope },
  );
  assert.equal(bus.goal(call.id).pendingQuestion.text, "选哪个地点？");
  assert.equal(bus.goal(desktop.id).pendingQuestion, null);
  assert.equal(bus.goal(desktop.id).plan, null);
  assert.deepEqual(bus.goal(desktop.id).constraints, []);
  assert.deepEqual(bus.goal(call.id).constraints, ["只考虑室内活动"]);
  for (const event of bus.log.filter((row) => row.goalId === call.id)) {
    assert.equal(event.scope, scope);
    assert.equal(event.payload.scope, scope);
    assert.equal(event.intentId, null);
  }
  bus.clearGoalQuestion({ scope });
  assert.equal(bus.goal(call.id).pendingQuestion, null);
  assert.equal(
    bus.setGoalQuestion("不应写入桌面", { goalId: desktop.id, scope }),
    null,
  );
});

test("goal lifecycle events retain the scope of the goal", () => {
  const bus = new HarnessBus();
  const scope = "call:2:owner";
  const intent = bus.intent("规划活动", { scope });
  bus.beginGoal("规划活动", { scope, intent });
  bus.updateGoal("只考虑室内", { scope });
  bus.pauseGoal("paused", { scope });
  bus.resumeGoal({ scope });
  bus.stackGoal("先看天气", { scope });
  bus.cancelGoal("user", { scope });
  bus.popGoal({ scope });
  bus.replaceGoal("规划另一个活动", { scope });
  bus.completeGoal("done", { scope });
  assert(bus.log.length >= 10);
  for (const event of bus.log) {
    assert.equal(event.scope, scope);
    assert.equal(event.intentId, intent.id);
  }
  assert.equal(bus.goalCurrent("desktop"), null);
  assert.equal(bus.staleGoal(1, "desktop"), true);
});

test("completion is bound to a captured goal revision and unresolved evidence", () => {
  const bus = new HarnessBus();
  bus.beginGoal("prepare the mail draft");
  const first = bus.goalToken();
  bus.blockGoal(
    "draft",
    { kind: "repair", reason: "wrong draft target", frame: 1 },
    first,
  );
  assert.equal(bus.completeGoal("done", first), null);
  assert.equal(bus.goalCurrent().status, "active");
  assert.equal(
    bus.resolveGoalBlock(
      "draft",
      { type: "model", frame: 2, detail: "done" },
      first,
    ),
    null,
  );
  bus.updateGoal("use the second recipient", {
    objective: "prepare the corrected mail draft",
  });
  const revised = bus.goalToken();
  assert.notEqual(first.revision, revised.revision);
  assert.equal(
    bus.resolveGoalBlock(
      "draft",
      { type: "observation", frame: 3, detail: "verified" },
      first,
    ),
    null,
  );
  assert.equal(bus.completeGoal("stale result", first), null);
  assert.equal(bus.setGoalPlan("old plan", first), null);
  assert.equal(bus.rememberGoal("old constraint", first), null);
  bus.resolveGoalBlock(
    "draft",
    {
      type: "observation",
      frame: 3,
      detail: "correct draft recipient is visible",
    },
    revised,
  );
  assert.equal(bus.completeGoal("draft prepared", revised).status, "completed");
  bus.replaceGoal("open the calendar");
  const next = bus.goalCurrent();
  assert.equal(bus.completeGoal("late mail result", revised), null);
  assert.deepEqual(bus.goalCurrent(), next);
});

test("recovery obligations never leak between desktop and call scopes", () => {
  const bus = new HarnessBus();
  bus.beginGoal("open mail");
  bus.beginGoal("plan a trip", { scope: "call:1:owner" });
  const desktop = bus.goalToken();
  const call = bus.goalToken("call:1:owner");
  bus.blockGoal("draft", { kind: "repair", reason: "wrong draft" }, desktop);
  assert.equal(bus.blockGoal("draft", {}, { ...call, scope: "desktop" }), null);
  assert.equal(bus.goalCurrent(call.scope).blockers.length, 0);
  assert.equal(bus.completeGoal("trip planned", call).status, "completed");
  assert.equal(bus.completeGoal("draft done", desktop), null);
});

test("questions survive pause/resume and stale answers cannot clear them", () => {
  const bus = new HarnessBus();
  bus.beginGoal("send the report");
  const token = bus.goalToken();
  bus.setGoalQuestion(
    { question: "Which address?", options: ["one", "two"] },
    token,
  );
  assert.equal(bus.goalCurrent().pendingQuestion.text, "Which address?");
  assert.equal(bus.completeGoal("done", token), null);
  bus.pauseGoal();
  bus.resumeGoal();
  assert.equal(bus.clearGoalQuestion(token), null);
  const current = bus.goalToken();
  assert.equal(bus.goalCurrent().pendingQuestion.text, "Which address?");
  bus.clearGoalQuestion(current);
  assert.equal(bus.completeGoal("verified", current).status, "completed");
});

test("goal snapshots cannot mutate the ledger and cancelled goals cannot complete", () => {
  const bus = new HarnessBus();
  bus.beginGoal("prepare a draft");
  const token = bus.goalToken();
  bus.setGoalPlan({ steps: [{ text: "verify recipient", status: "pending" }] });
  bus.setGoalQuestion(
    { question: "Which contact?", options: ["one", "two"] },
    token,
  );
  bus.blockGoal("draft", { reason: "verify recipient" }, token);
  const view = bus.goalCurrent();
  view.plan.steps[0].text = "corrupted";
  view.pendingQuestion.options.push("corrupted");
  view.blockers[0].resolved = true;
  assert.equal(bus.goalCurrent().plan.steps[0].text, "verify recipient");
  assert.deepEqual(bus.goalCurrent().pendingQuestion.options, ["one", "two"]);
  assert.equal(bus.goalCurrent().blockers[0].resolved, false);
  bus.cancelGoal();
  assert.equal(bus.completeGoal("done", token), null);
  assert.equal(bus.goalCurrent().status, "cancelled");
});

test("reopened repair obligations require fresh evidence, not a previous success", () => {
  const bus = new HarnessBus();
  bus.beginGoal("open Mail");
  const token = bus.goalToken();
  bus.blockGoal("foreground", { frame: 2 }, token);
  assert.equal(
    bus.resolveGoalBlock(
      "foreground",
      { type: "observation", frame: 1, detail: "old screen" },
      token,
    ),
    null,
  );
  bus.resolveGoalBlock(
    "foreground",
    { type: "observation", frame: 3, detail: "Mail visible" },
    token,
  );
  bus.blockGoal("foreground", { frame: 4 }, token);
  const row = bus.goalCurrent().blockers[0];
  assert.equal(row.resolved, false);
  assert.equal(row.evidence, undefined);
  assert.equal(row.resolvedAt, undefined);
  assert.equal(bus.completeGoal("done", token), null);
});

test("pausing a goal revokes in-flight writers without clearing its question or repairs", () => {
  const bus = new HarnessBus();
  bus.beginGoal("prepare a mail draft");
  const running = bus.goalToken();
  bus.setGoalQuestion(
    { question: "Which recipient?", options: ["A", "B"] },
    running,
  );
  bus.blockGoal("draft", { frame: 1, reason: "wrong recipient" }, running);
  bus.pauseGoal();
  assert(bus.goalToken().revision > running.revision);
  assert.equal(bus.setGoalPlan("late plan", running), null);
  assert.equal(bus.clearGoalQuestion(running), null);
  assert.equal(
    bus.resolveGoalBlock(
      "draft",
      { type: "observation", frame: 2, detail: "late screen" },
      running,
    ),
    null,
  );
  assert.equal(bus.completeGoal("late success", running), null);
  assert.equal(bus.goalCurrent().status, "paused");
  assert.equal(bus.goalCurrent().pendingQuestion.text, "Which recipient?");
  assert.equal(bus.goalCurrent().blockers[0].resolved, false);
});

test("stack and pop never readmit a token from an earlier lifetime of the same goal", () => {
  const bus = new HarnessBus();
  bus.beginGoal("prepare mail");
  const active = bus.goalToken();
  bus.stackGoal("first open calendar");
  bus.completeGoal("calendar visible");
  bus.popGoal();
  assert.equal(bus.goalCurrent().id, active.goalId);
  assert.equal(bus.goalCurrent().status, "paused");
  assert.equal(bus.setGoalPlan("old plan", active), null);
  assert.equal(bus.completeGoal("late mail result", active), null);
  const parked = bus.goalToken();
  bus.stackGoal("first check weather");
  bus.cancelGoal();
  bus.popGoal();
  assert.equal(bus.rememberGoal("stale note", parked), null);
  assert.equal(bus.goalCurrent().status, "paused");
});

test("terminal goals are immutable and cannot be parked or resumed", () => {
  for (const end of ["completeGoal", "cancelGoal"]) {
    const bus = new HarnessBus();
    const old = bus.beginGoal("prepare mail");
    bus[end]("finished");
    const terminal = bus.goal(old.id);
    assert.equal(bus.pauseGoal(), null);
    assert.equal(bus.resumeGoal(), null);
    assert.equal(bus.updateGoal("late update"), null);
    assert.equal(bus.cancelGoal("late cancel"), null);
    assert.deepEqual(bus.goal(old.id), terminal);
    bus.stackGoal("prepare calendar");
    assert.deepEqual(bus.goalStack(), []);
    assert.deepEqual(bus.goal(old.id), terminal);
  }
});

test("invalid replacement or stack leaves the current goal and signal untouched", () => {
  const bus = new HarnessBus();
  bus.beginGoal("prepare mail");
  const token = bus.goalToken();
  const signal = bus.goalSignal();
  assert.equal(bus.replaceGoal("  "), null);
  assert.equal(bus.stackGoal("  "), null);
  assert.equal(bus.goalCurrent().status, "active");
  assert.deepEqual(bus.goalToken(), token);
  assert.equal(signal.aborted, false);
  assert.deepEqual(bus.goalStack(), []);
});

test("history eviction does not abort another scope's live or stacked goal", () => {
  const bus = new HarnessBus({ maxGoals: 2 });
  bus.beginGoal("prepare mail");
  const desktop = bus.goalSignal();
  bus.beginGoal("call one", { scope: "call:1:owner" });
  bus.beginGoal("call two", { scope: "call:1:guest" });
  assert.equal(desktop.aborted, false);
  bus.replaceGoal("call three", { scope: "call:1:guest" });
  assert.equal(desktop.aborted, false);
  assert.equal(bus.goalCurrent().status, "active");
});

test("independent scopes do not cancel one another through the legacy current-intent alias", () => {
  const bus = new HarnessBus();
  const owner = bus.intent("continue desktop work");
  const guest = bus.intent("tell me a joke", { scope: "call:1:guest" });
  assert.equal(owner.controller.signal.aborted, false);
  assert.equal(guest.controller.signal.aborted, false);
  assert.equal(
    bus.event("task.result", {}, { scope: "desktop" }).intentId,
    owner.id,
  );
  const correction = bus.intent("use the second item");
  assert.equal(owner.controller.signal.aborted, true);
  assert.equal(guest.controller.signal.aborted, false);
  bus.cancel("guest left", { scope: "call:1:guest" });
  assert.equal(guest.controller.signal.aborted, true);
  assert.equal(correction.controller.signal.aborted, false);
  bus.cancel("stop");
  assert.equal(correction.controller.signal.aborted, true);
  assert.equal(bus.scopedIntents.size, 0);
});

test("a paused worker retires only its own question, never a newer or replacement Goal question", () => {
  const bus = new HarnessBus();
  bus.beginGoal("save draft");
  const token = bus.goalToken();
  const waiting = bus.setGoalQuestion("Where?", token).pendingQuestion;
  bus.pauseGoal();
  assert(bus.clearGoalQuestion({ ...token, questionId: waiting.id }));
  const next = bus.setGoalQuestion("New question").pendingQuestion;
  assert.equal(
    bus.clearGoalQuestion({ ...token, questionId: waiting.id }),
    null,
  );
  assert.equal(bus.goalCurrent().pendingQuestion.id, next.id);
  bus.replaceGoal("replacement");
  bus.setGoalQuestion("Replace destination?");
  assert.equal(bus.clearGoalQuestion({ ...token, questionId: next.id }), null);
});

test("assistant-side settlement restores authoritative task constraints but never its old execution token", () => {
  const bus = new HarnessBus();
  bus.beginGoal("prepare a draft");
  bus.rememberGoal("do not send", { kind: "constraint" });
  bus.pauseGoal();
  const prior = bus.goalCurrent(),
    oldToken = bus.goalToken();
  bus.intent("turn captions on");
  const checkpoint = bus.checkpointGoal();
  bus.replaceGoal("turn captions on");
  const child = bus.goalToken();
  const settled = bus.finishGoalAside("captions on", {
    checkpoint,
    token: child,
  });
  assert.equal(settled.id, prior.id);
  assert.equal(settled.status, "paused");
  assert.equal(settled.objective, prior.objective);
  assert.deepEqual(settled.constraints, ["do not send"]);
  assert(settled.revision > oldToken.revision);
  assert.equal(bus.goal(child.goalId).status, "completed");
  assert.equal(bus.updateGoal("late write", oldToken), null);
  assert.equal(
    bus.finishGoalAside("again", { checkpoint, token: bus.goalToken() }),
    null,
  );
});

test("assistant-side settlement removes only the current settings refinement from the same task", () => {
  const bus = new HarnessBus();
  bus.beginGoal("prepare draft");
  bus.pauseGoal();
  const prior = bus.goalCurrent();
  bus.intent("change voice");
  const checkpoint = bus.checkpointGoal();
  bus.updateGoal("change voice", { objective: "prepare draft; change voice" });
  const current = bus.goalToken();
  const settled = bus.finishGoalAside("voice set", {
    checkpoint,
    token: current,
  });
  assert.equal(settled.id, prior.id);
  assert.equal(settled.objective, prior.objective);
  assert.deepEqual(settled.updates, prior.updates);
  assert(settled.revision > current.revision);
});

for (const interference of [
  "new-intent",
  "new-goal",
  "effect",
  "stack",
  "cancel",
  "reset",
]) {
  test(`an assistant-side bookmark cannot undo ${interference}`, () => {
    const bus = new HarnessBus();
    bus.beginGoal("original");
    bus.intent("change voice");
    const checkpoint = bus.checkpointGoal();
    bus.replaceGoal("change voice");
    const token = bus.goalToken();
    if (interference === "new-intent") bus.intent("new command");
    if (interference === "new-goal") bus.replaceGoal("new command");
    if (interference === "effect")
      bus.effects.prepare({ action: "press", text: "enter" }, { token });
    if (interference === "stack") bus.stackGoal("nested task");
    if (interference === "cancel") bus.cancelGoal();
    if (interference === "reset") bus.reset();
    const before = bus.goalCurrent();
    assert.equal(bus.finishGoalAside("old reply", { checkpoint, token }), null);
    assert.deepEqual(bus.goalCurrent(), before);
  });
}

test("completed goals are not resurrected by a later assistant setting", () => {
  const bus = new HarnessBus();
  bus.beginGoal("done task");
  bus.completeGoal();
  const completed = bus.goalCurrent();
  bus.intent("voice on");
  const checkpoint = bus.checkpointGoal();
  bus.beginGoal("voice on");
  const settled = bus.finishGoalAside("on", {
    checkpoint,
    token: bus.goalToken(),
  });
  assert.equal(settled.status, "completed");
  assert.notEqual(settled.id, completed.id);
  assert.equal(bus.goal(completed.id).status, "completed");
});

test("assistant-side restoration uses full Goal records, never the bounded model summary", () => {
  const bus = new HarnessBus();
  bus.beginGoal("prepare draft");
  for (let i = 0; i < 10; i++) {
    bus.updateGoal("clarification " + i);
    bus.rememberGoal("constraint " + i, { kind: "constraint" });
    bus.rememberGoal("note " + i);
  }
  bus.pauseGoal();
  const id = bus.goalToken().goalId;
  const before = bus.goals.get(id);
  const records = structuredClone({
    updates: before.updates,
    constraints: before.constraints,
    notes: before.notes,
  });
  assert.equal(bus.goalCurrent().constraints.length, 8);
  bus.intent("voice on");
  const checkpoint = bus.checkpointGoal();
  bus.replaceGoal("voice on");
  bus.finishGoalAside("on", { checkpoint, token: bus.goalToken() });
  const restored = bus.goals.get(id);
  assert.deepEqual(restored.updates, records.updates);
  assert.deepEqual(restored.constraints, records.constraints);
  assert.deepEqual(restored.notes, records.notes);
  assert.equal(restored.status, "paused");
});

test("new lifetimes keep current directives separate from historical objectives", () => {
  const bus = new HarnessBus();
  for (const start of ["beginGoal", "replaceGoal"]) {
    const goal = bus[start]("旧目标\nUser update: 最新指令", {
      instruction: "最新指令",
    });
    assert.equal(goal.objective, "旧目标\nUser update: 最新指令");
    assert.equal(goal.latestInstruction, "最新指令");
  }
  bus.completeGoal("done");
  const next = bus.beginGoal("上下文与新目标", { instruction: "只做本轮" });
  assert.equal(next.latestInstruction, "只做本轮");
  assert.equal(next.status, "active");
  bus.reset();
  assert.equal(
    bus.updateGoal("补充指令", { objective: "完整上下文" }).latestInstruction,
    "补充指令",
  );
});

test("scheduled goals are scoped FIFO requests, not executable queues or replacement instructions", () => {
  const bus = new HarnessBus();
  const first = bus.beginGoal("finish article");
  const original = bus.goalCurrent();
  bus.queueGoal("open mail", bus.goalToken());
  bus.queueGoal("prepare draft", bus.goalToken());
  assert.deepEqual(bus.goalCurrent(), original);
  const copy = bus.queuedGoals();
  copy[0].objective = "tampered";
  assert.equal(bus.queuedGoals()[0].objective, "open mail");
  assert.equal(bus.nextQueuedGoal(), null);
  bus.pauseGoal();
  assert.equal(bus.nextQueuedGoal(), null);
  bus.resumeGoal();
  bus.completeGoal();
  const second = bus.nextQueuedGoal();
  assert.equal(second.objective, "open mail");
  assert.equal(second.status, "paused");
  assert.equal(bus.nextQueuedGoal(), null);
  bus.resumeGoal();
  bus.completeGoal();
  assert.equal(bus.nextQueuedGoal().objective, "prepare draft");
  bus.resumeGoal();
  bus.completeGoal();
  assert.equal(bus.nextQueuedGoal(), null);
  assert.equal(bus.goal(first.id).status, "completed");
});

test("stacked task drains its own queue before returning to its paused ancestor", () => {
  const bus = new HarnessBus();
  const root = bus.beginGoal("article and contact");
  bus.queueGoal("root follow-up", bus.goalToken());
  const child = bus.stackGoal("temporary lookup", { resumeParent: true });
  bus.queueGoal("child follow-up", bus.goalToken());
  bus.completeGoal();
  const next = bus.nextQueuedGoal();
  assert.equal(next.objective, "child follow-up");
  assert.equal(next.parent, root.id);
  assert.equal(next.resumeParent, true);
  assert.equal(bus.goal(child.id).status, "completed");
  bus.resumeGoal();
  bus.completeGoal();
  assert.equal(bus.nextQueuedGoal(), null);
  assert.equal(bus.popGoal().id, root.id);
  bus.resumeGoal();
  bus.completeGoal();
  assert.equal(bus.nextQueuedGoal().objective, "root follow-up");
});

test("cancel and independent replacement retire only the affected schedule", () => {
  for (const operation of ["cancel", "replace"]) {
    const bus = new HarnessBus();
    bus.beginGoal("guest topic", { scope: "call:guest" });
    bus.queueGoal("guest next", bus.goalToken("call:guest"));
    const root = bus.beginGoal("root");
    bus.queueGoal("root next", bus.goalToken());
    bus.stackGoal("child", { resumeParent: true });
    bus.queueGoal("child next", bus.goalToken());
    if (operation === "cancel") {
      bus.cancelGoal();
      assert.equal(bus.nextQueuedGoal(), null);
      assert.equal(bus.popGoal().id, root.id);
      assert.deepEqual(
        bus.queuedGoals().map((r) => r.objective),
        ["root next"],
      );
    } else {
      bus.replaceGoal("independent");
      assert.equal(bus.popGoal(), null);
      assert.equal(bus.goal(root.id).status, "superseded");
      assert.deepEqual(bus.queuedGoals(), []);
    }
    assert.equal(bus.queuedGoals("call:guest").length, 1);
  }
});

test("schedule bounds and stale Goal tokens cannot overwrite existing work", () => {
  const bus = new HarnessBus();
  bus.beginGoal("root");
  const stale = bus.goalToken();
  bus.updateGoal("correct");
  assert.equal(bus.queueGoal("stale", stale), null);
  for (let i = 0; i < 8; i++) bus.queueGoal("next " + i, bus.goalToken());
  assert.throws(
    () => bus.queueGoal("overflow", bus.goalToken()),
    /queue is full/,
  );
  assert.equal(bus.queuedGoals().length, 8);
  for (let i = 0; i < 8; i++) bus.stackGoal("nested " + i);
  const before = bus.goalCurrent();
  assert.throws(() => bus.stackGoal("overflow"), /stack is full/);
  assert.deepEqual(bus.goalCurrent(), before);
});

test("A to B to A steering is retained, only consecutive duplicates coalesce", () => {
  const bus = new HarnessBus();
  bus.beginGoal("draft");
  for (const text of [
    "recipient A",
    "recipient B",
    "recipient A",
    "recipient A",
  ])
    bus.updateGoal(text);
  assert.deepEqual(
    bus.goalCurrent().updates.map((r) => r.text),
    ["recipient A", "recipient B", "recipient A"],
  );
});

test("assistant setting restores the same parked schedule without replayable workers", () => {
  const bus = new HarnessBus();
  const root = bus.beginGoal("original");
  bus.queueGoal("after original", bus.goalToken());
  bus.stackGoal("temporary", { resumeParent: true });
  bus.queueGoal("after temporary", bus.goalToken());
  const prior = bus.goalCurrent();
  bus.intent("voice on");
  const checkpoint = bus.checkpointGoal();
  bus.replaceGoal("voice on");
  const result = bus.finishGoalAside("voice on", {
    checkpoint,
    token: bus.goalToken(),
  });
  assert.equal(result.id, prior.id);
  assert.equal(result.resumeParent, true);
  assert.equal(bus.goal(root.id).status, "paused");
  assert.deepEqual(
    bus.queuedGoals().map((r) => r.objective),
    ["after original", "after temporary"],
  );
  assert(bus.goal(root.id).revision > root.revision);
  assert(bus.goalSignal().aborted);
});

test("a later queued request prevents an obsolete settings bookmark restoring its schedule", () => {
  const bus = new HarnessBus();
  bus.beginGoal("original");
  bus.queueGoal("old next", bus.goalToken());
  bus.intent("settings");
  const checkpoint = bus.checkpointGoal();
  bus.replaceGoal("settings");
  bus.queueGoal("new next", bus.goalToken());
  const token = bus.goalToken();
  assert.equal(
    bus.finishGoalAside("settings done", { checkpoint, token }),
    null,
  );
  assert.deepEqual(
    bus.queuedGoals().map((r) => r.objective),
    ["new next"],
  );
});

test("settings after a completed lifetime can settle a fresh replacement without resurrecting history", () => {
  const bus = new HarnessBus();
  const old = bus.beginGoal("old task");
  bus.completeGoal();
  bus.intent("settings");
  const checkpoint = bus.checkpointGoal();
  bus.replaceGoal("settings");
  const result = bus.finishGoalAside("settings done", {
    checkpoint,
    token: bus.goalToken(),
  });
  assert.equal(result.status, "completed");
  assert.notEqual(result.id, old.id);
  assert.equal(bus.goal(old.id).status, "completed");
});
