const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: tick } = require("node:timers/promises");
const { WorkScheduler, modelPriority } = require("../app/harness/scheduler");

test("background cannot occupy foreground reserve; release is idempotent", async () => {
  const s = new WorkScheduler({ capacity: 3, foregroundReserve: 1 });
  const first = await s.acquire({ priority: "P3" });
  const second = await s.acquire({ priority: "P2" });
  const waiting = s.acquire({ priority: "P3" });
  assert.equal(s.snapshot().queued, 1);
  const owner = await s.acquire({ priority: "P1" });
  assert.equal(s.snapshot().active, 3);
  assert.equal(first.signal.aborted, false);
  first.release();
  first.release();
  const third = await waiting;
  assert.equal(s.snapshot().active, 3);
  second.release();
  third.release();
  owner.release();
  assert.equal(s.snapshot().active, 0);
});

test("foreground preempts a lower-priority lease even without spare capacity", async () => {
  const s = new WorkScheduler({ capacity: 2, foregroundReserve: 0 });
  const visual = await s.acquire({ priority: "P2" });
  const summary = await s.acquire({ priority: "P3" });
  const owner = await s.acquire({ priority: "P1" });
  assert.equal(summary.signal.aborted, true);
  assert.equal(summary.signal.reason.name, "AbortError");
  assert.equal(visual.signal.aborted, false);
  summary.release();
  assert.equal(s.snapshot().active, 2);
  visual.release();
  owner.release();
});

test("endpoint bottlenecks only preempt work at the affected endpoint", async () => {
  const s = new WorkScheduler({ capacity: 4, perResource: 1 });
  const a = await s.acquire({ resource: "a", priority: "P2" });
  const b = await s.acquire({ resource: "b", priority: "P3" });
  const owner = await s.acquire({ resource: "a" });
  assert.equal(a.signal.aborted, true);
  assert.equal(b.signal.aborted, false);
  b.release();
  owner.release();
});

test("foreground waits rather than cancelling another foreground task", async () => {
  const s = new WorkScheduler({ capacity: 1 });
  const first = await s.acquire();
  const second = s.acquire({ priority: "P0" });
  assert.equal(first.signal.aborted, false);
  assert.equal(s.snapshot().queued, 1);
  first.release();
  (await second).release();
});

test("queued latest-only observations replace waiting work, not the active one", async () => {
  const s = new WorkScheduler({ capacity: 1 });
  const running = await s.acquire({ priority: "P2", key: "camera" });
  const first = s.acquire({ priority: "P2", key: "camera" });
  const rejected = assert.rejects(first, { name: "AbortError" });
  const latest = s.acquire({ priority: "P2", key: "camera" });
  await rejected;
  assert.equal(running.signal.aborted, false);
  assert.equal(s.snapshot().queued, 1);
  running.release();
  (await latest).release();
});

test("caller cancellation removes queued work before it can dispatch", async () => {
  const s = new WorkScheduler({ capacity: 1 });
  const first = await s.acquire();
  const ctrl = new AbortController();
  const waiting = s.acquire({ signal: ctrl.signal });
  const rejected = assert.rejects(waiting, { name: "AbortError" });
  ctrl.abort();
  await rejected;
  first.release();
  assert.equal(s.snapshot().queued, 0);
  assert.equal(s.snapshot().active, 0);
  await assert.rejects(s.acquire({ signal: ctrl.signal }), {
    name: "AbortError",
  });
});

test("cancelling active work immediately frees the LOCAL lease", async () => {
  const s = new WorkScheduler({ capacity: 1 });
  const ctrl = new AbortController();
  const active = await s.acquire({ signal: ctrl.signal });
  const waiting = s.acquire();
  ctrl.abort();
  const next = await waiting;
  active.release();
  assert.equal(s.snapshot().active, 1);
  next.release();
});

test("bounded queues evict lower-priority pending work for a user request", async () => {
  const s = new WorkScheduler({ capacity: 1, maxQueued: 1 });
  const active = await s.acquire();
  const background = s.acquire({ priority: "P3" });
  const evicted = assert.rejects(background, { name: "AbortError" });
  const owner = s.acquire();
  await evicted;
  await assert.rejects(s.acquire(), { code: "HARNESS_QUEUE_FULL" });
  active.release();
  (await owner).release();
});

test("queued jobs use priority, then FIFO; queue delay is measured", async () => {
  let now = 5;
  const s = new WorkScheduler({ capacity: 1, clock: () => now });
  const active = await s.acquire();
  const low = s.acquire({ priority: "P3" });
  const first = s.acquire();
  const second = s.acquire();
  now = 25;
  active.release();
  const a = await first;
  assert.equal(a.queueMs, 20);
  a.release();
  (await second).release();
  (await low).release();
  await tick();
  assert.equal(s.snapshot().queued, 0);
});

test("invalid limits/priorities fail, request profile does not choose a model", async () => {
  assert.throws(() => new WorkScheduler({ capacity: 0 }));
  assert.throws(() => new WorkScheduler({ foregroundReserve: -1 }));
  const s = new WorkScheduler();
  await assert.rejects(s.acquire({ priority: "unknown" }));
  assert.equal(modelPriority("summary"), "P3");
  assert.equal(modelPriority("prefill"), "P3");
  assert.equal(modelPriority("fast"), "P1");
  assert.equal(modelPriority("deliberate"), "P2");
  assert.equal(modelPriority("task"), "P1");
});
