const { test } = require("node:test");
const assert = require("node:assert/strict");
const { MediaDuck } = require("../app/media-duck");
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
  assert.deepEqual(events, ["started", "completed"]);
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
