const test = require("node:test");
const assert = require("node:assert/strict");
const { VisualLanes, mergeFrames } = require("../app/visual-lanes");

function fixture() {
  const events = [];
  const harness = {
    async publish(type, payload, options) {
      events.push({ type, payload, options });
    },
  };
  const screen = {
    display: { id: "screen" },
    index: 1,
    select() {},
    stop() {},
    fence() {},
    async frame() {
      return {
        images: ["data:image/jpeg;base64,screen"],
        meta: { source: "snapshot", frameTime: 100 },
        metrics: { source: "snapshot", capture: 5 },
      };
    },
  };
  const camera = {
    display: { id: "camera" },
    index: 1,
    select() {},
    stop() {},
    fence() {},
    async frame() {
      return {
        images: ["data:image/jpeg;base64,camera"],
        meta: { source: "camera", camera: true, frameTime: 90 },
        metrics: { source: "camera", capture: 2 },
      };
    },
  };
  return {
    events,
    lanes: new VisualLanes({
      sources: { screen, camera },
      harness,
      clock: () => 1000,
    }),
    screen,
    camera,
  };
}

test("screen and camera lanes publish independently and keep separate freshness", async () => {
  const f = fixture();
  const screenFrame = await f.lanes.frame("screen");
  const cameraFrame = await f.lanes.frame("camera");
  assert.equal(screenFrame.meta.lane, "screen");
  assert.equal(cameraFrame.meta.lane, "camera");
  assert.equal(f.lanes.latest("screen").imageCount, 1);
  assert.equal(f.lanes.latest("camera").imageCount, 1);
  assert.equal(f.lanes.latest("screen").meta.source, "snapshot");
  assert.equal(f.lanes.latest("camera").meta.source, "camera");
  assert.deepEqual(
    f.events.map((event) => event.type),
    ["vision.screen.frame", "vision.camera.frame"],
  );
  assert.equal(f.events[0].options.source, "visual-screen");
  assert.equal(f.events[1].options.source, "visual-camera");
});

test("call-assist bundles keep the desktop screen first and label the camera lane", async () => {
  const f = fixture();
  const frame = await f.lanes.bundle({
    primary: "screen",
    include: ["camera"],
    extraTimeoutMs: 50,
  });
  assert.deepEqual(frame.images, [
    "data:image/jpeg;base64,screen",
    "data:image/jpeg;base64,camera",
  ]);
  assert.deepEqual(frame.meta.sources, ["screen", "camera"]);
  assert.deepEqual(frame.meta.imageOrder, [
    "desktop screen for coordinates and desktop actions",
    "live camera frame for people, gestures and scene context",
  ]);
  assert.equal(frame.meta.lanes.camera.camera, true);
  assert.equal(frame.metrics.camera.source, "camera");
});

test("missing secondary frames leave the primary frame intact", async () => {
  const f = fixture();
  const primary = await f.lanes.frame("screen");
  assert.equal(mergeFrames(primary, null), primary);
  f.camera.frame = async () => {
    throw Error("Camera frame unavailable.");
  };
  const bundled = await f.lanes.bundle({
    primary: "screen",
    include: ["camera"],
    extraTimeoutMs: 20,
  });
  assert.deepEqual(bundled.images, ["data:image/jpeg;base64,screen"]);
  assert.equal(bundled.meta.lane, "screen");
});

test("a lane timeout aborts only that source request", async () => {
  const f = fixture();
  f.camera.frame = (_, signal) =>
    new Promise((_, reject) => {
      signal.addEventListener(
        "abort",
        () => reject(signal.reason || Error("aborted")),
        { once: true },
      );
    });
  await assert.rejects(
    f.lanes.frame("camera", null, null, null, { timeoutMs: 10 }),
    /timed out/i,
  );
  assert.equal(f.lanes.latest("screen"), null);
});

test("a lane timeout wins even when a source ignores cancellation", async () => {
  const f = fixture();
  f.camera.frame = () => new Promise(() => {});
  await assert.rejects(
    f.lanes.frame("camera", null, null, null, { timeoutMs: 10 }),
    /timed out/i,
  );
  assert.equal(f.lanes.latest("camera"), null);
});
