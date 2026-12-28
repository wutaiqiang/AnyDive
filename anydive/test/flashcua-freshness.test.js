const test = require("node:test");
const assert = require("node:assert/strict");
const { Capture } = require("../app/pilot/capture");
const { CaptureBroker } = require("../app/harness/capture-broker");
const { VisualLanes } = require("../app/visual-lanes");
const tick = () => new Promise(setImmediate);

function fixture() {
  const display = {
    id: 7,
    bounds: { x: -1200, y: 0, width: 1200, height: 800 },
    scaleFactor: 2,
  };
  let calls = 0;
  const thumbnail = {
    isEmpty: () => false,
    toJPEG: () => Buffer.from("unchanged pixels"),
  };
  const sources = [{ display_id: "7", thumbnail }];
  const capture = new Capture({
    api: null,
    screen: {
      getPrimaryDisplay: () => display,
      getAllDisplays: () => [display],
      getCursorScreenPoint: () => ({ x: -1100, y: 50 }),
    },
    capturer: {
      async getSources() {
        calls++;
        return sources;
      },
    },
  });
  capture.select();
  const broker = new CaptureBroker();
  const lanes = new VisualLanes({
    sources: {
      screen: capture,
      camera: {
        frame: async () => ({ images: ["camera"], meta: { source: "camera" } }),
      },
    },
  });
  const grab = (background = false) =>
    broker.frame(
      {
        key: "external-display:browser",
        background,
        boundary: capture.boundary,
      },
      (signal) => lanes.frame("screen", null, signal),
    );
  return { capture, broker, lanes, grab, sources, calls: () => calls };
}

test("an action fence retires cached pixels but preserves reuse within the new boundary", async () => {
  const f = fixture();
  const before = await f.grab();
  assert.equal(
    (await f.grab(true)).meta.captureSequence,
    before.meta.captureSequence,
  );
  f.lanes.fence("screen");
  const after = await f.grab(true);
  assert.equal(
    f.calls(),
    2,
    "old pixels must be recaptured after the action fence",
  );
  assert.equal(
    after.images[0],
    before.images[0],
    "unchanged pixels are still a NEW observation",
  );
  assert.notEqual(after.meta.captureSequence, before.meta.captureSequence);
  assert(after.meta.captureFence > before.meta.captureFence);
  assert.equal(after.meta.captureFence, f.capture.boundary.sequence);
  assert.equal(after.meta.captureAfter, f.capture.boundary.at);
  assert.equal(
    (await f.grab(true)).meta.captureSequence,
    after.meta.captureSequence,
  );
  assert.equal(f.calls(), 2);
});

test(
  "a fenced noncooperative snapshot releases its lease and followers before its old callback returns",
  { timeout: 1000 },
  async () => {
    const f = fixture(),
      entered = Promise.withResolvers(),
      late = Promise.withResolvers();
    let restored = 0;
    f.capture.beforeSnapshot = async () => () => restored++;
    f.capture.capturer.getSources = () => {
      entered.resolve();
      return late.promise;
    };
    const old = f.grab();
    const retired = assert.rejects(old, { name: "AbortError" });
    await entered.promise;
    const follower = assert.rejects(f.grab(true), { name: "AbortError" });
    f.lanes.fence("screen");
    // Even a background request must not queue behind an obsolete foreground
    // adapter. This is the fence releasing capacity, NOT P1 preempting P3.
    f.capture.capturer.getSources = async () => f.sources;
    const fresh = await f.grab(true);
    await retired;
    await follower;
    assert.equal(
      restored,
      2,
      "both visibility leases ended, including the cancelled one",
    );
    late.resolve(f.sources);
    await tick();
    assert.equal(
      (await f.grab(true)).meta.captureSequence,
      fresh.meta.captureSequence,
    );
    assert.equal(f.broker.scheduler.snapshot().active, 0);
    assert.equal(f.broker.pending.size, 0);
  },
);

test("screen retirement does not cancel a simultaneous camera or authorize an input", async () => {
  const f = fixture(),
    late = Promise.withResolvers();
  f.lanes.sources.camera.frame = () => late.promise;
  const camera = f.lanes.frame("camera");
  await tick();
  await f.grab();
  f.lanes.fence("screen");
  late.resolve({ images: ["live camera"], meta: { source: "camera" } });
  assert.equal((await camera).images[0], "live camera");
  assert.equal(f.lanes.latest("camera").imageCount, 1);
  const screen = await f.grab();
  assert.equal(screen.meta.lane, "screen");
  assert.equal(
    screen.meta.effect,
    undefined,
    "freshness is not semantic success",
  );
});

test("native timestamps before the fence or from another clock fall back to a fresh snapshot", async () => {
  for (const timestamp of [99, NaN, Infinity, 200]) {
    const f = fixture();
    f.capture.api = {
      time: () => 100,
      read: {
        async(_id, _after, _x, _y, _w, _h, buffer, _size, done) {
          buffer.writeDoubleLE(timestamp, 0);
          buffer.writeDoubleLE(1, 8);
          buffer.write("old", 16);
          done(null, 3);
        },
      },
    };
    f.capture.fence();
    const frame = await f.grab();
    assert.equal(frame.metrics.source, "snapshot", String(timestamp));
    assert.equal(f.calls(), 1);
    assert.equal(frame.meta.captureFence, f.capture.boundary.sequence);
    assert(frame.meta.frameTime >= Math.floor(frame.meta.captureAfter));
  }
});

test("a direct capture cannot return a pre-fence frame when the action boundary advances", async () => {
  const f = fixture(),
    entered = Promise.withResolvers(),
    late = Promise.withResolvers();
  f.capture.capturer.getSources = () => {
    entered.resolve();
    return late.promise;
  };
  const old = f.capture.frame(null, new AbortController().signal);
  const retired = assert.rejects(old, { name: "AbortError" });
  await entered.promise;
  f.capture.fence();
  late.resolve(f.sources);
  await retired;
});
