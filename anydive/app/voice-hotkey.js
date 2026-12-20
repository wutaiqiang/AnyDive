const { voiceShortcut } = require("./voice-input");
function accelerator(value) {
  const names = {
    ctrl: "Control",
    alt: "Alt",
    shift: "Shift",
    meta: "Super",
    space: "Space",
  };
  return value
    .split("+")
    .map((part) => names[part] || part.toUpperCase())
    .join("+");
}
class VoiceHotkey {
  constructor(shortcuts, invoke) {
    this.shortcuts = shortcuts;
    this.invoke = invoke;
    this.value = "";
  }
  set(value) {
    const next = voiceShortcut(value);
    if (next === this.value) return;
    if (next && !this.shortcuts.register(accelerator(next), this.invoke))
      throw Error("This voice shortcut is in use. Choose another shortcut.");
    if (this.value) this.shortcuts.unregister(accelerator(this.value));
    this.value = next;
  }
}
module.exports = { VoiceHotkey };
