const test = require("node:test");
const assert = require("node:assert/strict");
const { HarnessBus } = require("../app/harness/bus");
const { prepare, follow } = require("../app/pilot/task-continuation");

function uncertain(f) {
  const id = f.harness.effects.prepare(
    { action: "press", text: "enter" },
    { token: f.harness.goalToken() },
  );
  f.harness.effects.transition(id, "dispatched");
  f.harness.effects.transition(id, "unknown");
}
function fixture() {
  const harness = new HarnessBus();
  harness.beginGoal("return to verified draft");
  harness.pauseGoal();
  const intent = harness.intent("temporary task, then return");
  const actor = { id: "owner", role: "owner" };
  const calls = [],
    done = [],
    reports = [];
  const pilot = {
    harness,
    env: { speaker: actor, diagnose: (...r) => reports.push(r) },
    speaker: (s) => s,
    desktopAssist: () => true,
    c: { translate: (s) => s, done: (...r) => done.push(r) },
    ask: async (...args) => calls.push(args),
  };
  const budget = { remaining: 3, until: performance.now() + 60000 };
  const ticket = () => prepare(pilot, { intent, speaker: actor, budget });
  return {
    pilot,
    harness,
    intent,
    actor,
    budget,
    ticket,
    calls,
    done,
    reports,
  };
}

test("handoff is single use, bounded and enters a fresh ordinary continuation", async () => {
  const f = fixture();
  const ticket = f.ticket();
  assert(ticket);
  assert.equal(await follow(f.pilot, ticket), true);
  assert.equal(await follow(f.pilot, ticket), false);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0][0], "继续");
  assert.equal(f.calls[0][1].continuationBudget.remaining, 2);
  assert.equal(f.calls[0][1].continuationBudget.until, f.budget.until);
  assert.equal(f.harness.intentCurrent("desktop").source, "continuation");
});

test("no whole-task deadline still preserves bounded, permission-checked handoff tickets", async () => {
  const f = fixture();
  f.budget.until = Infinity;
  const ticket = f.ticket();
  assert(ticket);
  assert.equal(await follow(f.pilot, ticket), true);
  assert.equal(f.calls[0][1].continuationBudget.until, Infinity);
  assert.equal(f.calls[0][1].continuationBudget.remaining, 2);
  assert.equal(await follow(f.pilot, ticket), false);
});

for (const reason of [
  "pending-review",
  "interrupted",
  "blocker",
  "question",
  "effect",
  "deadline",
  "budget",
  "guest",
  "owner-partial",
]) {
  test("handoff preparation does not waive " + reason, () => {
    const f = fixture();
    if (reason === "pending-review")
      f.pilot.taskMemory = {
        executionCycle: { rows: [{ status: "pending" }] },
      };
    if (reason === "interrupted")
      f.pilot.taskMemory = { lastInterrupted: { frame: 4 } };
    if (reason === "blocker")
      f.harness.blockGoal("target", {}, f.harness.goalToken());
    if (reason === "question") f.harness.setGoalQuestion("which contact?");
    if (reason === "effect") uncertain(f);
    if (reason === "deadline") f.budget.until = performance.now() - 1;
    if (reason === "budget") f.budget.remaining = 0;
    if (reason === "guest") f.actor.role = "guest";
    if (reason === "owner-partial") f.pilot.env.ownerInputPending = () => true;
    assert.equal(f.ticket(), null);
  });
}

for (const reason of [
  "new-intent",
  "stop",
  "source",
  "guest",
  "permission",
  "call",
  "goal",
  "revision",
  "visual-off",
  "owner-partial",
  "active-worker",
]) {
  test("handoff yields to intervening " + reason, async () => {
    const f = fixture();
    const ticket = f.ticket();
    const running = follow(f.pilot, ticket);
    if (reason === "new-intent") f.harness.intent("new request");
    if (reason === "stop") f.pilot.continuationEpoch = 1;
    if (reason === "source") f.harness.work.sources.screen++;
    if (reason === "guest")
      f.pilot.env.speaker = { id: "guest", role: "guest" };
    if (reason === "permission") f.pilot.env.controlAllowed = () => false;
    if (reason === "call") {
      f.pilot.env.call = () => true;
      f.pilot.desktopAssist = () => false;
    }
    if (reason === "goal") f.harness.replaceGoal("new goal");
    if (reason === "revision") f.harness.updateGoal("latest correction");
    if (reason === "visual-off") f.pilot.env.visualEnabled = () => false;
    if (reason === "owner-partial") f.pilot.env.ownerInputPending = () => true;
    if (reason === "active-worker") f.pilot.run = new AbortController();
    assert.equal(await running, false);
    assert.equal(f.calls.length, 0);
    if (["new-intent", "active-worker", "goal", "revision"].includes(reason))
      assert.equal(f.done.length, 0);
  });
}

test("blocked effects and canceled Goals appearing during handoff cannot restart input", async () => {
  for (const cancel of [false, true]) {
    const f = fixture(),
      ticket = f.ticket();
    const running = follow(f.pilot, ticket);
    if (cancel) f.harness.cancelGoal();
    else uncertain(f);
    assert.equal(await running, false);
    assert.equal(f.calls.length, 0);
  }
});

test("handoff deadline cannot be reset by waiting or mutating the caller budget", async (t) => {
  let now = 100;
  t.mock.method(performance, "now", () => now);
  const f = fixture();
  f.budget.until = 120;
  const ticket = f.ticket();
  assert(ticket);
  f.budget.until += 60000;
  now = 121;
  assert.equal(await follow(f.pilot, ticket), false);
  assert.equal(f.calls.length, 0);
});

test("a late eye receipt or unclean native lease blocks handoff and exposes a bounded reason", async () => {
  for (const reason of ["review", "blocked", "active"]) {
    const f = fixture();
    const ticket = f.ticket();
    const running = follow(f.pilot, ticket);
    if (reason === "review")
      f.pilot.taskMemory = {
        executionCycle: { rows: [{ status: "interrupted" }] },
      };
    if (reason === "blocked") f.harness.input.blocked = true;
    if (reason === "active") f.harness.input.active = {};
    assert.equal(await running, false);
    assert.equal(f.calls.length, 0);
    assert.equal(
      f.reports.at(-1)[1].reason,
      reason === "review" ? "schedule-review" : "schedule-input-busy",
    );
  }
});
