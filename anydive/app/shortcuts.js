const keys = {
  "new tab": "primary+t",
  "open a new tab": "primary+t",
  "open new tab": "primary+t",
  "next tab": "ctrl+tab",
  "previous tab": "ctrl+shift+tab",
  "last tab": "primary+9",
  "reopen closed tab": "primary+shift+t",
  "reopen the last tab": "primary+shift+t",
  "address bar": "primary+l",
  "select the address bar": "primary+l",
  "focus the address bar": "primary+l",
  "find on page": "primary+f",
  "find on this page": "primary+f",
  "zoom in": "primary+=",
  "zoom out": "primary+-",
  "reset zoom": "primary+0",
  "actual size": "primary+0",
  "page down": "pagedown",
  "page up": "pageup",
  "select all": "primary+a",
  "copy selection": "primary+c",
  "copy the selection": "primary+c",
  "copy selected text": "primary+c",
  "bold the selection": "primary+b",
  "bold selected text": "primary+b",
  "italicize the selection": "primary+i",
  "italicize selected text": "primary+i",
  "underline the selection": "primary+u",
  "underline selected text": "primary+u",
};
const media = {
  "volume up": "volumeup",
  "turn volume up": "volumeup",
  "turn the volume up": "volumeup",
  "increase volume": "volumeup",
  "increase the volume": "volumeup",
  louder: "volumeup",
  "volume down": "volumedown",
  "turn volume down": "volumedown",
  "turn the volume down": "volumedown",
  "decrease volume": "volumedown",
  "decrease the volume": "volumedown",
  quieter: "volumedown",
  mute: "mute",
  "mute volume": "mute",
  "mute the volume": "mute",
  "mute sound": "mute",
};
const navigation = {
  "go back": ["primary+[", "alt+left"],
  "go forward": ["primary+]", "alt+right"],
  "switch apps": ["primary+tab", "alt+tab"],
  "scroll to the top": ["primary+up", "ctrl+home"],
  "scroll to the bottom": ["primary+down", "ctrl+end"],
  "start of line": ["primary+left", "home"],
  "end of line": ["primary+right", "end"],
  "select to the start of the line": ["primary+shift+left", "shift+home"],
  "select to the end of the line": ["primary+shift+right", "shift+end"],
  "select previous word": ["alt+shift+left", "ctrl+shift+left"],
  "select next word": ["alt+shift+right", "ctrl+shift+right"],
};
const press = (text) => ({ action: "press", text });
function shortcut(text, platform) {
  if (Object.hasOwn(navigation, text))
    return press(navigation[text][platform === "darwin" ? 0 : 1]);
  if (Object.hasOwn(keys, text)) return press(keys[text]);
  if (platform !== "linux") {
    if (Object.hasOwn(media, text)) return press(media[text]);
    const suffix = "[。.!！?？]?$";
    if (
      new RegExp(
        "^(?:请|请把|把|帮我)?(?:音量|声音|外放)?(?:调大|调高|开大|增大|加大|大一点|大点|大声一点|大声点)(?:音量|声音|外放)?(?:一点|一些|点)?" +
          suffix,
      ).test(text)
    )
      return press("volumeup");
    if (
      new RegExp(
        "^(?:请|请把|把|帮我)?(?:音量|声音|外放)?(?:调小|调低|开小|减小|降低|小一点|小点|小声一点|小声点)(?:音量|声音|外放)?(?:一点|一些|点)?" +
          suffix,
      ).test(text)
    )
      return press("volumedown");
    if (
      new RegExp(
        "^(?:请|请把|把|帮我)?(?:音量|声音|外放)?(?:静音|关掉|关闭)(?:音量|声音|外放)?" +
          suffix,
      ).test(text)
    )
      return press("mute");
  }
  const relative =
    /^(?:go|switch) to (?:the )?((?:next|previous|last) tab)$/.exec(text);
  if (relative) return press(keys[relative[1]]);
  const tab = /^(?:go to |switch to )?tab ([1-9])$/.exec(text);
  if (tab) return press("primary+" + tab[1]);
  const arrow = /^press (?:the )?(left|right|up|down) arrow(?: key)?$/.exec(
    text,
  );
  if (arrow) return press(arrow[1]);
  const scroll =
    /^scroll (up|down)(?: (a (?:little(?: bit)?|bit)(?: more)?|more|again|\d+))?$/.exec(
      text,
    );
  if (scroll) {
    const [, direction, amount] = scroll;
    const dy = amount?.startsWith("a ")
      ? 200
      : !amount || amount === "more" || amount === "again"
        ? 600
        : Number(amount);
    return { action: "scroll", dy: direction === "up" ? -dy : dy };
  }
  if (/^(?:right|double)[ -]click$/.test(text))
    return {
      action: text.startsWith("right") ? "right_click" : "double_click",
    };
  if (/^(?:take a |copy a )?screenshot$/.test(text))
    return { action: "copy_region", x: 0, y: 0, w: 1000, h: 1000 };
}
module.exports = { shortcut };
