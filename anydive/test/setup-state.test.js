const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const {
  saveConfig,
  savePermissionKey,
  credentials,
  readKey,
} = require("../app/providers");
const {
  voiceInput,
  inputMethod,
  inputMethodName,
  inputMethodReview,
} = require("../app/voice-input");
const { translate } = require("../app/i18n");
const { saveVoiceSettings } = require("../app/voice-settings");
const { openlessSettings, saveOpenless } = require("../app/openless-settings");

function setup({
  page = "Connection",
  voice = "macos",
  failPermission = false,
  failKeySave = false,
  initialConfig = {},
  checkResult,
} = {}) {
  const elements = new Map();
  const $ = (id) => {
    if (!elements.has(id))
      elements.set(id, {
        value: "",
        checked: false,
        hidden: false,
        disabled: false,
        textContent: "",
        classList: { toggle() {} },
        setAttribute() {},
        replaceChildren(...options) {
          this.options = options;
        },
        append() {},
        scrollIntoView() {},
        focus() {},
      });
    return elements.get(id);
  };
  let config = structuredClone(initialConfig);
  const calls = [];
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(s).reverse(),
    decryptString: (b) => Buffer.from(b).reverse().toString(),
  };
  const snapshot = () => ({
    provider: config.provider || "custom",
    models: config.models || { custom: "vision-model" },
    credentials: credentials(config, {}),
    onboarded: !!config.onboarded,
    locale: config.interfaceLanguage || "en",
    platform: "darwin",
    languages: [{ id: "en", label: "English" }],
    language: "en",
    liveModels: {},
    voiceInput: config.voiceInput || voice,
    macSpeechOnline: config.macSpeechOnline === true,
    macSpeechLanguage: config.macSpeechLanguage || "zh-CN",
    speechModels: { realtime: [], transcription: [] },
    ...openlessSettings(config),
    inputMethod: config.inputMethod,
    inputMethodSwitch: config.inputMethodSwitch,
    inputMethodReviews: config.inputMethodReviews?.darwin,
    voiceShortcuts: config.voiceShortcuts?.darwin,
    voiceHotkey: config.voiceHotkey,
    customBaseUrl: config.customBaseUrl || "https://api.example.com/v1",
    permissions: { input: "allow", screen: "ready", mic: "ready" },
  });
  const context = vm.createContext({
    $,
    voiceInput,
    inputMethod,
    inputMethodName,
    inputMethodReview,
    Intl,
    setTimeout,
    clearTimeout,
    Option: class {
      constructor(text, value) {
        this.text = text;
        this.value = value;
      }
    },
    window: { addEventListener() {} },
    document: { createElement: () => ({}) },
    input: { focus() {} },
    uiLanguage: "en",
    resizeBar() {},
    showMode() {},
    refresh() {},
    beginVoice() {},
    fail: assert.fail,
    openAIBase: "https://api.openai.com/v1",
    realtimeCredential: () => null,
    normalizeBaseUrl: (value) => value,
    anydive: {
      send() {},
      async invoke(name, value) {
        if (name === "settings") return new Promise(() => {});
        calls.push(name + (typeof value === "string" ? ":" + value : ""));
        if (name === "checkKey")
          return checkResult
            ? await checkResult
            : {
                state: "valid",
                checkedAt: new Date().toISOString(),
                httpStatus: 200,
              };
        if (name === "save") {
          config = JSON.parse(
            JSON.stringify(saveConfig(config, value, storage, {}, "darwin")),
          );
          return snapshot();
        }
        if (name === "saveVoice") {
          config = JSON.parse(
            JSON.stringify(saveVoiceSettings(config, value, storage, "darwin")),
          );
          return snapshot();
        }
        if (name === "detectOpenless")
          return {
            address: "https://127.0.0.1:8443",
            fingerprint: "ab".repeat(32),
          };
        if (name === "pairOpenless") {
          config = { ...config, ...saveOpenless(config, value, storage) };
          if (!config.openlessSecret) throw Error("Not paired");
          return openlessSettings(config);
        }
        if (name === "saveGeneral") {
          Object.assign(config, value);
          return snapshot();
        }
        if (name === "macSpeechInfo")
          return { supported: true, locale: value, onDeviceSupported: true };
        if (name === "savePermissionKey" || name === "saveKey") {
          if (failKeySave) throw Error("Key store locked");
          const saved = savePermissionKey(config, value, storage, {});
          config = JSON.parse(JSON.stringify(saved.config));
          return { credentials: credentials(config, {}), keyId: saved.keyId };
        }
        if (name === "interfaceLanguage") {
          config.interfaceLanguage = value;
          return;
        }
        if (name === "permissions") {
          if (failPermission && value === "input")
            throw Error("Restart required");
          return snapshot().permissions;
        }
        throw Error("Unexpected request: " + name);
      },
    },
  });
  context.tr = (text, values) => translate(context.uiLanguage, text, values);
  context.setUiLanguage = (locale) => {
    context.uiLanguage = locale;
  };
  context.applyLanguage = () => {};
  vm.runInContext(
    fs.readFileSync(require.resolve("../app/setup"), "utf8") +
      `
    globalThis.harness = {
      initialize(value, initialPage) {
        prefs = value; first = !value.onboarded; page = initialPage;
        choices = [{id: "vision-model"}]; customRoot = value.customBaseUrl; loadKeyProfiles();
      },
      save, desktopPermissions, renderDiagnosticUpload,
      state: () => ({page, first, locale: prefs.locale}),
    };
  `,
    context,
  );
  for (const [id, value] of Object.entries({
    provider: "custom",
    model: "vision-model",
    voiceInput: voice,
    baseUrl: "https://api.example.com/v1",
    key: "test-secret",
    language: "en",
    interfaceLanguage: "en",
    speechModel: "test-speech",
    macSpeechLanguage: "zh-CN",
  }))
    $(id).value = value;
  $("model").hidden = false;
  $("setupError").hidden = true;
  context.harness.initialize(snapshot(), page);
  return {
    $,
    calls,
    context,
    harness: context.harness,
    config: () => config,
    key: () => readKey("custom", config, storage, {}),
  };
}

test("model save persists encrypted keys and stays on Model service", async () => {
  const f = setup();
  assert.equal(await f.harness.save(), true);
  assert.equal(f.calls[0], "saveKey");
  assert.ok(f.calls.indexOf("saveKey") < f.calls.indexOf("save"));
  assert.equal(f.calls.includes("permissions"), false);
  assert.equal(f.harness.state().page, "Connection");
  assert.equal(f.key(), "test-secret");
  assert.equal(f.config().onboarded, true);
  assert.equal(f.$("key").value, "");
  assert.equal(f.$("setupStatus").textContent, "Model settings saved.");
});

test("OpenLess settings select streaming input, save pairing securely, keep it on blank and forget it", async () => {
  const f = setup({ page: "Voice", voice: "openless" });
  f.$("voiceInput").value = "openless";
  f.$("voiceInput").onchange();
  assert.equal(f.$("openlessRow").hidden, false);
  assert.equal(f.$("micRow").hidden, false);
  assert.equal(f.$("voiceShortcutRow").hidden, true);
  f.$("openlessAddress").value = "https://127.0.0.1:8443";
  f.$("openlessFingerprint").value = "ab".repeat(32);
  f.$("openlessPin").value = "123456";
  await f.harness.save(true);
  assert.equal(f.config().voiceInput, "openless");
  assert.equal(f.$("openlessPin").value, "");
  assert.ok(f.config().openlessSecret);
  const secret = f.config().openlessSecret;
  assert.equal(JSON.stringify(f.config()).includes("123456"), false);
  await f.harness.save(true);
  assert.equal(f.config().openlessSecret, secret);
  f.$("openlessForget").checked = true;
  await f.harness.save(true);
  assert.equal(f.config().openlessSecret, "");
});

test("input-method settings retain separate shortcut and review drafts while switching vendors", async () => {
  const f = setup({ page: "Voice", voice: "input-method" });
  f.$("inputMethodSwitch").checked = true;
  f.$("inputMethod").value = "wechat";
  f.$("inputMethod").onchange();
  f.$("voiceShortcut").value = "Ctrl+Shift+S";
  f.$("voiceShortcut").oninput();
  f.$("inputMethodReview").checked = true;
  f.$("inputMethodReview").onchange();
  f.$("inputMethod").value = "sogou";
  f.$("inputMethod").onchange();
  assert.equal(f.$("voiceShortcut").value, "");
  assert.equal(f.$("inputMethodReview").checked, false);
  f.$("voiceShortcut").value = "F2";
  f.$("voiceShortcut").oninput();
  f.$("inputMethod").value = "wechat";
  f.$("inputMethod").onchange();
  assert.equal(f.$("voiceShortcut").value, "Ctrl+Shift+S");
  assert.equal(f.$("inputMethodReview").checked, true);
  await f.harness.save(true);
  assert.equal(f.config().inputMethodSwitch, true);
  assert.equal(f.config().inputMethodReviews.darwin.wechat, true);
  assert.equal(f.config().voiceShortcuts.darwin.sogou, "f2");
});

test("the Permissions tab also saves a newly entered key", async () => {
  const f = setup();
  await f.$("tabPermissions").onclick();
  assert.ok(f.calls.includes("savePermissionKey"));
  assert.equal(f.calls.includes("save"), false);
  assert.equal(f.harness.state().page, "Permissions");
  assert.equal(f.key(), "test-secret");
});

test("Permissions opens before a key or model is configured, even while Save is disabled", async () => {
  for (const provider of ["api", "custom", "chatgpt", "studio"]) {
    const f = setup();
    f.$("provider").value = provider;
    f.$("key").value = "";
    f.$("model").value = "";
    f.$("save").disabled = true;
    vm.runInContext("choices = []", f.context);
    await f.$("tabPermissions").onclick();
    assert.equal(f.harness.state().page, "Permissions", provider);
    assert.equal(f.$("permissionPage").hidden, false);
    assert.equal(f.$("connectionPage").hidden, true);
    assert.equal(f.$("setupError").hidden, true);
    assert.equal(f.calls.includes("save"), false);
    await f.$("inputPerm").onclick();
    assert.ok(f.calls.includes("permissions:input"));
  }
});

test("Permissions preserves an entered key without requiring a model or valid voice settings", async () => {
  const f = setup();
  f.$("model").value = "";
  f.$("voiceHotkey").value = "invalid-hotkey";
  f.$("save").disabled = true;
  await f.$("tabPermissions").onclick();
  assert.equal(f.harness.state().page, "Permissions");
  assert.equal(f.key(), "test-secret");
  assert.equal(f.config().models, undefined);
  assert.equal(f.config().onboarded, undefined);
  assert.equal(f.$("key").value, "");
  assert.equal(f.$("model").value, "");
  assert.equal(f.$("voiceHotkey").value, "invalid-hotkey");
});

test("the tray permission entry saves edited credentials before requesting access", async () => {
  const f = setup();
  await f.harness.desktopPermissions(true);
  assert.ok(f.calls.includes("savePermissionKey"));
  assert.ok(
    f.calls.indexOf("savePermissionKey") <
      f.calls.indexOf("permissions:desktop"),
  );
  assert.ok(f.calls.includes("permissions:desktop"));
  assert.equal(f.key(), "test-secret");
  assert.equal(!!f.config().onboarded, false);
});

test("key store failures keep the permission page accessible and preserve the draft", async () => {
  const f = setup({ failKeySave: true });
  await f.$("tabPermissions").onclick();
  assert.equal(f.harness.state().page, "Permissions");
  assert.equal(f.$("key").value, "test-secret");
  assert.equal(f.$("permissionKeyStatus").hidden, false);
  assert.match(f.$("permissionKeyStatus").textContent, /could not be saved/);
  await f.$("inputPerm").onclick();
  assert.ok(f.calls.includes("permissions:input"));
  assert.equal(f.$("permissionKeyStatus").hidden, false);
});

test("an empty new-key draft does not block permissions or deselect the saved key", async () => {
  const f = setup();
  await f.harness.save(false, true);
  f.$("provider").value = "api";
  f.$("keyProfile").value = "";
  f.$("key").value = "";
  f.$("keyName").value = "Work";
  await f.$("tabPermissions").onclick();
  assert.equal(f.harness.state().page, "Permissions");
  assert.equal(f.calls.includes("savePermissionKey"), false);
  assert.equal(f.key(), "test-secret");
});

test("failed permission checks preserve saved keys and remain on Permissions", async () => {
  const f = setup({ failPermission: true });
  await f.$("tabPermissions").onclick();
  await f.$("inputPerm").onclick();
  assert.ok(f.calls.includes("permissions:input"));
  assert.equal(f.key(), "test-secret");
  assert.equal(f.harness.state().page, "Permissions");
  assert.equal(f.$("setupError").hidden, false);
});

test("switching the interface to Chinese updates settings immediately and persists it", async () => {
  const f = setup();
  f.$("interfaceLanguage").value = "zh-Hans";
  await f.$("interfaceLanguage").onchange();
  assert.equal(f.config().interfaceLanguage, "zh-Hans");
  assert.equal(f.context.uiLanguage, "zh-Hans");
  assert.equal(f.harness.state().locale, "zh-Hans");
  assert.match(f.$("voiceInputDetail").textContent, /实时字幕.*自动提交/);
  assert.equal(f.$("language").value, "en");
  assert.equal(f.$("key").value, "test-secret");
  assert.equal(f.$("interfaceLanguage").disabled, false);
});

test("Apple online fallback needs an explicit saved choice and survives a checkpoint", async () => {
  const f = setup({ page: "Voice" });
  await f.harness.save(false, true);
  assert.equal(f.config().macSpeechOnline, false);
  f.$("macSpeechOnline").checked = true;
  await f.harness.save(false, true);
  assert.equal(f.config().macSpeechOnline, true);
  assert.equal(f.$("macSpeechOnline").checked, true);
  f.$("macSpeechOnline").checked = false;
  await f.harness.save(false, true);
  assert.equal(f.config().macSpeechOnline, false);
});

test("settings add, switch and remove two keys without replacing the other entry", async () => {
  const f = setup();
  f.$("keyName").value = "Personal";
  await f.harness.save(false, true);
  const first = f.$("keyProfile").value;
  f.$("keyProfile").value = "";
  f.$("keyProfile").onchange();
  f.$("key").value = "second-secret";
  f.$("keyName").value = "Work";
  await f.harness.save(false, true);
  const second = f.$("keyProfile").value;
  assert.notEqual(first, second);
  assert.equal(f.key(), "second-secret");
  f.$("keyProfile").value = first;
  f.$("keyProfile").onchange();
  await f.harness.save(false, true);
  assert.equal(f.key(), "test-secret");
  f.$("keyProfile").value = second;
  f.$("keyProfile").onchange();
  f.$("remove").onclick();
  await f.harness.save(false, true);
  assert.equal(f.key(), "test-secret");
  assert.equal(f.config().keyProfiles.custom.length, 1);
  assert.equal(f.config().keyProfiles.custom[0].name, "Personal");
});

test("new key selection requires a key for providers that need authentication", async () => {
  const f = setup();
  f.$("provider").value = "api";
  f.$("key").value = "";
  await f.harness.save(false, true);
  assert.equal(f.calls.includes("save"), false);
  assert.match(f.$("setupError").textContent, /API key/);
});

test("the first permission reminder opens access settings without requiring a model key", async () => {
  const f = setup();
  f.$("key").value = "";
  await f.$("permissionReminderOpen").onclick();
  assert.equal(f.calls.includes("save"), false);
  assert.ok(f.calls.includes("permissions:desktop"));
  assert.equal(f.harness.state().page, "Permissions");
});

test("voice saves without a model or key and preserves unrelated model drafts", async () => {
  const f = setup({ page: "Voice" });
  f.$("model").value = "";
  f.$("key").value = "unsaved-key";
  f.$("voiceHotkey").value = "unfinished shortcut";
  assert.equal(await f.harness.save(), true);
  assert.equal(f.calls.includes("save"), false);
  assert.equal(f.config().onboarded, undefined);
  assert.equal(f.config().voiceInput, "macos");
  assert.equal(f.$("key").value, "unsaved-key");
  assert.equal(f.$("voiceHotkey").value, "unfinished shortcut");
  assert.equal(f.harness.state().page, "Voice");
});

test("model saves preserve unsaved voice pairing and shortcut drafts", async () => {
  const f = setup();
  f.$("openlessPin").value = "654321";
  f.$("voiceShortcut").value = "F2";
  f.$("voiceShortcut").oninput();
  assert.equal(await f.harness.save(), true);
  assert.equal(f.$("openlessPin").value, "654321");
  f.$("tabVoice").onclick();
  assert.equal(f.$("voiceShortcut").value, "F2");
  assert.equal(f.config().openlessSecret, "");
});

test("OpenLess auto-detects its local certificate and accepts only a pairing code", async () => {
  const f = setup({ page: "Voice", voice: "openless" });
  f.$("key").value = f.$("model").value = "";
  f.$("openlessPin").value = "123456";
  assert.equal(await f.harness.save(), true);
  assert.ok(f.calls.includes("detectOpenless"));
  assert.ok(f.calls.includes("pairOpenless"));
  assert.ok(f.config().openlessSecret);
  f.$("openlessForget").checked = true;
  f.$("openlessForget").onchange();
  f.$("openlessPin").value = "654321";
  assert.equal(await f.harness.save(), true);
  assert.ok(f.config().openlessSecret);
  assert.equal(f.$("openlessPin").value, "");
});

test("voice options use the saved model service despite an unsaved provider draft", () => {
  const f = setup({ page: "Voice", voice: "provider" });
  f.$("provider").value = "chatgpt";
  f.$("tabVoice").onclick();
  assert.equal(f.$("chatVoice").hidden, true);
  assert.match(f.$("voiceInputDetail").textContent, /OpenAI-compatible API/);
  assert.equal(f.$("voiceTestPanel").hidden, true);
});

test("keys can be saved, renamed, switched and deleted independently of model and voice drafts", async () => {
  const f = setup();
  f.$("model").value = "";
  f.$("voiceHotkey").value = "unfinished";
  await f.harness.save();
  const first = f.$("keyProfile").value;
  assert.equal(f.key(), "test-secret");
  f.$("keyName").value = "Renamed";
  await f.harness.save();
  assert.equal(f.config().keyProfiles.custom[0].name, "Renamed");
  f.$("keyProfile").value = "";
  f.$("keyProfile").onchange();
  f.$("key").value = "second";
  await f.harness.save();
  assert.equal(f.key(), "second");
  f.$("keyProfile").value = first;
  f.$("keyProfile").onchange();
  await f.harness.save();
  assert.equal(f.key(), "test-secret");
  f.$("remove").onclick();
  await f.harness.save();
  assert.equal(f.config().keyProfiles.custom.length, 1);
  assert.equal(f.key(), "");
  assert.equal(f.config().onboarded, undefined);
  assert.equal(f.$("model").value, "");
  assert.equal(f.$("voiceHotkey").value, "unfinished");
  assert.equal(f.harness.state().page, "Connection");
});

test("historical custom keys at other URLs remain visible and can be deleted independently", async () => {
  const url = "https://api.example.com/v1",
    old = "https://old.example.com/v1";
  const secret = (base, key) =>
    Buffer.from(base + "\n" + key)
      .reverse()
      .toString("base64");
  const f = setup({
    initialConfig: {
      provider: "custom",
      customBaseUrl: url,
      activeKeys: { custom: "current" },
      keyProfiles: {
        custom: [
          {
            id: "current",
            name: "Current",
            baseUrl: url,
            secret: secret(url, "current-secret"),
          },
          {
            id: "old",
            name: "Old",
            baseUrl: old,
            secret: secret(old, "old-secret"),
          },
        ],
      },
    },
  });
  assert.ok(
    f
      .$("keyProfile")
      .options.some((o) => o.value === "old" && o.text.includes(old)),
  );
  f.$("key").value = f.$("model").value = "";
  f.$("keyProfile").value = "old";
  f.$("keyProfile").onchange();
  assert.equal(f.$("baseUrl").value, old);
  f.$("remove").onclick();
  await f.harness.save();
  assert.equal(f.config().keyProfiles.custom.length, 1);
  assert.equal(f.config().customBaseUrl, url);
  assert.equal(f.key(), "current-secret");
  assert.equal(f.config().models, undefined);
});

test("saving an incomplete model still persists and checks the key; network failure never discards it", async () => {
  const f = setup({
    checkResult: Promise.resolve({
      state: "network",
      checkedAt: new Date().toISOString(),
    }),
  });
  f.$("model").value = "";
  assert.equal(await f.harness.save(), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.key(), "test-secret");
  assert.equal(f.config().onboarded, undefined);
  assert.ok(f.calls.includes("checkKey"));
  assert.match(f.$("keyStatus").textContent, /Could not reach/);
});

test("late validation results cannot label an edited or newly selected key as valid", async () => {
  let finish;
  const f = setup({
    checkResult: new Promise((resolve) => {
      finish = resolve;
    }),
  });
  f.$("model").value = "";
  await f.harness.save();
  assert.match(f.$("keyStatus").textContent, /Checking/);
  f.$("keyProfile").value = "";
  f.$("keyProfile").onchange();
  f.$("key").value = "new-key";
  f.$("key").oninput();
  finish({ state: "valid", checkedAt: new Date().toISOString() });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.$("keyStatus").textContent, "");
  assert.equal(f.key(), "test-secret");
  assert.equal(f.$("key").value, "new-key");
});

test("failed encrypted save preserves the key draft and does not start network validation", async () => {
  const f = setup({ failKeySave: true });
  assert.equal(await f.harness.save(), false);
  assert.equal(f.calls.includes("checkKey"), false);
  assert.equal(f.calls.includes("save"), false);
  assert.equal(f.$("key").value, "test-secret");
});

test("diagnostic upload controls follow authorization, pause and expired credentials without displaying arbitrary errors", () => {
  const f = setup();
  f.harness.renderDiagnosticUpload({ enabled: false });
  assert.equal(f.$("diagnosticsUploadPanel").hidden, true);
  const state = {
    enabled: true,
    repository: "example/private-logs",
    phase: "disconnected",
    pending: 0,
  };
  f.harness.renderDiagnosticUpload(state);
  assert.equal(f.$("connectDiagnostics").hidden, false);
  assert.equal(f.$("pauseDiagnostics").hidden, true);
  f.harness.renderDiagnosticUpload({
    ...state,
    phase: "authorizing",
    code: "ABCD-1234",
  });
  assert.equal(f.$("connectDiagnostics").hidden, true);
  assert.equal(f.$("browserDiagnostics").hidden, false);
  assert.equal(
    f.$("diagnosticsAuthCode").textContent.includes("ABCD-1234"),
    true,
  );
  f.harness.renderDiagnosticUpload({
    ...state,
    phase: "ready",
    connected: true,
    lastUpload: Date.now(),
  });
  assert.equal(f.$("diagnosticsAuthCode").hidden, true);
  assert.equal(f.$("diagnosticsAuthCode").textContent, "");
  assert.equal(f.$("connectDiagnostics").hidden, true);
  assert.equal(f.$("pauseDiagnostics").hidden, false);
  f.harness.renderDiagnosticUpload({
    ...state,
    phase: "paused",
    connected: true,
    paused: true,
  });
  assert.equal(f.$("pauseDiagnostics").textContent, "Resume uploads");
  f.harness.renderDiagnosticUpload({
    ...state,
    phase: "retry",
    connected: true,
    problem: "auth-required",
  });
  assert.equal(f.$("connectDiagnostics").hidden, false);
  f.harness.renderDiagnosticUpload({
    ...state,
    phase: "retry",
    problem: "SECRET-ERROR-MESSAGE",
  });
  assert.equal(
    f.$("diagnosticsUploadStatus").textContent.includes("SECRET"),
    false,
  );
});
