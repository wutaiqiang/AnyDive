const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const { setImmediate: tick } = require("node:timers/promises");
const { HarnessBus } = require("../app/harness/bus");
const { Conversation } = require("../app/pilot/conversation");
const source = fs.readFileSync(require.resolve("../app/main"), "utf8");
const start = source.indexOf("let locationHint = null;");
const end = source.indexOf('ipcMain.on("inkRendered"', start);
assert(start >= 0 && end > start);

function fixture(detect = async () => ({ box: [200, 100, 300, 250] })) {
  const harness = new HarnessBus(),
    packets = [],
    pip = [],
    timers = new Set(),
    requests = [];
  const scope = "call:1:owner";
  const admitted = harness.intent("把我的头发圈一下", { scope });
  const conversation = new Conversation();
  let frames = 0;
  const ctx = {
    harness,
    AbortController,
    AbortSignal,
    DOMException,
    callVisualEpoch: 1,
    displayRevision: 2,
    callMode: true,
    callAssist: false,
    cameraOn: true,
    ipcMain: { on() {} },
    bar: null,
    ownerControls: () => true,
    apiKey: () => "fixture",
    conversationFor: () => conversation,
    speakerDirectory: { owner: () => ({ id: "owner", role: "owner" }) },
    visualRoute: () => "route-a",
    captionRoute: () => ({ model: "fixture" }),
    tr: (s) => s,
    diagnose() {},
    status: assert.fail,
    mark: () => true,
    ui: (kind, value) => packets.push({ kind, value }),
    cameraPip: {
      owns: () => true,
      hint: (value) => {
        pip.push(value);
        if (value)
          ctx.acceptLocationHintReceipt({}, { ...value, state: "rendered" });
      },
    },
    cameraCapture: () => ({
      fence() {},
      display: { bounds: { x: 0, y: 0, width: 1280, height: 720 } },
      frame: async () => ({
        images: ["data:image/jpeg;base64,YQ=="],
        meta: { frameTime: ++frames },
      }),
    }),
    setTimeout: (fn, ms) => {
      const timer = { fn, ms, unref() {} };
      timers.add(timer);
      return timer;
    },
    clearTimeout: (timer) => timers.delete(timer),
    require: (name) => {
      if (name === "./visual-hint") return require("../app/visual-hint");
      if (name === "./visual-reference")
        return require("../app/visual-reference");
      if (name === "./visual-lanes") return require("../app/visual-lanes");
      if (name === "./asr-phonetics") return require("../app/asr-phonetics");
      if (name === "./locate-object")
        return {
          locateObject: (...args) => {
            requests.push(args);
            return detect(...args);
          },
        };
      if (name === "./diagnostics") return { errorFields: () => ({}) };
      if (name === "./interaction-trace") return { current: () => ({}) };
      throw Error("Unexpected dependency: " + name);
    },
  };
  vm.runInNewContext(source.slice(start, end), ctx);
  return {
    ctx,
    conversation,
    harness,
    scope,
    packets,
    pip,
    timers,
    requests,
    token: ctx.locationHintToken(admitted, { role: "owner" }),
    options: (token) => ({
      token,
      silent: true,
      latestRequest: "把我的头发圈一下",
    }),
    request: { target: "头发", source: "camera", shape: "circle" },
    clear: () => ctx.clearLocationHint(),
  };
}

test("first marker waits for restored reference memory, but cancellation never waits for decryption", async (t) => {
  for (const cancel of [false, true]) {
    const f = fixture();
    t.after(f.clear);
    t.after(() => f.conversation.clear());
    const ready = Promise.withResolvers();
    f.conversation.ready = ready.promise;
    const controller = new AbortController();
    const task = f.ctx.locateHint(f.request, {
      ...f.options(f.token),
      signal: controller.signal,
    });
    await tick();
    assert.equal(f.requests.length, 0);
    if (cancel) {
      let settled = false;
      void task.then(() => {
        settled = true;
      });
      controller.abort();
      await tick();
      assert.equal(settled, true, "cancel must not wait for memory restore");
      assert.equal(await task, undefined);
    }
    f.conversation.finish(
      f.conversation.start(),
      "我的头发是什么颜色",
      "头发是黑色",
      "answered",
      {
        speakerIdentity: { id: "owner", role: "owner" },
        goal: { scope: f.scope, goalId: 1, revision: 1 },
      },
    );
    ready.resolve();
    if (!cancel) {
      assert.equal((await task).shown, true);
      assert.match(JSON.stringify(f.requests[0][3].context), /头发是黑色/);
    } else {
      await tick();
      assert.equal(f.requests.length, 0);
    }
  }
});

test("real Harness binds camera marker to one frame/source and expires after 2.5 seconds", async (t) => {
  const f = fixture();
  t.after(f.clear);
  const result = await f.ctx.locateHint(f.request, f.options(f.token));
  assert.equal(result.shown, true);
  assert.equal(result.source, "camera");
  assert.equal(f.requests[0][3].latestRequest, "把我的头发圈一下");
  const shown = f.packets.filter((p) => p.value);
  assert.equal(shown.length, 1);
  assert.equal(shown[0].value.image, "data:image/jpeg;base64,YQ==");
  assert.equal(shown[0].value.frameTime, 1);
  assert.equal(shown[0].value.ttl, 2500);
  assert.equal(f.pip.at(-1), shown[0].value);
  const timer = [...f.timers][0];
  assert.equal(timer.ms, 2500);
  timer.fn();
  assert.equal(f.packets.at(-1).value, null);
  assert.equal(f.pip.at(-1), null);
});

test("camera dispatch without an authenticated render receipt is not reported as a shown marker", async (t) => {
  const f = fixture();
  t.after(f.clear);
  f.ctx.cameraPip.hint = (value) => f.pip.push(value);
  f.ctx.cameraPip.owns = () => false;
  const task = f.ctx.locateHint(f.request, f.options(f.token));
  await tick();
  const packet = f.packets.find((p) => p.value)?.value;
  assert(packet);
  f.ctx.acceptLocationHintReceipt({}, { ...packet, state: "rendered" });
  const timer = [...f.timers].find((timer) => timer.ms === 650);
  timer.fn();
  const result = await task;
  assert.equal(result.shown, false);
  assert.match(result.message, /could not display/);
  assert.equal(f.packets.at(-1).value, null);
});

test("cancel/source change/model route change drops delayed detector results", async (t) => {
  for (const kind of ["intent", "source", "route", "caller"]) {
    const pending = Promise.withResolvers();
    const f = fixture(() => pending.promise);
    t.after(f.clear);
    const controller = new AbortController();
    const task = f.ctx.locateHint(f.request, {
      ...f.options(f.token),
      signal: controller.signal,
    });
    await tick();
    if (kind === "intent") f.harness.intent("新的话题", { scope: f.scope });
    if (kind === "source") {
      f.ctx.callVisualEpoch++;
      f.harness.invalidateSource("camera", "off");
    }
    if (kind === "route") f.ctx.visualRoute = () => "route-b";
    if (kind === "caller") controller.abort();
    pending.resolve({ box: [200, 100, 300, 250] });
    await task;
    assert.equal(f.packets.filter((p) => p.value).length, 0, kind);
  }
});

test("late old job cannot erase a newer circle or borrow its admission", async (t) => {
  const pending = Promise.withResolvers();
  let calls = 0;
  const f = fixture(() =>
    ++calls === 1 ? pending.promise : { box: [10, 20, 100, 100] },
  );
  t.after(f.clear);
  const old = f.ctx.locateHint(f.request, f.options(f.token));
  await tick();
  const next = f.harness.intent("圈出杯子", { scope: f.scope });
  const token = f.ctx.locationHintToken(next, { role: "owner" });
  assert.equal(
    (await f.ctx.locateHint({ ...f.request, target: "杯子" }, f.options(token)))
      .shown,
    true,
  );
  const packet = f.packets.at(-1);
  pending.resolve({ box: [200, 100, 300, 250] });
  await old;
  assert.equal(f.packets.at(-1), packet);
  await assert.rejects(
    f.ctx.locateHint(f.request, f.options(f.token)),
    /superseded/,
  );
  assert.equal(f.packets.at(-1), packet);
});

test("unknown target/camera off/guest do not create an overlay or claim success", async (t) => {
  const f = fixture(async () => null);
  t.after(f.clear);
  assert.equal(
    (await f.ctx.locateHint(f.request, f.options(f.token))).shown,
    false,
  );
  f.ctx.cameraOn = false;
  assert.equal(
    (await f.ctx.locateHint(f.request, f.options(f.token))).shown,
    false,
  );
  await assert.rejects(
    f.ctx.locateHint(f.request, f.options({ ...f.token, owner: false })),
    /superseded/,
  );
  assert.equal(f.packets.filter((p) => p.value).length, 0);
});

test("mixed sources ask once before sampling and use the chosen source, not the target noun", async (t) => {
  const f = fixture();
  t.after(f.clear);
  f.ctx.callAssist = true;
  const pending = Promise.withResolvers();
  let asked = 0;
  f.ctx.askArtQuestion = (_question, options, signal) => {
    asked++;
    assert.deepEqual(Array.from(options), ["Desktop screen", "Camera image"]);
    assert(!signal.aborted);
    return pending.promise;
  };
  const task = f.ctx.locateHint(
    { target: "按钮", shape: "circle" },
    { ...f.options(f.token), latestRequest: "把这个按钮圈一下" },
  );
  await tick();
  assert.equal(f.requests.length, 0);
  assert.equal(f.packets.filter((p) => p.value).length, 0);
  pending.resolve("Camera image");
  const result = await task;
  assert.equal(asked, 1);
  assert.equal(result.source, "camera");
  assert.equal(f.requests[0][2], "按钮");
  assert.equal(f.requests.length, 1);
});

test("cancelled source clarification cannot consume the next turn or display a circle", async (t) => {
  const f = fixture();
  t.after(f.clear);
  f.ctx.callAssist = true;
  let signal;
  f.ctx.askArtQuestion = (_question, _options, value) => {
    signal = value;
    return new Promise((resolve) =>
      value.addEventListener("abort", () => resolve(null), { once: true }),
    );
  };
  const controller = new AbortController();
  const task = f.ctx.locateHint(
    { target: "笔", shape: "circle" },
    { ...f.options(f.token), signal: controller.signal },
  );
  await tick();
  controller.abort();
  await task;
  assert(signal.aborted);
  assert.equal(f.requests.length, 0);
  assert.equal(f.packets.filter((p) => p.value).length, 0);
});

test("initial tracking loss reacquires one fresh frame under the same intent and receives a new marker id", async (t) => {
  const f = fixture();
  t.after(f.clear);
  const sent = [];
  f.ctx.cameraPip.hint = (value) => {
    if (!value) return;
    sent.push(value);
    f.ctx.acceptLocationHintReceipt(
      {},
      {
        ...value,
        state: sent.length === 1 ? "retired" : "rendered",
        reason: sent.length === 1 ? "tracking-lost" : undefined,
      },
    );
  };
  const pending = f.ctx.locateHint(f.request, f.options(f.token));
  await tick();
  [...f.timers].find((t) => t.ms === 650).fn();
  const result = await pending;
  assert.equal(result.shown, true);
  assert.equal(f.requests.length, 2);
  assert.notEqual(sent[0].markerId, sent[1].markerId);
  assert.equal(sent[1].frameTime, 2);
});
test("persistent tracking loss stops after two reads and cannot report success", async (t) => {
  const f = fixture();
  t.after(f.clear);
  f.ctx.cameraPip.hint = (value) => {
    if (value)
      f.ctx.acceptLocationHintReceipt(
        {},
        { ...value, state: "retired", reason: "low-texture" },
      );
  };
  const pending = f.ctx.locateHint(f.request, f.options(f.token));
  await tick();
  [...f.timers].find((t) => t.ms === 650).fn();
  await tick();
  [...f.timers].find((t) => t.ms === 650).fn();
  assert.equal((await pending).shown, false);
  assert.equal(f.requests.length, 2);
});
test("late receipt from first attempt cannot bless the reacquired marker", async (t) => {
  const f = fixture();
  t.after(f.clear);
  let first;
  f.ctx.cameraPip.hint = (value) => {
    if (!value) return;
    if (!first) {
      first = value;
      f.ctx.acceptLocationHintReceipt(
        {},
        { ...value, state: "retired", reason: "tracking-lost" },
      );
    } else f.ctx.acceptLocationHintReceipt({}, { ...first, state: "rendered" });
  };
  const pending = f.ctx.locateHint(f.request, f.options(f.token));
  await tick();
  [...f.timers].find((t) => t.ms === 650).fn();
  await tick();
  [...f.timers].find((t) => t.ms === 650).fn();
  assert.equal((await pending).shown, false);
});
