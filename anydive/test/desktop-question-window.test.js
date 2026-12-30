const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { DesktopQuestionWindow } = require("../app/desktop-question-window");
function fakeWindow() {
  const window = new EventEmitter();
  window.webContents = new EventEmitter();
  window.webContents.mainFrame = {};
  window.calls = [];
  let destroyed = false;
  window.isDestroyed = () => destroyed;
  window.getBounds = () => ({ x: 10, y: 10, width: 400, height: 400 });
  window.webContents.send = (...args) => window.calls.push(["send", ...args]);
  for (const key of [
    "showInactive",
    "hide",
    "setBounds",
    "setContentProtection",
  ])
    window[key] = (...args) => window.calls.push([key, ...args]);
  window.focus = () => assert.fail("question creation must not steal focus");
  window.close = () => {
    destroyed = true;
    window.emit("closed");
  };
  window.event = {
    sender: window.webContents,
    senderFrame: window.webContents.mainFrame,
  };
  return window;
}
const prompt = { id: 1, question: "哪一个目标？", options: ["甲", "乙"] };
function fixture(t, options = {}) {
  const windows = [],
    fallback = [];
  const surface = new DesktopQuestionWindow({
    createWindow: () => {
      const w = fakeWindow();
      windows.push(w);
      return w;
    },
    area: () => ({ x: -1200, y: 10, width: 1200, height: 800 }),
    fallback: (p) => fallback.push(p),
    ...options,
  });
  t.after(() => surface.close());
  return { surface, windows, fallback };
}
test("desktop question loads independently, stays within its display and accepts one scoped answer", (t) => {
  const f = fixture(t);
  assert(f.surface.show(prompt));
  const w = f.windows[0];
  assert(
    !f.surface.accept(w.event, prompt.id),
    "unloaded renderer cannot answer",
  );
  w.webContents.emit("did-finish-load");
  assert(w.calls.some(([op]) => op === "showInactive"));
  const bounds = w.calls.find(([op]) => op === "setBounds")[1];
  assert(bounds.x >= -1200 && bounds.x + bounds.width <= 0);
  assert(!f.surface.accept({ sender: w.webContents, senderFrame: {} }, 1));
  assert(!f.surface.accept(w.event, 2));
  assert(f.surface.accept(w.event, 1));
  assert(!f.surface.accept(w.event, 1));
  f.surface.release(1);
  assert(f.surface.accept(w.event, 1));
  f.surface.clear();
  assert(!f.surface.accept(w.event, 1));
});
for (const failure of ["did-fail-load", "render-process-gone", "closed"])
  test(`desktop window failure ${failure} falls back with the same pending question`, (t) => {
    const f = fixture(t);
    f.surface.show(prompt);
    const w = f.windows[0];
    if (failure === "closed") w.close();
    else w.webContents.emit(failure);
    assert.deepEqual(f.fallback, [prompt]);
    assert.equal(f.surface.window, null);
    w.webContents.emit("did-finish-load");
    assert(!w.calls.some(([op]) => op === "showInactive"));
  });
test("expired/aborted question cannot reappear on late load or renderer failure", (t) => {
  const f = fixture(t);
  f.surface.show(prompt);
  const w = f.windows[0];
  f.surface.clear();
  w.webContents.emit("did-finish-load");
  w.webContents.emit("render-process-gone");
  assert.deepEqual(f.fallback, []);
  assert(!w.calls.some(([op]) => op === "showInactive"));
});
test("old question/window identities cannot answer a replacement or bypass IPC ownership", (t) => {
  const f = fixture(t);
  f.surface.show(prompt);
  const old = f.windows[0];
  f.surface.close();
  f.surface.show({ ...prompt, id: 2 });
  const current = f.windows[1];
  old.webContents.emit("did-finish-load");
  old.webContents.emit("render-process-gone");
  current.webContents.emit("did-finish-load");
  assert(!f.surface.accept(old.event, 2));
  assert(!f.surface.accept(current.event, 1));
  assert(f.surface.accept(current.event, 2));
  assert.deepEqual(f.fallback, []);
});

function section(source, start, end) {
  const a = source.indexOf(start),
    b = source.indexOf(end, a);
  assert(a >= 0 && b > a);
  return source.slice(a, b);
}
// Production question coordinator + IPC + native-window controller; only
// Electron windows are simulated. This is not a claim of Mac acceptance.
function mainFixture(t, fails = false) {
  const file = require.resolve("../app/main");
  const source = fs.readFileSync(file, "utf8");
  const windows = [],
    cards = [],
    presentation = [],
    handlers = new Map();
  const bar = fakeWindow();
  const context = vm.createContext({
    require: createRequire(file),
    performance,
    Promise,
    mac: true,
    callMode: false,
    busy: false,
    voice: false,
    live: null,
    bar,
    presentation: {
      showQuestion: () => presentation.push("show"),
      hideQuestion: () => presentation.push("hide"),
    },
    visibility: { restore: () => presentation.push("restore") },
    status() {},
    taskStatus: { conversation() {}, start() {}, finish() {} },
    duck: { restore() {} },
    cancelBargeIn() {},
    ui: (kind, value) => cards.push([kind, value]),
    screen: {
      getDisplayMatching: () => ({
        workArea: { x: 0, y: 0, width: 1440, height: 900 },
      }),
    },
    primary: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }),
    caseCaptureVisible: () => false,
    windowFor: (file) => {
      assert.equal(file, "desktop-question");
      if (fails) throw Error("window failed");
      const w = fakeWindow();
      windows.push(w);
      return w;
    },
    ipcMain: { on: (name, fn) => handlers.set(name, fn) },
    activeGame: () => false,
    dictation: { invalidate() {} },
    diagnose() {},
    readReply() {},
    speechTurn: { stop() {} },
    recordPerceptionInput() {},
    speakerDirectory: { owner: () => ({ role: "owner" }) },
    scoped: () => false,
    release: async () => {},
    captionRoute: assert.fail,
    turnStopCommand: () => false,
    pauseWindowsTask: assert.fail,
    stop: assert.fail,
    submit: assert.fail,
  });
  for (const [start, end] of [
    ["let questionId = 0;", "const voiceTurnGate ="],
    ["async function askUser(", 'ipcMain.on("narrationState",'],
    ['ipcMain.on("command",', "async function submit("],
  ])
    vm.runInContext(section(source, start, end), context);
  const questions = vm.runInContext("questions", context);
  t.after(() => {
    questions.cancel();
    vm.runInContext("desktopQuestion?.close()", context);
  });
  const ask = () =>
    context.askUser(
      { question: prompt.question, options: prompt.options },
      new AbortController().signal,
    );
  return {
    context,
    questions,
    windows,
    cards,
    presentation,
    ask,
    command: (...args) => handlers.get("command")(...args),
    bar,
  };
}
for (const mode of ["button", "text", "voice", "main-panel", "game"])
  test(`desktop question and ${mode} share one pending answer and resume exactly once`, async (t) => {
    const f = mainFixture(t);
    if (mode === "game") f.context.activeGame = () => true;
    const pending = f.ask();
    const w = f.windows[0];
    w.webContents.emit("did-finish-load");
    assert(!f.presentation.includes("show"));
    assert(!f.presentation.includes("restore"));
    assert.equal(f.cards.at(-1)[1], null, "no duplicate main-panel card");
    const shown = w.calls.find(([op]) => op === "send")[2];
    assert.equal(shown.id, 1);
    f.command({ sender: {}, senderFrame: {} }, "甲", 1, "choice");
    f.command({ sender: w.webContents, senderFrame: {} }, "甲", 1, "choice");
    f.command(w.event, "甲", 0, "choice");
    f.command(w.event, "甲", undefined, "choice");
    assert(f.questions.pending, "forged/stale/unbound answers cannot resolve");
    if (mode === "voice")
      await f.context.answerQuestion("乙", { voiceMetrics: { start: 1 } });
    else {
      const event = mode === "main-panel" ? f.bar.event : w.event;
      const accepted = f.command(
        event,
        "乙",
        1,
        mode === "button" ? "choice" : "text",
      );
      if (mode === "button") f.command(event, "甲", 1, "choice");
      await accepted;
    }
    assert.equal(await pending, "乙");
    assert.equal(f.questions.pending, null);
    assert(w.calls.some(([op]) => op === "hide"));
    f.command(w.event, "甲", 1, "choice");
  });
test("failed native question creation preserves main-panel fallback and answer id", async (t) => {
  const f = mainFixture(t, true);
  const pending = f.ask();
  assert(f.presentation.includes("show"));
  const shown = f.cards.at(-1)[1];
  assert.equal(shown.id, 1);
  await f.command(f.bar.event, "甲", shown.id, "choice");
  assert.equal(await pending, "甲");
});
test("timed out popup retires its exact id; an old click cannot answer the next question", async (t) => {
  const f = mainFixture(t);
  const first = f.ask();
  const rejected = assert.rejects(first, { questionExpired: true });
  const w = f.windows[0];
  w.webContents.emit("did-finish-load");
  f.questions.expire();
  await rejected;
  const second = f.ask();
  f.command(w.event, "甲", 1, "choice");
  assert(f.questions.pending);
  await f.command(w.event, "乙", 2, "choice");
  assert.equal(await second, "乙");
});

test("desktop renderer treats markup as text, disables duplicate clicks and clears retired content", () => {
  const elements = new Map();
  const element = () => ({
    children: [],
    disabled: false,
    value: "",
    textContent: "",
    append(x) {
      this.children.push(x);
    },
    replaceChildren() {
      this.children = [];
    },
  });
  const $ = (id) => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  };
  let receive;
  const sends = [];
  const view = vm.createContext({
    document: { getElementById: $, createElement: element },
    anydive: {
      on: (_, fn) => (receive = fn),
      send: (...args) => sends.push(args),
    },
  });
  vm.runInContext(
    fs.readFileSync(require.resolve("../app/desktop-question"), "utf8"),
    view,
  );
  receive({ id: 1, question: "<script>bad()</script>", options: ["甲", "乙"] });
  assert.equal($("question").textContent, "<script>bad()</script>");
  const oldButton = $("choices").children[1];
  oldButton.onclick();
  oldButton.onclick();
  assert.deepEqual(sends, [["command", "乙", 1, "choice"]]);
  receive(null);
  oldButton.onclick();
  assert.equal(sends.length, 1);
  assert.equal($("question").textContent, "");
  receive({ id: 2, question: "新问题", options: ["甲", "乙"] });
  oldButton.onclick();
  assert.equal(sends.length, 1, "detached old buttons retain their old id");
});
