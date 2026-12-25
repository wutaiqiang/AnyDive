const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: tick } = require("node:timers/promises");
const { NarrationPlayback } = require("../app/narration-playback");
const { VoicePlayback } = require("../app/voice-playback");
const { Narrator } = require("../app/narrator");

function fixture() {
  const sent = [],
    reports = [],
    sources = [];
  const main = new NarrationPlayback((value) => {
    sent.push(value);
    void renderer.receive(value);
  });
  const renderer = new VoicePlayback(
    (value) => {
      reports.push(value);
      main.receive(value);
    },
    () => ({
      readyState: "live",
      getSettings: () => ({ echoCancellation: true }),
    }),
  );
  renderer.open = async () => {
    renderer.audio = { muted: true, play: async () => {}, pause() {} };
    renderer.gain = { gain: { value: 0 } };
    renderer.context = {
      currentTime: 0,
      resume: async () => {},
      close: async () => {},
      createBuffer(_, length, sampleRate) {
        return {
          length,
          sampleRate,
          copyToChannel(samples) {
            this.samples = [...samples];
          },
        };
      },
      createBufferSource() {
        const source = {
          connect() {},
          disconnect() {
            this.disconnected = true;
          },
          stop() {
            this.stopped = true;
          },
          start(at) {
            this.at = at;
            sources.push(this);
          },
          end() {
            this.finished = true;
            renderer.context.currentTime =
              this.at + this.buffer.length / this.buffer.sampleRate;
            this.onended?.();
          },
        };
        return source;
      },
    };
  };
  return { main, renderer, sent, sources, reports };
}
const block = (length = 2400, sampleRate = 24000) => ({
  samples: new Float32Array(length).fill(0.2),
  sampleRate,
});
async function* blocks(count) {
  for (let i = 0; i < count; i++) yield block();
}

test("continuous playback starts before upstream ends, bounds its queue and schedules adjacent PCM blocks", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  const controller = new AbortController();
  const playing = f.main.playStream({ chunks: blocks(10) }, controller.signal);
  t.after(() => {
    controller.abort();
    f.renderer.close();
  });
  await tick();
  assert.equal(f.sources.length, 4);
  assert.equal(f.sent.filter((v) => v.stream).length, 1);
  assert.equal(
    f.sent.some((v) => v.end),
    false,
  );
  assert.equal(f.main.blocksMicrophone, false);
  for (let i = 1; i < 4; i++)
    assert(Math.abs(f.sources[i].at - f.sources[i - 1].at - 0.1) < 1e-8);
  assert.equal(f.main.receive({ id: 1, state: "consumed", chunk: 99 }), false);
  assert.equal(f.main.receive({ id: 1, state: "ended" }), false);
  assert.equal(f.sources.length, 4);
  for (let i = 0; i < 10; i++) {
    f.sources[i].end();
    await tick();
    assert(f.sources.filter((s) => !s.finished).length <= 4);
  }
  assert.equal(f.sent.filter((v) => v.end).length, 1);
  assert.equal(f.reports.filter((v) => v.state === "ended").length, 0);
  t.mock.timers.tick(250);
  await playing;
  assert.equal(f.reports.filter((v) => v.state === "playing").length, 1);
  assert.equal(f.reports.filter((v) => v.state === "ended").length, 1);
});

test("duck applies to queued audio; cancelling a generation removes every source and ignores late packets", async (t) => {
  const f = fixture();
  const controller = new AbortController();
  const old = f.main.playStream({ chunks: blocks(10) }, controller.signal);
  await tick();
  f.main.duck(true);
  assert.equal(f.renderer.gain.gain.value, 0.25);
  controller.abort();
  await assert.rejects(old, { name: "AbortError" });
  assert(f.sources.every((source) => source.stopped && source.disconnected));
  assert.equal(f.renderer.audio.muted, true);
  assert.equal(f.renderer.gain.gain.value, 0);
  await f.renderer.receive({ id: 1, chunk: 5, ...block() });
  assert.equal(f.sources.length, 4);
  const nextController = new AbortController();
  const next = f.main.playStream({ chunks: blocks(5) }, nextController.signal);
  t.after(() => {
    nextController.abort();
    f.renderer.close();
  });
  await tick();
  assert.equal(f.renderer.gain.gain.value, 0.25);
  assert.equal(f.main.receive({ id: 1, state: "consumed", chunk: 1 }), false);
  f.main.duck(false);
  assert.equal(f.renderer.gain.gain.value, 1);
  nextController.abort();
  await assert.rejects(next, { name: "AbortError" });
});

test("invalid PCM and malformed renderer ordering fail closed without replay", async () => {
  const f = fixture();
  const playing = f.main.playStream(
    {
      chunks: (async function* () {
        yield { samples: new Float32Array([NaN]), sampleRate: 24000 };
      })(),
    },
    new AbortController().signal,
  );
  await assert.rejects(playing, /Invalid speech audio/);
  assert.equal(f.sources.length, 0);
  const next = f.main.playStream(
    { chunks: blocks(5) },
    new AbortController().signal,
  );
  await tick();
  await f.renderer.receive({ id: 2, chunk: 20, ...block() });
  await assert.rejects(next, /Speech playback failed/);
  assert(f.sources.every((source) => source.stopped));
  f.renderer.close();
});

test("stuck upstream readers and missing consumption receipts cannot hang a reply", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  let returned = false;
  const playing = f.main.playStream(
    {
      chunks: {
        [Symbol.asyncIterator]() {
          return this;
        },
        next: () => new Promise(() => {}),
        return() {
          returned = true;
          return Promise.resolve({ done: true });
        },
      },
    },
    new AbortController().signal,
  );
  await tick();
  t.mock.timers.tick(15000);
  await assert.rejects(playing, /timed out/);
  await tick();
  assert(returned);
  assert.equal(f.main.pending, null);
  f.renderer.close();
});

test("Narrator feeds all text sentences into one playback generation and keeps receiving more text", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  const texts = [];
  const engine = {
    voice: "fixture",
    voices: async () => [{ name: "fixture", locale: "zh-CN" }],
    synthesize: async (text) => {
      texts.push(text);
      return block(4800);
    },
  };
  const playback = Object.assign(
    () => assert.fail("must use continuous output"),
    {
      stream: (audio, signal) => f.main.playStream(audio, signal),
    },
  );
  const narrator = new Narrator(undefined, "darwin", playback);
  t.after(() => {
    narrator.stop();
    f.renderer.close();
  });
  const stream = narrator.sayStream(1, { engine });
  stream.push("第一句完整回复。");
  await tick();
  assert(f.sources.length > 0);
  stream.push("第一句完整回复。第二句话也到了。");
  const ended = stream.end();
  for (let i = 0; i < 4; i++) {
    await tick();
    f.sources[i].end();
  }
  await tick();
  t.mock.timers.tick(250);
  await ended;
  assert.equal(texts.length, 2);
  assert.equal(f.sent.filter((value) => value.stream).length, 1);
  assert.equal(f.sent.filter((value) => value.end).length, 1);
  assert.equal(narrator.speaking, false);
});

test("a synthesis failure after the first PCM block never retries spoken text", async (t) => {
  const f = fixture();
  let attempts = 0;
  const engine = {
    voice: "fixture",
    voices: async () => [{ name: "fixture", locale: "zh-CN" }],
    synthesize: async () => {
      attempts++;
      return {
        sampleRate: 24000,
        backend: "system-resident",
        chunks: (async function* () {
          yield block();
          throw Error("native stream lost");
        })(),
      };
    },
  };
  const playback = Object.assign(() => assert.fail("legacy playback"), {
    stream: (audio, signal) => f.main.playStream(audio, signal),
  });
  const narrator = new Narrator(undefined, "darwin", playback);
  t.after(() => {
    narrator.stop();
    f.renderer.close();
  });
  await assert.rejects(
    narrator.say("不要重复这句话。", 1, { engine }),
    /native stream lost/,
  );
  assert.equal(attempts, 1);
  assert.equal(f.sources.length, 1);
  assert(f.sources.every((source) => source.stopped));
});

test("a stop arriving before start prevents that stream from reappearing", async () => {
  const f = fixture();
  await f.renderer.receive({ id: 2, stop: true });
  await f.renderer.receive({ id: 2, stream: true, volume: 1 });
  assert.equal(f.renderer.current, null);
  assert.equal(f.sources.length, 0);
});
