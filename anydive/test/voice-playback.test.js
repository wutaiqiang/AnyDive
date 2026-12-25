const test = require("node:test");
const assert = require("node:assert/strict");
const { VoicePlayback } = require("../app/voice-playback");

test("stopping while audio.play() is pending mutes, pauses and disconnects without throwing", () => {
  const playback = new VoicePlayback(
    () => {},
    () => ({ readyState: "live" }),
  );
  playback.audio = {
    muted: false,
    paused: false,
    pause() {
      this.paused = true;
    },
  };
  playback.gain = { gain: { value: 1 } };
  let disconnected = false;
  playback.source = {
    onended() {},
    stop() {
      throw Error("InvalidStateError");
    },
    disconnect() {
      disconnected = true;
    },
  };
  assert.doesNotThrow(() => playback.stop(true));
  assert.equal(playback.audio.muted, true);
  assert.equal(playback.audio.paused, true);
  assert.equal(playback.gain.gain.value, 0);
  assert.equal(disconnected, true);
  assert.equal(playback.source, null);
});

test("stopping a started source stops and disconnects it", () => {
  const playback = new VoicePlayback(
    () => {},
    () => ({ readyState: "live" }),
  );
  playback.audio = { muted: false, pause() {} };
  playback.gain = { gain: { value: 1 } };
  let stopped = false,
    disconnected = false;
  playback.source = {
    onended() {},
    stop() {
      stopped = true;
    },
    disconnect() {
      disconnected = true;
    },
  };
  playback.stop();
  assert.equal(stopped, true);
  assert.equal(disconnected, true);
  assert.equal(playback.source, null);
});

test("volume updates affect only the current playing generation, never revive stopped audio", async () => {
  const p = new VoicePlayback(
    () => {},
    () => null,
  );
  p.latest = p.current = 2;
  p.gain = { gain: { value: 1 } };
  await p.receive({ id: 1, volume: 0.25 });
  assert.equal(p.gain.gain.value, 1);
  await p.receive({ id: 2, volume: 0.25 });
  assert.equal(p.gain.gain.value, 0.25);
  await p.receive({ id: 2, volume: 1 });
  assert.equal(p.gain.gain.value, 1);
  p.current = null;
  p.gain.gain.value = 0;
  await p.receive({ id: 2, volume: 1 });
  assert.equal(p.gain.gain.value, 0);
});
