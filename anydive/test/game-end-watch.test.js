const test = require("node:test");
const assert = require("node:assert/strict");
const { GameEndWatch, parse, cropRegion } = require("../app/game-end-watch");
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
};
function fixture(t, options = {}) {
  let now = 0,
    allowed = true;
  const ends = [],
    frames = [];
  const watch = new GameEndWatch({
    clock: () => now,
    capture: async () => {
      const frame = { url: "data:image/jpeg;base64,AA==", at: now };
      frames.push(frame);
      return frame;
    },
    route: () => ({}),
    current: () => allowed,
    detect: async () => "game-over",
    ended: (reason) => ends.push(reason),
    ...options,
  });
  t.after(() => watch.stop());
  watch.start({ epoch: 1 });
  return {
    watch,
    ends,
    frames,
    advance: (ms = 1600) => (now += ms),
    revoke: () => (allowed = false),
  };
}
test("only a confident terminal screen can stop a round; pause/title/unknown/low confidence are not ends", () => {
  const read = (v) => parse({ content: JSON.stringify(v) });
  assert.equal(
    read({ phase: "over", evidence: "game-over", confidence: 0.99 }),
    "game-over",
  );
  for (const phase of ["playing", "unknown"])
    assert.equal(read({ phase, evidence: "results", confidence: 0.99 }), "");
  assert.equal(
    read({ phase: "over", evidence: "results", confidence: 0.6 }),
    "",
  );
  assert.equal(read({ phase: "over", evidence: "none", confidence: 0.99 }), "");
  assert.throws(() => parse({ tool_calls: [{}], content: "{}" }), /tools/);
  assert.throws(
    () => read({ phase: "over", evidence: "click", confidence: 1 }),
    /Invalid/,
  );
});
test("two fresh confirmed captures end exactly once, without any voice event", async (t) => {
  const f = fixture(t);
  await f.watch.offer();
  assert.deepEqual(f.ends, []);
  assert.equal(await f.watch.offer(), false);
  f.advance();
  await f.watch.offer();
  assert.deepEqual(f.ends, ["completed"]);
  f.advance();
  await f.watch.offer();
  assert.equal(f.frames.length, 2);
});
test("nonterminal evidence resets confirmation; in-flight work has no backlog", async (t) => {
  const f = fixture(t);
  await f.watch.offer();
  f.watch.detect = async () => "";
  f.advance();
  await f.watch.offer();
  const pending = deferred();
  f.watch.detect = () => pending.promise;
  f.advance();
  const working = f.watch.offer();
  assert.equal(await f.watch.offer(), false);
  pending.resolve("game-over");
  await working;
  assert.deepEqual(f.ends, []);
  f.watch.detect = async () => "game-over";
  f.advance();
  await f.watch.offer();
  assert.deepEqual(f.ends, ["completed"]);
});
test("revoked authority, new epoch, or stopped loop discards late results", async (t) => {
  const pending = deferred();
  const f = fixture(t, { detect: () => pending.promise });
  const working = f.watch.offer();
  f.revoke();
  f.watch.stop("consent-revoked");
  pending.resolve("game-over");
  await working;
  assert.deepEqual(f.ends, ["consent-revoked"]);
  assert.equal(f.watch.goal, null);
});
test("errors and finite budgets stop instead of retrying/spending forever", async (t) => {
  const f = fixture(t, { requests: 1 });
  await f.watch.offer();
  f.advance();
  await f.watch.offer();
  assert.equal(f.ends.at(-1), "budget");
  f.watch.start({ epoch: 2 });
  f.watch.detect = () => {
    throw Error("provider failed");
  };
  await f.watch.offer();
  assert.equal(f.ends.at(-1), "failed");
});
test("an uncancellable late capture is never uploaded after context withdrawal", async (t) => {
  const pending = deferred();
  let calls = 0;
  const f = fixture(t, {
    capture: () => pending.promise,
    detect: () => {
      calls++;
      return "game-over";
    },
  });
  const work = f.watch.offer();
  f.watch.stop();
  pending.resolve({ url: "data:image/jpeg;base64,AA==", at: 0 });
  await work;
  assert.equal(calls, 0);
});
test("game-region crop preserves non-primary/negative monitor coordinates and retina scaling", () => {
  const target = { x: -1200, y: 50, width: 1000, height: 600 };
  const region = { x: -1100, y: 100, width: 500, height: 300 };
  assert.deepEqual(cropRegion(target, region, { width: 2000, height: 1200 }), {
    x: 200,
    y: 100,
    width: 1000,
    height: 600,
  });
  assert.throws(
    () =>
      cropRegion(
        target,
        { ...region, x: -1500 },
        { width: 2000, height: 1200 },
      ),
    /matches/,
  );
});

test(
  "foreground capture preemption yields game-end observation without switching off its subscription",
  { timeout: 1500 },
  async (t) => {
    const { HarnessBus } = require("../app/harness/bus");
    const { CaptureBroker } = require("../app/harness/capture-broker");
    const broker = new CaptureBroker({ harness: new HarnessBus() });
    const entered = Promise.withResolvers();
    const reports = [];
    const f = fixture(t, { report: (state) => reports.push(state) });
    f.watch.capture = async (_, signal) => {
      await broker.frame(
        { key: "game", signal, background: true, reusable: false },
        () => {
          entered.resolve();
          return new Promise(() => {});
        },
      );
      assert.fail("Preempted game image cannot reach the model.");
    };
    const pending = f.watch.offer();
    await entered.promise;
    await broker.frame({ key: "desktop", reusable: false }, async () => ({
      images: ["fresh"],
    }));
    await pending;
    assert(f.watch.goal);
    assert.deepEqual(f.ends, []);
    assert.deepEqual(reports, ["yielded"]);
    assert.equal(broker.scheduler.snapshot().active, 0);
    f.watch.capture = async () => ({ url: "image", at: f.advance() });
    f.advance();
    await f.watch.offer();
    assert.deepEqual(f.ends, []);
    f.advance();
    await f.watch.offer();
    assert.deepEqual(f.ends, ["completed"]);
  },
);

test("a cached game frame cannot count twice toward end-of-round confirmation", async (t) => {
  let calls = 0;
  const f = fixture(t, {
    intervalMs: 0,
    capture: async () => ({ url: "image", at: 0 }),
    detect: async () => {
      calls++;
      return "game-over";
    },
  });
  await f.watch.offer();
  f.advance(100);
  await f.watch.offer();
  assert.equal(calls, 1);
  assert.deepEqual(f.ends, []);
  assert(f.watch.goal);
});

for (const at of [undefined, NaN, 100]) {
  test(`invalid game frame clock (${at}) cannot produce an end event`, async (t) => {
    const f = fixture(t, {
      capture: async () => ({ url: "image", at }),
      detect: () => assert.fail(),
    });
    await f.watch.offer();
    assert.deepEqual(f.ends, ["failed"]);
  });
}
