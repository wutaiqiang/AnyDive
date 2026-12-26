const test = require("node:test");
const assert = require("node:assert/strict");
const {
  BleedDetector,
  correlation,
  rms,
  samples,
  micGate,
  voiceprintSample,
} = require("../app/bleed");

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

test("media-only bleed is suppressed from the owner VAD, but owner speech over media passes", () => {
  const mediaOnly = scenario({ system: true });
  assert.equal(micGate(0.9, mediaOnly), 0);
  const ownerOverMedia = scenario({ system: true, user: true });
  assert.equal(micGate(0.9, ownerOverMedia), 0.9);
  // Extra mic energy well above the playback level means the owner is mixed in.
  assert.equal(
    micGate(0.9, { playing: true, bleed: true, system: 0.02, mic: 0.04 }),
    0.9,
  );
  assert.equal(
    micGate(0.9, { playing: true, bleed: true, system: 0.02, mic: 0.025 }),
    0,
  );
  // AnyDive's own narration must never block a spoken interruption.
  assert.equal(micGate(0.9, mediaOnly, true), 0.9);
  assert.equal(micGate(0.9, null), 0.9);
  assert.equal(micGate(undefined, mediaOnly), undefined);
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

test("playback bleed is kept out of the owner voiceprint buffer", () => {
  const mediaOnly = scenario({ system: true });
  assert.equal(voiceprintSample(mediaOnly), false);
  // Owner speech over media lowers the envelope correlation, so sampling
  // resumes and the voiceprint sees the owner.
  const ownerOverMedia = scenario({ system: true, user: true });
  assert.equal(voiceprintSample(ownerOverMedia), true);
  // AnyDive's own narration keeps sampling for interruption detection.
  assert.equal(voiceprintSample(mediaOnly, true), true);
  assert.equal(voiceprintSample(null), true);
});

test("mixed owner energy admitted by VAD must also reach speaker identification", () => {
  const mixture = { playing: true, bleed: true, system: 0.02, mic: 0.04 };
  assert.equal(micGate(0.9, mixture), 0.9);
  assert.equal(voiceprintSample(mixture), true);
  assert.equal(voiceprintSample({ ...mixture, mic: 0.025 }), false);
  assert.equal(voiceprintSample({ playing: true, bleed: true }), false);
});

test("calibrated echo gain detects a quieter local voice without comparing unrelated digital levels", () => {
  const d = new BleedDetector();
  const next = random(31),
    values = [];
  let mixed;
  for (let i = 0; i < 220; i++) {
    const at = 10000 + i * 20;
    const playback = 0.07 + next() * 0.09;
    values.push(playback);
    d.addSystem(at, playback);
    if (i >= 6) {
      const extra = i >= 160 && i < 180 ? 0.018 + next() * 0.018 : 0;
      d.addMic(at, values[i - 6] * 0.18 + extra);
    }
    const state = d.measure(at);
    if (i < 160)
      assert.equal(
        state.nearEnd,
        false,
        "pure variable video must not mute itself",
      );
    if (i === 175) mixed = state;
  }
  assert.equal(mixed.nearEnd, true);
  assert(
    mixed.mic < mixed.system,
    "the previous absolute-level test missed this mixture",
  );
  assert.equal(micGate(0.9, mixed), 0.9);
  assert.equal(voiceprintSample(mixed), true);
  assert.equal(
    d.measure(16000).nearEnd,
    false,
    "stale reference cannot authorize a new probe",
  );
  d.clear();
  assert.equal(
    d.echoGain,
    null,
    "display/audio-source switches invalidate calibration",
  );
});

test("uncorrelated headphone audio never calibrates near-end ducking, even with a loud local voice", () => {
  const d = new BleedDetector(),
    next = random(81);
  for (let i = 0; i < 120; i++) {
    const at = 20000 + 20 * i;
    d.addSystem(at, 0.02 + next() * 0.15);
    d.addMic(at, 0.03 + next() * 0.02);
    if (i > 75) assert.equal(d.measure(at).nearEnd, false);
  }
});
