const test = require("node:test");
const assert = require("node:assert/strict");
const { NarrationPlayback } = require("../app/narration-playback");
const { LocalNarrator } = require("../app/local-narrator");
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

test("stopping local TTS cancels renderer audio and does not start a later sentence", async () => {
  let began,
    stopped = false;
  const started = new Promise((resolve) => {
    began = resolve;
  });
  let played = 0;
  const narrator = new LocalNarrator(
    assert.fail,
    "fixture",
    async (value, signal) => {
      assert.equal(value.sampleRate, 24000);
      played++;
      began();
      await new Promise((resolve) =>
        signal.addEventListener(
          "abort",
          () => {
            stopped = true;
            resolve();
          },
          { once: true },
        ),
      );
    },
  );
  narrator.open = async () => {
    narrator.worker = {
      postMessage() {
        narrator.resolve(audio);
      },
      terminate() {
        return Promise.resolve();
      },
    };
  };
  const reading = narrator.say("保存到哪里？桌面还是下载？");
  await started;
  assert(narrator.speaking);
  narrator.stop();
  await reading;
  assert(stopped);
  assert.equal(played, 1);
  assert.equal(narrator.speaking, false);
});
