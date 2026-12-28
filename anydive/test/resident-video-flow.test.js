const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { setImmediate: tick } = require("node:timers/promises");
const { HarnessBus } = require("../app/harness/bus");
const { Conversation } = require("../app/pilot/conversation");
const { CameraCapture } = require("../app/pilot/camera-capture");
const { PerceptionContext } = require("../app/harness/perception-context");
const source = fs.readFileSync(require.resolve("../app/main"), "utf8");
const scene = (summary) => ({
  summary,
  sceneFacts: [summary],
  uncertainty: "",
});

// Actual main ingress + shared perception + resident worker + HTTP adapter.
// Only sensors, clock, playback and the endpoint are substitutes. Delays and
// changing revisions exercise races; these are not real VLM accuracy claims.
function rig(t) {
  let now = 1000,
    sequence = 0,
    pixels = 20,
    ingress;
  const harness = new HarnessBus({ clock: () => now });
  const store = new Conversation();
  const reports = [],
    replies = [],
    requests = [];
  const owner = { id: "owner", role: "owner" };
  const native = {
    isEmpty: () => false,
    getSize: () => ({ width: 640, height: 480 }),
    resize() {
      return this;
    },
    toBitmap: () => Buffer.alloc(32 * 24 * 4, pixels),
  };
  const nativeImage = { createFromDataURL: () => native };
  const capture = new CameraCapture({ nativeImage, now: () => now });
  capture.setEnabled(true);
  const inputs = new PerceptionContext({ harness, clock: () => now });
  const c = vm.createContext({
    require: createRequire(require.resolve("../app/main")),
    harness,
    nativeImage,
    perceptionInputs: inputs,
    observationImage: require("../app/observation-image"),
    mac: true,
    callMode: true,
    cameraOn: true,
    callAssist: true,
    callVisualEpoch: 1,
    showingSettings: false,
    busy: false,
    questions: {},
    dictation: null,
    speechTurn: {},
    replySpeaking: false,
    locationHint: null,
    clearLocationHint() {},
    activeGame: () => false,
    scoped: () => false,
    visionEnabled: () => true,
    permissionState: () => ({ screen: "ready" }),
    desktopCaptureKey: () => "display-one",
    visualRoute: () => "route-one",
    config: { observationResolution: "auto" },
    captionRoute: () => ({
      host: "ollama",
      base: "https://example.test/v1",
      model: "fixture",
    }),
    live: {
      pilot: {
        dialogue: store,
        callSpeakers: new Map([["owner", {}]]),
        callScope: () => "call:1:owner",
      },
    },
    conversationFor: () => store,
    apiKey: () => "fixture",
    speakerDirectory: { owner: () => owner, list: () => [owner] },
    diagnose: (event, row) => reports.push({ event, ...row }),
    redact: (x) => x,
    status() {},
    readReply: (text) => {
      replies.push(text);
      return Promise.resolve({ completed: true, spoken: true });
    },
    performance: { now: () => now },
    DOMException,
    cameraCaptureInstance: capture,
    cameraCapture: () => capture,
    checkBarSender() {},
    maybeDetectGesture() {},
    ipcMain: {
      handle: (name, fn) => {
        if (name === "cameraFrame") ingress = fn;
      },
    },
  });
  const load = (from, to) =>
    vm.runInContext(
      source.slice(
        source.indexOf(from),
        source.indexOf(to, source.indexOf(from)),
      ),
      c,
    );
  load("const perception =", 'harness.on("work.source-changed"');
  load("const sceneWatch = new", "async function publishSceneMarker");
  load("function sceneObservationToken(", "const gestureLane =");
  load(
    "const cameraFrameAdmission =",
    'ipcMain.handle("openDictationSettings"',
  );
  const perception = vm.runInContext("perception", c);
  perception.clock = () => now;
  perception.intervalMs = 0;
  const watch = vm.runInContext("sceneWatch", c);
  watch.clock = () => now;
  assert.equal(watch.intervalMs, 1000);
  watch.intervalMs = 0;
  vm.runInContext("cameraFrameAdmission.clock = () => performance.now()", c);
  let response = async (body) =>
    body.messages[1].content[0].text.includes('"objective"')
      ? {
          observation: scene("a blue mug"),
          samples: [0, 1].map(() => ({
            phase: "waiting",
            key: "",
            message: "",
          })),
        }
      : { ...scene("browser article"), facts: [] };
  t.mock.method(global, "fetch", async (_url, options) => {
    const body = JSON.parse(options.body);
    requests.push({ body, signal: options.signal });
    const value = await response(body);
    return Response.json({
      choices: [{ message: { content: JSON.stringify(value) } }],
    });
  });
  t.after(() => {
    watch.stop();
    perception.reset();
    capture.stop();
    store.clear();
  });
  const settle = async () => {
    for (let i = 0; i < 6; i++) await tick();
  };
  return {
    c,
    harness,
    store,
    watch,
    perception,
    reports,
    replies,
    requests,
    settle,
    respond: (fn) => {
      response = fn;
    },
    frame: async (delta = 250, shade = pixels) => {
      now += delta;
      pixels = shade;
      assert.equal(
        ingress(
          {},
          {
            epoch: 1,
            sequence: ++sequence,
            capturedAt: now,
            image: "data:image/jpeg;base64,YQ==",
          },
        ),
        true,
      );
      await settle();
    },
    screen: async () => {
      perception.offer("screen", {
        sequence: ++sequence,
        at: now,
        url: "data:image/jpeg;base64,YQ==",
      });
      await settle();
    },
    input: (text, speaker = owner) => {
      const row = inputs.record({
        admitted: true,
        channel: "text",
        value: text,
        scope: "desktop",
        speaker,
        sources: ["camera", "screen"],
      });
      c.refreshSceneObservation(row);
      return row;
    },
  };
}

test("silent camera understanding and desktop progress concurrently while actions/TTS are busy, with one camera request per sample", async (t) => {
  const f = rig(t);
  f.c.busy = f.c.replySpeaking = true;
  await f.frame();
  await f.frame();
  await f.screen();
  assert.equal(f.perception.read(["camera"])[0].summary, "a blue mug");
  assert.equal(f.perception.read(["screen"])[0].summary, "browser article");
  assert.equal(
    f.requests.length,
    2,
    "one camera request and one desktop request, no duplicate camera VLM",
  );
  assert.equal(f.replies.length, 0);
  assert(f.watch.goal.resident);
  assert(
    f.reports.some((r) => r.event === "perception" && r.source === "camera"),
  );
  assert.equal(f.perception.snapshot().camera.producer, "resident-video");
  assert.equal(
    f.harness.goalCurrent("desktop"),
    null,
    "camera evidence grants no actions",
  );
});

test("attention changes during slow inference retain scene evidence, reject the old reply, then respond on a later frame without voice", async (t) => {
  const f = rig(t),
    delayed = Promise.withResolvers();
  f.input("看我展示的物品");
  f.respond(() => delayed.promise);
  await f.frame();
  await f.frame();
  const signal = f.requests[0].signal;
  f.input("改为比较颜色");
  assert.equal(
    signal.aborted,
    false,
    "changing task cannot abort source-owned scene understanding",
  );
  delayed.resolve({
    observation: scene("a red box"),
    samples: [0, 1].map(() => ({
      phase: "event",
      key: "old-object",
      message: "旧任务回应",
    })),
  });
  await f.settle();
  const row = f.perception.read(["camera"])[0];
  assert.equal(row.summary, "a red box");
  assert.equal(row.contextMatched, false);
  assert.equal(row.referenceOnly, true);
  assert.deepEqual(row.facts, []);
  assert.deepEqual(f.replies, []);
  f.respond(() => ({
    observation: scene("red and blue boxes"),
    samples: [0, 1].map(() => ({
      phase: "event",
      key: "colors:red-blue",
      message: "左边红色，右边蓝色。",
    })),
  }));
  await f.frame();
  assert.deepEqual(f.replies, ["左边红色，右边蓝色。"]);
  await f.frame();
  assert.equal(
    f.replies.length,
    1,
    "holding the same event is not another turn",
  );
});

test("motion invalidates live interaction but does not erase a timestamped historical scene", async (t) => {
  const f = rig(t),
    delayed = Promise.withResolvers();
  let calls = 0;
  f.respond(() => (++calls === 1 ? delayed.promise : new Promise(() => {})));
  await f.frame();
  await f.frame();
  await f.frame(250, 100);
  delayed.resolve({
    observation: scene("a pen before motion"),
    samples: [0, 1].map(() => ({
      phase: "event",
      key: "pen",
      message: "这是一支笔。",
    })),
  });
  await f.settle();
  assert.equal(f.perception.read(["camera"])[0].summary, "a pen before motion");
  assert.deepEqual(f.replies, []);
  assert(f.reports.some((r) => r.reason === "scene-newer-frame"));
});

test("guest conversation fences old replies without changing owner attention or cancelling scene understanding", async (t) => {
  const f = rig(t),
    delayed = Promise.withResolvers();
  f.input("比较物体颜色");
  f.respond(() => delayed.promise);
  await f.frame();
  await f.frame();
  const goal = f.harness.goalCurrent("call:observation:owner");
  const inputSignal = f.requests[0].signal;
  f.input("你好", { id: "guest", role: "guest" });
  const after = f.harness.goalCurrent("call:observation:owner");
  assert.equal(after.id, goal.id);
  assert.equal(after.revision, goal.revision);
  assert.equal(after.latestInstruction, goal.latestInstruction);
  assert.equal(inputSignal.aborted, false);
  delayed.resolve({
    observation: scene("a person and a cup"),
    samples: [0, 1].map(() => ({
      phase: "event",
      key: "old-turn",
      message: "旧回应",
    })),
  });
  await f.settle();
  assert.deepEqual(f.replies, []);
  assert.equal(f.perception.read(["camera"])[0].summary, "a person and a cup");
  assert.equal(f.harness.goalCurrent("desktop"), null);
});

test("stopped attention stays silent while video evidence remains active; later owner input updates attention", async (t) => {
  const f = rig(t);
  f.input("观察杯子");
  await f.frame();
  await f.frame();
  const intent = f.harness.intent("停止这个任务", { scope: "call:1:owner" });
  f.c.controlSceneObservation(
    { action: "stop", mode: "scene", objective: "观察杯子" },
    intent.controller.signal,
    f.c.sceneObservationToken(intent, { role: "owner" }),
  );
  f.respond(() => ({
    observation: scene("a green bottle"),
    samples: [0, 1].map(() => ({
      phase: "event",
      key: "bottle",
      message: "模型不遵守静默要求",
    })),
  }));
  await f.frame();
  assert.equal(f.perception.read(["camera"])[0].summary, "a green bottle");
  assert.deepEqual(f.replies, [], "muting is enforced outside the prompt");
  f.input("现在看看颜色");
  await f.frame();
  assert.equal(f.replies.length, 1);
});

test("a failed spoken response is not written as a delivered observation and cannot shut down the camera", async (t) => {
  const f = rig(t),
    playback = Promise.withResolvers();
  f.c.readReply = (text) => {
    f.replies.push(text);
    f.c.replySpeaking = true;
    return playback.promise;
  };
  f.respond(() => ({
    observation: scene("two objects"),
    samples: [0, 1].map(() => ({
      phase: "event",
      key: "two",
      message: "两个。",
    })),
  }));
  await f.frame();
  await f.frame();
  assert(f.watch.delivery);
  assert(!f.reports.some((r) => r.reason === "scene-published"));
  await f.frame();
  assert.equal(
    f.perception.read(["camera"])[0].frame,
    3,
    "camera continues while speech is unfinished",
  );
  playback.resolve({ completed: false, spoken: true });
  f.c.replySpeaking = false;
  await f.settle();
  assert.equal(f.watch.receipt, "");
  assert(f.watch.goal);
  assert(!f.store.turns.some((row) => String(row.answer).includes("两个。")));
  assert(f.reports.some((r) => r.reason === "scene-delivery-interrupted"));
});

test("camera closure drops noncooperative late HTTP evidence without cancelling desktop perception", async (t) => {
  const f = rig(t),
    delayed = Promise.withResolvers();
  f.respond((body) =>
    JSON.parse(body.messages[1].content[0].text).source === "screen"
      ? { ...scene("browser remains active"), facts: [] }
      : delayed.promise,
  );
  await f.frame();
  await f.frame();
  f.c.cameraOn = false;
  f.harness.invalidateSource("camera");
  delayed.resolve({
    observation: scene("closed camera"),
    samples: [0, 1].map(() => ({ phase: "waiting", key: "", message: "" })),
  });
  await f.settle();
  await f.screen();
  assert.deepEqual(f.perception.read(["camera"]), []);
  assert.equal(
    f.perception.read(["screen"])[0].summary,
    "browser remains active",
  );
  assert.deepEqual(f.replies, []);
});

test("orthogonal input/output/desktop dimensions never disable the video producer", async (t) => {
  for (const assist of [false, true])
    for (const microphonePending of [false, true])
      for (const spoken of [false, true])
        await t.test(
          JSON.stringify({ assist, microphonePending, spoken }),
          async (t) => {
            const f = rig(t);
            f.c.callAssist = assist;
            f.c.dictation = microphonePending ? { pending: true } : null;
            f.c.activeGame = () => true;
            f.c.readReply = (text) => {
              f.replies.push(text);
              return Promise.resolve({ completed: true, spoken });
            };
            f.respond(() => ({
              observation: scene("visible scene"),
              samples: [0, 1].map(() => ({
                phase: "event",
                key: "new-state",
                message: "看到了。",
              })),
            }));
            await f.frame();
            await f.frame();
            assert.equal(
              f.perception.read(["camera"])[0].summary,
              "visible scene",
            );
            assert.equal(f.watch.goal.resident, true);
            assert.equal(f.replies.length, microphonePending ? 0 : 1);
            f.c.dictation = null;
            if (microphonePending) assert.equal(f.watch.flush(), true);
            await f.settle();
            assert.equal(f.replies.length, 1);
            assert.equal(
              f.requests.length,
              1,
              "one camera inference, independent of output/input mode",
            );
            assert.equal(f.harness.goalCurrent("desktop"), null);
          },
        );
});
