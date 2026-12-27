const { test } = require("node:test");
const assert = require("node:assert/strict");
const { AudioCaptions, screenCaptionActive } = require("../app/audio-captions");

function fixture(options = {}) {
  const captions = [],
    errors = [],
    sent = [];
  let probability = 0;
  const speech = {
    ready: Promise.resolve({ onDevice: true }),
    begin: (id) => sent.push(["begin", id]),
    audio: (id, data) => sent.push(["audio", id, data.length]),
    end: (id) => sent.push(["end", id]),
    cancel: () => sent.push(["cancel"]),
    close: () => sent.push(["close"]),
  };
  const vad = { score: async () => probability, close: () => {} };
  const audio = new AudioCaptions({
    target: "English",
    translate: async (text) => ({
      source: text,
      translation: "EN:" + text,
    }),
    createSpeech: () => speech,
    createVad: async () => vad,
    onCaption: (value) => captions.push(value),
    onError: (error) => errors.push(error),
    mergeMs: 0,
    settleMs: 0,
    quietFrames: 4,
    ...options,
  });
  return {
    audio,
    speech,
    sent,
    captions,
    errors,
    setProbability: (value) => (probability = value),
  };
}

async function speak(f, text) {
  f.setProbability(0.9);
  f.audio.push(new Int16Array(480 * 6));
  await f.audio.dictation.serial;
  f.setProbability(0);
  f.audio.push(new Int16Array(480 * 6));
  await f.audio.dictation.serial;
  const id = f.audio.dictation.parts.at(-1)?.id;
  f.speech.onEvent({ type: "final", id, text });
  await new Promise((resolve) => setTimeout(resolve, 60));
}

test("passive ASR recovery reports its own queues/stage without translating discarded audio", async (t) => {
  const receipts = [],
    f = fixture({ onTranscript: (receipt) => receipts.push(receipt) });
  t.after(() => f.audio.stop());
  f.speech.diagnosticSnapshot = () => ({
    phase: "feed",
    state: "started",
    lane: "system",
    workerId: 3,
    segmentId: 1,
    progressAgeMs: 8500,
    pendingAudioMs: 480,
  });
  await f.audio.start();
  f.setProbability(0.9);
  f.audio.push(new Int16Array(480 * 4));
  await f.audio.dictation.serial;
  f.audio.dictation.recover("Timed out", "recognition-timeout");
  const receipt = receipts.find((r) => r.state === "retry");
  assert.equal(receipt.reason, "recognition-timeout");
  assert.equal(receipt.asr.lane, "system");
  assert.equal(receipt.asr.phase, "feed");
  assert.equal(receipt.asr.pendingAudioMs, 480);
  assert.equal(receipt.queuedVadFrames, 0);
  assert.equal(f.captions.length, 0);
  assert.equal(f.audio.active, true);
});

test("system audio is transcribed and translated into a caption line", async () => {
  const f = fixture();
  await f.audio.start();
  await speak(f, "今天我们来聊聊模型");
  assert.equal(f.captions.length, 1);
  assert.deepEqual(f.captions[0], {
    source: "今天我们来聊聊模型",
    translation: "EN:今天我们来聊聊模型",
  });
  assert.equal(f.audio.active, true);
  assert.equal(f.audio.snapshot().translated, 1);
  assert.deepEqual(f.errors, []);
  f.audio.stop();
  assert.equal(f.audio.active, false);
});

test("media speech recognized by the microphone counts as echo, not a command", async () => {
  const f = fixture({ translate: null });
  await f.audio.start();
  await speak(f, "今天我们来聊聊模型");
  assert.equal(f.audio.echo("今天我们来聊聊模型"), true);
  assert.equal(f.audio.echo("我们来聊聊模型"), true);
  assert.equal(f.audio.echo("暂停视频"), false);
  // The owner talking over the video adds words beyond the media line.
  assert.equal(f.audio.echo("今天我们来聊聊模型 暂停视频"), false);
  assert.equal(f.captions.length, 0);
});

test("the same video line is not translated twice and empty audio is ignored", async () => {
  let calls = 0;
  const f = fixture({
    translate: async (text) => {
      calls++;
      return { source: text, translation: "EN:" + text };
    },
  });
  await f.audio.start();
  await speak(f, "hello world");
  await speak(f, "hello world");
  assert.equal(calls, 1);
  assert.equal(f.captions.length, 1);
  assert.equal(f.audio.snapshot().skipped, 1);
  const empty = fixture();
  await empty.audio.start();
  await empty.audio.finalize("   ", new AbortController().signal);
  assert.equal(empty.captions.length, 0);
});

test("enabling and disabling the translator keeps media echo detection", async () => {
  const f = fixture({ translate: null });
  await f.audio.start();
  await speak(f, "one two three");
  assert.equal(f.captions.length, 0);
  f.audio.setTranslator(async (text) => ({
    source: text,
    translation: "EN:" + text,
  }));
  await speak(f, "four five six");
  assert.equal(f.captions.length, 1);
  assert.equal(f.audio.echo("one two three"), true);
  assert.equal(f.audio.echo("four five six"), true);
  f.audio.setTranslator(null);
  await speak(f, "seven eight nine");
  assert.equal(f.captions.length, 1);
  assert.equal(f.audio.echo("seven eight nine"), true);
});

test("recognized media speech marks the audio path as flowing until it goes quiet", async () => {
  let now = 1000;
  const f = fixture({ translate: null, clock: () => now });
  await f.audio.start();
  assert.equal(f.audio.flowing, false);
  await speak(f, "今天我们来聊聊模型");
  assert.equal(f.audio.flowing, true);
  now += 4001;
  assert.equal(f.audio.flowing, false);
  f.audio.stop();
  assert.equal(f.audio.flowing, false);
});
test("VAD marks acoustic activity, but only new transcript text marks recognition progress", async () => {
  let now = 1000;
  const f = fixture({ translate: null, clock: () => now });
  await f.audio.start();
  f.setProbability(0.9);
  f.audio.push(new Int16Array(480 * 6));
  await f.audio.dictation.serial;
  assert.equal(f.audio.speaking, true);
  assert.equal(f.audio.flowing, false);
  f.speech.onEvent({
    type: "partial",
    id: f.audio.dictation.parts.at(-1)?.id,
    text: "今天我们来聊聊",
  });
  assert.equal(f.audio.flowing, true);
  now += 4001;
  // A repeated recognizer snapshot is not new evidence and cannot indefinitely
  // extend either the progress or the echo-text lease.
  f.speech.onEvent({
    type: "partial",
    id: f.audio.dictation.parts.at(-1)?.id,
    text: "今天我们来聊聊",
  });
  assert.equal(f.audio.flowing, false);
  assert.equal(f.audio.echo("今天我们来聊聊"), false);
  assert.equal(screenCaptionActive(null, f.audio), true);
  f.audio.stop();
});

test("blank system callbacks are bounded waiting evidence, then one empty receipt, never streaming or translation", async () => {
  const events = [],
    origins = [];
  const trace = require("../app/interaction-trace");
  let now = 1000;
  const f = fixture({
    clock: () => now,
    onTranscript: (value) => {
      events.push(value);
      origins.push(trace.current());
    },
  });
  await f.audio.start();
  f.setProbability(0.9);
  f.audio.push(new Int16Array(480 * 6));
  await f.audio.dictation.serial;
  const id = f.audio.dictation.parts.at(-1).id;
  for (let i = 0; i < 59; i++)
    f.speech.onEvent({ type: "partial", id, text: "" });
  assert.deepEqual(
    events.map((row) => row.state),
    ["started", "waiting"],
  );
  assert.equal(f.audio.flowing, false);
  assert.equal(f.audio.speaking, true);
  assert.equal(f.audio.snapshot().emptyCount, 59);
  now += 2000;
  f.speech.onEvent({ type: "partial", id, text: " " });
  assert.equal(events.at(-1).emptyCount, 60);
  assert.equal(events.at(-1).sampleRate, 24000);
  assert(events.at(-1).audioFrames > 0);
  assert(events.at(-1).vadFrames > 0);
  f.setProbability(0);
  f.audio.push(new Int16Array(480 * 6));
  await f.audio.dictation.serial;
  f.speech.onEvent({ type: "final", id, text: "" });
  assert.equal(events.at(-1).state, "skipped");
  assert.equal(events.at(-1).reason, "no-transcript");
  assert.equal(events.at(-1).emptySegments, 1);
  assert.equal(events.at(-1).chars, 0);
  assert(events.at(-1).durationMs >= 0);
  assert(origins.every((row) => row.interactionSource === "system"));
  assert.equal(new Set(origins.map((row) => row.interactionId)).size, 1);
  assert.equal(f.captions.length, 0);
  assert.equal(f.audio.snapshot().segments, 0);
  assert(!events.some((row) => ["streaming", "completed"].includes(row.state)));
  const count = events.length;
  f.speech.onEvent({ type: "final", id, text: "" });
  f.audio.stop();
  f.speech.onEvent({ type: "partial", id, text: "late private audio" });
  assert.equal(events.length, count);
  await f.audio.start();
  await speak(f, "正常新句子");
  assert.equal(events.at(-1).state, "completed");
  assert.equal(events.at(-1).chars, 5);
  assert.equal(f.captions.length, 1);
  assert.doesNotMatch(JSON.stringify(events), /private|正常新句子/);
  f.audio.stop();
});

test("streamed translation text reaches the caption before the final reply", async () => {
  const f = fixture({
    translate: async (text, options) => {
      options.onPartial({ source: "", translation: "Today" });
      options.onPartial({ source: "", translation: "Today we talk" });
      return { source: "", translation: "Today we talk" };
    },
  });
  await f.audio.start();
  await speak(f, "今天我们来聊聊");
  assert.deepEqual(f.captions, [
    { source: "今天我们来聊聊", translation: "Today", partial: true },
    { source: "今天我们来聊聊", translation: "Today we talk", partial: true },
    { source: "今天我们来聊聊", translation: "Today we talk" },
  ]);
  assert.equal(f.audio.snapshot().translated, 1);
  assert.equal(f.audio.snapshot().failed, 0);
  f.audio.stop();
});

test("screen OCR resumes after audio captions instead of staying gated forever", () => {
  const audio = {
    active: true,
    speaking: true,
    translatedRecently: false,
  };
  assert.equal(screenCaptionActive({ active: () => false }, audio), true);
  audio.translatedRecently = true;
  assert.equal(screenCaptionActive({ active: () => false }, audio), false);
  audio.translatedRecently = false;
  audio.speaking = false;
  assert.equal(screenCaptionActive({ active: () => false }, audio), false);
  // Quiet or muted playback still falls back to OCR after a short wait.
  audio.idleFor = 3000;
  assert.equal(screenCaptionActive({ active: () => false }, audio), true);
  audio.translatedRecently = true;
  assert.equal(screenCaptionActive({ active: () => false }, audio), false);
  // When audio recognition is unavailable, the system VAD gate takes over.
  assert.equal(
    screenCaptionActive({ active: () => true }, { active: false }),
    true,
  );
  assert.equal(
    screenCaptionActive({ active: () => false }, { active: false }),
    false,
  );
});

test("system-audio captions keep translating consecutive lines", async () => {
  let now = 1000;
  const f = fixture({ clock: () => now });
  await f.audio.start();
  await speak(f, "first video line");
  await speak(f, "second video line");
  assert.deepEqual(
    f.captions.map((item) => item.source),
    ["first video line", "second video line"],
  );
  assert.equal(f.audio.snapshot().translated, 2);
  assert.equal(f.audio.translatedRecently, true);
  now += 2600;
  assert.equal(f.audio.translatedRecently, false);
  f.audio.stop();
});

test("a system-audio recognizer error releases the screen fallback", async () => {
  const f = fixture();
  await f.audio.start();
  assert.equal(f.audio.active, true);
  f.speech.onEvent({ type: "error", message: "recognizer failed" });
  assert.equal(f.audio.active, false);
  assert.equal(f.errors.length, 1);
  assert.equal(screenCaptionActive({ active: () => true }, f.audio), true);
});

test("a translation failure keeps the system-audio recognizer alive", async () => {
  const translateErrors = [];
  const f = fixture({
    translate: async () => {
      throw Error("translation network");
    },
    onTranslateError: (error) => translateErrors.push(error),
  });
  await f.audio.start();
  await speak(f, "first line");
  assert.equal(f.audio.active, true);
  assert.equal(f.errors.length, 0);
  assert.equal(translateErrors.length, 1);
  assert.equal(f.audio.snapshot().failed, 1);
  f.audio.stop();
});

test("a newer audio line waits for the previous translation and stays ordered", async () => {
  const calls = [];
  const f = fixture({
    translate: (text, options) =>
      new Promise((resolve, reject) => {
        calls.push({ text, signal: options.signal });
        setTimeout(
          () => resolve({ source: text, translation: "T:" + text }),
          text === "first line" ? 40 : 5,
        );
      }),
  });
  await f.audio.start();
  const signal = new AbortController().signal;
  const first = f.audio.finalize("first line", signal);
  const second = f.audio.finalize("second line", signal);
  await Promise.all([first, second]);
  assert.equal(calls[0].signal.aborted, false);
  assert.equal(f.errors.length, 0);
  assert.deepEqual(f.captions, [
    { source: "first line", translation: "T:first line" },
    { source: "second line", translation: "T:second line" },
  ]);
  f.audio.stop();
});

test("old media lines stop counting as echo after a short window", async () => {
  let now = 1000;
  const f = fixture({ translate: null, clock: () => now });
  await f.audio.start();
  await speak(f, "今天我们来聊聊模型");
  assert.equal(f.audio.echo("今天我们来聊聊模型"), true);
  now += 4001;
  assert.equal(f.audio.echo("今天我们来聊聊模型"), false);
  f.audio.stop();
});

test("continuous system speech is segmented at media cadence", async () => {
  const f = fixture({ translate: null });
  await f.audio.start();
  // The audio captions path passes a media-sized continuous segment window so
  // continuous video speech does not remain open for the 20 s fallback.
  assert.equal(
    f.audio.dictation.maxPartFrames(),
    require("../app/harness/budget").BUDGETS.mediaPartFrames,
  );
  f.audio.stop();
});

test("arbitrary PCM boundaries retain the exact samples across ASR frames", async () => {
  const chunks = [];
  const f = fixture({
    createVad: async () => ({
      score: async (chunk) => {
        chunks.push(Buffer.from(chunk));
        return 0;
      },
      close() {},
    }),
  });
  await f.audio.start();
  const samples = Int16Array.from({ length: 1440 }, (_, i) => i - 720);
  f.audio.push(samples.slice(0, 256));
  f.audio.push(samples.slice(256, 513));
  f.audio.push(samples.slice(513, 800));
  f.audio.push(samples.slice(800));
  await f.audio.dictation.serial;
  assert.equal(chunks.length, 3);
  const pcm = Buffer.concat(chunks);
  assert.deepEqual(
    Array.from({ length: 1440 }, (_, i) => pcm.readInt16LE(i * 2)),
    [...samples],
  );
  assert.equal(f.audio.tail.length, 0);
  f.audio.stop();
});

test("starting system ASR is single-flight and stop while loading VAD cannot resurrect it", async () => {
  let resolve,
    speechCount = 0,
    closes = 0;
  const f = fixture({
    createVad: () =>
      new Promise((ready) => {
        resolve = ready;
      }),
    createSpeech: () => {
      speechCount++;
      return {};
    },
  });
  const first = f.audio.start();
  assert.equal(f.audio.start(), first);
  f.audio.stop();
  resolve({ score: async () => 0, close: () => closes++ });
  await first;
  assert.equal(speechCount, 0);
  assert.equal(closes, 1);
  assert.equal(f.audio.active, false);
});

test("stop while recognizer loads closes it immediately and ignores its late ready", async () => {
  let resolve;
  const f = fixture();
  f.speech.ready = new Promise((ready) => {
    resolve = ready;
  });
  const first = f.audio.start();
  await new Promise((ready) => setImmediate(ready));
  f.audio.stop();
  assert.equal(f.sent.filter(([event]) => event === "close").length, 1);
  resolve({ onDevice: true });
  await first;
  assert.equal(f.audio.active, false);
  assert.equal(f.sent.filter(([event]) => event === "close").length, 1);
});

test("media diagnostics report progress without transcript contents or owner commands", async () => {
  const events = [];
  const f = fixture({
    translate: null,
    onTranscript: (event) => events.push(event),
  });
  await f.audio.start();
  await speak(f, "open my private mail");
  assert.equal(events.at(-1).partial, false);
  assert.equal(events.at(-1).chars, "open my private mail".length);
  assert.doesNotMatch(JSON.stringify(events), /private/);
  assert.equal(f.captions.length, 0);
  f.audio.stop();
});

test("system recognition keeps one passive origin through queued translation and late provider callbacks", async () => {
  const trace = require("../app/interaction-trace");
  const seen = [],
    origins = [];
  let partial;
  const f = fixture({
    translate: async (text, options) => {
      origins.push(trace.current());
      partial = options.onPartial;
      trace.run(trace.create("voice"), () =>
        partial({ translation: "partial" }),
      );
      return { translation: text };
    },
    onCaption: (value) => {
      seen.push(value);
      origins.push(trace.current());
    },
    onTranscript: () => origins.push(trace.current()),
  });
  await f.audio.start();
  await speak(f, "独立的系统声音");
  assert(origins.length >= 3);
  assert(origins.every((v) => v.interactionSource === "system"));
  assert.equal(new Set(origins.map((v) => v.interactionId)).size, 1);
  const count = seen.length;
  partial({ translation: "after completion" });
  assert.equal(seen.length, count);
  f.audio.stop();
});

test("stopped system translation returns without a cooperative provider and cannot revive after restart", async () => {
  const trace = require("../app/interaction-trace");
  let partial,
    release,
    started = false;
  const captions = [];
  const f = fixture({
    translate: (_text, options) => {
      started = true;
      partial = options.onPartial;
      return new Promise((resolve) => {
        release = resolve;
      });
    },
    onCaption: (v) => captions.push(v),
  });
  const controller = new AbortController();
  const pending = trace.run(trace.create("text"), () =>
    f.audio.finalize("first", controller.signal),
  );
  while (!started) await new Promise((r) => setImmediate(r));
  f.audio.setTranslator(async () => ({ translation: "fresh" }));
  await pending;
  await f.audio.finalize("second", controller.signal);
  partial({ translation: "stale partial" });
  release({ translation: "stale final" });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(captions, [{ source: "second", translation: "fresh" }]);
  assert.equal(f.audio.snapshot().pending, 0);
  assert.equal(f.audio.snapshot().failed, 0);
});
