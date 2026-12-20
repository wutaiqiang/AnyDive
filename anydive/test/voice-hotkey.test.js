const test = require("node:test");
const assert = require("node:assert/strict");
const { VoiceHotkey } = require("../app/voice-hotkey");
const { voiceShortcut, dictationShortcut } = require("../app/voice-input");
const { saveConfig } = require("../app/providers");

test("voice shortcut parsing accepts supported chords and rejects bare text and app conflicts", () => {
  assert.equal(voiceShortcut("Command + SHIFT + s"), "shift+meta+s");
  assert.equal(voiceShortcut("F12"), "f12");
  for (const shortcut of [
    "s",
    "Enter",
    "Fn+Fn",
    "Ctrl+Space",
    "Ctrl+Ctrl+S",
    "Meta+unknown",
    "__proto__+s",
  ])
    assert.throws(() => voiceShortcut(shortcut), /shortcut/);
});

test("changing the global hotkey keeps the old binding when another app owns the new one", () => {
  const registered = new Map();
  const invoke = () => {};
  const hotkey = new VoiceHotkey(
    {
      register(key, fn) {
        if (key === "Control+Shift+S") return false;
        registered.set(key, fn);
        return true;
      },
      unregister(key) {
        registered.delete(key);
      },
    },
    invoke,
  );
  hotkey.set("ctrl+alt+space");
  assert.equal(registered.get("Control+Alt+Space"), invoke);
  assert.throws(() => hotkey.set("ctrl+shift+s"), /in use/);
  assert.equal(hotkey.value, "ctrl+alt+space");
  assert.equal(registered.size, 1);
  hotkey.set("F2");
  assert.equal(registered.size, 1);
  assert.equal(registered.get("F2"), invoke);
  hotkey.set("");
  assert.equal(registered.size, 0);
});

test("input method mappings persist per OS and cannot recursively trigger AnyDive", () => {
  const form = {
    provider: "custom",
    model: "vision",
    baseUrl: "https://example.com/v1",
    preferences: "",
    voiceInput: "input-method",
    inputMethod: "wechat",
    voiceShortcuts: { wechat: "Ctrl+Shift+S", sogou: "F2" },
  };
  const mac = saveConfig({}, form, {}, {}, "darwin");
  const windows = saveConfig(
    mac,
    { ...form, voiceShortcuts: { wechat: "Alt+S" } },
    {},
    {},
    "win32",
  );
  assert.equal(dictationShortcut(windows, "darwin"), "ctrl+shift+s");
  assert.equal(dictationShortcut(windows, "win32"), "alt+s");
  assert.equal(
    dictationShortcut({ ...windows, inputMethod: "sogou" }, "darwin"),
    "f2",
  );
  assert.throws(
    () =>
      saveConfig(
        {},
        { ...form, voiceShortcuts: { wechat: "Ctrl+Alt+Space" } },
        {},
        {},
        "darwin",
      ),
    /loop/,
  );
});
