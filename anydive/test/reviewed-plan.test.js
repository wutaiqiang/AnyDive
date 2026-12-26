const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: tick } = require("node:timers/promises");
const { reviewedPlan } = require("../app/pilot/reviewed-plan");

test("decisive eyes release the join without waiting for a noncooperative draft", async () => {
  const late = Promise.withResolvers();
  const eye = Promise.withResolvers();
  const result = reviewedPlan(late.promise, eye.promise);
  eye.resolve("opened");
  assert.deepEqual(await result, { preempted: true });
  late.resolve("obsolete scroll");
  await tick();
});

test("same-turn ready terminal reply is retained; uncertain eyes cannot certify a result", async () => {
  assert.deepEqual(
    await reviewedPlan(Promise.resolve("done"), Promise.resolve("opened")),
    {
      result: "done",
      preempted: false,
    },
  );
  const late = Promise.withResolvers();
  let settled = false;
  const result = reviewedPlan(late.promise, Promise.resolve("uncertain"));
  result.then(() => {
    settled = true;
  });
  await tick();
  assert.equal(settled, false);
  late.resolve("inspect current page");
  assert.deepEqual(await result, {
    result: "inspect current page",
    preempted: false,
  });
});

test("late review and failed draft cannot revive a cancelled goal or hide confirmed arrival", async () => {
  const ctl = new AbortController();
  const eye = Promise.withResolvers(),
    late = Promise.withResolvers();
  const result = reviewedPlan(late.promise, eye.promise, {
    signal: ctl.signal,
  });
  ctl.abort();
  await assert.rejects(result, { name: "AbortError" });
  eye.resolve("opened");
  late.resolve("old reply");
  assert.deepEqual(
    await reviewedPlan(
      Promise.reject(Error("draft failed")),
      Promise.resolve("opened"),
    ),
    { preempted: true },
  );
  await assert.rejects(
    reviewedPlan(
      Promise.reject(Error("draft failed")),
      Promise.resolve("uncertain"),
    ),
    /draft failed/,
  );
});

test("exhausted correction budget can stop a slow draft without authorizing a third attempt", async () => {
  const late = Promise.withResolvers();
  assert.deepEqual(
    await reviewedPlan(late.promise, Promise.resolve("still-list"), {
      decisive: () => true,
    }),
    { preempted: true },
  );
  late.resolve("third click");
});
