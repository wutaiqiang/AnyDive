const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: tick } = require("node:timers/promises");
const {
  DesktopAttention,
  guidance,
} = require("../app/harness/desktop-attention");
const { DesktopPointer } = require("../app/desktop-pointer");
const { VisualPerception } = require("../app/harness/visual-perception");
const { HarnessBus } = require("../app/harness/bus");
const { observe, parse } = require("../app/perception-model");
const { attentionCrop, detector } = require("../app/observation-image");

const hint = {
  helpful: true,
  evidence: "A pictured toolbar and a separate current toolbar are visible.",
  message: "下面有实际的入口。",
  target: { label: "打开", box: [300, 700, 100, 50] },
};
function setup(t) {
  let now = 1000,
    key = "app:display",
    scope = "task:1",
    enabled = true,
    ready = true;
  const sent = [],
    refreshed = [];
  const frame = {
    url: "before",
    at: 900,
    sequence: 1,
    meta: {
      displayBounds: { x: -1440, y: -100, width: 1440, height: 900 },
    },
  };
  const eye = new DesktopAttention({
    enabled: () => enabled,
    sourceKey: () => key,
    context: () => scope,
    clock: () => now,
    canPublish: () => ready,
    refresh: (signal) => refreshed.push(signal),
    publish: (value, receipt) => sent.push({ value, receipt }),
  });
  t.after(() => eye.reset());
  return {
    eye,
    frame,
    sent,
    refreshed,
    advance: (ms) => (now += ms),
    source: (value) => (key = value),
    scope: (value) => (scope = value),
    enable: (value) => (enabled = value),
    ready: (value) => (ready = value),
    click: (extra = {}) =>
      eye.offer({ at: now, x: -1000, y: 300, count: 1, ...extra }, frame),
    context: () =>
      eye.decorate({ key: "input", source: "screen", inputs: [], goals: [] }),
    result: (context, value = hint, extra = {}) =>
      eye.observed({
        context,
        frame: { ...frame, at: now, sequence: 2, ...extra },
        value: { guidance: value },
      }),
  };
}
test("measured clicks are display-local context, not a new goal or guessed cursor sample", (t) => {
  const f = setup(t);
  assert(f.click());
  assert.equal(f.eye.input(), null, "wait for the interaction to settle");
  f.advance(350);
  const context = f.context();
  assert.deepEqual(context.interaction.point, [306, 444]);
  assert.equal(context.interaction.at, 1000);
  assert.match(context.interaction.policy, /NOT an instruction/);
  assert.notEqual(context.key, "input");
  assert.equal(f.eye.before(context.interaction.id).url, "before");
  assert.equal(
    f.sent.length,
    0,
    "a click by itself is not evidence of a problem",
  );
  assert.equal(
    f.click({ x: 1 }),
    false,
    "other monitor does not borrow coordinates",
  );
});
test("one grounded proposal publishes once, ordinary observations remain quiet", async (t) => {
  const f = setup(t);
  f.click();
  f.advance(350);
  const context = f.context();
  await f.result(context, undefined);
  assert.equal(f.sent.length, 1);
  await f.result(context);
  assert.equal(f.sent.length, 1);
  f.advance(12000);
  f.click();
  f.advance(350);
  await f.result(f.context(), { helpful: false });
  assert.equal(f.sent.length, 1);
});
test("new click, task, display, disabled screen, old frame and busy output retire optional guidance", async (t) => {
  for (const change of [
    "click",
    "task",
    "display",
    "disabled",
    "old",
    "busy",
  ]) {
    const f = setup(t);
    f.click();
    f.advance(350);
    const old = f.context();
    if (change === "click") f.click();
    if (change === "task") f.scope("task:2");
    if (change === "display") f.source("different-display");
    if (change === "disabled") f.enable(false);
    if (change === "busy") f.ready(false);
    await f.result(old, hint, change === "old" ? { at: 900 } : {});
    assert.equal(f.sent.length, 0, change);
  }
});
test("diagnostics and optional refresh/publish failures cannot break the sensor", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = setup(t);
  f.eye.report = () => {
    throw Error("diagnostic disk unavailable");
  };
  f.eye.refresh = async () => {
    throw Error("capture unavailable");
  };
  f.eye.publish = async () => {
    throw Error("presentation unavailable");
  };
  assert.doesNotThrow(() => f.click());
  f.advance(350);
  t.mock.timers.tick(350);
  await tick();
  await assert.doesNotReject(f.result(f.context()));
  assert.equal(f.eye.current.handled, true);
  f.eye.reset();
  f.advance(12000);
  f.click();
  t.mock.timers.tick(7500);
  await tick();
  assert.equal(
    f.eye.current,
    null,
    "unanswered observation releases its frame",
  );
});

test("main wiring accepts the real perception source key and retires changed generations", (t) => {
  const fs = require("node:fs"),
    vm = require("node:vm");
  const source = fs.readFileSync(require.resolve("../app/main"), "utf8");
  let generation = 1;
  const key = () =>
    JSON.stringify([generation, "model", "resolution", "capture"]);
  const perception = new VisualPerception({
    passive: () => true,
    sourceKey: key,
    context: () => ({ key: "dialogue", inputs: [], goals: [] }),
  });
  perception.offer("screen", {
    url: "frame",
    sequence: 1,
    at: performance.now(),
    meta: { displayBounds: { x: 0, y: 0, width: 1440, height: 900 } },
  });
  const ctx = vm.createContext({
    require: (name) => require("../app/" + name.slice(2)),
    perception,
    desktopAssistanceEnabled: () => true,
    desktopAssistanceReady: () => true,
    desktopCaptureKey: () => "capture",
    visualRoute: () => "model",
    harness: { work: { sources: { screen: 1 } }, goalToken: () => null },
    questions: {},
    screenSemanticReader: () => ({ refresh: async () => {} }),
    publishDesktopGuidance() {},
    diagnose() {},
  });
  const begin = source.indexOf("desktopAttention =\n");
  const end = source.indexOf("async function publishDesktopGuidance(", begin);
  vm.runInContext(
    source.slice(begin, end) + "\nglobalThis.pointer = desktopPointer;",
    ctx,
  );
  t.after(() => {
    ctx.desktopAttention.reset();
    perception.reset();
  });
  ctx.pointer.accept({ x: 300, y: 400, at: performance.now(), count: 1 });
  const row = ctx.desktopAttention.current;
  assert(row, "the wrapped perception key is not a raw capture key");
  assert.equal(row.sourceKey, key());
  assert(ctx.desktopAttention.isCurrent(row));
  generation++;
  ctx.pointer.check();
  assert.equal(row.controller.signal.aborted, true);
  assert.equal(ctx.desktopAttention.current, null);
  ctx.pointer.accept({ x: 300, y: 400, at: performance.now(), count: 1 });
  assert.equal(
    ctx.desktopAttention.current,
    null,
    "old-generation frame cannot bind a new click",
  );
});
test("crop preserves original detail, clamps edges and never crops the resized overview", () => {
  const crops = [],
    resizes = [];
  const source = {
    isEmpty: () => false,
    getSize: () => ({ width: 2880, height: 1800 }),
    crop: (region) => {
      crops.push(region);
      return {
        resize: (size) => {
          resizes.push(size);
          return { toJPEG: () => Buffer.from("crop") };
        },
      };
    },
    resize: (size) => ({ toJPEG: () => Buffer.from("overview") }),
  };
  const nativeImage = {
    createFromDataURL: (url) => {
      assert.equal(url, "raw");
      return source;
    },
  };
  const frame = {
    url: "raw",
    sequence: 8,
    at: 1400,
    meta: { displayBounds: { width: 1440, height: 900 } },
  };
  const detail = attentionCrop(nativeImage, frame, {
    point: [990, 990],
    at: 1000,
  });
  assert.deepEqual(crops[0], { x: 1640, y: 880, width: 1240, height: 920 });
  assert.equal(detail.width, 768);
  assert.equal(detail.frame, 8);
  assert.equal(detail.capturedAt, 1400);
  assert(detail.region[0] + detail.region[2] <= 1000.000001);
  assert.equal(
    attentionCrop(nativeImage, frame, { point: [1001, 0], at: 1000 }),
    null,
  );
  assert.equal(
    attentionCrop(nativeImage, frame, { point: [50, 50], at: 1390 }),
    null,
  );
  assert.equal(frame.url, "raw");
});
test("one admitted detector request carries full AFTER, same-frame detail and bounded historical BEFORE", async () => {
  const source = {
    isEmpty: () => false,
    getSize: () => ({ width: 1440, height: 900 }),
    resize: () => source,
    crop: () => source,
    toJPEG: () => Buffer.from("encoded"),
  };
  const frames = [];
  const detect = detector({
    nativeImage: { createFromDataURL: () => source },
    maxEdge: () => 960,
    reference: () => ({ url: "older", sequence: 1, at: 800 }),
    observe: async (...args) => {
      frames.push(args[1]);
      return {};
    },
  });
  await detect(
    {},
    {
      url: "raw",
      at: 1400,
      sequence: 3,
      meta: { displayBounds: { width: 1440, height: 900 } },
    },
    { source: "screen", interaction: { id: 1, point: [500, 500], at: 1000 } },
  );
  assert.equal(frames.length, 1);
  assert.equal(frames[0].detail.frame, 3);
  assert.equal(frames[0].before.sequence, 1);
});
test("real model-request payload keeps view order and treats silence as valid, without desktop tools", async (t) => {
  const sent = [];
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    sent.push(JSON.parse(options.body));
    return Response.json({
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              summary: "Two toolbars",
              sceneFacts: [],
              facts: [],
              uncertainty: "",
              guidance: hint,
            }),
          },
        },
      ],
    });
  });
  const result = await observe(
    { host: "inkling", model: "fixture", base: "https://example.test/v1" },
    {
      url: "after",
      at: 1400,
      sequence: 2,
      before: { url: "before", sequence: 1, at: 800 },
      detail: {
        url: "detail",
        region: [0, 0, 500, 500],
        frame: 2,
        capturedAt: 1400,
      },
    },
    {
      source: "screen",
      interaction: { id: 3, point: [400, 400], at: 1000 },
      inputs: [],
      goals: [],
    },
    new AbortController().signal,
  );
  const content = sent[0].messages[1].content;
  assert.deepEqual(
    content.filter((x) => x.type === "image_url").map((x) => x.image_url.url),
    ["before", "after", "detail"],
  );
  assert.match(
    sent[0].messages[0].content,
    /Successful navigation, normal loading/,
  );
  assert.match(
    sent[0].messages[0].content,
    /No visible change|no pixel change/,
  );
  assert.equal(sent[0].tools, undefined);
  assert.deepEqual(result.guidance.target.box, hint.target.box);
  assert.equal(
    guidance({
      ...hint,
      target: { ...hint.target, box: [900, 900, 200, 100] },
    }),
    null,
  );
  assert.equal(
    parse({
      content: JSON.stringify({
        summary: "loading",
        facts: [],
        uncertainty: "",
        guidance: { helpful: false },
      }),
    }).guidance,
    undefined,
  );
});
test("native reader converts event time, excludes stale samples, stops while screen sharing is off", () => {
  let enabled = true,
    nativeAt = 4950,
    started = 0,
    stopped = 0,
    sequence = 0;
  const events = [];
  const input = new DesktopPointer({
    clock: () => 1000,
    enabled: () => enabled,
    accept: (e) => events.push(e),
    api: {
      start: () => {
        started++;
        return 1;
      },
      stop: () => stopped++,
      time: () => 5000,
      read: (values) => {
        values.set([++sequence, nativeAt, -300, 150, 123, 1]);
        return 1;
      },
    },
  });
  input.tick();
  assert.equal(events[0].at, 950);
  assert.equal(events[0].x, -300);
  nativeAt = 2000;
  input.tick();
  assert.equal(events.length, 1);
  enabled = false;
  input.tick();
  assert.equal(stopped, 1);
  assert.equal(started, 1);
});
test("native read failure stops monitoring even when the diagnostic sink also throws", () => {
  let stopped = 0;
  const input = new DesktopPointer({
    enabled: () => true,
    accept: assert.fail,
    report: () => {
      throw Error("diagnostic failure");
    },
    api: {
      start: () => 1,
      stop: () => stopped++,
      read: () => {
        throw Error("native read failure");
      },
    },
  });
  assert.doesNotThrow(() => input.tick());
  assert.equal(stopped, 1);
  assert.equal(input.running, false);
});
test("perception event callback never forwards a proposal from an old context or camera", async (t) => {
  let key = "first";
  const delivered = [];
  const bus = new HarnessBus();
  const eye = new VisualPerception({
    harness: bus,
    clock: () => 1000,
    context: () => ({ key, inputs: [], goals: [] }),
    sourceKey: () => "source",
    onInteraction: (event) => delivered.push(event),
  });
  t.after(() => eye.reset());
  const frame = {
    url: "frame",
    at: 900,
    sequence: 1,
    sourceKey: "source",
    hash: "hash",
    meta: {},
  };
  const context = { key, inputs: [], goals: [], interaction: { id: 1 } };
  const value = { summary: "page", facts: [], uncertainty: "", guidance: hint };
  key = "second";
  eye.commit(eye.lane("screen"), frame, context, value);
  await tick();
  assert.equal(delivered.length, 0);
  key = "first";
  eye.commit(eye.lane("camera"), frame, context, value);
  await tick();
  assert.equal(delivered.length, 0);
  eye.commit(eye.lane("screen"), frame, context, value);
  await tick();
  assert.equal(delivered.length, 1);
  assert.equal(bus.goalCurrent(), null, "guidance creates no executable task");
});

function deliveryFixture(t, { voice = false, matches = true } = {}) {
  const fs = require("node:fs"),
    vm = require("node:vm");
  const { Questions } = require("../app/questions");
  const { QuestionInput } = require("../app/question-input");
  const source = fs.readFileSync(require.resolve("../app/main"), "utf8");
  const start = source.indexOf("async function publishDesktopGuidance(");
  const end = source.indexOf('harness.on("work.source-changed"', start);
  const marked = [],
    spoken = [],
    captured = [],
    statuses = [],
    finished = [];
  let current = true;
  const controller = new AbortController();
  const questions = new Questions(() => {});
  const ctx = vm.createContext({
    desktopAssistanceReady: () => !ctx.busy && !questions.pending,
    voice,
    questions,
    askUser: (value, signal, metadata) =>
      questions.ask(value, signal, metadata),
    tr: (s) => s,
    busy: false,
    replySpeaking: false,
    speechTurn: {},
    locationHint: null,
    locationMarkerSequence: 0,
    sharedCapture: () => ({ fence() {} }),
    sharedScreenFrame: async (...args) => {
      captured.push(args);
      return { images: ["fresh"] };
    },
    require: (name) => {
      assert.equal(name, "./locate-object");
      return { sameTarget: () => matches };
    },
    nativeImage: {},
    mark: (...args) => {
      marked.push(args);
      return true;
    },
    AbortController,
    harness: { current: { revision: 2 } },
    clearLocationHint() {
      ctx.locationHint = null;
    },
    setTimeout,
    clearTimeout,
    performance,
    diagnose() {},
    status: (text) => statuses.push(text),
    readReply: async (text) => spoken.push(text),
    taskStatus: { finish: (...args) => finished.push(args) },
    live: null,
  });
  vm.runInContext(source.slice(start, end), ctx);
  const run = () =>
    ctx.publishDesktopGuidance(hint, {
      frame: { url: "original", at: performance.now() },
      bounds: { x: 0, y: 0, width: 1440, height: 900 },
      signal: controller.signal,
      current: () => current,
      eventId: 1,
    });
  t.after(() => {
    controller.abort();
    questions.cancel();
    clearTimeout(ctx.locationHint?.timer);
  });
  return {
    run,
    ctx,
    marked,
    spoken,
    captured,
    statuses,
    finished,
    questions,
    input: new QuestionInput(questions),
    replace: () => (current = false),
  };
}
test("real delivery asks two buttons in text mode; enabling voice answers that same pending question", async (t) => {
  const f = deliveryFixture(t);
  const pending = f.run();
  assert.equal(f.questions.pending.kind, "guidance");
  assert.equal(f.questions.pending.options.length, 2);
  assert.equal(f.marked.length, 0);
  assert.equal(f.spoken.length, 0);
  const old = f.questions.pending;
  f.ctx.voice = true;
  assert.equal(f.questions.pending, old);
  await f.input.route("好的", {
    classify: assert.fail,
    instruction: assert.fail,
  });
  await pending;
  assert.equal(f.marked.length, 1);
  assert.equal(f.spoken.length, 1);
  assert.equal(f.captured.length, 1);
  assert.equal(f.questions.pending, null);
});
test("declining, timeout, a moved page or a newer instruction cannot produce an old marker", async (t) => {
  for (const mode of ["decline", "timeout", "moved", "replaced"]) {
    const f = deliveryFixture(t, { matches: mode !== "moved" });
    const pending = f.run();
    if (mode === "timeout") {
      const rejected = assert.rejects(pending, { name: "AbortError" });
      f.questions.expire();
      await rejected;
    } else {
      if (mode === "replaced") f.replace();
      await f.input.route(
        mode === "decline" ? "Not now" : "Circle the control",
        { explicit: true },
      );
      await pending;
    }
    assert.equal(f.marked.length, 0, mode);
    assert.equal(f.spoken.length, 0, mode);
    assert.equal(f.finished.length, 1, mode + " must not leave a busy status");
  }
});
test("optional presentation never resets a newly active foreground task", async (t) => {
  const f = deliveryFixture(t);
  const pending = f.run();
  f.ctx.busy = true;
  await f.input.route("Not now", { explicit: true });
  await pending;
  assert.equal(f.finished.length, 0);
});

test("actual voice startup preserves a pending question; actual reply routing answers it without focus or a new task", async (t) => {
  const fs = require("node:fs"),
    vm = require("node:vm");
  const source = fs.readFileSync(require.resolve("../app/main"), "utf8");
  const f = deliveryFixture(t);
  const pending = f.run();
  void pending.catch(() => {});
  const old = f.questions.pending;
  let callbacks,
    listens = 0,
    starts = 0,
    releases = 0;
  const client = { pilot: { listen: () => listens++ } };
  const baseRequire = f.ctx.require;
  Object.assign(f.ctx, {
    mac: true,
    windows: false,
    epoch: 1,
    voiceInputGeneration: 0,
    config: { appleSpeech: true },
    activeGame: () => false,
    inkController: () => ({ prepare() {} }),
    configuredSpeech: () => ({ realtimeSpeech: true }),
    speechSource: () => "deepseekVoice",
    provider: () => "deepseek",
    pilotProfile: () => false,
    requestMicrophone: async () => {},
    permissionState: () => ({ screen: "ready" }),
    systemPreferences: {},
    openMicrophone() {},
    acquire: async () => {
      f.ctx.live = client;
      return client;
    },
    acquireVad: async () => ({ close: async () => {} }),
    acquireRecognizer: async () => ({
      speech: { ready: Promise.resolve({ onDevice: true }) },
    }),
    scoped: () => false,
    release: async () => {
      releases++;
    },
    callMode: false,
    captionSpeechRetries: 0,
    ensureSystemAudio() {},
    ensureSystemSpeech() {},
    voiceTurnGate: { reset() {} },
    ui() {},
    tray: { setToolTip() {} },
    listeningTip: () => "Listening",
    watchEscape() {},
    presentation: { pinned: false },
    captions: null,
    showingSettings: false,
    visibility: { park: assert.fail },
    ownerGate: () => ({ reset() {} }),
    dictation: null,
    questionInput: f.input,
    recordPerceptionInput() {},
    speakerDirectory: { owner: () => ({ id: "owner", role: "owner" }) },
    turnStopCommand: () => false,
    require: (name) => {
      if (name === "./dictation") return { Dictation: class {} };
      if (name === "./native-dictation")
        return {
          NativeDictation: class {
            constructor(_speech, _vad, c) {
              callbacks = c;
            }
          },
        };
      return baseRequire(name);
    },
  });
  f.ctx.speechTurn.stop = () => {};
  f.ctx.taskStatus.start = () => starts++;
  const begin = source.indexOf("async function startVoiceSession(");
  const end = source.indexOf('ipcMain.on("warm"', begin);
  vm.runInContext(source.slice(begin, end), f.ctx);
  const answerStart = source.indexOf("async function answerQuestion(");
  const answerEnd = source.indexOf('ipcMain.on("narrationState"', answerStart);
  vm.runInContext(source.slice(answerStart, answerEnd), f.ctx);
  await f.ctx.startVoiceSession(null);
  assert.equal(f.ctx.voice, true);
  assert.equal(f.questions.pending, old);
  assert.equal(typeof callbacks.final, "function");
  assert.equal(listens, 1);
  const beforeReply = releases;
  await f.ctx.answerQuestion("好的", {
    voiceMetrics: { totalMs: 12 },
    speaker: { id: "owner", role: "owner" },
  });
  await pending;
  assert.equal(f.questions.pending, null);
  assert.equal(f.marked.length, 1);
  assert.equal(f.spoken.length, 1);
  assert.equal(
    releases,
    beforeReply,
    "optional answer does not activate an app",
  );
  assert.equal(starts, 0, "optional answer does not become Working");
});
test("voice-mode assistance marks and speaks without asking the owner to repeat the intention", async (t) => {
  const f = deliveryFixture(t, { voice: true });
  await f.run();
  assert.equal(f.questions.pending, undefined);
  assert.equal(f.marked.length, 1);
  assert.equal(f.spoken[0], hint.message);
});
