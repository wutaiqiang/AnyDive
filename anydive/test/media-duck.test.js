const { test } = require("node:test");
const assert = require("node:assert/strict");
const { MediaDuck } = require("../app/media-duck");
const { OutputVolume } = require("../app/mac-output-volume");
test("failed media dispatch does not count a phantom down step or escape as an unhandled rejection", async () => {
  const events = [],
    keys = [];
  let calls = 0;
  const duck = new MediaDuck({
    audible: () => true,
    press: (key) => {
      if (key === "volumedown" && ++calls === 2)
        throw Error("native unavailable");
      keys.push(key);
    },
    delay: async () => {},
    onEvent: (event) => events.push(event),
  });
  assert.equal(await duck.maybeDuck(), false);
  assert.deepEqual(keys, ["volumedown", "volumeup"]);
  assert.equal(duck.active, false);
  assert(events.some((e) => e.state === "failed" && e.count === 1));
});

test("ducking lowers speaker volume only when playback is audible in the mic", async () => {
  const pressed = [];
  const events = [];
  let audible = false;
  const duck = new MediaDuck({
    press: (key) => pressed.push(key),
    audible: () => audible,
    delay: async () => {},
    onEvent: (value) => events.push(value.state),
  });
  assert.equal(await duck.maybeDuck(), false);
  assert.deepEqual(pressed, []);
  audible = true;
  assert.equal(await duck.maybeDuck(), true);
  assert.deepEqual(pressed, ["volumedown", "volumedown", "volumedown"]);
  assert.equal(duck.active, true);
  // A second onset while ducked must not lower the volume again.
  assert.equal(await duck.maybeDuck(), false);
  assert.equal(duck.restore(), true);
  assert.deepEqual(pressed, [
    "volumedown",
    "volumedown",
    "volumedown",
    "volumeup",
    "volumeup",
    "volumeup",
  ]);
  assert.equal(duck.restore(), false);
  assert.equal(duck.active, false);
  assert.deepEqual(events, ["skipped", "started", "completed"]);
});

test("the hold timer restores volume when no transcript ever arrives", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pressed = [];
  const duck = new MediaDuck({
    press: (key) => pressed.push(key),
    audible: () => true,
    holdMs: 1000,
    delay: async () => {},
  });
  await duck.maybeDuck();
  t.mock.timers.tick(900);
  duck.touch();
  t.mock.timers.tick(900);
  assert.equal(pressed.filter((key) => key === "volumeup").length, 0);
  t.mock.timers.tick(200);
  assert.equal(pressed.filter((key) => key === "volumeup").length, 3);
  assert.equal(duck.active, false);
});

test("restoring mid-duck puts back exactly the steps already lowered", async () => {
  const pressed = [];
  let duck;
  let calls = 0;
  duck = new MediaDuck({
    press: (key) => pressed.push(key),
    audible: () => true,
    steps: 4,
    delay: async () => {
      if (++calls === 2) duck.restore();
    },
  });
  await duck.maybeDuck();
  assert.deepEqual(pressed, [
    "volumedown",
    "volumedown",
    "volumeup",
    "volumeup",
  ]);
  assert.equal(duck.active, false);
});

test("a later utterance ducks again after the previous one was restored", async () => {
  const pressed = [];
  const duck = new MediaDuck({
    press: (key) => pressed.push(key),
    audible: () => true,
    steps: 2,
    delay: async () => {},
  });
  await duck.maybeDuck();
  duck.restore();
  await duck.maybeDuck();
  duck.restore();
  assert.deepEqual(pressed, [
    "volumedown",
    "volumedown",
    "volumeup",
    "volumeup",
    "volumedown",
    "volumedown",
    "volumeup",
    "volumeup",
  ]);
});

function volumeDuck(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let level = 0.7,
    now = 0;
  const events = [];
  const volume = new OutputVolume({
    device: () => 1,
    muted: () => false,
    writable: (_d, e) => e === 0,
    read: () => level,
    write: (_d, _e, value) => (level = value),
  });
  const duck = new MediaDuck({
    volume,
    press: assert.fail,
    audible: () => true,
    clock: () => now,
    onEvent: (e) => events.push(e),
  });
  t.after(() => duck.restore());
  return {
    duck,
    events,
    level: () => level,
    tick(ms) {
      now += ms;
      t.mock.timers.tick(ms);
    },
  };
}
test("near-end acoustic probe buys quiet before identification, but cannot be prolonged by arbitrary partials", (t) => {
  const f = volumeDuck(t);
  const mixed = { playing: true, nearEnd: true };
  for (let i = 0; i < 2; i++) f.duck.consider(0.9, mixed);
  assert.equal(f.level(), 0.7);
  f.duck.consider(0.9, mixed);
  assert.equal(f.level(), 0.03);
  assert.equal(f.events[0].reason, "near-end-probe");
  f.tick(1000);
  f.duck.touch();
  f.tick(401);
  assert.equal(f.level(), 0.7);
  for (let i = 0; i < 8; i++) f.duck.consider(0.9, mixed);
  assert.equal(
    f.level(),
    0.7,
    "bounded cooldown avoids pumping on noisy video",
  );
});
test("a verified speaker promotes the SAME volume lease until final/cancel, without lowering twice", async (t) => {
  const f = volumeDuck(t);
  for (let i = 0; i < 3; i++)
    f.duck.consider(0.9, { playing: true, nearEnd: true });
  f.tick(1000);
  await f.duck.maybeDuck();
  f.tick(1000);
  assert.equal(f.level(), 0.03);
  assert.equal(f.events.filter((e) => e.state === "started").length, 1);
  assert(f.duck.restore());
  assert.equal(f.level(), 0.7);
});
test("an early empty ASR receipt cannot undo or extend an independent acoustic probe", (t) => {
  const f = volumeDuck(t);
  for (let i = 0; i < 3; i++)
    f.duck.consider(0.9, { playing: true, nearEnd: true });
  f.tick(50);
  assert.equal(f.duck.settle(), false);
  assert.equal(f.level(), 0.03);
  f.tick(1000);
  f.duck.settle();
  f.tick(350);
  assert.equal(f.level(), 0.7);
});
test("playback alone, headphones and a brief VAD spike cannot start an aggressive duck", (t) => {
  const f = volumeDuck(t);
  for (const media of [
    { playing: true, nearEnd: false },
    { playing: false, nearEnd: true },
  ])
    for (let i = 0; i < 6; i++) f.duck.consider(0.99, media);
  f.duck.consider(0.9, { playing: true, nearEnd: true });
  f.duck.consider(0.1, { playing: true, nearEnd: true });
  f.duck.consider(0.9, { playing: true, nearEnd: true });
  assert.equal(f.level(), 0.7);
  assert(!f.events.some((e) => e.state === "started"));
  assert.equal(f.events.length, 1, "blocked evidence is rate limited");
  assert.equal(f.events[0].reason, "near-end-unconfirmed");
});

test("real Silero framing: 20 ms PCM / 32 ms scores still starts the near-end probe before ASR", async (t) => {
  const { Silero } = require("../app/silero-core");
  const f = volumeDuck(t);
  let scored = 0;
  const vad = new Silero(
    { Tensor: class {} },
    {
      run: async () => {
        scored++;
        return { prob: { data: [0.9] }, new_h: {}, new_c: {} };
      },
    },
  );
  const scores = [];
  for (let i = 0; i < 5; i++) {
    f.tick(20);
    const p = await vad.score(Buffer.alloc(960));
    scores.push(p);
    f.duck.consider(p, { playing: true, nearEnd: true });
  }
  assert.equal(scored, 3);
  assert(scores.includes(undefined), "exercise the production framing gap");
  assert.equal(f.level(), 0.03);
  assert.equal(f.events.filter((e) => e.state === "started").length, 1);
  f.tick(1401);
  assert.equal(f.level(), 0.7, "an unverified probe cannot persist forever");
});

test("no-score frames are ignored, but silence or stale evidence resets the probe", (t) => {
  const f = volumeDuck(t);
  const media = { playing: true, nearEnd: true };
  f.duck.consider(0.9, media);
  f.tick(300);
  f.duck.consider(undefined, media);
  f.duck.consider(0.9, media);
  f.duck.consider(0.9, media);
  assert.equal(f.level(), 0.7);
  f.duck.consider(0.1, media);
  f.duck.consider(undefined, media);
  f.duck.consider(0.9, media);
  f.duck.consider(0.9, media);
  assert.equal(f.level(), 0.7);
  f.duck.consider(0.9, media);
  assert.equal(f.level(), 0.03);
});

test("temporary restoration failure retries the same lease, without another duck or infinite timers", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const lease = { values: [{ before: 0.5, applied: 0.03 }] };
  let lowers = 0,
    restores = 0;
  const duck = new MediaDuck({
    audible: () => true,
    volume: {
      lower() {
        lowers++;
        return lease;
      },
      restore(value) {
        assert.equal(value, lease);
        if (++restores <= 2) throw Error("temporary");
        return true;
      },
    },
  });
  await duck.maybeDuck();
  duck.restore();
  await duck.maybeDuck();
  duck.touch();
  t.mock.timers.tick(150);
  t.mock.timers.tick(150);
  assert.equal(restores, 3);
  assert.equal(lowers, 1);
  assert.equal(duck.active, false);
  t.mock.timers.tick(20000);
  assert.equal(restores, 3);
});

test("persistent restoration errors are bounded and still report failure", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let attempts = 0;
  const events = [];
  const duck = new MediaDuck({
    audible: () => true,
    onEvent: (e) => events.push(e),
    volume: {
      lower: () => ({ values: [{ before: 0.5, applied: 0.03 }] }),
      restore() {
        attempts++;
        throw Error("unavailable");
      },
    },
  });
  await duck.maybeDuck();
  duck.restore();
  t.mock.timers.tick(300);
  t.mock.timers.tick(20000);
  assert.equal(attempts, 3);
  assert.equal(
    events.filter((e) => e.reason === "volume-restore-failed").length,
    3,
  );
  assert.equal(duck.timer, null);
});
