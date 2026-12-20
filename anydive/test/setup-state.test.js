const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { saveConfig, credentials, readKey } = require("../app/providers");
const {
  voiceInput,
  inputMethod,
  inputMethodName,
  inputMethodReview,
} = require("../app/voice-input");
const { translate } = require("../app/i18n");
const { openlessSettings } = require("../app/openless-settings");

function setup({
  page = "Connection",
  voice = "macos",
  failPermission = false,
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
        replaceChildren() {},
        append() {},
        scrollIntoView() {},
        focus() {},
      });
    return elements.get(id);
  };
  let config = {};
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
    Option: class {},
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
        if (name === "save") {
          config = JSON.parse(
            JSON.stringify(saveConfig(config, value, storage, {}, "darwin")),
          );
          return snapshot();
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
        choices = [{id: "vision-model"}]; customRoot = value.customBaseUrl;
      },
      save, desktopPermissions,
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

test("Continue persists an encrypted connection before showing OS permissions", async () => {
  const f = setup();
  await f.harness.save(true);
  assert.equal(f.calls[0], "save");
  assert.ok(f.calls.includes("permissions"));
  assert.equal(f.harness.state().page, "Permissions");
  assert.equal(f.key(), "test-secret");
  assert.equal(f.config().onboarded, false);
  assert.equal(f.config().autoListen, false);
  assert.equal(f.$("key").value, "");
  await f.harness.save(true);
  assert.equal(f.config().onboarded, true);
  assert.equal(f.key(), "test-secret");
});

test("OpenLess settings select streaming input, save pairing securely, keep it on blank and forget it", async () => {
  const f = setup({ voice: "openless" });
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
  const f = setup({ voice: "input-method" });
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
  assert.equal(f.calls[0], "save");
  assert.equal(f.harness.state().page, "Permissions");
  assert.equal(f.key(), "test-secret");
});

test("the tray permission entry saves edited credentials before requesting access", async () => {
  const f = setup();
  await f.harness.desktopPermissions(true);
  assert.equal(f.calls[0], "save");
  assert.ok(f.calls.includes("permissions:desktop"));
  assert.equal(f.key(), "test-secret");
  assert.equal(f.config().onboarded, false);
});

test("failed permission checks leave the connection saved and onboarding resumable", async () => {
  const f = setup({
    page: "Permissions",
    voice: "provider",
    failPermission: true,
  });
  // This connection uses provider transcription and therefore checks the mic
  // and desktop permissions when completing the first-run flow.
  f.$("realtimeSpeech").checked = true;
  vm.runInContext("choices = [{id: 'vision-model', audio: true}]", f.context);
  await f.harness.save(true);
  assert.equal(f.calls[0], "save");
  assert.ok(f.calls.includes("permissions:input"));
  assert.equal(f.key(), "test-secret");
  assert.equal(f.config().onboarded, false);
  assert.equal(f.config().autoListen, false);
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
  const f = setup();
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
