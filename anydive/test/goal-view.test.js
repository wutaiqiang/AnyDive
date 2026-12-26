const test = require("node:test");
const assert = require("node:assert/strict");
const { HarnessBus } = require("../app/harness/bus");
const { GoalView } = require("../app/harness/goal-view");

test("GoalView reads every ledger transition without a sync or lifecycle API", () => {
  const bus = new HarnessBus();
  const view = new GoalView(bus);
  assert.equal(view.status, "idle");
  const goal = bus.beginGoal("draft, do not send");
  assert.equal(view.id, goal.id);
  bus.pauseGoal();
  assert.equal(view.status, "paused");
  assert.equal(view.revision, bus.goalCurrent().revision);
  bus.resumeGoal();
  assert.equal(view.status, "active");
  bus.completeGoal("draft ready");
  assert.equal(view.status, "completed");
  const next = bus.beginGoal("draft, do not send");
  assert.notEqual(next.id, goal.id);
  assert.equal(view.id, next.id);
  for (const operation of [
    "start",
    "sync",
    "restore",
    "pause",
    "complete",
    "reset",
  ])
    assert.equal(view[operation], undefined);
  assert.equal(Reflect.set(view, "revision", 999), false);
  bus.reset();
  assert.equal(view.id, 0);
  assert.equal(view.status, "idle");
});

test("GoalView questions and repairs are detached ledger projections", () => {
  const bus = new HarnessBus();
  const view = new GoalView(bus);
  bus.beginGoal("open Mail");
  bus.setGoalQuestion({
    question: "Which account?",
    options: ["work", "home"],
  });
  bus.blockGoal("foreground", {
    kind: "repair",
    expected: "Mail",
    actual: "Safari",
    frame: 1,
  });
  const exported = view.snapshot();
  exported.pendingQuestion.text = "injected question";
  exported.pendingQuestion.options.push("injected option");
  exported.repairs[0].resolved = true;
  assert.equal(view.context().repairs[0].resolved, false);
  assert.equal(view.pendingQuestion.text, "Which account?");
  assert.deepEqual(view.pendingQuestion.options, ["work", "home"]);
  bus.clearGoalQuestion();
  bus.resolveGoalBlock("foreground", {
    type: "observation",
    frame: 2,
    detail: "Mail is foreground",
  });
  assert.equal(view.context(), null);
});

test("GoalView remains bound to its original call scope across new call epochs", () => {
  const bus = new HarnessBus();
  const desktop = new GoalView(bus);
  const guest = new GoalView(bus, "call:0:guest");
  bus.beginGoal("desktop draft");
  const desktopToken = bus.goalToken();
  bus.beginGoal("tell a story", { scope: "call:0:guest" });
  bus.pauseGoal("waiting", { scope: "call:0:guest" });
  assert.equal(guest.status, "paused");
  assert.equal(desktop.status, "active");
  bus.cancelGoal("call ended", { scope: "call:0:guest" });
  bus.beginGoal("new call", { scope: "call:1:guest" });
  assert.equal(guest.status, "cancelled");
  assert.equal(guest.objective, "tell a story");
  assert.deepEqual(bus.goalToken(), desktopToken);
});
