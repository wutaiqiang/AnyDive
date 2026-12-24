const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { createRequire } = require("node:module");
const { setImmediate: tick } = require("node:timers/promises");

function desktop(t, { probability = 0.9 } = {}) {
  const handlers = new Map();
  const ipcMain = new EventEmitter();
  ipcMain.handle = (name, handler) => handlers.set(name, handler);
  const calls = [];
  const ui = [];
  const mainPath = require.resolve("../app/main");
  const mainRequire = createRequire(mainPath);
  const stubs = {
    electron: {
      ipcMain,
      app: {
        requestSingleInstanceLock: () => false,
        quit() {},
        on() {},
        isPackaged: false,
        getPath: () => "/tmp",
        getAppPath: () => "/tmp",
      },
      screen: {
        getPrimaryDisplay: () => ({
          id: 1,
          bounds: { x: 0, y: 0, width: 1000, height: 1000 },
          scaleFactor: 1,
        }),
        getAllDisplays: () => [],
        getCursorScreenPoint: () => ({ x: 0, y: 0 }),
      },
      desktopCapturer: { getSources: async () => [] },
      systemPreferences: {
        getMediaAccessStatus: () => "granted",
        askForMediaAccess: async () => true,
        isTrustedAccessibilityClient: () => true,
      },
      globalShortcut: {
        isRegistered: () => false,
        register: () => true,
        unregister: () => {},
      },
      session: {},
      powerMonitor: {},
      shell: { openExternal: async () => {} },
      clipboard: {},
      Menu: {},
      Tray: class {
        setToolTip() {}
        setContextMenu() {}
      },
      nativeImage: {
        createFromDataURL: () => ({ isEmpty: () => true }),
        createFromPath: () => ({ resize: () => ({}) }),
      },
      dialog: {},
      BrowserWindow: class {},
    },
    "./native": {},
    "./linux": { linux: () => ({}) },
    "./controls/platform": {
      platformAccess: () => ({ close() {}, run: async () => [] }),
    },
    "./controls/review": {
      approve: async () => true,
      patchMatches: () => true,
      reviewing: () => false,
      reviewCount: () => 0,
    },
    "./silero": {
      Silero: {
        create: async () => ({ score: async () => probability, close() {} }),
      },
    },
    "./mac-speech": {
      MacSpeech: class {
        constructor() {
          this.ready = Promise.resolve({ onDevice: true });
        }
        begin() {}
        audio() {
          return true;
        }
        end() {}
        cancel() {}
        close() {}
      },
      appleSpeechReadiness: () => ({ info: { locale: "zh-CN" }, error: "" }),
      macSpeechRomanize: () => [],
    },
  };
  const context = vm.createContext({
    require: (id) => (Object.hasOwn(stubs, id) ? stubs[id] : mainRequire(id)),
    process: { platform: "darwin", argv: [], env: {}, on() {} },
    __dirname: path.dirname(mainPath),
    Buffer,
    AbortController,
    AbortSignal,
    performance,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    URL,
    TextEncoder,
    TextDecoder,
  });
  vm.runInContext(
    fs.readFileSync(mainPath, "utf8") +
      `
    globalThis.harness = {
      initialize(window, client, prefs) {
        bar = window; live = client; config = prefs;
        tray = { setToolTip() {}, setContextMenu() {} };
      },
      setBusy(value) { busy = value; },
      setBleed(value) {
        bleed.measure = () => ({ bleed: value, score: value ? 1 : 0, playing: value });
        systemAudio = value ? { running: true, now: () => 0 } : null;
      },
      setSpeaking(value) {
        speechTurn.current = value ? {} : null;
        speechTurn.reply = value ? "好的，这是测试回答。" : "";
      },
      setOwner(value) {
        ownerGateInstance = {
          threshold: 0.34,
          clear() {}, start() {}, setSampleRate() {}, push() {},
          sync: () => value,
          verdict: async () => value,
        };
      },
      replySpeech(push, say) {
        config.speakReplies = true;
        speechTurn.sayStream = () => ({ push, end: async (text) => push(text), cancel() {} });
        speechTurn.say = async (text) => say(text);
      },
      pushReply: (text) => pushReplyStream(text),
      finishReply: (text) => finishReplyStream(text),
      readReply: (text) => readReply(text),
      speaking: () => speechTurn.speaking,
      callbacks: () => dictation?.cb,
      dictation: () => dictation,
      state: () => ({ busy, voice, epoch, live: !!live }),
      close() { dictation?.close(); },
    };
  `,
    context,
  );
  const fake = {
    pilot: {
      pending: false,
      run: null,
      env: {},
      listen() {},
      speaking() {
        calls.push("speaking");
      },
      abortPreview() {},
      clearSpeechFrame() {},
      candidate() {},
    },
    interrupt() {
      calls.push("interrupt");
    },
    ask(text) {
      calls.push(["ask", text]);
      return Promise.resolve();
    },
    fail(message) {
      calls.push(["fail", message]);
    },
    close() {},
  };
  const harness = context.harness;
  harness.initialize(
    {
      isDestroyed: () => false,
      isFocused: () => false,
      webContents: { send: (...args) => ui.push(args) },
    },
    fake,
    {
      provider: "deepseek",
      deepseekRealtime: true,
      appleSpeech: true,
      autoVisionProvider: "DeepSeek",
      pilotVision: { host: "direct", model: "deepseek-flash" },
      dryRun: false,
      earlyVoice: false,
      speakReplies: false,
    },
  );
  return {
    handlers,
    ipcMain,
    calls,
    ui,
    fake,
    harness,
    async voice() {
      const result = await handlers.get("voice")(null, false);
      t.after(() => harness.close());
      return result;
    },
    async audio() {
      ipcMain.emit("audio", null, Buffer.alloc(960));
      await harness.dictation().serial;
    },
  };
}

test("voice onset keeps a running task alive; only a finalized transcript interrupts and submits", async (t) => {
  const f = desktop(t);
  await f.voice();
  const cb = f.harness.callbacks();
  assert.ok(cb, "dictation callbacks exist");
  f.harness.setBusy(true);
  f.fake.pilot.run = {};
  f.calls.length = 0;
  await f.audio();
  await f.audio();
  assert.deepEqual(f.calls, ["speaking"]);
  assert.equal(f.harness.state().busy, true);
  cb.final("暂停视频", {});
  await tick();
  assert.deepEqual(f.calls, ["speaking", "interrupt", ["ask", "暂停视频"]]);
  assert.equal(f.harness.state().busy, true);
  assert.equal(f.harness.state().voice, true);
});

test("an unclear transcript during a task does not end the task", async (t) => {
  const f = desktop(t);
  await f.voice();
  const cb = f.harness.callbacks();
  f.harness.setBusy(true);
  f.fake.pilot.run = {};
  f.calls.length = 0;
  f.ui.length = 0;
  await cb.issue("", {}, { reason: "Empty transcript." });
  assert.deepEqual(f.calls, []);
  assert.equal(f.harness.state().busy, true);
  assert.deepEqual(
    f.ui.filter(([, name]) => name === "status"),
    [],
  );
});

test("an unclear transcript while idle still reports the problem", async (t) => {
  const f = desktop(t);
  await f.voice();
  const cb = f.harness.callbacks();
  f.harness.setBusy(false);
  f.calls.length = 0;
  f.ui.length = 0;
  await cb.issue("", {}, { reason: "Empty transcript." });
  assert.deepEqual(f.calls, []);
  const status = f.ui.filter(([, name]) => name === "status").at(-1);
  assert.match(String(status?.[2]), /Empty transcript/);
});

test("speech onset while idle only reports listening and does not interrupt", async (t) => {
  const f = desktop(t);
  await f.voice();
  const cb = f.harness.callbacks();
  f.harness.setBusy(false);
  f.calls.length = 0;
  f.ui.length = 0;
  cb.begin({ first: true });
  assert.deepEqual(f.calls, ["speaking"]);
  assert.equal(
    f.ui.some(([, name, text]) => name === "status" && /Listening/.test(text)),
    true,
  );
});

test("video sound heard through the speakers is not executed as a command", async (t) => {
  const f = desktop(t);
  await f.voice();
  const cb = f.harness.callbacks();
  f.harness.setBusy(true);
  f.fake.pilot.run = {};
  f.calls.length = 0;
  f.harness.setBleed(true);
  cb.final("暂停视频", {});
  await tick();
  assert.deepEqual(f.calls, []);
  assert.equal(f.harness.state().busy, true);
  f.harness.setBleed(false);
  cb.final("暂停视频", {});
  await tick();
  assert.deepEqual(f.calls, ["interrupt", ["ask", "暂停视频"]]);
});

test("a confirmed owner stops narration after a short VAD confirmation", async (t) => {
  const f = desktop(t);
  await f.voice();
  const cb = f.harness.callbacks();
  f.harness.setOwner({ known: true, owner: true, score: 0.9 });
  f.harness.setBusy(false);
  f.harness.setSpeaking(true);
  assert.equal(f.harness.speaking(), true);
  cb.begin({ first: true });
  await new Promise((resolve) => setTimeout(resolve, 170));
  assert.equal(f.harness.speaking(), false);
  assert.equal(f.harness.state().voice, true);
});

test("narration survives speaker bleed and a cancelled VAD blip", async (t) => {
  const f = desktop(t);
  await f.voice();
  const cb = f.harness.callbacks();
  f.harness.setOwner({ known: true, owner: true, score: 0.9 });
  f.harness.setBusy(false);
  f.harness.setSpeaking(true);
  f.harness.setBleed(true);
  cb.begin({ first: true });
  await new Promise((resolve) => setTimeout(resolve, 170));
  assert.equal(
    f.harness.speaking(),
    true,
    "a video in the room does not barge in",
  );
  f.harness.setBleed(false);
  cb.begin({ first: true });
  cb.level(0.1);
  await new Promise((resolve) => setTimeout(resolve, 170));
  assert.equal(f.harness.speaking(), true, "a dropped VAD cancels barge-in");
});

test("unknown and guest voices cannot truncate narration at VAD, partial or final", async (t) => {
  const f = desktop(t);
  await f.voice();
  const cb = f.harness.callbacks();
  for (const owner of [
    { known: false, owner: true, score: 0, reason: "short" },
    { known: true, owner: false, score: 0.1, reason: "mismatch" },
  ]) {
    f.harness.setOwner(owner);
    f.harness.setSpeaking(true);
    cb.begin({ first: true });
    await new Promise((resolve) => setTimeout(resolve, 170));
    cb.caption("暂停视频");
    await cb.final("暂停视频", {});
    assert.equal(f.harness.speaking(), true);
  }
  assert(!f.calls.some((call) => call === "interrupt"));
});

test("reply synthesis continues while dictation retains an echo group", async (t) => {
  const f = desktop(t);
  await f.voice();
  const chunks = [],
    replies = [];
  f.harness.replySpeech(
    (text) => chunks.push(text),
    (text) => replies.push(text),
  );
  f.harness.dictation().active = true;
  f.harness.dictation().group = {};
  assert.equal(f.harness.pushReply("第一句话。"), true);
  f.harness.pushReply("第一句话。第二句话。");
  f.harness.finishReply("第一句话。第二句话。完整结尾。");
  await tick();
  assert.equal(chunks.at(-1), "第一句话。第二句话。完整结尾。");
  f.harness.readReply("完整回复。");
  await tick();
  assert.deepEqual(replies, ["完整回复。"]);
});
