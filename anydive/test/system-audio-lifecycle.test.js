const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const main = fs.readFileSync(require.resolve("../app/main"), "utf8");
const { AudioCaptions } = require("../app/audio-captions");

function fixture(options = {}) {
  const starts = [],
    speech = [],
    events = [],
    timers = [];
  const ctx = {
    mac: true,
    voice: true,
    captions: null,
    callMode: false,
    screenCaptureInstance: null,
    systemAudio: null,
    audioCaptions: null,
    systemAudioProbe: { frames: 0, peak: 0, logged: false },
    systemAudioWatch: null,
    captionSpeechRetryTimer: null,
    captionSpeechRetries: 0,
    captionTargetName: "",
    captionGate: null,
    locale: "zh-CN",
    config: {},
    screen: {
      getAllDisplays: () => [{ id: 123 }],
      getDisplayNearestPoint: () => ({ id: 123 }),
      getCursorScreenPoint: () => ({ x: 1, y: 1 }),
    },
    permissionState: () => ({ screen: "ready" }),
    tr: (s) => s,
    languageName: () => "Chinese",
    captionLanguage: () => "zh",
    diagnose: (event, data) => events.push({ event, ...data }),
    bleed: { addSystem() {}, clear() {} },
    captionEmit() {},
    captionError() {},
    captionRoute: () => null,
    SystemAudio: class {
      constructor(callbacks) {
        this.callbacks = callbacks;
      }
      start(id) {
        starts.push(id);
        this.running = true;
        this.displayId = id;
        this.callbacks.onState?.("started");
        return true;
      }
      stop() {
        this.running = false;
      }
      stats() {
        return { restarts: 0 };
      }
    },
    require: (name) => {
      if (name === "./audio-captions") return { AudioCaptions };
      if (name === "./experimental-speech")
        return {
          preferences: require("../app/experimental-speech").preferences,
          LocalASRSpeech: class {
            constructor(settings) {
              return recognizer(settings.asr);
            }
          },
        };
      if (name === "./silero")
        return {
          Silero: {
            create: async () => ({ score: async () => 0, close() {} }),
          },
        };
      if (name === "./mac-speech")
        return {
          MacSpeech: class {
            constructor() {
              return recognizer("macos");
            }
          },
        };
      if (name === "./diagnostics")
        return { errorFields: () => ({ reason: "failed" }) };
      throw Error(name);
    },
    setTimeout(fn, ms) {
      const timer = { fn, ms, unref() {} };
      timers.push(timer);
      return timer;
    },
    clearTimeout(timer) {
      if (timer) timer.cancelled = true;
    },
    ...options,
  };
  function recognizer(kind) {
    const result = {
      kind,
      ready: Promise.resolve(),
      closed: false,
      close() {
        this.closed = true;
      },
      begin() {},
      audio: () => true,
      end() {},
      cancel() {},
    };
    speech.push(result);
    return result;
  }
  vm.createContext(ctx);
  vm.runInContext(
    main.slice(
      main.indexOf("function configuredRecognizer("),
      main.indexOf('const fs = require("node:fs")'),
    ),
    ctx,
  );
  vm.runInContext(
    main.slice(
      main.indexOf("function ensureSystemAudio()"),
      main.indexOf("function bleedState()"),
    ),
    ctx,
  );
  return { ctx, starts, speech, events, timers };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("system ASR starts without a screenshot lane in desktop, call and camera+screen modes", async () => {
  for (const callMode of [false, true])
    for (const assist of [false, true]) {
      const f = fixture({ callMode, callAssist: assist });
      f.ctx.ensureSystemAudio();
      f.ctx.ensureSystemSpeech();
      f.ctx.ensureSystemSpeech();
      await tick();
      assert.deepEqual(f.starts, [123]);
      assert.equal(f.speech.length, 1);
      assert.equal(f.ctx.audioCaptions.active, true);
      f.ctx.stopSystemAudio();
      assert.equal(f.speech[0].closed, true);
    }
});

test("retired local-engine preferences cannot redirect independent system audio away from Apple", async () => {
  for (const asr of ["sherpa", "sensevoice"]) {
    const f = fixture({ config: { localSpeech: { asr } } });
    f.ctx.ensureSystemAudio();
    await tick();
    assert.equal(f.speech.length, 1);
    assert.equal(f.speech[0].kind, "macos");
    f.ctx.stopSystemAudio();
  }
});

test("production system-ASR diagnostics do not promote empty callbacks to streaming", async (t) => {
  const f = fixture();
  t.after(() => f.ctx.stopSystemAudio());
  f.ctx.ensureSystemAudio();
  await tick();
  const d = f.ctx.audioCaptions.dictation;
  d.process(Buffer.alloc(960), 0.9);
  d.process(Buffer.alloc(960), 0.9);
  const id = d.parts[0].id;
  for (let i = 0; i < 59; i++)
    f.speech[0].onEvent({ type: "partial", id, text: "" });
  const waiting = f.events.filter((row) => row.state === "waiting");
  assert.equal(waiting.length, 1);
  assert.equal(waiting[0].reason, "no-transcript");
  assert.equal(waiting[0].captionChars, 0);
  assert.equal(waiting[0].audioFrames, 2);
  assert.equal(waiting[0].sampleRate, 24000);
  assert.equal(f.events.filter((row) => row.state === "streaming").length, 0);
  f.speech[0].onEvent({ type: "partial", id, text: "private media" });
  assert.equal(f.events.at(-1).state, "streaming");
  assert.equal(f.events.at(-1).captionChars, 13);
  assert.equal(f.events.at(-1).emptyCount, 59);
  assert.doesNotMatch(JSON.stringify(f.events), /private media/);
  f.ctx.stopSystemAudio();
});

test("audio read restart tears down old ASR and starts exactly one new recognizer", async () => {
  const f = fixture();
  f.ctx.ensureSystemAudio();
  await tick();
  f.ctx.systemAudio.callbacks.onState("retry");
  assert.equal(f.speech[0].closed, true);
  assert.equal(f.ctx.audioCaptions, null);
  f.ctx.systemAudio.callbacks.onState("started");
  await tick();
  assert.equal(f.speech.length, 2);
  f.ctx.stopSystemAudio();
});

test("voice echo ASR retries without an active translation session, with a finite budget", async () => {
  const f = fixture();
  f.ctx.ensureSystemAudio();
  await tick();
  for (let i = 0; i < 6; i++) {
    f.ctx.audioCaptions.stop();
    f.ctx.audioCaptions = null;
    f.ctx.scheduleSystemSpeechRetry();
    const timer = f.ctx.captionSpeechRetryTimer;
    if (i < 5) {
      assert.ok(timer);
      timer.fn();
      await tick();
    } else assert.equal(timer, null);
  }
  assert.equal(f.speech.length, 6);
  f.ctx.stopSystemAudio();
});

test("lack of capture permission is reported without turning on screen capture or ASR", async () => {
  const f = fixture({ permissionState: () => ({ screen: "allow" }) });
  f.ctx.ensureSystemAudio();
  f.ctx.ensureSystemSpeech();
  await tick();
  assert.equal(f.starts.length, 0);
  assert.equal(f.speech.length, 0);
  assert.equal(f.events[0].reason, "permission");
});

test("stopping during startup does not create a late background recognizer", async () => {
  const f = fixture();
  f.ctx.ensureSystemAudio();
  f.ctx.stopSystemAudio();
  await tick();
  assert.equal(f.ctx.audioCaptions, null);
  assert.equal(f.ctx.systemAudio.running, false);
  assert.equal(f.speech.length, 0);
});

test("the production voice-ready hook enables both audio paths without a call-mode exception", () => {
  const hook = main.slice(
    main.indexOf("  voice = true;\n"),
    main.indexOf("  voice = true;\n") + 200,
  );
  assert.match(hook, /ensureSystemAudio\(\);\s*ensureSystemSpeech\(\);/);
  assert.doesNotMatch(hook, /!callMode/);
});

test("caption-only listening works with the microphone off and has explicit teardown", async () => {
  const f = fixture({ voice: false, captions: {} });
  f.ctx.ensureSystemAudio();
  await tick();
  assert.equal(f.ctx.audioCaptions.active, true);
  assert.equal(f.ctx.voice, false);
  f.ctx.stopSystemAudio();
  assert.equal(f.speech[0].closed, true);
  assert.equal(f.ctx.systemAudio.running, false);
});

test("an unplugged selected screen falls back to an available display without borrowing the visual lane", async () => {
  const f = fixture({ screenCaptureInstance: { display: { id: 999 } } });
  f.ctx.ensureSystemAudio();
  await tick();
  assert.deepEqual(f.starts, [123]);
  assert.equal(f.ctx.screenCaptureInstance.display.id, 999);
  f.ctx.stopSystemAudio();
});

test("explicit FunASR choice reaches independent system audio without adopting microphone authority", async (t) => {
  const f = fixture({ config: { experimentalSpeech: { asr: "funasr" } } });
  t.after(() => f.ctx.stopSystemAudio());
  f.ctx.ensureSystemAudio();
  await tick();
  assert.equal(f.speech[0].kind, "funasr");
  assert.equal(f.ctx.audioCaptions.active, true);
  f.speech[0].onEvent({
    type: "partial",
    id: 999,
    text: "not an owner command",
  });
  assert(!f.events.some((e) => e.event === "voice-admission"));
});

test("explicit Qwen3-ASR choice reaches independent system audio without adopting microphone authority", async (t) => {
  const f = fixture({ config: { experimentalSpeech: { asr: "qwen3-asr" } } });
  t.after(() => f.ctx.stopSystemAudio());
  f.ctx.ensureSystemAudio();
  await tick();
  assert.equal(f.speech[0].kind, "qwen3-asr");
  assert.equal(f.ctx.audioCaptions.active, true);
  f.speech[0].onEvent({
    type: "partial",
    id: 999,
    text: "not an owner command",
  });
  assert(!f.events.some((e) => e.event === "voice-admission"));
});
