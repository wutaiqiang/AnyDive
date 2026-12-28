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

test("recording subscribers follow output reopen and detach without taking playback ownership", () => {
  const p = new VoicePlayback(
      () => {},
      () => null,
    ),
    events = [];
  const unsubscribe = p.subscribeOutput((stream) => events.push(stream));
  const a = { id: 1 },
    b = { id: 2 };
  p.publishOutput(a);
  p.publishOutput(null);
  p.publishOutput(b);
  unsubscribe();
  p.publishOutput(null);
  assert.deepEqual(events, [null, a, null, b]);
  assert.throws(
    () =>
      p.subscribeOutput(() => {
        throw Error("recorder gone");
      }),
    /recorder gone/,
  );
  assert.equal(p.outputListeners.size, 0);
});

function streamingFixture() {
  const reports = [],
    sources = [];
  const p = new VoicePlayback(
    (x) => reports.push(x),
    () => ({
      readyState: "live",
      getSettings: () => ({ echoCancellation: true }),
    }),
  );
  p.current = p.latest = 10;
  p.volume = 1;
  p.gain = { gain: { value: 1 } };
  p.audio = { muted: false, pause() {} };
  p.context = {
    state: "running",
    currentTime: 1,
    createBuffer: () => ({ copyToChannel() {} }),
    createBufferSource() {
      const s = { connect() {}, disconnect() {}, start() {}, stop() {} };
      sources.push(s);
      return s;
    },
    close: async () => {},
  };
  p.streaming = {
    sources: new Set(),
    completed: new Set(),
    consumed: 0,
    next: 1,
    ended: false,
    at: 0,
  };
  const block = (chunk) =>
    p.appendStream({
      id: 10,
      chunk,
      sampleRate: 16000,
      samples: new Float32Array(1600),
    });
  return { p, reports, sources, block };
}

test("busy renderer may deliver ended callbacks out of order without killing TTS or inventing ACKs", () => {
  const f = streamingFixture();
  for (let n = 1; n <= 4; n++) f.block(n);
  f.sources[2].onended();
  f.sources[1].onended();
  assert.equal(f.reports.filter((x) => x.state === "consumed").length, 0);
  f.sources[0].onended();
  assert.deepEqual(
    f.reports.filter((x) => x.state === "consumed").map((x) => x.chunk),
    [1, 2, 3],
  );
  f.sources[3].onended();
  assert.deepEqual(
    f.reports.filter((x) => x.state === "consumed").map((x) => x.chunk),
    [1, 2, 3, 4],
  );
  assert.equal(
    f.reports.some((x) => x.state === "failed"),
    false,
  );
  f.p.close();
});

test("stream backpressure remains bounded while a missing callback prevents contiguous consumption", () => {
  const f = streamingFixture();
  for (let n = 1; n <= 4; n++) f.block(n);
  f.sources[2].onended();
  f.block(5);
  const failed = f.reports.find((x) => x.state === "failed");
  assert.equal(failed.audioFailure, "block-capacity");
  assert.equal(failed.expectedChunk, 5);
  assert.equal(failed.pendingBlocks, 4);
  assert.equal(failed.audioContextState, "running");
  assert.equal(f.p.current, null);
});

test("bad PCM and sequence failures retain bounded structural details, never sample data", () => {
  for (const value of [
    { chunk: 2, samples: new Float32Array(1600) },
    { chunk: 1, samples: new Float32Array([NaN]) },
  ]) {
    const f = streamingFixture();
    f.p.appendStream({ id: 10, sampleRate: 16000, ...value });
    const failed = f.reports.find((x) => x.state === "failed");
    assert.equal(
      failed.audioFailure,
      value.chunk === 2 ? "block-sequence" : "block-samples",
    );
    assert.equal(failed.samples, undefined);
    assert.equal(failed.sampleCount, value.samples.length);
  }
});
