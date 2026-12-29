const test = require("node:test");
const assert = require("node:assert/strict");
const { groundLocalFirst, verifiedPoint } = require("../app/pilot/grounding");
const flush = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};
const hit = (x = 500, y = 500) =>
  JSON.stringify({ found: true, x, y, confidence: 0.96 });
function setup(t, ask, extra = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  const request = groundLocalFirst({
    image: "current-after",
    fallback: { x: 500, y: 500 },
    columns: 2,
    rows: 2,
    recoveryMs: 1000,
    hedgeMs: 100,
    deadlineMs: 600,
    emptyGraceMs: 400,
    graceMs: 0,
    crop(image) {
      assert.equal(image, "current-after");
      return "same-frame-crop";
    },
    ask(params) {
      calls.push(params);
      assert.equal(params.reference, "current-after");
      return ask(params);
    },
    ...extra,
  });
  return { calls, request };
}
test("a nearby local hit uses one request without a grid fan-out", async (t) => {
  const { calls, request } = setup(t, async () => hit());
  const result = await request;
  assert(verifiedPoint(result));
  assert.equal(result.path, "local");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].signal.aborted, true);
});
test("a definite local miss widens immediately, without waiting for hedge or re-posting zoom", async (t) => {
  const { calls, request } = setup(t, async ({ total, region }) =>
    total === 1
      ? '{"found":false}'
      : hit(
          ((500 - region.x) * 1000) / region.w,
          ((500 - region.y) * 1000) / region.h,
        ),
  );
  const result = await request;
  assert(verifiedPoint(result));
  assert.equal(result.path, "expanded");
  assert.equal(result.wideningReason, "local-miss");
  assert.equal(calls.length, 5);
  assert.equal(calls.filter((c) => c.total === 1).length, 1);
});
test("a slow local request overlaps global recovery, but disagreement cannot race past the safety check", async (t) => {
  let finish;
  const { calls, request } = setup(t, ({ total, region }) =>
    total === 1
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : Promise.resolve(
          region.x === 0
            ? hit(
                ((100 - region.x) * 1000) / region.w,
                ((500 - region.y) * 1000) / region.h,
              )
            : '{"found":false}',
        ),
  );
  let done = false;
  request.then(() => {
    done = true;
  });
  await flush();
  assert.equal(calls.length, 1);
  t.mock.timers.tick(100);
  await flush();
  assert.equal(calls.length, 5);
  assert.equal(
    done,
    false,
    "conflicting grid must wait for the existing local vote",
  );
  finish(hit());
  const result = await request;
  assert.equal(result.path, "expanded");
  assert.equal(result.wideningReason, "slow-local");
  assert.equal(verifiedPoint(result), false);
});
test("local jumps require independent corroboration even at high confidence", async (t) => {
  const { request, calls } = setup(t, async ({ total }) =>
    total === 1 ? hit(800, 500) : '{"found":false}',
  );
  const result = await request;
  assert.equal(result.wideningReason, "local-shift");
  assert.equal(result.rejection, "uncorroborated-zoom-shift");
  assert.equal(verifiedPoint(result), false);
  assert.equal(calls.length, 5);
});
test("hedged requests share the original hard deadline, even when adapters ignore abort", async (t) => {
  const { request, calls } = setup(t, () => new Promise(() => {}));
  await flush();
  t.mock.timers.tick(100);
  await flush();
  assert.equal(calls.length, 5);
  t.mock.timers.tick(900);
  const result = await request;
  assert.equal(result.path, "timeout");
  assert.equal(result.rejection, "grounding-timeout");
  assert.equal(verifiedPoint(result), false);
  assert(calls.every((c) => c.signal.aborted));
});
test("caller cancellation wins over a late local hit and prevents widening", async (t) => {
  let finish;
  const controller = new AbortController();
  const { request, calls } = setup(
    t,
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
    { signal: controller.signal },
  );
  const rejected = assert.rejects(request, /new goal/);
  controller.abort(new Error("new goal"));
  await rejected;
  finish(hit());
  t.mock.timers.tick(2000);
  await flush();
  assert.equal(calls.length, 1);
});
test("attention crop uses the current AFTER and unpads normalized coordinates exactly once", async (t) => {
  const region = { x: 300, y: 400, w: 400, h: 200 };
  const { request } = setup(
    t,
    async ({ region: actual, viewport }) => {
      assert.deepEqual(actual, region);
      assert.deepEqual(viewport, [0, 250, 1000, 500]);
      return hit();
    },
    {
      region,
      crop: () => ({
        image: "padded-current-after",
        viewport: [0, 250, 1000, 500],
      }),
    },
  );
  const result = await request;
  assert.equal(result.localSource, "attention");
  assert.equal(result.path, "local");
  assert.deepEqual([result.x, result.y], [500, 500]);
});
test("invalid or unrelated attention falls back to ordinary local zoom", async (t) => {
  const { request } = setup(
    t,
    async ({ region }) => {
      assert.deepEqual(region, { x: 300, y: 300, w: 400, h: 400 });
      return hit();
    },
    { region: { x: 0, y: 0, w: 100, h: 100 } },
  );
  assert.equal((await request).localSource, "planner");
});
