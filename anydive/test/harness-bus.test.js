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
