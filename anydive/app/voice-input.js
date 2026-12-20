function voiceInput(value, platform) {
  if (value === "macos")
    return platform && platform !== "darwin" ? "input-method" : "macos";
  return value === "input-method" ? value : "provider";
}
const inputMethodNames = {
  system: "System or other input method",
  wechat: "WeChat Input",
  sogou: "Sogou Input",
  iflytek: "iFlytek Input",
  baidu: "Baidu Input",
};
function inputMethod(value) {
  return Object.hasOwn(inputMethodNames, value) ? value : "system";
}
function inputMethodName(value) {
  return inputMethodNames[inputMethod(value)];
}
function voiceShortcut(value) {
  if (value === undefined || value === "") return "";
  if (typeof value !== "string")
    throw Error("Enter a voice shortcut such as Ctrl+Shift+S or F2.");
  const aliases = {
    control: "ctrl",
    command: "meta",
    cmd: "meta",
    option: "alt",
    win: "meta",
  };
  const parts = value
    .toLowerCase()
    .split("+")
    .map((part) => aliases[part.trim()] || part.trim());
  const key = parts.pop();
  if (
    parts.length > 4 ||
    new Set(parts).size !== parts.length ||
    parts.some((part) => !["ctrl", "alt", "shift", "meta"].includes(part)) ||
    !(
      /^(f[1-9]|f1[0-2])$/.test(key) ||
      (parts.length && /^([a-z0-9]|space)$/.test(key))
    )
  )
    throw Error("Enter a voice shortcut such as Ctrl+Shift+S or F2.");
  const shortcut = [
    ...["ctrl", "alt", "shift", "meta"].filter((part) => parts.includes(part)),
    key,
  ].join("+");
  if (["ctrl+space", "alt+space"].includes(shortcut))
    throw Error("This shortcut is reserved for the AnyDive command bar.");
  return shortcut;
}
function voiceShortcuts(values = {}) {
  return Object.fromEntries(
    ["macos", ...Object.keys(inputMethodNames)].map((id) => [
      id,
      voiceShortcut(values[id]),
    ]),
  );
}
function dictationShortcut(config, platform) {
  const method =
    voiceInput(config.voiceInput, platform) === "macos"
      ? "macos"
      : inputMethod(config.inputMethod);
  return voiceShortcut(config.voiceShortcuts?.[platform]?.[method]);
}

// An IME can commit text and submit a form with the same Return key. Keep the
// committed text for review; only a subsequent Return or click may send it.
class CompositionGuard {
  constructor(input) {
    this.composing = this.enter = this.settling = false;
    input.addEventListener("compositionstart", () => {
      this.composing = true;
    });
    input.addEventListener("compositionend", () => {
      this.composing = false;
      this.settling = true;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => (this.settling = false), 0);
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter")
        this.enter =
          this.composing || event.isComposing || event.keyCode === 229;
    });
    input.addEventListener("keyup", (event) => {
      if (event.key === "Enter") setTimeout(() => (this.enter = false), 0);
    });
    input.addEventListener("blur", () => {
      this.enter = false;
    });
  }
  allowsSubmit() {
    return !this.composing && !this.enter && !this.settling;
  }
}

if (typeof module !== "undefined")
  module.exports = {
    voiceInput,
    inputMethod,
    inputMethodName,
    voiceShortcut,
    voiceShortcuts,
    dictationShortcut,
    CompositionGuard,
  };
