const test = require("node:test");
const assert = require("node:assert/strict");
const { NarrationPlayback } = require("../app/narration-playback");
const audio = { samples: new Float32Array(2400), sampleRate: 24000 };

test("echo-controlled playback keeps microphone forwarding open; missing AEC stays gated", async () => {
  const sent = [];
  const playback = new NarrationPlayback((value) => sent.push(value));
  const controller = new AbortController();
  const pending = playback.play(audio, controller.signal);
  assert.equal(playback.blocksMicrophone, false); // connection has no sound yet
  playback.receive({ id: 1, state: "playing", echoControlled: true });
  assert.equal(playback.blocksMicrophone, false);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(playback.blocksMicrophone, false);
  assert.deepEqual(sent.at(-1), { id: 1, stop: true });
  const next = playback.play(audio, new AbortController().signal);
  assert.equal(playback.receive({ id: 1, state: "ended" }), false);
  playback.receive({ id: 2, state: "playing", echoControlled: false });
  assert.equal(playback.blocksMicrophone, true);
  playback.receive({ id: 2, state: "ended" });
  await next;
  assert.equal(playback.blocksMicrophone, true); // acoustic tail
});

test("answering before the first audio packet cancels narration without dropping the microphone preroll", async () => {
  const sent = [];
  const playback = new NarrationPlayback((value) => sent.push(value));
  const controller = new AbortController();
  const waiting = playback.play(audio, controller.signal);
  assert.equal(playback.blocksMicrophone, false);
  controller.abort();
  await assert.rejects(waiting, { name: "AbortError" });
  assert.equal(playback.blocksMicrophone, false);
  assert.equal(
    playback.receive({ id: 1, state: "playing", echoControlled: true }),
    false,
  );
  assert.deepEqual(sent.at(-1), { id: 1, stop: true });
});

test("stalled or malformed playback cannot leave narration stuck", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sent = [];
  const playback = new NarrationPlayback((value) => sent.push(value));
  const pending = playback.play(audio, new AbortController().signal);
  t.mock.timers.tick(16000);
  await assert.rejects(pending, /timed out/);
  assert.equal(playback.pending, null);
  assert.deepEqual(sent.at(-1), { id: 1, stop: true });
  await assert.rejects(
    playback.play(
      { samples: "path", sampleRate: 24000 },
      new AbortController().signal,
    ),
    /Invalid/,
  );
});

test("explicit stop clears an already settled renderer sequence and remains idempotent", async () => {
  const sent = [];
  const playback = new NarrationPlayback((value) => sent.push(value));
  const controller = new AbortController();
  const pending = playback.play(audio, controller.signal);
  playback.stop();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(playback.pending, null);
  assert.deepEqual(sent.at(-1), { id: 1, stop: true });
  playback.stop();
  assert.deepEqual(sent.at(-1), { id: 1, stop: true });
});

test("duck survives chunk boundaries and is bound to the current playback ID", async () => {
  const sent = [],
    p = new NarrationPlayback((v) => sent.push(v));
  let play = p.play(audio, new AbortController().signal);
  p.duck(true);
  assert.deepEqual(sent.at(-1), { id: 1, volume: 0.25 });
  p.receive({ id: 1, state: "ended" });
  await play;
  play = p.play(audio, new AbortController().signal);
  assert.equal(sent.at(-1).volume, 0.25);
  assert.equal(sent.at(-1).id, 2);
  p.duck(false);
  assert.deepEqual(sent.at(-1), { id: 2, volume: 1 });
  p.receive({ id: 2, state: "ended" });
  await play;
});

test("caption progress follows authenticated PCM consumption, not synthesis or stale renderer ACKs", async () => {
  const sent = [],
    progress = [];
  const playback = new NarrationPlayback((v) => sent.push(v));
  const ctrl = new AbortController();
  const task = playback.playStream(
    {
      chunks: (async function* () {
        yield {
          samples: new Float32Array(2400),
          sampleRate: 24000,
          captionEnd: 16,
        };
        yield {
          samples: new Float32Array(2400),
          sampleRate: 24000,
          captionEnd: 32,
        };
      })(),
      onProgress: (end) => progress.push(end),
    },
    ctrl.signal,
  );
  playback.receive({ id: 1, state: "ready" });
  await new Promise(setImmediate);
  assert.deepEqual(progress, []);
  assert.equal(playback.receive({ id: 0, state: "consumed", chunk: 1 }), false);
  assert.equal(playback.receive({ id: 1, state: "consumed", chunk: 2 }), false);
  assert.equal(playback.receive({ id: 1, state: "consumed", chunk: 1 }), true);
  assert.deepEqual(progress, [16]);
  assert.equal(playback.receive({ id: 1, state: "consumed", chunk: 1 }), false);
  playback.receive({ id: 1, state: "consumed", chunk: 2 });
  assert.deepEqual(progress, [16, 32]);
  playback.receive({ id: 1, state: "ended" });
  await task;
  assert.equal(playback.receive({ id: 1, state: "consumed", chunk: 3 }), false);
});
