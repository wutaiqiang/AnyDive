const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { Capture } = require("../app/pilot/capture");
const { VisualLanes, createCaptureBridge } = require("../app/visual-lanes");
const { CaptureBroker } = require("../app/harness/capture-broker");
const { StepCycle } = require("../app/pilot/step-cycle");

function capture(bytes) {
  const display = {
    id: 1,
    bounds: { x: 0, y: 0, width: 800, height: 600 },
    scaleFactor: 1,
  };
  const cap = new Capture({
    api: null,
    screen: {
      getPrimaryDisplay: () => display,
      getAllDisplays: () => [display],
      getCursorScreenPoint: () => ({ x: 10, y: 10 }),
    },
    capturer: {
      async getSources({ thumbnailSize }) {
        return [
          {
            display_id: "1",
            thumbnail: {
              isEmpty: () => false,
              getSize: () => thumbnailSize,
              toJPEG: () => Buffer.from(bytes),
            },
          },
        ];
      },
    },
  });
  cap.select(1);
  return cap;
}

function fixture() {
  const screen = capture("same-screen-pixels");
  // Deliberately collide display/counter values: lane identity must still win.
  const camera = capture("camera-pixels");
  const lanes = new VisualLanes({ sources: { screen, camera } });
  return { screen, camera, lanes };
}

test("capture bridge follows native boundaries by identity, without fencing the other lane", async () => {
  const f = fixture();
  let primary = "screen";
  const bridge = createCaptureBridge(f.lanes, () => primary);
  const before = f.screen.boundary,
    other = f.camera.boundary;
  assert.equal(bridge.boundary, before);
  assert.equal(bridge.display, f.screen.display);
  bridge.fence();
  assert.equal(before.signal.aborted, true);
  assert.equal(bridge.boundary, f.screen.boundary);
  assert.equal(bridge.boundary.sequence, before.sequence + 1);
  assert.equal(f.camera.boundary, other);
  primary = "camera";
  assert.equal(bridge.boundary, other);
  bridge.fence();
  assert.equal(bridge.boundary, f.camera.boundary);
  const signal = new AbortController().signal;
  const frame = await bridge.frame(null, signal);
  assert.equal(frame.meta.lane, "camera");
  assert.equal(frame.meta.captureFence, bridge.boundary.sequence);
  primary = "screen";
  assert.equal(bridge.boundary, f.screen.boundary);
  assert.equal(
    frame.meta.lane,
    "camera",
    "never relabel an already acquired frame",
  );
});

// Execute the ACTUAL main adapter, including the shared capture broker path.
// A fabricated cap.boundary on a standalone Pilot fixture hid the regression.
function mainBridge(f, primary) {
  const broker = new CaptureBroker();
  const source = fs.readFileSync(require.resolve("../app/main"), "utf8");
  const start = source.indexOf("const captureBridge =");
  const end = source.indexOf("// Read-only semantics", start);
  assert(start >= 0 && end > start);
  const context = vm.createContext({
    createCaptureBridge,
    visualLanes: f.lanes,
    primaryVisualLane: primary,
    mac: true,
    scoped: () => false,
    browserReferenceContext: () => null,
    browserReference: { read: async () => null },
    sharedScreenFrame: (region, signal, analyze) =>
      broker.frame(
        {
          key: "screen-1",
          boundary: f.screen.boundary,
          signal,
        },
        (current) => f.lanes.frame("screen", region, current, analyze),
      ),
  });
  vm.runInContext(
    source.slice(start, end) + "\nglobalThis.bridge = captureBridge;",
    context,
  );
  return context.bridge;
}

test("actual main bridge + Capture + broker gives StepCycle fresh same-pixel evidence, not stale or camera evidence", async (t) => {
  let now = 100.1;
  t.mock.method(performance, "now", () => now);
  const f = fixture();
  let primary = "screen";
  const bridge = mainBridge(f, () => primary);
  const signal = new AbortController().signal;
  const before = await bridge.frame(null, signal);
  const cycle = new StepCycle({}, { goalId: 1, revision: 1, scope: "desktop" });
  const id = cycle.begin({
    expectation: "The control is selected",
    steps: [{ action: "click", x: 10, y: 20 }],
    frame: { ...before.meta, frame: 1 },
    image: before.images[0],
    displayRevision: 0,
  });
  now = 100.25;
  bridge.fence();
  cycle.dispatched(id, { completed: 1, requested: 1 }, bridge.boundary);
  assert.equal(cycle.missingBoundary, false);
  assert.equal(cycle.ticket({ ...before.meta, frame: 2 }, 0).fresh, false);
  now = 100.5;
  const after = await bridge.frame(null, signal);
  assert.equal(after.images[0], before.images[0]);
  assert.equal(
    after.meta.frameTime,
    100.5,
    "fractional acquisition time must not be rounded before the fence",
  );
  assert.equal(after.meta.captureFence, bridge.boundary.sequence);
  assert.equal(bridge.boundary, f.screen.boundary);
  primary = "camera";
  bridge.fence();
  const other = await bridge.frame(null, signal);
  assert.equal(other.meta.displayId, after.meta.displayId);
  assert.equal(other.meta.captureFence, after.meta.captureFence);
  assert.equal(cycle.ticket({ ...other.meta, frame: 2 }, 0).fresh, false);
  primary = "screen";
  const ticket = cycle.ticket({ ...after.meta, frame: 2 }, 0);
  assert.equal(ticket.fresh, true);
  assert.equal(
    cycle.settle(ticket, {
      outcome: "verified",
      evidence: "Selected state visible",
    }).status,
    "verified",
  );
});

test("actual main bridge fixes a lane at request start rather than relabelling a late frame", async () => {
  const f = fixture();
  let primary = "screen";
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers();
  const read = f.screen.capturer.getSources;
  f.screen.capturer.getSources = async (...args) => {
    entered.resolve();
    await release.promise;
    return read(...args);
  };
  const bridge = mainBridge(f, () => primary);
  const pending = bridge.frame(null, new AbortController().signal);
  await entered.promise;
  primary = "camera";
  release.resolve();
  const frame = await pending;
  assert.equal(bridge.boundary, f.camera.boundary);
  assert.equal(frame.meta.lane, "screen");
  assert.equal(frame.meta.captureFence, f.screen.boundary.sequence);
});
