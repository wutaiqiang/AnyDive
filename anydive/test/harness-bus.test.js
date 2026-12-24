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
