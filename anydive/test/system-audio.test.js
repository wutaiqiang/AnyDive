const test = require("node:test");
const assert = require("node:assert/strict");
const { SystemAudio } = require("../app/system-audio");

function readApi(step) {
  return {
    time: () => 1000,
    read: {
      async: (id, cursor, buffer, capacity, cb) => step(cb),
    },
  };
}

test("silent system audio pauses between reads instead of spinning", async () => {
  const delays = [];
  let calls = 0;
  const audio = new SystemAudio({
    api: readApi((cb) => {
      calls++;
      cb(null, 0);
    }),
    delay: async (ms) => {
      delays.push(ms);
      if (delays.length >= 3) audio.stop();
    },
  });
  audio.start(1);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(audio.stats().frames, 0);
  assert.deepEqual(delays.slice(0, 3), [20, 20, 20]);
  assert.ok(calls >= 3);
});

test("a failed native audio read is reported and eventually stops", async () => {
  const errors = [];
  let calls = 0;
  const audio = new SystemAudio({
    api: readApi((cb) => {
      calls++;
      cb(null, -1);
    }),
    onError: (message) => errors.push(String(message)),
    delay: async () => {},
  });
  audio.start(1);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(errors.length >= 1);
  assert.ok(calls > 40);
  assert.equal(audio.running, false);
  assert.match(audio.stats().error, /capture failed/);
});
