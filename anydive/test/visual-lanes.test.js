const test = require("node:test");
const assert = require("node:assert/strict");
const {
  VisualLanes,
  mergeFrames,
  captureTogether,
} = require("../app/visual-lanes");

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

test("camera and desktop start concurrently rather than serializing capture", async () => {
  const f = fixture();
  const screen = f.screen.frame;
  let release,
    cameraStarted = false;
  f.screen.frame = () =>
    new Promise((resolve) => {
      release = () => resolve(screen());
    });
  const camera = f.camera.frame;
  f.camera.frame = () => {
    cameraStarted = true;
    release();
    return camera();
  };
  const bundled = await f.lanes.bundle();
  assert.equal(cameraStarted, true);
  assert.equal(bundled.images.length, 2);
});

test("parent abort and lane stop reject even a source that ignores cancellation", async () => {
  for (const stop of [false, true]) {
    const f = fixture();
    let release;
    f.camera.frame = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    const controller = new AbortController();
    const pending = f.lanes.frame("camera", null, controller.signal);
    await new Promise((resolve) => setImmediate(resolve));
    if (stop) f.lanes.stop("camera");
    else controller.abort();
    await assert.rejects(pending, /abort/i);
    release({ images: ["old"], meta: {} });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.lanes.latest("camera"), null);
    assert.deepEqual(f.events, []);
  }
});

test("an older completion cannot overwrite the newest observation", async () => {
  const f = fixture();
  let release;
  const camera = f.camera.frame;
  f.camera.frame = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  const old = f.lanes.frame("camera");
  await new Promise((resolve) => setImmediate(resolve));
  f.camera.frame = camera;
  await f.lanes.frame("camera");
  release({ images: ["old"], meta: { frameTime: 1 } });
  await old;
  assert.equal(f.lanes.latest("camera").meta.frameTime, 90);
  assert.equal(f.events.length, 1);
});

test("bundles label every crop and discard temporally unrelated secondary frames", async () => {
  const f = fixture();
  const primary = await f.lanes.frame("screen");
  const extra = await f.lanes.frame("camera");
  primary.images.push("screen-detail");
  const bundle = mergeFrames(primary, extra);
  assert.equal(bundle.meta.imageOrder.length, 3);
  assert.match(bundle.meta.imageOrder[1], /detail only/);
  assert.match(bundle.meta.imageOrder[2], /camera/);
  assert.equal(bundle.meta.pairSkewMs, 10);
  extra.meta.capturedAt = 2000;
  assert.equal(mergeFrames(primary, extra), primary);
});

test("bounded optional capture does not hold a turn and parent abort cancels both", async () => {
  const main = { images: ["screen"] };
  let secondarySignal;
  assert.equal(
    await captureTogether(
      async () => main,
      (signal) => {
        secondarySignal = signal;
        return new Promise(() => {});
      },
      null,
      { timeoutMs: 10 },
    ),
    main,
  );
  assert.equal(secondarySignal.aborted, true);
  const controller = new AbortController();
  const pending = captureTogether(
    () => new Promise(() => {}),
    () => new Promise(() => {}),
    controller.signal,
  );
  controller.abort();
  await assert.rejects(pending, /abort/i);
});

test("one-shot source overrides do not acquire or stop a shared desktop source", async () => {
  const f = fixture();
  let sharedReads = 0,
    sharedStops = 0;
  f.screen.frame = async () => {
    sharedReads++;
    throw Error("unexpected shared read");
  };
  f.screen.stop = () => sharedStops++;
  const source = {
    frame: async () => ({ images: ["reference"], meta: { frameTime: 1 } }),
  };
  const result = await f.lanes.frame("screen", null, undefined, undefined, {
    source,
  });
  assert.deepEqual(result.images, ["reference"]);
  assert.equal(result.meta.lane, "screen");
  assert.equal(sharedReads, 0);
  assert.equal(sharedStops, 0);
});
