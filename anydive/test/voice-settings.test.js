const test = require("node:test");
const assert = require("node:assert/strict");
const {
  saveVoiceSettings,
  macSpeechLanguage,
} = require("../app/voice-settings");

test("voice preferences survive a model-free restart without changing keys or model settings", () => {
  const config = {
    interfaceLanguage: "zh-Hans",
    provider: "api",
    models: { api: "saved-model" },
    keyProfiles: { api: [{ id: "saved", secret: "ciphertext" }] },
    preferences: "existing instructions",
  };
  const before = structuredClone(config);
  const saved = saveVoiceSettings(
    config,
    { voiceInput: "macos", macSpeechOnline: true },
    {},
    "darwin",
  );
  const restart = JSON.parse(JSON.stringify(saved));
  assert.equal(restart.macSpeechLanguage, "zh-CN");
  assert.equal(restart.macSpeechOnline, true);
  assert.deepEqual(restart.keyProfiles, config.keyProfiles);
  assert.deepEqual(restart.models, config.models);
  assert.equal(restart.preferences, config.preferences);
  assert.equal(restart.onboarded, undefined);
  assert.deepEqual(config, before);
});

test("language migration preserves explicit choices and defaults Chinese installations to Mandarin", () => {
  assert.equal(macSpeechLanguage({}), "zh-CN");
  assert.equal(
    macSpeechLanguage({ interfaceLanguage: "zh-Hans", language: "auto" }),
    "zh-CN",
  );
  assert.equal(macSpeechLanguage({ language: "zh-Hant" }), "zh-TW");
  assert.equal(macSpeechLanguage({ interfaceLanguage: "en" }), "auto");
  assert.equal(macSpeechLanguage({ macSpeechLanguage: "en-US" }), "en-US");
});

test("voice changes retain other platforms and reject shortcut loops before saving", () => {
  const config = {
    voiceHotkey: "ctrl+alt+space",
    voiceShortcuts: { win32: { wechat: "f2" } },
    inputMethodReviews: { win32: { wechat: true } },
  };
  const saved = saveVoiceSettings(
    config,
    {
      voiceInput: "input-method",
      inputMethod: "wechat",
      voiceShortcuts: { wechat: "F3" },
      inputMethodReviews: { wechat: false },
    },
    {},
    "darwin",
  );
  assert.deepEqual(saved.voiceShortcuts.win32, config.voiceShortcuts.win32);
  assert.equal(saved.voiceShortcuts.darwin.wechat, "f3");
  assert.equal(saved.inputMethodReviews.win32.wechat, true);
  assert.throws(
    () =>
      saveVoiceSettings(
        config,
        { voiceShortcuts: { wechat: "Ctrl+Alt+Space" } },
        {},
        "darwin",
      ),
    /triggering a loop/,
  );
  assert.throws(
    () =>
      saveVoiceSettings(config, { macSpeechLanguage: "../bad" }, {}, "darwin"),
    /recognition language/,
  );
});

test("input-method shortcuts cannot collide with the default AnyDive hotkey on old configurations", () => {
  assert.throws(
    () =>
      saveVoiceSettings(
        {},
        { voiceShortcuts: { wechat: "Ctrl+Alt+Space" } },
        {},
        "darwin",
      ),
    /triggering a loop/,
  );
  assert.doesNotThrow(() =>
    saveVoiceSettings(
      { voiceHotkey: "" },
      { voiceShortcuts: { wechat: "Ctrl+Alt+Space" } },
      {},
      "darwin",
    ),
  );
});
