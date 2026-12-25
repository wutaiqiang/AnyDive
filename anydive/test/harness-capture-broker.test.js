const test = require("node:test");
const assert = require("node:assert/strict");
const { CaptureBroker } = require("../app/harness/capture-broker");
const { HarnessBus } = require("../app/harness/bus");
const { ScreenSemantic } = require("../app/harness/screen-semantic");
const tick = () => new Promise(setImmediate);

test("foreground and observer share one captured frame, age and sample identity", async () => {
  let now = 100,
    captures = 0;
  const broker = new CaptureBroker({ clock: () => now });
  const gate = Promise.withResolvers();
  const foreground = broker.frame({ key: "display-1-app-A" }, async () => {
    captures++;
    await gate.promise;
    return { images: ["screen"], meta: { frameTime: 100 } };
  });
  const observation = broker.frame(
    { key: "display-1-app-A", background: true },
    () => assert.fail("Duplicate capture"),
  );
  gate.resolve();
  const [first, second] = await Promise.all([foreground, observation]);
  assert.equal(captures, 1);
  assert.equal(first.meta.captureSequence, second.meta.captureSequence);
  now = 200;
  const reused = await broker.frame(
    { key: "display-1-app-A", background: true },
    () => assert.fail("Captured instead of reusing"),
  );
  assert.equal(reused.meta.frameTime, 100);
  assert(reused.metrics.reused);
  const semantic = new ScreenSemantic({
    clock: () => now,
    grab: async () => ({ frame: reused, image: reused.images[0] }),
  });
  await semantic.refresh();
  const previous = semantic.latestFrame();
  await semantic.refresh();
  assert.equal(semantic.latestFrame().sequence, previous.sequence);
  assert.equal(semantic.latestFrame().at, 100);
  semantic.stop();
});
test("foreground never reuses an observation and preempts noncooperative background capture", async () => {
  const broker = new CaptureBroker();
  const began = Promise.withResolvers(),
    late = Promise.withResolvers();
  const background = broker.frame(
    { key: "same", background: true },
    async () => {
      began.resolve();
      return late.promise;
    },
  );
  const rejected = assert.rejects(background, /Preempted/);
  await began.promise;
  const foreground = await broker.frame({ key: "same" }, async () => ({
    images: ["fresh"],
    meta: { frameTime: performance.now() },
  }));
  await rejected;
  late.resolve({ images: ["stale"], meta: { frameTime: 0 } });
  await tick();
  const cache = await broker.frame({ key: "same", background: true }, () =>
    assert.fail(),
  );
  assert.equal(cache.images[0], foreground.images[0]);
  assert.equal(broker.scheduler.snapshot().active, 0);
});
test("source invalidation cancels captures and cannot populate the replacement context", async () => {
  const bus = new HarnessBus();
  const broker = new CaptureBroker({ harness: bus });
  const began = Promise.withResolvers(),
    late = Promise.withResolvers();
  const pending = broker.frame({ key: "A" }, async () => {
    began.resolve();
    return late.promise;
  });
  const rejected = assert.rejects(pending, /screen closed/);
  await began.promise;
  bus.invalidateSource("screen", "screen closed");
  await rejected;
  late.resolve({ images: ["stale"] });
  await tick();
  assert.equal(broker.cached, null);
  assert.equal(bus.work.active.size, 0);
});
test("app/display changes, expiry and detail crops are never reused as a full overview", async () => {
  let now = 100,
    captures = 0;
  const broker = new CaptureBroker({ clock: () => now });
  const grab = async () => {
    captures++;
    return { images: ["screen"], meta: { frameTime: now } };
  };
  await broker.frame({ key: "A" }, grab);
  await broker.frame({ key: "B", background: true }, grab);
  now = 5000;
  await broker.frame({ key: "B", background: true }, grab);
  assert.equal(captures, 3);
  broker.clear();
  await broker.frame({ key: "B", reusable: false }, async () => ({
    images: ["overview", "crop"],
  }));
  await broker.frame({ key: "B", background: true }, grab);
  assert.equal(captures, 4);
});
test("cancelling a follower does not cancel the foreground owner", async () => {
  const broker = new CaptureBroker();
  const late = Promise.withResolvers(),
    ctrl = new AbortController();
  const first = broker.frame({ key: "A" }, () => late.promise);
  const follower = broker.frame(
    { key: "A", background: true, signal: ctrl.signal },
    () => assert.fail(),
  );
  const rejected = assert.rejects(follower);
  ctrl.abort();
  await rejected;
  late.resolve({ images: ["owner"] });
  assert.equal((await first).images[0], "owner");
});

test("clearing capture context fences in-flight frames and detail readers never borrow overview", async () => {
  const broker = new CaptureBroker();
  await broker.frame({ key: "A" }, async () => ({ images: ["overview"] }));
  const detail = await broker.frame(
    { key: "A", background: true, reusable: false },
    async () => ({ images: ["crop"] }),
  );
  assert.equal(detail.images[0], "crop");
  const ready = Promise.withResolvers(),
    late = Promise.withResolvers();
  const old = broker.frame({ key: "A" }, async () => {
    ready.resolve();
    return late.promise;
  });
  const rejected = assert.rejects(old, /Capture context changed/);
  await ready.promise;
  broker.clear();
  late.resolve({ images: ["old"] });
  await rejected;
  assert.equal(broker.cached, null);
});

test("clearing capture admission releases a stalled foreground without waiting for its adapter", async () => {
  const broker = new CaptureBroker(),
    ready = Promise.withResolvers(),
    late = Promise.withResolvers();
  const old = broker.frame({ key: "A" }, () => {
    ready.resolve();
    return late.promise;
  });
  const rejected = assert.rejects(old, { name: "AbortError" });
  await ready.promise;
  broker.clear();
  await rejected;
  const fresh = await broker.frame({ key: "A" }, async () => ({
    images: ["fresh"],
  }));
  late.resolve({ images: ["late"] });
  await tick();
  assert.equal(broker.cached.frame, fresh);
  assert.equal(broker.scheduler.snapshot().active, 0);
});

test("a screen source generation cannot borrow the previous generation's cached overview", async () => {
  const bus = new HarnessBus(),
    broker = new CaptureBroker({ harness: bus });
  await broker.frame({ key: "same" }, async () => ({ images: ["old"] }));
  bus.invalidateSource("screen");
  const fresh = await broker.frame(
    { key: "same", background: true },
    async () => ({ images: ["fresh"] }),
  );
  assert.equal(fresh.images[0], "fresh");
});

test("a new observer cannot borrow a retired foreground promise during clear's microtask gap", async () => {
  const broker = new CaptureBroker(),
    started = Promise.withResolvers(),
    late = Promise.withResolvers();
  const old = broker.frame({ key: "A" }, () => {
    started.resolve();
    return late.promise;
  });
  const rejected = assert.rejects(old, { name: "AbortError" });
  await started.promise;
  broker.clear();
  const fresh = broker.frame({ key: "A", background: true }, async () => ({
    images: ["fresh"],
  }));
  assert.equal((await fresh).images[0], "fresh");
  await rejected;
  late.resolve({ images: ["obsolete"] });
});
