const test = require("node:test");
const assert = require("node:assert/strict");
const { OutputLane } = require("../app/harness/output-lane");
const { setImmediate: tick } = require("node:timers/promises");
const owner = { scope: "desktop", goalId: 1, revision: 1 };
function fixture(deliver, memory = {}, token = owner) {
  const controller = new AbortController();
  return {
    controller,
    memory,
    lane: new OutputLane({ memory, token, signal: controller.signal, deliver }),
  };
}
test("output backpressure is independent of payload type, and current receipt is not whole-task completion", async () => {
  const first = Promise.withResolvers();
  const f = fixture(async (text) => {
    if (text === "one") await first.promise;
    return { spoken: false };
  });
  await f.lane.submit({
    purpose: "explanation",
    text: "one",
    source: { frame: 1 },
  });
  const state = f.lane.context();
  let queued = false;
  const next = f.lane
    .submit({ purpose: "translation", text: "two", source: { turn: 7 } })
    .then(() => (queued = true));
  await tick();
  assert.equal(queued, false);
  assert.equal(state.outputs[0].state, "queued");
  first.resolve();
  await next;
  await f.lane.drain();
  assert(
    f.lane.rows.every((r) => r.state === "delivered" && r.channel === "text"),
  );
  assert.equal(state.outputs[0].state, "queued");
});
test("abort releases the lane even if its output adapter never settles", async () => {
  const f = fixture(() => new Promise(() => {}));
  await f.lane.submit({
    purpose: "explanation",
    text: "pending",
    source: { frame: 1 },
  });
  const done = f.lane.drain();
  f.controller.abort(new DOMException("steered", "AbortError"));
  await assert.rejects(done, /steered/);
  assert.equal(f.lane.rows[0].state, "interrupted");
});
test("goal replacement cannot inherit receipts; late old delivery cannot update replacement", async () => {
  const delayed = Promise.withResolvers(),
    memory = {};
  const old = fixture(() => delayed.promise, memory);
  await old.lane.submit({
    purpose: "reading",
    text: "old",
    source: { frame: 1 },
  });
  old.controller.abort(new DOMException("replaced", "AbortError"));
  const next = fixture(async () => ({ spoken: true }), memory, {
    ...owner,
    goalId: 2,
  });
  await next.lane.submit({
    purpose: "explanation",
    text: "new",
    source: { frame: 2 },
  });
  await next.lane.drain();
  delayed.resolve({ spoken: true });
  await tick();
  assert.equal(old.lane.rows[0].state, "interrupted");
  assert.deepEqual(
    memory.outputJournal.rows.map((r) => [r.text, r.state]),
    [["new", "delivered"]],
  );
});
test("interrupted playback receipt is not successful delivery", async () => {
  const f = fixture(async () => ({ completed: false }));
  await f.lane.submit({
    purpose: "explanation",
    text: "pending",
    source: { frame: 1 },
  });
  await assert.rejects(f.lane.drain(), /interrupted/);
  assert.equal(f.lane.rows[0].state, "interrupted");
});

test("simultaneous producers cannot bypass output serialization or create an unbounded queue", async () => {
  const first = Promise.withResolvers(),
    started = [];
  const f = fixture(async (text) => {
    started.push(text);
    if (text === "one") await first.promise;
  });
  const a = f.lane.submit({ purpose: "explanation", text: "one", source: {} });
  const b = f.lane.submit({ purpose: "explanation", text: "two", source: {} });
  await assert.rejects(
    f.lane.submit({ purpose: "explanation", text: "three", source: {} }),
    /lane is full/,
  );
  await a;
  await tick();
  assert.deepEqual(started, ["one"]);
  first.resolve();
  await b;
  await f.lane.drain();
  assert.deepEqual(started, ["one", "two"]);
});
