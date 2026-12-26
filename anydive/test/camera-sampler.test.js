const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: tick } = require("node:timers/promises");
const { Sampler } = require("../app/camera-sampler");
const { CameraFrameAdmission } = require("../app/camera-frame-admission");
const { CameraCapture } = require("../app/pilot/camera-capture");

function fixture(options = {}) {
  let now = 0,
    frame = 0;
  const timers = new Set(),
    sent = [],
    encoded = [];
  const sampler = new Sampler({
    clock: () => now,
    timestamp: () => 100000 + now,
    encode: () => {
      encoded.push(now);
      return "frame-" + frame;
    },
    send: (value) => sent.push(value),
    schedule: (fn, ms) => {
      const timer = { fn, at: now + ms };
      timers.add(timer);
      return timer;
    },
    cancel: (timer) => timers.delete(timer),
    ...options,
  });
  return {
    sampler,
    sent,
    encoded,
    timers,
    frame: (value) => (frame = value),
    advance: async (ms) => {
      now += ms;
      // Run only the timers present at entry: stalled clocks must not cause
      // a burst replaying all the frames that would have existed meanwhile.
      for (const timer of [...timers])
        if (timer.at <= now) {
          timers.delete(timer);
          timer.fn();
        }
      await tick();
    },
  };
}

test("camera sampling defaults to 600 ms and never catches up missed frames", async () => {
  const f = fixture();
  f.sampler.start(1);
  await tick();
  assert.equal(f.sent.length, 1);
  await f.advance(599);
  assert.equal(f.sent.length, 1);
  f.frame(9);
  await f.advance(6000);
  assert.equal(f.sent.length, 2);
  assert.equal(f.sent[1].image, "frame-9");
  assert.equal(f.timers.size, 1);
  f.sampler.stop();
  assert.equal(f.timers.size, 0);
});

test("slow admission owns one slot; no encoding or queued images behind it", async () => {
  const ack = Promise.withResolvers();
  let sent = 0;
  const f = fixture({
    send: () => {
      sent++;
      return ack.promise;
    },
  });
  f.sampler.start(3);
  await tick();
  f.frame(10);
  await f.advance(3000);
  assert.equal(sent, 1);
  assert.equal(f.encoded.length, 1);
  assert.equal(f.timers.size, 0);
  ack.resolve();
  await tick();
  await f.advance(0);
  assert.equal(sent, 2);
  assert.equal(f.encoded.length, 2);
  f.sampler.stop();
});

test("hang-up/reopen discards an old encode before IPC without overlapping encoders", async () => {
  const encode = Promise.withResolvers();
  let calls = 0;
  const f = fixture({ encode: () => (++calls === 1 ? encode.promise : "new") });
  f.sampler.start(1);
  f.sampler.stop();
  f.sampler.start(2);
  assert.equal(calls, 1);
  encode.resolve("old");
  await tick();
  assert.equal(f.sent.length, 0);
  await f.advance(0);
  assert.equal(calls, 2);
  assert.deepEqual(
    f.sent.map((s) => [s.epoch, s.image]),
    [[2, "new"]],
  );
  f.sampler.stop();
});

test("stale encode drops before send; encode/IPC failure retries a fresh sample", async () => {
  const encode = Promise.withResolvers();
  let calls = 0;
  const f = fixture({ encode: () => (++calls === 1 ? encode.promise : "new") });
  f.sampler.start(1);
  await f.advance(1501);
  encode.resolve("stale");
  await tick();
  assert.equal(f.sent.length, 0);
  await f.advance(0);
  assert.equal(f.sent[0].image, "new");
  f.sampler.stop();
  const g = fixture({
    send: async () => {
      throw Error("IPC unavailable");
    },
  });
  g.sampler.start(1);
  await tick();
  await g.advance(600);
  assert.equal(g.encoded.length, 2);
  g.sampler.stop();
});

test("reapplying same epoch/PiP does not restart the model sampling clock", async () => {
  const f = fixture();
  f.sampler.start(1);
  await tick();
  await f.advance(200);
  f.sampler.start(1);
  await tick();
  assert.equal(f.sent.length, 1);
  await f.advance(400);
  assert.equal(f.sent.length, 2);
  f.sampler.stop();
});

test("camera admission fences epochs, reordered frames and pre-decode freshness", async () => {
  const calls = [];
  const admit = new CameraFrameAdmission({ clock: () => 10000 });
  const capture = {
    push: (...args) => {
      calls.push(args);
      return true;
    },
  };
  const frame = { epoch: 4, sequence: 5, capturedAt: 9500, image: "pixels" };
  assert.equal(admit.accept(frame, 4, capture), true);
  assert.deepEqual(calls, [["pixels", { ageMs: 500 }]]);
  for (const value of [
    frame,
    { ...frame, sequence: 4 },
    { ...frame, epoch: 3 },
    { ...frame, sequence: 6, capturedAt: 8499 },
    { ...frame, sequence: 6, capturedAt: 10001 },
    { ...frame, sequence: 6, capturedAt: NaN },
    { ...frame, sequence: 0 },
    null,
  ])
    assert.equal(admit.accept(value, 4, capture), false);
  assert.equal(calls.length, 1, "rejected frames must not even decode");
  assert.equal(
    admit.accept({ ...frame, epoch: 5, sequence: 1 }, 5, capture),
    true,
  );
});

test("transport age stays on camera metadata rather than becoming fresh at decode", async () => {
  const capture = new CameraCapture({
    now: () => 2000,
    nativeImage: {
      createFromDataURL: () => ({
        isEmpty: () => false,
        getSize: () => ({ width: 640, height: 360 }),
      }),
    },
  });
  capture.setEnabled(true);
  assert.equal(
    capture.push("data:image/jpeg;base64,YQ==", { ageMs: 700 }),
    true,
  );
  const frame = await capture.frame();
  assert.equal(frame.meta.frameTime, 1300);
  assert.equal(frame.metrics.age, 700);
  assert.equal(
    capture.push("data:image/jpeg;base64,YQ==", { ageMs: -1 }),
    false,
  );
});
