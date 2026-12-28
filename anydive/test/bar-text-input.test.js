const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const OrbComposer = require("../app/orb-composer");
const source = fs.readFileSync(require.resolve("../app/bar"), "utf8");

function element() {
  const events = {};
  return {
    value: "",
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
