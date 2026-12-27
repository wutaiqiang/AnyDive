const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const WindowDrag = require("../app/window-drag");

function fixture({ start } = {}) {
  const source = fs.readFileSync(require.resolve("../app/bar"), "utf8");
  const begin = source.indexOf("async function toggleOrbVoice()");
  const end = source.indexOf("// A visible action button", begin);
  assert(begin >= 0 && end > begin);
  const calls = [];
  const orb = { setPointerCapture() {} };
  const ctx = {
    $: () => orb,
    WindowDrag,
    OrbComposer: require("../app/orb-composer"),
    orbActivation: null,
    prefs: { doubleClickMs: 500 },
    version: 0,
    voiceCaptureGeneration: 0,
    immersive: true,
    orbVoicePending: false,
    voice: false,
    refresh: () => calls.push("refresh"),
    fail: (error) => calls.push(["error", error.message]),
    input: { focus: () => calls.push("focus") },
    setImmersive: (value) => {
      ctx.immersive = value;
      calls.push(["immersive", value]);
    },
    beginVoice: async () => {
      calls.push("start");
      await start?.();
      ctx.voice = true;
    },
    stopVoiceCapture: () => {
      calls.push("stop-capture");
      ctx.voice = false;
    },
    anydive: {
      send: (...args) => calls.push(args),
      invoke: async (...args) => calls.push(args),
    },
  };
  vm.createContext(ctx);
  vm.runInContext(source.slice(begin, end), ctx);
  return {
    ctx,
    orb,
    calls,
    toggle: () => vm.runInContext("toggleOrbVoice()", ctx),
  };
}

test("orb toggles only voice input and stays collapsed, including during a call/task", async () => {
  const f = fixture();
  // These are deliberately not touched by the input toggle.
  Object.assign(f.ctx, { callOn: true, busy: true, narrating: true });
  await f.toggle();
  assert.equal(f.ctx.voice, true);
  assert.equal(f.ctx.immersive, true);
  assert.equal(f.ctx.orbVoicePending, false);
  await f.toggle();
  assert.equal(f.ctx.voice, false);
  assert.equal(f.ctx.immersive, true);
  assert.equal(f.ctx.callOn, true);
  assert.equal(f.ctx.busy, true);
  assert.equal(f.ctx.narrating, true);
  assert.deepEqual(
    f.calls.filter((row) => row !== "refresh"),
    ["start", "stop-capture", ["voiceStop"]],
  );
});

test("rapid clicks share one pending start, rather than opening competing microphones", async () => {
  let ready;
  const start = new Promise((resolve) => (ready = resolve));
  const f = fixture({ start: () => start });
  const first = f.toggle();
  assert.equal(f.ctx.orbVoicePending, true);
  await f.toggle();
  assert.equal(f.calls.filter((row) => row === "start").length, 1);
  ready();
  await first;
  assert.equal(f.ctx.voice, true);
  assert.equal(f.ctx.orbVoicePending, false);
});

test("failed voice start clears the pending state and can be retried", async () => {
  let attempts = 0;
  const f = fixture({
    start: () => {
      if (!attempts++) throw Error("Microphone permission denied");
    },
  });
  await f.toggle();
  assert.equal(f.ctx.voice, false);
  assert.equal(f.ctx.orbVoicePending, false);
  assert(f.calls.some((row) => row[0] === "error"));
  await f.toggle();
  assert.equal(f.ctx.voice, true);
});

test("dragging the orb does not toggle voice; keyboard click still toggles", async () => {
  const f = fixture();
  const down = {
    pointerId: 1,
    button: 0,
    screenX: 20,
    screenY: 20,
    preventDefault() {},
  };
  f.orb.onpointerdown(down);
  f.orb.onpointermove({ ...down, screenX: 35 });
  f.orb.onpointerup({ ...down, type: "pointerup" });
  f.orb.onclick({ detail: 1 });
  assert(!f.calls.includes("start"));
  f.orb.onclick({ detail: 0 });
  await new Promise(setImmediate);
  assert.equal(f.ctx.voice, true);
  assert.equal(f.ctx.immersive, true);
});

test("right-click and Shift+Enter expand without toggling the microphone", () => {
  const f = fixture();
  let prevented = 0;
  const event = { preventDefault: () => prevented++ };
  f.orb.oncontextmenu(event);
  assert.equal(prevented, 1);
  assert.deepEqual(f.calls, [["immersive", false], "focus"]);
  f.ctx.immersive = true;
  f.calls.length = 0;
  f.orb.onkeydown({ ...event, key: "Enter", shiftKey: false });
  assert.equal(f.calls.length, 0);
  f.orb.onkeydown({ ...event, key: "Enter", shiftKey: true });
  assert.equal(prevented, 2);
  assert.deepEqual(f.calls, [["immersive", false], "focus"]);
  assert.equal(f.ctx.voice, false);
});

test("expanded panel does not accept an obsolete orb click", async () => {
  const f = fixture();
  f.ctx.immersive = false;
  await f.toggle();
  assert.deepEqual(f.calls, []);
});

test("double-click expands without transient microphone start or stop", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const voice of [false, true]) {
    const f = fixture();
    f.ctx.voice = voice;
    f.orb.onclick({ detail: 1 });
    t.mock.timers.tick(200);
    f.orb.onclick({ detail: 2 });
    f.orb.ondblclick({ preventDefault() {} });
    t.mock.timers.tick(1000);
    assert.equal(f.ctx.immersive, false);
    assert.equal(f.ctx.voice, voice);
    assert.deepEqual(f.calls, [["immersive", false], "focus"]);
  }
});

test("single-click respects the OS double-click interval and ignores stale input state", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  f.ctx.prefs.doubleClickMs = 800;
  f.orb.onclick({ detail: 1 });
  t.mock.timers.tick(800);
  assert(!f.calls.includes("start"));
  t.mock.timers.tick(40);
  await Promise.resolve();
  assert.equal(f.ctx.voice, true);
  f.orb.onclick({ detail: 1 });
  f.ctx.voiceCaptureGeneration++;
  t.mock.timers.tick(1000);
  assert.equal(
    f.ctx.voice,
    true,
    "a replaced mic session cannot be toggled by an old click",
  );
});

test("starting a drag retires the preceding click timer", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  f.orb.onclick({ detail: 1 });
  f.orb.onpointerdown({
    pointerId: 2,
    button: 0,
    screenX: 20,
    screenY: 20,
    preventDefault() {},
  });
  t.mock.timers.tick(1000);
  assert(!f.calls.includes("start"));
});
