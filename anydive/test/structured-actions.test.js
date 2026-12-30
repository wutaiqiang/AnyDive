const test = require("node:test");
const assert = require("node:assert/strict");
const {
  StructuredActions,
  controlTarget,
} = require("../app/pilot/structured-actions");
const { parse, planBatch } = require("../app/pilot/dsl");
const { execute } = require("../app/pilot/execute");
const { EffectLedger } = require("../app/harness/effect-ledger");
const { TaskState } = require("../app/pilot/task-state");

test("only typed controls and bounded absolute player values are accepted", () => {
  assert.deepEqual(parse('activate "button:Search"')[0], {
    action: "activate",
    text: "button:Search",
  });
  for (const command of [
    "media_pause",
    "media_play",
    "media_seek 42.5",
    "media_volume 0.25",
  ])
    assert.equal(parse(command).length, 1);
  for (const command of [
    'activate "javascript:alert(1)"',
    'activate "button:"',
    "media_pause now",
    "media_seek -1",
    "media_volume 2",
    "media_seek Infinity",
  ])
    assert.throws(() => parse(command), command);
  assert.equal(controlTarget("button:\nSend"), null);
  assert(planBatch('activate "button:Search"\ntype "blind suffix"').discarded);
  assert(planBatch('click 20,20\nactivate "button:Search"').discarded);
});

function fixture({
  count = 1,
  result = { status: "dispatched" },
  match = true,
} = {}) {
  let app = "Browser",
    epoch = 1,
    sends = 0;
  const calls = [];
  const controls = Array.from({ length: count }, (_, i) => ({
    id: `c${i}`,
    role: "button",
    name: "Search",
  }));
  const access = {
    async run(method) {
      calls.push(method);
      return method === "snapshot"
        ? { window: "w1", controls }
        : method === "matches"
          ? match
          : result;
    },
  };
  const router = new StructuredActions({
    access,
    foreground: () => app,
    context: () => epoch,
  });
  const options = {
    signal: new AbortController().signal,
    check() {},
    dispatch() {
      sends++;
    },
  };
  return {
    router,
    access,
    options,
    calls,
    sends: () => sends,
    app: (v) => {
      app = v;
    },
    epoch: (v) => {
      epoch = v;
    },
  };
}
test("native route uses unique measured controls and never guesses a coordinate", async () => {
  const f = fixture();
  const result = await f.router.run(
    parse('activate "button:Search"')[0],
    f.options,
  );
  assert.equal(result.status, "dispatched");
  assert.deepEqual(f.calls, ["snapshot", "matches", "activate"]);
  assert.equal(f.sends(), 1);
  assert.equal(result.route, "accessibility");
});
test("missing/ambiguous/stale AX controls return no-dispatch, leaving alternate routes available", async () => {
  for (const options of [{ count: 0 }, { count: 2 }, { match: false }]) {
    const f = fixture(options);
    const result = await f.router.run(
      parse('activate "button:Search"')[0],
      f.options,
    );
    assert.equal(result.status, "not-dispatched");
    assert.equal(f.sends(), 0);
  }
  const f = fixture();
  const original = f.access.run;
  f.access.run = async (...args) => {
    const value = await original(...args);
    f.epoch(2);
    return value;
  };
  assert.equal(
    (await f.router.run(parse('activate "button:Search"')[0], f.options))
      .status,
    "not-dispatched",
  );
  assert.equal(f.sends(), 0);
});
test("a timed-out AX operation is unknown, not permission to issue a second click", async () => {
  const f = fixture({ result: null });
  assert.equal(
    (await f.router.run(parse('activate "button:Search"')[0], f.options))
      .status,
    "unknown",
  );
  assert.equal(f.sends(), 1);
});
function executor(result) {
  const ledger = new EffectLedger();
  let calls = 0;
  const ctx = {
    bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    point: () => ({ x: 1, y: 1 }),
    taken: () => null,
    driver: { keyAgeMs: () => Infinity, clickAgeMs: () => Infinity },
    effects: {
      ledger,
      context: {
        token: { scope: "desktop", goalId: 1, revision: 1 },
        app: "Browser",
        display: 1,
      },
    },
    structuredAction: async (step, { dispatch }) => {
      await dispatch();
      calls++;
      return result;
    },
  };
  return { ctx, ledger, calls: () => calls };
}
test("structured routes share the effect ledger and unknown dispatches cannot be replayed", async () => {
  const f = executor({ status: "unknown", route: "accessibility" });
  const receipt = { frame: 1, completed: 0 };
  await execute(
    parse('activate "button:Send"'),
    f.ctx,
    new AbortController().signal,
    receipt,
  );
  assert.equal(receipt.completed, 0);
  assert.equal(f.ledger.context()[0].state, "unknown");
  await assert.rejects(
    execute(
      parse('activate "button:Send"'),
      f.ctx,
      new AbortController().signal,
      { frame: 2, completed: 0 },
    ),
    /matching input/,
  );
  assert.equal(f.calls(), 1);
});
test("definite no-dispatch and measured media success are different receipts", async () => {
  for (const status of ["not-dispatched", "verified"]) {
    const f = executor({ status, route: "browser-dom" });
    const receipt = { frame: 1, completed: 0 };
    await execute(
      parse("media_pause"),
      f.ctx,
      new AbortController().signal,
      receipt,
    );
    assert.equal(
      f.ledger.context()[0].state,
      status === "verified" ? "verified" : "failed",
    );
    assert.equal(receipt.completed, status === "verified" ? 1 : 0);
    assert.equal(
      receipt.structuredEvidence?.outcome,
      status === "verified" ? "verified" : undefined,
    );
  }
});
test("absolute pause may set an unknown state; blind toggle may not", () => {
  const state = new TaskState("暂停视频");
  assert.equal(state.intent.kind, "media");
  assert.equal(state.before(parse("media_pause")), null);
  assert.equal(state.before(parse("press space")).code, "media-unverified");
  assert(state.before(parse("media_play")));
});

test("manual takeover during interface preparation prevents structured dispatch", async () => {
  const f = executor({ status: "verified" });
  let takeover = false;
  f.ctx.taken = () => (takeover ? "Paused · Pointer moved" : false);
  f.ctx.structuredAction = async (_step, { dispatch }) => {
    takeover = true;
    await dispatch();
    assert.fail("input must not follow manual takeover");
  };
  await assert.rejects(
    execute(parse("media_pause"), f.ctx, new AbortController().signal, {
      frame: 1,
      completed: 0,
    }),
    /Pointer moved/,
  );
  assert.equal(f.ledger.context().length, 0);
});

test("unknown structured effects cannot be replayed by changing to pointer/keyboard; independent preparation remains possible", async () => {
  const f = executor({ status: "unknown", route: "accessibility" });
  await execute(
    parse('activate "button:Send"'),
    f.ctx,
    new AbortController().signal,
    { frame: 1, completed: 0 },
  );
  assert.throws(
    () =>
      f.ledger.assertReplaySafe(
        { action: "click", x: 100, y: 200 },
        { app: "Browser", display: 1 },
      ),
    /matching input/,
  );
  assert.throws(
    () =>
      f.ledger.assertReplaySafe(
        { action: "press", text: "enter" },
        { app: "Browser", display: 1 },
      ),
    /matching input/,
  );
  assert.doesNotThrow(() =>
    f.ledger.assertReplaySafe(
      { action: "hotkey", text: "meta+f" },
      { app: "Browser", display: 1 },
    ),
  );
  assert.doesNotThrow(() =>
    f.ledger.assertReplaySafe(
      { action: "switch", text: "Notes" },
      { app: "Browser", display: 1 },
    ),
  );
});

test("non-player adapter evidence reaches the effect ledger without fabricated playback text", async () => {
  const f = executor({
    status: "verified",
    route: "accessibility",
    evidence: {
      source: "native-ax",
      detail: "Search field expanded in the bound window.",
      observedAt: 123,
    },
  });
  const receipt = { frame: 1, completed: 0 };
  await execute(
    parse('activate "button:Search"'),
    f.ctx,
    new AbortController().signal,
    receipt,
  );
  assert.equal(receipt.structuredEvidence.evidenceSource, "structured-state");
  assert.equal(receipt.structuredEvidence.adapterSource, "native-ax");
  assert.equal(receipt.structuredEvidence.observedAt, 123);
  assert.equal(
    receipt.structuredEvidence.evidence,
    "Search field expanded in the bound window.",
  );
  assert.doesNotMatch(JSON.stringify(f.ledger.context()), /player|playback/);
});
