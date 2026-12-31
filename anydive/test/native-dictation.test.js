const test = require("node:test");
const assert = require("node:assert/strict");
const { NativeDictation } = require("../app/native-dictation");
const {
  MacSpeech,
  speechLocale,
  macSpeechInfo,
  appleSpeechReadiness,
  macDictationSettingsUrls,
  macSpeechRomanize,
  macSpeechPinyin,
  recognitionError,
} = require("../app/mac-speech");

function fixture(t, mergeMs = 0) {
  const captions = [],
    finals = [],
    errors = [],
    begins = [],
    sent = [];
  let probability = 0,
    disposed = 0;
  const speech = {
    begin: (id) => sent.push(["begin", id]),
    audio: (id, data) => sent.push(["audio", id, data]),
    end: (id) => sent.push(["end", id]),
    cancel: () => sent.push(["cancel"]),
    close: () => sent.push(["close"]),
  };
  const vad = { score: async () => probability, close: () => disposed++ };
  const adapter = new NativeDictation(speech, vad, {
    caption: (text) => captions.push(text),
    final: (text, metrics) => finals.push({ text, metrics }),
    begin: (value) => begins.push(value),
    error: (error) => errors.push(error),
    mergeMs,
  });
  t.after(() => adapter.close());
  return {
    adapter,
    speech,
    vad,
    captions,
    finals,
    errors,
    begins,
    sent,
    disposed: () => disposed,
    emit: (type, text, id = adapter.parts.at(-1)?.id) =>
      speech.onEvent({ type, text, id }),
    async feed(n, p) {
      probability = p;
      for (let i = 0; i < n; i++) {
        adapter.audio(Buffer.alloc(960));
        await adapter.serial;
      }
    },
  };
}
test("native recognition failures retain structured cause through two diagnostic sanitizations", async (t) => {
  const f = fixture(t);
  let cause;
  f.adapter.cb.error = (_message, details) => {
    cause = details;
  };
  await f.feed(4, 0.9);
  f.speech.onEvent({
    type: "error",
    message: "private sentence",
    details: [
      { domain: "kAFAssistantErrorDomain", code: 1101 },
      { domain: "private transcript", code: 7 },
    ],
  });
  const { fields } = require("../app/diagnostics");
  const safe = fields(fields(cause, "voice-error"), "voice-error");
  assert.equal(safe.reason, "recognition-failed");
  assert.equal(safe.speechPhase, "recording");
  assert.equal(safe.audioFrames, 4);
  assert.deepEqual(safe.details, [
    { domain: "kAFAssistantErrorDomain", code: 1101 },
  ]);
  assert.doesNotMatch(JSON.stringify(safe), /private/);
});
test("speech metrics expose PCM queue delay without changing endpoint policy", async (t) => {
  const f = fixture(t),
    release = Promise.withResolvers();
  f.vad.score = async () => {
    await release.promise;
    return 0.9;
  };
  for (let i = 0; i < 4; i++) f.adapter.audio(Buffer.alloc(960));
  await new Promise((resolve) => setTimeout(resolve, 25));
  release.resolve();
  await f.adapter.serial;
  f.vad.score = async () => 0;
  await f.feed(18, 0);
  f.emit("final", "降低系统音量");
  assert(f.finals[0].metrics.audioQueueMs >= 15);
});

test("timeout recovery preserves the local ASR stage and both queues before cancelling the generation", async (t) => {
  const f = fixture(t),
    receipts = [];
  let context;
  f.speech.diagnosticContext = (lane, trace) => {
    context = { lane, trace };
  };
  f.speech.diagnosticSnapshot = () => ({
    workerId: 2,
    lane: "microphone",
    phase: "feed",
    state: "started",
    generation: 0,
    segmentId: 1,
    progressAgeMs: 8200,
    pendingPackets: 24,
    pendingAudioMs: 480,
    endWaitMs: 8100,
  });
  f.adapter.cb.recovered = (receipt) => receipts.push(receipt);
  await f.feed(4, 0.9);
  assert.equal(context.lane, "voice");
  assert(context.trace.interactionId > 0);
  f.adapter.recover("Timed out", "recognition-timeout");
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].asr.phase, "feed");
  assert.equal(receipts[0].asr.endWaitMs, 8100);
  assert.equal(receipts[0].asr.pendingAudioMs, 480);
  assert.equal(receipts[0].queuedVadFrames, 0);
  assert.equal(f.errors.length, 0);
  const { fields } = require("../app/diagnostics");
  const exported = fields(
    fields(receipts[0], "voice-segment"),
    "voice-segment",
  );
  assert.deepEqual(exported.asr, receipts[0].asr);
  assert.equal(exported.reason, "recognition-timeout");
});

test("quiet speech starts at the shared threshold but protected playback keeps its higher gate", async (t) => {
  const f = fixture(t);
  await f.feed(8, 0.3);
  await f.feed(1, 0.55);
  assert.equal(f.begins.length, 0, "one spike is not speech onset");
  await f.feed(1, 0.55);
  assert.equal(f.begins.length, 1);
  assert.equal(f.begins[0].preRollMs, 200);
  const protectedCall = fixture(t);
  protectedCall.adapter.cb.speechThreshold = () => 0.6;
  await protectedCall.feed(8, 0.55);
  assert.equal(protectedCall.begins.length, 0);
  await protectedCall.feed(2, 0.8);
  assert.equal(protectedCall.begins.length, 1);
});

test("Apple context hints are applied before begin without making them mandatory", async (t) => {
  const f = fixture(t);
  f.adapter.cb.context = () => ["微信", "小明"];
  f.speech.setContext = (terms) => f.sent.push(["context", ...terms]);
  await f.feed(2, 0.9);
  assert.deepEqual(f.sent[0], ["context", "微信", "小明"]);
  assert.equal(f.sent[1][0], "begin");
  const older = fixture(t);
  older.speech.setContext = () => {
    throw Error("Unavailable");
  };
  await older.feed(2, 0.9);
  assert(older.sent.some(([type]) => type === "begin"));
  assert.deepEqual(older.errors, []);
});

test("native partial captions replace revisions; only the final sentence submits once", async (t) => {
  const f = fixture(t);
  await f.feed(4, 0.9);
  f.emit("partial", "打开百");
  f.emit("partial", "打开百度");
  f.emit("partial", "打开白度");
  assert.deepEqual(f.captions, ["打开百", "打开百度", "打开白度"]);
  assert.equal(f.finals.length, 0);
  await f.feed(18, 0);
  assert.equal(f.adapter.committed, true);
  const id = f.adapter.parts[0].id;
  f.emit("final", "打开百度。", id);
  f.emit("final", "打开百度。", id);
  assert.equal(f.finals.length, 1);
  assert.equal(f.finals[0].text, "打开百度。");
  assert.equal(f.finals[0].metrics.source, "macos");
  assert.ok(Number.isFinite(f.finals[0].metrics.endpointMs));
  assert.deepEqual(f.errors, []);
  await f.feed(3, 0.9);
  assert.equal(f.begins.length, 2);
});

test("empty finalized segments have a separate receipt and never submit microphone commands", async (t) => {
  const f = fixture(t);
  const empty = [],
    statuses = [];
  f.adapter.cb.empty = (metrics) => empty.push(metrics);
  f.adapter.cb.status = (text) => statuses.push(text);
  await f.feed(4, 0.9);
  await f.feed(18, 0);
  const id = f.adapter.parts[0].id;
  f.emit("final", "", id);
  f.emit("final", "late text", id);
  assert.equal(empty.length, 1);
  assert.equal(empty[0].segments, 1);
  assert(empty[0].totalMs >= 0);
  assert.equal(statuses.length, 1);
  assert.equal(f.finals.length, 0);
  assert.equal(f.adapter.pending, false);
  await f.feed(4, 0.9);
  await f.feed(18, 0);
  f.emit("final", "新指令");
  assert.equal(empty.length, 1);
  assert.equal(f.finals.length, 1);
});

test(
  "continuous playback cannot keep seven retracted Apple segments stuck in one utterance",
  { timeout: 3000 },
  async (t) => {
    const f = fixture(t, 230);
    let now = 0;
    f.adapter.clock = () => now;
    const empty = [],
      receipts = [];
    f.adapter.cb.settleMs = () => 420;
    f.adapter.cb.turnSettleMs = () => 850;
    f.adapter.cb.mediaPlaying = () => true;
    f.adapter.cb.empty = (metrics) => empty.push(metrics);
    f.adapter.cb.segment = (receipt) => receipts.push(receipt);
    for (let i = 0; i < 7; i++) {
      now += 2000; // allow the independent recognizer's empty-result backoff
      await f.feed(8, 0.9); // media never supplies a quiet endpoint
      const id = f.adapter.parts[0].id;
      f.emit("partial", "暂停这个视频", id);
      f.speech.onEvent({
        type: "final",
        id,
        text: "",
        details: [
          {
            domain: "kAFAssistantErrorDomain",
            code: 1110,
            message: "private audio",
          },
        ],
      });
      assert.equal(f.adapter.pending, false);
      assert.equal(empty.length, i + 1);
      assert.equal(empty.at(-1).segments, 1);
    }
    assert.equal(f.begins.filter((b) => b.first).length, 7);
    assert.equal(f.finals.length, 0, "never execute retracted partials");
    const { fields } = require("../app/diagnostics");
    const safe = fields(fields(receipts[0], "voice-segment"), "voice-segment");
    assert.equal(safe.reason, "no-transcript");
    assert.equal(safe.previousChars, 6);
    assert.equal(safe.hasCaption, false);
    assert.deepEqual(safe.details, [
      { domain: "kAFAssistantErrorDomain", code: 1110 },
    ]);
    assert.doesNotMatch(JSON.stringify(safe), /private audio|暂停/);
    const nextFinal = Promise.withResolvers();
    const recordFinal = f.adapter.cb.final;
    f.adapter.cb.final = (...args) => {
      recordFinal(...args);
      nextFinal.resolve();
    };
    now += 2000;
    await f.feed(4, 0.9);
    await f.feed(30, 0);
    f.emit("final", "暂停这个视频");
    // Observe the lifecycle receipt, not a 30 ms margin over the merge timer.
    // Under suite load an early timer tick can legitimately reschedule once.
    await nextFinal.promise;
    assert.equal(f.finals.length, 1, "next real utterance remains live");
  },
);

test("premature empty native finals back off without losing the next utterance's PCM or stopping VAD", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  let now = 0;
  f.adapter.clock = () => now;
  await f.feed(4, 0.9);
  f.emit("final", "");
  assert.equal(f.adapter.snapshot().retryDelayMs, 250);
  const beginCount = () => f.sent.filter(([type]) => type === "begin").length;
  const firstAudio = f.sent.length;
  for (let n = 1; n <= 6; n++) {
    f.adapter.audio(Buffer.alloc(960, n));
    await f.adapter.serial;
  }
  assert.equal(beginCount(), 1);
  assert.equal(f.adapter.parts[0].pcm.length, 6);
  assert.equal(f.adapter.audioFrames, 10, "the ear and its VAD remain live");
  now = 249;
  t.mock.timers.tick(249);
  assert.equal(beginCount(), 1);
  now = 250;
  t.mock.timers.tick(1);
  assert.equal(beginCount(), 2);
  assert.deepEqual(
    f.sent
      .slice(firstAudio)
      .filter(([kind]) => kind === "audio")
      .map(([, , bytes]) => bytes[0]),
    [1, 2, 3, 4, 5, 6],
    "keep ordered audio, not a truncated tail",
  );
  f.emit("final", "");
  assert.equal(f.adapter.snapshot().retryDelayMs, 500);
  await f.feed(6, 0.9);
  now = 750;
  t.mock.timers.tick(500);
  await f.feed(18, 0);
  f.emit("final", "暂停视频");
  assert.equal(f.finals.length, 1);
  assert.equal(f.adapter.snapshot().retryDelayMs, 0);
  assert.equal(f.adapter.snapshot().emptyRetryCount, 0);
  assert.deepEqual(f.errors, []);
});

test("microphone and system ears back off independently, with bounded retries and no timer after stop", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const mic = fixture(t),
    system = fixture(t);
  let now = 0;
  mic.adapter.clock = system.adapter.clock = () => now;
  system.adapter.traceSource = "system";
  for (const f of [mic, system]) {
    await f.feed(4, 0.9);
    f.emit("final", "");
    await f.feed(4, 0.9);
  }
  now = 250;
  t.mock.timers.tick(250);
  assert.equal(mic.adapter.parts[0].started, true);
  assert.equal(system.adapter.parts[0].started, undefined);
  now = 500;
  t.mock.timers.tick(250);
  assert.equal(system.adapter.parts[0].started, true);
  for (let i = 0; i < 5; i++) {
    for (const f of [mic, system]) {
      f.emit("final", "");
      await f.feed(4, 0.9);
    }
    assert(mic.adapter.snapshot().retryDelayMs <= 1000);
    assert(system.adapter.snapshot().retryDelayMs <= 2000);
    now += 2000;
    t.mock.timers.tick(2000);
  }
  mic.emit("final", "");
  await mic.feed(4, 0.9);
  const begins = mic.sent.filter(([kind]) => kind === "begin").length;
  mic.adapter.invalidate();
  now += 3000;
  t.mock.timers.tick(3000);
  assert.equal(mic.sent.filter(([kind]) => kind === "begin").length, begins);
  assert.equal(mic.adapter.snapshot().retryDelayMs, 0);
  system.emit("final", "");
  await system.feed(4, 0.9);
  const systemBegins = system.sent.filter(([kind]) => kind === "begin").length;
  system.adapter.close();
  now += 3000;
  t.mock.timers.tick(3000);
  assert.equal(
    system.sent.filter(([kind]) => kind === "begin").length,
    systemBegins,
  );
});

test("an empty trailing segment does not erase prior final words or bypass their pause window", async (t) => {
  const f = fixture(t, 500);
  await f.feed(4, 0.9);
  const first = f.adapter.parts[0].id;
  await f.feed(18, 0);
  f.emit("final", "打开", first);
  await f.feed(4, 0.9);
  f.emit("final", "");
  assert.equal(f.adapter.transcript(), "打开");
  assert.equal(f.adapter.pending, true);
  assert.equal(f.finals.length, 0);
});

test("snapshot phases distinguish continued speech, final wait and answer settling without transcript", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  f.adapter.cb.settleMs = () => 1200;
  await f.feed(4, 0.9);
  f.emit("partial", "private spoken words");
  const recording = f.adapter.snapshot();
  assert.equal(recording.speechPhase, "recording");
  assert.equal(recording.hasCaption, true);
  await f.feed(18, 0);
  assert.equal(f.adapter.snapshot().speechPhase, "awaiting-final");
  assert.equal(f.adapter.snapshot().quietMs, 576);
  assert.equal(f.adapter.snapshot().audioFrames, 22);
  f.emit("final", "private final words");
  assert.equal(f.adapter.snapshot().speechPhase, "settling");
  t.mock.timers.tick(1300);
  assert.equal(f.finals.length, 0);
  await f.feed(22, 0);
  t.mock.timers.tick(1300);
  assert.equal(f.finals.length, 1);
  assert.equal(f.adapter.snapshot().speechPhase, "idle");
  assert.doesNotMatch(JSON.stringify(recording), /private/);
});

test("a resumed utterance waits for both final segments and serializes Apple requests", async (t) => {
  const f = fixture(t);
  await f.feed(4, 0.9);
  const first = f.adapter.parts[0].id;
  await f.feed(18, 0);
  await f.feed(4, 0.9);
  const second = f.adapter.parts[1].id;
  assert.equal(f.sent.filter(([type]) => type === "begin").length, 1);
  f.emit("final", "打开浏览器", first);
  assert.equal(f.finals.length, 0);
  assert.equal(f.sent.filter(([type]) => type === "begin").length, 2);
  f.emit("partial", "搜索天气", second);
  assert.equal(f.captions.at(-1), "打开浏览器 搜索天气");
  await f.feed(18, 0);
  f.emit("final", "搜索明天天气", second);
  assert.equal(f.finals[0].text, "打开浏览器 搜索明天天气");
  assert.equal(f.finals[0].metrics.segments, 2);
  assert.deepEqual(
    f.begins.map((b) => b.first),
    [true, false],
  );
});

test("a spoken answer A followed by no B stays one answer across ASR endpoints", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  f.adapter.cb.settleMs = () => 1200;
  await f.feed(4, 0.9);
  f.emit("partial", "A");
  await f.feed(18, 0);
  f.emit("final", "选 A");
  assert.equal(f.adapter.pending, true);
  t.mock.timers.tick(500);
  assert.equal(f.finals.length, 0);
  await f.feed(4, 0.9);
  f.emit("partial", "不，改成");
  assert.equal(f.captions.at(-1), "选 A 不，改成");
  await f.feed(40, 0);
  f.emit("final", "不，改成 B");
  assert.deepEqual(
    f.finals.map((v) => v.text),
    ["选 A 不，改成 B"],
  );
  assert.equal(f.finals[0].metrics.segments, 2);
  assert.equal(f.adapter.pending, false);
});

test("an early recognizer final cannot answer a question while the user is still speaking", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  f.adapter.cb.settleMs = () => 1200;
  await f.feed(4, 0.9);
  f.emit("final", "A");
  t.mock.timers.tick(1300);
  assert.equal(f.finals.length, 0);
  await f.feed(40, 0);
  t.mock.timers.tick(1300);
  assert.deepEqual(
    f.finals.map((v) => v.text),
    ["A"],
  );
});

test("cancel discards stale finals and unfinished speech until a silence boundary", async (t) => {
  const f = fixture(t);
  await f.feed(3, 0.9);
  const old = f.adapter.parts[0].id;
  f.adapter.invalidate();
  f.emit("final", "不能执行", old);
  await f.feed(30, 0.9);
  assert.equal(f.adapter.parts.length, 0);
  await f.feed(18, 0);
  await f.feed(3, 0.9);
  assert.ok(f.adapter.parts[0].id > old);
  await f.feed(18, 0);
  f.emit("final", "新指令");
  assert.deepEqual(
    f.finals.map((x) => x.text),
    ["新指令"],
  );
});

test("continuous playback closes the segment instead of waiting for silence", async (t) => {
  const f = fixture(t);
  f.adapter.cb.mediaPlaying = () => true;
  f.adapter.cb.mediaPartFrames = () => 30;
  await f.feed(32, 0.9);
  // The VAD never goes quiet while a video plays; the length bound still ends
  // the segment and holds new speech back until this group flushes.
  assert.equal(f.adapter.active, false);
  assert.equal(f.adapter.hold, true);
  const id = f.adapter.parts[0].id;
  f.emit("final", "打开百度地图", id);
  assert.deepEqual(
    f.finals.map((x) => x.text),
    ["打开百度地图"],
  );
  assert.equal(f.adapter.hold, false);
  assert.equal(f.adapter.parts.length, 0);
  await f.feed(4, 0.9);
  assert.equal(f.begins.at(-1).first, true);
});

test("continuous audio does not keep a cancelled segment suppressed forever", async (t) => {
  const f = fixture(t);
  await f.feed(3, 0.9);
  f.adapter.invalidate();
  assert.equal(f.adapter.suppress, true);
  await f.feed(80, 0.9);
  assert.equal(f.adapter.suppress, false);
  assert.ok(f.adapter.parts.length > 0);
});

test("closing during VAD inference does not send late PCM and releases VAD once", async (t) => {
  const f = fixture(t);
  let resolve;
  f.vad.score = () =>
    new Promise((done) => {
      resolve = done;
    });
  f.adapter.audio(Buffer.alloc(960));
  await Promise.resolve();
  const closing = f.adapter.close();
  resolve(0.99);
  await closing;
  f.adapter.close();
  assert.equal(f.disposed(), 1);
  assert.deepEqual(f.sent, [["close"]]);
});

test("a native final timeout retires one utterance and keeps listening without submitting provisional text", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  const recoveries = [];
  f.adapter.cb.recovered = (receipt) => recoveries.push(receipt);
  await f.feed(3, 0.9);
  f.emit("partial", "尚未确认");
  await f.feed(18, 0);
  t.mock.timers.tick(8001);
  assert.equal(f.finals.length, 0);
  assert.deepEqual(f.errors, []);
  assert.equal(recoveries[0].reason, "recognition-timeout");
  assert(!f.adapter.closed);
  f.emit("final", "不允许执行的迟到指令", 1);
  assert.equal(f.finals.length, 0);
  await f.feed(3, 0.9);
  await f.feed(18, 0);
  f.emit("final", "新指令");
  assert.equal(f.finals[0].text, "新指令");
});

test("invalid audio stops; transient queue backlog discards its generation without disabling the microphone", async (t) => {
  const f = fixture(t);
  f.adapter.audio(Buffer.alloc(20));
  assert.match(f.errors[0], /fell behind/);
  const g = fixture(t);
  const recoveries = [];
  g.adapter.cb.recovered = (receipt) => recoveries.push(receipt);
  for (let i = 0; i < 101; i++) g.adapter.audio(Buffer.alloc(960));
  assert.deepEqual(g.errors, []);
  assert.equal(recoveries[0].reason, "audio-backlog");
  assert(!g.adapter.closed);
  await g.adapter.serial;
  assert.equal(g.sent.filter(([type]) => type === "audio").length, 0);
});

test("native PCM pumping yields between bursts and bounds stalled-engine backlog without stale finals", async (t) => {
  const f = fixture(t);
  await f.feed(3, 0.9);
  const first = f.adapter.parts[0].id;
  const part = f.adapter.parts[0];
  const start = f.sent.length;
  part.pcm = Array.from({ length: 100 }, () => Buffer.alloc(960));
  f.adapter.pump();
  assert(f.sent.length - start <= 12);
  assert(part.pcm.length >= 88);
  const recoveries = [];
  f.adapter.cb.recovered = (receipt) => recoveries.push(receipt);
  part.pcm = Array.from({ length: 251 }, () => Buffer.alloc(960));
  f.adapter.pump();
  assert.equal(recoveries[0].queuedAudioMs, 5020);
  assert(!f.adapter.closed);
  f.emit("final", "迟到的旧指令", first);
  assert.equal(f.finals.length, 0);
  await f.feed(70, 0); // bounded suppression, no engine restart
  await f.feed(3, 0.9);
  await f.feed(18, 0);
  f.emit("final", "重新说的指令");
  assert.equal(f.finals[0].text, "重新说的指令");
});

test("fresh IPC bursts drain without resetting speech just because they contain over 500 ms of audio", async (t) => {
  const f = fixture(t),
    recoveries = [];
  f.adapter.cb.recovered = (r) => recoveries.push(r);
  await f.feed(3, 0.9);
  const id = f.adapter.parts[0].id;
  f.emit("partial", "这是我的左手");
  const blocked = Promise.withResolvers();
  f.vad.score = () => blocked.promise;
  for (let i = 0; i < 60; i++) f.adapter.audio(Buffer.alloc(960));
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(f.adapter.depth, 60);
  assert.equal(f.adapter.snapshot().queuedVadMs, 1200);
  assert(f.adapter.snapshot().queuedVadAgeMs < 500);
  blocked.resolve(0);
  await f.adapter.serial;
  f.emit("final", "这是我的左手还是右手？", id);
  assert.equal(f.finals[0].text, "这是我的左手还是右手？");
  assert.deepEqual(recoveries, []);
  assert.deepEqual(f.errors, []);
  assert.equal(f.adapter.vadQueue.size, 0);
});

test("a genuinely slow VAD is retired by measured wait even if no more PCM arrives", async (t) => {
  const f = fixture(t),
    recovery = [];
  f.adapter.cb.recovered = (r) => recovery.push(r);
  const blocked = Promise.withResolvers();
  f.vad.score = () => blocked.promise;
  f.adapter.audio(Buffer.alloc(960));
  await new Promise((r) => setTimeout(r, 550));
  assert.equal(recovery.length, 1);
  assert.equal(recovery[0].backlogSource, "vad");
  assert.equal(recovery[0].queuedVadFrames, 1);
  assert(recovery[0].queuedVadAgeMs >= 500);
  assert(recovery[0].vadScoreAgeMs >= 490);
  const { fields } = require("../app/diagnostics");
  const safe = fields(fields(recovery[0], "voice-segment"), "voice-segment");
  assert.equal(safe.queuedVadAgeMs, recovery[0].queuedVadAgeMs);
  assert.equal(safe.vadScoreAgeMs, recovery[0].vadScoreAgeMs);
  blocked.resolve(0.9);
  await f.adapter.serial;
  assert.equal(f.adapter.depth, 0);
  assert.equal(f.adapter.audioRetirement, null);
  assert.equal(f.finals.length, 0);
  assert(!f.adapter.closed);
});

test("one delayed VAD batch cannot exhaust the recovery budget with successive camera/IPC audio bursts", async (t) => {
  const f = fixture(t);
  const recovery = [];
  f.adapter.cb.recovered = (row) => recovery.push(row);
  await f.feed(3, 0.9);
  const oldId = f.adapter.parts[0].id;
  f.emit("partial", "未说完的命令", oldId);
  const blocked = Promise.withResolvers();
  const score = f.vad.score;
  f.vad.score = () => blocked.promise;
  let resets = 0;
  f.vad.reset = () => resets++;
  for (let i = 0; i < 100; i++) f.adapter.audio(Buffer.alloc(960));
  // Make the first score actually start; the rest are queued behind it.
  await Promise.resolve();
  f.adapter.audio(Buffer.alloc(960));
  const generation = f.adapter.generation;
  for (let i = 0; i < 100; i++) f.adapter.audio(Buffer.alloc(960));
  assert.equal(recovery.length, 1, "one incident, not one failure per packet");
  assert.equal(recovery[0].backlogSource, "vad");
  assert.equal(recovery[0].queuedVadFrames, 100);
  assert.equal(recovery[0].queuedVadMs, 2000);
  assert.equal(f.adapter.depth, 100, "retiring queue stays bounded");
  assert.equal(f.adapter.generation, generation);
  assert.deepEqual(f.errors, []);
  assert.equal(f.sent.filter(([kind]) => kind === "cancel").length, 1);
  f.emit("final", "不要执行这条旧指令", oldId);
  assert.deepEqual(f.finals, []);
  blocked.resolve(0.9);
  await f.adapter.serial;
  assert.equal(f.adapter.depth, 0);
  assert.equal(resets, 1);
  assert.equal(f.adapter.audioRetirement, null);
  assert(!f.adapter.closed);
  f.vad.score = score;
  await f.feed(20, 0);
  await f.feed(4, 0.9);
  await f.feed(18, 0);
  f.emit("final", "请执行这条新的完整指令");
  assert.equal(f.finals.at(-1).text, "请执行这条新的完整指令");
});

test("a retired VAD rejection cannot kill the next generation, and a stuck retirement has a real deadline", async (t) => {
  const f = fixture(t);
  const blocked = Promise.withResolvers();
  f.vad.score = () => blocked.promise;
  for (let i = 0; i < 100; i++) f.adapter.audio(Buffer.alloc(960));
  await Promise.resolve();
  f.adapter.audio(Buffer.alloc(960));
  blocked.reject(Error("retired score"));
  await f.adapter.serial;
  assert.deepEqual(f.errors, []);
  assert(!f.adapter.closed);

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stalled = fixture(t);
  const hung = Promise.withResolvers();
  stalled.vad.score = () => hung.promise;
  for (let i = 0; i < 100; i++) stalled.adapter.audio(Buffer.alloc(960));
  await Promise.resolve();
  stalled.adapter.audio(Buffer.alloc(960));
  for (let i = 0; i < 100; i++) stalled.adapter.audio(Buffer.alloc(960));
  assert.deepEqual(stalled.errors, []);
  t.mock.timers.tick(3001);
  assert(
    stalled.adapter.closed,
    "a permanently broken VAD must not masquerade as live capture",
  );
  assert.match(stalled.errors[0], /did not recover/);
  await Promise.resolve();
  assert.equal(
    stalled.disposed(),
    1,
    "shutdown does not wait for a stuck score",
  );
  hung.resolve(0);
  await stalled.adapter.serial;
  assert.equal(stalled.errors.length, 1);
});

test("backlog diagnostics distinguish VAD congestion from recognizer PCM, without including user audio", async (t) => {
  const f = fixture(t);
  const recovery = [];
  f.adapter.cb.recovered = (row) => recovery.push(row);
  await f.feed(3, 0.9);
  f.adapter.parts[0].pcm = Array.from({ length: 251 }, () => Buffer.alloc(960));
  f.adapter.pump();
  const { fields } = require("../app/diagnostics");
  const safe = fields(
    fields(
      {
        ...recovery[0],
        audio: "private",
        text: "private",
        backlogSource: "recognizer",
      },
      "voice-segment",
    ),
    "voice-segment",
  );
  assert.equal(safe.backlogSource, "recognizer");
  assert.equal(safe.queuedVadFrames, 0);
  assert.equal(safe.queuedVadMs, 0);
  assert.equal(safe.queuedAudioMs, 5020);
  assert(!JSON.stringify(safe).includes("private"));
  assert.equal(fields({ backlogSource: "private" }).backlogSource, undefined);
});

test("repeated recognizer recovery is bounded and becomes an explicit error", (t) => {
  const f = fixture(t);
  for (let i = 0; i < 3; i++)
    f.adapter.recover("Timed out", "recognition-timeout");
  assert(f.adapter.closed);
  assert.deepEqual(f.errors, ["Timed out"]);
});

test("native bridge keeps audio on device by default and maps Chinese locales", async (t) => {
  let opened,
    closed = 0;
  const events = [
    { type: "ready", onDevice: true },
    { type: "partial", id: 1, text: "中文" },
  ];
  const native = {
    open: (...args) => {
      opened = args;
    },
    close: () => closed++,
    read: (_, out) => {
      const e = events.shift();
      return e ? out.write(JSON.stringify(e)) : 0;
    },
  };
  const speech = new MacSpeech("zh-Hans", false, (s) => s, native);
  t.after(() => speech.close());
  const received = [];
  speech.onEvent = (e) => received.push(e);
  speech.drain();
  assert.equal((await speech.ready).onDevice, true);
  assert.equal(opened[1], "zh-CN");
  assert.equal(opened[2], true);
  assert.equal(received[0].text, "中文");
  speech.close();
  speech.close();
  assert.equal(closed, 1);
  assert.equal(speechLocale("zh-Hant"), "zh-TW");
  assert.equal(speechLocale("auto"), "");
});

test("native bridge bounds recognition hints and romanizes short Chinese names locally", async (t) => {
  const events = [{ type: "ready", onDevice: true }];
  let sent, romanized;
  const native = {
    open() {},
    close() {},
    read(_, out) {
      const event = events.shift();
      return event ? out.write(JSON.stringify(event)) : 0;
    },
    context(_, json) {
      sent = JSON.parse(json);
      return sent.length;
    },
    romanize(text, out) {
      romanized = text;
      return out.write(JSON.stringify(["shao", "wen", "qi"]));
    },
  };
  const speech = new MacSpeech("zh-Hans", false, (s) => s, native);
  speech.drain();
  await speech.ready;
  const count = speech.setContext([
    "邵文琪",
    "shaowenqi",
    "bad\nterm",
    "x",
    ...Array.from({ length: 120 }, (_, i) => `Term ${i}`),
  ]);
  assert.equal(count, 96);
  assert.equal(sent.length, 96);
  assert.equal(sent[0], "邵文琪");
  assert.equal(sent[1], "shaowenqi");
  assert.ok(!sent.includes("bad\nterm"));
  assert.ok(!sent.includes("x"));
  assert.deepEqual(macSpeechRomanize("邵文琪", native), ["shao", "wen", "qi"]);
  assert.equal(romanized, "邵文琪");
  speech.close();
  assert.equal(speech.setContext(["closed"]), 0);
});

test("pinyin handwriting bridge preserves ü and refuses an old or partly invalid native result", () => {
  const native = {
    pinyin(text, out) {
      assert.equal(text, "吕布");
      return out.write(JSON.stringify(["lü", "bu"]));
    },
  };
  assert.deepEqual(macSpeechPinyin("吕布", native), ["lü", "bu"]);
  assert.deepEqual(
    macSpeechPinyin("吕布", {
      romanize() {
        assert.fail("lossy ASR bridge must not be used");
      },
    }),
    [],
  );
  for (const invalid of [["lü", "<script>"], ["lü", 1], {}, []]) {
    assert.deepEqual(
      macSpeechPinyin("吕布", {
        pinyin: (_text, out) => out.write(JSON.stringify(invalid)),
      }),
      [],
    );
  }
});

test("native consent failure rejects startup without leaving a poller running", async () => {
  const speech = new MacSpeech("en", true, (s) => s, {
    open(_, locale, localOnly) {
      assert.equal(localOnly, false);
    },
    read: (_, out) =>
      out.write(JSON.stringify({ type: "error", code: "permission" })),
    close() {},
  });
  const rejected = assert.rejects(speech.ready, /Allow Speech Recognition/);
  speech.drain();
  await rejected;
  assert.equal(speech.closed, true);
});

test("online fallback accepts a ready event without on-device support", async (t) => {
  let opened;
  const events = [
    {
      type: "ready",
      locale: "zh-CN",
      onDevice: false,
      supportsOnDevice: false,
    },
  ];
  const speech = new MacSpeech("zh-CN", true, (s) => s, {
    open(...args) {
      opened = args;
    },
    close() {},
    read(_, out) {
      const event = events.shift();
      return event ? out.write(JSON.stringify(event)) : 0;
    },
  });
  t.after(() => speech.close());
  speech.drain();
  const ready = await speech.ready;
  assert.equal(opened[2], false);
  assert.equal(ready.onDevice, false);
  assert.equal(ready.supportsOnDevice, false);
});

test("cancel while waiting for native permission settles startup immediately", async () => {
  let closes = 0;
  const speech = new MacSpeech("zh", false, (s) => s, {
    open() {},
    close() {
      closes++;
    },
    read() {
      return 0;
    },
    cancel: assert.fail,
  });
  const rejected = assert.rejects(speech.ready, /Cancelled/);
  speech.cancel();
  await rejected;
  assert.equal(closes, 1);
  assert.equal(speech.closed, true);
});

test("a separate stop segment overrides earlier unsubmitted speech", async (t) => {
  const f = fixture(t);
  f.adapter.cb.turnSettleMs = require("../app/turn-endpoint").silenceMs;
  await f.feed(4, 0.9);
  const first = f.adapter.parts[0].id;
  await f.feed(18, 0);
  await f.feed(4, 0.9);
  const second = f.adapter.parts[1].id;
  f.emit("final", "打开浏览器", first);
  await f.feed(18, 0);
  f.emit("final", "取消。", second);
  assert.deepEqual(
    f.finals.map((x) => x.text),
    ["取消。"],
  );
});

test("a stop word in system audio remains quoted content and cannot discard the surrounding media transcript", async (t) => {
  const f = fixture(t);
  f.adapter.traceSource = "system";
  await f.feed(4, 0.9);
  const first = f.adapter.parts[0].id;
  await f.feed(18, 0);
  await f.feed(4, 0.9);
  const second = f.adapter.parts[1].id;
  f.emit("final", "接下来播放一段台词", first);
  await f.feed(18, 0);
  f.emit("final", "取消。", second);
  assert.deepEqual(
    f.finals.map((x) => x.text),
    ["接下来播放一段台词 取消。"],
  );
});

test("PCM racing an early native final is retried on the next recognition part", async (t) => {
  const f = fixture(t, 1000);
  await f.feed(4, 0.9);
  const first = f.adapter.parts[0].id;
  const accepted = f.speech.audio;
  f.speech.audio = () => false;
  await f.feed(2, 0.9);
  const pending = f.adapter.parts[0].pcm.slice();
  assert.equal(pending.length, 2);
  f.emit("final", "打开浏览器", first);
  assert.equal(f.adapter.closed, undefined);
  assert.equal(f.finals.length, 0);
  f.speech.audio = accepted;
  await f.feed(1, 0.9);
  const sent = f.sent.filter(([type, id]) => type === "audio" && id !== first);
  assert.equal(sent.length, 3);
  assert.equal(sent[0][2], pending[0]);
  assert.equal(sent[1][2], pending[1]);
  assert.deepEqual(f.errors, []);
});

test("Apple errors report the native cause and useful recovery steps in Chinese", () => {
  const tr = (s) => require("../app/i18n").translate("zh-Hans", s);
  for (const [domain, code, expected] of [
    ["kLSRErrorDomain", 102, /本地识别.*在线识别/],
    ["kLSRErrorDomain", 201, /听写.*在线识别/],
    ["kAFAssistantErrorDomain", 1700, /语音识别/],
    ["kAFAssistantErrorDomain", 1101, /断开/],
    ["kAFAssistantErrorDomain", 1107, /断开/],
    ["kAFAssistantErrorDomain", 1100, /上一段/],
  ]) {
    const message = recognitionError(
      {
        code: "recognition",
        locale: "zh-CN",
        details: [
          { domain: "wrapper", code: 1 },
          { domain, code },
        ],
      },
      tr,
    );
    assert.match(message, expected);
    assert.ok(message.includes(domain + " " + code));
    assert.ok(message.includes("zh-CN"));
  }
});

test("speech capability lookup maps the language without opening a recognition session", () => {
  const info = macSpeechInfo("zh", {
    info(locale, buffer) {
      assert.equal(locale, "zh-CN");
      return buffer.write(
        JSON.stringify({
          supported: true,
          onDeviceSupported: false,
          languages: ["zh-CN"],
        }),
      );
    },
  });
  assert.equal(info.onDeviceSupported, false);
  assert.deepEqual(info.languages, ["zh-CN"]);
});

test("speech readiness distinguishes local-only and allowed online fallback", () => {
  const native = (value) => ({
    info(_, buffer) {
      return buffer.write(JSON.stringify(value));
    },
  });
  const localUnavailable = native({
    supported: true,
    onDeviceSupported: false,
    available: true,
    locale: "zh-CN",
  });
  assert.match(
    appleSpeechReadiness("zh-CN", false, localUnavailable).error,
    /On-device recognition/,
  );
  const online = appleSpeechReadiness("zh-CN", true, localUnavailable);
  assert.equal(online.error, "");
  assert.equal(online.info.locale, "zh-CN");
  assert.match(
    appleSpeechReadiness(
      "xx",
      false,
      native({
        supported: false,
        onDeviceSupported: false,
        available: false,
        locale: "xx",
      }),
    ).error,
    /does not support/,
  );
  assert.match(
    appleSpeechReadiness(
      "zh-CN",
      true,
      native({
        supported: true,
        onDeviceSupported: false,
        available: false,
        locale: "zh-CN",
      }),
    ).error,
    /unavailable/,
  );
});

test("macOS Dictation settings link prefers the modern Keyboard pane and keeps a legacy fallback", () => {
  assert.match(
    macDictationSettingsUrls[0],
    /^x-apple\.systempreferences:com\.apple\.Keyboard-Settings\.extension/,
  );
  assert.match(
    macDictationSettingsUrls[1],
    /^x-apple\.systempreferences:com\.apple\.preference\.keyboard/,
  );
});

test("continuous background audio rotates the group instead of stopping the microphone", async (t) => {
  const f = fixture(t);
  await f.feed(6002, 0.9);
  assert.deepEqual(f.errors, []);
  assert.equal(f.adapter.closed, undefined);
  assert.equal(f.adapter.active, false);
  assert.equal(f.adapter.parts.length, 0);
  await f.feed(3, 0.9);
  assert.equal(f.begins.at(-1).first, true);
  assert.equal(f.adapter.active, true);
});

test("a finalized transcript is speculated once while the pause window is open", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  const speculations = [];
  f.adapter.cb.speculate = (text, metrics) =>
    speculations.push({ text, metrics });
  f.adapter.cb.settleMs = () => 1200;
  await f.feed(4, 0.9);
  f.emit("partial", "打开浏览器");
  await f.feed(18, 0);
  f.emit("final", "打开浏览器");
  assert.equal(speculations.length, 1);
  assert.equal(speculations[0].text, "打开浏览器");
  assert.equal(speculations[0].metrics.source, "macos");
  await f.feed(22, 0);
  t.mock.timers.tick(1300);
  assert.equal(f.finals.length, 1);
  assert.equal(f.finals[0].text, "打开浏览器");
  assert.equal(speculations.length, 1);
});

test("a stable partial starts speculation early and a changed partial aborts it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  const speculations = [],
    aborts = [];
  f.adapter.cb.speculate = (text, metrics) =>
    speculations.push({ text, metrics });
  f.adapter.cb.abortSpeculate = () => aborts.push(true);
  f.adapter.cb.partialSpeculateMs = () => 250;
  f.adapter.cb.settleMs = () => 1200;
  await f.feed(4, 0.9);
  f.emit("partial", "打开设置");
  t.mock.timers.tick(249);
  assert.equal(speculations.length, 0);
  t.mock.timers.tick(1);
  assert.equal(speculations.length, 1);
  assert.equal(speculations[0].text, "打开设置");
  assert.equal(speculations[0].metrics.partial, true);
  f.emit("partial", "打开设置并点击");
  assert.equal(aborts.length, 1);
  t.mock.timers.tick(250);
  assert.equal(speculations.length, 2);
  assert.equal(speculations[1].text, "打开设置并点击");
  await f.feed(18, 0);
  f.emit("final", "打开设置并点击。");
  assert.equal(speculations.length, 2);
  assert.equal(aborts.length, 1);
});

test("short fragments and control commands are never speculated from partial speech", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  const speculations = [];
  f.adapter.cb.speculate = (text) => speculations.push(text);
  f.adapter.cb.partialSpeculateMs = () => 250;
  await f.feed(4, 0.9);
  f.emit("partial", "停");
  t.mock.timers.tick(250);
  f.emit("partial", "取消");
  t.mock.timers.tick(250);
  f.emit("partial", "打开");
  t.mock.timers.tick(250);
  assert.deepEqual(speculations, []);
  f.emit("partial", "打开设置");
  t.mock.timers.tick(250);
  assert.deepEqual(speculations, ["打开设置"]);
});

test("a spoken control command is never speculated before it is confirmed", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  const speculations = [];
  f.adapter.cb.speculate = (text) => speculations.push(text);
  f.adapter.cb.settleMs = () => 1200;
  await f.feed(4, 0.9);
  f.emit("partial", "取消");
  await f.feed(18, 0);
  f.emit("final", "取消");
  assert.deepEqual(speculations, []);
  await f.feed(22, 0);
  t.mock.timers.tick(1300);
  assert.equal(f.finals[0].text, "取消");
});
test("native endpoint silence defaults to 384ms and can be tuned", async (t) => {
  const f = fixture(t);
  await f.feed(4, 0.9);
  await f.feed(11, 0);
  assert.equal(f.adapter.parts[0].ended, undefined);
  await f.feed(1, 0);
  assert.equal(f.adapter.parts[0].ended, true);
  assert.equal(f.adapter.snapshot().quietMs, 384);
  assert.equal(f.adapter.quietFrames(), 12);
  const g = fixture(t);
  g.adapter.cb.quietFrames = () => 6;
  await g.feed(4, 0.9);
  await g.feed(6, 0);
  assert.equal(g.adapter.parts[0].ended, true);
});
test("the latency budget ends speech after 256 ms with no extra settle wait", async (t) => {
  const { BUDGETS } = require("../app/harness/budget");
  const f = fixture(t, 0);
  f.adapter.cb.quietFrames = () => BUDGETS.endpointFrames;
  f.adapter.cb.settleMs = () => BUDGETS.settleMs;
  await f.feed(4, 0.9);
  await f.feed(BUDGETS.endpointFrames - 1, 0);
  assert.equal(f.adapter.parts[0].ended, undefined);
  await f.feed(1, 0);
  assert.equal(f.adapter.parts[0].ended, true);
  f.emit("final", "打开设置。");
  // settleMs (240) is shorter than the endpoint silence (256), so the final
  // callback fires as soon as the recognizer returns it.
  assert.equal(f.finals.length, 1);
  assert.equal(f.finals[0].metrics.endpointMs, 256);
});
test("a suspended Apple recognizer resumes without reopening the native session", async (t) => {
  let opened = 0,
    closed = 0,
    cancelled = 0;
  const events = [{ type: "ready", onDevice: true }];
  const native = {
    open: () => opened++,
    close: () => closed++,
    cancel: () => cancelled++,
    read(_, out) {
      const event = events.shift();
      return event ? out.write(JSON.stringify(event)) : 0;
    },
  };
  const speech = new MacSpeech("zh-Hans", false, (s) => s, native);
  t.after(() => speech.close());
  speech.drain();
  await speech.ready;
  speech.suspend();
  assert.equal(opened, 1);
  assert.equal(cancelled, 1);
  assert.equal(speech.poll, null);
  await speech.resume();
  const poll = speech.poll;
  speech.resume();
  assert.equal(speech.poll, poll);
  assert.equal(closed, 0);
});

test("a short pause keeps the same group open; continuation submits once without an intervening response", async (t) => {
  const f = fixture(t);
  f.adapter.cb.quietFrames = () => 8;
  f.adapter.cb.turnSettleMs = require("../app/turn-endpoint").silenceMs;
  await f.feed(4, 0.9);
  await f.feed(8, 0);
  f.emit("final", "把链接发给");
  assert.equal(f.finals.length, 0);
  await f.feed(3, 0.9);
  assert.equal(f.begins.at(-1).first, false);
  f.emit("partial", "联系人");
  await f.feed(8, 0);
  f.emit("final", "联系人");
  await f.feed(20, 0);
  f.adapter.flush();
  assert.equal(f.finals.length, 0);
  await f.feed(4, 0);
  f.adapter.flush();
  assert.equal(f.finals.length, 1);
  assert.match(f.finals[0].text, /把链接发给.*联系人/u);
});

test("complete clauses separated by natural pauses remain one unsubmitted native instruction", async (t) => {
  const f = fixture(t);
  f.adapter.cb.quietFrames = () => 8;
  f.adapter.cb.turnSettleMs = require("../app/turn-endpoint").silenceMs;
  const clauses = [
    "在新闻网站找两条光刻机新闻",
    "然后把两篇新闻的完整链接和摘要发到工作软件里面的目标聊天群",
    "发完以后再发一个表情",
  ];
  for (const [index, clause] of clauses.entries()) {
    await f.feed(4, 0.9);
    await f.feed(8, 0);
    f.emit("final", clause);
    await f.feed([10, 20, 24][index], 0);
    f.adapter.flush();
    if (index < 2)
      assert.equal(
        f.finals.length,
        0,
        "a complete clause is not the complete instruction",
      );
  }
  assert.deepEqual(
    f.finals.map((row) => row.text),
    [clauses.join(" ")],
  );
  assert.equal(f.finals[0].metrics.segments, 3);
  assert.deepEqual(
    f.begins.map((row) => row.first),
    [true, false, false],
  );
});

test("a final transcript settles when PCM has stopped instead of waiting forever on a frozen quiet counter", (t) => {
  const f = fixture(t);
  const now = performance.now();
  f.adapter.parts = [{ id: 1, done: true, text: "打开浏览器" }];
  f.adapter.group = {
    start: now - 500,
    end: now - 200,
    final: now - 100,
    settleMs: 150,
    endpointMs: 0,
  };
  f.adapter.quiet = 0;
  f.adapter.flush();
  assert.equal(f.finals.length, 1);
  assert.equal(f.finals[0].text, "打开浏览器");
});

test("failed recognizers are retired rather than returned to the warm cache", () => {
  const released = [];
  const speech = { close() {}, cancel() {} },
    vad = { close() {} };
  const d = new NativeDictation(
    speech,
    vad,
    { error() {} },
    { closeSpeech: (failed) => released.push(failed) },
  );
  d.fail("recognition fell behind");
  assert.deepEqual(released, [true]);
  d.close();
  assert.equal(released.length, 1);
});

test("recognition timestamps distinguish actual events from partial reporting fallback", (t) => {
  const { adapter } = fixture(t);
  const partial = adapter.metricsFor({ start: 1 }, { partial: true });
  assert.equal(partial.speechEndAt, undefined);
  assert.equal(partial.finalAt, undefined);
  assert.equal(partial.firstCaptionAt, undefined);
  assert.equal(partial.partial, true);
  const final = adapter.metricsFor({
    start: 1,
    end: 20,
    firstCaption: 10,
    final: 30,
  });
  assert.equal(final.speechEndAt, 20);
  assert.equal(final.firstCaptionAt, 10);
  assert.equal(final.finalAt, 30);
  assert.equal(final.finalMs, 10);
  assert(final.reportedAt >= 30);
  assert.equal(final.clockSession, require("../app/system-clock").clockSession);
});
