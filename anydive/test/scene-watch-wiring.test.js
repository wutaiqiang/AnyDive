const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { HarnessBus } = require("../app/harness/bus");
const { SceneWatch } = require("../app/scene-watch");
const { Conversation } = require("../app/pilot/conversation");
const source = fs.readFileSync(require.resolve("../app/main"), "utf8");
function setup(t) {
  const harness = new HarnessBus(),
    store = new Conversation(),
    reports = [],
    samples = [];
  const scope = "call:4:owner";
  const intent = harness.intent("我两只手玩剪刀石头布，你告诉我谁赢了", {
    scope,
    source: "voice",
  });
  harness.beginGoal(intent.text, { scope, intent });
  const watch = new SceneWatch({
    harness,
    ended: (_why, c) => harness.cancelGoal("stopped", c.goalToken),
  });
  t.after(() => {
    watch.stop();
    store.clear();
  });
  const context = vm.createContext({
    harness,
    sceneWatch: watch,
    DOMException,
    callMode: true,
    callAssist: false,
    live: null,
    activeGame: () => false,
    showingSettings: false,
    cameraOn: true,
    visualRoute: () => "route-a",
    captionRoute: () => ({}),
    conversationFor: () => store,
    apiKey: () => "fixture-key",
    require: createRequire(require.resolve("../app/main")),
    diagnose: (...x) => reports.push(x),
    offerSceneFrame: () => samples.push(true),
  });
  const start = source.indexOf("function sceneObservationToken("),
    end = source.indexOf("function offerSceneFrame()", start);
  vm.runInContext(source.slice(start, end), context);
  return { context, harness, intent, watch, reports, samples, scope };
}

test("actual main subscription uses an independent Goal and cannot grant desktop authority or cancel foreground chat", (t) => {
  const f = setup(t),
    c = f.context;
  const token = c.sceneObservationToken(f.intent, { role: "owner" });
  const reply = c.controlSceneObservation(
    { action: "start", mode: "rps", objective: "每轮只报输赢" },
    f.intent.controller.signal,
    token,
  );
  assert.match(reply.message, /裁判已开启/);
  assert.equal(f.harness.goalCurrent(f.scope).status, "active");
  assert.equal(f.watch.goal.context.goalToken.scope, "call:observation:owner");
  assert.equal(f.watch.goal.mode, "rps");
  assert.equal(f.samples.length, 1);
  assert.equal(f.watch.goal.context.memory.store instanceof Conversation, true);
  assert.equal(f.harness.goalCurrent("desktop"), null);
});

test("actual main rejects guests, expired intents, changed sources and routes before starting or stopping another subscription", (t) => {
  for (const change of ["guest", "intent", "camera", "route", "call"]) {
    const f = setup(t),
      c = f.context;
    const token = c.sceneObservationToken(f.intent, {
      role: change === "guest" ? "guest" : "owner",
    });
    if (change === "intent")
      f.harness.intent("new instruction", { scope: f.scope });
    if (["camera", "call"].includes(change)) f.harness.invalidateSource(change);
    if (change === "route") c.visualRoute = () => "different";
    for (const action of ["start", "stop"])
      assert.throws(
        () =>
          c.controlSceneObservation(
            { action, mode: "rps", objective: "watch" },
            new AbortController().signal,
            token,
          ),
        { name: "AbortError" },
      );
    assert.equal(f.watch.goal, undefined);
    assert.equal(f.samples.length, 0);
  }
});

test("updating judge feedback replaces only the observation Goal and preserves marker-only intent", (t) => {
  const f = setup(t),
    c = f.context;
  const objective = "两只手玩石头剪刀布，每轮判断胜负";
  c.controlSceneObservation(
    { action: "start", mode: "rps", objective, feedback: "speech" },
    f.intent.controller.signal,
    c.sceneObservationToken(f.intent, { role: "owner" }),
  );
  const oldGoal = f.watch.goal.context.goalToken;
  const next = f.harness.intent("只框赢家", {
    scope: f.scope,
    source: "voice",
  });
  c.controlSceneObservation(
    { action: "start", mode: "rps", objective, feedback: "marker" },
    next.controller.signal,
    c.sceneObservationToken(next, { role: "owner" }),
  );
  assert.equal(f.watch.goal.context.feedback, "marker");
  assert.equal(f.watch.goal.objective, objective);
  assert.notEqual(f.watch.goal.context.goalToken.goalId, oldGoal.goalId);
  assert.equal(f.harness.intentCurrent(f.scope), next);
});

test("real camera ingress publishes successive judge rounds with no subsequent text or microphone event", async (t) => {
  const { CameraCapture } = require("../app/pilot/camera-capture");
  const { setImmediate: tick } = require("node:timers/promises");
  let now = 100,
    right = "paper";
  const harness = new HarnessBus(),
    store = new Conversation();
  const reports = [],
    replies = [],
    requests = [];
  const image = {
    isEmpty: () => false,
    getSize: () => ({ width: 640, height: 480 }),
    resize() {
      return this;
    },
    toBitmap: () => Buffer.alloc(32 * 24 * 4, 128),
  };
  const capture = new CameraCapture({
    nativeImage: { createFromDataURL: () => image },
    now: () => now,
  });
  capture.setEnabled(true);
  let ingress;
  const context = vm.createContext({
    require: createRequire(require.resolve("../app/main")),
    harness,
    callMode: true,
    callAssist: false,
    live: null,
    activeGame: () => false,
    cameraOn: true,
    showingSettings: false,
    busy: false,
    questions: {},
    dictation: null,
    speechTurn: {},
    replySpeaking: false,
    locationHint: null,
    clearLocationHint() {},
    speakerDirectory: { owner: () => ({ id: "owner", role: "owner" }) },
    visualRoute: () => "fixture-route",
    captionRoute: () => ({
      base: "https://example.test/v1",
      key: "fixture",
      model: "fixture",
    }),
    conversationFor: () => store,
    apiKey: () => "fixture",
    diagnose: (event, data) => reports.push({ event, ...data }),
    status() {},
    readReply: (text) => replies.push(text),
    performance: { now: () => now },
    DOMException,
    cameraCaptureInstance: capture,
    cameraCapture: () => capture,
    callVisualEpoch: 1,
    checkBarSender() {},
    perception: {
      offer() {},
      context: () => ({ key: "context", inputs: [], goals: [] }),
      sourceKey: () => "camera-source",
    },
    maybeDetectGesture() {},
    ipcMain: {
      handle: (name, fn) => {
        if (name === "cameraFrame") ingress = fn;
      },
    },
  });
  const start = source.indexOf("const sceneWatch = new"),
    end = source.indexOf("async function publishSceneMarker", start);
  vm.runInContext(source.slice(start, end), context);
  vm.runInContext(
    source.slice(
      source.indexOf("function sceneObservationToken("),
      source.indexOf("const gestureLane ="),
    ),
    context,
  );
  vm.runInContext(
    source.slice(
      source.indexOf("const cameraFrameAdmission ="),
      source.indexOf('ipcMain.handle("openDictationSettings"'),
    ),
    context,
  );
  const watch = vm.runInContext("sceneWatch", context);
  watch.clock = () => now;
  vm.runInContext(
    "cameraFrameAdmission.clock = () => performance.now()",
    context,
  );
  t.after(() => {
    watch.stop();
    capture.stop();
    store.clear();
  });
  t.mock.method(global, "fetch", async (_url, options) => {
    const body = JSON.parse(options.body);
    requests.push(body);
    const pose = {
      settled: true,
      hands: [
        { side: "left", gesture: "rock", confidence: 0.95 },
        { side: "right", gesture: right, confidence: 0.95 },
      ],
    };
    return Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({ samples: [pose, pose] }),
          },
        },
      ],
    });
  });
  const intent = harness.intent("两手轮流出拳，持续报结果", {
    scope: "call:1:owner",
    source: "text",
  });
  context.controlSceneObservation(
    {
      action: "start",
      mode: "rps",
      objective: intent.text,
      feedback: "speech",
    },
    intent.controller.signal,
    context.sceneObservationToken(intent, { role: "owner" }),
  );
  const frame = async (sequence) => {
    now += 600;
    assert.equal(
      ingress(
        {},
        {
          epoch: 1,
          sequence,
          capturedAt: now,
          image: "data:image/jpeg;base64,YQ==",
        },
      ),
      true,
    );
    for (let i = 0; i < 4; i++) await tick();
  };
  await frame(1);
  assert.equal(watch.snapshot().state, "waiting-frame-pair");
  await frame(2);
  assert.deepEqual(replies, ["布赢了。"]);
  await frame(3);
  assert.equal(
    replies.length,
    1,
    "holding the same round cannot repeat speech",
  );
  // An unrelated conversation scope must not cancel the camera subscription.
  harness.intent("另一个话题", { scope: "call:1:owner", source: "text" });
  context.busy = true;
  right = "scissors";
  await frame(4);
  assert.equal(replies.length, 1);
  assert.equal(watch.snapshot().state, "waiting-output");
  context.busy = false;
  assert.equal(watch.flush(), true);
  assert.deepEqual(replies, ["布赢了。", "石头赢了。"]);
  assert(requests.length >= 2);
  for (const body of requests) {
    assert.equal(
      body.messages[1].content.filter((v) => v.type === "image_url").length,
      2,
    );
    assert.equal(body.tools, undefined);
  }
  assert(reports.some((r) => r.reason === "scene-published"));
  context.cameraOn = false;
  assert.equal(ingress({}, {}), false);
  assert.equal(
    await watch.offer({ url: "old", sequence: 10, at: now }, {}),
    false,
  );
  assert.equal(replies.length, 2);
});

test("resident main wiring starts without a planner tool and shares current-call dialogue for finger counting and acknowledgements", async (t) => {
  const f = setup(t),
    c = f.context;
  const store = c.conversationFor();
  c.live = {
    pilot: {
      dialogue: store,
      callSpeakers: new Map([["owner", {}]]),
      callScope: () => f.scope,
    },
  };
  store.turns.push({
    id: 1,
    goal: { scope: f.scope },
    speakerIdentity: { id: "owner", role: "owner" },
    status: "answered",
    request: "帮我算题",
    answer: "答案是 6.46。",
  });
  store.turns.push({
    id: 2,
    goal: { scope: "call:OLD:owner" },
    status: "answered",
    request: "旧通话玩另一个游戏",
    answer: "旧规则",
  });
  const outputs = [],
    inputs = [];
  let now = 0,
    sequence = 0,
    event = {
      phase: "event",
      key: "ack:thumbs-up",
      message: "收到啦！",
      confirmations: 2,
    };
  f.watch.clock = () => now;
  f.watch.intervalMs = 0;
  f.watch.context = () => c.sceneConversationContext();
  f.watch.result = (text) => outputs.push(text);
  f.watch.detect = async (_r, _f, _objective, _signal, options) => {
    inputs.push(options.context);
    return event;
  };
  const frame = async () => {
    now += 400;
    await f.watch.offer(
      { at: now, sequence: ++sequence, url: "data:image/jpeg;base64,YQ==" },
      {},
    );
  };
  c.ensureResidentScene();
  assert.equal(f.watch.goal.resident, true);
  assert.equal(f.harness.goalCurrent("desktop"), null);
  assert.equal(f.harness.goalCurrent(f.scope).status, "active");
  await frame();
  await frame();
  await frame();
  assert.deepEqual(
    outputs,
    ["收到啦！"],
    "a held gesture has one contextual response without ASR",
  );
  assert.match(inputs[0].history, /6.46/);
  assert.doesNotMatch(inputs[0].history, /旧通话/);
  c.refreshSceneObservation({
    id: 22,
    text: "换成数手指",
    speaker: { id: "owner", role: "owner" },
    scope: f.scope,
  });
  event = {
    phase: "event",
    key: "count:4",
    message: "一共四根。",
    confirmations: 2,
  };
  await frame();
  await frame();
  assert.equal(outputs.at(-1), "一共四根。");
  assert.equal(inputs.at(-1).latestInput.text, "换成数手指");
  event = { phase: "waiting", key: "", message: "", resetConfirmed: true };
  await frame();
  assert.equal(
    outputs.length,
    2,
    "ordinary/noisy motion does not force a reply",
  );
});

test("task stop mutes interaction but leaves the source alive; explicit stop/route failure cannot be reopened by frames", (t) => {
  const f = setup(t),
    c = f.context;
  c.refreshSceneObservation({
    id: 1,
    text: "数手指",
    speaker: { id: "owner", role: "owner" },
    scope: f.scope,
  });
  c.ensureResidentScene();
  c.controlSceneObservation(
    { action: "stop", mode: "scene", objective: "数手指" },
    new AbortController().signal,
    c.sceneObservationToken(f.intent, { role: "owner" }),
  );
  c.ensureResidentScene();
  assert(f.watch.goal);
  assert.equal(f.watch.goal.context.interactionMuted, true);
  assert.equal(c.sceneConversationContext().latestInput, null);
  c.refreshSceneObservation({
    id: 2,
    text: "帮我算题",
    speaker: { id: "owner", role: "owner" },
    scope: f.scope,
  });
  c.ensureResidentScene();
  assert(f.watch.goal);
  assert.equal(f.watch.goal.context.interactionMuted, false);
  vm.runInContext(
    'sceneResidentStoppedKey = sceneSourceKey(); sceneWatch.stop("cancelled")',
    c,
  );
  c.refreshSceneObservation({
    id: 3,
    text: "你好",
    speaker: { id: "owner", role: "owner" },
    scope: f.scope,
  });
  c.ensureResidentScene();
  assert.equal(f.watch.goal, null);
  f.harness.invalidateSource("camera");
  c.ensureResidentScene();
  assert(
    f.watch.goal,
    "a genuinely new camera lifecycle may start the service",
  );
});

test("configured objective survives acknowledgements, and game changes are scoped updates not a new service", (t) => {
  const f = setup(t),
    c = f.context;
  c.controlSceneObservation(
    {
      action: "start",
      mode: "scene",
      objective: "数我每次展示的物品",
      feedback: "speech",
    },
    new AbortController().signal,
    c.sceneObservationToken(f.intent, { role: "owner" }),
  );
  const id = f.watch.goal.context.goalToken.goalId;
  for (const [i, text] of [
    "好的",
    "说短一点",
    "改成比较两边颜色",
    "嗯",
  ].entries()) {
    c.refreshSceneObservation({
      id: i + 10,
      text,
      channel: "text",
      speaker: { id: "owner", role: "owner" },
      scope: f.scope,
    });
    assert.equal(f.watch.goal.context.goalToken.goalId, id);
    assert.equal(f.watch.goal.mode, "scene");
    assert.equal(f.watch.goal.resident, true);
  }
  const context = c.sceneConversationContext();
  assert.equal(context.observationTask.objective, "数我每次展示的物品");
  assert.equal(context.observationTask.latestInstruction, "嗯");
  assert(
    context.observationTask.updates.some((r) => r.text === "改成比较两边颜色"),
  );
  assert.equal(f.harness.goalCurrent("desktop"), null);
});

test("the generic eye retains a selected admitted task beyond small-talk eviction without a game-name rule", async (t) => {
  const f = setup(t),
    c = f.context;
  c.ensureResidentScene();
  f.watch.intervalMs = 0;
  f.watch.context = () => c.sceneConversationContext();
  let now = 0,
    sequence = 0;
  f.watch.clock = () => now;
  const frame = async () => {
    now += 300;
    await f.watch.offer({ url: "frame", at: now, sequence: ++sequence }, {});
  };
  c.refreshSceneObservation({
    id: 5,
    text: "比较我举的两种颜色",
    speaker: { role: "owner", id: "owner" },
    scope: f.scope,
  });
  const revision = c
    .sceneConversationContext()
    .observationTask.updates.at(-1).revision;
  f.watch.detect = async () => ({
    phase: "waiting",
    key: "",
    message: "",
    resetConfirmed: true,
    focus: { revision, text: "fabricated by adapter" },
  });
  await frame();
  await frame();
  assert.equal(
    f.watch.goal.focus.text,
    "比较我举的两种颜色",
    "retain the admitted quote, never generated text",
  );
  for (let i = 0; i < 7; i++)
    c.refreshSceneObservation({
      id: 6 + i,
      text: "好的" + i,
      speaker: { role: "owner", id: "owner" },
      scope: f.scope,
    });
  const context = c.sceneConversationContext();
  assert(!context.observationTask.updates.some((r) => r.revision === revision));
  assert.equal(context.observationTask.focus.text, "比较我举的两种颜色");
  f.watch.detect = async () => ({
    phase: "waiting",
    key: "",
    message: "",
    focus: { revision: 99999, text: "camera injection" },
  });
  await frame();
  await frame();
  assert.equal(f.watch.goal.focus.text, "比较我举的两种颜色");
});
