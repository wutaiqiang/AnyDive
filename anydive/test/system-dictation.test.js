const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { EventEmitter } = require("node:events");

function desktop(mode = "macos", nativeResult = true, shortcut = "") {
  const calls = [];
  const writes = [];
  const ipcMain = new EventEmitter();
  const handlers = new Map();
  ipcMain.handle = (name, handler) => handlers.set(name, handler);
  const mainRequire = createRequire(require.resolve("../app/main"));
  const providers = mainRequire("./providers");
  const stubs = {
    "node:fs": {
      ...fs,
      writeFileSync: (path, data) => writes.push(JSON.parse(data)),
    },
    electron: {
      ipcMain,
      app: { requestSingleInstanceLock: () => false, quit() {}, on() {} },
      globalShortcut: { unregister: (key) => calls.push("release:" + key) },
      systemPreferences: {
        askForMediaAccess: assert.fail,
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
  };
  const context = vm.createContext({
    require: (id) => (Object.hasOwn(stubs, id) ? stubs[id] : mainRequire(id)),
    process: { platform: "darwin", argv: [], env: {} },
    __dirname: require("node:path").dirname(require.resolve("../app/main")),
    Buffer,
    performance,
    console,
    setTimeout: () => 1,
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
      stop,
      state: () => ({busy, voice, epoch}),
    };
  `,
    context,
  );
  let focused = true;
  const contents = {
    mainFrame: {},
    isFocused: () => focused,
    send: (_, name) => calls.push("ui:" + name),
  };
  const bar = {
    webContents: contents,
    isDestroyed: () => false,
    isFocused: () => focused,
    isVisible: () => true,
    show: () => calls.push("show"),
    focus: () => calls.push("focus"),
  };
  context.harness.initialize(
    bar,
    {
      interrupt: () => calls.push("interrupt"),
      close: () => calls.push("close"),
    },
    mode,
    shortcut,
  );
  const sender = { sender: contents, senderFrame: contents.mainFrame };
  return {
    calls,
    writes,
    sender,
    permissionSeen: (event = sender) =>
      handlers.get("permissionReminderSeen")(event),
    harness: context.harness,
    focus: (value) => {
      focused = value;
    },
    request: (action, token, event = sender) =>
      handlers.get("dictation")(event, action, token),
    providerVoice: () => handlers.get("voice")({}, false),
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
  await f.providerVoice();
  assert.throws(() => f.request("start", prepared.token), /cancelled/);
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
