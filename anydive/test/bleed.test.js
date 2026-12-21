const test = require("node:test");
const assert = require("node:assert/strict");
const { BleedDetector, correlation, rms, samples } = require("../app/bleed");

function random(seed) {
  let value = seed;
  return () => {
    value = (value * 1103515245 + 12345) % 2147483648;
    return value / 2147483648;
  };
}

function scenario({ system = true, user = false, delayMs = 120 } = {}) {
  const detector = new BleedDetector();
  const next = random(7);
  const base = 100000;
  const values = [];
  for (let i = 0; i < 200; i++) {
    const time = base + i * 20;
    if (system) {
      const value = 0.002 + next() * 0.03;
      values.push(value);
      detector.addSystem(time, value);
    } else values.push(0);
  }
  for (let i = 8; i < 200; i++) {
    const time = base + i * 20 + delayMs;
    const bleed = values[i - 8] * 0.4;
    const voice = user ? next() * 0.02 : 0;
    detector.addMic(time, bleed + voice);
  }
  return detector.measure(base + 199 * 20 + delayMs);
}

test("microphone sound that matches the playing audio is speaker bleed", () => {
  const result = scenario({ system: true });
  assert.equal(result.playing, true);
  assert.ok(result.score > 0.99, "score " + result.score);
  assert.equal(result.bleed, true);
  // 8 frames of capture shift plus the 120 ms speaker-to-microphone delay.
  assert.equal(result.lag, 280);
});

test("a spoken command over playing audio stays a command", () => {
  const result = scenario({ system: true, user: true });
  assert.equal(result.playing, true);
  assert.ok(result.score < 0.9, "score " + result.score);
  assert.equal(result.bleed, false);
});

test("quiet speakers and unrelated microphone audio are never bleed", () => {
  const quiet = scenario({ system: false, user: true });
  assert.equal(quiet.playing, false);
  assert.equal(quiet.bleed, false);
  const idle = scenario({ system: false, user: false });
  assert.equal(idle.bleed, false);
});

test("correlation and PCM helpers", () => {
  assert.equal(correlation([1, 2, 3], [2, 4, 6]), 1);
  assert.equal(correlation([1, 1, 1], [1, 2, 3]), 0);
  assert.equal(rms(new Int16Array(0)), 0);
  assert.ok(Math.abs(rms(new Int16Array([16384, -16384])) - 0.5) < 0.01);
  assert.equal(samples(new Int16Array([1, 2, 3]).buffer).length, 3);
  const buffer = Buffer.alloc(4);
  buffer.writeInt16LE(1000, 0);
  assert.equal(samples(buffer)[0], 1000);
});
