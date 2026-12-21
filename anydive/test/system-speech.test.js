const test = require("node:test");
const assert = require("node:assert/strict");
const { SystemSpeechGate } = require("../app/system-speech");

test("speech keeps the gate active for a short hold window", async () => {
  let now = 0;
  let probability = 0.1;
  const vad = {
    score: async () => probability,
    reset() {},
    close: async () => {},
  };
  const gate = new SystemSpeechGate({
    vad,
    hold: 800,
    stale: 1500,
    clock: () => now,
  });
  gate.push(new Int16Array(480));
  await gate.chain;
  assert.equal(gate.active(), false);
  probability = 0.8;
  gate.push(new Int16Array(480));
  await gate.chain;
  assert.equal(gate.active(), true);
  now = 600;
  assert.equal(gate.active(), true);
  now = 1000;
  assert.equal(gate.active(), false);
});

test("the gate polls normally until audio data is available", () => {
  const gate = new SystemSpeechGate({ clock: () => 0 });
  assert.equal(gate.active(), true);
  gate.attach({ score: async () => 0.1, reset() {}, close: async () => {} });
  assert.equal(gate.active(), true, "no audio chunks have arrived yet");
});

test("stale audio or a closed gate falls back to normal polling", async () => {
  let now = 0;
  let closed = false;
  const vad = {
    score: async () => 0.1,
    reset() {},
    close: async () => {
      closed = true;
    },
  };
  const gate = new SystemSpeechGate({ vad, stale: 1000, clock: () => now });
  gate.push(new Int16Array(480));
  await gate.chain;
  assert.equal(gate.active(), false);
  now = 2000;
  assert.equal(gate.active(), true);
  gate.push(new Int16Array(480));
  await gate.chain;
  assert.equal(gate.active(), false);
  await gate.close();
  assert.equal(closed, true);
  assert.equal(gate.active(), true);
});
