const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough, Writable } = require("node:stream");
const {
  Worker,
  FunASRSpeech,
  LocalASRSpeech,
  CosyVoice,
  preferences,
  validate,
} = require("../app/experimental-speech");
const { setImmediate: tick } = require("node:timers/promises");
function fixture() {
  const packets = [],
    children = [],
    launches = [];
  const spawn = (...args) => {
    launches.push(args);
    const child = new EventEmitter();
    child.exitCode = null;
    child.signalCode = null;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new Writable({
      write(data, encoding, callback) {
        packets.push(JSON.parse(data.toString()));
        callback();
      },
    });
    child.kill = (signal) => {
      child.signalCode = signal || "SIGTERM";
      child.emit("exit", null, child.signalCode);
    };
    children.push(child);
    return child;
  };
  return {
    options: { spawn, skipValidation: true },
    packets,
    children,
    launches,
    emit: (value) => children.at(-1).stdout.write(JSON.stringify(value) + "\n"),
  };
}
test("local ASR traces startup and inference separately without recording audio/text or granting authority", async (t) => {
  const runtime = require("../app/runtime-diagnostics");
  const rows = [];
  runtime.configure((event, value) => rows.push({ event, ...value }));
  t.after(() => runtime.configure());
  const f = fixture();
  const asr = new LocalASRSpeech(
    { asr: "qwen3-asr" },
    { ...f.options, lane: "system" },
  );
  t.after(() => asr.close());
  assert.equal(f.packets[0].diagnostics, true);
  f.emit({
    type: "progress",
    phase: "import",
    state: "started",
    text: "PRIVATE",
    pcm: "PRIVATE",
    path: "/PRIVATE",
  });
  f.emit({
    type: "progress",
    phase: "warmup",
    state: "completed",
    durationMs: 310,
    chunkMs: 800,
    backend: "mlx",
    runtimeVersion: "0.4.4",
  });
  f.emit({ type: "ready", sampleRate: 16000 });
  await asr.ready;
  const captions = [];
  asr.onEvent = (value) => captions.push(value);
  asr.diagnosticContext("system", {
    interactionId: 71,
    interactionSource: "system",
  });
  asr.begin(7);
  assert(asr.audio(7, Buffer.alloc(960)));
  f.emit({
    type: "progress",
    phase: "feed",
    state: "started",
    id: 7,
    generation: 0,
    step: 1,
    queueMs: 24,
    queueDepth: 3,
  });
  asr.end(7);
  f.emit({
    type: "progress",
    phase: "end-received",
    state: "queued",
    id: 7,
    generation: 0,
    queueDepth: 4,
  });
  const snapshot = asr.diagnosticSnapshot();
  assert.equal(
    snapshot.phase,
    "feed",
    "an end receipt must not hide a stuck feed",
  );
  assert.equal(snapshot.pendingAudioMs, 20);
  assert.equal(snapshot.pendingPackets, 1);
  assert.equal(snapshot.sentAudioMs, 20);
  assert(snapshot.endWaitMs >= 0 && snapshot.progressAgeMs >= 0);
  assert.deepEqual(
    captions,
    [],
    "telemetry is not a caption, final or instruction",
  );
  f.emit({ type: "accepted", id: 7, generation: 0, sequence: 1 });
  f.emit({
    type: "progress",
    phase: "finish",
    state: "completed",
    id: 7,
    generation: 0,
    durationMs: 921,
    queueMs: 100,
    maxQueueMs: 160,
  });
  f.emit({ type: "final", id: 7, generation: 0, text: "正常转写" });
  assert.equal(captions.length, 1);
  assert.equal(asr.diagnosticSnapshot().pendingPackets, 0);
  const finalWait = asr.diagnosticSnapshot().endWaitMs;
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(
    asr.diagnosticSnapshot().endWaitMs,
    finalWait,
    "idle time after a final must not look like a recognizer still waiting",
  );
  const finish = rows.find((r) => r.asr.phase === "finish");
  assert.equal(finish.event, "local-asr");
  assert.equal(finish.source, "qwen3-asr");
  assert.equal(finish.interactionId, 71);
  assert.equal(finish.interactionSource, "system");
  assert.equal(finish.asr.lane, "system");
  assert.equal(finish.asr.segmentId, 7);
  assert.equal(finish.asr.durationMs, 921);
  assert.equal(finish.asr.chunkMs, 800);
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE|正常转写/);
  asr.begin(8);
  assert.equal(asr.diagnosticSnapshot().endWaitMs, undefined);
  assert.equal(asr.finalAt, null);
});

test("retired ASR progress cannot contaminate a new utterance; diagnostic failures cannot stop recognition", async (t) => {
  const runtime = require("../app/runtime-diagnostics"),
    rows = [];
  runtime.configure((event, value) => rows.push(value));
  t.after(() => runtime.configure());
  const f = fixture(),
    asr = new LocalASRSpeech({ asr: "qwen3-asr" }, f.options);
  t.after(() => asr.close());
  f.emit({ type: "ready", sampleRate: 16000 });
  await asr.ready;
  asr.begin(1);
  f.emit({
    type: "progress",
    phase: "feed",
    state: "started",
    id: 1,
    generation: 0,
  });
  asr.cancel();
  asr.begin(2);
  const count = rows.length;
  f.emit({
    type: "progress",
    phase: "finish",
    state: "completed",
    id: 1,
    generation: 0,
    durationMs: 9999,
  });
  f.emit({ type: "progress", phase: "ready", state: "ready" });
  assert.equal(rows.length, count);
  assert.equal(asr.diagnosticSnapshot().phase, "begin");
  assert.equal(asr.diagnosticSnapshot().generation, 1);
  runtime.configure(() => {
    throw Error("log storage failed");
  });
  f.emit({
    type: "progress",
    phase: "feed",
    state: "started",
    id: 2,
    generation: 1,
  });
  const captions = [];
  asr.onEvent = (value) => captions.push(value);
  f.emit({ type: "final", id: 2, generation: 1, text: "新的完整指令" });
  assert.equal(captions.length, 1);
  assert.equal(asr.worker.closed, false);
});

test("worker exceptions keep their last inference stage, without leaking Python stderr", async (t) => {
  const runtime = require("../app/runtime-diagnostics"),
    rows = [];
  runtime.configure((event, value) => rows.push(value));
  t.after(() => runtime.configure());
  const f = fixture(),
    asr = new LocalASRSpeech({ asr: "qwen3-asr" }, f.options);
  t.after(() => asr.close());
  f.emit({ type: "ready", sampleRate: 16000 });
  await asr.ready;
  asr.begin(1);
  f.emit({
    type: "progress",
    phase: "finish",
    state: "started",
    id: 1,
    generation: 0,
  });
  f.children[0].stderr.write(
    "PRIVATE STACK /Users/private/model PRIVATE WORDS",
  );
  f.emit({ type: "error", code: "inference" });
  const failure = rows.find((r) => r.asr.phase === "error");
  assert.equal(failure.localSpeechCode, "LOCAL_SPEECH_INFERENCE");
  assert.equal(failure.asr.lastPhase, "finish");
  assert.equal(failure.asr.state, "failed");
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
});
test("external engines stay opt-in, local paths required, no shell arguments accepted", () => {
  assert.equal(preferences().asr, "apple");
  assert.equal(preferences().tts, "system");
  assert.equal(preferences({ asr: "sensevoice", tts: "kokoro" }).tts, "system");
  assert.throws(() =>
    validate({ asrPython: "python3 -c bad", asrModel: "/missing" }, "asr"),
  );
  assert.throws(() => validate({ ttsPython: "python3" }, "tts"));
});
test("FunASR preserves bounded PCM credits, cumulative partials and generation fencing", async (t) => {
  const f = fixture(),
    asr = new FunASRSpeech({}, f.options);
  t.after(() => asr.close());
  assert.equal(
    f.packets[0].diagnostics,
    false,
    "normal builds do not request worker telemetry",
  );
  f.emit({ type: "ready", sampleRate: 16000 });
  assert.equal((await asr.ready).onDevice, true);
  const transcripts = [];
  asr.onEvent = (event) => transcripts.push(event);
  asr.begin(7);
  for (let i = 0; i < 24; i++) assert(asr.audio(7, Buffer.alloc(960)));
  assert.equal(asr.audio(7, Buffer.alloc(960)), false);
  f.emit({ type: "accepted", id: 7, generation: 0, sequence: 1 });
  assert(asr.audio(7, Buffer.alloc(960)));
  f.emit({ type: "partial", id: 7, generation: 0, text: "暂停" });
  asr.cancel();
  asr.begin(8);
  f.emit({ type: "final", id: 7, generation: 0, text: "旧命令" });
  f.emit({ type: "final", id: 8, generation: 1, text: "暂停视频" });
  assert.deepEqual(
    transcripts.map((x) => x.text),
    ["暂停", "暂停视频"],
  );
  assert.equal(f.launches[0][2].shell, false);
  assert.equal(f.launches[0][2].env.HF_HUB_OFFLINE, "1");
  assert(!f.launches[0][1].some((s) => s.includes("modelscope")));
});
test("system-audio and microphone have independent process/session caches", async (t) => {
  const f = fixture();
  const mic = new FunASRSpeech({}, f.options),
    system = new FunASRSpeech({}, f.options);
  t.after(() => {
    mic.close();
    system.close();
  });
  assert.equal(f.children.length, 2);
  f.children[0].stdout.write('{"type":"ready","sampleRate":16000}\n');
  f.children[1].stdout.write('{"type":"ready","sampleRate":16000}\n');
  await Promise.all([mic.ready, system.ready]);
  mic.begin(1);
  system.begin(1);
  mic.cancel();
  assert.equal(system.generation, 0);
  assert.equal(mic.generation, 1);
});
function block(id, sequence = 1) {
  const pcm = Buffer.alloc(2400 * 4);
  return {
    type: "audio",
    id,
    sequence,
    sampleRate: 24000,
    pcm: pcm.toString("base64"),
  };
}
test("CosyVoice streams validated audio through pull credits; cancellation drops late chunks", async (t) => {
  const f = fixture(),
    tts = new CosyVoice({}, f.options);
  t.after(() => tts.close());
  f.emit({ type: "ready", sampleRate: 24000 });
  const controller = new AbortController();
  const audio = await tts.synthesize("你好", 1, controller.signal);
  const iterator = audio.chunks[Symbol.asyncIterator]();
  const first = iterator.next();
  f.emit(block(1));
  assert.equal((await first).value.samples.length, 2400);
  const next = iterator.next();
  await tick();
  assert(f.packets.some((x) => x.op === "credit"));
  controller.abort();
  f.emit(block(1, 2));
  await assert.rejects(next, { name: "AbortError" });
  assert(
    tts.worker.closed,
    "interrupted upstream inference must not leak threads",
  );
  const pending = tts.synthesize("新回复", 1, new AbortController().signal);
  f.emit({ type: "ready", sampleRate: 24000 });
  const second = await pending;
  assert(second.chunks);
  await second.chunks.return();
});
test("cancel before the stream is pulled releases the engine for the next reply", async (t) => {
  const f = fixture(),
    tts = new CosyVoice({}, f.options);
  t.after(() => tts.close());
  f.emit({ type: "ready", sampleRate: 24000 });
  const c = new AbortController();
  await tts.synthesize("旧回复", 1, c.signal);
  c.abort();
  const pending = tts.synthesize("新回复", 1, new AbortController().signal);
  f.emit({ type: "ready", sampleRate: 24000 });
  const fresh = await pending;
  assert(fresh.chunks);
  tts.close();
});
test("malformed or unsolicited PCM closes the worker rather than authorizing a transcript", async () => {
  const f = fixture(),
    worker = new Worker({}, "asr", f.options);
  f.emit({ type: "ready", sampleRate: 123 });
  await assert.rejects(worker.ready, /invalid data/);
  assert(worker.closed);
});

test("returning an unpulled stream retires its producer without blocking the next reply", async (t) => {
  const f = fixture(),
    tts = new CosyVoice({}, f.options);
  t.after(() => tts.close());
  f.emit({ type: "ready", sampleRate: 24000 });
  const old = await tts.synthesize("旧回复", 1, new AbortController().signal);
  await old.chunks.return();
  const pending = tts.synthesize("新回复", 1, new AbortController().signal);
  f.emit({ type: "ready", sampleRate: 24000 });
  const current = await pending;
  await old.chunks.return(); // Old retirement must not kill this NEW worker.
  assert.equal(tts.worker.closed, false);
  const next = current.chunks.next();
  f.emit(block(2));
  assert.equal((await next).value.samples.length, 2400);
  await current.chunks.return();
});

test("empty CosyVoice output fails instead of silently completing a reply", async (t) => {
  const f = fixture(),
    tts = new CosyVoice({}, f.options);
  t.after(() => tts.close());
  f.emit({ type: "ready", sampleRate: 24000 });
  const audio = await tts.synthesize("你好", 1.5, new AbortController().signal);
  assert.equal(f.packets.find((p) => p.op === "speak").rate, 1);
  const waiting = audio.chunks.next();
  f.emit({ type: "ended", id: 1 });
  await assert.rejects(waiting, /invalid data/);
  assert(tts.worker.closed);
});

test("aborting an already produced but unconsumed reply releases admission without closing the healthy worker", async (t) => {
  const f = fixture(),
    tts = new CosyVoice({}, f.options);
  t.after(() => tts.close());
  f.emit({ type: "ready", sampleRate: 24000 });
  const controller = new AbortController();
  const old = await tts.synthesize("旧回复", 1, controller.signal);
  f.emit(block(1));
  f.emit({ type: "ended", id: 1 });
  controller.abort();
  const fresh = await tts.synthesize("新回复", 1, new AbortController().signal);
  await old.chunks.return();
  assert.equal(tts.worker.closed, false);
  assert.equal(f.children.length, 1);
  await fresh.chunks.return();
});

test("CosyVoice flows through Narrator sentence streaming without concurrent synthesis or cold restarts", async (t) => {
  const { Narrator } = require("../app/narrator");
  const f = fixture(),
    tts = new CosyVoice({}, f.options),
    heard = [];
  t.after(() => tts.close());
  f.emit({ type: "ready", sampleRate: 24000 });
  const playback = Object.assign(
    () => assert.fail("expected continuous playback"),
    {
      stream: async ({ chunks }) => {
        for await (const chunk of chunks) heard.push(chunk);
      },
    },
  );
  const narrator = new Narrator(undefined, "darwin", playback);
  narrator.enginePreference = () => tts;
  const stream = narrator.sayStream();
  const opening = "你好，我们先看看这篇新闻，然后再按照你的要求打开相关网页。";
  stream.push(opening);
  await tick();
  assert.equal(f.packets.filter((p) => p.op === "speak").length, 1);
  f.emit(block(1));
  f.emit({ type: "ended", id: 1 });
  await tick();
  assert.equal(heard.length, 1, "first sentence plays before the reply ends");
  stream.push(opening + "接下来我会简要说明重点。");
  const finished = stream.end();
  await tick();
  assert.equal(f.packets.filter((p) => p.op === "speak").length, 2);
  f.emit(block(2));
  f.emit({ type: "ended", id: 2 });
  await finished;
  assert.equal(heard.length, 2);
  assert.equal(f.children.length, 1, "normal completion reuses the warm model");
  assert.equal(tts.worker.closed, false);
});

test("Qwen local ASR replaces revised partials, keeps the process warm and fences old turns", async (t) => {
  const f = fixture();
  const speech = new LocalASRSpeech({ asr: "qwen3-asr" }, f.options);
  t.after(() => speech.close());
  assert.equal(f.packets[0].settings.asr, "qwen3-asr");
  f.emit({ type: "ready", sampleRate: 16000 });
  assert.deepEqual(await speech.ready, {
    onDevice: true,
    locale: "auto",
    source: "qwen3-asr",
  });
  const rows = [];
  speech.onEvent = (row) => rows.push(row);
  speech.begin(1);
  for (const text of ["写 anydad", "写 AnyDive", "写 AnyDive 在右边"])
    f.emit({ type: "partial", id: 1, generation: 0, text });
  speech.cancel();
  speech.begin(2);
  f.emit({ type: "final", id: 1, generation: 0, text: "不能执行的旧指令" });
  f.emit({ type: "final", id: 2, generation: 1, text: "你好 hello" });
  assert.deepEqual(
    rows.map((row) => row.text),
    ["写 anydad", "写 AnyDive", "写 AnyDive 在右边", "你好 hello"],
  );
  assert.equal(
    f.children.length,
    1,
    "retiring a turn does not cold-restart the model",
  );
  assert.throws(
    () => new LocalASRSpeech({ asr: "apple" }, f.options),
    /Choose existing local/,
  );
});
