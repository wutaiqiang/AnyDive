const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const OrbComposer = require("../app/orb-composer");
const InputHistory = require("../app/input-history");
const source = fs.readFileSync(require.resolve("../app/bar"), "utf8");

function element() {
  const events = {};
  return {
    value: "",
    textContent: "",
    hidden: true,
    style: { setProperty() {} },
    classList: { toggle() {} },
    setAttribute() {},
    addEventListener(key, fn) {
      (events[key] ||= []).push(fn);
    },
    emit(key, extra = {}) {
      const event = {
        preventDefault() {
          this.prevented = true;
        },
        ...extra,
      };
      for (const fn of events[key] || []) fn(event);
      this[`on${key}`]?.(event);
      return event;
    },
  };
}
function fixture() {
  const elements = new Map(),
    sends = [];
  const $ = (id) => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  };
  const ctx = vm.createContext({
    $,
    input: $("prompt"),
    OrbComposer,
    InputHistory,
    inputHistory: new InputHistory.History(),
    prefs: { platform: "darwin", provider: "deepseek", replyControl: true },
    callOn: true,
    voice: true,
    activeQuestion: null,
    document: { documentElement: $("root") },
    anydive: { send: (...args) => sends.push(args), invoke: assert.fail },
    tr: (x) => x,
    // Draft events may not enter any renderer/media lifecycle function.
    refresh: assert.fail,
    showCall: assert.fail,
    resizeBar: assert.fail,
    stopVoiceCapture: assert.fail,
    beginVoice: assert.fail,
  });
  for (const [a, b] of [
    ["function refreshEntry()", "function refresh()"],
    ["input.oninput =", '$("dismiss").onclick'],
    ["function caption(", "function reset("],
    ["function submitText(", "async function beginVoice("],
  ])
    vm.runInContext(source.slice(source.indexOf(a), source.indexOf(b)), ctx);
  return { $, ctx, sends };
}
test("expanded call draft and IME selection never rebuild the camera or submit partial text", async () => {
  const { $, sends } = fixture();
  const input = $("prompt");
  input.emit("compositionstart");
  for (const value of ["n", "ni", "你", "你好"]) {
    input.value = value;
    input.emit("input", { data: value });
  }
  assert.equal($("orbPrompt").value, "你好");
  assert(input.emit("keydown", { key: "Enter", isComposing: true }).prevented);
  assert($("command").emit("submit").prevented);
  assert(!sends.some(([kind]) => kind === "command"));
  assert.equal(input.value, "你好");
  input.emit("compositionend");
  input.emit("keydown", { key: "Enter" });
  $("command").emit("submit");
  assert.deepEqual(
    sends.filter(([kind]) => kind === "command"),
    [["command", "你好", null]],
  );
  assert.equal(input.value, "");
  assert.equal($("orbPrompt").value, "");
  // Empty call submission cannot toggle/reset the microphone either.
  $("command").emit("submit");
});
test("floating-camera orb composer keeps the same shared draft and lightweight submission path", () => {
  const { $, sends } = fixture();
  $("orbPrompt").value = "下一轮";
  $("orbPrompt").emit("input");
  assert.equal($("prompt").value, "下一轮");
  $("orbCommand").emit("submit");
  assert.deepEqual(sends, [["command", "下一轮", null]]);
});

test("both composers recall typed and ASR inputs without sending, resizing or restarting media", () => {
  const { $, ctx, sends } = fixture();
  $("prompt").value = "打开新闻";
  $("command").emit("submit");
  vm.runInContext(
    'caption({text:"圈出标题", final:true, source:"microphone"})',
    ctx,
  );
  vm.runInContext('caption({text:"请重说", final:true})', ctx);
  vm.runInContext('caption({text:"半句话", final:false})', ctx);
  $("prompt").value = "草稿";
  $("prompt").emit("input");
  assert($("prompt").emit("keydown", { key: "ArrowUp" }).prevented);
  assert.equal($("prompt").value, "圈出标题");
  assert.equal($("orbPrompt").value, "圈出标题");
  assert($("orbPrompt").emit("keydown", { key: "ArrowUp" }).prevented);
  assert.equal($("prompt").value, "打开新闻");
  $("orbPrompt").emit("keydown", { key: "ArrowDown" });
  $("prompt").emit("keydown", { key: "ArrowDown" });
  assert.equal($("prompt").value, "草稿");
  assert.equal($("orbPrompt").value, "草稿");
  assert.deepEqual(sends, [["command", "打开新闻", null]]);
  $("prompt").emit("keydown", { key: "ArrowUp" });
  $("orbCommand").emit("submit");
  assert.deepEqual(sends.at(-1), ["command", "圈出标题", null]);
});

test("history keys leave IME candidates, modifier navigation and settings alone", () => {
  const { $, ctx, sends } = fixture();
  ctx.inputHistory.record("previous");
  for (const id of ["prompt", "orbPrompt"]) {
    const field = $(id);
    field.value = "draft";
    field.emit("compositionstart");
    assert(!field.emit("keydown", { key: "ArrowUp" }).prevented);
    field.emit("compositionend");
    for (const extra of [
      { isComposing: true },
      { keyCode: 229 },
      { altKey: true },
      { ctrlKey: true },
      { metaKey: true },
      { shiftKey: true },
      { defaultPrevented: true },
    ])
      assert(!field.emit("keydown", { key: "ArrowUp", ...extra }).prevented);
    $("settings").hidden = false;
    assert(!field.emit("keydown", { key: "ArrowUp" }).prevented);
    $("settings").hidden = true;
    assert.equal(field.value, "draft");
  }
  assert.deepEqual(sends, []);
});

test("lightweight draft refresh still updates the Windows Run/Resume control", () => {
  const { $, ctx } = fixture();
  ctx.prefs.platform = "win32";
  let updates = 0;
  ctx.windowsBar = {
    update: () => {
      updates++;
    },
  };
  $("prompt").value = "hello";
  $("prompt").emit("input");
  assert.equal(updates, 1);
});

test("shared task events cannot reveal Windows-only Run/Entire desktop controls on Mac", async () => {
  const windows = fs.readFileSync(
    require.resolve("../app/windows/bar"),
    "utf8",
  );
  for (const platform of ["darwin", "linux", undefined, "win32"]) {
    const { $, ctx } = fixture();
    ctx.prefs.platform = platform;
    ctx.uiLanguage = "en";
    ctx.busy = ctx.waiting = ctx.voice = false;
    ctx.panel = {
      dataset: {},
      classList: { contains: () => platform === "win32" },
    };
    ctx.sessionStorage = { getItem: () => "true" };
    let resized = 0,
      listener;
    ctx.resizeBar = () => resized++;
    ctx.anydive.on = (channel, handler) => {
      assert.equal(channel, "ui");
      listener = handler;
    };
    vm.runInContext(windows, ctx);
    vm.runInContext(
      source.slice(
        source.indexOf('anydive.on("ui",'),
        source.indexOf('window.addEventListener("beforeunload"'),
      ),
      ctx,
    );
    for (const value of [false, true, false])
      await listener("resumable", value);
    await listener("action", "click");
    assert.equal($("targetRow").hidden, platform !== "win32");
    assert.equal($("runTask").hidden, platform !== "win32");
    assert.equal(resized, platform === "win32" ? 3 : 0);
    assert.equal(
      $("progress").textContent,
      platform === "win32" ? "Click" : "",
    );
  }
});
test("submitting a call message keeps focus until an actual desktop input is selected", async () => {
  const main = fs.readFileSync(require.resolve("../app/main"), "utf8");
  const start = main.indexOf(
    "    if (scoped()) {",
    main.indexOf("async function submitTurn("),
  );
  const end = main.indexOf("    if (token !== epoch) return;", start);
  assert(start > 0 && end > start);
  for (const [callMode, step, expected] of [
    [true, null, 0],
    [true, {}, 1],
    [false, null, 1],
  ]) {
    let released = 0;
    const ctx = vm.createContext({
      scoped: () => false,
      token: 2,
      epoch: 2,
      desktopContext: true,
      mac: true,
      windows: false,
      callMode,
      step,
      voiceMetrics: null,
      usingPilot: () => true,
      release: async () => {
        released++;
      },
    });
    await vm.runInContext(`(async () => {${main.slice(start, end)}})()`, ctx);
    assert.equal(released, expected);
  }
});
test("deferred experimental entries are absent, not revived by toolbar or call refresh", () => {
  const html = fs.readFileSync(require.resolve("../app/bar.html"), "utf8");
  const toolbar = fs.readFileSync(
    require.resolve("../app/command-toolbar"),
    "utf8",
  );
  const game = fs.readFileSync(require.resolve("../app/game-ui"), "utf8");
  for (const id of ["gameButton", "captionTranslate"]) {
    assert(!html.includes(`id="${id}"`));
    assert(!toolbar.includes(`"${id}"`));
    assert(!source.includes(`$("${id}")`));
    assert(!game.includes(`$("${id}")`));
  }
  for (const id of ["callVoice", "replyAudio", "orbPrompt", "callPip"])
    assert(html.includes(`id="${id}"`));
});
