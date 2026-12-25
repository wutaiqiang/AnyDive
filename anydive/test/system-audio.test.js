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
  assert.equal(calls, 12);
  assert.equal(audio.stats().errors, 12);
  assert.equal(audio.stats().restarts, 3);
  assert.equal(audio.running, false);
  assert.match(audio.stats().error, /capture failed/);
});

const tick = () => new Promise((resolve) => setImmediate(resolve));
function pendingApi() {
  const pending = [],
    starts = [],
    stops = [];
  return {
    pending,
    starts,
    stops,
    api: {
      start: (id) => starts.push(id),
      stop: () => stops.push(true),
      read: {
        async(id, after, buffer, size, cb) {
          pending.push({ id, after, buffer, cb });
        },
      },
    },
  };
}
function packet(read, start, values) {
  read.buffer.writeDoubleLE(start, 0);
  values.forEach((value, i) => read.buffer.writeInt16LE(value, 16 + i * 2));
  read.cb(null, values.length * 2);
}

test("sub-frame packets reach both envelope consumers and ASR without losing samples", async () => {
  const f = pendingApi(),
    frames = [];
  const audio = new SystemAudio({
    api: f.api,
    onAudio: (frame) => frames.push(frame),
  });
  audio.start(10);
  packet(f.pending.shift(), 100, Array(256).fill(7));
  await tick();
  assert.equal(frames.length, 0);
  packet(f.pending.shift(), 100 + 256 / 24, Array(256).fill(9));
  await tick();
  assert.equal(frames.length, 1);
  assert.equal(frames[0].start, 100);
  assert.deepEqual(
    [...frames[0].pcm],
    [...Array(256).fill(7), ...Array(224).fill(9)],
  );
  packet(f.pending.shift(), 100 + 512 / 24, Array(448).fill(11));
  await tick();
  assert.equal(frames[1].start, 120);
  assert.deepEqual(
    [...frames[1].pcm],
    [...Array(32).fill(9), ...Array(448).fill(11)],
  );
  audio.stop();
});

test("capture gaps do not splice stale tail samples into a fresh segment", async () => {
  const f = pendingApi(),
    frames = [];
  const audio = new SystemAudio({
    api: f.api,
    onAudio: (frame) => frames.push(frame),
  });
  audio.start(1);
  packet(f.pending.shift(), 100, Array(256).fill(1));
  await tick();
  packet(f.pending.shift(), 500, Array(480).fill(2));
  await tick();
  assert.equal(frames.length, 1);
  assert.equal(frames[0].start, 500);
  assert.ok(frames[0].pcm.every((v) => v === 2));
  audio.stop();
});

test("stop/restart fences an old native read and uses a distinct FFI buffer", async () => {
  const f = pendingApi(),
    frames = [];
  const audio = new SystemAudio({
    api: f.api,
    onAudio: (frame) => frames.push(frame),
  });
  audio.start(1);
  const old = f.pending.shift();
  audio.stop();
  audio.start(2);
  const next = f.pending.shift();
  assert.notEqual(old.buffer, next.buffer);
  packet(old, 0, Array(480).fill(99));
  packet(next, 100, Array(480).fill(3));
  await tick();
  assert.deepEqual(f.starts, [1, 2]);
  assert.equal(frames.length, 1);
  assert.ok(frames[0].pcm.every((v) => v === 3));
  audio.stop();
});

test("a stopped retry cannot restart native capture", async () => {
  const f = pendingApi(),
    states = [];
  let resume;
  const audio = new SystemAudio({
    api: f.api,
    onState: (state) => states.push(state),
    delay: (ms) =>
      ms >= 500
        ? new Promise((resolve) => {
            resume = resolve;
          })
        : Promise.resolve(),
  });
  audio.start(1);
  for (let i = 0; i < 3; i++) {
    f.pending.shift().cb(null, -1);
    await tick();
  }
  assert.ok(resume);
  audio.stop();
  resume();
  await tick();
  assert.deepEqual(f.starts, [1]);
  assert.deepEqual(states, ["started", "retry"]);
  assert.equal(audio.running, false);
});

test("native capture failures recover with a bounded retry rather than losing all later audio", async () => {
  const f = pendingApi(),
    states = [],
    frames = [];
  const audio = new SystemAudio({
    api: f.api,
    delay: async () => {},
    onState: (s) => states.push(s),
    onAudio: (frame) => frames.push(frame),
  });
  audio.start(1);
  for (let i = 0; i < 3; i++) {
    f.pending.shift().cb(null, -1);
    await tick();
  }
  assert.deepEqual(f.starts, [1, 1]);
  packet(f.pending.shift(), 1000, Array(480).fill(42));
  await tick();
  assert.equal(frames.length, 1);
  assert.deepEqual(states, ["started", "retry", "started"]);
  audio.stop();
});

test("oversized or invalid PCM packets are rejected before reading beyond the FFI buffer", async () => {
  for (const count of [9601, 9602, NaN, 1.5]) {
    const f = pendingApi();
    const audio = new SystemAudio({
      api: f.api,
      delay: async () => audio.stop(),
    });
    audio.start(1);
    f.pending.shift().cb(null, count);
    await tick();
    assert.equal(audio.stats().errors, 1);
    assert.match(audio.stats().error, /invalid native audio packet/);
  }
});
