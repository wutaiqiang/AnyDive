const test = require("node:test");
const assert = require("node:assert/strict");
const { HarnessBus } = require("../app/harness/bus");
const { WorkRegistry } = require("../app/harness/work-context");
const {
  EffectLedger,
  UncertainEffect,
} = require("../app/harness/effect-ledger");
const { execute } = require("../app/pilot/execute");

const start = (bus, text = "draft a message") => {
  bus.intent(text);
  bus.beginGoal(text);
  return bus.goalToken();
};
test("source cancellation is independent from goal revision and unrelated lanes", () => {
  const bus = new HarnessBus();
  const token = start(bus);
  const screen = bus.beginWork({
    kind: "planner",
    token,
    authority: "control",
    sources: ["screen", "control"],
  });
  const text = bus.beginWork({ kind: "planner", token });
  const camera = bus.beginWork({
    kind: "observer",
    token,
    sources: ["camera"],
  });
  bus.invalidateSource("camera");
  assert(camera.signal.aborted);
  assert(!screen.signal.aborted);
  assert(!text.signal.aborted);
  assert.deepEqual(bus.goalToken(), token);
  assert.equal(bus.goalCurrent().status, "active");
  bus.updateGoal("use the second recipient", { objective: "corrected draft" });
  assert(screen.signal.aborted);
  assert(text.signal.aborted);
  assert.equal(text.remember("stale note"), null);
  assert.equal(bus.goalCurrent().notes.length, 0);
  assert.equal(bus.work.active.size, 0);
});
test("a source switched after admission cannot be newly consumed by old work", () => {
  const bus = new HarnessBus();
  start(bus);
  const work = bus.beginWork({ kind: "planner" });
  bus.invalidateSource("screen");
  assert(!work.signal.aborted);
  assert.throws(() => work.use("screen"), /Input source changed/);
  assert(work.signal.aborted);
  const current = bus.beginWork({ kind: "planner" });
  assert.equal(current.use("screen"), 1);
  current.close();
  assert.throws(current.check, /expired goal/);
});
test("guest/memory workers cannot acquire control or promote notes to authorization", () => {
  const bus = new HarnessBus();
  start(bus);
  bus.beginGoal("chat", { scope: "call:1:guest", speakerId: "guest" });
  const guest = bus.goalToken("call:1:guest");
  assert.throws(
    () =>
      bus.beginWork({ kind: "planner", token: guest, authority: "control" }),
    /authority/,
  );
  assert.throws(
    () => bus.beginWork({ kind: "memory", authority: "control" }),
    /authority/,
  );
  const work = bus.beginWork({ kind: "memory", token: guest });
  work.remember("Likes tea");
  assert.deepEqual(bus.goalCurrent().notes, []);
  assert.deepEqual(bus.goalCurrent(guest.scope).notes, ["Likes tea"]);
  assert.deepEqual(bus.goalCurrent(guest.scope).constraints, []);
  assert.equal(work.context().authority, "observe");
  work.close();
});
test("paused and completed goals may supply reference context but never execution rights", () => {
  const bus = new HarnessBus();
  start(bus);
  bus.pauseGoal();
  const question = bus.beginWork({ kind: "planner" });
  question.use("screen");
  assert(question.current());
  assert.throws(
    () =>
      bus.beginWork({
        kind: "planner",
        authority: "control",
        sources: ["screen"],
      }),
    /expired/,
  );
  bus.resumeGoal();
  assert(question.signal.aborted);
  bus.completeGoal();
  const history = bus.beginWork({ kind: "planner" });
  history.use("screen");
  assert(history.current());
  start(bus, "another goal");
  assert(history.signal.aborted);
});
test("work capacity is bounded and closes/freezes obsolete ownership", () => {
  const bus = new HarnessBus();
  bus.work = new WorkRegistry(bus, { maxActive: 1 });
  const first = bus.beginWork({ token: null });
  assert(Object.isFrozen(first));
  assert.throws(() => bus.beginWork({ token: null }), /Too many/);
  first.close();
  const second = bus.beginWork({ token: null });
  bus.reset();
  assert(second.signal.aborted);
});
test("unknown effects survive replacement; frame churn and summaries cannot verify them", () => {
  let now = 1;
  const bus = new HarnessBus({ clock: () => now++ });
  const token = start(bus);
  const step = { action: "type", text: "private body" };
  const id = bus.effects.prepare(step, {
    token,
    app: "Mail",
    display: 1,
    frame: 2,
  });
  bus.effects.transition(id, "dispatched");
  bus.effects.transition(id, "unknown");
  bus.replaceGoal("another message");
  const next = bus.goalToken();
  assert.throws(
    () =>
      bus.effects.prepare(step, {
        token: next,
        app: "Mail",
        display: 1,
        frame: 99,
      }),
    UncertainEffect,
  );
  assert(!JSON.stringify(bus.effects.context()).includes("private body"));
  assert(
    bus.effects.context("desktop", next.goalId).some((row) => row.id === id),
  );
  assert.equal(
    bus.effects.reconcile(id, {
      state: "verified",
      evidence: { type: "model", effectId: id, detail: "done", at: now++ },
    }),
    null,
  );
  assert.equal(
    bus.effects.reconcile(id, {
      state: "verified",
      evidence: {
        type: "observation",
        effectId: 99,
        detail: "changed pixels",
        at: now++,
      },
    }),
    null,
  );
  assert.equal(
    bus.effects.reconcile(id, {
      state: "failed",
      evidence: {
        type: "user",
        effectId: id,
        detail: "Nothing was typed",
        at: now++,
      },
    }).state,
    "failed",
  );
  assert(bus.effects.prepare(step, { token: next, app: "Mail", display: 1 }));
});
test("unresolved effects cannot be silently evicted on overflow", () => {
  const ledger = new EffectLedger({ maxEntries: 1 });
  const token = { scope: "desktop", goalId: 1, revision: 1 };
  const first = ledger.prepare({ action: "click", x: 3, y: 4 }, { token });
  ledger.transition(first, "dispatched");
  ledger.transition(first, "unknown");
  assert.throws(
    () => ledger.prepare({ action: "click", x: 7, y: 8 }, { token }),
    /full/,
  );
  assert.equal(ledger.context()[0].id, first);
});
test("a native call that throws after posting is retained as unknown and cannot be replayed", async () => {
  const bus = new HarnessBus();
  const token = start(bus);
  const work = bus.beginWork({ kind: "planner", authority: "control" });
  let sent = 0;
  const ctx = {
    bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    point: () => ({ x: 10, y: 10 }),
    taken: () => false,
    driver: {
      press() {
        sent++;
        throw Error("native failure");
      },
      modifier() {},
    },
    checkWork: work.check,
    effects: {
      ledger: bus.effects,
      context: { token, app: "Mail", display: 1 },
    },
  };
  const receipt = { completed: 0, frame: 1 };
  await assert.rejects(
    execute([{ action: "press", text: "enter" }], ctx, work.signal, receipt),
    /native failure/,
  );
  assert.equal(receipt.completed, 0);
  assert.equal(receipt.effects[0].state, "unknown");
  await assert.rejects(
    execute([{ action: "press", text: "enter" }], ctx, work.signal, {
      completed: 0,
      frame: 2,
    }),
    UncertainEffect,
  );
  assert.equal(sent, 1);
  work.close();
});
test("cancelling midway through typed input retains partial count with its original goal", async () => {
  const bus = new HarnessBus();
  const token = start(bus);
  const ctrl = new AbortController();
  const ctx = {
    bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    point: () => ({ x: 10, y: 10 }),
    taken: () => false,
    driver: {
      type() {
        ctrl.abort();
      },
      modifier() {},
    },
    effects: {
      ledger: bus.effects,
      context: { token, app: "Mail", display: 1 },
    },
  };
  const receipt = { completed: 0, frame: 1 };
  await assert.rejects(
    execute(
      [{ action: "type", text: "a".repeat(80) }],
      ctx,
      ctrl.signal,
      receipt,
    ),
  );
  assert.equal(receipt.partialCharacters, 60);
  assert.equal(receipt.effects[0].state, "unknown");
  assert.equal(receipt.effects[0].goalId, token.goalId);
  assert.equal(receipt.effects[0].action, "type [80 chars]");
});

test("an unknown effect blocks its goal completion even after resume and memory compaction", () => {
  let now = 1;
  const bus = new HarnessBus({ clock: () => now++ });
  const token = start(bus);
  const id = bus.effects.prepare({ action: "press", text: "enter" }, { token });
  bus.effects.transition(id, "dispatched");
  bus.effects.transition(id, "unknown");
  bus.pauseGoal();
  bus.resumeGoal();
  bus.rememberGoal("The model thought this was complete");
  assert.equal(bus.completeGoal("done"), null);
  assert.equal(bus.goalCurrent().status, "active");
  bus.effects.reconcile(id, {
    state: "verified",
    evidence: {
      type: "receipt",
      effectId: id,
      detail: "Application confirmed the transaction",
      at: now++,
    },
  });
  assert.equal(bus.completeGoal("verified").status, "completed");
});

test("P0 cancellation attempts every key release even if one native release fails", async () => {
  const controller = new AbortController(),
    released = [];
  const receipt = { completed: 0 };
  const ctx = {
    bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    point: () => ({ x: 10, y: 10 }),
    taken: () => false,
    driver: {
      modifier(key, down) {
        if (down && key === "shift") controller.abort();
        if (!down) {
          released.push(key);
          if (key === "ctrl") throw Error("native release failed");
        }
      },
    },
  };
  await execute(
    [
      { action: "keydown", text: "ctrl" },
      { action: "keydown", text: "shift" },
    ],
    ctx,
    controller.signal,
    receipt,
  );
  assert(controller.signal.aborted);
  // The failed key is retried in finally, after every other key got its P0 release.
  assert.deepEqual(released, ["ctrl", "shift", "ctrl"]);
  assert.equal(receipt.releaseErrors, 2);
  assert.equal(receipt.releasePending, true);
  assert.match(receipt.error, /release an input/);
});

test("a control worker for a paused Goal is rejected before it subscribes to any source", () => {
  const bus = new HarnessBus();
  start(bus);
  bus.pauseGoal();
  const worker = bus.beginWork({ kind: "planner", authority: "control" });
  assert(worker.signal.aborted);
  assert.equal(worker.current(), false);
  assert.equal(bus.work.active.size, 0);
  assert.throws(worker.check, /expired/);
});
