const test = require("node:test");
const assert = require("node:assert/strict");
const { EffectLedger } = require("../app/harness/effect-ledger");
const {
  EffectRecovery,
  foregroundAdapter,
} = require("../app/harness/effect-recovery");
const { InputArbiter } = require("../app/harness/input-arbiter");
function fixture() {
  let now = 100,
    allowed = true;
  const ledger = new EffectLedger({ clock: () => now });
  const before = { pid: 10, bundle: "/Applications/Mail.app", name: "Mail" },
    after = { pid: 20, bundle: "/Applications/Safari.app", name: "Safari" };
  const token = { scope: "desktop", goalId: 1, revision: 1 };
  const id = ledger.prepare(
    { action: "switch", text: "Safari" },
    { token, beforeForeground: before },
  );
  ledger.transition(id, "dispatched");
  ledger.reconcile(id, {
    state: "verified",
    evidence: {
      type: "observation",
      effectId: id,
      at: now,
      detail: "native foreground",
    },
  });
  ledger.recordForeground(id, after);
  let current = after,
    actions = 0;
  const driver = {
    active: () => current?.pid,
    bundlePath: (pid) =>
      pid === 10 ? before.bundle : pid === 20 ? after.bundle : null,
    focus: (pid) => {
      actions++;
      current = pid === 10 ? before : after;
    },
  };
  const input = new InputArbiter(),
    events = [];
  const adapter = foregroundAdapter({
    driver,
    observe: () => current,
    ownPid: 99,
    previous: () => after.pid,
  });
  const recovery = new EffectRecovery({
    ledger,
    input,
    adapters: { foreground: adapter },
    allowed: () => allowed,
    clock: () => now,
    report: (e) => events.push(e),
  });
  return {
    ledger,
    id,
    before,
    after,
    driver,
    input,
    adapter,
    recovery,
    events,
    actions: () => actions,
    setCurrent: (v) => {
      current = v;
    },
    allow: (v) => {
      allowed = v;
    },
    advance: (v) => {
      now += v;
    },
  };
}
test("restoring verified foreground is explicit, exact and single-use; descriptor never goes to model", async () => {
  const f = fixture();
  assert.equal(f.ledger.get(f.id).restore, undefined);
  assert.equal(f.ledger.context()[0].restore, undefined);
  assert.deepEqual(f.recovery.list(), [
    { id: f.id, from: "Mail", to: "Safari", state: "available" },
  ]);
  const result = await f.recovery.recover(f.id, { confirm: async () => true });
  assert.equal(result.state, "compensated");
  assert.equal(f.actions(), 1);
  assert.equal(f.ledger.get(f.id).state, "compensated");
  await assert.rejects(
    f.recovery.recover(f.id, { confirm: async () => true }),
    /cannot/,
  );
  assert.equal(f.actions(), 1);
  assert.equal(f.input.snapshot().active, false);
});
test("unconfirmed, unknown, unrelated or changed foreground effects cannot be compensated", async () => {
  const f = fixture();
  await assert.rejects(
    f.recovery.recover(f.id, { confirm: async () => false }),
    /not confirmed/,
  );
  assert.equal(f.actions(), 0);
  f.setCurrent({ pid: 30, bundle: "/Applications/Other.app", name: "Other" });
  await assert.rejects(
    f.recovery.recover(f.id, { confirm: async () => true }),
    /Foreground changed/,
  );
  assert.equal(f.actions(), 0);
  const unknown = f.ledger.prepare(
    { action: "click", x: 50, y: 50 },
    { token: { scope: "desktop", goalId: 1, revision: 1 } },
  );
  f.ledger.transition(unknown, "dispatched");
  f.ledger.transition(unknown, "unknown");
  await assert.rejects(
    f.recovery.recover(unknown, { confirm: async () => true }),
    /cannot/,
  );
  assert.equal(f.ledger.get(unknown).state, "unknown");
});
test("permission revocation while owner confirmation is pending never dispatches", async () => {
  const f = fixture(),
    answer = Promise.withResolvers();
  const pending = f.recovery.recover(f.id, { confirm: () => answer.promise });
  f.allow(false);
  answer.resolve(true);
  await assert.rejects(pending, /permission/);
  assert.equal(f.actions(), 0);
  assert.equal(f.input.snapshot().active, false);
});
test("native dispatch uncertainty or interruption blocks blind retry", async () => {
  const f = fixture();
  f.driver.focus = () => {
    throw Error("native uncertain");
  };
  await assert.rejects(
    f.recovery.recover(f.id, { confirm: async () => true }),
    /uncertain/,
  );
  assert.equal(f.recovery.list()[0].state, "unknown");
  assert.equal(f.ledger.get(f.id).state, "verified");
  await assert.rejects(
    f.recovery.recover(f.id, { confirm: async () => true }),
    /do not repeat/,
  );
});
test("a replaced native PID cannot be restored, and own recovery UI does not need to steal desktop authority", async () => {
  const f = fixture();
  f.setCurrent({ pid: 99 });
  assert.equal(
    (await f.recovery.recover(f.id, { confirm: async () => true })).state,
    "compensated",
  );
  const g = fixture();
  g.driver.bundlePath = () => "/Applications/ReusedPID.app";
  await assert.rejects(
    g.recovery.recover(g.id, { confirm: async () => true }),
    /exited or changed/,
  );
  assert.equal(g.actions(), 0);
});
test("new owner input cancels recovery while waiting for native input lease", async () => {
  const f = fixture(),
    existing = f.input.tryAcquire();
  const pending = f.recovery.recover(f.id, { confirm: async () => true });
  await Promise.resolve();
  f.recovery.cancel();
  existing.release();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(f.actions(), 0);
});

test("cancelled confirmation/preparation cannot hold recovery open or later dispatch", async () => {
  for (const phase of ["confirm", "prepare"]) {
    const f = fixture();
    const stalled = Promise.withResolvers();
    let entered = false;
    const pendingStep = () => {
      entered = true;
      return stalled.promise;
    };
    if (phase === "prepare") f.adapter.prepare = pendingStep;
    const pending = f.recovery.recover(f.id, {
      confirm: phase === "confirm" ? pendingStep : async () => true,
    });
    while (!entered) await new Promise((r) => setImmediate(r));
    f.recovery.cancel();
    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(f.input.snapshot().active, false);
    assert.equal(f.input.snapshot().blocked, false);
    stalled.resolve(true);
    await new Promise((r) => setImmediate(r));
    assert.equal(f.actions(), 0);
  }
});

test("unsettled compensation dispatch cancels locally but poisons input handoff", async () => {
  const f = fixture(),
    stalled = Promise.withResolvers();
  let entered = false;
  f.adapter.apply = () => {
    entered = true;
    return stalled.promise;
  };
  const pending = f.recovery.recover(f.id, { confirm: async () => true });
  while (!entered) await new Promise((r) => setImmediate(r));
  f.recovery.cancel();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(f.recovery.list()[0].state, "unknown");
  assert.equal(f.input.snapshot().blocked, true);
  assert.throws(() => f.input.tryAcquire(), {
    code: "INPUT_RELEASE_UNCONFIRMED",
  });
  stalled.resolve();
  await new Promise((r) => setImmediate(r));
  assert.equal(f.input.snapshot().blocked, true);
  assert.equal(
    f.ledger.get(f.id).state,
    "verified",
    "late completion does not prove recovery",
  );
});

test("a mode/source revision changed and restored during confirmation never regains recovery authority", async () => {
  const f = fixture();
  let revision = 1;
  f.recovery.context = () => revision;
  const answer = Promise.withResolvers();
  const pending = f.recovery.recover(f.id, { confirm: () => answer.promise });
  revision += 2;
  answer.resolve(true);
  await assert.rejects(pending, /permission or effect changed/);
  assert.equal(f.actions(), 0);
});

test("native input-lease cancellation also releases a noncooperative read-only preparation", async () => {
  const f = fixture(),
    stalled = Promise.withResolvers();
  let started = false;
  f.adapter.prepare = () => {
    started = true;
    return stalled.promise;
  };
  const pending = f.recovery.recover(f.id, { confirm: async () => true });
  while (!started) await new Promise((r) => setImmediate(r));
  f.input.cancel();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(f.input.snapshot().active, false);
  assert.equal(f.input.snapshot().blocked, false);
  stalled.resolve();
  await new Promise((r) => setImmediate(r));
  assert.equal(f.actions(), 0);
});
