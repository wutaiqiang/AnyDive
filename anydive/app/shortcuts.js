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
  "switch apps": ["meta+space", "alt+tab"],
  "switch programs": ["meta+space", "alt+tab"],
  "switch applications": ["meta+space", "alt+tab"],
  "scroll to the top": ["primary+up", "ctrl+home"],
  "scroll to the bottom": ["primary+down", "ctrl+end"],
  "start of line": ["primary+left", "home"],
  "end of line": ["primary+right", "end"],
  "select to the start of the line": ["primary+shift+left", "shift+home"],
  "select to the end of the line": ["primary+shift+right", "shift+end"],
  "select previous word": ["alt+shift+left", "ctrl+shift+left"],
  "select next word": ["alt+shift+right", "ctrl+shift+right"],
};
// Per-platform chords: [macOS, Windows/Linux].
const system = {
  copy: "primary+c",
  cut: "primary+x",
  paste: "primary+v",
  undo: "primary+z",
  redo: "primary+shift+z",
  save: "primary+s",
  print: "primary+p",
  reload: "primary+r",
  "reload the page": "primary+r",
  refresh: "primary+r",
  "refresh the page": "primary+r",
  "close window": ["primary+w", "alt+f4"],
  "close the window": ["primary+w", "alt+f4"],
  "close tab": "primary+w",
  "close the tab": "primary+w",
  minimize: "primary+m",
  "minimize the window": "primary+m",
  fullscreen: "ctrl+meta+f",
  "toggle fullscreen": "ctrl+meta+f",
  "enter fullscreen": "ctrl+meta+f",
  "exit fullscreen": "ctrl+meta+f",
  "quit app": "primary+q",
  "quit the app": "primary+q",
  "hide window": "primary+h",
  "lock screen": ["ctrl+meta+q", "meta+l"],
  "mission control": ["ctrl+up", "meta+tab"],
  "three finger swipe up": ["ctrl+up", "meta+tab"],
  "three-finger swipe up": ["ctrl+up", "meta+tab"],
  "show all windows": ["ctrl+up", "meta+tab"],
  "window overview": ["ctrl+up", "meta+tab"],
  emoji: ["ctrl+meta+space", "meta+."],
  "emoji picker": ["ctrl+meta+space", "meta+."],
  spotlight: ["meta+space", "meta+s"],
  "system search": ["meta+space", "meta+s"],
  "system screenshot": ["meta+shift+3", "meta+shift+s"],
  "full screenshot": ["meta+shift+3", "meta+shift+s"],
  "region screenshot": ["meta+shift+4", "meta+shift+s"],
  "screenshot tool": ["meta+shift+5", "meta+shift+s"],
  "play/pause": "space",
  "play pause": "space",
  "toggle playback": "space",
  "pause playback": "space",
};
const zhSystem = {
  复制: "primary+c",
  剪切: "primary+x",
  粘贴: "primary+v",
  撤销: "primary+z",
  重做: "primary+shift+z",
  全选: "primary+a",
  保存: "primary+s",
  打印: "primary+p",
  刷新: "primary+r",
  刷新页面: "primary+r",
  关闭窗口: ["primary+w", "alt+f4"],
  关闭标签: "primary+w",
  关闭标签页: "primary+w",
  最小化: "primary+m",
  全屏: "ctrl+meta+f",
  退出全屏: "ctrl+meta+f",
  退出应用: "primary+q",
  隐藏窗口: "primary+h",
  锁定屏幕: ["ctrl+meta+q", "meta+l"],
  锁屏: ["ctrl+meta+q", "meta+l"],
  切换程序: ["meta+space", "alt+tab"],
  切换应用: ["meta+space", "alt+tab"],
  切换软件: ["meta+space", "alt+tab"],
  调度中心: ["ctrl+up", "meta+tab"],
  调度中心界面: ["ctrl+up", "meta+tab"],
  三指上滑: ["ctrl+up", "meta+tab"],
  三指往上滑: ["ctrl+up", "meta+tab"],
  三指上划: ["ctrl+up", "meta+tab"],
  三指向上滑: ["ctrl+up", "meta+tab"],
  显示所有窗口: ["ctrl+up", "meta+tab"],
  窗口概览: ["ctrl+up", "meta+tab"],
  表情符号: ["ctrl+meta+space", "meta+."],
  聚焦搜索: ["meta+space", "meta+s"],
  系统搜索: ["meta+space", "meta+s"],
  截屏: ["meta+shift+3", "meta+shift+s"],
  系统截图: ["meta+shift+3", "meta+shift+s"],
  区域截图: ["meta+shift+4", "meta+shift+s"],
  截图工具: ["meta+shift+5", "meta+shift+s"],
  播放暂停: "space",
  暂停播放: "space",
  地图放大: "=",
  地图缩小: "-",
  放大页面: "primary+=",
  缩小页面: "primary+-",
  恢复缩放: "primary+0",
};
const press = (text) => ({ action: "press", text });
function platformKey(value, platform) {
  return Array.isArray(value) ? value[platform === "darwin" ? 0 : 1] : value;
}
// System volume keys are global and safe to apply even while the model sees
// the screen. Match loose spoken phrasing such as
// "把这个视频的外放声音调大现在是静音": the verb decides, not the trailing
// state description.
const volumeUpWords =
  /(?:调大|调高|开大|加大|增大|大一点|大点|大声一点|大声点|increase\b|turn up\b|louder\b)/iu;
const volumeDownWords =
  /(?:调小|调低|开小|减小|降低|小一点|小点|小声一点|小声点|decrease\b|turn down\b|quieter\b)/iu;
const soundWords =
  /(?:音量|声音|外放|喇叭|大声|小声|\bvolume\b|\bsound\b|\baudio\b)/iu;
const brightnessWords =
  /(?:亮度|brightness|调亮|调暗|屏幕.{0,4}(?:亮|暗)|screen.{0,8}(?:bright|dim)|\b(?:brighter|dimmer|brighten|dim)\b)/iu;
const brighterWords =
  /(?:调亮|调高|提高|增大|加亮|亮一点|亮一些|太暗|有点暗|偏暗|increase\b|raise\b|turn up\b|brighten\b|brighter\b|\bup\b)/iu;
const dimmerWords =
  /(?:调暗|调低|降低|减小|暗一点|暗一些|太亮|有点亮|偏亮|decrease\b|lower\b|turn down\b|dimmer\b|\bdim\b|\bdown\b)/iu;
function systemMedia(text, platform = process.platform) {
  if (typeof text !== "string" || platform === "linux") return null;
  const value = text.trim().replace(/[。.!！?？]+$/u, "");
  if (!value || value.length > 40) return null;
  // A player/app request needs scoped planning. Do not silently change all
  // system audio just because a phrase contains "volume down".
  if (
    /(?:视频|播放器|网页|浏览器|音乐|歌曲|微信|通话|\bvideo\b|\bplayer\b|\byoutube\b|\bbilibili\b|\bspotify\b)/iu.test(
      value,
    ) &&
    !/(?:系统|电脑|全局|外放|喇叭|扬声器|\bsystem\b|\bcomputer\b|\bspeakers?\b)/iu.test(
      value,
    )
  )
    return null;
  if (platform === "darwin" && brightnessWords.test(value)) {
    if (brighterWords.test(value)) return press("brightnessup");
    if (dimmerWords.test(value)) return press("brightnessdown");
  }
  if (/(?:取消静音|解除静音|unmute)/iu.test(value)) return press("mute");
  if (/^(?:请|请把|把|帮我)?(?:音量|声音|外放)?(?:静音|mute)$/iu.test(value))
    return press("mute");
  if (!soundWords.test(value)) return null;
  if (volumeUpWords.test(value)) return press("volumeup");
  if (volumeDownWords.test(value)) return press("volumedown");
  if (/(?:静音|mute|关掉|关闭)/iu.test(value)) return press("mute");
  return null;
}
function shortcut(text, platform) {
  if (Object.hasOwn(navigation, text))
    return press(navigation[text][platform === "darwin" ? 0 : 1]);
  if (Object.hasOwn(keys, text)) return press(keys[text]);
  const clean = text.replace(/[。.!！?？]+$/u, "").trim();
  if (Object.hasOwn(system, clean))
    return press(platformKey(system[clean], platform));
  if (Object.hasOwn(zhSystem, clean))
    return press(platformKey(zhSystem[clean], platform));
  if (platform !== "linux") {
    if (Object.hasOwn(media, text)) return press(media[text]);
    const mediaKey = systemMedia(text, platform);
    if (mediaKey) return mediaKey;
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
module.exports = { shortcut, systemMedia };
