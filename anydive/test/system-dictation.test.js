const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { EventEmitter } = require("node:events");

function desktop(
  mode = "macos",
  nativeResult = true,
  shortcut = "",
  speechReady = Promise.resolve({ onDevice: true }),
) {
  const calls = [];
  const switchTimers = [];
  let inputSource = { available: true, changed: false };
  const events = [],
    transcripts = [],
    speech = [];
  const writes = [];
  const ipcMain = new EventEmitter();
  const handlers = new Map();
  ipcMain.handle = (name, handler) => handlers.set(name, handler);
  const mainRequire = createRequire(require.resolve("../app/main"));
  const providers = mainRequire("./providers");
  const stubs = {
    "./mac-input-method": {
      activateInputMethod: (method) => {
        calls.push("input-method:" + method);
        return inputSource;
      },
    },
    "node:fs": {
      ...fs,
      writeFileSync: (path, data) => writes.push(JSON.parse(data)),
    },
    electron: {
      ipcMain,
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (s) => Buffer.from(s).reverse(),
      },
      app: { requestSingleInstanceLock: () => false, quit() {}, on() {} },
      globalShortcut: {
        unregister: (key) => calls.push("release:" + key),
        isRegistered: () => false,
        register: (key) => calls.push("register:" + key),
      },
      systemPreferences: {
        askForMediaAccess: assert.fail,
        getMediaAccessStatus: () => "granted",
        isTrustedAccessibilityClient: () => true,
      },
    },
    "./native": { press: (value) => calls.push("shortcut:" + value) },
    "./linux": { linux: () => ({}) },
    "./controls/platform": { platformAccess: () => ({ close() {} }) },
    "./controls/review": { reviewing: () => false },
    "./providers": {
      ...providers,
      availableKey: () => "custom",
      readKey: assert.fail,
      visionKeys: () => ({ clear() {} }),
    },
    "./mac-dictation": {
      startMacDictation: () => {
        calls.push("native");
        return nativeResult;
      },
    },
    "./silero": {
      Silero: {
        create: async () => ({
          score: async () => 0.9,
          close: () => calls.push("vad:close"),
        }),
      },
    },
    "./mac-speech": {
      MacSpeech: class {
        constructor() {
          this.ready = speechReady;
          speech.push(this);
        }
        begin(id) {
          calls.push("speech:begin:" + id);
        }
        audio() {
          calls.push("speech:audio");
        }
        cancel() {
          calls.push("speech:cancel");
        }
        close() {
          calls.push("speech:close");
        }
      },
    },
  };
  stubs["./openless-speech"] = {
    OpenlessSpeech: stubs["./mac-speech"].MacSpeech,
    inspectOpenless: async (address) => ({
      address,
      fingerprint: "ab".repeat(32),
    }),
  };
  stubs["./openless-settings"] = {
    ...mainRequire("./openless-settings"),
    openlessCredentials: () => ({}),
  };
  const context = vm.createContext({
    require: (id) => (Object.hasOwn(stubs, id) ? stubs[id] : mainRequire(id)),
    process: { platform: "darwin", argv: [], env: {}, on() {} },
    __dirname: require("node:path").dirname(require.resolve("../app/main")),
    Buffer,
    performance,
    console,
    setTimeout: (fn, ms) => {
      if (ms === 150) switchTimers.push(fn);
      return 1;
    },
    clearTimeout() {},
    clearInterval() {},
  });
  vm.runInContext(
    fs.readFileSync(require.resolve("../app/main"), "utf8") +
      `
    globalThis.harness = {
      initialize(window, client, selected, shortcut) {
        bar = window; live = client; config = {voiceInput: selected, inputMethod: "wechat", voiceShortcuts: {darwin: {wechat: shortcut, macos: shortcut}}};
        busy = true;
      },
      stop, askUser, submit,
      questions, narrator,
      nativeIdle() { busy = false; live = null; },
      callbacks() { return dictation?.cb; },
      setBusy() { busy = true; },
      setConfig(prefs) { Object.assign(config, prefs); },
      setDiagnostics(sink) { diagnostics = sink; },
      setDiagnosticUpload(sink) { diagnosticUpload = sink; },
      drain: () => dictation?.serial,
      state: () => ({busy, voice, epoch}),
    };
  `,
    context,
  );
  let focused = true;
  const contents = {
    mainFrame: {},
    isFocused: () => focused,
    send: (_, name, data) => {
      calls.push("ui:" + name);
      events.push([name, data]);
    },
  };
  const bar = {
    webContents: contents,
    isDestroyed: () => false,
    isFocused: () => focused,
    isVisible: () => true,
    show: () => calls.push("show"),
    focus: () => calls.push("focus"),
    blur: () => {
      calls.push("blur");
      focused = false;
    },
  };
  context.harness.initialize(
    bar,
    {
      interrupt: () => calls.push("interrupt"),
      close: () => calls.push("close"),
      ask: async (input) => transcripts.push(input),
    },
    mode,
    shortcut,
  );
  const sender = { sender: contents, senderFrame: contents.mainFrame };
  return {
    inputSource: (value) => {
      inputSource = value;
    },
    finishSwitch: () => {
      for (const fn of switchTimers.splice(0)) fn();
    },
    calls,
    events,
    transcripts,
    speech,
    writes,
    sender,
    invoke: (name, draft, event = sender) => handlers.get(name)(event, draft),
    testVoice: (event = sender) => handlers.get("testVoice")(event),
    permissionSeen: (event = sender) =>
      handlers.get("permissionReminderSeen")(event),
    harness: context.harness,
    focus: (value) => {
      focused = value;
    },
    request: (action, token, event = sender) =>
      handlers.get("dictation")(event, action, token),
    commit: (token, text, event = sender) =>
      handlers.get("dictation")(event, "commit", token, text),
    providerVoice: (event = sender) => handlers.get("voice")(event, false),
    audio: (bytes, event = sender) => ipcMain.emit("audio", event, bytes),
  };
}

test("system Dictation pauses before focus, releases Escape, and opens no voice backend", async () => {
  const f = desktop();
  const prepared = f.request("prepare");
  assert.equal(prepared.mode, "macos");
  assert.equal(f.harness.state().busy, false);
  assert.equal(f.harness.state().voice, false);
  assert.ok(f.calls.indexOf("interrupt") < f.calls.indexOf("focus"));
  assert.ok(f.calls.includes("release:Escape"));
  assert.equal(f.calls.includes("close"), false);
  assert.equal(f.request("start", prepared.token), true);
  assert.equal(f.calls.at(-1), "native");
  assert.throws(() => f.request("start", prepared.token), /cancelled/);
});

test("production diagnostic export is disabled and other renderer frames cannot write diagnostics", async () => {
  const f = desktop();
  f.harness.nativeIdle();
  await assert.rejects(f.invoke("diagnostics", "export"), /disabled/);
  const records = [];
  f.harness.setDiagnostics({
    record: (event, value) => records.push({ event, value }),
  });
  f.invoke(
    "diagnosticEvent",
    { errorKind: "TypeError" },
    { sender: {}, senderFrame: {} },
  );
  assert.equal(records.length, 0);
  f.invoke("diagnosticEvent", {
    errorKind: "TypeError",
    file: "setup.js",
    line: 3,
    message: "secret",
  });
  assert.equal(records.length, 1);
  assert.equal(JSON.stringify(records).includes("secret"), false);
});

test("only the main settings frame can enable diagnostic uploads and unavailable builds reject the action", async () => {
  const f = desktop();
  f.harness.nativeIdle();
  f.harness.setDiagnostics({ enabled: true });
  await assert.rejects(f.invoke("diagnostics", "upload-connect"), /disabled/);
  let connections = 0;
  f.harness.setDiagnosticUpload({
    enabled: true,
    connect() {
      connections++;
      return { phase: "authorizing" };
    },
  });
  await assert.rejects(
    f.invoke("diagnostics", "upload-connect", { sender: {}, senderFrame: {} }),
    /Unavailable/,
  );
  assert.equal(connections, 0);
  assert.equal(
    (await f.invoke("diagnostics", "upload-connect")).phase,
    "authorizing",
  );
  assert.equal(connections, 1);
  await assert.rejects(
    f.invoke("diagnostics", { upload: "SECRET" }),
    /Unknown/,
  );
});

test("external input methods and missing macOS menus remain text-only", () => {
  for (const mode of ["input-method", "macos"]) {
    const f = desktop(mode, false);
    const prepared = f.request("prepare");
    assert.equal(f.request("start", prepared.token), false);
    assert.equal(f.calls.includes("native"), mode === "macos");
  }
});

test("a cancelled or unfocused preparation cannot dictate into another app", () => {
  const f = desktop();
  const prepared = f.request("prepare");
  f.focus(false);
  assert.throws(() => f.request("start", prepared.token), /cancelled/);
  f.focus(true);
  f.harness.stop();
  assert.throws(() => f.request("start", prepared.token), /cancelled/);
  assert.equal(f.calls.includes("native"), false);
});

test("only the command bar main frame can start system Dictation", () => {
  const f = desktop();
  assert.throws(
    () =>
      f.request("prepare", undefined, {
        ...f.sender,
        senderFrame: {},
      }),
    /Unavailable/,
  );
  assert.throws(
    () =>
      f.request("prepare", undefined, {
        ...f.sender,
        sender: {},
      }),
    /Unavailable/,
  );
  assert.equal(f.calls.includes("interrupt"), false);
  assert.throws(() => desktop("provider").request("prepare"), /Choose/);
});

test("a configured input method shortcut is dispatched once after focus and cancellation checks", async () => {
  const f = desktop("input-method", false, "Ctrl+Shift+S");
  const prepared = f.request("prepare");
  assert.equal(await f.request("start", prepared.token), true);
  assert.equal(f.calls.at(-1), "shortcut:ctrl+shift+s");
  assert.ok(
    f.calls.indexOf("focus") < f.calls.indexOf("shortcut:ctrl+shift+s"),
  );
  assert.throws(() => f.request("start", prepared.token), /cancelled/);
  const other = desktop("input-method", false, "F2");
  const pending = other.request("prepare");
  other.focus(false);
  assert.throws(() => other.request("start", pending.token), /cancelled/);
  assert.equal(
    other.calls.some((call) => call.startsWith("shortcut:")),
    false,
  );
});

test("macOS uses the native menu first and a user-configured shortcut only as fallback", async () => {
  const native = desktop("macos", true, "F2");
  assert.equal(
    await native.request("start", native.request("prepare").token),
    true,
  );
  assert.equal(native.calls.includes("shortcut:f2"), false);
  const fallback = desktop("macos", false, "F2");
  assert.equal(
    await fallback.request("start", fallback.request("prepare").token),
    true,
  );
  assert.equal(fallback.calls.at(-1), "shortcut:f2");
});

test("the permission reminder acknowledgment survives restart and only the command bar can write it", () => {
  const f = desktop();
  f.harness.stop();
  assert.throws(
    () => f.permissionSeen({ ...f.sender, senderFrame: {} }),
    /Unavailable/,
  );
  assert.equal(f.writes.length, 0);
  f.permissionSeen();
  f.permissionSeen();
  assert.equal(f.writes.length, 1);
  const restarted = JSON.parse(JSON.stringify(f.writes[0]));
  const { needsPermissionReminder } = require("../app/permissions");
  assert.equal(
    needsPermissionReminder(restarted, "darwin", {
      input: "allow",
      screen: "allow",
    }),
    false,
  );
});

test("IME auto-submit requires the current focused session and consumes it once", async () => {
  const f = desktop("input-method");
  const token = f.request("prepare").token;
  f.request("start", token);
  f.focus(false);
  assert.equal(f.commit(token, "请总结这个页面"), false);
  f.focus(true);
  assert.equal(f.commit(token, "请总结这个页面"), true);
  assert.equal(f.commit(token, "请总结这个页面"), false);
  await new Promise(setImmediate);
  assert.deepEqual(f.transcripts, ["请总结这个页面"]);
  assert.deepEqual(
    f.events
      .filter(([name]) => name === "caption")
      .map(([, data]) => data.text),
    ["请总结这个页面"],
  );
});

test("native voice starts without opening a model or voice backend and keeps listening after focus transfer", async () => {
  const f = desktop();
  f.harness.nativeIdle();
  const session = await f.providerVoice();
  assert.equal(session.rate, 24000);
  assert.equal(session.capture, false);
  assert.equal(f.speech.length, 1);
  assert.ok(f.calls.includes("blur"));
  assert.equal(f.harness.state().voice, true);
  f.audio(Buffer.alloc(960));
  await f.harness.drain();
  f.audio(Buffer.alloc(960));
  await f.harness.drain();
  assert.ok(f.calls.includes("speech:audio"));
  f.speech[0].onEvent({ type: "partial", id: 1, text: "打开百" });
  f.speech[0].onEvent({ type: "partial", id: 1, text: "打开百度" });
  assert.deepEqual(
    f.events
      .filter(([name]) => name === "caption")
      .map(([, data]) => data.text),
    ["打开百", "打开百度"],
  );
  assert.equal(f.harness.state().busy, false);
  f.harness.setBusy();
  f.harness.callbacks().begin({ first: false });
  assert.equal(f.harness.state().busy, false);
  assert.equal(f.harness.state().voice, true);
  f.harness.stop();
  await new Promise(setImmediate);
  assert.equal(f.calls.filter((call) => call === "vad:close").length, 1);
});

test("native permission cancellation cannot revive a stopped microphone session", async () => {
  let resolve;
  const f = desktop(
    "macos",
    true,
    "",
    new Promise((done) => {
      resolve = done;
    }),
  );
  f.harness.nativeIdle();
  const start = f.providerVoice();
  assert.equal(await f.providerVoice(), undefined);
  await new Promise(setImmediate);
  f.harness.stop();
  resolve({ onDevice: true });
  assert.equal(await start, undefined);
  assert.equal(f.harness.state().voice, false);
  assert.equal(f.calls.includes("blur"), false);
});

test("native startup failure remains visible after renderer reset", async () => {
  const ready = Promise.reject(Error("Speech permission denied"));
  const f = desktop("macos", true, "", ready);
  f.harness.nativeIdle();
  assert.equal(await f.providerVoice(), undefined);
  assert.deepEqual(f.events.at(-1), ["status", "Speech permission denied"]);
  assert.equal(f.harness.state().voice, false);
});

test("OpenLess uses the continuous PCM lifecycle without a model connection or text-field focus", async () => {
  const f = desktop("openless");
  f.harness.nativeIdle();
  const session = await f.providerVoice();
  assert.equal(session.rate, 24000);
  assert.equal(session.capture, false);
  assert.equal(f.harness.state().voice, true);
  assert.ok(f.calls.includes("blur"));
  f.audio(Buffer.alloc(960));
  f.audio(Buffer.alloc(960));
  await f.harness.drain();
  assert.ok(f.calls.includes("speech:audio"));
  assert.equal(f.calls.includes("native"), false);
  f.harness.stop();
  assert.equal(f.harness.state().voice, false);
});

test("an explicitly disarmed IME token cannot execute after focus returns", () => {
  const f = desktop("input-method");
  const prepared = f.request("prepare");
  f.request("start", prepared.token);
  assert.equal(f.request("cancel", prepared.token), true);
  assert.equal(f.commit(prepared.token, "迟到指令"), false);
});

test("Mac switches the selected IME before triggering its configured voice shortcut", async () => {
  const f = desktop("input-method", true, "ctrl+shift+s");
  const prepared = f.request("prepare");
  await f.request("start", prepared.token);
  assert.ok(
    f.calls.indexOf("input-method:wechat") <
      f.calls.indexOf("shortcut:ctrl+shift+s"),
  );
  f.harness.stop();
});

test("unavailable input methods and cancellation during keyboard switching send no voice shortcut", async () => {
  const missing = desktop("input-method", true, "ctrl+shift+s");
  missing.inputSource({ available: false });
  const first = missing.request("prepare");
  assert.throws(() => missing.request("start", first.token), /Enable/);
  assert.equal(missing.commit(first.token, "旧文字"), false);
  assert.equal(
    missing.calls.some((s) => s.startsWith("shortcut:")),
    false,
  );

  const f = desktop("input-method", true, "ctrl+shift+s");
  f.inputSource({ available: true, changed: true });
  const prepared = f.request("prepare");
  const started = f.request("start", prepared.token);
  f.request("cancel", prepared.token);
  f.finishSwitch();
  await assert.rejects(started, /cancelled/);
  assert.equal(
    f.calls.some((s) => s.startsWith("shortcut:")),
    false,
  );
});

test("an input method configured for review cannot auto-commit through IPC", () => {
  const f = desktop("input-method");
  f.harness.setConfig({ inputMethodReviews: { darwin: { wechat: true } } });
  const prepared = f.request("prepare");
  f.request("start", prepared.token);
  assert.equal(f.commit(prepared.token, "等待用户发送"), false);
});

test("speech test captures PCM and captions without transferring focus or executing commands", async () => {
  for (const source of ["macos", "openless"]) {
    const f = desktop(source);
    f.harness.nativeIdle();
    const session = await f.testVoice();
    assert.equal(session.rate, 24000);
    assert.equal(f.calls.includes("blur"), false);
    f.audio(Buffer.alloc(960));
    f.audio(Buffer.alloc(960));
    await f.harness.drain();
    assert.ok(f.calls.includes("speech:audio"));
    f.speech[0].onEvent({ type: "partial", id: 1, text: "打开" });
    f.harness.callbacks().final("打开计算器", {});
    await new Promise(setImmediate);
    assert.deepEqual(f.transcripts, []);
    assert.equal(
      f.events.some(([name]) => name === "caption"),
      false,
    );
    assert.deepEqual(
      f.events
        .filter(([name]) => name === "voiceTest")
        .map(([, v]) => v.text)
        .filter(Boolean),
      ["打开", "打开计算器"],
    );
    f.harness.stop();
    assert.equal(f.harness.state().voice, false);
    await new Promise(setImmediate);
    assert.equal(f.calls.filter((c) => c === "vad:close").length, 1);
  }
});

test("speech test rejects other frames and cannot race another native startup", async () => {
  let resolve;
  const f = desktop("macos", true, "", new Promise((done) => (resolve = done)));
  f.harness.nativeIdle();
  await assert.rejects(
    f.testVoice({ ...f.sender, senderFrame: {} }),
    /Unavailable/,
  );
  const pending = f.testVoice();
  assert.equal(await f.testVoice(), undefined);
  assert.equal(await f.providerVoice(), undefined);
  await new Promise(setImmediate);
  f.harness.stop();
  resolve({ onDevice: true });
  await pending;
  assert.equal(f.harness.state().voice, false);
  assert.equal(
    f.events.some(([name]) => name === "voiceTest"),
    false,
  );
});

test("OpenLess discovery refuses to rotate a saved certificate without an explicit reset", async () => {
  const f = desktop("openless");
  f.harness.nativeIdle();
  const address = "https://127.0.0.1:8443";
  f.harness.setConfig({
    openlessAddress: address,
    openlessFingerprint: "cd".repeat(32),
  });
  await assert.rejects(
    f.invoke("detectOpenless", { address }),
    /certificate changed/,
  );
  const found = await f.invoke("detectOpenless", { address, forget: true });
  assert.equal(found.fingerprint, "ab".repeat(32));
  assert.equal(f.writes.length, 0);
  assert.equal(f.speech.length, 0);
});

test("OpenLess pairing persists only after authentication and never starts recording", async () => {
  let resolve;
  const f = desktop(
    "openless",
    true,
    "",
    new Promise((done) => (resolve = done)),
  );
  const draft = {
    openlessAddress: "https://127.0.0.1:8443",
    openlessFingerprint: "ab".repeat(32),
    openlessPin: "123456",
  };
  f.harness.nativeIdle();
  const pairing = f.invoke("pairOpenless", draft);
  assert.equal(f.writes.length, 0);
  f.harness.setConfig({ models: { custom: "changed-while-pairing" } });
  resolve({});
  const result = await pairing;
  assert.equal(result.openlessPaired, true);
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].models.custom, "changed-while-pairing");
  assert.equal(JSON.stringify(f.writes).includes("123456"), false);
  assert.equal(
    f.calls.some((c) => c.startsWith("speech:begin") || c === "speech:audio"),
    false,
  );
  assert.ok(f.calls.includes("speech:close"));
  const rejected = desktop(
    "openless",
    true,
    "",
    Promise.reject(Error("Wrong code")),
  );
  rejected.harness.nativeIdle();
  await assert.rejects(rejected.invoke("pairOpenless", draft), /Wrong code/);
  assert.equal(rejected.writes.length, 0);
  assert.ok(rejected.calls.includes("speech:close"));
});

test("a spoken answer resumes the pending question without restarting the model or executing a shortcut", async () => {
  const f = desktop("macos");
  f.harness.nativeIdle();
  await f.providerVoice();
  const waiting = f.harness.askUser({
    question: "保存到哪里？",
    options: ["桌面", "下载"],
  });
  assert.equal(f.harness.state().busy, false);
  assert(f.harness.questions.pending);
  const before = f.calls.filter((v) => v === "interrupt").length;
  f.harness.callbacks().begin({ first: true });
  assert.equal(f.calls.filter((v) => v === "interrupt").length, before);
  f.harness.callbacks().final("下载", {});
  assert.equal(await waiting, "下载");
  assert.equal(f.harness.questions.pending, null);
  assert.equal(f.harness.state().busy, true);
  assert.deepEqual(f.transcripts, []);
  f.harness.stop();
});
test("starting IME input preserves a pending question and cancelling rejects it", async () => {
  const f = desktop("input-method");
  const waiting = f.harness.askUser({ question: "选哪个？", options: [] });
  const before = f.calls.filter((v) => v === "interrupt").length;
  f.request("prepare");
  assert(f.harness.questions.pending);
  assert.equal(f.calls.filter((v) => v === "interrupt").length, before);
  f.harness.stop();
  await assert.rejects(waiting, { name: "AbortError" });
});

test("Mac microphone audio is not sent to recognition while the reply is playing", async () => {
  const f = desktop("macos");
  f.harness.nativeIdle();
  await f.providerVoice();
  f.harness.narrator.child = { exitCode: null, kill() {} };
  for (let i = 0; i < 10; i++) f.audio(Buffer.alloc(960));
  await f.harness.drain();
  assert.equal(f.calls.filter((v) => v === "speech:audio").length, 0);
  f.harness.narrator.child = null;
  for (let i = 0; i < 10; i++) f.audio(Buffer.alloc(960));
  await f.harness.drain();
  assert(f.calls.includes("speech:audio"));
  f.harness.stop();
});
