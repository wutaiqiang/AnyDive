const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: tick } = require("node:timers/promises");
const { InputArbiter } = require("../app/harness/input-arbiter");
const { HarnessBus } = require("../app/harness/bus");
const { execute } = require("../app/pilot/execute");

function controls(input, driver = {}) {
  return {
    acquireInput: (signal) => input.acquire({ signal }),
    bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    point: () => ({ x: 10, y: 10 }),
    taken: () => false,
    driver,
  };
}

test("cancelling a native lease fences sends but does not free it before cleanup", async () => {
  const input = new InputArbiter(),
    ctrl = new AbortController();
  const first = await input.acquire({ signal: ctrl.signal });
  const waiting = input.acquire();
  ctrl.abort();
  assert.throws(first.check, /abort/i);
  assert.deepEqual(input.snapshot(), {
    active: true,
    cancelling: true,
    queued: 1,
    blocked: false,
  });
  assert.equal(input.tryAcquire({ source: "game" }), null);
  first.release();
  const next = await waiting;
  first.release();
  next.check();
  assert(input.snapshot().active);
  next.release();
  assert(!input.snapshot().active);
});

test("queued input rechecks authority and aborts without being dispatched", async () => {
  const input = new InputArbiter(),
    ctrl = new AbortController();
  const first = await input.acquire();
  const cancelled = input.acquire({ signal: ctrl.signal });
  const cancellation = assert.rejects(cancelled, /abort/i);
  ctrl.abort();
  let valid = true;
  const expired = input.acquire({
    check: () => {
      if (!valid) throw Error("expired target");
    },
  });
  const expiry = assert.rejects(expired, /expired target/);
  const next = input.acquire();
  valid = false;
  first.release();
  await cancellation;
  await expiry;
  (await next).release();
  assert.equal(input.snapshot().queued, 0);
});

test("input waits are bounded and never evict active cleanup", async () => {
  const input = new InputArbiter({ maxQueued: 1, waitMs: 15 });
  const first = await input.acquire();
  const waiting = input.acquire();
  await assert.rejects(input.acquire(), { code: "INPUT_BUSY" });
  await assert.rejects(waiting, { code: "INPUT_BUSY" });
  assert(input.snapshot().active);
  assert.equal(input.snapshot().queued, 0);
  first.release();
});

test("P0 cancellation drains waiters before a synchronous game release", async () => {
  const input = new InputArbiter();
  const first = await input.acquire({ source: "game" });
  first.signal.addEventListener("abort", () => first.release(), { once: true });
  const pending = assert.rejects(input.acquire(), /cancelled/);
  input.cancel();
  await pending;
  assert(!input.snapshot().active);
  assert.equal(input.snapshot().queued, 0);
});

test("failed cleanup blocks future input rather than silently dropping held modifiers", async () => {
  const input = new InputArbiter();
  const first = await input.acquire();
  const pending = assert.rejects(input.acquire(), {
    code: "INPUT_RELEASE_UNCONFIRMED",
  });
  first.release({ clean: false });
  await pending;
  assert(input.snapshot().blocked);
  first.release();
  assert.throws(() => input.tryAcquire(), {
    code: "INPUT_RELEASE_UNCONFIRMED",
  });
  await assert.rejects(input.acquire(), { code: "INPUT_RELEASE_UNCONFIRMED" });
});

test("Pilot cannot dispatch alongside a cancelled but unresolved application switch", async () => {
  const bus = new HarnessBus(),
    ctrl = new AbortController(),
    pending = Promise.withResolvers();
  const seen = [];
  const ctx = controls(bus.input, { press: (key) => seen.push(key) });
  ctx.switchApp = async (name, open, signal) => {
    seen.push(name);
    await pending.promise;
    signal.throwIfAborted();
    seen.push("stale launch");
  };
  const old = execute([{ action: "switch", text: "Mail" }], ctx, ctrl.signal, {
    completed: 0,
  });
  const stopped = assert.rejects(old, /abort/i);
  await tick();
  ctrl.abort();
  const fresh = execute(
    [{ action: "press", text: "enter" }],
    ctx,
    new AbortController().signal,
    { completed: 0 },
  );
  await tick();
  assert.deepEqual(seen, ["Mail"]);
  assert(bus.input.snapshot().cancelling);
  pending.resolve();
  await stopped;
  await fresh;
  assert.deepEqual(seen, ["Mail", "enter"]);
  assert(!bus.input.snapshot().active);
});

test("keys release at interruption even while an uncooperative focus adapter is pending", async () => {
  const input = new InputArbiter(),
    ctrl = new AbortController(),
    focus = Promise.withResolvers();
  const seen = [];
  let focusCalls = 0;
  const ctx = controls(input, {
    modifier: (key, down) => seen.push([key, down]),
    press: () => seen.push(["press"]),
  });
  ctx.ensureFocus = async () => {
    if (++focusCalls === 2) await focus.promise;
  };
  const run = execute(
    [
      { action: "keydown", text: "shift" },
      { action: "press", text: "enter" },
    ],
    ctx,
    ctrl.signal,
    { completed: 0 },
  );
  const stopped = assert.rejects(run, /abort/i);
  await tick();
  ctrl.abort();
  assert.deepEqual(seen, [
    ["shift", true],
    ["shift", false],
  ]);
  assert(input.snapshot().cancelling);
  focus.resolve();
  await stopped;
  assert(!input.snapshot().active);
});

test("a failed abort release is retried in finally, without blocking unrelated key releases", async () => {
  const input = new InputArbiter(),
    ctrl = new AbortController();
  let releases = 0;
  const ctx = controls(input, {
    modifier: (_key, down) => {
      if (down) ctrl.abort();
      else if (++releases === 1) throw Error("first release failed");
    },
  });
  const receipt = { completed: 0 };
  await execute(
    [{ action: "keydown", text: "shift" }],
    ctx,
    ctrl.signal,
    receipt,
  );
  assert.equal(releases, 2);
  assert.equal(receipt.releasePending, false);
  assert(!input.snapshot().blocked);
  (await input.acquire()).release();
});

test("permanent native release failure fences subsequent Pilot batches", async () => {
  const input = new InputArbiter(),
    ctrl = new AbortController();
  let sent = 0;
  const ctx = controls(input, {
    modifier: (_key, down) => {
      if (down) {
        sent++;
        ctrl.abort();
      } else throw Error("release failed");
    },
  });
  await execute([{ action: "keydown", text: "ctrl" }], ctx, ctrl.signal, {
    completed: 0,
  });
  await assert.rejects(
    execute(
      [{ action: "keydown", text: "ctrl" }],
      ctx,
      new AbortController().signal,
      { completed: 0 },
    ),
    { code: "INPUT_RELEASE_UNCONFIRMED" },
  );
  assert.equal(sent, 1);
});

test("Harness input diagnostics retain scheduling numbers, not native args or speech", async () => {
  const bus = new HarnessBus();
  const rows = [];
  bus.on("input.*", ({ payload }) =>
    rows.push(
      require("../app/diagnostics").fields(
        { ...payload, text: "private request" },
        "input-lease",
      ),
    ),
  );
  const lease = await bus.input.acquire({ source: "pilot" });
  lease.release();
  assert.deepEqual(
    rows.map((row) => row.operation),
    ["acquired", "released"],
  );
  assert(
    rows.every(
      (row) => row.inputSource === "pilot" && Number.isFinite(row.queueMs),
    ),
  );
  assert(!JSON.stringify(rows).includes("private request"));
});

test("authority checks that abort reentrantly cannot strand a cancelled queue entry", async () => {
  const input = new InputArbiter();
  const held = await input.acquire();
  const controller = new AbortController();
  await assert.rejects(
    input.acquire({
      signal: controller.signal,
      check: () => controller.abort(),
    }),
    /abort/i,
  );
  assert.equal(input.snapshot().queued, 0);
  held.release();
  let calls = 0;
  const next = new AbortController();
  await assert.rejects(
    input.acquire({
      signal: next.signal,
      check: () => {
        if (++calls === 2) next.abort();
      },
    }),
    /abort/i,
  );
  assert(!input.snapshot().active);
});

test("a failed explicit mouse-up remains held until final native cleanup succeeds", async () => {
  const input = new InputArbiter(),
    seen = [];
  let releaseCalls = 0;
  const ctx = controls(input, {
    mouseButton: (_point, down) => {
      seen.push(down);
      if (!down && ++releaseCalls === 1) throw Error("up failed");
    },
    press: () => assert.fail("A following input ran after a failed up."),
  });
  const receipt = { completed: 0 };
  await assert.rejects(
    execute(
      [
        { action: "down" },
        { action: "up" },
        { action: "press", text: "enter" },
      ],
      ctx,
      new AbortController().signal,
      receipt,
    ),
    /up failed/,
  );
  assert.deepEqual(seen, [true, false, false]);
  assert.equal(receipt.releasePending, false);
  assert(!input.snapshot().active);
  assert(!input.snapshot().blocked);
});

test("explicit release failure stops the batch before typing with a stuck modifier", async () => {
  const input = new InputArbiter();
  let released = 0;
  const ctx = controls(input, {
    modifier: (_key, down) => {
      if (!down && ++released === 1) throw Error("key release failed");
    },
    press: () => assert.fail("A key was sent with its modifier still held."),
  });
  const receipt = { completed: 0 };
  await assert.rejects(
    execute(
      [
        { action: "keydown", text: "shift" },
        { action: "release" },
        { action: "press", text: "enter" },
      ],
      ctx,
      new AbortController().signal,
      receipt,
    ),
    /release an input/,
  );
  assert.equal(released, 2);
  assert.equal(receipt.releasePending, false);
  assert(!input.snapshot().blocked);
});

test("bookkeeping failure in finally still releases native keys and its input lease", async () => {
  const input = new InputArbiter(),
    seen = [];
  const ctx = controls(input, { modifier: (_key, down) => seen.push(down) });
  ctx.effects = {
    context: { token: { scope: "desktop", goalId: 1, revision: 1 } },
    ledger: {
      prepare: () => 1,
      transition() {},
      context() {
        throw Error("receipt failure");
      },
    },
  };
  await assert.rejects(
    execute(
      [{ action: "keydown", text: "shift" }],
      ctx,
      new AbortController().signal,
      { completed: 0 },
    ),
    /receipt failure/,
  );
  assert.deepEqual(seen, [true, false]);
  assert(!input.snapshot().active);
  assert(!input.snapshot().blocked);
});
